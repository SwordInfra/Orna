import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

test('account page displays a red semantic error for blocked login and clears it on success',async()=>{
  const dom=new JSDOM(await readFile('src/account.html','utf8'));
  const doc=dom.window.document;
  const style=doc.createElement('style');style.textContent=await readFile('src/styles.css','utf8');doc.head.append(style);
  let result={ok:false,error:'access_redirect'};
  globalThis.document=doc;globalThis.window=dom.window;
  globalThis.chrome={i18n:{getUILanguage:()=> 'zh-CN'},storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},permissions:{request:async()=>true},runtime:{sendMessage:async({type,namespace})=>namespace==='orna-cloud'?{ok:true,state:'disabled'}:type==='login'?result:{ok:true,state:'signed-out'}}};
  try{
    await import('../src/account-page.mjs');
    const status=doc.getElementById('account-status'),login=doc.getElementById('account-login');
    await login.onclick();
    assert.equal(status.dataset.tone,'error');
    assert.match(status.textContent,/访问认证跳转/);
    assert.equal(dom.window.getComputedStyle(status).color,'rgb(166, 28, 47)');
    assert.equal(login.hidden,false);
    result={ok:true,state:'signed-in',user:{name:'Reader',email:'reader@example.test'}};
    await login.onclick();
    assert.equal(status.dataset.tone,'success');
    assert.equal(status.textContent,'已登录');
    assert.equal(login.hidden,true);
  }finally{delete globalThis.document;delete globalThis.window;delete globalThis.chrome;dom.window.close();}
});
