import test from 'node:test';
import assert from 'node:assert/strict';
import {activityKey,periodsForDay,prepareReadingIncrement,readReadingActivity} from '../src/reading-activity.mjs';
import {createCloudReadingActivity,prepareReadingSyncIncrement,READING_SYNC_KEY} from '../src/cloud-reading-activity.mjs';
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
  return Response.json({reset_version:reset,summaries:Object.values(remote).filter(r=>r.period==='ALL'||r.period.startsWith('2026')||r.period==='2025-W52'),...(body.mutation_id?{ack:body.mutation_id}:{})});
 };
 const client=()=>createCloudReadingActivity(storage,{request,enabled:async()=>enabled,clock:()=>now});
 const tick=async seconds=>storage.set({...await prepareReadingIncrement(storage,now,seconds),...await prepareReadingSyncIncrement(storage,now,seconds)});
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
