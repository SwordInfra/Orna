import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initTheme, resolveTheme, THEME_KEY} from '../src/theme.mjs';

function environment(initial, dark=false) {
  let saved=initial;
  const listeners=new Set(), mediaListeners=new Set();
  const api={storage:{local:{get:async()=>({[THEME_KEY]:saved}),set:async patch=>{
    saved=patch[THEME_KEY];
    for(const listener of listeners) listener({[THEME_KEY]:{newValue:saved}},'local');
  }},onChanged:{addListener:listener=>listeners.add(listener)}}};
  const makeDocument=()=>{
    const root={dataset:{}};
    const media={matches:dark,addEventListener:(_,listener)=>mediaListeners.add(listener)};
    const doc={documentElement:root,defaultView:{matchMedia:()=>media},media};
    return doc;
  };
  return {api,makeDocument,setSystem(doc,value){doc.media.matches=value;for(const fn of mediaListeners)fn();}};
}
test('theme resolves explicit modes and defaults to the current system',()=>{
  assert.equal(resolveTheme('light',true),'light');
  assert.equal(resolveTheme('dark',false),'dark');
  assert.equal(resolveTheme('system',true),'dark');
  assert.equal(resolveTheme(undefined,false),'light');
  assert.equal(resolveTheme('invalid',true),'dark');
});
test('theme is persisted locally, live across open documents and responds to OS only in system mode',async()=>{
  const env=environment(undefined,true);
  const a=env.makeDocument(),b=env.makeDocument();
  const first=await initTheme(a,env.api),second=await initTheme(b,env.api);
  assert.equal(first.preference,'system');
  assert.equal(a.documentElement.dataset.theme,'dark');
  assert.equal(await initTheme(a,env.api),first);
  const observed=[];
  second.subscribe(value=>observed.push(value));
  await first.select('light');
  assert.equal(a.documentElement.dataset.theme,'light');
  assert.equal(b.documentElement.dataset.theme,'light');
  assert.equal(second.preference,'light');
  assert.deepEqual(observed,['light']);
  env.setSystem(a,true);
  assert.equal(a.documentElement.dataset.theme,'light');
  await second.select('dark');
  assert.equal(a.documentElement.dataset.theme,'dark');
  await first.select('system');
  env.setSystem(a,false);
  assert.equal(a.documentElement.dataset.theme,'light');
  assert.equal((await initTheme(env.makeDocument(),env.api)).preference,'system');
  await assert.rejects(first.select('invalid'));
});
test('all visible extension pages load the same theme bootstrap and dark palette',async()=>{
  for(const page of ['popup','library','account','welcome','privacy','licenses','changelog']){
    const html=await readFile('src/'+page+'.html','utf8');
    assert.match(html, /<script type="module" src="theme-page.mjs"><\/script>/,page);
  }
  const css=await readFile('src/styles.css','utf8');
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/);
  const popup=await readFile('src/popup.css','utf8');
  assert.match(await readFile('src/popup.html','utf8'),/<link rel="stylesheet" href="popup\.css">/);
  assert.match(popup, /\.compact-category-row \.category-trigger[^}]*\{/);
  assert.match(popup, /\[data-theme="dark"\] \.popup\s*\{[^}]*--pop-bg:/);
});
