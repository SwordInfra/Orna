// Exercise the production reader core with packaged PDF.js in an isolated
// extension. The test harness supplies fixture bytes, not a production route.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixturePdf} from './native-pdf-fixture.mjs';

const root=await mkdtemp(join(tmpdir(),'orna-reader-core-'));
const extension=join(root,'extension');
let context;
try{
  await mkdir(extension);
  await mkdir(join(extension,'src'));
  await cp('src/core.mjs',join(extension,'src/core.mjs'));
  await cp('src/reader',join(extension,'src/reader'),{recursive:true});
  await cp('vendor',join(extension,'vendor'),{recursive:true});
  await writeFile(join(extension,'manifest.json'),JSON.stringify({
    manifest_version:3,name:'Orna reader test',version:'0.0.1',
    background:{service_worker:'background.js'},
    content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"}
  }));
  await writeFile(join(extension,'background.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
  await writeFile(join(extension,'fixture.html'),'<!doctype html><title>Reader test</title><canvas></canvas>');
  await writeFile(join(extension,'fixture.pdf'),fixturePdf('Orna Reader'));
  context=await chromium.launchPersistentContext(join(root,'profile'),{
    channel:'chromium',headless:true,
    ...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const page=await context.newPage();
  await page.goto('chrome-extension://'+new URL(worker.url()).host+'/fixture.html');
  const rendered=await page.evaluate(async()=>{
    const {getDocument,GlobalWorkerOptions}=await import('./vendor/pdf.mjs');
    const {openReaderDocument}=await import('./src/reader/document.mjs');
    const {renderReaderPage}=await import('./src/reader/render.mjs');
    const {pageFromAnchor,resolveOutline}=await import('./src/reader/model.mjs');
    GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
    const bytes=new Uint8Array(await (await fetch('./fixture.pdf')).arrayBuffer());
    const session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path)});
    try{
      const number=pageFromAnchor('https://fixture.test/book.pdf#page=7',session.pdf.numPages);
      const pdfPage=await session.pdf.getPage(number);
      const canvas=document.querySelector('canvas');
      await renderReaderPage(pdfPage,canvas,{scale:1,dpr:1});
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let ink=0;
      for(let i=0;i<pixels.length;i+=4)if(pixels[i]<128&&pixels[i+1]<128&&pixels[i+2]<128&&pixels[i+3]>0)ink++;
      const text=(await pdfPage.getTextContent()).items.map(x=>x.str).join(' ');
      return {number,total:session.pdf.numPages,ink,text,width:canvas.width,height:canvas.height,outline:await resolveOutline(session.pdf)};
    }finally{await session.close();}
  });
  assert.equal(rendered.number,7);
  assert.equal(rendered.total,12);
  assert.match(rendered.text,/Orna Reader page 7/);
  assert.ok(rendered.ink>100,'actual page must render visible ink');
  assert.deepEqual([rendered.width,rendered.height],[612,792]);
  assert.deepEqual(rendered.outline,[]);
  console.log('PASS packaged PDF.js reader core: actual page 7 render, text, page dimensions and worker cleanup');
}finally{
  await context?.close();
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
