import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {COVER_ORIGINS, installCoverAuthorization} from '../src/cover-authorization.mjs';

test('optional host access remains optional and normal enrollment never requests access',async()=>{
  const manifest=JSON.parse(await readFile('manifest.json','utf8'));
  assert.deepEqual(manifest.optional_host_permissions,['http://*/*','https://*/*']);
  assert.deepEqual(manifest.host_permissions,['file:///*','https://232788d3407697ae7499726ff487c2a2.r2.cloudflarestorage.com/*']);
  for(const file of ['src/popup.js','src/library.js','src/covers.mjs']){
    const source=await readFile(file,'utf8');
    assert.doesNotMatch(source,/permissions\.request\s*\(|requestCoverPermission\s*\(/,file);
  }
});
test('Settings opens explicit global authorization dialog; denial remains optional',async()=>{
  const doc=new JSDOM('<button id="open-settings"></button><dialog id="settings-dialog"><button data-cover-authorization></button></dialog>').window.document;
  Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:'Mozilla Chrome/158.0'});
  // jsdom lacks native modal methods.
  const proto=doc.defaultView.HTMLDialogElement.prototype;
  proto.showModal=function(){this.open=true;};
  proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
  const calls=[];let allowed=false,requestResult=false;
  const api={permissions:{contains:async()=>allowed,request:details=>{calls.push(details);allowed=requestResult;return Promise.resolve(allowed);}}};
  const controller=installCoverAuthorization(doc,api);
  const dialog=controller.dialog;
  assert.equal(dialog.open,false);
  await controller.open();
  assert.equal(dialog.open,true);
  assert.equal(dialog.querySelector('h2').textContent,'内容访问授权');
  assert.equal(dialog.querySelector('[data-cover-enable]').textContent,'允许访问');
  assert.equal(dialog.querySelector('[data-cover-skip]').textContent,'暂不授权');
  assert.ok(dialog.querySelector('.cover-auth-note'));
  assert.equal(dialog.querySelector('[data-cover-done]').hidden,true);
  assert.match(dialog.querySelector('.cover-auth-description').textContent,/所有 HTTP\/HTTPS 网站/);
  assert.match(dialog.querySelector('.cover-auth-description').textContent,/网页及 PDF 内容/);
  assert.doesNotMatch(dialog.textContent,/封面|截图|Chrome|Edge/);
  assert.equal(calls.length,0);
  dialog.querySelector('[data-cover-skip]').click();
  assert.equal(dialog.open,false);
  assert.equal(dialog.open,false);
  doc.querySelector('#settings-dialog').showModal();
  doc.querySelector('[data-cover-authorization]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(dialog.open,true);
  assert.equal(doc.querySelector('#settings-dialog').open,false);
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
  const done=dialog.querySelector('[data-cover-done]');
  assert.equal(done.hidden,false);
  assert.ok(done.classList.contains('primary'));
  assert.equal(done.textContent,'完成');
  assert.equal(dialog.querySelector('[data-cover-skip]').hidden,true);
  done.click();assert.equal(dialog.open,false);
  allowed=false;await controller.open();
  assert.equal(done.hidden,true);
  assert.equal(dialog.querySelector('[data-cover-skip]').hidden,false);
});
