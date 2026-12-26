import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {installReaderRuntime} from '../src/reader/runtime.mjs';
import {chatCompletion} from '../src/reader/chat-client.mjs';

const config={configured:true,model:'deepseek-v4-flash',api_key:'sk-fixture-only-abcd'};
const question={role:'user',content:'Compare the results on page 7.'};
const chunk=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\r\n\r\n';
const end=chunk({},'stop')+'data: [DONE]\n\n';
function event(){
  const listeners=new Set();
  return {addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f),emit:(...args)=>[...listeners].map(f=>f(...args)),listeners};
}
const mimeSender={frameId:7,tab:{id:17,url:'https://example.test/a.pdf'},url:'chrome-extension://ext/src/reader/reader.html'};
// Exercise both ends of a fresh extension port, including sender verification.
function setup({sender={},permission=true,settings=async()=>Response.json(config),answer=async()=>new Response(chunk({content:'yes'})+end)}={}){
  const credential={token:'t'.repeat(43),expiresAt:Date.now()+60000,user:{id:'reader'},scope:'device:reader'};
  const state={credential,accessId:'access1',configs:[],posts:[],replies:[],changes:event()};
  const runtime={id:'ext',getURL:path=>'chrome-extension://ext/'+path,onConnect:event(),onMessage:event(),connect({name}){
    const client={onMessage:event(),onDisconnect:event()};
    const worker={name,onMessage:event(),onDisconnect:event(),sender:{id:runtime.id,...mimeSender,...sender}};
    client.postMessage=data=>queueMicrotask(()=>worker.onMessage.emit(data));
    worker.postMessage=data=>{state.replies.push(data);queueMicrotask(()=>client.onMessage.emit(data));};
    worker.disconnect=()=>queueMicrotask(()=>client.onDisconnect.emit());
    client.disconnect=()=>worker.onDisconnect.emit();
    runtime.onConnect.emit(worker);
    return client;
  }};
  const browser={runtime,storage:{local:{get:async()=>({[ACCOUNT_KEY]:state.credential})},onChanged:state.changes},
    permissions:{contains:async ({origins})=>permission&&origins.join()==='https://api.deepseek.com/*'}};
  installReaderRuntime(browser,Promise.resolve(),{
    authorizedFetch:async(url,options,expected)=>{
      state.configs.push({url,options,expected});
      return settings(state);
    }
  },{
    openLibrary:async()=>({accessId:state.accessId,assertActive:async()=>{}}),
    fetcher:async(url,options)=>{state.posts.push({url,options});return answer(state,options.signal);}
  });
  state.ask=(messages=[question],options={})=>chatCompletion(messages,{accessId:'access1',...options},runtime);
  state.connect=()=>runtime.connect({name:'orna-reader-chat'});
  const request=payload=>new Promise((resolve,reject)=>{
    const handled=runtime.onMessage.emit(
      {namespace:'orna-reader',...payload},
      {id:runtime.id,...mimeSender,...sender},resolve);
    if(!handled.includes(true))reject(Error('Unhandled Reader message'));
  });
  state.translate=accessId=>request({type:'translate',text:'Now',target:'zh-CN',accessId});
  state.authorize=()=>request({type:'authorize'});
  return state;
}
test('An unopened chat, an idle port and an already cancelled turn incur no requests',async()=>{
  const state=setup();
  const idle=state.connect();
  await assert.rejects(state.ask(undefined,{signal:AbortSignal.abort()}),{name:'AbortError'});
  idle.disconnect();
  assert.equal(state.configs.length,0);assert.equal(state.posts.length,0);
});
test('Chat and translation share a fixed BYOK endpoint, streaming only visible deltas to the Reader',async()=>{
  const stream=': keep-alive\n\n'+chunk({role:'assistant',reasoning_content:'private'})+
    chunk({content:'页'})+chunk({content:' 7'})+end;
  const bytes=new TextEncoder().encode(stream);
  const state=setup({answer:async()=>new Response(new ReadableStream({start(controller){
    for(const value of bytes)controller.enqueue(Uint8Array.of(value));
    controller.close();
  }}))});
  const messages=[{role:'user',content:'PDF excerpts',tools:['no']},{role:'assistant',content:'Summary'},question];
  const replies=[];
  assert.equal(await state.ask(messages,{onDelta:part=>replies.push(part)}),'页 7');
  assert.deepEqual(replies,['页',' 7']);
  assert.equal(state.configs.length,1);
  assert.equal(state.configs[0].url,'https://swordlab.dev/api/orna/v1/translation/config');
  assert.equal(state.configs[0].expected,state.credential);
  assert.equal(state.configs[0].options.method,'GET');
  assert.equal(state.posts.length,1);
  const {url,options}=state.posts[0],body=JSON.parse(options.body);
  assert.equal(url,'https://api.deepseek.com/chat/completions');
  assert.equal(options.headers.Authorization,'Bearer '+config.api_key);
  assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
  assert.equal(body.model,config.model);assert.equal(body.stream,true);assert.equal(body.thinking.type,'disabled');
  assert.equal(body.messages[0].role,'system');assert.match(body.messages[0].content,/PDF/);
  assert.match(body.messages[0].content,/internal summaries/);
  assert.deepEqual(body.messages.slice(1),messages.map(({role,content})=>({role,content})));
  assert.doesNotMatch(JSON.stringify(state.replies),/private|sk-fixture/);
  assert.equal(state.changes.listeners.size,0);
});
test('An invalid sender, stale session, blocked account or denied permission never reads the key',async()=>{
  for(const sender of [{frameId:-1},{id:'other'},{tab:null},{url:'chrome-extension://ext/src/library.html'},
    {url:mimeSender.url+'?source=untrusted'}]){
    const state=setup({sender});await assert.rejects(state.ask());assert.equal(state.configs.length,0);
  }
  const blocked=setup();blocked.credential.onlineLeaseBlocked=true;
  await assert.rejects(blocked.ask());assert.equal(blocked.configs.length,0);
  const denied=setup({permission:false});
  await assert.rejects(denied.ask(),{message:'translation_permission'});assert.equal(denied.configs.length,0);
});
test('Only bounded messages and approved roles may reach the model',async()=>{
  const state=setup(),full={role:'user',content:'x'.repeat(60000)};
  for(const bad of [[],[null],[{...question,role:'system'}],[{...question,role:'tool'}],[{...question,content:' '}],
    [{...question,content:full.content+'x'}],[full,full],Array(22).fill(question)]){
    await assert.rejects(state.ask(bad));
  }
  assert.equal(state.configs.length,0);assert.equal(state.posts.length,0);
  assert.equal(await state.ask([full,{...question,content:'a'.repeat(55000)}]),'yes');
});
test('A session change while retrieving the key prevents disclosure to the provider',async()=>{
  const state=setup({settings:async state=>{state.accessId='access2';return Response.json(config);}});
  await assert.rejects(state.ask());assert.equal(state.configs.length,1);assert.equal(state.posts.length,0);
});
test('Each turn reloads the shared model without changing the non-streaming translation contract',async()=>{
  let model=config.model;
  const state=setup({settings:async()=>Response.json({...config,model}),answer:async state=>{
    if(state.posts.length===1)return Response.json({choices:[{finish_reason:'stop',message:{content:'现在'}}]});
    return new Response(chunk({content:'yes'})+end.trimEnd());
  }});
  assert.deepEqual(await state.translate('access1'),{ok:true,text:'现在'});
  model='deepseek-v4-pro';
  assert.equal(await state.ask(),'yes');
  assert.equal(state.configs.length,2);
  assert.equal(state.configs[0].url,state.configs[1].url);
  const [translate,chat]=state.posts.map(req=>JSON.parse(req.options.body));
  assert.equal(translate.model,config.model);assert.equal(translate.stream,false);
  assert.equal(translate.messages[1].content,'Now');assert.equal(chat.model,model);
});
test('A missing configuration or unexpected server error never leaks details to the reader',async()=>{
  const missing=setup({settings:async()=>Response.json({configured:false})});
  await assert.rejects(missing.ask(),{message:'translation_not_configured'});
  assert.equal(missing.posts.length,0);
  const broken=setup({settings:async()=>{throw Error('translation_unknown_private_value');}});
  await assert.rejects(broken.ask(),{message:'translation_unavailable'});
  assert.doesNotMatch(JSON.stringify(broken.replies),/private/);
});
test('Provider failures, incomplete, malformed, oversized or filtered streams cannot complete a turn',async()=>{
  const bad=['data: [DONE]\n\n','data: not-json\n\n',chunk({content:'lost'}),chunk({content:'x'.repeat(32001)})+end,
    chunk({content:'lost'},'length')+'data: [DONE]\n\n',chunk({content:'lost'},'content_filter')+'data: [DONE]\n\n'];
  for(const data of bad){
    const state=setup({answer:async()=>new Response(data)});
    await assert.rejects(state.ask(),{message:'translation_unavailable'});
    assert.equal(state.changes.listeners.size,0);
  }
  const denied=setup({answer:async()=>new Response('secret',{status:401})});
  await assert.rejects(denied.ask(),{message:'translation_invalid_key'});
  assert.doesNotMatch(JSON.stringify(denied.replies),/secret/);
});
test('User cancellation and account revocation both abort a live provider request',async()=>{
  for(const action of ['abort','epoch','blocked']){
    const controller=new AbortController();
    const state=setup({answer:async(_,signal)=>new Response(new ReadableStream({start(stream){
      stream.enqueue(new TextEncoder().encode(chunk({content:'start'})));
      signal.addEventListener('abort',()=>stream.error(signal.reason),{once:true});
    }}))});
    const result=state.ask(undefined,{signal:controller.signal,onDelta(){
      if(action==='abort')controller.abort();
      else state.changes.emit(action==='epoch'?{[ACCOUNT_EPOCH_KEY]:{newValue:'new'}}:
        {[ACCOUNT_KEY]:{newValue:{...state.credential,onlineLeaseBlocked:true}}},'local');
    }});
    await assert.rejects(result,action==='abort'?{name:'AbortError'}:{message:'translation_unavailable'});
    assert.equal(state.posts[0].options.signal.aborted,true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.changes.listeners.size,0);
  }
});

test('the MIME Reader binds translation and chat to its authorized library session',async()=>{
  const state=setup({answer:async state=>state.posts.length===1
    ?Response.json({choices:[{finish_reason:'stop',message:{content:'现在'}}]})
    :new Response(chunk({content:'yes'})+end)});
  const grant=await state.authorize();
  assert.deepEqual(grant,{ok:true,allowed:true,signedIn:true,accessId:'access1'});
  assert.deepEqual(await state.translate(grant.accessId),{ok:true,text:'现在'});
  assert.equal(await state.ask(undefined,{accessId:grant.accessId}),'yes');
  assert.equal(state.configs.length,2);
  assert.doesNotMatch(JSON.stringify(state.posts.map(req=>req.options.body)),/access1/);
  state.accessId='new-epoch';
  for(const accessId of [undefined,grant.accessId]){
    await assert.rejects(state.ask(undefined,{accessId}));
    assert.deepEqual(await state.translate(accessId),{ok:false,error:'translation_unavailable'});
  }
  assert.equal(state.configs.length,2);assert.equal(state.posts.length,2);
});

test('a guest may read but cannot use account AI, even with a valid Reader session',async()=>{
  const state=setup();
  state.credential=undefined;
  const grant=await state.authorize();
  assert.equal(grant.allowed,true);
  assert.equal(grant.signedIn,false);
  await assert.rejects(state.ask(undefined,{accessId:grant.accessId}));
  assert.deepEqual(await state.translate(grant.accessId),{ok:false,error:'translation_unavailable'});
  assert.equal(state.configs.length,0);assert.equal(state.posts.length,0);
});

test('an extension page outside the handler cannot authorize or call a model with a copied grant',async()=>{
  const state=setup({sender:{frameId:0,tab:{id:22},url:mimeSender.url+'?view=untrusted'}});
  await assert.rejects(state.authorize(),/Unhandled/);
  await assert.rejects(state.translate(state.accessId),/Unhandled/);
  await assert.rejects(state.ask());
  assert.equal(state.configs.length,0);
});

test('a cloud MIME tab still requires the original grant for every AI request',async()=>{
  const key='k'.repeat(43),source='https://swordlab.dev/orna/pdf/'+key+'.pdf';
  const state=setup({sender:{tab:{id:7,url:source}}});
  const grant=await state.authorize();
  for(const accessId of [undefined,'','other']){
    await assert.rejects(state.ask(undefined,{accessId}));
    assert.deepEqual(await state.translate(accessId),{ok:false,error:'translation_unavailable'});
  }
  assert.equal(state.configs.length,0);
  assert.equal(await state.ask(undefined,{accessId:grant.accessId}),'yes');
  assert.ok(!state.posts[0].options.body.includes(key));
});
