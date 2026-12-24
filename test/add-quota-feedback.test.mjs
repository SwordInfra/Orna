import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createAddQuotaFeedback,installPopupAddFeedback} from '../src/add-quota-feedback.mjs';
import {LIBRARY_KEY} from '../src/cloud-library.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {BOOK_INDEX} from '../src/record-store.mjs';
const flush=()=>new Promise(r=>setTimeout(r,0));
function fixture(){
 const data={'book:new':{id:'new',tracked:true},[LIBRARY_KEY]:{mode:'orna_cloud',pending:{key:{mutation_id:'m',payload:{kind:'record'}}},quotaRejected:{}},[PDF_STORAGE_KEY]:{enabled:true,records:{}},[BOOK_INDEX]:[{id:'new'},{id:'old'}]};
 const listeners=[];const api={storage:{local:{get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])]))},onChanged:{addListener:fn=>listeners.push(fn)}}};
 const update=(key,value)=>{data[key]=value;listeners.forEach(fn=>fn({[key]:{}},'local'));};
 const quota=(id,at)=>update(LIBRARY_KEY,{...data[LIBRARY_KEY],quotaRejected:{key:{bookId:id,mutationId:'m',at}}});
 return {api,data,update,quota};
}
test('addition feedback is only for current operation and observed server rejection, never a stale or unrelated error',async()=>{
 const f=fixture(),events=[];
 const watch=createAddQuotaFeedback(f.api,{onChange:(id,reason)=>events.push([id,reason])});
 f.quota('old',120);await flush();assert.deepEqual(events,[]);
 watch.track('new',100);await flush();assert.deepEqual(events,[]);
 f.quota('new',90);await flush();assert.deepEqual(events,[]);
 f.quota('new',120);await flush();assert.deepEqual(events,[['new','records']]);
 f.update(PDF_STORAGE_KEY,{enabled:true,records:{new:{status:'error',reason:'storage_quota_exceeded',checkedAt:121}}});await flush();
 assert.deepEqual(events.at(-1),['new','both']);
 f.update(PDF_STORAGE_KEY,{enabled:true,records:{new:{status:'uploading',reason:'storage_quota_exceeded',checkedAt:121}}});await flush();
 assert.deepEqual(events.at(-1),['new','both'],'retry does not imply upload success');
 f.update(PDF_STORAGE_KEY,{enabled:true,records:{new:{status:'stored',checkedAt:122}}});await flush();assert.deepEqual(events.at(-1),['new','records']);
 f.update(LIBRARY_KEY,{mode:'orna_cloud',pending:{},quotaRejected:{}});await flush();assert.deepEqual(events.at(-1),['new',null]);
 watch.clear();f.quota('new',150);await flush();assert.deepEqual(events.at(-1),['new',null]);
});
test('popup yellow state, local success, true error and normal state remain distinct',async()=>{
 const doc=new JSDOM(await readFile('src/popup.html','utf8')).window.document;
 const ui=installPopupAddFeedback(doc);
 ui.render('records');assert.equal(doc.querySelector('#add-current').classList.contains('is-local-only'),true);
 assert.equal(doc.querySelector('#add-current').textContent,'已添加到本地');
 assert.equal(doc.querySelector('#add-quota-feedback').hidden,false);
 assert.match(doc.querySelector('#add-quota-feedback p').textContent,/上限/);
 assert.equal(doc.querySelector('#add-quota-feedback a').href,'https://swordlab.dev/console/orna/subscription/');
 doc.querySelector('#add-quota-feedback button').click();assert.equal(doc.querySelector('#add-quota-feedback').hidden,true);
 ui.render('records');assert.equal(doc.querySelector('#add-quota-feedback').hidden,true);
 ui.clear();assert.equal(doc.querySelector('#add-current').classList.contains('is-local-only'),false);
 ui.error('添加失败');assert.equal(doc.querySelector('#add-quota-feedback').dataset.kind,'error');
 assert.equal(doc.querySelector('#add-quota-feedback a').hidden,true);
});

test('feedback reads only the added book alongside quota state and clears it on deletion',async()=>{
 const f=fixture(),events=[],reads=[];
 const get=f.api.storage.local.get;
 f.api.storage.local.get=keys=>{reads.push(...keys);return get(keys);};
 const watch=createAddQuotaFeedback(f.api,{onChange:(...args)=>events.push(args)});
 f.quota('new',150);
 watch.track('new',100);
 await flush();
 assert.deepEqual(events,[['new','records']]);
 assert.ok(!reads.includes(BOOK_INDEX));
 assert.ok(reads.includes('book:new'));
 f.update('book:new',undefined);
 await flush();
 assert.deepEqual(events.at(-1),['new',null]);
});
