import test from 'node:test';
import assert from 'node:assert/strict';
import {activityKey,periodsForDay,snapshotPeriods,prepareReadingIncrement,readReadingActivity} from '../src/reading-activity.mjs';
import {createCloudReadingActivity,prepareReadingSyncIncrement,prepareReadingTick,readingResetPatch,READING_SYNC_KEY} from '../src/cloud-reading-activity.mjs';
const now=new Date(2026,11,19,12).getTime(),date='2026-12-19';
function fixture(){
 const data={ornaCloudProgressV1:{mode:'off'}},calls=[],seen=new Set(),remote={};
 let enabled=true,reset=0,fail=false;
 const storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async patch=>Object.assign(data,structuredClone(patch)),
  activityDays:async()=>Object.fromEntries(Object.entries(data).filter(([k])=>/^readingSummary:\d{4}-\d\d-\d\d$/.test(k)).map(([k,v])=>[k.slice(15),v.seconds]))};
 const request=async body=>{
  calls.push(structuredClone(body));
  if(body.mutation_id&&body.reset_version!==reset)return Response.json({error:'activity_reset',reset_version:reset},{status:409});
  if(body.mutation_id&&!seen.has(body.mutation_id)){
   seen.add(body.mutation_id);
   for(const delta of body.deltas){
    const first=!remote[delta.date];
    for(const period of periodsForDay(delta.date)){
     const row=remote[period]??={period,read_seconds:0,active_days:0};
     row.read_seconds+=delta.seconds;row.active_days+=Number(first);
    }
   }
   if(fail){fail=false;throw Error('response lost');}
  }
  return Response.json({reset_version:reset,summaries:snapshotPeriods(body.date).map(p=>remote[p]).filter(Boolean),...(body.mutation_id?{ack:body.mutation_id}:{})});
 };
 const client=()=>createCloudReadingActivity(storage,{request,enabled:async()=>enabled,clock:()=>now});
 const tick=async (seconds,end=now)=>storage.set(await prepareReadingTick(storage,end,seconds));
 return {data,calls,remote,storage,client,tick,request,lose:()=>{fail=true;},disable:()=>{enabled=false;data.ornaCloudProgressV1.mode='off';},enable:()=>{enabled=true;data.ornaCloudProgressV1.mode='orna_cloud';},clear:()=>{reset++;for(const k of Object.keys(remote))delete remote[k];seen.clear();}};
}
test('one durable daily outbox, historical bootstrap, optimistic local view, lost response and restart exact once',async()=>{
 const f=fixture();
 await f.storage.set(await prepareReadingIncrement(f.storage,now,20)); // local-only history
 await f.tick(30);
 await f.client().sync({force:true});
 assert.equal(f.remote.ALL.read_seconds,50);
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,50);
 await f.tick(30);
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,80);
 f.lose();
 await assert.rejects(f.client().sync({force:true}),/response lost/);
 assert.equal(f.remote.ALL.read_seconds,80);
 const first=f.data[READING_SYNC_KEY].flight;
 await f.tick(25);
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,105);
 await f.client().sync({force:true});
 assert.equal(f.calls.filter(c=>c.mutation_id===first.mutation_id).length,2);
 assert.equal(f.remote.ALL.read_seconds,105);
 assert.equal(f.remote.ALL.active_days,1);
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,105);
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{});
 assert.equal(f.data[READING_SYNC_KEY].flight,null);
});
test('offline retry uploads unsent activity and clear never replays uncertain old batch',async()=>{
 const f=fixture();f.disable();
 await f.tick(30);await f.client().sync({force:true});assert.equal(f.calls.length,0);
 f.enable();await f.client().sync({force:true});assert.equal(f.remote.ALL.read_seconds,30);
 await f.tick(25);f.lose();await assert.rejects(f.client().sync({force:true}),/response lost/);
 f.clear();await f.tick(20);await f.client().sync({force:true});
 assert.equal(f.remote.ALL.read_seconds,20);assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,20);
 f.data.ornaCloudProgressV1.mode='off';assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,20);
 f.enable();await f.client().sync({force:true});assert.equal(f.remote.ALL.read_seconds,20);
});

test('two independent local libraries converge without uploading another device’s totals',async()=>{
 const a=fixture();
 await a.tick(30);await a.client().sync({force:true});
 const data={ornaCloudProgressV1:{mode:'off'}};
 const storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async patch=>Object.assign(data,structuredClone(patch)),activityDays:async()=>({})};
 const b=createCloudReadingActivity(storage,{request:a.request,enabled:async()=>true,clock:()=>now});
 await b.sync({force:true});
 assert.equal((await readReadingActivity(storage,'year',now)).totalSeconds,30);
 await storage.set({...await prepareReadingIncrement(storage,now,20),...await prepareReadingSyncIncrement(storage,now,20)});
 await b.sync({force:true});
 await a.client().sync({force:true});
 for(const st of [a.storage,storage]){
  const view=await readReadingActivity(st,'year',now);
  assert.equal(view.totalSeconds,50);
 }
 assert.deepEqual(a.remote.ALL,{period:'ALL',read_seconds:50,active_days:1});
 assert.equal(a.calls.filter(c=>c.mutation_id).length,2);
});

test('cloud snapshot includes the cross-year portion of the rolling 30-day trend',async()=>{
 const f=fixture(),january=new Date(2027,0,5,12).getTime();
 const client=createCloudReadingActivity(f.storage,{enabled:async()=>true,clock:()=>january,request:async()=>Response.json({
  reset_version:0,summaries:[
   {period:'2026-12-07',read_seconds:120,active_days:1},
   {period:'2027-01-05',read_seconds:60,active_days:1}
  ]
 })});
 await client.sync({force:true});
 const view=await readReadingActivity(f.storage,'week',january);
 assert.equal(view.cloud,'synced');
 assert.deepEqual(view.trend[0],{date:'2026-12-07',seconds:120});
 assert.deepEqual(view.trend.at(-1),{date:'2027-01-05',seconds:60});
});

test('account clear splits offline samples by the server instant, rebuilds daily periods and drops undated history',async()=>{
 const f=fixture(),midnight=new Date(2026,11,19).getTime();
 await f.storage.set(await prepareReadingIncrement(f.storage,new Date(2025,11,18,12).getTime(),25));
 await f.tick(30,midnight-90000);
 await f.tick(30,midnight+10000);
 await f.tick(20,midnight+30000);
 f.clear();
 const reset={version:1,cleared_at:midnight-5750};
 const patch=await readingResetPatch(f.storage,reset);
 assert.equal(f.data[activityKey('ALL')].seconds,105,'patch construction is read-only');
 await f.storage.set(patch);
 const state=f.data[READING_SYNC_KEY];
 assert.equal(state.resetVersion,1);
 assert.deepEqual(state.pending,{'2026-12-18':6,'2026-12-19':30});
 assert.deepEqual(f.data[activityKey('2025')],{seconds:0,activeDays:0});
 assert.deepEqual(f.data[activityKey('2025-12-18')],{seconds:0,activeDays:0});
 assert.deepEqual(f.data[activityKey('2026-12-18')],{seconds:6,activeDays:1});
 for(const p of periodsForDay(date).slice(1))assert.deepEqual(f.data[activityKey(p)],{seconds:36,activeDays:2});
 assert.equal((await readReadingActivity(f.storage,'year',now)).cloud,'pending');
 await f.client().sync({force:true});
 assert.equal(f.remote.ALL.read_seconds,36);
 assert.deepEqual(await readingResetPatch(f.storage,reset),{},'repeating the same marker cannot erase new acknowledgements');
 assert.deepEqual(f.data[READING_SYNC_KEY].pendingWindows,{});
 assert.equal(f.data[READING_SYNC_KEY].flightWindows,null);
 assert.deepEqual(Object.keys(f.calls[0]).sort(),['date','deltas','mutation_id','reset_version']);
 assert.deepEqual(f.calls[0].deltas,[{date:'2026-12-18',seconds:6},{date,seconds:30}]);
});

test('clear recovers only post-cutoff time from an interrupted batch and later same-day pending samples',async()=>{
 const f=fixture();
 await f.tick(30,now-90000);
 await f.client().sync({force:true});
 await f.tick(30,now);
 f.lose();await assert.rejects(f.client().sync({force:true}),/response lost/);
 const old=f.data[READING_SYNC_KEY].flight.mutation_id;
 await f.tick(25,now+25000);
 f.clear();
 const stale=createCloudReadingActivity(f.storage,{enabled:async()=>true,clock:()=>now,
  request:async()=>Response.json({error:'reading_reset_required',reset_version:1},{status:409})});
 await assert.rejects(stale.sync({force:true}));
 await f.storage.set(await readingResetPatch(f.storage,{version:1,cleared_at:now-12000}));
 assert.equal(f.data[READING_SYNC_KEY].flight,null);
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{[date]:37});
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,37);
 f.lose();await assert.rejects(f.client().sync({force:true}),/response lost/);
 assert.notEqual(f.data[READING_SYNC_KEY].flight.mutation_id,old);
 await f.client().sync({force:true});
 assert.equal(f.remote.ALL.read_seconds,37);
 assert.equal(f.remote.ALL.active_days,1);
});

test('a first sample spanning an applied clear is clipped, and subsequent clears ignore legacy aggregates',async()=>{
 const f=fixture();
 f.data[READING_SYNC_KEY]={pending:{[date]:100},flight:{mutation_id:'obsolete',deltas:[{date,seconds:60}]},resetVersion:0};
 await f.storage.set(await readingResetPatch(f.storage,{version:1,cleared_at:now}));
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{});
 assert.equal(f.data[READING_SYNC_KEY].flight,null);
 await f.tick(20,now);
 await f.tick(20,now+5200);
 await f.tick(20,now+25200);
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{[date]:25});
 assert.deepEqual(f.data[activityKey('ALL')],{seconds:25,activeDays:1});
 assert.equal(f.data[READING_SYNC_KEY].pendingWindows[date].length,1);
 await f.storage.set(await readingResetPatch(f.storage,{version:2,cleared_at:now+20200}));
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{[date]:5});
 assert.deepEqual(f.data[activityKey('ALL')],{seconds:5,activeDays:1});
 assert.deepEqual(await readingResetPatch(f.storage,{version:1,cleared_at:now}),{});
});

test('a foreground tick reads local, cloud and unacknowledged activity once and clips both views',async()=>{
 const f=fixture();
 f.clear();
 await f.storage.set(await readingResetPatch(f.storage,{version:1,cleared_at:now}));
 await f.client().sync({force:true});
 const reads=[],get=f.storage.get;
 f.storage.get=async keys=>{reads.push(keys);return get(keys);};
 await f.tick(30,now+8500);
 assert.equal(reads.length,1);
 assert.equal(reads[0].filter(k=>k===READING_SYNC_KEY).length,1);
 assert.equal(f.data[activityKey('ALL')].seconds,9);
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{[date]:9});
 assert.equal((await readReadingActivity(f.storage,'year',now)).totalSeconds,9);
});

test('clear preserves later offline days still waiting behind a 31-day lost batch',async()=>{
 const f=fixture();
 for(let i=0;i<33;i++)await f.tick(20,new Date(2026,10,1+i,12).getTime());
 f.lose();await assert.rejects(f.client().sync({force:true}),/response lost/);
 assert.equal(f.data[READING_SYNC_KEY].flight.deltas.length,31);
 assert.equal(Object.keys(f.data[READING_SYNC_KEY].pending).length,2);
 f.clear();
 await f.storage.set(await readingResetPatch(f.storage,{version:1,cleared_at:new Date(2026,11,1,11,59,50).getTime()}));
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{'2026-12-01':10,'2026-12-02':20,'2026-12-03':20});
 await f.client().sync({force:true});
 assert.deepEqual(f.remote.ALL,{period:'ALL',read_seconds:50,active_days:3});
});

test('merging contiguous samples does not accumulate rounding drift across a later cutoff',async()=>{
 const f=fixture();
 for(let i=1;i<=10;i++)await f.tick(2.6,now+i*2600);
 assert.equal(f.data[activityKey('ALL')].seconds,30);
 await f.storage.set(await readingResetPatch(f.storage,{version:1,cleared_at:now+5200}));
 assert.deepEqual(f.data[READING_SYNC_KEY].pending,{[date]:24});
 assert.deepEqual(f.data[activityKey('ALL')],{seconds:24,activeDays:1});
});

test('legacy version numbers alone neither prove a clear was applied nor preserve anonymous old totals',async()=>{
 const f=fixture();
 f.data[READING_SYNC_KEY]={pending:{[date]:120},flight:null,viewDate:date,resetVersion:4};
 await f.tick(15,now+15000);
 const storage={get:f.storage.get};
 for(const invalid of [{version:0,cleared_at:now},{version:4,cleared_at:NaN}])
  await assert.rejects(readingResetPatch(storage,invalid),/Invalid reading clear/);
 const patch=await readingResetPatch(storage,{version:4,cleared_at:now});
 assert.deepEqual(patch[READING_SYNC_KEY].pending,{[date]:15});
 assert.deepEqual(patch[activityKey('ALL')],{seconds:15,activeDays:1});
 assert.equal(patch[READING_SYNC_KEY].viewDate,null);
});
