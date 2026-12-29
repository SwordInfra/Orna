// Exercise the real Reader layout and renderer without contacting a model or account service.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {READER_PALETTES} from '../src/reader/model.mjs';

const browser=await chromium.launch({headless:true,channel:'chromium',executablePath:process.env.WEBLIBRARY_CHROME});
try{
  const page=await browser.newPage({viewport:{width:1180,height:800}});
  const errors=[],outbound=[];
  page.on('pageerror',error=>errors.push(error.message));
  const origin='http://localhost';
  const html=await readFile('src/reader/reader.html','utf8');
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin){outbound.push(url.href);return route.abort();}
    if(url.pathname==='/src/reader/reader.html')return route.fulfill({contentType:'text/html',body:html.replace('<script type="module" async src="parser.mjs"></script>','').replace('<script type="module" src="entry.mjs"></script>','')});
    if(!/^\/(src|vendor)\//.test(url.pathname))return route.abort();
    return route.fulfill({path:'.'+url.pathname,...(url.pathname.endsWith('.mjs')?{contentType:'text/javascript'}:{})});
  });
  await page.goto(origin+'/src/reader/reader.html');
  const code='const description = "'+'long text '.repeat(18)+'";';
  await page.evaluate(async code=>{
    const {installChatUI}=await import('./chat-ui.mjs');
    document.querySelector('#status').hidden=true;
    document.querySelector('#workspace').setAttribute('aria-busy','false');
    document.querySelector('#pages').style.height='3000px';
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
    const rows=['**Answer**','$x^2$','| Part | Value |\n| --- | --- |\n| Alpha | '+ 'X'.repeat(180)+' |',
      '~~~js\n'+code+'\n~~~','![hidden](https://example.invalid/track)'];
    window.turns=0;
    installChatUI({document,signal:new AbortController().signal,getPage:()=>1,getLanguage:()=>'en',
      pdf:{numPages:1,getPage:async()=>({getTextContent:async()=>({items:[{str:'private excerpt'}]})})},
      requestPermission:async()=>true,complete:async(messages,{onDelta})=>{
        if(++window.turns===1)return 'private note';
        const answer=rows.join('\n\n');
        onDelta(answer.slice(0,5));onDelta(answer.slice(5,12));
        await new Promise(resolve=>{window.finishTurn=resolve;});
        onDelta(answer.slice(12));
        return answer;
      }});
  },code);
  const $=id=>page.locator('#'+id),panel=$('chat-panel'),input=$('chat-input');
  const box=async el=>{await el.waitFor({state:'visible'});return el.boundingBox();};
  async function drag(handle,dx,dy){
    const b=await box(handle),x=b.x+b.width/2,y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
  }

  await $('chat-toggle').click();
  await input.fill('Explain **this**');await $('chat-send').click();
  const answer=panel.locator('.chat-answer');
  await answer.locator('strong').waitFor();
  assert.equal(await answer.locator('strong').textContent(),'Answer');
  assert.ok(await $('chat-stop').isVisible(),'streaming formatting precedes completion');
  await page.evaluate(()=>window.finishTurn());
  await $('chat-stop').waitFor({state:'hidden'});
  assert.equal(await answer.locator('table td').first().textContent(),'Alpha');
  assert.equal(await answer.locator('math').count(),1);
  assert.equal(await panel.locator('.chat-question strong, img, #chat-pin').count(),0);
  assert.doesNotMatch(await panel.textContent(),/private excerpt|private note/);
  await answer.locator('.chat-copy-code').click();
  assert.equal((await page.evaluate(()=>window.copied)).trim(),code);
  assert.ok(await answer.locator('pre code').isVisible());

  async function checkPalettes(){
    const rgb=hex=>'rgb('+hex.slice(1).match(/../g).map(n=>parseInt(n,16)).join(', ')+')';
    const tints=new Set();
    for(const [name,colors] of Object.entries(READER_PALETTES)){
      const style=await panel.evaluate((panel,{name,colors})=>{
        const root=document.documentElement;
        root.dataset.palette=name;
        for(const [key,value] of Object.entries(colors))root.style.setProperty('--'+key,value);
        const css=selector=>getComputedStyle(panel.querySelector(selector));
        return {panel:getComputedStyle(panel).backgroundColor,compose:css('#chat-compose').backgroundColor,
          border:css('#chat-heading').borderBottomColor,input:css('#chat-input').color,
          answer:css('.chat-answer').color,question:css('.chat-question').backgroundColor,quote:css('#chat-quote').backgroundColor};
      },{name,colors});
      assert.equal(style.panel,rgb(colors.paper),name+' chat follows the paper');
      assert.equal(style.compose,style.panel);
      assert.equal(style.border,rgb(colors.line));
      assert.equal(style.input,rgb(colors.ink));
      assert.equal(style.answer,style.input);
      assert.equal(style.question,style.quote);
      assert.notEqual(style.question,style.panel);
      tints.add(style.question);
    }
    assert.equal(tints.size,Object.keys(READER_PALETTES).length,'message tint follows each palette');
  }
  await checkPalettes();
  const dock=await box(panel);
  await drag(panel.locator('[data-chat-resize=w]'),-70,0);
  await drag(panel.locator('[data-chat-resize=s]'),0,-80);
  const adjusted=await box(panel);
  assert.ok(adjusted.width>dock.width+45&&adjusted.height<dock.height-50,'docked panel resizes on both axes');
  const initial=await box(input);
  await drag($('chat-input-resize'),0,-60);
  await input.fill('Keep my draft');
  assert.ok((await box(input)).height>initial.height+25,'manual input height survives typing');

  await $('chat-pop').click();
  await drag($('chat-heading'),-260,60);
  const moved=await box(panel);
  assert.ok(moved.x<700,'floating panel moves');
  await drag(panel.locator('[data-chat-resize=se]'),72,54);
  const resized=await box(panel);
  assert.ok(resized.width>moved.width+45&&resized.height>moved.height+30,'corner resizes the floating panel');
  await page.mouse.click(60,230);await page.mouse.wheel(0,500);
  await page.waitForFunction(()=>document.querySelector('#scroller').scrollTop>0);
  assert.deepEqual(await box(panel),resized,'floating chat stays over the scrolling PDF');
  await $('chat-pop').click();
  assert.deepEqual(await box(panel),adjusted,'docking restores the previous size');
  await $('chat-pop').click();
  assert.deepEqual(await box(panel),resized);
  await checkPalettes();
  await page.setViewportSize({width:360,height:520});
  await page.waitForFunction(()=>{
    const r=document.querySelector('#chat-panel').getBoundingClientRect();
    return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
  });
  assert.ok(await $('chat-log').evaluate(log=>log.scrollWidth<=log.clientWidth+1),'wide replies stay within the chat log');
  assert.equal(await input.inputValue(),'Keep my draft');
  assert.equal(await page.evaluate(()=>window.turns),2);
  await $('chat-close').click();assert.ok(await panel.isHidden());
  assert.deepEqual(errors,[]);assert.deepEqual(outbound,[]);
  console.log('PASS Reader Markdown, code copy, floating, panel and input resizing');
}finally{await browser.close();}
