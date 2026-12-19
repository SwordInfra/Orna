import {READING_SYNC_KEY,cloudActivityKey,readingDate,splitTick,prepareReadingIncrement,snapshotPeriods} from './reading-activity.mjs';
export {READING_SYNC_KEY};
const LIMIT=31,INTERVAL=5*60*1000;
const safeCounter=n=>Number.isSafeInteger(n)&&n>=0;
const initial=async storage=>({pending:await storage.activityDays(),flight:null,resetVersion:null,viewDate:null,lastSyncAt:0});
async function load(storage){
  return (await storage.get(READING_SYNC_KEY))[READING_SYNC_KEY]??initial(storage);
}
// Called in the same serialized storage mutation as the local reading tick.
export async function prepareReadingSyncIncrement(storage,now,seconds){
  const segments=splitTick(now,seconds);
  if(!segments.length)return {};
  const state=await load(storage),pending={...state.pending};
  for(const {day,seconds} of segments)pending[day]=(pending[day]||0)+seconds;
  const optimistic=state.viewDate?await prepareReadingIncrement(storage,now,seconds,cloudActivityKey):{};
  return {...optimistic,[READING_SYNC_KEY]:{...state,pending}};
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
          await save({...state,flight:null,resetVersion:error.reset_version,viewDate:null,lastSyncAt:0});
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
        for(const d of deltas)delete pending[d.date];
        await save({...state,pending,flight:{mutation_id:crypto.randomUUID(),reset_version:state.resetVersion,deltas}});
      }
      current=await exchange({date,...state.flight});
      if(current)await save({...state,flight:null});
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
