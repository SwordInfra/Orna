// Materialized account-local activity: one metadata value per calendar period.
// No document identifiers or contributions are persisted in activity rows.
// Summary updates are committed with the existing reading-status evidence.
export const ACTIVITY_PREFIX='readingSummary:';
const PERIOD=/^(ALL|\d{4}(?:-\d{2}(?:-\d{2})?|-W\d{2})?)$/;
export const activityKey=period=>ACTIVITY_PREFIX+period;
export const isActivityKey=key=>typeof key==='string'&&key.startsWith(ACTIVITY_PREFIX)&&PERIOD.test(key.slice(ACTIVITY_PREFIX.length));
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
    previous.bookId!==current.bookId||previous.accessId!==current.accessId||previous.tabId!==current.tabId)return 0;
  const seconds=(current.time-previous.time)/1000;
  return Number.isFinite(seconds)&&seconds>=2&&seconds<=35?seconds:0;
}
function splitTick(now,seconds){
  if(!Number.isFinite(now)||!Number.isFinite(seconds)||seconds<=0||seconds>35)return [];
  let remaining=Math.round(seconds),end=now;
  const segments=[];
  while(remaining>0){
    const d=new Date(end-1);
    if(!Number.isFinite(d.getTime()))return [];
    const midnight=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
    const count=Math.min(remaining,Math.max(1,Math.round((end-midnight)/1000)));
    segments.unshift({day:readingDate(d),seconds:count});
    remaining-=count;end=midnight;
  }
  return segments;
}
export async function prepareReadingIncrement(storage,now,seconds){
  const segments=splitTick(now,seconds);
  if(!segments.length)return {};
  const keys=[...new Set(segments.flatMap(s=>periodsForDay(s.day)))].map(activityKey);
  const values=await storage.get(keys),patch={};
  for(const key of keys)patch[key]=values[key]??empty();
  for(const segment of segments){
    const firstDay=patch[activityKey(segment.day)].seconds===0;
    for(const period of periodsForDay(segment.day)){
      const key=activityKey(period),summary=patch[key];
      patch[key]={seconds:summary.seconds+segment.seconds,activeDays:summary.activeDays+Number(firstDay)};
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
export async function readReadingActivity(storage,period,now=Date.now()){
  const today=new Date(now),first=start(period,today),annualDays=dayRange(start('year',today),today);
  const selectedDays=dayRange(first,today);
  const monthly=Array.from({length:today.getMonth()+1},(_,i)=>today.getFullYear()+'-'+pad(i+1));
  const selectedPeriod=periodsForDay(readingDate(today))[{week:1,month:2,year:3}[period]];
  const trendPeriods=period==='year'?monthly:selectedDays;
  const keys=[...new Set([...annualDays,...trendPeriods,selectedPeriod,'ALL'])].map(activityKey);
  const values=await storage.get(keys),summary=values[activityKey(selectedPeriod)]??empty();
  const project=date=>({date,seconds:values[activityKey(date)]?.seconds||0});
  return {...summary,first:readingDate(first),last:readingDate(today),days:annualDays.map(project),
    trend:trendPeriods.map(project),totalSeconds:values[activityKey('ALL')]?.seconds||0};
}
