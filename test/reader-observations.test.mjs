import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpeningAnchor,createReaderObservations,readerInitialObservation} from '../src/reader/observations.mjs';
function harness(send){
  let now=1000,id=0;const timers=new Map(),sent=[];
  const writer=createReaderObservations({send:sample=>{sent.push(sample);return send?.(sample)??Promise.resolve({ok:true});},
    now:()=>now,schedule:(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},cancel:id=>timers.delete(id)});
  return {writer,sent,timers,async advance(ms){now+=ms;for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();}await Promise.resolve();await Promise.resolve();}};
}
test('continuous paging is coalesced without indefinitely postponing a local write',async()=>{
  const h=harness();h.writer.capture(1);await h.advance(100);h.writer.capture(2);await h.advance(80);
  assert.deepEqual(h.sent,[{page:2,operationAt:1100}]);
});
test('failed message retains original observation time; newer observations supersede retries',async()=>{
  let attempts=0;const h=harness(()=>++attempts===1?Promise.reject(Error('worker restart')):Promise.resolve({ok:true}));
  h.writer.capture(7);await h.advance(180);await h.advance(400);
  assert.deepEqual(h.sent,[{page:7,operationAt:1000},{page:7,operationAt:1000}]);
  const h2=harness(()=>Promise.reject(Error('worker restart')));
  h2.writer.capture(7);await h2.advance(180);h2.writer.capture(3);await h2.advance(400);
  assert.equal(h2.sent.at(-1).page,3);
});
test('pagehide sends pending progress synchronously and cancels further retries',async()=>{
  const h=harness(()=>Promise.reject(Error('closed')));
  h.writer.capture(8);h.writer.close({flush:true});
  assert.deepEqual(h.sent,[{page:8,operationAt:1000}]);
  await h.advance(1000);assert.equal(h.sent.length,1);assert.equal(h.timers.size,0);
  h.writer.capture(9);assert.equal(h.sent.length,1);
});
test('ordinary restored position is not a new observation; a rendered explicit anchor is',()=>{
  const a=readerInitialObservation('https://example.test/a.pdf#page=7',12,3);
  assert.equal(a.page,7);assert.equal(a.observe,true);
  assert.deepEqual(readerInitialObservation('https://example.test/a.pdf#page=7',12,7),{page:7,observe:false});
  assert.deepEqual(readerInitialObservation('https://example.test/a.pdf',12,3),{page:3,observe:false});
  assert.deepEqual(readerInitialObservation('https://example.test/a.pdf#page=99',12,3),{page:3,observe:false});
  assert.deepEqual(readerInitialObservation('https://example.test/a.pdf',12,undefined),{page:1,observe:false});
});

function readerHistory(href){
  const location={href},state={position:1},writes=[];
  const history={state,replaceState(s,_,next){
    assert.equal(s,state);
    writes.push(next);
    location.href=next;
  }};
  return {location,history,writes};
}
const route='chrome-extension://test/reader.html?record=b&session=s';

test('only a valid opening page is removed, preserving the route, metadata and newer navigations',()=>{
  const source=route+'#page=7&zoom=auto',env=readerHistory(source);
  createOpeningAnchor(source,50,7,env).painted();
  assert.deepEqual(env.writes,[route+'#zoom=auto']);
  for(const hash of ['','#page=0','#page=51','#page=2&page=7','#other=1']){
    assert.equal(createOpeningAnchor(route+hash,50,3,env),null);
  }
  env.location.href=source;
  const opening=createOpeningAnchor(source,50,3,env);
  opening.painted();
  env.location.href=route+'#page=9';
  opening.confirmed();
  assert.equal(env.location.href,route+'#page=9');
  assert.equal(env.writes.length,1);
});

test('first paint keeps an unsaved destination through immediate reload or a failed text layer',()=>{
  const source=route+'#page=7',env=readerHistory(source);
  const opening=createOpeningAnchor(source,50,28,env);
  opening.painted();
  // Until the text layer finishes no initial observation is emitted.
  assert.deepEqual(readerInitialObservation(env.location.href,50,28),{page:7,observe:true});
  assert.deepEqual(env.writes,[]);
  // A later successful write may coalesce the opening page with the next page.
  opening.confirmed();
  assert.deepEqual(env.writes,[route]);
  assert.deepEqual(readerInitialObservation(env.location.href,50,8),{page:8,observe:false});
  assert.deepEqual(readerInitialObservation(source,50,8),{page:7,observe:true});
  env.location.href=source;
  opening.confirmed();
  assert.deepEqual(env.writes,[route],'late replies cannot consume a new navigation');
});

test('already saved and early acknowledged positions still require a visible page',()=>{
  for(const saved of [7,28]){
    const env=readerHistory(route+'#page=7');
    const opening=createOpeningAnchor(env.location.href,50,saved,env);
    if(saved!==7)opening.confirmed();
    assert.deepEqual(env.writes,[]);
    opening.painted();
    assert.deepEqual(env.writes,[route]);
  }
});
