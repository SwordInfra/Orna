import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {chromium,webkit} from 'playwright';
import {buildReader} from './build.mjs';
import {fixturePdf} from '../../test/native-pdf-fixture.mjs';

// A self-contained fixture with an internal outline and one searchable page.
function fixture({rotation=0,paragraph=false,wide=false,heavy=false,locked=false,extraPages=0,empty=false,broken=false,tall=false}={}) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>',
    empty?'<< /Type /Pages /Kids [] /Count 0 >>':
      `<< /Type /Pages /Kids [3 0 R 4 0 R ${'4 0 R '.repeat(extraPages)}${broken?99:5} 0 R] /Count ${3+extraPages} >>`,
    ...[7,8,9].map(ref => '<< /Type /Page /Rotate '+rotation+' /Parent 2 0 R /MediaBox [0 0 '+(tall?'400 1700':wide&&ref===9?'1240 400':'400 830')+'] /Resources << /Font << /F 6 0 R >> >> /Contents '+ref+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...['Start','River','End'].map(label => {
      const drawing=heavy&&label==='River'?'50 30 30 20 re f '.repeat(30000):'';
      const lines=paragraph?Array.from({length:18},(_,row)=>
        'BT /F 16 Tf 60 '+(720-row*26)+' Td ('+label+' in a book with wide margins.) Tj ET').join('\n'):'';
      const edge=paragraph&&label==='Start'?'1 340 12 16 re f ':'';
      const body=lines?edge+lines:drawing+(tall?'BT /F 24 Tf 40 96 Td ('+label+') Tj 0 -44 Td (Delta) Tj ET':
        'BT /F 24 Tf 40 700 Td ('+label+') Tj ET');
      return '<< /Length '+body.length+' >>\nstream\n'+body+'\nendstream';
    }),
    '<< /Type /Outlines /Count 1 /First 11 0 R /Last 11 0 R >>',
    '<< /Title (Chapter one) /Parent 10 0 R /Dest [3 0 R /Fit] >>',
  ];
  // The password prompt runs before the protected page streams are read.
  if(locked)objects.push('<< /Filter /Standard /V 1 /R 2 /O <'+'00'.repeat(32)+'> /U <'+'00'.repeat(32)+'> /P -4 >>');
  const size=objects.length+1;
  let pdf='%PDF-1.7\n', xref='xref\n0 '+size+'\n0000000000 65535 f \n';
  objects.forEach((data,i)=>{
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+data+'\nendobj\n';
  });
  return Buffer.from(pdf+xref+'trailer\n<< /Size '+size+' /Root 1 0 R '+(locked?'/Encrypt 12 0 R':'')+' >>\nstartxref\n'+pdf.length+'\n%%EOF');
}

test('iOS bundle reuses the shipped document and view without extension bootstrap',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-app-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildReader(dir);
  const html=await readFile(join(dir,'index.html'),'utf8');
  const js=await readFile(join(dir,'reader.js'),'utf8');
  assert.match(html,/Content-Security-Policy/);
  assert.doesNotMatch(html,/chat-panel|selection-highlight|highlight-remove|https?:\/\//);
  assert.match(html,/id="selection-translate"/);
  assert.match(html,/id="marks-list"/);
  assert.doesNotMatch(js,/chrome\.runtime|chrome\.storage|chrome\.tabs/);
  assert.match(js,/installReaderView/);
  assert.match(js,/openReaderDocument/);
  for(const file of ['vendor/pdf.worker.mjs','vendor/standard_fonts/FoxitSerif.pfb','vendor/cmaps/Adobe-GB1-UCS2.bcmap','vendor/LICENSE']){
    assert.ok((await readFile(join(dir,file))).length);
  }

  const engine=process.env.ORNA_TEST_READER;
  if(!engine)return;
  let book;
  const server=createServer(async(req,res)=>{
    try {
      const name=req.url.slice(1);
      assert.match(name,/^[A-Za-z0-9_./-]+$/);
      assert.ok(!name.includes('..'));
      const bytes=name==='document.pdf'?book:await readFile(join(dir,name));
      res.setHeader('Content-Type',({'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.pdf':'application/pdf'})[extname(name)]||'application/octet-stream');
      res.writeHead(200);res.end(bytes);
    }catch{res.writeHead(404);res.end()}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=engine==='webkit'
    ?await webkit.launch({executablePath:process.env.WEBKIT_PATH})
    :await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(()=>browser.close());
  async function open(t,{pdf=fixture(),needsThumbnail,script,initial=2}={}){
    book=pdf;
    const page=await browser.newPage({viewport:{width:393,height:852},hasTouch:true,locale:'zh-CN'});
    const errors=[];
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:')&&!req.url().startsWith('blob:'))errors.push(req.url())});
    t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
    page.setDefaultTimeout(8000);
    await page.addInitScript(({needsThumbnail,initial})=>{
      window.events=[];
      window.webkit={messageHandlers:{reader:{async postMessage(m){
        window.events.push(m);
        if(m.type==='painted')window.onPaint?.();
        if(m.type==='annotations')return window.onAnnotations?.(m);
        if(m.type==='translate')return window.onTranslate?.(m);
        if(m.type==='open')return {title:'<b>River</b>',page:initial,palette:'original',needsThumbnail};
        if(m.type==='thumbnail'||m.type==='page')window[m.type+'Stage']=document.getElementById('status').dataset.stage;
      }}}};
    },{needsThumbnail,initial});
    if(script)await page.addInitScript(script);
    const messages=type=>page.evaluate(type=>window.events.filter(e=>e.type===type),type);
    await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
    return {page,messages};
  }

  await t.test('worker and authorized PDF reads overlap before the first canvas',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const fetch=window.fetch;
      let release;
      const gate=new Promise(resolve=>{release=resolve;});
      window.fetch=async(url,options)=>{
        if(String(url).endsWith('/vendor/pdf.worker.mjs'))await gate;
        if(String(url).endsWith('/document.pdf'))release();
        return fetch(url,options);
      };
    }});
    await page.waitForSelector('.pdf-page[data-page="2"][data-rendered=true]');
    const times=await page.evaluate(()=>performance.getEntriesByName('orna.reader.firstPaint').map(m=>m.duration));
    assert.equal(times.length,1);
    assert.ok(times[0]>0);
    assert.deepEqual(await messages('document'),[{type:'document',pages:3}]);
    assert.deepEqual(await messages('painted'),[{type:'painted'}]);
    await page.tap('#next');
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    assert.equal((await messages('painted')).length,1);
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });

  await t.test('highlights start once after presentation, and a pending read cannot hold navigation or close',async t=>{
    const pdf=fixture();
    const {page,messages}=await open(t,{pdf,script:()=>{
      window.onPaint=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{window.presented=true;}));
      window.onAnnotations=()=>new Promise(resolve=>{
        window.afterPresentation=window.presented===true;
        window.finishAnnotations=resolve;
      });
    }});
    await page.waitForFunction(()=>!!window.finishAnnotations);
    assert.equal(await page.evaluate(()=>window.afterPresentation),true);
    const [request]=await messages('annotations');
    assert.deepEqual(Object.keys(request).sort(),['identity','type']);
    const [fingerprints,bytes]=JSON.parse(request.identity);
    assert.equal(bytes,pdf.byteLength);
    assert.match(fingerprints[0],/^[0-9a-f]+$/);
    await page.tap('#next');
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    await page.tap('#palette-toggle');
    await page.tap('#zoom-in');
    await page.tap('#palette-close');
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    await page.tap('#back');
    await page.evaluate(async()=>{
      window.finishAnnotations(JSON.stringify({version:0,fingerprint:null,items:[]}));
      await new Promise(resolve=>requestAnimationFrame(resolve));
    });
    assert.equal((await messages('annotations')).length,1);
    assert.equal((await messages('close')).length,1);
    assert.deepEqual(await messages('failure'),[]);
  });

  function sampleMarks(){
    window.onAnnotations=()=>JSON.stringify({version:3,fingerprint:'a'.repeat(64),items:[
      {id:'f2e35e70-1821-4861-9ee1-5213f08d6913',color:2,rects:[[3,40,697,84,719]]},
      {id:'46747646-45b2-4fe6-b014-67e3bac95619',color:0,rects:[[2,40,697,98,719]]}
    ]});
  }

  for(const tablet of [false,true]){
    await t.test('synced highlights and layout changes on '+(tablet?'iPad':'iPhone'),async t=>{
      const {page,messages}=await open(t,{script:sampleMarks});
      if(tablet)await page.setViewportSize({width:1194,height:834});
      const mark='.pdf-page[data-page="2"] .highlight-rect[data-color="0"]';
      await page.waitForSelector(mark);
      assert.equal(await page.locator(mark).evaluate(el=>getComputedStyle(el).pointerEvents),'none');
      await page.tap('#marks-toggle');
      await page.waitForFunction(()=>document.querySelector('.mark-row span')?.textContent==='River');
      assert.equal(await page.locator('#marks-count').textContent(),'共 2 处');
      assert.equal(await page.locator('.mark-row[aria-current=true]').getAttribute('data-page'),'2');
      assert.equal(await page.isVisible('#reading-veil'),!tablet);
      const sheet=await page.locator('#marks-panel').boundingBox();
      const reader=await page.locator('#scroller').boundingBox();
      if(tablet)assert.ok(reader.x+reader.width<=sheet.x+1);
      else assert.ok(sheet.y>0&&sheet.width===393);
      assert.deepEqual(await messages('page'),[]);
      await page.tap('.mark-row[data-page="3"]');
      await page.waitForSelector('.pdf-page[data-page="3"] .highlight-rect[data-color="2"]');
      assert.equal(await page.isVisible('#marks-panel'),tablet);
      if(tablet){
        await page.waitForSelector('.mark-row[data-page="3"][aria-current=true]');
        await page.setViewportSize({width:390,height:844});
        await page.tap('#reading-veil',{position:{x:30,y:30}});
        await page.waitForSelector('#marks-panel',{state:'hidden'});
      }
      await page.waitForFunction(()=>document.getElementById('page-number').value==='3');
      assert.equal((await messages('annotations')).length,1);
      assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
      assert.deepEqual(await messages('translate'),[]);
    });
  }

  await t.test('text and highlight share the canvas coordinates after phone fit and PDF rotation',async t=>{
    for(const rotation of [0,90,180,270]){
      const {page}=await open(t,{pdf:fixture({rotation}),script:sampleMarks});
      const slot='.pdf-page[data-page="2"] ';
      await page.waitForSelector(slot+'.highlight-rect');
      await page.waitForSelector(slot+'.textLayer span');
      const box=name=>page.locator(slot+name).first().boundingBox();
      const canvas=await box('canvas'),text=await box('.textLayer');
      for(const key of ['x','y','width','height']){
        assert.ok(Math.abs(canvas[key]-text[key])<1,rotation+'° '+key);
      }
      const mark=await box('.highlight-rect'),word=await box('.textLayer span');
      const cx=word.x+word.width/2,cy=word.y+word.height/2;
      assert.ok(cx>mark.x&&cx<mark.x+mark.width&&cy>mark.y&&cy<mark.y+mark.height,rotation+'° word');
    }
  });

  async function selectRiver(page){
    await page.waitForSelector('.pdf-page[data-page="2"] .textLayer span');
    await page.evaluate(()=>{
      const range=new Range();
      range.selectNodeContents(document.querySelector('.pdf-page[data-page="2"] .textLayer span'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.waitForSelector('#selection-toolbar');
  }
  async function waitForPassage(page){
    await page.waitForFunction(()=>{
      const ranges=CSS.highlights?.get('orna-translation');
      return (ranges&&[...ranges].some(range=>range.toString()==='River'&&range.startContainer.isConnected))||
        document.querySelector('.pdf-page[data-page="2"] .translation-mark');
    });
  }
  await t.test('copy is local and a missing model has an explicit settings action',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
      window.onTranslate=()=>({ok:false,error:'translation_not_configured'});
    }});
    await page.setViewportSize({width:320,height:568});
    await page.tap('#palette-toggle');
    await page.tap('button[data-palette=night]');
    await selectRiver(page);
    await page.tap('#selection-copy');
    await page.waitForFunction(()=>window.copied==='River');
    await page.waitForSelector('#selection-toolbar',{state:'hidden'});
    assert.deepEqual(await messages('translate'),[]);
    await selectRiver(page);
    await page.tap('#selection-translate');
    await page.waitForSelector('#translation-panel[data-state=error]');
    assert.equal(await page.locator('html').getAttribute('data-palette'),'night');
    assert.equal(await page.isVisible('#translation-copy'),false);
    assert.deepEqual(await messages('translationSettings'),[]);
    await page.tap('#translation-settings');
    assert.deepEqual(await messages('translationSettings'),[{type:'translationSettings'}]);
    await page.tap('#translation-close');
    await page.tap('#marks-toggle');
    await page.waitForSelector('.marks-empty');
    assert.equal(await page.locator('#marks-status').textContent(),'高亮暂不可用');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#marks-panel'),false);
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('translate only on tap, change language explicitly, copy and locate the original',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
      window.onTranslate=({target})=>({ok:true,text:target==='ja'?'川':'河流'});
    }});
    await selectRiver(page);
    assert.deepEqual(await messages('translate'),[]);
    await page.tap('#selection-translate');
    await page.waitForSelector('#translation-panel[data-state=ready]');
    assert.ok(await page.isVisible('#reading-veil'));
    assert.equal(await page.locator('#translation-source').textContent(),'River');
    assert.equal(await page.locator('#translation-page').textContent(),'原文 · 第 2 页');
    assert.equal(await page.locator('#translation-result').textContent(),'河流');
    assert.deepEqual(await messages('translate'),[{type:'translate',text:'River',target:'zh-CN',requestId:1}]);
    await page.selectOption('#translation-target','ja');
    assert.equal((await messages('translate')).length,1);
    assert.equal(await page.isVisible('#translation-copy'),false);
    await page.tap('#translation-run');
    await page.waitForFunction(()=>document.getElementById('translation-result').textContent==='川');
    assert.equal((await messages('translate')).at(-1).target,'ja');
    await page.tap('#translation-copy');
    await page.waitForFunction(()=>window.copied==='川');
    await page.tap('#translation-locate');
    await page.waitForSelector('#translation-panel',{state:'hidden'});
    await waitForPassage(page);
    assert.deepEqual(await messages('page'),[]);
  });

  await t.test('iPad sidebar survives reflow, closing cancels the request and discards its late reply',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      window.onTranslate=()=>new Promise(resolve=>{window.finishTranslation=resolve;});
    }});
    await page.setViewportSize({width:1024,height:768});
    await selectRiver(page);
    await page.tap('#selection-translate');
    await page.waitForSelector('#translation-panel[data-state=loading]');
    const sheet=await page.locator('#translation-panel').boundingBox();
    const reader=await page.locator('#scroller').boundingBox();
    assert.ok(reader.x+reader.width<=sheet.x+1);
    assert.equal(await page.isVisible('#reading-veil'),false);
    await page.setViewportSize({width:800,height:1000});
    await waitForPassage(page);
    await page.tap('#translation-close');
    await page.waitForFunction(()=>events.some(m=>m.type==='cancelTranslation'));
    await page.evaluate(()=>window.finishTranslation({ok:true,text:'LATE'}));
    assert.equal(await page.locator('#translation-source').textContent(),'');
    assert.equal(await page.locator('#translation-result').textContent(),'');
    assert.equal(await page.evaluate(()=>CSS.highlights?.has('orna-translation')||!!document.querySelector('.translation-mark')),false);
    assert.deepEqual(await messages('cancelTranslation'),[{type:'cancelTranslation',requestId:1}]);
    assert.deepEqual(await messages('page'),[]);
    await selectRiver(page);
    assert.equal((await messages('translate')).length,1);
  });

  await t.test('closing during a read never starts the parser or retains a worker URL',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const fetch=window.fetch,create=URL.createObjectURL;
      window.createdURLs=0;
      URL.createObjectURL=(...args)=>{window.createdURLs++;return create(...args);};
      window.fetch=async(url,options)=>{
        const response=await fetch(url,options);
        if(String(url).endsWith('/document.pdf')){
          const data=await response.arrayBuffer();
          await new Promise(resolve=>{window.finishRead=resolve;});
          return {ok:true,arrayBuffer:async()=>data};
        }
        return response;
      };
    }});
    await page.waitForFunction(()=>!!window.finishRead);
    await page.tap('#back');
    await page.evaluate(async()=>{
      window.finishRead();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    assert.equal(await page.evaluate(()=>window.createdURLs),0);
    assert.deepEqual(await messages('document'),[]);
    assert.deepEqual(await messages('annotations'),[]);
    assert.deepEqual(await messages('failure'),[]);
  });

  await t.test('touch navigation, outline, search and appearance',async t=>{
    const {page,messages}=await open(t,{needsThumbnail:'true'}); // Only a boolean can opt in.
    await page.waitForSelector('.pdf-page[data-page="2"][data-rendered=true]');
    assert.equal(await page.locator('#reader-title').textContent(),'<b>River</b>');
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.deepEqual(await messages('page'),[]);
    const width=()=>page.locator('.pdf-page[data-page="2"]').evaluate(node=>node.offsetWidth);
    const before=await width();
    await page.evaluate(()=>{
      const touch=(type,x)=>{
        const event=new Event(type,{cancelable:true,bubbles:true});
        Object.defineProperty(event,'touches',{value:x?[{clientX:60,clientY:160},{clientX:x,clientY:160}]:[]});
        document.getElementById('scroller').dispatchEvent(event);
      };
      touch('touchstart',160);touch('touchmove',230);touch('touchend');
    });
    assert.ok(await width()>before*1.5);
    await page.waitForSelector('.pdf-page[data-page="2"][data-rendered=true]');
    assert.deepEqual(await messages('page'),[]);
    await page.tap('#page-number');
    await page.fill('#target-page','4');
    assert.ok(await page.isDisabled('#go-page'));
    await page.fill('#target-page','1');
    await page.tap('#go-page');
    assert.equal(await page.inputValue('#page-number'),'1');
    await page.locator('#next').tap();
    await page.locator('#next').tap();
    await page.waitForFunction(()=>window.events.some(m=>m.type==='page'&&m.page===3));
    await page.locator('#palette-toggle').tap();
    await page.locator('button[data-palette=night]').tap();
    assert.equal((await messages('palette')).at(-1).palette,'night');
    await page.tap('#outline-toggle');
    await page.waitForSelector('#outline-cover:not([hidden])');
    assert.equal(await page.getAttribute('.outline-link','data-destination'),'1');
    await page.tap('.outline-link');
    assert.equal(await page.inputValue('#page-number'),'1');
    assert.equal(await page.locator('#outline').isHidden(),true);
    await page.setViewportSize({width:1194,height:834});
    await page.tap('#outline-toggle');
    await page.tap('.outline-link');
    assert.equal(await page.locator('#outline').isVisible(),true);
    const searchBase=await messages('page');
    await page.tap('#search-toggle');
    const box=await page.locator('#search-panel').boundingBox();
    assert.ok(Math.abs(box.x+box.width/2-597)<2 && Math.abs(box.y+box.height/2-417)<2);
    await page.fill('#search-input','River');
    await page.waitForSelector('#hits button');
    assert.equal(await page.textContent('#hits mark'),'River');
    assert.deepEqual(await messages('page'),searchBase);
    await page.tap('#hits button');
    await page.waitForFunction(()=>document.getElementById('page-number').value==='2');
    assert.ok(await page.isHidden('#search-panel'));
    await page.tap('#back');
    assert.equal((await messages('close')).length,1);
    assert.equal((await messages('close'))[0].chapter,'Chapter one');
    assert.deepEqual(await messages('thumbnail'),[]);
  });

  const box=(page,n)=>page.locator('.pdf-page[data-page="'+n+'"][data-rendered=true]').boundingBox();
  await t.test('only a deliberate jump to the current chapter reports the same page',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({tall:true}),initial:1});
    await box(page,1);
    await page.locator('#scroller').evaluate(node=>{
      node.dispatchEvent(new WheelEvent('wheel',{deltaY:160,bubbles:true}));
      node.scrollTop+=160;
    });
    await page.touchscreen.tap(201,334);
    await page.tap('#outline-toggle');
    await page.waitForSelector('.outline-link');
    assert.deepEqual(await messages('page'),[]);
    await page.tap('.outline-link');
    await page.tap('#back');
    assert.deepEqual(await messages('page'),[{type:'page',page:1}]);
  });
  for(const duringInertia of [false,true]){
    await t.test('toolbar reflow never writes, but each explicit page selection does '+(duringInertia?'during inertia':'after idle'),async t=>{
      const {page,messages}=await open(t,{pdf:fixture({extraPages:3})});
      await box(page,2);
      await page.locator('#scroller').evaluate(node=>{
        node.dispatchEvent(new WheelEvent('wheel',{deltaY:414,bubbles:true}));
        node.scrollTop+=414;
      });
      await page.waitForFunction(()=>window.events.some(m=>m.type==='page'&&m.page===3));
      if(!duringInertia)await page.waitForTimeout(1450);
      await page.touchscreen.tap(201,334);
      await page.waitForFunction(()=>document.getElementById('page-number').value==='2');
      assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
      for(let i=0;i<2;i++){
        await page.tap('#page-number');
        await page.fill('#target-page','2');
        await page.tap('#go-page');
      }
      await page.tap('#back');
      assert.deepEqual((await messages('page')).map(m=>m.page),[3,2,2]);
      assert.equal((await messages('close'))[0].page,2);
    });
  }
  for(const [width,height,x,y] of [[393,852,153,560],[852,393,532,267]]){
    await t.test('pinch in and out preserves both coordinates at '+width+'px',async t=>{
      const {page,messages}=await open(t,{pdf:fixture({wide:true})});
      await box(page,3);
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>Math.abs(document.querySelector('[data-page="2"]').offsetWidth-
        document.getElementById('scroller').clientWidth+40)<=1);
      for(const ratio of [2,.75]){
        const before=await box(page,2);
        await page.evaluate(({x,y,ratio})=>{
          const touch=(type,radius)=>{
            const event=new Event(type,{cancelable:true,bubbles:true});
            Object.defineProperty(event,'touches',{value:radius?
              [x-radius,x+radius].map(clientX=>({clientX,clientY:y})):[]});
            document.getElementById('scroller').dispatchEvent(event);
          };
          touch('touchstart',50);touch('touchmove',50*ratio);touch('touchend');
        },{x,y,ratio});
        const after=await box(page,2);
        assert.ok(Math.abs(after.width-before.width*ratio)<2);
        assert.ok(Math.abs(after.y+(y-before.y)*after.height/before.height-y)<2,'vertical anchor shifted');
        assert.ok(Math.abs(after.x+(x-before.x)*after.width/before.width-x)<2,'horizontal anchor shifted');
      }
      assert.deepEqual(await messages('page'),[]);
    });
  }
  for(const [query,parts] of [['River',['River']],['End Delta',['End','Delta']],['nd Del',['nd','Del']]]){
    await t.test('selecting '+query+' reveals the text near the bottom of a tall page',async t=>{
      const {page,messages}=await open(t,{initial:1,pdf:fixture({tall:true,extraPages:query==='River'?0:3})});
      await box(page,1);
      await page.tap('#search-toggle');
      await page.fill('#search-input',query);
      await page.waitForSelector('#hits button');
      assert.deepEqual(await messages('page'),[]);
      await page.tap('#hits button');
      const destination=query==='River'?2:6;
      await box(page,destination);
      await page.waitForFunction(()=>CSS.highlights.get('orna-search-current')?.size===1);
      const selected=await page.evaluate(()=>{
        const [range]=CSS.highlights.get('orna-search-current');
        const rects=[...range.getClientRects()].filter(rect=>rect.width>0);
        const text=range.startContainer===range.endContainer?[range.toString()]:
          [range.startContainer.data.slice(range.startOffset),range.endContainer.data.slice(0,range.endOffset)];
        const top=document.getElementById('scroller').getBoundingClientRect().top;
        const bottom=document.getElementById('navigation').getBoundingClientRect().top;
        return {text,visible:rects.length>0&&rects.every(r=>r.top>=top&&r.bottom<=bottom)};
      });
      assert.deepEqual(selected,{text:parts,visible:true});
      assert.deepEqual(await messages('page'),[{type:'page',page:destination}]);
      await page.tap('#search-toggle');
      await page.tap('#search-clear');
      assert.equal(await page.evaluate(()=>CSS.highlights.has('orna-search-current')),false);
    });
  }
  const fit=async page=>{
    await page.tap('#palette-toggle');
    await page.tap('#fit');
    await page.tap('#palette-close');
  };
  const assertFitted=async(page,n)=>{
    const {x,width}=await box(page,n);
    const target=await page.locator('#scroller').evaluate(el=>({
      width:el.clientWidth-40,left:el.getBoundingClientRect().left+20
    }));
    assert.ok(Math.abs(x-target.left)<=1,'page '+n+' moved to x='+x);
    assert.ok(Math.abs(width-target.width)<=1,'page '+n+' has width '+width);
    assert.equal(await page.inputValue('#page-number'),String(n));
  };
  await t.test('phone fits the body without hiding edge notes or overriding manual zoom',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({paragraph:true})});
    const fitted=await box(page,2);
    assert.ok(fitted.width>393*1.15&&fitted.width<=393*1.35+1);
    assert.ok(Math.abs(fitted.x+fitted.width/2-196.5)<2);
    const text=await page.locator('[data-page="2"] .textLayer span').first().boundingBox();
    assert.ok(text.x>0&&text.x+text.width<393,'visible line must fit on screen');
    const first=await box(page,1);
    assert.equal(first.width,393,'keep the note at the paper edge');
    await page.setViewportSize({width:852,height:393});
    await page.waitForFunction(()=>document.querySelector('[data-page="2"]').offsetWidth===812);
    await assertFitted(page,2);
    await page.setViewportSize({width:393,height:852});
    await page.waitForFunction(width=>document.querySelector('[data-page="2"]').offsetWidth===width,fitted.width);
    await fit(page);
    await assertFitted(page,2);
    assert.equal(await page.textContent('#fit'),'适应正文');
    await fit(page);
    assert.equal((await box(page,2)).width,fitted.width);
    await page.tap('#palette-toggle');
    await page.tap('#zoom-in');
    await page.tap('#palette-close');
    const manual=await box(page,2);
    assert.ok(Math.abs(manual.width-fitted.width*1.15)<2);
    await page.setViewportSize({width:852,height:393});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal((await box(page,2)).width,manual.width);
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('a wide opening chart does not shrink adjacent portrait pages on a phone',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true}),initial:3});
    await box(page,2);
    await page.tap('#previous');
    await assertFitted(page,2);
    assert.deepEqual(await messages('page'),[{type:'page',page:2}]);
  });
  await t.test('prefetch, rotation and split view preserve the restored page beside a wide chart',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true})});
    await box(page,3);
    await assertFitted(page,2);
    for(const [width,height] of [[852,393],[1194,834],[640,834],[393,852]]){
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>Math.abs(document.querySelector('[data-page="2"]').offsetWidth-
        document.getElementById('scroller').clientWidth+40)<=1);
      await assertFitted(page,2);
    }
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('Fit Width re-centers the current page and uses its own dimensions each time',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true})});
    await box(page,3);
    await page.tap('#next');
    await fit(page);
    await assertFitted(page,3);
    await page.tap('#previous');
    await fit(page);
    await assertFitted(page,2);
    await page.locator('#scroller').evaluate(el=>{el.scrollLeft=0;});
    await fit(page);
    await assertFitted(page,2);
    assert.deepEqual(await messages('page'),[{type:'page',page:3},{type:'page',page:2}]);
  });
  await t.test('hiding the toolbar keeps a wide chart panned',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true})});
    await box(page,3);
    await page.tap('#next');
    const left=await page.locator('#scroller').evaluate(async scroller=>{
      scroller.scrollLeft=157;
      document.body.classList.add('quiet');
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return scroller.scrollLeft;
    });
    assert.equal(left,157);
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });

  await t.test('jump and fit before first paint use only the actual destination',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({heavy:true,wide:true}),script:()=>{
      // Click as soon as the footer becomes available, even when PDF.js is still painting.
      const observer=new MutationObserver(()=>{
        const nav=document.getElementById('navigation');
        if(!nav||nav.hidden)return;
        observer.disconnect();
        document.getElementById('next').click();
        document.getElementById('palette-toggle').click();
        document.getElementById('fit').click();
        document.getElementById('palette-close').click();
      });
      observer.observe(document,{attributes:true,attributeFilter:['hidden'],subtree:true});
    }});
    await page.waitForSelector('#status[data-stage=ready]',{state:'attached'});
    await assertFitted(page,3);
    assert.equal(await page.evaluate(()=>window.pageStage),'ready');
    await page.tap('#back');
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });

  await t.test('tapping a cross-line excerpt selects that occurrence and keeps it highlighted',async t=>{
    const {page,messages}=await open(t,{pdf:fixturePdf('Orna Reader',{searchRuns:true})});
    await box(page,2);
    await page.tap('#search-toggle');
    await page.fill('#search-input','Search Phrase');
    await page.waitForSelector('#hits button');
    assert.deepEqual(await page.locator('#hits mark').allTextContents(),['search phrase','search phrase']);
    assert.equal(await page.textContent('#search-count'),'2');
    assert.equal(await page.textContent('#search-caption'),'匹配项');
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.deepEqual(await messages('page'),[]);
    await page.tap('#hits button:nth-child(2)');
    assert.ok(await page.isHidden('#search-panel'));
    assert.equal(await page.inputValue('#page-number'),'3');
    assert.equal(await page.textContent('#search-count'),'2 / 2');
    await page.waitForFunction(()=>CSS.highlights.get('orna-search-current')?.size===1);
    assert.deepEqual(await page.evaluate(()=>{
      const [current]=CSS.highlights.get('orna-search-current');
      return [current.startContainer.textContent,current.endContainer.textContent];
    }),['Second search','phrase there.']);
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });

  for(const [key,query,destination] of [['Enter','r',1],['Shift+Enter','e',3]]){
    await t.test(key+' on a search result records the selected page only',async t=>{
      const {page,messages}=await open(t);
      await box(page,2);
      await page.tap('#search-toggle');
      await page.fill('#search-input',query);
      await page.waitForSelector('#hits button:nth-child(2)');
      assert.deepEqual(await messages('page'),[]);
      await page.press('#search-input',key);
      assert.equal(await page.inputValue('#page-number'),String(destination));
      assert.deepEqual(await messages('page'),[{type:'page',page:destination}]);
      await page.tap('#search-close');
      await page.tap('#back');
      assert.equal((await messages('page')).length,1);
    });
  }

  for(const [scenario,reason,pdf] of [
    ['corrupt PDF','invalid_pdf',Buffer.from('%PDF-1.7\ncorrupt')],
    ['empty page tree','invalid_pdf',fixture({empty:true})],
    ['20,001 pages','too_many_pages',fixture({extraPages:19998})]
  ]){
    await t.test('reports '+scenario+' before sending metadata',async t=>{
      const {page,messages}=await open(t,{pdf,needsThumbnail:true});
      await page.waitForSelector('#status[data-stage=error]');
      assert.deepEqual(await messages('failure'),[{type:'failure',reason}]);
      assert.deepEqual(await messages('document'),[]);
      assert.deepEqual(await messages('thumbnail'),[]);
      await page.tap('#back');
      assert.deepEqual(await messages('page'),[]);
    });
  }
  await t.test('canceling the password prompt never marks the PDF as invalid',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({locked:true})});
    await page.tap('#cancel');
    await page.waitForSelector('#status[data-stage=error]');
    assert.deepEqual(await messages('failure'),[]);
  });
  await t.test('a page raster failure stays local and retry redraws only that page',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const context=HTMLCanvasElement.prototype.getContext;
      let fail=true;
      HTMLCanvasElement.prototype.getContext=function(...args){
        if(fail&&this.closest('[data-page="3"]')){fail=false;throw Error('Page canvas unavailable');}
        return context.apply(this,args);
      };
    }});
    await page.waitForSelector('[data-page="3"] button,#status[data-stage=error]');
    assert.equal(await page.isHidden('#status'),true);
    assert.deepEqual(await messages('failure'),[]);
    await box(page,2);
    const canvas=await page.locator('[data-page="2"] canvas').elementHandle();
    await page.tap('#next');
    await page.tap('[data-page="3"] button');
    await box(page,3);
    assert.ok(await canvas.evaluate(node=>node.isConnected));
    assert.ok(await page.isHidden('#status'));
    assert.equal(await page.locator('[data-page="3"] button').count(),0);
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });
  for(const initial of [2,3]){
    await t.test('broken third page cannot obscure readable pages when opening page '+initial,async t=>{
      const {page,messages}=await open(t,{initial,pdf:fixture({broken:true})});
      await page.waitForSelector('[data-page="3"] button,#status[data-stage=error]');
      assert.equal(await page.isHidden('#status'),true);
      await box(page,2);
      if(initial===3){
        await page.waitForSelector('#outline-toggle:enabled');
        await page.tap('#previous');
      }
      await page.tap('#previous');
      await box(page,1);
      assert.deepEqual(await messages('failure'),[]);
      assert.equal((await messages('page')).at(-1).page,1);
    });
  }

  await t.test('only an opted-in reader exports the shared outline thumbnail after first paint',async t=>{
    const {page,messages}=await open(t,{needsThumbnail:true});
    await page.waitForFunction(()=>window.events.some(m=>m.type==='thumbnail'));
    await page.tap('#outline-toggle');
    await page.waitForSelector('#outline-cover:not([hidden])');
    const images=await messages('thumbnail');
    assert.equal(images.length,1);
    assert.equal(await page.evaluate(()=>window.thumbnailStage),'ready');
    const {jpeg}=images[0],bytes=Buffer.from(jpeg,'base64');
    assert.equal(bytes.toString('base64'),jpeg);
    assert.ok(bytes.length<=128*1024);
    assert.equal(bytes.readUInt16BE(),0xffd8);
    const dimensions=await page.locator('#outline-cover').evaluate(async(canvas,jpeg)=>{
      const image=new Image();
      image.src='data:image/jpeg;base64,'+jpeg;
      await image.decode();
      return [canvas.width,canvas.height,image.naturalWidth,image.naturalHeight];
    },jpeg);
    const [w,h]=dimensions;
    assert.ok(w>0&&w<=256&&h>0&&h<=384);
    assert.deepEqual(dimensions,[w,h,w,h]);
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('closing while the JPEG is encoding discards the late thumbnail',async t=>{
    const {page,messages}=await open(t,{needsThumbnail:true,script:()=>{
      const encode=HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob=function(callback,...options){
        if(this.id!=='outline-cover')return encode.call(this,callback,...options);
        encode.call(this,blob=>{window.finishEncoding=()=>callback(blob);},...options);
      };
    }});
    await page.waitForFunction(()=>!!window.finishEncoding);
    await page.tap('#back');
    await page.evaluate(async()=>{
      window.finishEncoding();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    assert.deepEqual(await messages('thumbnail'),[]);
    assert.deepEqual(await messages('page'),[]);
  });
});
