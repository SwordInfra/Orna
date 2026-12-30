import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createAnnotationBridge} from '../src/reader/annotation-bridge.mjs';
import {readHighlights,readerHighlights} from '../ios/Reader/annotations.mjs';

const pdf={fingerprints:['deedbaad',null],numPages:3},byteLength=16432;
const fingerprint=createHash('sha256').update('[["deedbaad",null],16432]').digest('hex');
const mark={id:'00000000-0000-4000-8000-000000000001',color:2,rects:[[1,-10,2,45.6,18],[3,0,0,20,34]]};
const data={version:2,items:[mark],fingerprint};
const read=(send,signal=new AbortController().signal,document=pdf)=>readHighlights({send,signal,pdf:document,byteLength});

test('native and extension use exactly the same PDF.js identity and send no document URL or account data',async t=>{
  const abort=new AbortController();
  t.after(()=>abort.abort());
  const extension=await new Promise(resolve=>{
    createAnnotationBridge({pdf,byteLength,recordId:'book',createdAt:42,accessId:'access',
      signal:abort.signal,command:async(_,payload)=>{resolve(payload.fingerprint);return {ok:true,items:[]};}});
  });
  assert.equal(extension,fingerprint);
  const calls=[];
  const result=await read(async(type,fields)=>{
    calls.push({type,fields});
    return JSON.stringify(data);
  });
  assert.deepEqual(calls,[{type:'annotations',fields:{identity:'[["deedbaad",null],16432]'}}]);
  assert.deepEqual(result,{version:2,items:[mark]});
  assert.deepEqual(await read(()=>JSON.stringify({version:0,fingerprint:null,items:[]})),{version:0,items:[]});
});

test('invalid synced highlights are rejected as a unit without exposing text or off-document geometry',async()=>{
  const invalid=[
    {...data,version:1.2},{...data,fingerprint:null},{...data,token:'bad'},{...data,items:[mark,mark]},
    {...data,items:Array.from({length:101},()=>({...mark,id:crypto.randomUUID()}))},
    ...[{text:'private'},{color:4},{id:'other'},{rects:[]},{rects:[[4,0,0,1,2]]},{rects:[[1,0,0,1,0]]},
        {rects:[[1,0,0,1,1e8]]},{rects:Array(513).fill([1,0,0,1,1])}].map(edit=>({...data,items:[{...mark,...edit}]}))
  ];
  for(const snapshot of invalid)assert.equal(await read(()=>JSON.stringify(snapshot)),null);
  assert.equal(await read(()=>JSON.stringify(data)+' '.repeat(32768)),null);
  assert.equal(await read(()=>'{'),null);
  assert.equal(await read(()=>{throw Error('offline');}),null);
});

test('a late highlight response cannot follow a replaced or closed PDF',async()=>{
  const abort=new AbortController(),document={...pdf};
  const send=()=>{document.fingerprints=['deadbeef',null];return JSON.stringify(data);};
  assert.equal(await read(send,abort.signal,document),null);
  assert.equal(await read(()=>{abort.abort();return JSON.stringify(data);},abort.signal),null);
  let called=false;
  assert.equal(await read(()=>{called=true;},abort.signal),null);
  assert.equal(called,false);
});

test('only presentation starts the shared request, and closing clears the retained index',async()=>{
  const abort=new AbortController();
  let calls=0,resolve;
  const session=readerHighlights({pdf,byteLength,signal:abort.signal,send:()=>{
    calls++;
    return new Promise(done=>{resolve=done;});
  }});
  assert.equal(calls,0);
  assert.equal(session.index,null);
  const pending=session.presented();
  assert.equal(session.presented(),pending);
  resolve(JSON.stringify(data));
  await pending;
  const index=session.index;
  assert.deepEqual(index.rows,[{id:mark.id,page:1,endPage:3,color:2}]);
  await session.presented();
  assert.equal(session.index,index);
  abort.abort();
  assert.equal(session.index,null);
  assert.equal(index.rows.length,0);
  assert.equal(index.locate(mark.id),null);
  await session.presented();
  assert.equal(calls,1);
});

test('late, rejected and replaced documents never install an index or restart the bridge',async()=>{
  for(const outcome of ['abort','failure','replace']){
    const abort=new AbortController(),copy={...pdf};
    let calls=0,resolve,reject;
    const session=readerHighlights({pdf:copy,byteLength,signal:abort.signal,send:()=>{
      calls++;
      return new Promise((ok,failed)=>{resolve=ok;reject=failed;});
    }});
    const pending=session.presented();
    if(outcome==='abort')abort.abort();
    if(outcome==='replace')copy.fingerprints=['beef',null];
    if(outcome==='failure')reject(Error('offline'));
    else resolve(JSON.stringify(data));
    await pending;
    await session.presented();
    assert.equal(session.index,null);
    assert.equal(calls,1);
  }
});

test('a broken PDF identity cannot delay or fail the main reader',async()=>{
  let accesses=0,calls=0;
  const broken={get fingerprints(){accesses++;throw Error('unavailable');}};
  const session=readerHighlights({pdf:broken,byteLength,signal:new AbortController().signal,send:()=>{calls++;}});
  assert.equal(session.index,null);
  assert.equal(accesses,0);
  await session.presented();
  assert.equal(session.index,null);
  assert.equal(calls,0);
});

test('losing PDF identity after load disables decorations without breaking page rendering',async()=>{
  const copy={...pdf},abort=new AbortController();
  const session=readerHighlights({pdf:copy,byteLength,signal:abort.signal,send:()=>JSON.stringify(data)});
  assert.equal(session.settled,false);
  await session.presented();
  assert.equal(session.settled,true);
  assert.equal(session.index.rows.length,1);
  Object.defineProperty(copy,'fingerprints',{get(){throw Error('closed');}});
  assert.equal(session.index,null);
  abort.abort();
});
