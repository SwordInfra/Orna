import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {resolveLanguage, setLocale, t, categoryDisplayName, localizeStatic, translateError, initLocale, LANGUAGE_KEY} from '../src/i18n.mjs';

test('auto follows browser language; explicit choice wins; unsupported locales use English',()=>{
  assert.equal(resolveLanguage('auto','zh-Hans-CN'),'zh-CN');
  assert.equal(resolveLanguage('auto','zh-TW'),'zh-CN');
  assert.equal(resolveLanguage('auto','ja-JP'),'en');
  assert.equal(resolveLanguage('en','zh-CN'),'en');
  assert.equal(resolveLanguage('zh-CN','en-US'),'zh-CN');
});
test('localized placeholders, user data and persisted default category identity stay separate',()=>{
  try {
    setLocale('en');
    assert.equal(t('我的记录'),'My records');
    assert.equal(t('删除「{0}」？','工作'),'Delete “工作”?');
    assert.equal(categoryDisplayName({id:'reading',name:'未分类'}),'Uncategorized');
    assert.equal(categoryDisplayName({id:'custom',name:'网页'}),'网页');
    assert.equal(translateError('类别不存在。'),'Category not found.');
    assert.equal(translateError('文件读取失败 (403)'),'File read failed (403)');
    setLocale('zh-CN');
    assert.equal(t('删除「{0}」？','AI'),'删除「AI」？');
  } finally {setLocale('zh-CN');}
});
test('static translation preserves markup, ids, values and links',()=>{
  const doc=new JSDOM('<button id="a" aria-label="添加记录"><svg></svg>添加记录</button><select><option value="web">网页</option></select><input placeholder="搜索名称或 URL" value="网页">').window.document;
  try{
    setLocale('en');
    localizeStatic(doc);
    assert.equal(doc.querySelector('#a').textContent,'Add record');
    assert.equal(doc.querySelector('#a').getAttribute('aria-label'),'Add record');
    assert.ok(doc.querySelector('svg'));
    assert.equal(doc.querySelector('option').value,'web');
    assert.equal(doc.querySelector('option').textContent,'Webpage');
    assert.equal(doc.querySelector('input').value,'网页');
    assert.equal(doc.documentElement.lang,'en');
  }finally{setLocale('zh-CN');}
});
test('language preference initializes before rendering and changes without modifying record storage',async()=>{
  const doc=new JSDOM('<h1>我的记录</h1>').window.document;
  let writes=[],reloads=0,listener;
  const api={i18n:{getUILanguage:()=> 'en-US'},storage:{local:{get:async()=>({[LANGUAGE_KEY]:'auto'}),set:async patch=>writes.push(patch)},onChanged:{addListener:fn=>listener=fn}}};
  try {
    const controller=await initLocale(doc,api,()=>reloads++);
    assert.equal(doc.querySelector('h1').textContent,'My records');
    await controller.select('zh-CN');
    assert.deepEqual(writes,[{[LANGUAGE_KEY]:'zh-CN'}]);
    listener({[LANGUAGE_KEY]:{oldValue:'auto',newValue:'zh-CN'}},'local');
    assert.equal(reloads,1);
  }finally{setLocale('zh-CN');}
});
test('manifest has native store localization in both supported languages',async()=>{
  const manifest=JSON.parse(await readFile('manifest.json','utf8'));
  assert.equal(manifest.default_locale,'en');
  assert.equal(manifest.description,'__MSG_extensionDescription__');
  for(const locale of ['en','zh_CN']){
    const messages=JSON.parse(await readFile('_locales/'+locale+'/messages.json','utf8'));
    assert.ok(messages.extensionDescription.message.length>0);
  }
});
test('backup guidance is on demand rather than a permanent footer',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  assert.equal(doc.querySelector('.backup-hint'),null);
  const group=doc.querySelector('.record-data-actions .export-backup-group');
  assert.ok(group);
  assert.equal(group.getAttribute('role'),'group');
  assert.deepEqual([...group.children].map(el=>el.id),['export-backup','backup-info']);
  assert.equal(group.querySelector('button button'),null);
  assert.ok(doc.querySelector('#backup-info-dialog'));
  try {
    setLocale('en');
    localizeStatic(doc);
    assert.equal(doc.querySelector('#backup-info').getAttribute('aria-label'),'Backup information');
    assert.match(doc.querySelector('#backup-info-dialog').textContent,/local file paths/);
  }finally{setLocale('zh-CN');}
});
