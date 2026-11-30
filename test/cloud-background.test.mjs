import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey} from '../src/cloud-progress.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
function event(){
  const listeners=[];
  return {addListener:fn=>listeners.push(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args))};
}
test('continue reading pulls selected online PDF before opening, but remains local-first offline',async()=>{
  const online={id:'online',tracked:true,kind:'pdf',type:'online',url:'https://example.test/a.pdf',progress:{version:2,page:5,updatedAt:1}};
  const local={...online,id:'local',type:'local',url:'file:///tmp/a.pdf'};
  const data={books:[online,local],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const order=[];
  let offline=false;
  const originalFetch=globalThis.fetch;
  const key=await recordKey('user',online);
  globalThis.fetch=async(url,options)=>{
    if(offline)throw Error('offline');
    order.push(url.split('/').at(-1));
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/pull')){
      assert.deepEqual(JSON.parse(options.body),{keys:[key]});
      return Response.json({records:[{key,page:86,revision:1}]});
    }
    assert.fail('unexpected network request '+url);
  };
  globalThis.chrome={
    storage:{local:{get:async k=>Object.fromEntries((Array.isArray(k)?k:[k]).map(key=>[key,data[key]])),set:async patch=>Object.assign(data,structuredClone(patch))}},
    permissions:{onAdded:event(),contains:async()=>false},
    extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>order.push(url)}
  };
  try{
    await import('../src/background.js?cloud-lifecycle');
    const open=bookId=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId},{},resolve));
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['settings','pull','https://example.test/a.pdf#page=86']);
    assert.equal(data.books[0].progress.page,86);
    order.length=0;
    assert.equal((await open('local')).ok,true);
    assert.deepEqual(order,['file:///tmp/a.pdf#page=5']);
    order.length=0;offline=true;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['https://example.test/a.pdf#page=86']);
  }finally{globalThis.fetch=originalFetch;}
});
