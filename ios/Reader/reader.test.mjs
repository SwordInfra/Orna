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
function fixture({wide=false,heavy=false,locked=false,extraPages=0,empty=false}={}) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>',
    empty?'<< /Type /Pages /Kids [] /Count 0 >>':
      `<< /Type /Pages /Kids [3 0 R 4 0 R ${'4 0 R '.repeat(extraPages)}5 0 R] /Count ${3+extraPages} >>`,
    ...[7,8,9].map(ref => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+(wide&&ref===9?'1240 400':'400 830')+'] /Resources << /Font << /F 6 0 R >> >> /Contents '+ref+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...['Start','River','End'].map(label => {
      const drawing=heavy&&label==='River'?'50 30 30 20 re f '.repeat(30000):'';
      const body=drawing+'BT /F 24 Tf 40 700 Td ('+label+') Tj ET';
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
  assert.doesNotMatch(html,/chat-panel|selection-translate|https?:\/\//);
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
  async function open(t,{pdf=fixture(),needsThumbnail,script}={}){
    book=pdf;
    const page=await browser.newPage({viewport:{width:393,height:852},hasTouch:true,locale:'zh-CN'});
    const errors=[];
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:')&&!req.url().startsWith('blob:'))errors.push(req.url())});
    t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
    page.setDefaultTimeout(8000);
    await page.addInitScript(needsThumbnail=>{
      window.events=[];
      window.webkit={messageHandlers:{reader:{async postMessage(m){
        window.events.push(m);
        if(m.type==='open')return {title:'<b>River</b>',page:2,palette:'original',needsThumbnail};
        if(m.type==='thumbnail'||m.type==='page')window[m.type+'Stage']=document.getElementById('status').dataset.stage;
      }}}};
    },needsThumbnail);
    if(script)await page.addInitScript(script);
    const messages=type=>page.evaluate(type=>window.events.filter(e=>e.type===type),type);
    await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
    return {page,messages};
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
  await t.test('a page raster failure is local to that page',async t=>{
    const {page,messages}=await open(t,{script:()=>{
      const context=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(...args){
        if(this.closest('[data-page="3"]'))throw Error('Page canvas unavailable');
        return context.apply(this,args);
      };
    }});
    await page.waitForSelector('#status[data-stage=error]');
    assert.deepEqual(await messages('failure'),[]);
    await box(page,2);
    await page.tap('#previous');
    await box(page,1);
    assert.deepEqual(await messages('page'),[{type:'page',page:1}]);
  });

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
