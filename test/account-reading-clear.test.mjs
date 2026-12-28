import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureStorage} from './record-storage-fixture.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {createLibraryServices} from '../src/account-library-services.mjs';
import {createCloudProgress,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {LIBRARY_KEY} from '../src/cloud-library.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {isActivityKey} from '../src/reading-activity.mjs';

const cutoff=Date.UTC(2026,11,22,10,5);
const reset={version:4,cleared_at:cutoff,clearing:false};
const book=(id,time,extra={})=>({id,url:'https://example.org/'+id+'.pdf',type:'online',kind:'pdf',tracked:true,
  shelfId:'prior',title:id,firstOpenedAt:time,lastOpenedAt:time,...extra});
function fixture({mode='orna_cloud',resetInfo=reset}={}){
  const remote={user_id:'u',sync_mode:mode,updated_at:cutoff,reading_reset:resetInfo,store_online_pdfs:false,sync_local_pdfs:false};
  const data={
    [ACCOUNT_KEY]:{user:{id:'u'},token:'a'.repeat(43),expiresAt:Date.now()+100000},
    [CLOUD_KEY]:{userId:'u',mode,known:{old:{}},pending:{old:{}},cursor:5,lastSyncAt:3},
    [LIBRARY_KEY]:{userId:'u',mode,known:{old:{}},pending:{old:{}},deletes:{old:{deleted_at:cutoff-1}},cursor:45},
    [PDF_STORAGE_KEY]:{records:{old:{status:'stored'}}},
    books:[book('old',cutoff-1000,{lastOpenedAt:cutoff+50,progress:{page:12}}),
      book('local',cutoff,{url:'file:///home/test/book.pdf',type:'local'}),book('new',cutoff+300000)],
    shelves:[{id:'reading',name:'未分类'},{id:'prior',name:'Old',libraryFieldTimes:{name:cutoff-10}}],
    coverStatuses:{old:{state:'ready'},new:{state:'ready'}},
    'readingSummary:ALL':{seconds:9,activeDays:1},'readingCloudSummary:2026':{seconds:8,activeDays:1}
  };
  const calls=[],removed=[],writes=[];
  const local=fixtureStorage(data,{onWrite:keys=>writes.push(keys)});
  local.activityKeys=async()=>Object.keys(data).filter(isActivityKey);
  local.activityDays=async()=>({});
  const browser={storage:{local,session:{set:async()=>{}}}};
  const fetcher=async(url,opts)=>{
    const op=url.split('/v1/')[1],body=opts.body&&JSON.parse(opts.body);
    calls.push({op,body,headers:new Headers(opts.headers)});
    if(op==='settings')return Response.json(remote);
    if(op==='library/list')return Response.json({next_cursor:0,has_more:false,records:[]});
    if(op==='library/push')return Response.json({results:body.changes.map((c,i)=>({key:c.key,status:'applied',
      record:{key:c.key,payload:c.payload,mutation_id:c.mutation_id,sequence:i+1,revision:1,updated_at:cutoff+400000,field_times:c.field_times??null,last_read_at:c.last_read_at}}))});
    if(op==='progress/pull')return Response.json({records:[]});
    if(op==='reading-activity/sync')return Response.json({}, {status:503});
    throw Error('unexpected network request '+op);
  };
  const services=createLibraryServices(browser,{fetcher,cache:{removeCover:async id=>removed.push(id)}});
  return {remote,data,browser,fetcher,calls,writes,removed,services};
}

test('reconnect applies account clear before the first push, retaining later offline additions',async()=>{
  const {data,services,calls,removed,writes}=fixture();
  const result=await services.cloudProgress.sync({all:true,refreshSettings:true});
  assert.equal(result.state,'enabled');
  assert.deepEqual(data.books.map(b=>b.id),['new']);
  assert.equal(data.books[0].shelfId,'reading');
  assert.deepEqual(data.shelves,[{id:'reading',name:'未分类'}]);
  assert.deepEqual(Object.keys(data.coverStatuses),['new']);
  assert.deepEqual(removed.sort(),['local','old']);
  assert.equal(data['readingSummary:ALL']?.seconds??0,0);
  assert.equal(data['readingCloudSummary:2026']?.seconds??0,0);
  assert.ok(writes.some(keys=>[CLOUD_KEY,LIBRARY_KEY,PDF_STORAGE_KEY,'bookIndex','book:old','readingActivitySyncV1'].every(k=>keys.includes(k))));
  assert.equal(data[CLOUD_KEY].readingReset.version,4);
  assert.equal(data[CLOUD_KEY].mode,'orna_cloud');
  assert.equal(calls.find(c=>c.op==='library/list').body.after,0);
  assert.deepEqual(calls.find(c=>c.op==='library/push').body.changes.map(c=>c.payload.title),['new']);
  await services.cloudReadingActivity.sync({force:true}).catch(()=>{});
  assert.ok(calls.some(c=>c.op==='reading-activity/sync'));
  for(const c of calls.filter(c=>c.op!=='settings'))assert.equal(c.headers.get('X-Orna-Reset-Version'),'4',c.op);
});
test('a signed in account applies clear with sync off, once per version, and keeps newly created categories',async()=>{
  const {data,services,removed,remote}=fixture({mode:'off'});
  data.shelves.push({id:'new-category',name:'New',libraryFieldTimes:{name:cutoff+1}});
  data.books.at(-1).shelfId='new-category';
  await services.cloudProgress.refreshSettings();
  assert.deepEqual(data.shelves.map(s=>s.id),['reading','new-category']);
  assert.deepEqual(data.books.map(b=>b.shelfId),['new-category']);
  assert.equal(data[CLOUD_KEY].mode,'off');
  data.books.push(book('later',cutoff+2));
  await services.cloudProgress.refreshSettings();
  assert.deepEqual(removed.sort(),['local','old']);
  assert.deepEqual(data.books.map(b=>b.id),['new','later']);
  remote.reading_reset={...reset,version:6,cleared_at:cutoff+3};
  await services.cloudProgress.refreshSettings();
  assert.deepEqual(data.books.map(b=>b.id),['new']);
});
test('an interrupted server clear cannot upload before completion, including on cached retry',async()=>{
  const {services,data,remote,calls}=fixture({resetInfo:{...reset,clearing:true}});
  await services.cloudProgress.sync({refreshSettings:true});
  assert.deepEqual(data.books.map(b=>b.id),['new']);
  await services.cloudProgress.sync({all:true});
  assert.ok(calls.every(c=>c.op==='settings'));
  remote.reading_reset=reset;
  await services.cloudProgress.sync({refreshSettings:true});
  assert.ok(calls.some(c=>c.op==='library/push'));
});
test('legacy cloud-only clears, absent identity and untrusted reset descriptions never delete local data',async()=>{
  for(const info of [null,{...reset,version:0},{...reset,cleared_at:-1},{...reset,clearing:'false'},reset]){
    const {data,browser,fetcher,remote}=fixture({resetInfo:info});
    if(!info){delete remote.reading_reset;remote.reset_version=4;}
    if(info===reset)delete data[ACCOUNT_KEY].user;
    const client=createCloudProgress(browser,fetcher);
    if(info)await assert.rejects(client.refreshSettings());
    else await client.refreshSettings();
    assert.equal(data.books.length,3);
    assert.equal(data[CLOUD_KEY].readingReset,undefined);
  }
});
test('a failed local commit leaves the cutoff unapplied, and a stale settings response cannot rewind it',async()=>{
  const {data,browser,remote,fetcher}=fixture();
  const client=createCloudProgress(browser,fetcher),local=browser.storage.local,set=local.set;
  local.set=async patch=>{if('bookIndex' in patch)throw Error('quota');return set(patch);};
  await assert.rejects(client.refreshSettings(),/quota/);
  assert.equal(data[CLOUD_KEY].readingReset,undefined);
  assert.equal(data.books.length,3);
  local.set=set;
  await client.refreshSettings();
  for(const info of [{...reset,version:2},{...reset,cleared_at:cutoff+1000000},undefined]){
    remote.reading_reset=info;
    await assert.rejects(client.refreshSettings());
    assert.equal(data[CLOUD_KEY].readingReset.version,4);
    assert.deepEqual(data.books.map(b=>b.id),['new']);
  }
});
