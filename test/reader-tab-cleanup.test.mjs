import test from 'node:test';
import assert from 'node:assert/strict';
import {closeFixtureTabs} from './reader-tab-cleanup.mjs';

test('fixture cleanup accepts a tab already closed by the browser, leaving unrelated tabs untouched',async()=>{
  const source='https://fixture.test/book.pdf';
  const tabs=new Map([[1,{id:1,url:source}],[2,{id:2,url:source+'#page=7'}],[3,{id:3,url:'https://fixture.test/book.pdf-other'}],[4,{id:4,url:'about:blank'}]]);
  const api={query:async()=>[...tabs.values()],remove:async id=>{
    tabs.delete(id);
    if(id===1)throw Error('No tab with id: 1.');
  }};
  await closeFixtureTabs(api,source);
  assert.deepEqual([...tabs.keys()],[3,4]);
});
test('fixture cleanup fails if an actual removal fails and the PDF tab remains',async()=>{
  const source='https://fixture.test/book.pdf',tab={id:1,url:source};
  await assert.rejects(closeFixtureTabs({query:async()=>[tab],remove:async()=>{throw Error('Removal failed');}},source),/Removal failed/);
});
