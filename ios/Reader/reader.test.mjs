import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {chromium,webkit} from 'playwright';
import {buildReader} from './build.mjs';
import {fixturePdf} from '../../test/native-pdf-fixture.mjs';
import {sparsePdf} from '../../test/sparse-pdf-fixture.mjs';

// Two 10 pt pages and an image-only page, with a real PDF image and no OCR.
function a4Content(label){
  if(label==='End')return 'q 475 0 0 680 60 80 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /AHx ID 4080C020> EI Q';
  return Array.from({length:28},(_,i)=>
    'BT /F 10 Tf 132 '+(765-15*i)+' Td ('+label+' winds past a quiet village on its way down to the sea.) Tj ET').join('\n');
}

// A self-contained fixture with an internal outline.
function fixture({rotation=0,paragraph=false,wide=false,heavy=false,locked=false,extraPages=0,empty=false,broken=false,tall=false,a4=false,illustrated=false}={}) {
  const dimensions=ref=>a4?'595 842':tall?'400 1700':wide&&ref===9?'4960 1600':'400 830';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>',
    empty?'<< /Type /Pages /Kids [] /Count 0 >>':
      `<< /Type /Pages /Kids [3 0 R 4 0 R ${'4 0 R '.repeat(extraPages)}${broken?99:5} 0 R] /Count ${3+extraPages} >>`,
    ...[7,8,9].map(ref => '<< /Type /Page /Rotate '+rotation+' /Parent 2 0 R /MediaBox [0 0 '+dimensions(ref)+'] /Resources << /Font << /F 6 0 R >> >> /Contents '+ref+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...['Start','River','End'].map(label => {
      const drawing=heavy&&label==='River'?'50 30 30 20 re f '.repeat(30000):'';
      const lines=paragraph?Array.from({length:18},(_,row)=>
        'BT /F 16 Tf 60 '+(720-row*26)+' Td ('+label+' in a book with wide margins.) Tj ET').join('\n'):'';
      const edge=paragraph&&label==='Start'?'1 340 12 16 re f ':'';
      const body=illustrated&&label==='River'?[
        'BT /F 21 Tf 40 775 Td (Reading the landscape) Tj ET',
        'BT /F 14 Tf 40 735 Td (A new chapter) Tj ET',
        ...Array.from({length:8},(_,i)=>
          'BT /F 10 Tf 40 '+(710-14*i)+' Td (The river winds past a quiet village on its way down to the sea.) Tj ET'),
        'q 0.1 0.65 0.8 rg 45 475 220 90 re f Q',
        'BT /F 8 Tf 42 455 Td (Figure 1: The estuary at high tide.) Tj ET'
      ].join('\n'):a4?a4Content(label):lines?edge+lines:drawing+(tall?'BT /F 24 Tf 40 96 Td ('+label+') Tj 0 -44 Td (Delta) Tj ET':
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
  assert.match(html,/id="selection-bookmark"/);
  assert.match(html,/id="marks-list"/);
  assert.doesNotMatch(js,/chrome\.runtime|chrome\.storage|chrome\.tabs/);
  assert.match(js,/installReaderView/);
  assert.match(js,/openReaderDocument/);
  const bookmarkAssets=['assets/bookmark-scenes.webp','assets/icon-128.png',
    ...['brush','caveat','cormorant-garamond','inter','lora','wen'].map(name=>'assets/bookmark-fonts/'+name+'.woff2')];
  for(const file of [...bookmarkAssets,'assets/activity-landscape.webp','vendor/pdf.worker.mjs','vendor/standard_fonts/FoxitSerif.pfb','vendor/cmaps/Adobe-GB1-UCS2.bcmap','vendor/LICENSE']){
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
      const block=/^document-block\/(0|[1-9]\d*)$/.exec(name);
      if(block){
        assert.equal(req.method,'GET');
        assert.equal(req.headers.range,undefined);
        const size=1024*1024,start=Number(block[1])*size,end=Math.min(start+size,book.length);
        assert.ok(start<end);
        res.writeHead(200,{'Content-Type':'application/octet-stream'});
        // Reuse the sparse fixture's byte generator without exposing Range
        // or requiring HTTP response headers on the WebKit scheme.
        if(book.serve)return book.serve({headers:{range:'bytes='+start+'-'+(end-1)}},
          {writeHead(){},end:bytes=>res.end(bytes)});
        return res.end(book.subarray(start,end));
      }
      const bytes=await readFile(join(dir,name));
      res.setHeader('Content-Type',({'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2','.pdf':'application/pdf'})[extname(name)]||'application/octet-stream');
      res.writeHead(200);res.end(bytes);
    }catch{res.writeHead(404);res.end()}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=engine==='webkit'
    ?await webkit.launch({executablePath:process.env.WEBKIT_PATH})
    :await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(()=>browser.close());
  async function open(t,{pdf=fixture(),length=pdf.length,failBlock,needsThumbnail,cachedThumbnail,script,initial=2,pages=0,reflow,fontSize,dpr=1}={}){
    book=pdf;
    const page=await browser.newPage({viewport:{width:393,height:852},deviceScaleFactor:dpr,hasTouch:true,locale:'zh-CN'});
    const errors=[];
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:')&&!req.url().startsWith('blob:'))errors.push(req.url())});
    t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
    page.setDefaultTimeout(8000);
    await page.addInitScript(({length,needsThumbnail,cachedThumbnail,initial,pages,reflow,fontSize})=>{
      window.events=[];
      window.webkit={messageHandlers:{reader:{async postMessage(m){
        window.events.push(m);
        if(m.type==='open')return {title:'<b>River</b>',page:initial,pages,palette:'original',length,needsThumbnail,reflow,fontSize};
        if(m.type==='document')window.parsedPosition=document.getElementById('loading-position').textContent;
        if(m.type==='cachedThumbnail'){
          if(cachedThumbnail!=='hit')return cachedThumbnail;
          const canvas=document.createElement('canvas');
          canvas.width=12;canvas.height=17;
          return canvas.toDataURL('image/jpeg').split(',')[1];
        }
        if(m.type==='painted')window.onPaint?.();
        if(m.type==='annotations')return window.onAnnotations?.(m);
        if(m.type==='translate')return window.onTranslate?.(m);
        if(m.type==='bookmark')return window.onBookmark?.(m);
        if(m.type==='thumbnail'||m.type==='page')window[m.type+'Stage']=document.getElementById('status').dataset.stage;
      }}}};
    },{length,needsThumbnail,cachedThumbnail,initial,pages,reflow,fontSize});
    if(script)await page.addInitScript(script);
    if(failBlock!==undefined)
      await page.route('**/document-block/'+failBlock,route=>route.abort(),{times:1});
    const messages=type=>page.evaluate(type=>window.events.filter(e=>e.type===type),type);
    await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
    return {page,messages};
  }

  async function showTools(page){
    await page.waitForSelector('#status[hidden]',{state:'attached'});
    assert.ok(await page.isHidden('#toolbar')&&await page.isHidden('#navigation'));
    await page.touchscreen.tap(190,344);
    await page.waitForSelector('#navigation');
    assert.ok(await page.isVisible('#toolbar'));
  }

  await t.test('bottom dock previews without navigating, commits once and can return',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({extraPages:4})});
    await showTools(page);
    const dock=page.locator('#navigation');
    assert.deepEqual(await dock.locator('#dock-actions button').evaluateAll(nodes=>nodes.map(n=>n.id)),
      ['outline-toggle','search-toggle','marks-toggle','palette-toggle']);
    assert.ok(await page.isVisible('#toolbar #back'));
    await page.waitForFunction(()=>document.querySelector('#dock-chapter span').textContent==='Chapter one');
    const range=page.getByRole('slider',{name:'页码'});
    const checkHandle=async()=>{
      // A native range painted on top of the custom thumb must not affect any pixel.
      const region=page.locator('#scrubber');
      const rendered=await region.screenshot();
      await range.evaluate(node=>node.style.visibility='hidden');
      const custom=await region.screenshot();
      await page.locator('#slider').evaluate(node=>node.style.removeProperty('visibility'));
      assert.ok(rendered.equals(custom));
      assert.equal(await page.locator('#knob').evaluate(node=>getComputedStyle(node).borderRadius),'50%');
    };
    await checkHandle();
    const rail=await page.locator('#rail').boundingBox();
    const x=n=>rail.x+(n-1)*rail.width/6,y=rail.y+rail.height/2;
    await page.evaluate(()=>document.addEventListener("pointerdown",e=>{window.lastPointer=e.pointerId}));
    const before=await page.locator('#scroller').evaluate(node=>node.scrollTop);
    await page.mouse.move(x(2),y);
    await page.mouse.down();
    for(const n of [4,7,1,5]){
      await page.mouse.move(x(n),y);
      const thumb=await page.locator('#knob').boundingBox();
      assert.ok(Math.abs(thumb.x+thumb.width/2-x(n))<1);
      assert.ok(thumb.width>=44);
      assert.equal(thumb.width,thumb.height);
      if(n===4)await checkHandle();
      assert.equal(await page.textContent('#scrub-tip b'),String(n));
      assert.equal(await page.textContent('#dock-percent'),Math.round(n/7*1000)/10+'%');
      assert.equal(await page.inputValue('#page-number'),'2');
      assert.equal(await page.locator('#scroller').evaluate(node=>node.scrollTop),before);
      assert.deepEqual(await messages('page'),[]);
    }
    await page.mouse.up();
    await page.waitForFunction(()=>window.events.some(e=>e.type==='page'));
    assert.ok(await page.isHidden('#scrub-tip'));
    assert.deepEqual((await messages('page')).map(m=>m.page),[5]);
    assert.match(await page.textContent('#reading-back'),/2/);
    await page.tap('#reading-back');
    assert.equal(await page.inputValue('#page-number'),'2');
    await page.mouse.move(x(2),y);
    await page.mouse.down();
    await page.mouse.move(x(6),y);
    await page.evaluate(()=>document.getElementById('scrubber').dispatchEvent(
      new PointerEvent('pointercancel',{pointerId:window.lastPointer})));
    await page.mouse.up();
    assert.ok(await page.isHidden('#scrub-tip'));
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.deepEqual((await messages('page')).map(m=>m.page),[5,2]);
    await page.tap('#dock-close');
    assert.ok(await dock.isHidden());
    assert.ok(await page.isVisible('#reading-position'));
  });

  await t.test('illustrated reflow keeps the type hierarchy, caption and zoom local to the page',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({illustrated:true}),reflow:true,fontSize:20,dpr:2});
    const article=page.locator('.flowing[data-page="2"] .flow-text');
    const figure=article.locator('.flow-figure');
    await figure.waitFor();
    assert.match(await article.locator('.flow-figure + .flow-caption').innerText(),/^Figure 1/);
    const sizes=await article.evaluate(el=>['.flow-title','.flow-heading','.flow-body','.flow-caption']
      .map(selector=>parseFloat(getComputedStyle(el.querySelector(selector)).fontSize)));
    assert.ok(sizes[0]>sizes[1]&&sizes[1]>sizes[2]&&sizes[2]===20&&sizes[2]>sizes[3],sizes.join(', '));
    assert.ok(await figure.locator('canvas').evaluate(c=>{
      const [r,g,b]=c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data;
      return r<80&&g>120&&b>160;
    }));
    await page.waitForSelector('#status[hidden]',{state:'attached'});
    // WebKit may still move the viewport as the adjacent page reflows and
    // Playwright brings the button into view. Measure at the actual touch.
    await figure.evaluate(el=>{
      el.scrollIntoView({block:'center'});
      el.addEventListener('pointerdown',()=>{
        window.figureTop=el.getBoundingClientRect().top;
      },{once:true,capture:true});
    });
    await figure.tap();
    const before=await page.evaluate(()=>window.figureTop);
    assert.ok(Number.isFinite(before));
    const viewer=page.locator('#figure-viewer');
    await viewer.waitFor();
    await viewer.getByText('2×',{exact:true}).tap();
    assert.equal(await viewer.locator('footer [aria-pressed=true]').innerText(),'2×');
    assert.ok(await page.locator('#figure-port').evaluate(el=>el.scrollWidth>el.clientWidth));
    await page.locator('#figure-close').tap();
    await viewer.waitFor({state:'hidden'});
    const after=await figure.evaluate(el=>el.getBoundingClientRect().top);
    assert.ok(Math.abs(after-before)<2,'figure moved from '+before+' to '+after);
    assert.equal(await viewer.locator('canvas').count(),0);
    assert.ok(await page.isHidden('#toolbar'));
    assert.deepEqual(await messages('reflow'),[]);
  });

  for(const reflow of [false,true]){
    await t.test('the first readable frame hides both bars, including on restore in '+(reflow?'reflow':'PDF'),async t=>{
      const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow,script:()=>{
        window.onPaint=()=>{window.hadBars=['toolbar','navigation'].some(id=>document.getElementById(id).getClientRects().length>0);};
      }});
      await page.waitForSelector('[data-page="2"] '+(reflow?'.flow-text p':'.textLayer span'));
      assert.equal(await page.evaluate(()=>window.hadBars),false);
      await showTools(page);
      await page.touchscreen.tap(190,344);
      await page.waitForSelector('#navigation',{state:'hidden'});
      assert.ok(await page.isHidden('#toolbar'));
      await page.keyboard.press('Meta+f');
      await page.waitForSelector('#search-input');
      assert.ok(await page.isVisible('#navigation'));
      assert.deepEqual(await messages('page'),[]);
    });
  }

  await t.test('worker and authorized PDF reads overlap before the first canvas',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const fetch=window.fetch;
      let release;
      const gate=new Promise(resolve=>{release=resolve;});
      window.fetch=async(url,options)=>{
        if(String(url).endsWith('/vendor/pdf.worker.mjs'))await gate;
        if(String(url).endsWith('/document-block/0')){
          window.openingPosition=document.getElementById('loading-position').textContent;
          release();
        }
        return fetch(url,options);
      };
    }});
    await page.waitForSelector('.pdf-page[data-page="2"][data-rendered=true]');
    const times=await page.evaluate(()=>performance.getEntriesByName('orna.reader.firstPaint').map(m=>m.duration));
    assert.equal(times.length,1);
    assert.ok(times[0]>0);
    assert.equal(await page.evaluate(()=>window.openingPosition),'第 2 页');
    assert.equal(await page.evaluate(()=>window.parsedPosition),'第 2 页　/　共 3 页');
    assert.ok(await page.isHidden('#status'));
    assert.deepEqual(await messages('document'),[{type:'document',pages:3}]);
    assert.deepEqual(await messages('painted'),[{type:'painted'}]);
    await showTools(page);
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
    await showTools(page);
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
      await showTools(page);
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
  await t.test('a synced highlight from reflow opens PDF coordinates and can return without changing the book preference',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:true,fontSize:26,script:()=>{
      window.onAnnotations=()=>JSON.stringify({version:1,fingerprint:'a'.repeat(64),items:[
        {id:'46747646-45b2-4fe6-b014-67e3bac95619',color:0,rects:[[1,132,762,430,773]]},
        {id:'46747646-45b2-4fe6-b014-67e3bac95620',color:1,rects:[[2,132,762,430,773]]}
      ]});
    }});
    const mark='[data-page="1"].pdf-page .highlight-rect';
    await page.waitForSelector('.flowing[data-page="1"] .flow-text');
    const article=page.locator('.flowing[data-page="2"] .flow-text');
    await article.waitFor();
    await page.locator('#scroller').evaluate(node=>{node.scrollTop+=720;});
    const before=await article.boundingBox();
    await page.waitForSelector(mark,{state:'attached'});
    assert.ok(await page.isHidden(mark));
    await showTools(page);
    await page.tap('#marks-toggle');
    await page.tap('.mark-row[data-page="1"]');
    await page.waitForSelector(mark+'[data-current=true]');
    assert.ok(await page.isVisible('.pdf-page[data-page="1"] canvas'));
    await page.tap('#marks-toggle');
    await page.tap('.mark-row[data-page="2"]');
    await page.waitForSelector('[data-page="2"] .highlight-rect[data-current=true]');
    await page.tap('#reading-back');
    assert.equal(await page.inputValue('#page-number'),'1');
    assert.ok(await page.isVisible('.pdf-page[data-page="1"] canvas'));
    await page.tap('#reading-back');
    assert.equal(await page.inputValue('#page-number'),'2');
    await article.waitFor();
    assert.ok(Math.abs((await article.boundingBox()).y-before.y)<3);
    assert.equal(await article.evaluate(node=>getComputedStyle(node).fontSize),'26px');
    assert.ok(await page.isDisabled('#reading-back'));
    assert.deepEqual(await messages('fontSize'),[]);
    assert.deepEqual(await messages('reflow'),[]);
    assert.deepEqual((await messages('page')).map(m=>m.page),[1,2,1,2]);
  });
  await t.test('reflow translates only the selected words and locates that occurrence after sidebar resizing',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:true,script:()=>{
      window.onTranslate=()=>({ok:true,text:'一条河流'});
    }});
    const article='.flowing[data-page="2"] .flow-text';
    await page.waitForSelector('.flowing[data-page="1"] .flow-text');
    const start=await page.locator(article+' p').first().evaluate(node=>{
      const text=node.firstChild,offset=text.data.indexOf('River',1);
      const range=new Range();
      range.setStart(text,offset);
      range.setEnd(text,offset+5);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return offset;
    });
    assert.ok(start>0);
    await page.waitForSelector('#selection-toolbar');
    assert.deepEqual(await messages('translate'),[]);
    await page.tap('#selection-translate');
    await page.waitForSelector('#translation-panel[data-state=ready]');
    assert.equal(await page.textContent('#translation-source'),'River');
    assert.equal(await page.textContent('#translation-result'),'一条河流');
    await page.setViewportSize({width:1024,height:768});
    await page.waitForSelector(article);
    await waitForPassage(page);
    await page.tap('#translation-locate');
    await page.waitForSelector(article);
    await waitForPassage(page);
    const offset=await page.locator(article).evaluate(node=>{
      const range=CSS.highlights?.get('orna-translation')?.values().next().value;
      if(!range)return null;
      return node.contains(range.startContainer)?range.startOffset:-1;
    });
    if(offset!==null)assert.equal(offset,start);
    assert.deepEqual(await messages('translate'),[{type:'translate',text:'River',target:'zh-CN',requestId:1}]);
    assert.deepEqual(await messages('reflow'),[]);
    assert.deepEqual(await messages('page'),[]);
    assert.ok(await page.isDisabled('#reading-back'));
  });
  async function openBookmark(t,{reflow=false,width=320,height=568,chinese=false}={}){
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow,script:()=>{
      window.bookmarkText=[];
      const fill=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(text,...rest){
        if(this.canvas.matches?.('.bookmark-canvas'))window.bookmarkText.push(text);
        return fill.call(this,text,...rest);
      };
      const replies=['denied','failed','saved','cancelled','shared','shared'];
      window.onBookmark=()=>replies.shift();
    }});
    await page.setViewportSize({width,height});
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    const layer=reflow?'.flowing[data-page="2"] .flow-text p':'.pdf-page[data-page="2"] .textLayer span';
    const quote=chinese?'村边的河流':reflow?'a quiet village':'winds past';
    await page.locator(layer).first().evaluate((node,{chinese,quote})=>{
      // The fixture uses Helvetica. Supply a Chinese passage in the reflow text
      // layer while keeping the title and interface locale the same.
      const text=node.firstChild;
      if(chinese)text.data=text.data.replace('a quiet village',quote);
      const offset=text.data.indexOf(quote),range=new Range();
      range.setStart(text,offset);
      range.setEnd(text,offset+quote.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    },{chinese,quote});
    await page.waitForSelector('#selection-bookmark');
    const bar=await page.locator('#selection-toolbar').boundingBox();
    assert.ok(bar.x>=0&&bar.x+bar.width<=width&&bar.y>=0&&bar.y+bar.height<=height);
    const requests=[];
    const artwork=bookmarkAssets.map(name=>new URL(name,page.url()).href);
    page.on('request',request=>{
      if(request.method()!=='GET'||(!request.url().startsWith('blob:')&&!artwork.includes(request.url())))
        requests.push(request.url());
    });
    const cursor=await page.evaluate(()=>window.events.length);
    await page.evaluate(()=>document.getElementById('selection-bookmark').click());
    assert.ok(await page.isHidden('#bookmark-editor'));
    if(!reflow)await page.evaluate(()=>{
      // iOS can collapse its document selection on touch, before firing click.
      document.getElementById('selection-bookmark').addEventListener('pointerdown',
        ()=>getSelection().removeAllRanges(),{once:true});
    });
    await page.tap('#selection-bookmark');
    await page.waitForSelector('dialog#bookmark-editor[open] .bookmark-canvas');
    const canvas=page.locator('#bookmark-editor .bookmark-canvas');
    assert.equal(await canvas.evaluate(node=>node.width),1080);
    assert.equal(await canvas.getAttribute('aria-label'),quote);
    // A compatibility click left over from the toolbar must not enter preview.
    await canvas.evaluate(node=>node.dispatchEvent(new MouseEvent('click',{detail:1,bubbles:true})));
    assert.ok(await page.isVisible('#bookmark-preview'));
    assert.ok(await page.isHidden('#bookmark-edit'));
    const box=await canvas.boundingBox();
    assert.ok(box.width>0&&box.height>0&&box.x>=0&&box.x+box.width<=width+1);
    // Some templates place the title one glyph at a time. Reject extra text,
    // including decorative opening quotes, page numbers and QR instructions.
    const drawn=await page.evaluate(()=>window.bookmarkText.join(''));
    assert.ok(drawn.includes(quote)&&drawn.includes('<b>River</b>')&&drawn.includes('Orna Reader'),drawn);
    assert.match(drawn.replace(quote,'').replace('<b>River</b>','').replace('Orna Reader',''),/^\d{4}\.\d{2}\.\d{2}$/);
    const save=await page.locator('#bookmark-save').boundingBox(),share=await page.locator('#bookmark-share').boundingBox();
    assert.ok(save&&share&&save.width>0&&Math.abs(save.width-share.width)<1);
    assert.ok(save.x>=0&&save.x+save.width<=share.x&&share.x+share.width<=width+1);
    assert.deepEqual(await messages('bookmark'),[]);
    return {page,canvas,async finish(actions){
      await page.waitForSelector('#bookmark-editor',{state:'hidden'});
      assert.equal(await canvas.getAttribute('aria-label'),null);
      assert.ok(await page.isHidden('#selection-toolbar'));
      assert.equal(await page.inputValue('#page-number'),'2');
      assert.equal(await page.isVisible('.flowing[data-page="2"] .flow-text'),reflow);
      assert.ok(await page.isDisabled('#reading-back'));
      assert.deepEqual(await messages('page'),[]);
      assert.deepEqual(requests,[]);
      const scopes=await messages('selectionScope');
      assert.ok(scopes.some(m=>m.body)&&!scopes.at(-1).body);
      assert.ok(scopes.every(m=>typeof m.body==='boolean'&&Object.keys(m).sort().join()==='body,type'));
      const calls=await page.evaluate(cursor=>window.events.slice(cursor).filter(m=>m.type!=='selectionScope').map(event=>
        [event.type,event.action,event.includeWebsite,Object.keys(event).sort()]),cursor);
      assert.deepEqual(calls,actions.map(({action,includeWebsite})=>['bookmark',action,includeWebsite,
        includeWebsite?['action','includeWebsite','png','type']:['action','png','type']]));
    }};
  }

  await t.test('repeated bookmark taps survive lost pointerup, lost touchend and early WebKit collapse',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),script:()=>{
      for(const type of ['pointerdown','pointerup','touchend']){
        document.addEventListener(type,event=>{
          if(!event.target.closest?.('#selection-bookmark')||!window.omitRelease)return;
          if(type==='pointerdown')getSelection().removeAllRanges();
          if(type!=='pointerdown'||window.omitRelease===2)event.stopImmediatePropagation();
        },true);
      }
    }});
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    const span=page.locator('.pdf-page[data-page="2"] .textLayer span').first();
    for(const [i,quote] of ['River','winds','past'].entries()){
      await span.evaluate((node,{i,quote})=>{
        window.omitRelease=i;
        const start=node.firstChild.data.indexOf(quote);
        getSelection().setBaseAndExtent(node.firstChild,start,node.firstChild,start+quote.length);
      },{i,quote});
      await page.tap('#selection-bookmark');
      await page.waitForSelector('dialog[open] .bookmark-canvas');
      assert.equal(await page.getAttribute('.bookmark-canvas','aria-label'),quote);
      await page.tap('#bookmark-cancel');
      assert.ok(await page.isHidden('#bookmark-editor'));
    }
    assert.deepEqual(await messages('bookmark'),[]);
    assert.deepEqual(await messages('page'),[]);
  });

  await t.test('bookmark rejects a replacement range, supports keyboard and restores field editing',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true})});
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    await showTools(page);
    const lines=page.locator('.pdf-page[data-page="2"] .textLayer span').filter({hasText:'River'});
    const select=node=>{
      const range=new Range();
      range.setStart(node.firstChild,0);
      range.setEnd(node.firstChild,5);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    };
    await lines.first().evaluate(select);
    const button=page.locator('#selection-bookmark');
    await button.waitFor();
    await button.evaluate(el=>el.click());
    assert.ok(await page.isHidden('#bookmark-editor'));
    await button.hover();
    await page.mouse.down();
    await lines.nth(1).evaluate(select);
    await page.mouse.up();
    assert.ok(await page.isHidden('#bookmark-editor'));
    await page.focus('#page-number');
    await page.waitForFunction(()=>window.events.filter(m=>m.type==='selectionScope').at(-1)?.body===false);
    // Keyboard activation must target the freshly selected line.
    await button.waitFor({state:'hidden'});
    await page.locator('#page-number').blur();
    await lines.first().evaluate(select);
    await button.waitFor();
    await button.press('Enter');
    await page.waitForSelector('dialog[open] .bookmark-canvas');
    assert.equal(await page.getAttribute('.bookmark-canvas','aria-label'),'River');
    assert.deepEqual(await messages('bookmark'),[]);
  });

  await t.test('selection handles keep a live range and a delayed bookmark tap uses the adjusted text once',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true})});
    await page.waitForSelector('.pdf-page[data-page="3"][data-rendered=true]');
    const span=page.locator('.pdf-page[data-page="2"] .textLayer span').first();
    await span.evaluate(node=>{
      const range=new Range();
      range.setStart(node.firstChild,0);
      range.setEnd(node.firstChild,5);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.waitForSelector('#selection-bookmark');
    await span.evaluate(node=>{
      // Simulate a native handle adjustment. The toolbar hides on down,
      // but WebKit still needs the old anchor to extend the selection.
      node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      if(getSelection().toString()!=='River')throw Error('lost drag anchor');
      getSelection().extend(node.firstChild,11);
      node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    });
    await page.waitForSelector('#selection-bookmark');
    const button=page.locator('#selection-bookmark');
    const box=await button.boundingBox();
    const point=()=>page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await point();
    await page.mouse.down();
    await page.mouse.move(1,1);
    await page.mouse.up();
    assert.ok(await page.isHidden('#bookmark-editor'));
    await point();
    await page.mouse.down();
    await page.evaluate(()=>getSelection().removeAllRanges());
    await page.waitForSelector('#selection-toolbar',{state:'hidden'});
    await page.mouse.up();
    await page.waitForSelector('dialog[open] .bookmark-canvas');
    assert.equal(await page.getAttribute('.bookmark-canvas','aria-label'),'River winds');
    await page.tap('#bookmark-cancel');
    assert.deepEqual(await messages('bookmark'),[]);
    assert.deepEqual(await messages('page'),[]);
  });

  async function selectedOption(page,group){
    const states=await page.locator('#bookmark-'+group+' button').evaluateAll(
      nodes=>nodes.map(node=>node.getAttribute('aria-pressed')));
    assert.equal(states.filter(value=>value==='true').length,1,group);
    assert.ok(states.every(value=>value==='true'||value==='false'),group);
    return states.indexOf('true');
  }

  await t.test('320px phone edits a PDF selection locally, resets the bookmark and cancels',async t=>{
    const {page,canvas,finish}=await openBookmark(t);
    const buttons=group=>page.locator('#bookmark-'+group+' button');
    const options=()=>Promise.all(['themes','swatches','types','sizes','forms'].map(group=>selectedOption(page,group)));
    const flags=()=>Promise.all(['credit','dated','qr'].map(id=>page.getAttribute('#bookmark-'+id,'aria-checked')));
    assert.deepEqual(await buttons('themes').allTextContents(),['扉页','相纸','映色']);
    assert.deepEqual(await buttons('types').allTextContents(),['Garamond','Lora','Inter','Caveat']);
    assert.equal(await buttons('sizes').count(),3);
    const defaults=await options();
    assert.equal(defaults[0],0);
    assert.equal(defaults[2],1);
    assert.equal(defaults[3],1);
    assert.deepEqual(await flags(),['true','true','true']);
    assert.ok(await page.isHidden('#bookmark-details'));
    await page.keyboard.press('Control+f');
    assert.ok(await page.isHidden('#search-panel'));
    await canvas.evaluate(node=>{window.originalPNG=node.toDataURL();});
    for(const [group,count] of [['themes',3],['swatches',6]]){
      const styles=new Set();
      assert.equal(await buttons(group).count(),count);
      for(let i=0;i<count;i++){
        await buttons(group).nth(i).tap();
        assert.equal(await selectedOption(page,group),i);
        // Keep full-sized PNGs in the browser.
        styles.add(await canvas.evaluate(node=>{
          const sample=document.createElement('canvas');
          sample.width=sample.height=24;
          sample.getContext('2d').drawImage(node,0,0,24,24);
          return sample.toDataURL();
        }));
      }
      assert.equal(styles.size,count,group);
    }
    await buttons('types').nth(2).tap();
    await page.tap('#bookmark-more');
    await page.waitForSelector('#bookmark-details');
    assert.ok(await page.isHidden('#bookmark-quick'));
    await buttons('sizes').first().tap();
    const form=defaults[4]===0?1:0;
    await buttons('forms').nth(form).tap();
    await page.tap('#bookmark-credit');
    await page.tap('#bookmark-dated');
    await page.evaluate(()=>window.bookmarkText=[]);
    await page.tap('#bookmark-qr');
    assert.deepEqual(await flags(),['false','false','false']);
    assert.equal(await page.evaluate(()=>window.bookmarkText.join('')),'winds pastOrna');
    await page.tap('#bookmark-finish');
    await page.waitForSelector('#bookmark-quick');
    assert.deepEqual(await options(),[2,5,2,0,form]);
    assert.equal(await page.getAttribute('#bookmark-preview','aria-label'),'预览书签');
    await page.tap('#bookmark-preview');
    await page.waitForSelector('#bookmark-edit');
    assert.ok(await page.isHidden('#bookmark-tray'));
    assert.ok(await canvas.evaluate(node=>node.toDataURL()!==window.originalPNG));
    await page.tap('#bookmark-edit');
    await page.tap('#bookmark-more');
    assert.deepEqual(await options(),[2,5,2,0,form]);
    assert.deepEqual(await flags(),['false','false','false']);
    await page.tap('#bookmark-reset');
    assert.deepEqual(await options(),defaults);
    assert.deepEqual(await flags(),['true','true','true']);
    assert.ok(await canvas.evaluate(node=>node.toDataURL()===window.originalPNG));
    if(await page.isVisible('#bookmark-finish'))await page.tap('#bookmark-finish');
    await page.tap('#bookmark-cancel');
    await finish([]);
  });

  await t.test('a Chinese excerpt selects Chinese fonts independent of its English title',async t=>{
    const {page,finish}=await openBookmark(t,{reflow:true,chinese:true,width:393,height:852});
    const types=page.locator('#bookmark-types button');
    assert.deepEqual(await types.allTextContents(),['书宋','黑体','文楷','手书']);
    assert.equal(await selectedOption(page,'types'),2);
    await types.last().tap();
    assert.equal(await selectedOption(page,'types'),3);
    await page.tap('#bookmark-cancel');
    await finish([]);
  });

  // Check all three finder patterns on the default 1080 px layout. Read
  // pixels from the actual preview, independently of the bridge payload.
  function hasBookmarkQR(canvas){
    const cell=6,side=37*cell;
    const data=canvas.getContext('2d').getImageData(canvas.width-94-side,canvas.height-249,side,side).data;
    for(const [x,y] of [[4,4],[26,4],[4,26]]){
      for(let v=-1;v<=7;v++)for(let u=-1;u<=7;u++){
        const radius=Math.max(Math.abs(u-3),Math.abs(v-3));
        const index=((y+v)*cell+3)*side+(x+u)*cell+3;
        if((data[index*4]<128)!==(radius===3||radius<=1))return false;
      }
    }
    return true;
  }

  await t.test('iPad reflow bookmark exports only on trusted taps, with an optional website',async t=>{
    const {page,canvas,finish}=await openBookmark(t,{width:1024,height:768,reflow:true});
    const rejectScriptedClicks=async()=>{
      await page.evaluate(async()=>{
        document.getElementById('bookmark-save').click();
        document.getElementById('bookmark-share').dispatchEvent(new MouseEvent('click',{bubbles:true}));
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      });
      assert.equal(await page.evaluate(()=>window.events.some(m=>m.type==='bookmark')),false);
    };
    await rejectScriptedClicks();
    await page.tap('#bookmark-preview');
    await page.waitForSelector('#bookmark-save');
    await rejectScriptedClicks();
    await page.tap('#bookmark-edit');
    // Both surfaces allow trusted save/share and recovery after failure.
    const actions=[
      {action:'save',notice:/允许.*添加照片/},
      {action:'save',switchTo:'preview',notice:/失败.*重试/},
      {action:'save',notice:/已保存/},
      {action:'share',switchTo:'edit',includeWebsite:true},
      {action:'share',switchTo:'preview',includeWebsite:true},
    ];
    for(const [i,{action,switchTo,notice}] of actions.entries()){
      if(switchTo)await page.tap('#bookmark-'+switchTo);
      await page.tap('#bookmark-'+action);
      await page.waitForFunction(n=>window.events.filter(m=>m.type==='bookmark').length===n,i+1);
      if(notice)assert.match(await page.textContent('#bookmark-message'),notice);
      else assert.ok(await page.isHidden('#bookmark-message'));
    }
    const matches=await canvas.evaluate(async node=>{
      const calls=window.events.filter(m=>m.type==='bookmark'),png=calls[0].png;
      if(!/^iVBORw0KGgo/.test(png)||!calls.every(m=>m.png===png))return false;
      const image=new Image();
      image.src='data:image/png;base64,'+png;
      await image.decode();
      // Match the native exporter's size and pixel bounds.
      if(image.naturalWidth!==1080||image.naturalHeight<1200||image.naturalHeight>8192||
        atob(png).length>8*1024*1024)return false;
      const copy=document.createElement('canvas');
      copy.width=image.naturalWidth;copy.height=image.naturalHeight;
      copy.getContext('2d').drawImage(image,0,0);
      return copy.toDataURL()===node.toDataURL();
    });
    assert.ok(matches);
    assert.ok(await canvas.evaluate(hasBookmarkQR));
    await page.tap('#bookmark-edit');
    await page.tap('#bookmark-more');
    await page.evaluate(()=>window.bookmarkText=[]);
    await page.tap('#bookmark-qr');
    assert.equal(await page.getAttribute('#bookmark-qr','aria-checked'),'false');
    assert.equal(await canvas.evaluate(hasBookmarkQR),false);
    const footer=await page.evaluate(()=>window.bookmarkText.join(''));
    assert.ok(footer.includes('Orna')&&!footer.includes('Orna Reader'),footer);
    await page.tap('#bookmark-finish');
    await page.tap('#bookmark-preview');
    await page.tap('#bookmark-share');
    await page.waitForFunction(n=>window.events.filter(m=>m.type==='bookmark').length===n,actions.length+1);
    assert.ok(await canvas.evaluate(node=>{
      const calls=window.events.filter(m=>m.type==='bookmark');
      return calls.at(-1).png!==calls[0].png&&'data:image/png;base64,'+calls.at(-1).png===node.toDataURL();
    }));
    await page.tap('#bookmark-done');
    await finish([...actions,{action:'share'}]);
  });

  await t.test('copy is local and a missing model has an explicit settings action',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
      window.onTranslate=()=>({ok:false,error:'translation_not_configured'});
    }});
    await page.setViewportSize({width:320,height:568});
    await showTools(page);
    await page.tap('#palette-toggle');
    await page.tap('button[data-palette=night]');
    await page.tap('#palette-close');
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
    const narrowPort=await page.locator('#scroller').evaluate(node=>node.clientWidth);
    await page.tap('#translation-close');
    await page.waitForFunction(()=>events.some(m=>m.type==='cancelTranslation'));
    await page.evaluate(()=>window.finishTranslation({ok:true,text:'LATE'}));
    assert.equal(await page.locator('#translation-source').textContent(),'');
    assert.equal(await page.locator('#translation-result').textContent(),'');
    assert.equal(await page.evaluate(()=>CSS.highlights?.has('orna-translation')||!!document.querySelector('.translation-mark')),false);
    assert.deepEqual(await messages('cancelTranslation'),[{type:'cancelTranslation',requestId:1}]);
    assert.deepEqual(await messages('page'),[]);
    // WebKit can still expose the narrow text layer for a frame after closing.
    // Select on the refitted page, after the old spans have been discarded.
    await page.waitForFunction(width=>
      document.querySelector('.pdf-page[data-page="2"][data-rendered=true]')?.clientWidth>width,narrowPort);
    await selectRiver(page);
    assert.equal(await page.evaluate(()=>getSelection().toString()),'River');
    assert.deepEqual(await messages('page'),[]);
    assert.equal((await messages('translate')).length,1);
  });

  await t.test('returning from the restored reading position during loading never starts the parser',async t=>{
    const {page,messages}=await open(t,{initial:82,pages:208,script:()=>{
      const fetch=window.fetch,create=URL.createObjectURL;
      window.createdURLs=0;
      URL.createObjectURL=(...args)=>{window.createdURLs++;return create(...args);};
      window.fetch=async(url,options)=>{
        const response=await fetch(url,options);
        if(String(url).endsWith('/document-block/0')){
          const data=await response.arrayBuffer();
          await new Promise(resolve=>{window.finishRead=resolve;});
          return {ok:true,arrayBuffer:async()=>data};
        }
        return response;
      };
    }});
    await page.waitForFunction(()=>!!window.finishRead);
    assert.equal(await page.textContent('#reader-title'),'<b>River</b>');
    assert.equal(await page.textContent('#loading-label'),'正在排版');
    assert.ok(await page.isVisible('#loading-position'));
    assert.equal(await page.textContent('#loading-position'),'第 82 页　/　共 208 页');
    assert.ok(await page.isHidden('#marks-toggle'));
    await page.tap('#back');
    await page.evaluate(async()=>{
      window.finishRead();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    assert.equal(await page.evaluate(()=>window.createdURLs),0);
    assert.equal((await messages('close')).length,1);
    assert.deepEqual(await messages('page'),[]);
    assert.deepEqual(await messages('document'),[]);
    assert.deepEqual(await messages('annotations'),[]);
    assert.deepEqual(await messages('failure'),[]);
  });

  await t.test('an invalid length fails before requesting a document block',async t=>{
    const pdf=sparsePdf(),{page,messages}=await open(t,{pdf,length:0});
    await page.waitForSelector('#status[data-stage=error]');
    assert.equal(pdf.count,0);
    assert.deepEqual(await messages('failure'),[]);
    assert.deepEqual(await messages('page'),[]);
    await page.tap('#back');
  });

  await t.test('a short first block retries without marking a valid PDF corrupt',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const fetch=window.fetch;
      let once=true;
      window.fetch=(url,options)=>{
        if(once&&String(url).endsWith('/document-block/0')){
          once=false;
          return Promise.resolve(new Response(new Uint8Array(4)));
        }
        return fetch(url,options);
      };
    }});
    await page.waitForSelector('#status[data-stage=error] button');
    assert.ok(await page.isVisible('#back'));
    assert.ok(await page.isHidden('#loading-position'));
    assert.deepEqual(await messages('document'),[]);
    assert.deepEqual(await messages('painted'),[]);
    await page.tap('#status button');
    await page.waitForSelector('[data-page="2"][data-rendered=true]');
    assert.ok(await page.isHidden('#toolbar')&&await page.isHidden('#navigation'));
    assert.deepEqual(await messages('document'),[{type:'document',pages:3}]);
    assert.deepEqual(await messages('failure'),[]);
    assert.deepEqual(await messages('page'),[]);
  });

  const streamBlock=page=>page*12; // Sparse page streams are 12 MiB apart.
  await t.test('flat page dictionaries beside images do not pull the whole scan',async t=>{
    const pdf=sparsePdf({distributed:true});
    const {page}=await open(t,{pdf,initial:1});
    await page.waitForSelector('[data-page="2"][data-rendered=true]');
    assert.ok(pdf.requested(1)&&pdf.requested(2)&&!pdf.requested(7));
    assert.ok(pdf.transferred()<6*1024*1024);
    await page.locator('[data-page="7"].pdf-page').evaluate(node=>node.scrollIntoView({block:'center'}));
    await page.waitForSelector('[data-page="7"][data-rendered=true]');
    assert.match(await page.locator('[data-page="7"]').textContent(),/Sparse archive page 7/);
    assert.ok(pdf.requested(7)&&!pdf.requested(4)&&!pdf.requested(10));
  });
  await t.test('short reversals reuse the rendered canvas and text, distant jumps release them',async t=>{
    const {page}=await open(t,{pdf:fixture({extraPages:7}),initial:2,dpr:3});
    const second=page.locator('.pdf-page[data-page="2"]');
    await page.waitForSelector('[data-page="2"][data-rendered=true]');
    const canvas=await second.locator('canvas').elementHandle();
    const text=await second.locator('.textLayer').elementHandle();
    const scroll=async n=>{
      const slot=page.locator('.pdf-page[data-page="'+n+'"]');
      await slot.evaluate(node=>node.scrollIntoView({block:'center'}));
      await page.waitForFunction(n=>document.getElementById('page-number').value===String(n)&&
        document.querySelector('.pdf-page[data-page="'+n+'"][data-rendered=true]'),n);
      const pixels=await page.locator('#pages canvas').evaluateAll(nodes=>nodes.reduce((sum,c)=>sum+c.width*c.height,0));
      assert.ok(pixels<=48_000_000,'page '+n+' had '+pixels+' backing pixels');
    };
    for(const n of [3,4,5,2]){
      await scroll(n);
      assert.ok(await canvas.evaluate(c=>c.isConnected&&c.width>0));
      assert.ok(await text.evaluate(layer=>layer.isConnected&&layer.textContent.includes('River')));
    }
    await scroll(9);
    assert.ok(await canvas.evaluate(c=>!c.isConnected&&c.width===0));
    assert.ok(await text.evaluate(layer=>!layer.isConnected));
  });
  await t.test('a delayed neighbor cannot hold the next visible page behind it',async t=>{
    const {page}=await open(t,{pdf:sparsePdf(),initial:7,script:()=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(String(url).endsWith('/document-block/72'))await new Promise(resolve=>{window.releaseSix=resolve;});
        return original(url,options);
      };
    }});
    await page.waitForFunction(()=>!!window.releaseSix);
    try{
      await page.locator('.pdf-page[data-page="8"]').evaluate(node=>node.scrollIntoView({block:'center'}));
      await page.waitForSelector('[data-page="8"][data-rendered=true]');
    }finally{await page.evaluate(()=>window.releaseSix());}
  });

  await t.test('a sparse archive restores and retries a distant block without downloading the book',async t=>{
    const pdf=sparsePdf();
    const {page,messages}=await open(t,{pdf,initial:7,failBlock:streamBlock(11)});
    await page.waitForSelector('[data-page="7"][data-rendered=true]');
    assert.match(await page.locator('[data-page="7"]').textContent(),/Sparse archive page 7/);
    assert.ok(pdf.requested(7)&&!pdf.requested(11));
    assert.ok(pdf.transferred()<pdf.length/10);
    const [snapshot]=await messages('annotations');
    assert.equal(JSON.parse(snapshot.identity)[1],pdf.length);
    await showTools(page);
    await page.tap('#page-number');
    await page.fill('#target-page','11');
    await page.tap('#go-page');
    await page.waitForSelector('#status[data-stage=error] button');
    assert.deepEqual(await messages('page'),[]);
    assert.ok(await page.isVisible('#back'));
    await page.tap('#status button');
    await page.waitForSelector('[data-page="11"][data-rendered=true]');
    assert.match(await page.locator('[data-page="11"]').textContent(),/Sparse archive page 11/);
    assert.ok(pdf.requested(11));
    await page.tap('#reading-back');
    await page.waitForSelector('[data-page="7"][data-rendered=true]');
    assert.equal(await page.inputValue('#page-number'),'7');
    assert.deepEqual((await messages('page')).map(m=>m.page),[11,7]);
    assert.equal((await messages('document')).length,1);
    assert.equal((await messages('painted')).length,1);
    assert.deepEqual(await messages('failure'),[]);
    assert.ok(pdf.transferred()<pdf.length/10);
  });

  for(const missing of ['first','tail','jump']){
    await t.test('return to library while waiting for a missing '+missing+' block',async t=>{
      const failBlock={first:0,tail:streamBlock(12),jump:streamBlock(11)}[missing];
      const {page,messages}=await open(t,{pdf:sparsePdf(),initial:7,failBlock});
      if(missing==='jump'){
        await page.waitForSelector('[data-page="7"][data-rendered=true]');
        await showTools(page);
        await page.tap('#page-number');
        await page.fill('#target-page','11');
        await page.tap('#go-page');
      }
      await page.waitForSelector('#status[data-stage=error] button');
      await page.tap('#back');
      assert.equal((await messages('close')).length,1);
      assert.deepEqual(await messages('failure'),[]);
      assert.equal((await messages('document')).length,missing==='jump'?1:0);
      assert.deepEqual(await messages('page'),[]);
    });
  }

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
    await showTools(page);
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
    assert.ok(await page.isVisible('#palette-panel'));
    await page.tap('#palette-close');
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
  await t.test('phone returns through outline and page jumps to the exact reading position without leaving the book',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({tall:true})});
    await page.setViewportSize({width:320,height:640});
    await box(page,2);
    await showTools(page);
    const back=page.locator('#reading-back');
    const button=await back.boundingBox();
    assert.ok(button.x>=0&&button.width>=44&&button.height>=44);
    assert.ok((await page.locator('#slider').boundingBox()).width>=44);
    assert.ok(await back.isDisabled());
    await page.tap('#previous');
    await page.tap('#next');
    await page.locator('#scroller').evaluate(node=>{node.scrollTop+=190;});
    const before=await box(page,2);
    assert.ok(await back.isDisabled());
    await page.tap('#page-number');
    await page.fill('#target-page','3');
    await page.tap('#go-page');
    await box(page,3);
    await page.tap('#outline-toggle');
    await page.tap('.outline-link');
    assert.equal(await page.inputValue('#page-number'),'1');
    await back.tap();
    assert.equal(await page.inputValue('#page-number'),'3');
    await back.tap();
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.ok(Math.abs((await box(page,2)).y-before.y)<2);
    assert.ok(await back.isDisabled());
    assert.deepEqual((await messages('page')).map(m=>m.page),[1,2,3,1,3,2]);
    assert.deepEqual(await messages('close'),[]);
    await page.tap('#back');
    assert.equal((await messages('close'))[0].page,2);
  });
  await t.test('tablet slider records one return point per gesture, including after cancellation',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({extraPages:4})});
    await page.setViewportSize({width:1194,height:834});
    await box(page,2);
    await showTools(page);
    const drag=(numbers,end)=>page.locator('#slider').evaluate((slider,{numbers,end})=>{
      for(const n of numbers){
        slider.value=String(n);
        slider.dispatchEvent(new Event('input'));
      }
      slider.dispatchEvent(new Event(end));
    },{numbers,end});
    await drag([3,2],'pointerup');
    assert.ok(await page.isDisabled('#reading-back'));
    await drag([3,4,5],'pointercancel');
    await drag([6,7],'change');
    assert.equal(await page.inputValue('#page-number'),'7');
    for(const n of [5,2]){
      await page.tap('#reading-back');
      assert.equal(await page.inputValue('#slider'),String(n));
      assert.equal((await messages('page')).at(-1).page,n);
    }
    assert.ok(await page.isDisabled('#reading-back'));
  });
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
    await t.test('toolbar overlay preserves the page and only deliberate jumps write '+(duringInertia?'during inertia':'after idle'),async t=>{
      const {page,messages}=await open(t,{pdf:fixture({extraPages:3})});
      await box(page,2);
      await page.locator('#scroller').evaluate(node=>{
        node.dispatchEvent(new WheelEvent('wheel',{deltaY:480,bubbles:true}));
        node.scrollTop+=480;
      });
      await page.waitForFunction(()=>window.events.some(m=>m.type==='page'&&m.page===3));
      if(!duringInertia)await page.waitForTimeout(1450);
      const before=await box(page,3);
      await page.touchscreen.tap(201,334);
      await page.waitForSelector('#navigation');
      assert.equal(await page.inputValue('#page-number'),'3');
      assert.ok(Math.abs((await box(page,3)).y-before.y)<1);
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
  for(const [query,parts,destination] of [['Start',['Start'],1],['River',['River'],2],['End Delta',['End','Delta'],6],['nd Del',['nd','Del'],6]]){
    await t.test('selecting '+query+' reveals the text near the bottom of a tall page',async t=>{
      const {page,messages}=await open(t,{initial:1,pdf:fixture({tall:true,extraPages:destination>3?3:0})});
      const before=await box(page,1);
      await showTools(page);
      await page.tap('#search-toggle');
      await page.fill('#search-input',query);
      await page.waitForSelector('#hits button');
      assert.deepEqual(await messages('page'),[]);
      await page.tap('#hits button');
      await box(page,destination);
      await page.waitForFunction(()=>CSS.highlights.get('orna-search-current')?.size===1);
      const selected=await page.evaluate(()=>{
        const [range]=CSS.highlights.get('orna-search-current');
        const rects=[...range.getClientRects()].filter(rect=>rect.width>0);
        const text=range.startContainer===range.endContainer?[range.toString()]:
          [range.startContainer.data.slice(range.startOffset),range.endContainer.data.slice(0,range.endOffset)];
        const top=document.getElementById('toolbar').getBoundingClientRect().bottom;
        const bottom=document.getElementById('navigation').getBoundingClientRect().top;
        return {text,visible:rects.length>0&&rects.every(r=>r.top>=top&&r.bottom<=bottom)};
      });
      assert.deepEqual(selected,{text:parts,visible:true});
      assert.deepEqual(await messages('page'),[{type:'page',page:destination}]);
      if(destination!==1){
        await page.tap('#search-toggle');
        await page.tap('#search-clear');
        assert.equal(await page.evaluate(()=>CSS.highlights.has('orna-search-current')),false);
        await page.tap('#search-close');
      }
      await page.tap('#reading-back');
      assert.equal(await page.inputValue('#page-number'),'1');
      assert.equal((await messages('page')).at(-1).page,1);
      assert.ok(Math.abs((await box(page,1)).y-before.y)<2);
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
  for(const width of [393,1194]){
    await t.test('tapping toggles only the bars in both layouts at '+width+'px',async t=>{
      const {page,messages}=await open(t,{pdf:fixture({a4:true})});
      await page.setViewportSize({width,height:834});
      await box(page,1);
      await showTools(page);
      for(const layout of ['.textLayer span','.flow-text p']){
        if(layout==='.flow-text p'){
          await page.tap('#palette-toggle');
          await page.tap('#text-mode');
          await page.tap('#palette-close');
          await page.waitForSelector('[data-page="1"].flowing');
        }
        const line=page.locator('[data-page="2"] '+layout).first();
        const rect=await line.boundingBox();
        const header=await page.locator('#toolbar').boundingBox();
        assert.ok(rect.y>=header.height,'opening line must clear the top bar');
        const port=()=>page.locator('#scroller').evaluate(s=>[s.clientHeight,s.scrollTop,s.scrollLeft]);
        const before=await port();
        for(const state of ['hidden','visible']){
          await page.touchscreen.tap(190,344);
          await page.locator('#navigation').waitFor({state});
          assert.deepEqual(await port(),before);
          assert.equal(await page.textContent("#reading-pages"),"2 / 3");
          assert.equal(await page.textContent("#reading-percent"),"66.7%");
          assert.deepEqual(await line.boundingBox(),rect);
          assert.equal(await page.inputValue('#page-number'),'2');
        }
      }
      assert.deepEqual(await messages('page'),[]);
    });
  }
  await t.test('diagonal scrolling locks fitted pages but leaves manual panning available',async t=>{
    const {page}=await open(t,{pdf:fixture({paragraph:true,wide:true})});
    await box(page,3);
    await showTools(page);
    const port=page.locator('#scroller');
    const position=()=>port.evaluate(s=>[s.scrollLeft,s.scrollTop]);
    for(const mode of ['content','width','manual']){
      if(mode==='width')await fit(page);
      if(mode==='manual'){
        await page.tap('#palette-toggle');
        await page.tap('#zoom-in');
        await page.tap('#palette-close');
        const sheet=await box(page,2);
        assert.ok(Math.abs(sheet.x+sheet.width/2-196.5)<1,'zoom keeps the portrait sheet centered');
      }
      assert.equal(await page.getAttribute('#fit','data-mode'),mode);
      const [left,top]=await position();
      if(mode==='content')assert.ok((await box(page,2)).x<-20,'content has cropped margins');
      if(mode!=='manual')assert.equal(await port.evaluate(s=>s.scrollWidth-s.clientWidth),0);
      if(mode==='width')await assertFitted(page,2);
      await page.mouse.move(194,420);
      // WebKit distributes a single wheel gesture over several animation frames.
      // Check the whole path, including any sideways movement before it settles.
      await port.evaluate(s=>{
        const x=s.scrollLeft;
        s.maxDrift=0;
        s.onscroll=()=>{s.maxDrift=Math.max(s.maxDrift,Math.abs(s.scrollLeft-x));};
      });
      await page.mouse.wheel(40,76);
      await page.waitForFunction(y=>document.getElementById('scroller').scrollTop>=y+75,top);
      const drift=await port.evaluate(s=>{s.onscroll=null;return s.maxDrift;});
      if(mode==='manual')assert.ok((await position())[0]>left+30);
      else assert.equal(drift,0);
      await page.touchscreen.tap(194,420);
      await page.waitForSelector('#navigation');
    }
    await fit(page);
    await assertFitted(page,2);
  });
  await t.test('phone fits the body without hiding edge notes or overriding manual zoom',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({paragraph:true})});
    await showTools(page);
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
  // Check the actual line boxes. A larger canvas or a changed number on the
  // control alone doesn't guarantee readable text without horizontal panning.
  const flowMetrics=async(page,font)=>{
    const body=page.locator('.pdf-page[data-page="2"].flowing .flow-text p').first();
    await body.waitFor();
    const metrics=await body.evaluate(node=>{
      const range=document.createRange();
      range.selectNodeContents(node);
      const rects=[...range.getClientRects()].filter(r=>r.width>0);
      return {font:parseFloat(getComputedStyle(node).fontSize),lines:rects.length,
        visible:rects.every(r=>r.left>=0&&r.right<=innerWidth),
        repeats:node.parentNode.textContent.match(/River winds/g)?.length};
    });
    assert.equal(metrics.font,font);
    assert.equal(metrics.repeats,28);
    assert.ok(metrics.visible&&metrics.lines>1,'reflow must wrap inside the phone');
    assert.equal(await page.inputValue('#page-number'),'2');
    return metrics.lines;
  };
  await t.test('compact search wraps, reopens the selected excerpt and exits in place without losing Back',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true,extraPages:4}),initial:1});
    await page.setViewportSize({width:320,height:568});
    await box(page,1);
    await showTools(page);
    await page.tap('#search-toggle');
    const term='River winds past a quiet village';
    await page.fill('#search-input',term);
    await page.waitForSelector('#hits button:nth-child(100)');
    await page.waitForFunction(()=>document.getElementById('search-count').getAttribute('aria-busy')==='false');
    assert.deepEqual(await messages('page'),[]);
    await page.tap('#hits button:nth-child(3)');
    assert.equal(await page.textContent('#find-status'),'3 / 140');
    assert.equal(await page.textContent('#find-query'),term);
    assert.ok(await page.isHidden('#slider'));
    for(const id of ['reading-back','find-results','find-prev','find-next','find-end']){
      const rect=await page.locator('#'+id).boundingBox();
      assert.ok(rect.x>=0&&rect.x+rect.width<=320&&rect.height>=44&&rect.width>=44,id);
    }
    await page.tap('#find-prev');
    await page.tap('#find-prev');
    await page.tap('#find-prev');
    assert.equal(await page.textContent('#find-status'),'140 / 140');
    assert.equal(await page.inputValue('#page-number'),'6');
    await page.tap('#find-next');
    assert.equal(await page.textContent('#find-status'),'1 / 140');
    await page.tap('#find-results');
    assert.ok(await page.isVisible('#hits button:first-child[aria-current]'));
    await page.tap('#search-close');
    assert.equal(await page.textContent('#find-status'),'1 / 140');
    await page.tap('#find-next');
    await page.waitForFunction(()=>CSS.highlights.get('orna-search-current')?.size===1);
    const y=await page.locator('#scroller').evaluate(n=>n.scrollTop);
    const turns=await messages('page');
    await page.tap('#find-end');
    assert.ok(await page.isHidden('#find-controls'));
    assert.ok(await page.isVisible('#slider'));
    assert.ok(!await page.evaluate(()=>CSS.highlights.has('orna-search-current')));
    assert.equal(await page.textContent('#find-query'),'');
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.ok(Math.abs(await page.locator('#scroller').evaluate(n=>n.scrollTop)-y)<2);
    assert.deepEqual(await messages('page'),turns);
    await page.tap('#reading-back');
    assert.equal(await page.inputValue('#page-number'),'1');
    assert.ok(await page.isDisabled('#reading-back'));
    assert.ok(!JSON.stringify(await page.evaluate(()=>window.events)).includes(term));
  });

  await t.test('IME confirmation does not jump and an early Enter takes the first result once',async t=>{
    const {page,messages}=await open(t);
    await box(page,2);
    await showTools(page);
    await page.tap('#search-toggle');
    await page.locator('#search-input').evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      input.value='开始';
      input.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
    });
    assert.ok(await page.isVisible('#search-panel'));
    assert.deepEqual(await messages('page'),[]);
    await page.locator('#search-input').evaluate(input=>{
      input.value='Start';
      input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    });
    await page.waitForSelector('#find-controls');
    assert.equal(await page.textContent('#find-status'),'1 / 1');
    assert.ok(await page.isDisabled('#find-prev'));
    assert.ok(await page.isDisabled('#find-next'));
    await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#find-controls'));
    assert.deepEqual((await messages('page')).map(m=>m.page),[1]);
  });

  await t.test('keyboard and touch matches share one return to an evicted reflow position',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true,extraPages:5}),initial:5,reflow:true,fontSize:28});
    const article=page.locator('.flowing[data-page="5"] .flow-text');
    await article.waitFor();
    await page.waitForSelector('.flowing[data-page="4"]');
    await page.locator('#scroller').evaluate(node=>{node.scrollTop+=1100;});
    const before=await article.boundingBox();
    await showTools(page);
    await page.tap('#search-toggle');
    await page.fill('#search-input','Start');
    await page.waitForSelector('#hits button:nth-child(3)');
    assert.deepEqual(await messages('page'),[]);
    await page.press('#search-input','Enter');
    await page.waitForSelector('.pdf-page[data-page="1"] canvas');
    assert.equal(await page.getAttribute('#paper-mode','aria-pressed'),'true');
    assert.ok(await page.isHidden('#search-panel'));
    await page.keyboard.press('Shift+Enter');
    assert.equal(await page.textContent('#find-status'),'28 / 28');
    await page.tap('#find-results');
    assert.equal(await page.evaluate(()=>document.activeElement?.id==='search-input'),false);
    await page.tap('#hits button:nth-child(3)');
    assert.equal(await page.textContent('#search-count'),'3 / 28');
    await page.waitForSelector('.pdf-page[data-page="5"]:not([data-rendered])',{state:'attached'});
    await page.tap('#reading-back');
    await article.waitFor();
    await page.waitForSelector('.flowing[data-page="4"]');
    assert.equal(await page.inputValue('#page-number'),'5');
    assert.ok(Math.abs((await article.boundingBox()).y-before.y)<3);
    assert.equal(await article.evaluate(node=>getComputedStyle(node).fontSize),'28px');
    assert.ok(await page.isDisabled('#reading-back'));
    assert.deepEqual(await messages('reflow'),[]);
    assert.deepEqual(await messages('fontSize'),[]);
    assert.deepEqual((await messages('page')).map(m=>m.page),[1,1,1,5]);
  });
  for(const text of [false,true]){
    await t.test('return from a match respects an explicit '+(text?'larger font':'original layout'),async t=>{
      const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:true,fontSize:26});
      await flowMetrics(page,26);
      await showTools(page);
      await page.tap('#search-toggle');
      await page.fill('#search-input','Start');
      await page.tap('#hits button');
      await page.tap('#palette-toggle');
      await page.tap(text?'#text-mode':'#paper-mode');
      if(text)await page.tap('#font-larger');
      await page.tap('#palette-close');
      await page.tap('#reading-back');
      assert.equal(await page.inputValue('#page-number'),'2');
      if(text)await flowMetrics(page,28);
      else assert.equal(await page.getAttribute('#paper-mode','aria-pressed'),'true');
      assert.deepEqual((await messages('reflow')).map(m=>m.enabled),[text]);
      assert.deepEqual((await messages('fontSize')).map(m=>m.fontSize),text?[28]:[]);
      assert.deepEqual((await messages('page')).map(m=>m.page),[1,2]);
    });
  }
  await t.test('10 pt A4 text fits the phone and rewraps immediately as the font changes',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:false,fontSize:20});
    const fitted=await box(page,2);
    assert.ok(fitted.width>393*1.45&&fitted.width<=393*1.65+1);
    const line=await page.locator('[data-page="2"] .textLayer span').first().boundingBox();
    assert.ok(line.x>0&&line.x+line.width<393);
    await showTools(page);
    await page.tap('#palette-toggle');
    assert.equal(await page.getAttribute('#paper-mode','aria-pressed'),'true');
    await page.tap('#text-mode');
    const initial=await flowMetrics(page,20);
    assert.ok(await page.isHidden('[data-page="2"] canvas'));
    await page.tap('#font-larger');
    await page.tap('#font-larger');
    assert.ok(await flowMetrics(page,24)>initial);
    await page.tap('#font-smaller');
    await flowMetrics(page,22);
    await page.tap('#font-default');
    assert.equal(await flowMetrics(page,20),initial);
    await page.tap('#paper-mode');
    await page.tap('#palette-close');
    assert.ok(await page.isVisible('[data-page="2"] canvas'));
    assert.equal((await box(page,2)).width,fitted.width);
    assert.equal(await page.inputValue('#page-number'),'2');
    assert.deepEqual((await messages('fontSize')).map(m=>m.fontSize),[22,24,22,20]);
    assert.deepEqual((await messages('reflow')).map(m=>m.enabled),[true,false]);
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('rotation rewraps the text and keeps the reading page anchored',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:true,fontSize:20});
    await showTools(page);
    await page.waitForSelector('[data-page="1"].flowing');
    const portrait=await flowMetrics(page,20);
    for(const [width,height] of [[852,393],[393,852]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.waitForSelector('[data-page="1"].flowing');
      const lines=await flowMetrics(page,20);
      assert.ok(width>height?lines<portrait:lines===portrait);
      const top=await page.locator('#toolbar').evaluate(node=>node.getBoundingClientRect().bottom);
      assert.ok(Math.abs((await box(page,2)).y-top)<3,'second page must stay at its opening line');
    }
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('restored book layout survives an image-only page without extra progress writes',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({a4:true}),reflow:true,fontSize:26});
    await page.waitForSelector('[data-page="1"].flowing');
    await flowMetrics(page,26);
    assert.deepEqual(await messages('page'),[]);
    await showTools(page);
    await page.tap('#next');
    await page.waitForSelector('[data-page="3"][data-rendered=true] canvas');
    await page.tap('#palette-toggle');
    await page.waitForSelector('#flow-note');
    assert.match(await page.textContent('#flow-note'),/未提取到文字/u);
    assert.ok(await page.isHidden('#font-controls'));
    assert.equal(await page.getAttribute('#text-mode','aria-pressed'),'true');
    assert.ok(await page.isVisible('#zoom'));
    assert.equal(await page.locator('[data-page="3"] .flow-text').count(),0);
    // Evicting the first article makes its wide PDF placeholder the widest
    // sheet. The scan must not move sideways as the scrollbar range changes.
    await page.waitForSelector('[data-page="1"]:not(.flowing)');
    const scan=await box(page,3);
    assert.ok(Math.abs(scan.x+scan.width/2-393/2)<3,'scan moved during eviction');
    await page.tap('#palette-close');
    await page.tap('#previous');
    await page.waitForSelector('[data-page="1"].flowing');
    await flowMetrics(page,26);
    assert.ok(Math.abs((await box(page,2)).x)<3,'reading column moved after returning');
    await page.tap('#palette-toggle');
    assert.ok(await page.isHidden('#flow-note'));
    assert.ok(await page.isVisible('#font-controls'));
    assert.deepEqual((await messages('page')).map(m=>m.page),[3,2]);
    assert.deepEqual(await messages('reflow'),[]);
    assert.deepEqual(await messages('fontSize'),[]);
    assert.deepEqual(await messages('failure'),[]);
  });
  await t.test('a wide opening chart does not shrink adjacent portrait pages on a phone',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true}),initial:3});
    await box(page,2);
    await showTools(page);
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
    await showTools(page);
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
  await t.test('a landscape chart fits edge to edge until manually enlarged, then keeps its pan',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({wide:true})});
    await box(page,3);
    await showTools(page);
    await page.tap('#next');
    await assertFitted(page,3);
    await page.tap('#palette-toggle');
    for(let i=0;i<3;i++)await page.tap('#zoom-in');
    await page.tap('#palette-close');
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
    await showTools(page);
    await page.tap('#back');
    assert.deepEqual(await messages('page'),[{type:'page',page:3}]);
  });

  await t.test('tapping a cross-line excerpt selects that occurrence and keeps it highlighted',async t=>{
    const {page,messages}=await open(t,{pdf:fixturePdf('Orna Reader',{searchRuns:true})});
    await box(page,2);
    await showTools(page);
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
      await showTools(page);
      await page.tap('#search-toggle');
      await page.fill('#search-input',query);
      await page.waitForSelector('#hits button:nth-child(2)');
      assert.deepEqual(await messages('page'),[]);
      await page.press('#search-input',key);
      assert.equal(await page.inputValue('#page-number'),String(destination));
      assert.deepEqual(await messages('page'),[{type:'page',page:destination}]);
      assert.ok(await page.isHidden('#search-panel'));
      await page.tap('#find-end');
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
      assert.ok(await page.isHidden('#loading-position'));
      assert.deepEqual(await messages('failure'),[{type:'failure',reason}]);
      assert.deepEqual(await messages('document'),[]);
      assert.deepEqual(await messages('thumbnail'),[]);
      await page.tap('#back');
      assert.deepEqual(await messages('page'),[]);
    });
  }
  await t.test('canceling the password prompt never marks the PDF as invalid',async t=>{
    const {page,messages}=await open(t,{pdf:fixture({locked:true})});
    await page.waitForSelector('#cancel');
    assert.ok(await page.isHidden('#loading-position'));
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
    await showTools(page);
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
      if(initial===2)await showTools(page);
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

  await t.test('the outline and idle export reuse one cached thumbnail without rendering page one',async t=>{
    const {page,messages}=await open(t,{needsThumbnail:true,cachedThumbnail:'hit'});
    await page.waitForFunction(()=>window.events.some(m=>m.type==='cachedThumbnail'));
    await showTools(page);
    await page.tap('#outline-toggle');
    const canvas=page.locator('#outline-cover:not([hidden])');
    await canvas.waitFor();
    assert.deepEqual(await canvas.evaluate(c=>[c.width,c.height]),[12,17]);
    assert.equal((await messages('cachedThumbnail')).length,1);
    assert.deepEqual(await messages('thumbnail'),[]);
    assert.deepEqual(await messages('page'),[]);
  });
  await t.test('a corrupt cache hit falls back to one thumbnail export after first paint',async t=>{
    const {page,messages}=await open(t,{needsThumbnail:true,cachedThumbnail:'not-a-jpeg'});
    await page.waitForFunction(()=>window.events.some(m=>m.type==='thumbnail'));
    await showTools(page);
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
    await showTools(page);
    await page.tap('#back');
    await page.evaluate(async()=>{
      window.finishEncoding();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    assert.deepEqual(await messages('thumbnail'),[]);
    assert.deepEqual(await messages('page'),[]);
  });
});
