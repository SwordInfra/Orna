import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {chromium,webkit} from 'playwright';
import {buildReader} from './build.mjs';

// A self-contained fixture with an internal outline and one searchable page.
function fixture() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    ...[7,8,9].map(ref => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 830] /Resources << /Font << /F 6 0 R >> >> /Contents '+ref+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...['Start','River','End'].map(label => {
      const body='BT /F 24 Tf 40 700 Td ('+label+') Tj ET';
      return '<< /Length '+body.length+' >>\nstream\n'+body+'\nendstream';
    }),
    '<< /Type /Outlines /Count 1 /First 11 0 R /Last 11 0 R >>',
    '<< /Title (Chapter one) /Parent 10 0 R /Dest [3 0 R /Fit] >>',
  ];
  let pdf='%PDF-1.7\n', xref='xref\n0 12\n0000000000 65535 f \n';
  objects.forEach((data,i)=>{
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+data+'\nendobj\n';
  });
  return Buffer.from(pdf+xref+'trailer\n<< /Size 12 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF');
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
  const server=createServer(async(req,res)=>{
    try {
      const name=req.url.slice(1);
      assert.match(name,/^[A-Za-z0-9_./-]+$/);
      assert.ok(!name.includes('..'));
      const bytes=name==='document.pdf'?fixture():await readFile(join(dir,name));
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
  const page=await browser.newPage({viewport:{width:393,height:852},hasTouch:true,locale:'zh-CN'});
  const errors=[];
  page.on('pageerror',err=>errors.push(String(err)));
  page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:')&&!req.url().startsWith('blob:'))errors.push(req.url())});
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    window.events=[];
    window.webkit={messageHandlers:{reader:{async postMessage(m){
      window.events.push(m);
      if(m.type==='open')return {title:'<b>River</b>',page:2,palette:'original'};
    }}}};
  });
  const messages=type=>page.evaluate(type=>window.events.filter(e=>e.type===type),type);
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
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
  assert.deepEqual(errors,[]);
});
