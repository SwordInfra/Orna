// Real Chromium layout check, with only the native update API mocked.
import {chromium} from 'playwright';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chromium',headless:true});
try{
 const page=await browser.newPage();
 await page.route('https://orna-update.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><link rel="stylesheet" href="/src/styles.css"><header></header><main style="padding:16px"></main>'});
  if(!/^\/src\/(?:styles\.css|[a-z0-9-]+\.mjs)$/.test(path))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:await readFile('.'+path)});
 });
 for(const [width,height] of [[420,640],[1100,760]]){
  await page.setViewportSize({width,height});
  for(const mode of ['light','dark']){
   await page.goto('https://orna-update.test/');
   await page.evaluate(async({mode,width})=>{
    const {createCrxUpdateSection,installCrxUpdateUI}=await import('/src/crx-update-ui.mjs');
    const {setLocale}=await import('/src/i18n.mjs');setLocale('en');
    document.documentElement.dataset.theme=mode;
    document.body.className=width<500?'popup':'library';
    const manifest={version:'1.0.97',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'};
    const localized={features:['Review every new version before requesting a browser-managed update.'],improvements:['A longer description wraps inside the compact popup rather than overflowing.'],fixes:[]};
    const note=(version,previousVersion)=>({version,previousVersion,publishedAt:'2026-12-19',locales:Object.fromEntries(['en','zh-CN','zh-TW','ja'].map(l=>[l,localized]))});
    let state={installed:manifest.version,latest:'1.0.99',ready:'',phase:'available',revision:1,dismissed:'',notes:[note('1.0.99','1.0.98'),note('1.0.98','1.0.97')]};
    const runtime={getManifest:()=>manifest,sendMessage:async({action})=>{
     if(action==='install')throw Error('unexpected installation');
     if(action==='dismiss')state={...state,dismissed:state.latest,revision:state.revision+1};
     return state;
    }};
    document.querySelector('main').append(createCrxUpdateSection(document,manifest,false));
    installCrxUpdateUI(document,{runtime,storage:{onChanged:{addListener(){}}}});
   },{mode,width});
   await page.locator('[data-notes]').waitFor();
   const bounds=await page.evaluate(()=>{
    const card=document.querySelector('#settings-update'),notes=card.querySelector('[data-notes]');
    const inside=node=>{const b=node.getBoundingClientRect(),c=card.getBoundingClientRect();return b.left>=c.left&&b.right<=c.right+1;};
    return {notes:inside(notes),actions:[...card.querySelectorAll('[data-later],[data-install]')].every(inside),overflow:document.documentElement.scrollWidth>innerWidth,theme:document.documentElement.dataset.theme};
   });
   assert.deepEqual(bounds,{notes:true,actions:true,overflow:false,theme:mode});
   assert.equal(await page.locator('[data-notes] details').getAttribute('open'),null);
   await page.locator('[data-notes] summary').click();
   assert.equal(await page.locator('[data-notes] details').evaluate(el=>el.open),true);
   await page.locator('[data-later]').click();
   await page.locator('.crx-update-banner').waitFor({state:'hidden'});
   assert.equal(await page.locator('[data-install]').isVisible(),true);
   if(process.env.ORNA_UI_SCREENSHOTS){
    await mkdir(process.env.ORNA_UI_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'release-notes-'+width+'-'+mode+'.png')});
   }
  }
 }
 console.log('PASS release notes layout in compact and desktop light/dark views');
}finally{await browser.close();}
