// Materialized account-local activity: one metadata value per calendar period.
// No document identifiers or contributions are persisted in activity rows.
// Summary updates are committed with the existing reading-status evidence.
export const ACTIVITY_PREFIX='readingSummary:';
export const CLOUD_ACTIVITY_PREFIX='readingCloudSummary:';
export const READING_SYNC_KEY='readingActivitySyncV1';
const PERIOD=/^(ALL|\d{4}(?:-\d{2}(?:-\d{2})?|-W\d{2})?)$/;
export const activityKey=period=>ACTIVITY_PREFIX+period;
export const cloudActivityKey=period=>CLOUD_ACTIVITY_PREFIX+period;
export const isLocalActivityDay=key=>typeof key==='string'&&key.startsWith(ACTIVITY_PREFIX)&&/^\d{4}-\d{2}-\d{2}$/.test(key.slice(ACTIVITY_PREFIX.length));
export const isActivityKey=key=>key===READING_SYNC_KEY||typeof key==='string'&&[ACTIVITY_PREFIX,CLOUD_ACTIVITY_PREFIX].some(prefix=>key.startsWith(prefix)&&PERIOD.test(key.slice(prefix.length)));
const empty=()=>({seconds:0,activeDays:0});
const pad=n=>String(n).padStart(2,'0');
export function readingDate(value){
  const d=new Date(value);
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
}
export function periodsForDay(day){
  const [y,m,d]=day.split('-').map(Number);
  const thursday=new Date(Date.UTC(y,m-1,d));
  thursday.setUTCDate(thursday.getUTCDate()+3-(thursday.getUTCDay()+6)%7);
  const wy=thursday.getUTCFullYear();
  const week=Math.ceil(((thursday-Date.UTC(wy,0,1))/86400000+1)/7);
  return [day,wy+'-W'+pad(week),day.slice(0,7),day.slice(0,4),'ALL'];
}
export function readingSampleInterval(previous,current){
  if(!previous||!current?.bookId||!current.accessId||!Number.isInteger(current.tabId)||
    previous.bookId!==current.bookId||previous.accessId!==current.accessId||previous.tabId!==current.tabId||
    previous.readerPeriod!==current.readerPeriod)return 0;
  const seconds=(current.time-previous.time)/1000;
  return Number.isFinite(seconds)&&seconds>=2&&seconds<=35?seconds:0;
}
export function splitTick(now,seconds){
  if(!Number.isFinite(now)||!Number.isFinite(seconds)||seconds<=0||seconds>35)return [];
  const start=now-Math.round(seconds*1000);
  let remaining=Math.round(seconds),end=now;
  const segments=[];
  while(remaining>0){
    const d=new Date(end-1);
    if(!Number.isFinite(d.getTime()))return [];
    const midnight=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
    const count=Math.min(remaining,Math.round((end-midnight)/1000));
    if(count>0)segments.unshift({day:readingDate(d),start:Math.max(start,midnight),end,seconds:count});
    remaining-=count;end=midnight;
  }
  return segments;
}
// Activity is credited in whole seconds, but compare wall times before rounding.
export function afterReadingClear({start,end,seconds},clearedAt){
  if(end<=clearedAt)return 0;
  return start>=clearedAt?seconds:Math.min(seconds,Math.round((end-clearedAt)/1000));
}
export function tickPeriods(segments){
  return [...new Set(segments.flatMap(s=>periodsForDay(s.day)))];
}
export async function prepareReadingIncrement(storage,now,seconds,keyFor=activityKey){
  const segments=splitTick(now,seconds);
  if(!segments.length)return {};
  const values=await storage.get([...tickPeriods(segments).map(keyFor),READING_SYNC_KEY]);
  return readingIncrementPatch(values,segments,keyFor);
}
export function readingIncrementPatch(values,segments,keyFor=activityKey){
  const patch={},clearedAt=values[READING_SYNC_KEY]?.clearedAt??0;
  for(const segment of segments){
    const credited=afterReadingClear(segment,clearedAt);
    if(!credited)continue;
    const firstDay=!values[keyFor(segment.day)]?.seconds;
    for(const period of periodsForDay(segment.day)){
      const key=keyFor(period),summary=patch[key]??values[key]??empty();
      patch[key]={seconds:summary.seconds+credited,activeDays:summary.activeDays+Number(firstDay)};
    }
  }
  return patch;
}
function start(period,today){
  const d=new Date(today.getFullYear(),today.getMonth(),today.getDate());
  if(period==='week')d.setDate(d.getDate()-(d.getDay()+6)%7);
  else if(period==='month')d.setDate(1);
  else if(period==='year')d.setMonth(0,1);
  else throw Error('Invalid reading activity period');
  return d;
}
function dayRange(first,last){
  const result=[];
  for(const d=new Date(first);d<=last;d.setDate(d.getDate()+1))result.push(readingDate(d));
  return result;
}
function recentDays(today){
  const first=new Date(today);first.setDate(first.getDate()-29);
  return dayRange(first,today);
}
// The server returns exactly this bounded period window (zero rows omitted).
export function snapshotPeriods(day){
  const today=new Date(day+'T12:00:00'),year=today.getFullYear();
  const first=new Date(year,0,1),last=new Date(year,11,31);
  return [...new Set([...dayRange(first,last),...recentDays(today),
    ...Array.from({length:12},(_,i)=>year+'-'+pad(i+1)),String(year),periodsForDay(day)[1],'ALL'])];
}
export async function readReadingActivity(storage,period,now=Date.now()){
  const today=new Date(now),first=start(period,today),annualDays=dayRange(start('year',today),today);
  const selectedPeriod=periodsForDay(readingDate(today))[{week:1,month:2,year:3}[period]];
  const trendPeriods=recentDays(today);
  const meta=await storage.get(READING_SYNC_KEY);
  const sync=meta[READING_SYNC_KEY];
  const hasPending=sync?.viewDate!==readingDate(today)||!!sync.flight||Object.keys(sync.pending??{}).length>0;
  const synced=sync?.viewDate?.slice(0,4)===readingDate(today).slice(0,4);
  const keyFor=synced?cloudActivityKey:activityKey;
  const keys=[...new Set([...annualDays,...trendPeriods,selectedPeriod,'ALL'])].map(keyFor);
  const values=await storage.get(keys),summary=values[keyFor(selectedPeriod)]??empty();
  const project=date=>({date,seconds:values[keyFor(date)]?.seconds||0});
  return {...summary,first:readingDate(first),last:readingDate(today),days:annualDays.map(project),
    trend:trendPeriods.map(project),totalSeconds:values[keyFor('ALL')]?.seconds||0,hasPending,cloud:synced?'synced':'pending'};
}
