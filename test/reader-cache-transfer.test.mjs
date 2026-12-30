import test from 'node:test';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {connectCache,createCacheTransfer,receiveCachedPdf} from '../src/reader/cache-transfer.mjs';

const readerUrl='chrome-extension://ext/src/reader/reader.html',reader={type:'window',url:readerUrl};
const book={id:'book',firstOpenedAt:10},source={scope:'A',key:'k'.repeat(43),cacheVersion:'v'.repeat(43)};
const bytes=()=>new Uint8Array([37,80,68,70]);

function fixture(t,check=async()=>true){
  const worker=new EventTarget(),account=new AbortController();
  const transfer=createCacheTransfer({worker,readerUrl,signal:account.signal,check,ttl:1000});
  t.after(()=>account.abort());
  function relay(data,ports,client=reader){
    let pending;
    worker.dispatchEvent(Object.assign(new Event('message'),{
      data,ports,source:client,waitUntil(task){pending=task;}
    }));
    return pending;
  }
  async function probe(ticket,client){
    let reply;
    const port={postMessage(data){reply=data;},close(){}};
    await relay({type:'orna-reader-cache',ticket},[port],client);
    return reply?.bytes;
  }
  function offer(load=async()=>bytes()){
    transfer.prepare(7,book,source,load);
    return transfer.offer(7,book,source);
  }
  const receive=ticket=>receiveCachedPdf(ticket,new AbortController().signal,{postMessage:relay},5000);
  function connect(client){
    let done;
    const connection=connectCache({postMessage(data,ports){done=relay(data,ports,client);}});
    t.after(()=>connection.port.close());
    return {...connection,done};
  }
  return {transfer,account,offer,probe,receive,connect};
}

test('a preconnected Reader receives the buffer once only after a matching open',async t=>{
  const check=t.mock.fn(async()=>true),payload=bytes();
  const {transfer,connect,probe}=fixture(t,check);
  transfer.prepare(7,book,source,async()=>payload);
  const connection=connect(),{nonce}=connection;
  assert.equal(transfer.offer(8,book,source,nonce),undefined);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(check.mock.callCount(),0);
  assert.deepEqual(payload,bytes());
  assert.equal(transfer.offer(7,book,source,nonce),nonce);
  assert.equal(transfer.offer(7,book,source,nonce),undefined);
  assert.equal(await probe(nonce),undefined);
  await connection.done;
  assert.equal(check.mock.callCount(),1);
  assert.equal(payload.byteLength,0);
  assert.deepEqual(await receiveCachedPdf(connection,new AbortController().signal,null,5000),bytes());
});

test('a fresh grant and verified bytes are required to return a saved opening canvas',async t=>{
  let allowed=true;
  const {transfer,connect,receive}=fixture(t,async()=>allowed);
  async function open(){
    transfer.prepare(7,book,source,async verified=>{verified('same-bytes');return bytes();});
    const connection=connect();
    assert.equal(transfer.offer(7,book,source,connection.nonce),connection.nonce);
    if(allowed)assert.deepEqual(await receive(connection),bytes());
    else await assert.rejects(receive(connection));
    return connection.canvas;
  }
  const {image,reply}=await open();
  assert.equal(image,undefined);
  const value={key:'page',png:bytes().buffer};
  reply.ref();
  const saved=once(reply,'close');
  reply.postMessage(value);
  await saved;
  allowed=false;
  assert.equal(await open(),undefined);
  allowed=true;
  const next=await open();
  assert.deepEqual(next.image,value);
  next.reply.close();
  transfer.clear(book.id);
  const fresh=await open();
  assert.equal(fresh.image,undefined);
  fresh.reply.close();
});

test('a different nonce or non-Reader port falls back to a fresh single-use ticket',async t=>{
  for(const client of [reader,{...reader,url:readerUrl+'?other'},{...reader,type:'worker'}]){
    const {transfer,connect,receive}=fixture(t);
    transfer.prepare(7,book,source,async()=>bytes());
    const connection=connect(client),nonce=client===reader?crypto.randomUUID():connection.nonce;
    const ticket=transfer.offer(7,book,source,nonce);
    assert.equal(typeof ticket,'string');
    assert.notEqual(ticket,nonce);
    assert.notEqual(ticket,connection.nonce);
    await connection.done;
    assert.deepEqual(await receive(ticket),bytes());
  }
});

test('revocation during the live check denies a preconnected Reader',async t=>{
  const {transfer,connect,receive}=fixture(t,async()=>{transfer.clear(book.id);return true;});
  const payload=bytes();
  transfer.prepare(7,book,source,async()=>payload);
  const connection=connect();
  assert.equal(transfer.offer(7,book,source,connection.nonce),connection.nonce);
  await assert.rejects(receive(connection));
  assert.deepEqual(payload,bytes());
});

test('an expired connection releases the worker and signals a lost channel',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {transfer,connect}=fixture(t);
  transfer.prepare(7,book,source,async()=>bytes());
  const connection=connect();
  t.mock.timers.tick(1001);
  await connection.done;
  assert.equal(transfer.offer(7,book,source,connection.nonce),undefined);
  const pending=receiveCachedPdf(connection,new AbortController().signal,null,5);
  t.mock.timers.tick(5);
  assert.equal(await pending,undefined);
});

test('only the matching tab, book incarnation and original grant can issue a ticket',t=>{
  const {transfer}=fixture(t);
  transfer.prepare(7,book,source,async()=>bytes());
  assert.equal(transfer.offer(8,book,source),undefined);
  assert.equal(transfer.offer(7,{...book,id:'other'},source),undefined);
  assert.equal(transfer.offer(7,{...book,firstOpenedAt:11},source),undefined);
  assert.equal(transfer.offer(7,book,{...source}),undefined);
  assert.equal(typeof transfer.offer(7,book,source),'string');
  assert.equal(transfer.offer(7,book,source),undefined);
});

test('only the Reader can claim bytes and the transfer is single-use even during loading',async t=>{
  const {offer,probe,receive}=fixture(t,async(tab,grant)=>tab===7&&grant===source);
  const pending=Promise.withResolvers(),ticket=offer(()=>pending.promise);
  assert.equal(await probe(ticket,{...reader,url:readerUrl+'?other'}),undefined);
  assert.equal(await probe(ticket,{...reader,type:'worker'}),undefined);
  assert.equal(await probe(ticket+'x'),undefined);
  const first=receive(ticket),second=probe(ticket),payload=bytes();
  pending.resolve(payload);
  assert.deepEqual(await first,bytes());
  assert.equal(payload.byteLength,0,'the original buffer was transferred');
  assert.equal(await second,undefined);
  assert.equal(await probe(ticket),undefined);
});

test('expiry, removal, reset and sign-out revoke an outstanding transfer',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {transfer,account,offer,probe}=fixture(t);
  for(const revoke of [()=>t.mock.timers.tick(1001),()=>transfer.clear(book.id),()=>transfer.clear(),()=>account.abort()]){
    const ticket=offer();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(typeof ticket,'string');
    revoke();
    assert.equal(await probe(ticket),undefined);
  }
});

test('a reset or removal during a successful live check denies the transfer',async t=>{
  for(const id of [undefined,book.id]){
    const {transfer,offer,receive}=fixture(t,async()=>{transfer.clear(id);return true;});
    const payload=bytes();
    await assert.rejects(receive(offer(async()=>payload)));
    assert.deepEqual(payload,bytes(),'no buffer transferred');
  }
});

test('expiry or opening another book during a valid transfer permits a local retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const expire of [true,false]){
    const {transfer,offer,receive}=fixture(t,async()=>{
      if(expire)t.mock.timers.tick(1001);
      else transfer.prepare(8,{...book,id:'other'},source,async()=>bytes());
      return true;
    });
    const payload=bytes();
    assert.equal(await receive(offer(async()=>payload)),null);
    assert.deepEqual(payload,bytes(),'no stale buffer transferred');
    if(!expire)assert.equal(typeof transfer.offer(8,{...book,id:'other'},source),'string');
  }
});

test('a failed live check or a Reader abort must not fall back to downloading',async t=>{
  const {offer,receive}=fixture(t,async()=>false);
  await assert.rejects(receive(offer()));
  const reader=new AbortController();
  const pending=receiveCachedPdf('ticket',reader.signal,{postMessage(){}});
  reader.abort();
  await assert.rejects(pending,{name:'AbortError'});
});

test('cache miss and unavailable, broken or silent service workers permit a local retry',async t=>{
  const {offer,receive}=fixture(t);
  assert.equal(await receive(offer(async()=>undefined)),null);
  const {signal}=new AbortController();
  for(const controller of [null,{postMessage(){throw Error('closed');}},{postMessage(){}}])
    assert.equal(await receiveCachedPdf('ticket',signal,controller,5),undefined);
});

test('a second book cannot steal an issued ticket or start another speculative read',async t=>{
  const {transfer,offer,receive}=fixture(t),load=t.mock.fn(async()=>bytes());
  const ticket=offer();
  await new Promise(resolve=>setImmediate(resolve));
  transfer.prepare(8,{...book,id:'new'},source,load);
  assert.equal(transfer.offer(8,{...book,id:'new'},source),undefined);
  assert.deepEqual(await receive(ticket),bytes());
  assert.equal(load.mock.callCount(),0);
});
