import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {resolveLanguage, setLocale, t, categoryDisplayName, localizeStatic, translateError, initLocale, LANGUAGE_KEY} from '../src/i18n.mjs';

test('auto follows browser language; explicit choice wins; unsupported locales use English',()=>{
  assert.equal(resolveLanguage('auto','zh-Hans-CN'),'zh-CN');
  assert.equal(resolveLanguage('auto','zh-TW'),'zh-TW');
  for (const lang of ['zh-Hant', 'zh-HK', 'zh-MO', 'zh_Hant_HK']) assert.equal(resolveLanguage('auto',lang),'zh-TW');
  assert.equal(resolveLanguage('auto','zh-SG'),'zh-CN');
  assert.equal(resolveLanguage('auto','ja-JP'),'ja');
  assert.equal(resolveLanguage('auto','fr-FR'),'en');
  assert.equal(resolveLanguage('zh-TW','ja-JP'),'zh-TW');
  assert.equal(resolveLanguage('ja','zh-CN'),'ja');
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
test('store descriptions identify Orna Reader in all four languages',async()=>{
  const manifest=JSON.parse(await readFile('manifest.json','utf8'));
  assert.equal(manifest.default_locale,'en');
  assert.equal(manifest.description,'__MSG_extensionDescription__');
  for(const locale of ['en','zh_CN','zh_TW','ja']){
    const messages=JSON.parse(await readFile('_locales/'+locale+'/messages.json','utf8'));
    assert.match(messages.extensionDescription.message,/Orna Reader/);
  }
});


test('new locale catalogs cover all existing message keys and preserve interpolations',async()=>{
  const {EN}=await import('../src/i18n-en.mjs');
  const {ZH_TW}=await import('../src/i18n-zh-tw.mjs');
  const {JA}=await import('../src/i18n-ja.mjs');
  const placeholders=s=>[...s.matchAll(/\{\d+\}/g)].map(m=>m[0]).sort();
  for(const [locale,catalog] of [['zh-TW',ZH_TW],['ja',JA]]){
    assert.deepEqual(Object.keys(catalog).sort(),Object.keys(EN).sort());
    for(const key of Object.keys(EN)){
      assert.ok(catalog[key].trim(),locale+': '+key);
      assert.deepEqual(placeholders(catalog[key]),placeholders(key),locale+': '+key);
    }
  }
  try {
    setLocale('ja');
    assert.equal(t('我的记录'),'マイレコード');
    assert.equal(t('第 {0} / {1} 页',3,10),'3 / 10 ページ');
    assert.equal(categoryDisplayName({id:'custom',name:'网页'}),'网页');
    assert.equal(translateError('文件读取失败 (403)'),'ファイルの読み込みに失敗しました (403)');
    setLocale('zh-TW');
    assert.equal(t('我的记录'),'我的記錄');
    assert.equal(t('软件更新'),'軟體更新');
  } finally {setLocale('zh-CN');}
});

test('new locales translate static labels and preserve identifiers and user inputs',()=>{
  for (const locale of ['zh-TW','ja']){
    const doc=new JSDOM('<button id="save" aria-label="添加记录"><svg></svg>添加记录</button><input value="添加记录">').window.document;
    try{
      setLocale(locale);
      localizeStatic(doc);
      assert.equal(doc.documentElement.lang,locale);
      assert.equal(doc.querySelector('#save').textContent,t('添加记录'));
      assert.equal(doc.querySelector('#save').getAttribute('aria-label'),t('添加记录'));
      assert.ok(doc.querySelector('svg'));
      assert.equal(doc.querySelector('input').value,'添加记录');
    } finally {setLocale('zh-CN');}
  }
});

test('Chinese display copy is polished without changing source message keys or user content',()=>{
  const key='你的私人阅读空间';
  try {
    setLocale('zh-CN');
    assert.equal(t(key),'你的专属阅读空间');
    const doc=new JSDOM('<p>你的私人阅读空间</p><input value="你的私人阅读空间">').window.document;
    localizeStatic(doc);
    assert.equal(doc.querySelector('p').textContent,'你的专属阅读空间');
    assert.equal(doc.querySelector('input').value,key);
    assert.equal(t('登录是可选的。阅读记录保留在当前浏览器中。'),'登录可按需选择，阅读记录保留在当前浏览器中。');
    setLocale('zh-TW');
    assert.equal(t(key),'你的專屬閱讀空間');
    setLocale('en');
    assert.equal(t(key),'Your personal reading space');
  }finally{setLocale('zh-CN');}
});

test('Reader onboarding and privacy notices distinguish viewing from saving', async()=>{
  const html=await readFile('src/welcome.html','utf8');
  try {
    for (const [locale,consent] of [['en',/not automatically saved/],['zh-CN',/不会自动收藏/],['zh-TW',/不會自動收藏/],['ja',/自動で保存されません/]]) {
      setLocale(locale);
      const doc=new JSDOM(html).window.document;
      localizeStatic(doc);
      assert.match(doc.body.textContent,/Orna Reader/);
      assert.match(doc.body.textContent,consent);
      assert.doesNotMatch(doc.body.textContent,/Chrome|Edge/);
    }
  } finally { setLocale('zh-CN'); }
  const policy=new JSDOM(await readFile('src/privacy.html','utf8')).window.document;
  for(const section of policy.querySelectorAll('section')) {
    assert.match(section.textContent,/Orna Reader/);
    assert.doesNotMatch(section.textContent,/pdfSQLite|in memory about every 30 seconds|工具栏页码/);
  }
});
