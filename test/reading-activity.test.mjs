import test from 'node:test';
import assert from 'node:assert/strict';
import {activityKey,periodsForDay,readingSampleInterval,prepareReadingIncrement,readReadingActivity} from '../src/reading-activity.mjs';
import {createRecordStore} from '../src/record-store.mjs';

const at=(y,m,d,h=12,min=0,s=0)=>new Date(y,m-1,d,h,min,s).getTime();
const book=id=>({id,tracked:true,url:'https://test/'+id+'.pdf',title:id,readSeconds:0});
function fixture(){
  const data={},reads=[],writes=[];
  const storage={get:async keys=>{keys=Array.isArray(keys)?keys:[keys];reads.push(keys);return Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])]));},
    set:async patch=>{writes.push(Object.keys(patch));Object.assign(data,structuredClone(patch));},
    remove:async keys=>{for(const key of keys)delete data[key];}};
  const records=createRecordStore(storage);
  async function tick(id,now,seconds){
    const previous=await records.get(id);
    const patch=await prepareReadingIncrement(storage,now,seconds);
    const next={...previous,readSeconds:previous.readSeconds+seconds};
    await records.update(next,previous,patch);
  }
  return {data,reads,writes,storage,records,tick};
}
test('foreground samples require the same account, tab and record and no suspended interval',()=>{
  const sample={accessId:'a',tabId:1,bookId:'b',time:10000};
  assert.equal(readingSampleInterval(sample,{...sample,time:40000}),30);
  for(const change of [{time:500000},{time:1000},{accessId:'other'},{tabId:2},{bookId:'other'},{bookId:null}])
    assert.equal(readingSampleInterval(sample,{...sample,time:40000,...change}),0);
});
test('ISO week and year boundaries are independent',()=>{
  assert.deepEqual(periodsForDay('2021-01-01'),['2021-01-01','2020-W53','2021-01','2021','ALL']);
  assert.deepEqual(periodsForDay('2024-12-30'),['2024-12-30','2025-W01','2024-12','2024','ALL']);
});
test('atomic incremental summaries count active days independent of records, with midnight split and late history',async()=>{
  const f=fixture();await f.records.replace([book('a'),book('b')]);
  await f.tick('a',at(2026,12,19,0,0,10),30);
  assert.equal(f.data[activityKey('2026-12-18')].seconds,20);
  assert.equal(f.data[activityKey('2026-12-19')].seconds,10);
  await f.tick('a',at(2026,12,19),30);
  await f.tick('b',at(2026,12,19),30);
  await f.tick('a',at(2026,11,20),20);
  assert.deepEqual(f.data[activityKey('2026')],{seconds:110,activeDays:3});
  assert.equal(f.data[activityKey('2026-12')].seconds,90);
  assert.deepEqual(f.data[activityKey('2026-12-19')],{seconds:70,activeDays:1});
  assert.equal(f.data[activityKey('ALL')].activeDays,3);
  assert.ok(f.writes.at(-1).includes('book:a')&&f.writes.at(-1).includes(activityKey('ALL')));
  assert.equal((await f.records.get('a')).readingPeriods,undefined);
});
test('view reads only bounded period rows, never books',async()=>{
  const f=fixture();await f.records.replace([book('a'),{...book('old'),readSeconds:99999}]);
  await f.tick('a',at(2026,12,19),30);
  f.reads.length=0;
  const result=await readReadingActivity(f.storage,'year',at(2026,12,19));
  assert.equal(result.seconds,30);assert.equal(result.activeDays,1);assert.equal(result.totalSeconds,30);
  assert.equal(result.days.length,353);assert.equal(result.trend.length,30);
  assert.equal(result.recent,undefined);
  assert.ok(f.reads.flat().length<=380);
  assert.deepEqual(f.reads.flat().filter(k=>k.startsWith('book:')),[]);
});
test('deleting records does not erase account-level activity',async()=>{
  const f=fixture();await f.records.replace([book('a'),book('b')]);
  await f.tick('a',at(2026,12,17),30);await f.tick('a',at(2026,12,19),30);
  await f.tick('b',at(2026,12,19),30);
  await f.records.replace([await f.records.get('b')]);
  const result=await readReadingActivity(f.storage,'year',at(2026,12,19));
  assert.equal(result.seconds,90);assert.equal(result.activeDays,2);
  assert.equal(result.totalSeconds,90);
});


test('rolling trend is independent of selected range and crosses calendar years',async()=>{
  const f=fixture();
  await f.records.replace([book('a')]);
  await f.tick('a',at(2026,12,7),30);
  await f.tick('a',at(2027,1,5),20);
  for(const period of ['week','month','year']){
    const result=await readReadingActivity(f.storage,period,at(2027,1,5));
    assert.equal(result.trend.length,30);
    assert.deepEqual(result.trend[0],{date:'2026-12-07',seconds:30});
    assert.deepEqual(result.trend.at(-1),{date:'2027-01-05',seconds:20});
  }
});

test('the sync indicator waits for the current day and every queued or in-flight update',async()=>{
  const f=fixture(),now=at(2026,12,19);
  f.data['readingCloudSummary:2026-12']={seconds:120,activeDays:1};
  for(const [state,pending] of [[{},false],[{pending:{'2026-12-19':10}},true],[{flight:{mutation_id:'retry'}},true],[{viewDate:'2026-12-18'},true]]){
    f.data.readingActivitySyncV1={viewDate:'2026-12-19',...state};
    const summary=await readReadingActivity(f.storage,'month',now);
    assert.equal(summary.seconds,120);
    assert.equal(summary.hasPending,pending);
  }
});
