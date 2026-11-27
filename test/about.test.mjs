import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { installAbout } from '../src/about.mjs';

const json = async path => JSON.parse(await readFile(path,'utf8'));
test('first store release is 0.0.1 in manifest and npm metadata without changing the existing extension ID',async()=>{
  const [manifest,pkg,lock]=await Promise.all(['manifest.json','package.json','package-lock.json'].map(json));
  assert.equal(manifest.version,'0.0.1');
  assert.equal(pkg.version,manifest.version);
  assert.equal(lock.version,manifest.version);
  assert.equal(lock.packages[''].version,manifest.version);
  assert.equal(manifest.key,undefined);
});
test('about appears in both interfaces, uses the runtime version and provides real support and local documents',async()=>{
  for(const path of ['src/popup.html','src/library.html']){
    const doc=new JSDOM(await readFile(path,'utf8')).window.document;
    const entry=doc.querySelector('#open-about');
    assert.ok(entry);
    assert.equal(doc.querySelectorAll('.top-tab').length,2);
    const dialog=installAbout(doc,{version:'9.8.7'});
    assert.equal(doc.querySelector('[data-about-version]').textContent,'v9.8.7');
    assert.equal(dialog.querySelector('.about-version').textContent,'VERSION 9.8.7');
    assert.match(dialog.textContent,/SwordLab/);
    assert.match(dialog.querySelector('[data-cover-authorization]').textContent,/访问权限/);
    assert.doesNotMatch(dialog.querySelector('[data-cover-authorization]').textContent,/自动封面/);
    assert.match(dialog.textContent,/dj@swordlab.dev/);
    assert.equal(dialog.querySelector('[data-about-contact]').getAttribute('href'),'mailto:dj@swordlab.dev');
    assert.match(dialog.querySelector('[data-about-feedback]').getAttribute('href'),/^mailto:dj@swordlab.dev\?/);
    for(const link of dialog.querySelectorAll('[data-about-document]')){
      const href=link.getAttribute('href');
      assert.ok(!href.includes('://'));
      await access('src/'+href);
    }
  }
});
test('third-party notices link to every bundled license file',async()=>{
  const {readdir}=await import('node:fs/promises');
  const doc=new JSDOM(await readFile('src/licenses.html','utf8')).window.document;
  const links=[...doc.querySelectorAll('a')].map(a=>a.getAttribute('href'));
  for(const file of await readdir('vendor',{recursive:true})){
    if(/(?:^|\/)(?:PDFJS-LICENSE\.txt|LICENSE(?:_[A-Z0-9_]+)?)$/.test(file)){
      assert.ok(links.includes('../vendor/'+file),file);
    }
  }
});
