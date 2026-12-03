import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readPolicyRows,policyConfirmed} from './policy-state.mjs';
const nonce='a'.repeat(32),id='b'.repeat(32);
const meta={id,source:'https://swordlab.dev/products/orna/download/ci/'+nonce+'/*',assetSource:'https://assets.swordlab.dev/orna/crx-ci/'+nonce+'/*',r2Source:'https://'+'c'.repeat(32)+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/'+nonce+'/*'};
const sources=[meta.source,meta.assetSource,meta.r2Source];
function fixture({values=sources,allow=[id],status='OK',scope='Current user',level='Mandatory',source='Platform',raw=false,expand=false}={}){
 const doc=new JSDOM('<body><policy-table></policy-table></body>').window.document;
 const table=doc.querySelector('policy-table').attachShadow({mode:'open'});
 for(const [name,value] of [['ExtensionInstallSources',values],['ExtensionInstallAllowlist',allow]]){
  const row=doc.createElement('policy-row');table.append(row);
  const root=row.attachShadow({mode:'open'});
  root.innerHTML='<div class="policy row"><span id="name"></span><div class="value"></div><div class="source"></div><div class="scope"></div><div class="level"></div><div class="messages"></div><button class="toggle">Show More</button></div>';
  const set=(sel,text)=>root.querySelector(sel).textContent=text;
  set('#name',name);set('.value',JSON.stringify(value).length>256?JSON.stringify(value).slice(0,256)+'…':JSON.stringify(value));
  set('.source',source);set('.scope',scope);set('.level',level);set('.messages',status);
  if(raw)row.policy={name,value};
  if(expand)root.querySelector('.toggle').addEventListener('click',()=>{
   const details=doc.createElement('div');details.className='value row';const cell=doc.createElement('div');cell.className='value';cell.textContent=JSON.stringify(value,null,2);details.append(cell);root.append(details);
  });
 }
 return doc;
}
test('reads full structured values, not the 256-character browser summary',()=>{
 const doc=fixture({raw:true});
 assert.ok(doc.querySelector('policy-table').shadowRoot.querySelector('policy-row').shadowRoot.querySelector('.value').textContent.endsWith('…'));
 assert.equal(policyConfirmed(readPolicyRows(doc),meta),true);
});
test('expands rows when only truncated summary and full details are exposed',()=>{
 const doc=fixture({expand:true});
 readPolicyRows(doc);
 const rows=readPolicyRows(doc);
 assert.deepEqual(rows.find(r=>r.name==='ExtensionInstallSources').value,sources);
 assert.equal(policyConfirmed(rows,meta),true);
});
test('fails closed on incomplete, incorrect, extra, duplicate, or inactive policies',()=>{
 for(const options of [{},{raw:true,values:sources.slice(0,2)},{raw:true,values:[...sources,'https://evil.example/*']},{raw:true,values:[sources[0],sources[0],sources[2]]},{raw:true,allow:[id,'c'.repeat(32)]},{raw:true,status:'Error'},{raw:true,scope:'Machine'},{raw:true,level:'Recommended'},{raw:true,source:'Cloud'}]){
  assert.equal(policyConfirmed(readPolicyRows(fixture(options)),meta),false,JSON.stringify(options));
 }
 const valid=readPolicyRows(fixture({raw:true}));assert.equal(policyConfirmed([...valid,valid[0]],meta),false);
});


test('Edge-style light DOM policy rows expose complete JSON through expanded detail',()=>{
 const doc=new JSDOM('<body><div class="policy-table"></div></body>').window.document;
 for(const [name,value] of [['ExtensionInstallSources',sources],['ExtensionInstallAllowlist',[id]]]){
  const row=doc.createElement('div');row.className='policy-data';doc.querySelector('.policy-table').append(row);
  row.innerHTML='<div class="policy row"><div class="name"></div><div class="value"></div><div class="source">Platform</div><div class="scope">Current user</div><div class="level">Mandatory</div><div class="status">OK</div><button class="show-more">Show More</button></div>';
  row.querySelector('.name').textContent=name;
  row.querySelector('.value').textContent=JSON.stringify(value).slice(0,256)+(JSON.stringify(value).length>256?'…':'');
  row.querySelector('button').onclick=()=>{const detail=doc.createElement('div');detail.className='value row';const cell=doc.createElement('div');cell.className='value';cell.textContent=JSON.stringify(value);detail.append(cell);row.append(detail);};
 }
 readPolicyRows(doc);
 assert.equal(policyConfirmed(readPolicyRows(doc),meta),true);
});

function edgeTable({values=sources,status='OK',expand=true}={}){
 const doc=new JSDOM('<body><div id="chrome-table" role="table" aria-label="Microsoft Edge Policies"></div></body>').window.document;
 const table=doc.querySelector('#chrome-table');
 for(const [name,value] of [['ExtensionInstallAllowlist',[id]],['ExtensionInstallSources',values]]){
  const row=doc.createElement('div');row.className='c01111 c01134 entry';row.setAttribute('role','row');
  row.innerHTML='<span role="rowheader"><a></a></span><span role="cell"></span><span role="cell">Platform</span><span role="cell">Current user</span><span role="cell">Mandatory</span><span role="cell"></span><span role="cell"><button></button></span>';
  row.querySelector('a').textContent=name;
  const cells=row.querySelectorAll('[role="cell"]'),full=JSON.stringify(value);
  cells[0].textContent=full.length>256?full.slice(0,256)+'…':full;cells[0].title=cells[0].textContent;
  cells[4].textContent=status;
  const button=row.querySelector('button');button.setAttribute('aria-label','Show more for '+name);
  button.onclick=()=>{
   if(!expand)return;
   button.setAttribute('aria-label','Show less for '+name);
   const detail=doc.createElement('div');detail.innerHTML='<div role="row"><span role="rowheader">Value</span><span role="cell"><pre></pre></span></div>';
   detail.querySelector('pre').textContent=JSON.stringify(value,null,2);row.after(detail);
  };
  table.append(row,doc.createElement('hr'));
 }
 return doc;
}
test('actual Edge role-based rows with truncated title require their own expanded JSON',()=>{
 const doc=edgeTable();
 assert.equal(policyConfirmed(readPolicyRows(doc),meta),false);
 assert.equal(policyConfirmed(readPolicyRows(doc),meta),true);
});
test('actual Edge rows reject wrong status, extra source and unexpanded values',()=>{
 for(const opts of [{status:'Error'},{values:[...sources,'https://wrong.example/*']},{expand:false}]){
  const doc=edgeTable(opts);readPolicyRows(doc);assert.equal(policyConfirmed(readPolicyRows(doc),meta),false);
 }
});

test('live reload requires the same browser process and only accepts the expected effective policies',async()=>{
 const {refreshLivePolicy}=await import('./policy-state.mjs');
 const calls=[];
 const pid=321;
 let count=0;
 await refreshLivePolicy({
  processId:()=>pid,
  reload:async()=>calls.push('reload'),
  wait:async predicate=>{assert.equal(await predicate(),false);assert.equal(await predicate(),true);},
  read:async()=>++count===1?[]:readPolicyRows(fixture({raw:true})),
  meta
 });
 assert.deepEqual(calls,['reload']);
 await assert.rejects(refreshLivePolicy({
  processId:(()=>{let n=0;return ()=>++n===1?pid:pid+1;})(),
  reload:async()=>{},
  wait:async predicate=>{await predicate();},
  read:async()=>readPolicyRows(fixture({raw:true})),meta
 }),/browser process/);
});
