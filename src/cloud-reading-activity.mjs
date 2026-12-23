import {
  READING_SYNC_KEY,activityKey,cloudActivityKey,periodsForDay,readingDate,
  splitTick,tickPeriods,afterReadingClear,readingIncrementPatch,snapshotPeriods
} from './reading-activity.mjs';
export {READING_SYNC_KEY};
const LIMIT=31,INTERVAL=5*60*1000;
const safeCounter=n=>Number.isSafeInteger(n)&&n>=0;
const initial=async storage=>({pending:await storage.activityDays(),flight:null,resetVersion:null,viewDate:null,lastSyncAt:0});
async function load(storage){
  return (await storage.get(READING_SYNC_KEY))[READING_SYNC_KEY]??initial(storage);
}
// Only unacknowledged account time has local boundaries. Merge adjacent
// samples per day. Windows never go into the daily-delta HTTP payload.
function appendWindow(windows,day,start,end,seconds){
  const list=windows[day]??=[],last=list.at(-1);
  // Stop merging when per-tick rounding diverges from elapsed wall time.
  if(last?.end===start&&Math.round((end-last.start)/1000)===last.seconds+seconds){
    list[list.length-1]={start:last.start,end,seconds:last.seconds+seconds};
  }else list.push({start,end,seconds});
}
// Read both views and the outbox once inside the controller's serial write.
export const prepareReadingTick=(storage,now,seconds)=>prepareTick(storage,now,seconds,true);
export const prepareReadingSyncIncrement=(storage,now,seconds)=>prepareTick(storage,now,seconds,false);
async function prepareTick(storage,now,seconds,includeLocal){
  const segments=splitTick(now,seconds);
  if(!segments.length)return {};
  const periods=tickPeriods(segments),keys=[READING_SYNC_KEY,...periods.map(cloudActivityKey)];
  if(includeLocal)keys.push(...periods.map(activityKey));
  const values=await storage.get(keys),state=values[READING_SYNC_KEY]??await initial(storage);
  const pending={...state.pending},pendingWindows={...state.pendingWindows};
  const clearedAt=state.clearedAt??0;
  for(const segment of segments){
    const credited=afterReadingClear(segment,clearedAt);
    if(!credited)continue;
    const {day,start,end}=segment;
    pending[day]=(pending[day]||0)+credited;
    pendingWindows[day]=[...(pendingWindows[day]??[])];
    appendWindow(pendingWindows,day,Math.max(start,clearedAt),end,credited);
  }
  const local=includeLocal?readingIncrementPatch(values,segments):{};
  const optimistic=state.viewDate?readingIncrementPatch(values,segments,cloudActivityKey):{};
  return {...local,...optimistic,[READING_SYNC_KEY]:{...state,pending,pendingWindows}};
}
// Build one patch for the account-wide transaction. A prior daily total with
// no local timing evidence cannot be attributed to the new generation.
export async function readingResetPatch(storage,{version,cleared_at}){
  if(!safeCounter(version)||!version||!safeCounter(cleared_at)||!cleared_at)throw Error('Invalid reading clear');
  const state=(await storage.get(READING_SYNC_KEY))[READING_SYNC_KEY];
  if(state?.appliedResetVersion>=version)return {};
  const pending={},pendingWindows={};
  for(const windows of [state?.flightWindows,state?.pendingWindows]){
    for(const [day,list] of Object.entries(windows??{})){
      for(const window of list){
        const seconds=afterReadingClear(window,cleared_at);
        if(!seconds)continue;
        pending[day]=(pending[day]||0)+seconds;
        appendWindow(pendingWindows,day,Math.max(window.start,cleared_at),window.end,seconds);
      }
    }
  }
  const patch={[READING_SYNC_KEY]:{pending,pendingWindows,flight:null,flightWindows:null,resetVersion:version,
    appliedResetVersion:version,clearedAt:cleared_at,viewDate:null,lastSyncAt:0},[activityKey('ALL')]:{seconds:0,activeDays:0}};
  const history=await storage.activityDays?.()??{};
  for(const day of new Set([...Object.keys(history),...Object.keys(pending)])){
    const seconds=pending[day]??0;
    for(const p of periodsForDay(day)){
      const row=patch[activityKey(p)]??={seconds:0,activeDays:0};
      row.seconds+=seconds;
      row.activeDays+=Number(seconds>0);
    }
  }
  return patch;
}
function viewPatch(date,rows){
  const allowed=new Set(snapshotPeriods(date)),seen=new Set();
  if(!Array.isArray(rows)||rows.length>allowed.size)throw Error('Invalid reading activity snapshot');
  const patch=Object.fromEntries([...allowed].map(p=>[cloudActivityKey(p),{seconds:0,activeDays:0}]));
  for(const row of rows){
    if(!allowed.has(row?.period)||seen.has(row.period)||!safeCounter(row.read_seconds)||!safeCounter(row.active_days)||!row.read_seconds||!row.active_days)throw Error('Invalid reading activity summary');
    seen.add(row.period);patch[cloudActivityKey(row.period)]={seconds:row.read_seconds,activeDays:row.active_days};
  }
  return patch;
}
// The controller serializes sampling and sync. The durable flight is never
// rebuilt after a network error, worker suspension or unknown response.
export function createCloudReadingActivity(storage,{request,enabled,clock=Date.now}){
  async function sync({force=false,signal}={}){
    if(!await enabled())return;
    let state=await load(storage);
    const now=clock(),date=readingDate(now);
    if(!force&&state.viewDate===date&&now-state.lastSyncAt<INTERVAL)return;
    const save=async next=>{state=next;await storage.set({[READING_SYNC_KEY]:state});};
    async function exchange(body){
      signal?.throwIfAborted();
      const response=await request(body,signal);
      signal?.throwIfAborted();
      if(response.status===409||response.status===401){
        const error=await response.json().catch(()=>({}));
        if(error.error==='activity_reset'&&safeCounter(error.reset_version)){
          // Clearing invalidates uncertain old receipts; never resurrect an
          // already-applied batch. Unsent contributions remain queued.
          await save({...state,flight:null,flightWindows:null,resetVersion:error.reset_version,viewDate:null,lastSyncAt:0});
          return null;
        }
        await save({...state,viewDate:null,lastSyncAt:0});
        throw Error('Reading activity cloud sync disabled');
      }
      if(!response.ok)throw Error('Reading activity sync unavailable');
      const result=await response.json();
      const patch=viewPatch(date,result.summaries);
      if(!safeCounter(result.reset_version)||body.mutation_id&&(result.ack!==body.mutation_id||result.reset_version!==body.reset_version))throw Error('Invalid reading activity acknowledgement');
      return {result,patch};
    }
    let current;
    if(state.resetVersion===null){
      current=await exchange({date});
      if(!current)return;
      await save({...state,resetVersion:current.result.reset_version});
    }
    // Bound each worker pass; a later alarm resumes large offline backlogs.
    for(let i=0;i<4&&(state.flight||Object.keys(state.pending).length);i++){
      if(!state.flight){
        const pending={...state.pending},deltas=Object.keys(pending).sort().slice(0,LIMIT).map(date=>({date,seconds:pending[date]}));
        const pendingWindows={...state.pendingWindows},flightWindows={};
        for(const {date} of deltas){
          if(pendingWindows[date])flightWindows[date]=pendingWindows[date];
          delete pending[date];
          delete pendingWindows[date];
        }
        await save({...state,pending,pendingWindows,flightWindows,flight:{mutation_id:crypto.randomUUID(),reset_version:state.resetVersion,deltas}});
      }
      current=await exchange({date,...state.flight});
      if(current)await save({...state,flight:null,flightWindows:null});
    }
    if(state.flight||Object.keys(state.pending).length)return;
    if(!current)current=await exchange({date});
    if(!current)return;
    // Commit the authoritative view only when all older local contributions
    // are acknowledged. Until then the previous view includes local ticks
    // optimistically, including those whose acknowledgement was lost.
    await storage.set({...current.patch,[READING_SYNC_KEY]:{...state,resetVersion:current.result.reset_version,viewDate:date,lastSyncAt:now}});
  }
  return {sync};
}
