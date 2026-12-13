import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

test('account page displays a red semantic error and then guides the user to the normal login tab',async()=>{
  const dom=new JSDOM(await readFile('src/account.html','utf8'));
  const doc=dom.window.document;
  const style=doc.createElement('style');style.textContent=await readFile('src/styles.css','utf8');doc.head.append(style);
  let result={ok:false,error:'access_redirect'}, calls=[], navigations=[];
  globalThis.document=doc;globalThis.window=dom.window;
  globalThis.chrome={i18n:{getUILanguage:()=> 'zh-CN'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{getURL:path=>'chrome-extension://orna/'+path,sendMessage:async({type,namespace})=>{calls.push({type,namespace});return type==='login'?result:type==='status'?{ok:true,state:'signed-out'}:{ok:true,state:'signed-out'};}},tabs:{getCurrent:async()=>({id:1}),query:async()=>[],update:async(id,props)=>navigations.push({id,props})}};
  try{
    await import('../src/account-page.mjs');
    const status=doc.getElementById('account-status'),login=doc.getElementById('account-login');
    await login.onclick();
    assert.equal(status.dataset.tone,'error');
    assert.match(status.textContent,/访问认证跳转/);
    // JSDOM does not resolve custom properties in computed colors.
    assert.equal(dom.window.getComputedStyle(status).color,'var(--error-text)');
    assert.equal(dom.window.getComputedStyle(doc.documentElement).getPropertyValue('--error-text').trim(),'#a61c2f');
    assert.equal(login.hidden,false);
    result={ok:false,error:'device_limit_reached'};
    await login.onclick();
    const manage=doc.getElementById('account-manage-devices');
    assert.equal(manage.hidden,false);
    assert.equal(manage.href,'https://swordlab.dev/console/orna/devices/');
    assert.match(status.textContent,/在线设备.*上限/);
    assert.equal(doc.getElementById('account-profile').hidden,true);
    assert.equal(login.hidden,false);
    result={ok:true,state:'authorizing'};
    await login.onclick();
    assert.equal(status.dataset.tone,'info');
    assert.equal(manage.hidden,true);
    assert.equal(status.textContent,'请在浏览器标签页完成登录或注册。');
    assert.equal(login.hidden,false);
    assert.equal(doc.querySelectorAll('.account-card').length,1);
    assert.equal(doc.querySelector('#cloud-card'),null);
    assert.equal(doc.getElementById('account-profile').hidden,true);
    assert.deepEqual(navigations,[]);
    assert.ok(calls.every(call=>call.namespace==='swordlab-account'));
    await doc.getElementById('account-logout').onclick();
    assert.equal(doc.getElementById('account-profile').hidden,true);
    assert.equal(doc.getElementById('account-website').hidden,true);
    assert.equal(navigations.length,0);
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});

test('opening Account while signed in does not navigate; Back reuses an existing library tab',async()=>{
  const dom=new JSDOM(await readFile('src/account.html','utf8'));
  globalThis.document=dom.window.document;globalThis.window=dom.window;
  const user={name:'读者',email:'reader@example.test'}, events=[];
  globalThis.chrome={i18n:{getUILanguage:()=> 'en'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{getURL:path=>'chrome-extension://orna/'+path,sendMessage:async({type})=>type==='logout'?{ok:true,state:'signed-out'}:type==='login'?{ok:true,state:'authorizing'}:{ok:true,state:'signed-in',user}},tabs:{getCurrent:async()=>({id:1}),query:async()=>[{id:2,windowId:3,url:'chrome-extension://orna/src/library.html'}],update:async(id,props)=>events.push(['update',id,props]),remove:async id=>events.push(['remove',id])},windows:{update:async(id,props)=>events.push(['window',id,props])}};
  try{
    await import('../src/account-page.mjs?existing');
    assert.equal(document.querySelector('h1').textContent,'My account');
    assert.equal(document.getElementById('account-status').textContent,'Signed in');
    assert.equal(document.getElementById('account-avatar').textContent,'读');
    assert.deepEqual(events,[]);
    assert.equal(document.querySelector('#account-back span').textContent,'My records');
    document.getElementById('account-back').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events,[['update',2,{active:true,url:'chrome-extension://orna/src/library.html#records'}],['window',3,{focused:true}],['remove',1]]);
    events.length=0;
    await document.getElementById('account-logout').onclick();
    await document.getElementById('account-login').onclick();
    assert.deepEqual(events,[]);
    assert.equal(document.getElementById('account-status').textContent,'Complete sign-in or registration in the browser tab.');
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});

test('account subscription panel uses verified server status without a manual activation control',async()=>{
 const dom=new JSDOM(await readFile('src/account.html','utf8'),{url:'chrome-extension://orna/src/account.html#trial'});
 globalThis.document=dom.window.document;globalThis.window=dom.window;
 const user={id:'reader',name:'Reader',email:'reader@example.test'},calls=[];
 let active=false;
 globalThis.chrome={i18n:{getUILanguage:()=> 'en'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{sendMessage:async m=>{
   calls.push(m);
   if(m.type==='status')return {ok:true,state:'signed-in',user};
   if(m.type==='billing-status')assert.equal(m.expectedUserId,user.id);
   assert.notEqual(m.type,'start-trial');
   if(m.type==='billing-status')return {ok:true,enabled:true,effective_plan:active?'pro':'free',source:active?'trial':'free',eligible:false,trial:{status:active?'active':'not_started',ends_at:active?Date.now()+604800000:null},ends_at:active?Date.now()+604800000:null};
   return {ok:true,state:'signed-out'};
 }}};
 try{
   await import('../src/account-page.mjs?trial');
   const panel=document.getElementById('account-subscription'),start=document.getElementById('account-start-trial');
   assert.equal(panel.hidden,false);assert.equal(start,null);
   assert.equal(document.getElementById('account-plan').textContent,'Free');
   assert.equal(calls.some(m=>m.type==='start-trial'),false);
   active=true;
   window.dispatchEvent(new window.Event('focus'));
   for(let i=0;i<20&&document.getElementById('account-plan').textContent!=='Pro';i++)await new Promise(r=>setTimeout(r,0));
   assert.equal(document.getElementById('account-plan').textContent,'Pro');
   assert.equal(document.getElementById('account-start-trial'),null);
   assert.equal(calls.filter(m=>m.type==='start-trial').length,0);
 }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});

test('product admission denial uses the existing account error and retry controls without adding activation UI',async()=>{
 const dom=new JSDOM(await readFile('src/account.html','utf8'),{url:'chrome-extension://orna/src/account.html'});
 globalThis.document=dom.window.document;globalThis.window=dom.window;
 const user={id:'reader',name:'Reader',email:'reader@example.test'},calls=[];
 let blocked=true;
 globalThis.chrome={i18n:{getUILanguage:()=> 'en'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{sendMessage:async({type})=>{
  calls.push(type);
  if(type==='retry-status')blocked=false;
  if(type==='billing-status')return {ok:true,enabled:false};
  return blocked?{ok:true,state:'activation-required',error:'orna_activation_required',user}:{ok:true,state:'signed-in',user};
 }}};
 try{
  await import('../src/account-page.mjs?product-admission');
  const status=document.getElementById('account-status');
  assert.equal(status.dataset.tone,'error');
  assert.equal(status.textContent,'This account does not have access to Orna yet.');
  assert.equal(document.getElementById('account-profile').hidden,false);
  assert.equal(document.getElementById('account-retry').hidden,false);
  assert.equal(document.getElementById('account-logout').hidden,false);
  assert.equal(document.getElementById('account-manage-devices').hidden,true);
  assert.equal(document.getElementById('account-subscription').hidden,true);
  assert.equal(document.querySelector('a[href*="/activate/"]'),null);
  window.dispatchEvent(new window.Event('focus'));
  assert.deepEqual(calls,['status']);
  await document.getElementById('account-retry').onclick();
  assert.deepEqual(calls,['status','retry-status','billing-status']);
  assert.equal(status.dataset.tone,'success');
  assert.equal(document.getElementById('account-retry').hidden,true);
 }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});
