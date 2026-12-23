import test from 'node:test';
import assert from 'node:assert/strict';
import {chatSource,readChatPages,chatMessages} from '../src/reader/chat-context.mjs';

test('only an online source can supply a link and the request omits signed parameters, fragments and paths to private files',()=>{
 const link=(downloadUrl,sourceKind='online')=>chatSource({downloadUrl,sourceKind});
 assert.equal(link('https://papers.example.org/paper.pdf?token=secret#page=9'),'https://papers.example.org/paper.pdf');
 for(const value of ['file:///private/file.pdf','blob:https://test.example/secret','https://alice:secret@test.example/a.pdf','http://localhost/a.pdf','http://192.168.1.1/a.pdf','https://host.local/a.pdf','http://[::1]/a.pdf','broken'])assert.equal(link(value),'');
 for(const kind of ['local','cloud','unknown'])assert.equal(link('https://private.example/signed-path.pdf?key=secret',kind),'');
});
test('bounded context favors the current, requested and quoted pages, with no cleanup of displayed pages',async()=>{
 const reads=[],cleaned=[];
 const pdf={numPages:20000,getPage:async n=>{
  reads.push(n);
  return {getTextContent:async()=>({items:[{str:'text '+n},{str:'x'.repeat(30000)}]}),cleanup:()=>cleaned.push(n)};
 }};
 const pages=await readChatPages({pdf,current:201,quote:{page:8},question:'对比第 99 页',isActive:n=>n===201});
 assert.ok(reads.length<=8);
 for(const n of [8,201,99,1])assert.ok(pages.some(p=>p.page===n&&p.text.startsWith('text '+n)));
 assert.ok(!cleaned.includes(201)&&cleaned.includes(99));
 assert.ok(pages.reduce((total,p)=>total+p.text.length,0)<=24000);
});
test('damaged pages and images do not invent text, cancellation stops additional reads',async()=>{
 const pdf={numPages:3,getPage:async n=>{
  if(n===1)throw Error('damaged');
  return {getTextContent:async()=>({items:n===3?[{str:'real text'}]:[{}]})};
 }};
 assert.deepEqual(await readChatPages({pdf,current:2}),[{page:3,text:'real text'}]);
 const controller=new AbortController();
 controller.abort();
 await assert.rejects(readChatPages({pdf,current:1,signal:controller.signal}),{name:'AbortError'});
});
test('each request has page evidence, the user question and only bounded recent history',()=>{
 const meta={url:'https://example.org/book.pdf',page:24,total:250,language:'ja',pages:[{page:24,text:'Evidence'}]};
 const initial=chatMessages(meta);
 assert.equal(initial.length,1);
 assert.match(initial[0].content,/https:\/\/example.org\/book.pdf/);
 assert.match(initial[0].content,/Evidence/);
 assert.match(initial[0].content,/ja/);
 const history=Array.from({length:30},(_,i)=>({question:'older '+i,answer:('answer '+i+' ')+'x'.repeat(14000)}));
 const messages=chatMessages({...meta,history,question:'Why?',quote:{text:'relevant quote',page:6,endPage:7}});
 assert.equal(messages[0].role,'user');
 assert.ok(messages.length<=21);
 assert.ok(messages.every(m=>m.content.length<=60000));
 assert.ok(messages.reduce((n,m)=>n+m.content.length,0)<=115000);
 assert.match(JSON.stringify(messages),/answer 29 /);
 assert.doesNotMatch(JSON.stringify(messages),/answer 0 /);
 assert.match(messages.at(-1).content,/Why\?/);
 assert.match(messages.at(-1).content,/relevant quote/);
 assert.match(messages.at(-1).content,/Evidence/);
});
