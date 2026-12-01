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

test('local availability checks only one byte of a saved file and cancels the body',async()=>{
  const {probeLocalPdf}=await import('../src/open-record.mjs');
  let cancelled=false,requests=0;
  const browser={extension:{isAllowedFileSchemeAccess:async()=>true}};
  const book={tracked:true,kind:'pdf',type:'local',url:'file:///tmp/%E4%B8%AD%E6%96%87%20.pdf'};
  const fetcher=async(url,options)=>{
    requests++;
    assert.equal(url,book.url);
    assert.equal(options.headers.Range,'bytes=0-0');
    assert.equal(options.credentials,'omit');
    return new Response(new ReadableStream({cancel(){cancelled=true;}}),{status:206});
  };
  assert.equal(await probeLocalPdf(book,browser,fetcher),true);
  assert.equal(cancelled,true);
  assert.equal(await probeLocalPdf(book,browser,async()=>{throw Error('missing');}),false);
  assert.equal(await probeLocalPdf(book,{extension:{isAllowedFileSchemeAccess:async()=>false}},fetcher),null);
  assert.equal(await probeLocalPdf({...book,url:'https://example.test/a.pdf'},browser,fetcher),false);
  assert.equal(requests,1);
});
