import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

test('account page displays a red semantic error for blocked login and clears it on success',async()=>{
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
    result={ok:true,state:'signed-in',user:{name:'Reader',email:'reader@example.test'}};
    await login.onclick();
    assert.equal(status.dataset.tone,'success');
    assert.equal(status.textContent,'已登录');
    assert.equal(login.hidden,true);
    assert.equal(doc.querySelectorAll('.account-card').length,1);
    assert.equal(doc.querySelector('#cloud-card'),null);
    assert.equal(doc.getElementById('account-avatar').textContent,'R');
    assert.equal(doc.getElementById('account-name').textContent,'Reader');
    assert.equal(doc.getElementById('account-email').textContent,'reader@example.test');
    assert.deepEqual(navigations,[{id:1,props:{url:'chrome-extension://orna/src/library.html#signed-in'}}]);
    assert.ok(calls.every(call=>call.namespace==='swordlab-account'));
    await doc.getElementById('account-logout').onclick();
    assert.equal(doc.getElementById('account-profile').hidden,true);
    assert.equal(doc.getElementById('account-website').hidden,true);
    assert.equal(navigations.length,1);
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});

test('opening Account while signed in does not navigate; explicit login reuses an existing library tab',async()=>{
  const dom=new JSDOM(await readFile('src/account.html','utf8'));
  globalThis.document=dom.window.document;globalThis.window=dom.window;
  const user={name:'读者',email:'reader@example.test'}, events=[];
  globalThis.chrome={i18n:{getUILanguage:()=> 'en'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{getURL:path=>'chrome-extension://orna/'+path,sendMessage:async({type})=>type==='logout'?{ok:true,state:'signed-out'}:{ok:true,state:'signed-in',user}},tabs:{getCurrent:async()=>({id:1}),query:async()=>[{id:2,windowId:3,url:'chrome-extension://orna/src/library.html'}],update:async(id,props)=>events.push(['update',id,props]),remove:async id=>events.push(['remove',id])},windows:{update:async(id,props)=>events.push(['window',id,props])}};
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
    assert.deepEqual(events,[['update',2,{active:true,url:'chrome-extension://orna/src/library.html#signed-in'}],['window',3,{focused:true}],['remove',1]]);
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});

test('Safari pending sign-in shows localized continue and cancel actions',async()=>{
  const dom=new JSDOM(await readFile('src/account.html','utf8'));
  globalThis.document=dom.window.document;globalThis.window=dom.window;
  let state='signed-out';const calls=[];
  globalThis.chrome={i18n:{getUILanguage:()=> 'en'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{
    getURL:path=>'safari-web-extension://orna/'+path,
    sendMessage:async({type})=>{calls.push(type);if(type==='login')state='authorizing';if(type==='logout')state='signed-out';return {ok:true,state};}
  }};
  try{
    await import('../src/account-page.mjs?safari-pending');
    const $=id=>document.getElementById(id);
    await $('account-login').onclick();
    assert.equal($('account-status').textContent,'Finish signing in in the SwordLab tab.');
    assert.equal($('account-login').hidden,true);
    assert.equal($('account-retry').textContent,'Continue sign-in');
    assert.equal($('account-logout').textContent,'Cancel sign-in');
    await $('account-retry').onclick();
    assert.equal(calls.at(-1),'login');
    await $('account-logout').onclick();
    assert.equal($('account-login').hidden,false);
    assert.equal($('account-status').textContent,'Not signed in');
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});
