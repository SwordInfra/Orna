import test from 'node:test';
import assert from 'node:assert/strict';
import {focusOpenRecord} from '../src/open-record.mjs';

const pdf={tracked:true,kind:'pdf',url:'file:///tmp/book.pdf'};
const web={tracked:true,kind:'web',url:'https://example.test/article#one'};
function browser(tabs, {minimized=false}={}){
  const calls=[];
  const api={
    tabs:{
      query:async()=>tabs,
      get:async id=>{const tab=tabs.find(t=>t.id===id);if(!tab)throw Error('No tab');return tab;},
      update:async(id,change)=>{calls.push(['tab',id,change]);return {...tabs.find(t=>t.id===id),...change};}
    },
    windows:{
      get:async id=>({id,state:minimized?'minimized':'normal'}),
      update:async(id,change)=>calls.push(['window',id,change])
    }
  };
  return {api,calls};
}
test('PDF matches page fragment, chooses most recently accessed tab and restores minimized window without navigation',async()=>{
  const {api,calls}=browser([
    {id:1,windowId:1,url:pdf.url+'#page=2',lastAccessed:10},
    {id:2,windowId:7,url:pdf.url+'#page=90',lastAccessed:20},
    {id:3,windowId:7,url:pdf.url+'?other=1',lastAccessed:30}
  ],{minimized:true});
  assert.equal(await focusOpenRecord(pdf,api),true);
  assert.deepEqual(calls,[['tab',2,{active:true}],['window',7,{state:'normal'}],['window',7,{focused:true}]]);
});
test('web query and hash are preserved; a navigation away is not a match',async()=>{
  const {api,calls}=browser([
    {id:1,windowId:1,url:web.url,pendingUrl:'https://example.test/elsewhere'},
    {id:2,windowId:1,url:'https://example.test/article#two'},
    {id:3,windowId:1,url:'https://example.test/article?mode=1#one'}
  ]);
  assert.equal(await focusOpenRecord(web,api),false);
  assert.deepEqual(calls,[]);
});
test('a matching pending URL is reused even before the first navigation commits',async()=>{
  const {api,calls}=browser([{id:3,windowId:2,url:'about:blank',pendingUrl:web.url}]);
  assert.equal(await focusOpenRecord(web,api),true);
  assert.deepEqual(calls,[['tab',3,{active:true}],['window',2,{focused:true}]]);
});
test('suffixless legacy online PDF matches page fragments, but not query changes',async()=>{
  const book={...pdf,url:'https://example.test/download?id=2'};
  const {api,calls}=browser([{id:3,windowId:2,url:book.url+'#page=17'},{id:4,windowId:2,url:'https://example.test/download?id=3'}]);
  assert.equal(await focusOpenRecord(book,api),true);
  assert.deepEqual(calls,[['tab',3,{active:true}],['window',2,{focused:true}]]);
});
test('closed or navigated tabs are skipped; focus failure on a still matching tab is not a reason to duplicate it',async()=>{
  const tabs=[{id:1,windowId:1,url:web.url,lastAccessed:20},{id:2,windowId:2,url:web.url,lastAccessed:10}];
  const {api,calls}=browser(tabs);
  const original=api.tabs.update;
  api.tabs.update=async(id,change)=>{
    if(id===1){tabs.shift();throw Error('No tab');}
    return original(id,change);
  };
  assert.equal(await focusOpenRecord(web,api),true);
  assert.deepEqual(calls,[['tab',2,{active:true}],['window',2,{focused:true}]]);
  api.windows.update=async()=>{throw Error('Cannot focus');};
  await assert.rejects(focusOpenRecord(web,api),/Cannot focus/);
});

test('direct Reader reuses only a top-level tab of the same record and account session',async()=>{
  const base='chrome-extension://test/src/reader/reader.html',book={...pdf,id:'record'};
  const route={base,accessId:'current'};
  const {api,calls}=browser([
    {id:1,windowId:1,url:base+'?record=record&session=old',lastAccessed:100},
    {id:2,windowId:1,url:base+'?record=record&session=current',lastAccessed:10},
    {id:3,windowId:1,url:base+'?record=other&session=current',lastAccessed:200}
  ]);
  assert.equal(await focusOpenRecord(book,api,undefined,route),true);
  assert.deepEqual(calls,[['tab',2,{active:true}],['window',1,{focused:true}]]);
  assert.equal(await focusOpenRecord(book,api),false,'a session is required to focus a direct Reader route');
});

test('eligible PDF continue reading does not reuse an ordinary native PDF tab',async()=>{
 const book={...pdf,id:'record'},route={base:'chrome-extension://test/src/reader/reader.html',accessId:'current'};
 const {api,calls}=browser([{id:1,windowId:1,url:pdf.url+'#page=2'}]);
 assert.equal(await focusOpenRecord(book,api,undefined,route),false);
 assert.deepEqual(calls,[]);
});

test('a PDF tab navigating to another document is never reused',async()=>{
 const book={...pdf,id:'record'};
 const {api,calls}=browser([{id:1,windowId:1,url:pdf.url,pendingUrl:'https://example.test/other.pdf'}]);
 assert.equal(await focusOpenRecord(book,api),false);
 assert.deepEqual(calls,[]);
});

test('reuse only a live MIME reader for the exact account and record, never a replacement at the same URL',async()=>{
 const book={...pdf,id:'record',firstOpenedAt:10},route={base:'chrome-extension://test/src/reader/reader.html',accessId:'a'};
 const {api,calls}=browser([{id:1,windowId:1,url:pdf.url}]);
 let binding={accessId:'a',recordId:'record',createdAt:9};
 api.runtime={sendMessage:async m=>{assert.equal(m.tabId,1);return binding;}};
 assert.equal(await focusOpenRecord(book,api,undefined,route),false);
 binding.createdAt=10;binding.accessId='b';
 assert.equal(await focusOpenRecord(book,api,undefined,route),false);
 binding.accessId='a';
 assert.equal(await focusOpenRecord(book,api,undefined,route),true);
 assert.equal(calls.length,2);
});
