// Use the shipped page markup and styles without starting the extension worker.
import {chromium} from 'playwright';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chromium',headless:true});
try{
 const page=await browser.newPage();
 await page.route('https://orna-update.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(['/src/library.html','/src/popup.html'].includes(path)){
   const html=await readFile('.'+path,'utf8');
   return route.fulfill({contentType:'text/html',body:html.replace(/<script[^>]*><\/script>/g,'')});
  }
  if(!/^\/src\/(?:browser\/)?[a-z0-9-]+\.(css|mjs)$/.test(path))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:await readFile('.'+path)});
 });
 const assertDot=async dot=>{
  assert.equal(await dot.isVisible(),true,String(dot));
  assert.deepEqual(await dot.evaluate(el=>{
   const style=getComputedStyle(el);
   return [el.offsetWidth,el.offsetHeight,el.textContent,style.borderRadius,style.pointerEvents];
  }),[8,8,'','50%','none']);
 };
 for(const [width,height,view] of [[420,512,'popup'],[1100,760,'records'],[1100,760,'activity'],[390,760,'activity']]){
  await page.setViewportSize({width,height});
  for(const mode of ['light','dark']){
   await page.goto('https://orna-update.test/src/'+(view==='popup'?'popup':'library')+'.html');
   await page.evaluate(async({mode,view})=>{
    const {installCrxUpdateUI}=await import('/src/crx-update-ui.mjs');
    const {installSettings}=await import('/src/about.mjs');
    const {setLocale,localizeStatic}=await import('/src/i18n.mjs');setLocale('en');localizeStatic(document);
    document.documentElement.dataset.theme=mode;
    const inline=view!=='popup';
    const manifest={version:'1.0.97',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'};
    const localized={features:['Review every new version before requesting a browser-managed update.'],improvements:['A longer description wraps inside the compact popup rather than overflowing.'],fixes:[]};
    const note=(version,previousVersion)=>({version,previousVersion,publishedAt:'2026-12-19',locales:Object.fromEntries(['en','zh-CN','zh-TW','ja'].map(l=>[l,localized]))});
    let state={installed:manifest.version,latest:'1.0.99',ready:'',phase:'available',revision:1,dismissed:'',notes:[note('1.0.99','1.0.98'),note('1.0.98','1.0.97')]};
    const runtime={getManifest:()=>manifest,sendMessage:async({action})=>{
     if(action==='install')throw Error('unexpected installation');
     if(action==='dismiss')state={...state,dismissed:state.latest,revision:state.revision+1};
     return state;
    }};
    installSettings(document,undefined,async()=>({ok:false}),{manifest,inline});
    if(inline){
     const $=selector=>document.querySelector(selector);
     const showSettings=open=>{
      document.body.classList.toggle('reading-home',!open&&view==='activity');
      $('#view-'+view).hidden=$('.library-tabs').hidden=$('.library-about-entry').hidden=open;
      $('#settings-nav').hidden=$('#view-settings').hidden=$('#exit-settings').hidden=!open;
      if(!open)$('#settings-dialog').close();
     };
     $('[data-view=activity]').hidden=view!=='activity';
     $('#activity-settings').onclick=()=>$('#open-settings').click();
     $('#open-settings').onclick=()=>showSettings(true);
     $('#exit-settings').onclick=event=>{event.preventDefault();showSettings(false);};
     showSettings(false);
    }
    installCrxUpdateUI(document,{runtime,storage:{onChanged:{addListener(){}}}});
   },{mode,view});
   assert.equal(await page.locator('.crx-update-banner').count(),0);
   await page.locator('[data-target]:not([hidden])').waitFor({state:'attached'});
   const settings=page.locator(view==='activity'?'#activity-settings':'#open-settings');
   await assertDot(settings.locator('[data-update-dot]'));
   await settings.click();
   const badge=page.locator('[data-update-badge]');
   await assertDot(badge);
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
   await page.locator('#settings-dialog').waitFor({state:'hidden'});
   assert.ok(await page.locator('[data-update-dot]').evaluateAll(dots=>dots.length&&dots.every(dot=>dot.hidden)));
   await settings.click();
   await assertDot(badge);
   assert.equal(await page.locator('[data-install]').isVisible(),true);
   await page.locator('[data-install]').scrollIntoViewIfNeeded();
   if(process.env.ORNA_UI_SCREENSHOTS){
    await mkdir(process.env.ORNA_UI_SCREENSHOTS,{recursive:true});
    const suffix=view==='activity'?'-activity':'';
    await page.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'release-notes-'+width+suffix+'-'+mode+'.png')});
   }
  }
 }
 console.log('PASS update dots, Later and release notes in popup, records and activity views (light/dark)');
}finally{await browser.close();}
