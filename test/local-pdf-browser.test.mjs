import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalPdfBrowser, localPdfDirectory} from '../src/local-pdf-browser.mjs';

function event(){
  const listeners=new Set();
  return {addListener(fn){listeners.add(fn)},removeListener(fn){listeners.delete(fn)},emit(...args){for(const fn of [...listeners])fn(...args)},listeners};
}
test('local browse starts from most recently saved local PDF directory, otherwise filesystem root',()=>{
  assert.equal(localPdfDirectory([]),'file:///');
  assert.equal(localPdfDirectory([
    {url:'file:///C:/Docs/A.pdf',lastOpenedAt:1},
    {url:'https://example.com/a.pdf',lastOpenedAt:999},
    {url:'file:///C:/My%20Books/B.PDF',lastOpenedAt:2}
  ]),'file:///C:/My%20Books/');
});
test('only the dedicated browsing tab can select a PDF, then restores the owning tab',async()=>{
  const selected=[], errors=[], created=[],activated=[],removed=[];
  const onUpdated=event(),onRemoved=event();
  let allowed=true;
  const api={extension:{isAllowedFileSchemeAccess:async()=>allowed},tabs:{
    onUpdated,onRemoved,getCurrent:async()=>({id:1,windowId:2}),
    create:async args=>{created.push(args);return {id:3}},
    update:async(id,args)=>activated.push([id,args]),
    remove:async id=>{removed.push(id);onRemoved.emit(id)}
  }};
  const browser=createLocalPdfBrowser({api,onSelect:url=>selected.push(url),onError:error=>errors.push(error)});
  await browser.open('file:///tmp/');
  assert.deepEqual(created,[{url:'file:///tmp/',windowId:2,active:true}]);
  onUpdated.emit(4,{status:'complete'},{url:'file:///tmp/ignored.pdf'});
  onUpdated.emit(3,{status:'complete'},{url:'file:///tmp/folder/'});
  onUpdated.emit(3,{status:'loading'},{url:'file:///tmp/B.pdf'});
  assert.deepEqual(selected,[]);
  onUpdated.emit(3,{status:'complete'},{url:'file:///tmp/B.pdf#page=2'});
  await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(selected,['file:///tmp/B.pdf']);
  assert.deepEqual(activated,[[1,{active:true}]]);
  assert.deepEqual(removed,[3]);
  assert.equal(onUpdated.listeners.size,0);
  await browser.open('file:///tmp/');
  onRemoved.emit(3);
  assert.equal(onUpdated.listeners.size,0);
  allowed=false;
  await assert.rejects(browser.open('file:///tmp/'),/允许访问文件网址/);
  assert.equal(errors.length,0);
});
