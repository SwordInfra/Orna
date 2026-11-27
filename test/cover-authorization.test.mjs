import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {COVER_ORIGINS, claimCoverIntro, installCoverAuthorization} from '../src/cover-authorization.mjs';

test('first-use prompt is claimed once, without requesting permission',async()=>{
  const data={}; let checks=0;
  const api={storage:{local:{get:async()=>({...data}),set:async patch=>Object.assign(data,patch)}},
    permissions:{contains:async ({origins})=>{checks++;assert.deepEqual(origins,['http://*/*','https://*/*']);return false;},request:()=>assert.fail('implicit request')}};
  assert.equal(await claimCoverIntro(api),true);
  assert.equal(await claimCoverIntro(api),false);
  assert.equal(checks,1);
  assert.equal(data.coverAuthorizationIntroSeen,true);
  delete data.coverAuthorizationIntroSeen;
  api.permissions.contains=async()=>true;
  assert.equal(await claimCoverIntro(api),false);
  assert.equal(data.coverAuthorizationIntroSeen,true);
});
test('optional host access remains optional and normal enrollment never requests access',async()=>{
  const manifest=JSON.parse(await readFile('manifest.json','utf8'));
  assert.deepEqual(manifest.optional_host_permissions,[...COVER_ORIGINS]);
  assert.deepEqual(manifest.host_permissions,['file:///*']);
  for(const file of ['src/popup.js','src/library.js','src/covers.mjs']){
    const source=await readFile(file,'utf8');
    assert.doesNotMatch(source,/permissions\.request\s*\(|requestCoverPermission\s*\(/,file);
  }
});
test('first-use and About use the same explicit global authorization dialog; denial remains optional',async()=>{
  const doc=new JSDOM('<button id="open-about"></button><dialog id="about-dialog"><button data-cover-authorization></button></dialog>').window.document;
  // jsdom lacks native modal methods.
  const proto=doc.defaultView.HTMLDialogElement.prototype;
  proto.showModal=function(){this.open=true;};
  proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
  const calls=[];let allowed=false,offered=false,requestResult=false;
  const api={runtime:{sendMessage:async m=>{assert.equal(m.type,'claim-cover-intro');const show=!offered;offered=true;return {ok:true,show};}},
    permissions:{contains:async()=>allowed,request:details=>{calls.push(details);allowed=requestResult;return Promise.resolve(allowed);}}};
  const controller=installCoverAuthorization(doc,api);
  await controller.offerOnce();
  const dialog=controller.dialog;
  assert.equal(dialog.open,true);
  assert.equal(dialog.querySelector('h2').textContent,'内容访问授权');
  assert.equal(dialog.querySelector('[data-cover-enable]').textContent,'允许访问');
  assert.equal(dialog.querySelector('[data-cover-skip]').textContent,'暂不授权');
  assert.match(dialog.querySelector('.cover-auth-description').textContent,/所有 HTTP\/HTTPS 网站/);
  assert.match(dialog.querySelector('.cover-auth-description').textContent,/网页及 PDF/);
  assert.equal(calls.length,0);
  dialog.querySelector('[data-cover-skip]').click();
  assert.equal(dialog.open,false);
  await controller.offerOnce();
  assert.equal(dialog.open,false);
  doc.querySelector('[data-cover-authorization]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(dialog.open,true);
  dialog.querySelector('[data-cover-enable]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(calls,[{origins:[...COVER_ORIGINS]}]);
  assert.equal(dialog.open,true);
  assert.match(dialog.querySelector('[data-cover-status]').textContent,/未授权/);
  requestResult=true;
  dialog.querySelector('[data-cover-enable]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(dialog.open,false);
  await controller.open();
  assert.equal(dialog.querySelector('[data-cover-enable]').hidden,true);
  assert.match(dialog.querySelector('[data-cover-status]').textContent,/已授权/);
});
