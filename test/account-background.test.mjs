import test from 'node:test';
import assert from 'node:assert/strict';
import {finishAccountTab} from '../src/account-background.mjs';
const origin='chrome-extension://'+'a'.repeat(32)+'/';
const url='https://swordlab.dev/account/?transport=tab#orna-callback=test';
const flow={tabId:10,sourceTabId:3,windowId:7};
function fixture({library=true,foreign=false,changed=false}={}){
 const tabs=new Map([[10,{id:10,windowId:7,url:changed?'https://example.test/':url}],[3,{id:3,windowId:7,url:origin+'src/account.html'}]]);
 if(library)tabs.set(5,{id:5,windowId:foreign?9:7,url:origin+'src/library.html#settings'});
 const calls=[];
 const api={runtime:{getURL:path=>origin+path},tabs:{get:async id=>{if(!tabs.has(id))throw Error('closed');return {...tabs.get(id)};},query:async({windowId})=>[...tabs.values()].filter(t=>t.windowId===windowId),update:async(id,props)=>{calls.push(['update',id,props]);Object.assign(tabs.get(id),props);},remove:async id=>{calls.push(['remove',id]);tabs.delete(id);}}};
 return {api,calls,tabs};
}
test('successful normal tab login reuses library in the same window and closes both account tabs',async()=>{
 const x=fixture();
 await finishAccountTab(x.api,{flow,result:{state:'signed-in'}},url);
 assert.deepEqual(x.calls,[['update',5,{active:true,url:origin+'src/library.html#signed-in'}],['remove',10],['remove',3]]);
});
test('if there is no library in this window, replace the login tab instead of switching windows',async()=>{
 const x=fixture({foreign:true});
 await finishAccountTab(x.api,{flow,result:{state:'signed-in'}},url);
 assert.deepEqual(x.calls,[['update',10,{active:true,url:origin+'src/library.html#signed-in'}],['remove',3]]);
});
test('failed login returns to a localized account error; unrelated navigation stays untouched',async()=>{
 const x=fixture();
 await finishAccountTab(x.api,{flow,error:'invalid_grant'},url);
 assert.deepEqual(x.calls,[['update',10,{active:true,url:origin+'src/account.html#login-error=invalid_grant'}],['remove',3]]);
 const y=fixture({changed:true});
 await finishAccountTab(y.api,{flow,result:{state:'signed-in'}},url);
 assert.deepEqual(y.calls,[]);
});

test('explicit trial login intent returns to account page for confirmation, not automatic activation',async()=>{
 const x=fixture();
 await finishAccountTab(x.api,{flow:{...flow,trialIntent:true},result:{state:'signed-in'}},url);
 assert.deepEqual(x.calls,[['update',10,{active:true,url:origin+'src/account.html#trial'}],['remove',3]]);
});
