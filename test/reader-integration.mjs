// Exercise the actual Orna payload, worker, account settings and MIME reader in
// real branded browsers. The temporary fixture points the account API at a
// local contract server; no production credentials or standalone reader.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {transform} from 'esbuild';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {sparsePdf} from './sparse-pdf-fixture.mjs';
import {closeFixtureTabs} from './reader-tab-cleanup.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';
import {cloudReaderUrl,cloudReaderKey} from '../src/reader/route.mjs';
import {libraryKey} from '../src/cloud-library.mjs';
import {readerScale,PDF_CSS_SCALE,READER_PALETTES} from '../src/reader/model.mjs';
import {smallTextCrop,instrumentReaderColors,measureSmallText} from './reader-raster-evidence.mjs';

const executable=process.env.ORNA_READER_BROWSER;
assert.ok(executable);
const version=execFileSync(executable,['--version'],{encoding:'utf8'});
assert.match(version,/^(Google Chrome|Microsoft Edge)/);
const edge=version.startsWith('Microsoft Edge');
const root=await mkdtemp(join(tmpdir(),'orna-reader-integration-'));
const payload=join(root,'extension');
const pdf=fixturePdf('Orna Reader',{outline:true,visualMarker:true,smallText:true,searchRuns:true});
const locked=fixturePdf('Locked',{pages:1}),archive=fixturePdf('Orna archive');
const downloads=[];
const user={id:'reader-fixture',name:'Fixture Reader',email:'reader@example.test'};
const token='a'.repeat(43);
let cloudEnabled=false,bookDownloads=0,signedUrl,cloudPath,finishCloudDownload,largeArchive;
let annotationRequests=0,cloudGrants=0,cacheVersion='a'.repeat(42)+'A';
const cloudName='安阳 120年纪念版';
const server=createServer((req,res)=>{
  const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'});res.end(JSON.stringify(value));};
  if(req.method==='OPTIONS')return json({});
  if(req.url===cloudPath){
    assert.equal(req.headers.authorization,undefined);
    res.writeHead(200,{'content-type':'application/pdf','content-disposition':'inline','content-length':locked.length,'cache-control':'no-store'});
    return res.end(locked);
  }
  if(req.url.startsWith('/cloud-fixture.pdf?')){
    assert.equal(req.headers.authorization,undefined);assert.equal(req.headers.cookie,undefined);
    if(largeArchive)return largeArchive.serve(req,res);
    downloads.push(req.url.split('?')[1]);
    res.writeHead(200,{'content-type':'application/pdf','content-length':archive.length,'cache-control':'no-store'});
    const half=Math.floor(archive.length/2);res.write(archive.subarray(0,half));
    finishCloudDownload=()=>res.end(archive.subarray(half));return;
  }
  if(req.url.startsWith('/book.pdf')||req.url==='/download?guest=1'){
    bookDownloads++;
    res.writeHead(200,{'content-type':'application/pdf','content-length':pdf.length,'cache-control':'no-cache',etag:'"book-1"'});
    return res.end(pdf);
  }
  if(req.url.startsWith('/api/orna/v1/annotations/'))annotationRequests++;
  if(req.headers.authorization!=='Bearer '+token)return json({error:'sign_in_required'},401);
  if(req.url==='/api/orna/v1/settings'){
    return json({user_id:user.id,sync_mode:cloudEnabled?'orna_cloud':'off',updated_at:cloudEnabled?2:1,sync_local_pdfs:false,store_online_pdfs:cloudEnabled,online_pdf_preference:cloudEnabled?'cloud':'source',pdf_storage_provider:'orna_cloud'});
  }
  if(req.url.endsWith('/open-direct')&&cloudEnabled){
    cloudGrants++;
    return json({url:signedUrl,cache_version:cacheVersion});
  }
  if(req.url.endsWith('/progress/pull'))return json({records:[]});
  if(req.url.endsWith('/library/list'))return json({error:'library_consent_required'},403);
  if(req.url==='/api/orna/v1/account/me')return json({user});
  if(req.url==='/api/orna/v1/account/heartbeat')return json({enabled:true});
  return json({error:'fixture_only'},404);
});
let proc,send;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/book.pdf';
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',payload,'--upgrade-fixture'],{stdio:'inherit'});
  await configureCloudFixtureOrigin(payload,origin);
  const key=await libraryKey(user.id,{kind:'record',source:'online_pdf',url});
  const canonical=cloudReaderUrl(key);
  assert.equal(canonical,'https://swordlab.dev/orna/pdf/'+key+'.pdf');
  assert.equal(cloudReaderKey(canonical),key);
  cloudPath=new URL(canonical).pathname;
  const cloudUrl=origin+cloudPath,core=join(payload,'src/core.mjs');
  const built=await readFile(core,'utf8'),prefix=JSON.stringify('https://swordlab.dev/orna/pdf/');
  assert.equal(built.split(prefix).length,2,'unique cloud reader prefix in the built fixture');
  await writeFile(core,built.replace(prefix,JSON.stringify(origin+'/orna/pdf/')));
  signedUrl='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/'+user.id+'/'+key+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/'+encodeURIComponent(cloudName)+'.pdf?X-Amz-Signature='+'b'.repeat(64);
  const refreshedUrl=signedUrl.replace('b'.repeat(64),'c'.repeat(64));
  const externalTicket='https://swordlab.dev/api/orna/v1/pdf/'+key+'/content?ticket=eyJhbGciOiJIUzI1NiJ9.e30.c2ln';
  // Only the disposable payload uses the local contract server for PDF bytes.
  // Preserve production URL validation, authorization and tab routing.
  const pdfModule=join(payload,'src/cloud-pdf-storage.mjs');
  const pdfSource=await readFile(pdfModule,'utf8');
  assert.ok(pdfSource.includes('https://swordlab.dev/api/orna/v1/pdf/'));
  await writeFile(pdfModule,pdfSource.replace('https://swordlab.dev/api/orna/v1/pdf/',origin+'/api/orna/v1/pdf/'));
  const readerEntry=join(payload,'src/reader/entry.mjs');
  const originalEntry=await readFile(readerEntry,'utf8');
  await writeFile(readerEntry,`const fixtureFetch=globalThis.fetch.bind(globalThis);
const openDatabase=indexedDB.open.bind(indexedDB);
indexedDB.open=(name,...args)=>{
  if(name==='orna-reader-pdf')globalThis.localPdfLookup=true;
  return openDatabase(name,...args);
};
const handler=chrome.mimeHandler??globalThis.browser?.mimeHandler;
const getStreamInfo=handler.getStreamInfo.bind(handler);
handler.getStreamInfo=async()=>{
  const info=await getStreamInfo();
  globalThis.fixtureTag=new Headers(info.responseHeaders).get('etag');
  return info;
};
globalThis.fetch=(url,options)=>{
  const provider=url===${JSON.stringify(signedUrl)}||url===${JSON.stringify(refreshedUrl)}?'r2':url===${JSON.stringify(externalTicket)}?'external':null;
  if(!provider)return fixtureFetch(url,options);
  if(options.credentials!=='omit'||options.redirect!=='error'||options.referrerPolicy!=='no-referrer')throw Error('Unsafe cloud read');
  return fixtureFetch(${JSON.stringify(origin+'/cloud-fixture.pdf?')}+provider,options);
};
`+originalEntry);
  // CDP can change DPR only for the top-level target. Keep the renderer
  // test separate from MIME routing and load the exact same packaged view.
  const readerDir=join(payload,'src/reader');
  const html=await readFile(join(readerDir,'reader.html'),'utf8');
  const script='<script type="module" src="entry.mjs"></script>';
  assert.ok(html.includes(script));
  await writeFile(join(readerDir,'_raster.html'),html.replace('<script type="module" async src="parser.mjs"></script>','').replace(script,''));
  await writeFile(join(readerDir,'_raster.pdf'),pdf);
  // Observe the actual unmodified getImageData strips in the disposable
  // payload, before the production mapper writes them back. Independent
  // PDF.js/canvas renders can differ (e.g. browser font rasterization), even
  // at identical geometry. The same-raster check is strictly pixel-exact.
  const colorModule=join(payload,'src/reader/colors.mjs');
  const colorSource=await readFile(new URL('../src/reader/colors.mjs',import.meta.url),'utf8');
  const compile=async code=>(await transform(code,{loader:'js',minify:true,format:'esm',target:'chrome120',legalComments:'inline',sourcemap:false})).code;
  await writeFile(colorModule,await instrumentReaderColors(colorSource,await readFile(colorModule,'utf8'),compile));
  const manifestPath=join(payload,'manifest.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  manifest.host_permissions.push('http://127.0.0.1/*','<all_urls>'); // disposable profile only: capture visible native PDF evidence
  await writeFile(manifestPath,JSON.stringify(manifest));
  proc=spawn(executable,['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--remote-debugging-pipe','--enable-unsafe-extension-debugging','--user-data-dir='+join(root,'profile'),'--window-size=1280,900','about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe']});
  let id=0,buffer='',stderr='';const pending=new Map();
  proc.stderr.on('data',b=>stderr=(stderr+b).slice(-3000));
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data',data=>{
    buffer+=data;let end;
    while((end=buffer.indexOf('\0'))>=0){
      const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!raw)continue;
      const m=JSON.parse(raw),p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
    }
  });
  proc.on('exit',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Browser exited: '+stderr));}pending.clear();});
  proc.stdio[3].on('error',()=>{});
  send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('Timeout '+method+' '+stderr));},method==='Browser.getVersion'?60000:15000);
    pending.set(n,{resolve,reject,timer});proc.stdio[3].write(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})})+'\0');
  });
  async function wait(fn,label,ms=45000){
    const end=Date.now()+ms;let last;
    while(Date.now()<end){try{const result=await fn();if(result)return result;}catch(e){last=e.message;}await sleep(200);}
    throw Error('Timed out '+label+' '+(last??'')+' targets '+JSON.stringify((await send('Target.getTargets',{filter:[{}]})).targetInfos.map(t=>({url:t.url.split(/[?#]/)[0],type:t.type}))));
  }
  async function attach(targetId){
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    return async expression=>{
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
      if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
      return r.result.value;
    };
  }
  await send('Browser.getVersion');
  const extension=await send('Extensions.loadUnpacked',{path:payload});
  const control=await send('Target.createTarget',{url:'chrome-extension://'+extension.id+'/src/privacy.html'});
  const ctl=await attach(control.targetId);
  // Check the same storage partition the worker uses for account cleanup.
  const cachedBodies=()=>ctl(`(async()=>{
    const name='orna-reader-pdf';
    if(!(await indexedDB.databases()).some(db=>db.name===name))return -1;
    return new Promise((resolve,reject)=>{
      const r=indexedDB.open(name);
      r.onerror=()=>reject(r.error);
      r.onsuccess=()=>{
        const db=r.result,n=db.transaction('bodies').objectStore('bodies').count();
        n.onsuccess=()=>resolve(n.result);
        n.onerror=()=>reject(n.error);
        db.close();
      };
    });
  })()`);
  async function checkTabTitle(id,source,title){
    const tab=await wait(async()=>{
      const t=await ctl('chrome.tabs.get('+id+').then(({title,url})=>({title,url}))');
      return t.title===title&&t;
    },'browser tab title: '+title,6500);
    assert.equal(tab.url,source,'naming the tab preserves the exact address');
  }
  await wait(()=>ctl("chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}).then(x=>x.ok)"),'schema ready');
  const allowed=()=>ctl("import(chrome.runtime.getURL('src/reader/runtime.mjs')).then(m=>m.readerAccess(chrome)).then(x=>x.allowed)");
  const action=(type,params={})=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send("+JSON.stringify({namespace:'weblibrary',type,...params})+"))");
  const refresh=()=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'sync'}))");
  const readerTabs=()=>ctl("chrome.tabs.query({}).then(t=>t.filter(x=>x.url?.startsWith(chrome.runtime.getURL('src/reader/reader.html'))))");
  const nativeTab=async source=>wait(()=>ctl("chrome.tabs.query({}).then(ts=>ts.find(t=>t.url==="+JSON.stringify(source)+"&&t.status==='complete'))"),'native PDF tab');
  const handler='(chrome.mimeHandler??globalThis.browser?.mimeHandler)';
  assert.equal(await ctl(handler+".getMimeHandlerOptions('application/pdf').then(o=>o.enabled!==false)"),true,'PDF handling is active after install');
  assert.equal(await allowed(),true,'guest reading is available');
  // The server identifies this PDF by MIME type alone.
  const guestUrl=origin+'/download?guest=1';
  const guestTarget=await send('Target.createTarget',{url:guestUrl+'#page=4'});
  const guestTab=await nativeTab(guestUrl+'#page=4');
  const guestFrame=await wait(async()=>(await send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.url==='chrome-extension://'+extension.id+'/src/reader/reader.html'),'guest MIME target');
  const guestRead=await attach(guestFrame.targetId);
  // The install guide can take focus while the first PDF is opening.
  await send('Target.activateTarget',{targetId:guestTarget.targetId});
  await wait(()=>guestRead(`document.querySelector('#page-number')?.value==='4' && !!document.querySelector('[data-page="4"][data-rendered=true] canvas')`),'guest MIME paint at original URL');
  assert.equal(bookDownloads,1,'the browser stream must not be fetched twice');
  assert.ok(await cachedBodies()<=0,'unsaved PDFs leave no persisted bytes');
  const guestBook=()=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(r=>r.books.find(b=>b.url==="+JSON.stringify(guestUrl)+"))");
  assert.equal(await guestBook(),undefined,'opening a PDF never enrolls it');
  const save=await action('enroll-current',{tabId:guestTab.id,expectedUrl:guestUrl,shelfId:'reading'});
  assert.ok(save.ok&&save.readerOpened,JSON.stringify(save));
  assert.equal(save.book.kind,'pdf','the live handler identifies a PDF without a filename extension');
  await wait(async()=>(await guestBook())?.progress?.page===4,'save in place without losing the page');
  assert.equal(await ctl('chrome.tabs.get('+guestTab.id+').then(t=>t.url)'),guestUrl+'#page=4');
  assert.equal((await action('open-record',{bookId:save.book.id})).timings.reusedTab,true);
  await guestRead("document.querySelector('#next').click()");
  await wait(async()=>(await guestBook())?.progress?.page===5,'MIME progress after enrollment');
  await ctl('chrome.tabs.remove('+guestTab.id+')');
  await action('remove-book',{bookId:save.book.id});
  await ctl("chrome.storage.local.set({uiLanguage:'ja',swordlabAccountCredential:"+JSON.stringify({token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'reader-fixture-device',scope:'device:reader-fixture-device',user})+"})");
  await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'status'}))");return await allowed();},'eligible explicit Reader');
  const source=url+'#page=7';
  const frameUrl='chrome-extension://'+extension.id+'/src/reader/reader.html';
  async function renderedFrame(page,exclude){
    return wait(async()=>{
      const targets=(await send('Target.getTargets',{filter:[{}]})).targetInfos;
      const frame=targets.find(t=>t.url===frameUrl&&t.targetId!==exclude);
      if(!frame)return;
      const evaluate=await attach(frame.targetId);
      await wait(()=>evaluate("document.getElementById('page-number')?.value==='"+page+"' && !!document.querySelector('[data-page=\""+page+"\"][data-rendered=true] canvas')"),'Reader frame at page '+page);
      return {frame,evaluate};
    },'PDF MIME frame');
  }
  // Measure the same 400-point vector marker in the actual native Edge PDF
  // compositor and the explicit Orna page. No private zoom DOM dependency.
  async function captureMarker(tab){
    return wait(async()=>{
      await sleep(550); // respect captureVisibleTab's two-per-second limit
      const measured=await ctl(`(async()=>{
        const tab=await chrome.tabs.get(${tab.id});if(!tab.active)return null;
        const png=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
        const image=await createImageBitmap(await (await fetch(png)).blob());
        try{
          const canvas=new OffscreenCanvas(image.width,image.height);
          const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
          const {data}=ctx.getImageData(0,0,image.width,image.height);
          let longest=0,rows=0;
          for(let y=0;y<image.height;y++){
            let run=0,row=0;
            for(let x=0;x<image.width;x++){
              const k=(y*image.width+x)*4;
              if(data[k]>225&&data[k+1]<40&&data[k+2]>225){run++;row=Math.max(row,run);}else run=0;
            }
            if(row>30){longest=Math.max(longest,row);rows++;}
          }
          return rows>=4?{markerPixels:longest,viewportPixels:image.width}:null;
        }finally{image.close();}
      })()`);
      return measured;
    },'visible vector marker');
  }
  let nativeGeometry;
  if(edge){
    // Reference the platform's geometry only in the disposable control tab.
    await ctl(handler+".setMimeHandlerOptions('application/pdf',{enabled:false})");
    await send('Target.createTarget',{url:source});
    const baseline=await nativeTab(source);
    nativeGeometry=await captureMarker(baseline);
    await ctl('chrome.tabs.remove('+baseline.id+')');
    await ctl(handler+".setMimeHandlerOptions('application/pdf',{enabled:true})");
  }
  const target=await send('Target.createTarget',{url:source});
  const originalTab=await nativeTab(source);
  const openedFrame=await renderedFrame(7,guestFrame.targetId);
  let read=openedFrame.evaluate;
  const enroll=await action('enroll-current',{tabId:originalTab.id,expectedUrl:url,shelfId:'reading'});
  assert.equal(enroll.ok,true,JSON.stringify(enroll));assert.equal(enroll.readerOpened,true);
  assert.equal(await ctl('chrome.tabs.get('+originalTab.id+').then(t=>t.url)'),source);
  assert.equal((await readerTabs()).length,0,'public PDF stays at its original URL');
  const state=()=>read(`({page:document.querySelector('#page-number')?.value,rendered:!!document.querySelector('[data-page="7"][data-rendered="true"]'),text:document.querySelector('[data-page="7"] .textLayer')?.textContent,toolbar:getComputedStyle(document.querySelector('#toolbar')).backgroundColor,palette:document.documentElement.dataset.palette,status:document.querySelector('#status')?.hidden})`);
  const initial=await wait(async()=>{const s=await state();return s.rendered&&s.text?.includes('Orna Reader page 7')&&s.status&&s;},'real page 7 render');
  assert.equal(initial.page,'7');
  assert.equal(initial.toolbar,'rgb(121, 82, 200)');
  const toolbarLayout=await read(`(()=>{const rect=id=>{const r=document.getElementById(id).getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};};return {bar:rect('toolbar'),left:rect('toolbar-left'),center:rect('toolbar-center'),right:rect('toolbar-right'),duplicate:!!document.getElementById('document-title')};})()`);
  assert.equal(toolbarLayout.duplicate,false);
  const readingFocus=await read("(()=>{const s=document.getElementById('scroller');s.focus({preventScroll:true});const result={focused:document.activeElement===s,outline:getComputedStyle(s).outlineStyle};s.blur();return result;})()");
  assert.deepEqual(readingFocus,{focused:true,outline:'none'},'reading viewport must not draw a focus border');

  assert.ok(Math.abs((toolbarLayout.center.left+toolbarLayout.center.right-toolbarLayout.bar.left-toolbarLayout.bar.right)/2)<=1,'primary controls centered on whole viewport');
  assert.ok(toolbarLayout.left.right<=toolbarLayout.center.left&&toolbarLayout.center.right<=toolbarLayout.right.left,'toolbar groups do not overlap');

  if(edge){
    const custom=await captureMarker(originalTab);
    const ratio=custom.markerPixels/nativeGeometry.markerPixels;
    console.log('EDGE PDF VISUAL PARITY',JSON.stringify({native:nativeGeometry,orna:custom,scaleRatio:ratio}));
    assert.equal(custom.viewportPixels,nativeGeometry.viewportPixels,'same physical browser viewport');
    // Automatic mode now deliberately leaves reading margins. Compare the
    // explicit width mode to native below, rather than force a large default.
  }
  const geometry=()=>read("({width:document.querySelector('[data-page=\"7\"]').getBoundingClientRect().width,available:document.querySelector('#scroller').clientWidth,top:document.querySelector('#scroller').getBoundingClientRect().top,scroll:document.querySelector('#scroller').scrollTop})");
  const before=await geometry();
  const viewportHeight=await read("document.querySelector('#scroller').clientHeight");
  const expected=612*readerScale('auto',612,792,before.available,viewportHeight);
  assert.ok(Math.abs(before.width-expected)<=2,'initial PDF uses bounded automatic zoom');
  assert.equal(await read("document.querySelector('#fit').dataset.mode"),'auto');
  assert.equal(await read("document.querySelector('#zoom-label').textContent"),Math.round(expected/612/PDF_CSS_SCALE*100)+'%');
  await read("document.dispatchEvent(new PointerEvent('pointermove',{clientY:300,bubbles:true}))");
  await wait(()=>read("document.querySelector('#toolbar').dataset.visible==='false'"),'toolbar auto hides');
  assert.deepEqual(await geometry(),before,'hiding toolbar must not move the PDF');
  await read("document.dispatchEvent(new PointerEvent('pointermove',{clientY:2,bubbles:true}))");
  await wait(()=>read("document.querySelector('#toolbar').dataset.visible==='true'"),'toolbar reveals at top');
  assert.deepEqual(await geometry(),before,'revealing toolbar must not move the PDF');
  await read("document.querySelector('#fit').click()");
  await wait(async()=>{const g=await geometry();return Math.abs(g.width-(g.available-40))<=2;},'explicit fit width');
  if(edge){
    await wait(()=>read("!!document.querySelector('[data-page=\"7\"][data-rendered=true] canvas')"),'explicit width rendered');
    const full=await captureMarker(originalTab);
    assert.ok(full.markerPixels/nativeGeometry.markerPixels>=.95,'explicit full-width mode must not be substantially smaller than fresh native Edge');
    console.log('EDGE EXPLICIT WIDTH',JSON.stringify({native:nativeGeometry,orna:full}));
  }

  await read("document.querySelector('#fit').click()");
  await wait(async()=>{const g=await geometry();return Math.abs(g.width-612*readerScale('page',612,792,g.available,viewportHeight))<=2;},'explicit fit page');
  await read("document.querySelector('#fit').click()");
  await wait(()=>read("document.querySelector('#fit').dataset.mode==='auto' && document.querySelector('[data-page=\"7\"][data-rendered=\"true\"]')!==null"),'return to auto zoom');
  await wait(()=>read("!document.querySelector('#outline-toggle').disabled"),'outline resolved');
  const savedProgress=()=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(r=>r.list()).then(x=>x.books.find(b=>b.url==="+JSON.stringify(url)+")?.progress)");
  const savedPage=async number=>(await savedProgress())?.page===number;
  const savedOperation=async()=>(await savedProgress())?.operationAt;
  const backDisabled=()=>read("document.querySelector('#reading-back').disabled");
  const returnToReading=()=>read("document.querySelector('#reading-back').click()");
  await wait(()=>savedPage(7),'explicit initial anchor saved without further page turn');
  assert.equal(await backDisabled(),true,'opening and fitting the document leave no return position');
  const anchorTime=await savedOperation();
  assert.ok(Number.isSafeInteger(anchorTime)&&anchorTime>0);
  await read("document.querySelector('#outline-toggle').click()");
  const outline=await read("({font:parseFloat(getComputedStyle(document.querySelector('.outline-link')).fontSize),line:parseFloat(getComputedStyle(document.querySelector('.outline-link')).lineHeight),row:document.querySelector('.outline-row').getBoundingClientRect().height,nested:!!document.querySelector('#outline-items li ul li'),width:document.querySelector('#outline').getBoundingClientRect().width,selected:document.querySelector('.outline-link[aria-current=location]')?.textContent,expanded:document.querySelector('.outline-expand').getAttribute('aria-expanded')})");
  assert.ok(outline.font===14&&outline.line===20&&outline.row>=32&&outline.nested&&outline.width>=290,JSON.stringify(outline));
  assert.equal(outline.selected,'Section Seven');assert.equal(outline.expanded,'true');
  await read("document.querySelector('.outline-expand').click()");
  assert.equal(await read("document.querySelector('.outline-expand').getAttribute('aria-expanded')"),'false');
  assert.equal(await read("document.querySelector('#page-number').value"),'7','collapse must not navigate');
  await read("document.querySelector('.outline-expand').click()");
  assert.equal(await read("document.querySelector('.outline-expand').getAttribute('aria-expanded')"),'true');

  // Clicking the selected chapter returns to its top without changing the page.
  const chapterTop=()=>read(`document.querySelector('[data-page="7"]').getBoundingClientRect().top-
    document.querySelector('#scroller').getBoundingClientRect().top`);
  await read("document.querySelector('#scroller').scrollTop+="+(await chapterTop()+160));
  await wait(async()=>(await chapterTop()) < -100,'scrolled inside chapter seven');
  const chapterOffset=await chapterTop();
  assert.equal(await backDisabled(),true,'scrolling does not create a return position');
  assert.equal(await read("document.querySelector('#page-number').value"),'7');
  assert.equal(await savedOperation(),anchorTime,'opening the outline is passive');
  const targetBox=selector=>read('document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect().toJSON()');
  const clickStart=await read('Date.now()');
  await clickAt(target.targetId,await targetBox('.outline-link[data-destination="7"]'));
  await wait(async()=>Math.abs(await chapterTop())<2,'returned to chapter start');
  await wait(async()=>{
    const saved=await savedProgress();
    return saved?.page===7&&saved.operationAt>anchorTime&&saved.operationAt>=clickStart;
  },'same-page outline click advances the saved operation time');
  assert.equal(await backDisabled(),false);
  await read("document.dispatchEvent(new PointerEvent('pointermove',{clientY:2,bubbles:true}))");
  await wait(()=>read("document.querySelector('#toolbar').getBoundingClientRect().top>=0"),'return button in the toolbar');
  await clickAt(target.targetId,await targetBox('#reading-back'));
  await wait(async()=>Math.abs(await chapterTop()-chapterOffset)<2,'restore the original offset inside chapter seven');
  assert.equal(await backDisabled(),true,'return consumes the position without pushing the destination');

  await read("document.querySelector('#outline-close').click()");
  assert.equal(await read("document.querySelector('#outline').hidden"),true);
  await wait(()=>read("document.querySelector('#page-number').value==='7' && !!document.querySelector('[data-page=\"7\"][data-rendered=\"true\"]')"),'outline resize keeps reading page');

  // The entire clickable preview, including the label, uses the actual PDF colors.
  await read("document.querySelector('#palette-toggle').click()");
  const tiles=await read(`[...document.querySelectorAll('#palette-grid button')].map(button=>{
    const style=getComputedStyle(button);
    return [button.dataset.palette,style.backgroundColor,getComputedStyle(button.lastElementChild).color,button.getAttribute('aria-pressed')];
  })`);
  const rgb=hex=>'rgb('+hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')';
  assert.deepEqual(tiles,Object.entries(READER_PALETTES).map(([key,colors])=>
    [key,rgb(colors.paper),rgb(colors.pageInk),String(key===initial.palette)]));
  await read("document.querySelector('button[data-palette=green]').click()");
  const themed=await wait(async()=>{const s=await state();return s.palette==='green'&&s.rendered&&s;},'whole page palette');
  assert.equal(themed.toolbar,initial.toolbar);
  assert.equal(await read("getComputedStyle(document.querySelector('#workspace')).backgroundColor"),'rgb(212, 226, 204)');
  await read("document.querySelector('#next').click()");
  await wait(()=>read("document.querySelector('#page-number').value==='8' && !!document.querySelector('[data-page=\"8\"][data-rendered=\"true\"]')"),'next page');
  await wait(()=>savedPage(8),'tracked v2 progress');
  assert.equal(await backDisabled(),true,'ordinary page turns do not fill the jump history');
  // At minimum zoom multiple destinations share a clamped scroll position.
  // Exercise real PDF.js canvas and text layers in both branded browsers.
  await read("for(let i=0;i<20;i++)document.querySelector('#zoom-out').click()");
  const jumpTo=n=>read(`(()=>{
    const input=document.querySelector('#page-number');
    input.value=String(${n});input.dispatchEvent(new Event('change'));
  })()`);
  await jumpTo(12);
  const overview=await wait(()=>read(`(()=>{
    const scroller=document.querySelector('#scroller'),top=scroller.getBoundingClientRect().top;
    const visible=[...document.querySelectorAll('.pdf-page')].filter(node=>{
      const r=node.getBoundingClientRect();return r.top<top+scroller.clientHeight&&r.bottom>top;
    });
    if(visible.length<=3||visible.some(node=>{
      const canvas=node.querySelector('canvas');
      return !node.dataset.rendered||!canvas?.width||!canvas.height;
    }))return false;
    const canvases=[...document.querySelectorAll('.pdf-page canvas')];
    return {pages:visible.length,count:canvases.length,pixels:canvases.reduce((n,c)=>n+c.width*c.height,0)};
  })()`),'all visible pages painted at minimum zoom');
  assert.equal(overview.count,overview.pages);
  assert.ok(overview.pixels<=48000000);
  await wait(()=>savedPage(12),'last page persisted at minimum zoom');
  await jumpTo(11);
  await wait(()=>savedPage(11),'explicit page wins at the clamped end');
  await returnToReading();
  await wait(()=>savedPage(12),'return distinguishes explicit pages at the same scroll offset');
  assert.equal(await read("document.querySelector('#page-number').value"),'12');
  await jumpTo(11);
  await wait(()=>savedPage(11),'page jump after returning');
  await read(`(()=>{
    const span=[...document.querySelectorAll('[data-page="11"] .textLayer span')].find(s=>s.textContent.trim());
    const range=document.createRange();range.selectNodeContents(span);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  })()`);
  await wait(()=>read("!document.querySelector('#selection-toolbar').hidden"),'selection visible in overview');
  const nudged=await read(`(async()=>{
    const s=document.querySelector('#scroller'),before=s.scrollTop;
    s.scrollTop-=2;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const page=document.querySelector('[data-page="11"]').getBoundingClientRect(),top=s.getBoundingClientRect().top;
    return {moved:s.scrollTop<before,full:page.top>=top&&page.bottom<=top+s.clientHeight,
      current:document.querySelector('#page-number').value,hidden:document.querySelector('#selection-toolbar').hidden};
  })()`);
  assert.deepEqual(nudged,{moved:true,full:true,current:'11',hidden:true});
  await read("getSelection().removeAllRanges();for(let i=0;i<3;i++)document.querySelector('#fit').click()");
  await wait(()=>read(`document.querySelector('#fit').dataset.mode==='auto' &&
    !!document.querySelector('[data-page="11"][data-rendered="true"]')`),'return from overview to auto');
  // A run of matches is one detour, even if the panel closes before returning.
  await read("document.querySelector('#search-toggle').click();document.querySelector('#search-input').value='Orna Reader page';document.querySelector('#search-panel').requestSubmit()");
  await wait(()=>read("document.querySelector('#search-count').textContent==='1 / 12'"),'search across all pages');
  await read("document.querySelector('#search-next').click()");
  await wait(()=>savedPage(2),'second search result persisted');
  await read("document.querySelector('#search-close').click()");
  await returnToReading();
  await wait(()=>savedPage(11),'one return restores the pre-search page and saved progress');
  await returnToReading();
  await wait(()=>savedPage(12),'the earlier page jump is still on the stack');
  await read("document.querySelector('#search-toggle').click();document.querySelector('#search-input').value='Orna Reader page 3';document.querySelector('#search-panel').requestSubmit()");
  await wait(()=>read("document.querySelector('#page-number').value==='3' && !!document.querySelector('[data-page=\"3\"][data-rendered=\"true\"]')"),'search navigation');
  assert.ok(await read("document.querySelectorAll('.pdf-page canvas').length<=3"));
  await wait(()=>savedPage(3),'backward page persisted');
  // Both phrases span two PDF.js runs. The line break contributes a search
  // separator but no text node to the DOM range.
  await read(`(()=>{
    const input=document.querySelector('#search-input');
    input.value='search phrase';input.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#search-panel').requestSubmit();
  })()`);
  await wait(()=>read("document.querySelector('#search-count').textContent==='1 / 2'"),'two matches on the same page');
  assert.equal(await read(`(()=>{
    const el=id=>document.getElementById('search-'+id);
    const p=el('panel').getBoundingClientRect();
    return p.height<=60&&p.width<innerWidth&&p.right<=innerWidth&&p.left>=0&&
      ['input','count','prev','next','clear','close'].every(id=>{
        const r=el(id).getBoundingClientRect();
        return r.width>0&&Math.abs(r.top+r.height/2-p.top-p.height/2)<3;
      });
  })()`),true,'search controls stay in one compact row');
  const searchRanges=name=>read(`Array.from(CSS.highlights.get(${JSON.stringify(name)})??[],range=>
    [range.startContainer.textContent,range.toString(),range.endContainer.textContent])`);
  const first=['First search','searchphrase','phrase here.'],second=['Second search','searchphrase','phrase there.'];
  assert.deepEqual(await searchRanges('orna-search'),[first,second]);
  assert.deepEqual(await searchRanges('orna-search-current'),[first]);
  await read("document.querySelector('#search-next').click()");
  await wait(()=>read("document.querySelector('#search-count').textContent==='2 / 2'"),'next match on the same page');
  assert.deepEqual(await searchRanges('orna-search-current'),[second]);
  await read("document.querySelector('#search-clear').click()");
  assert.equal(await read("CSS.highlights.has('orna-search')||CSS.highlights.has('orna-search-current')"),false);
  await read("document.querySelector('#search-close').click()");
  // Use an actual substring of the PDF.js text layer. This Free account has
  // a local book and no cloud catalog record. Highlighting must work offline.
  function selectedWord(select=false){
    const line=[...document.querySelectorAll('.pdf-page[data-page="3"] .textLayer span')].find(s=>s.textContent.includes('Reader'));
    const offset=line.textContent.indexOf('Reader'),range=document.createRange();
    range.setStart(line.firstChild,offset);range.setEnd(line.firstChild,offset+6);
    if(select){const selection=getSelection();selection.removeAllRanges();selection.addRange(range);}
    return range.getBoundingClientRect().toJSON();
  }
  // Exercise the actual toolbar, language preference and option picker. Keep
  // provider permission and translation RPCs inside this disposable Reader.
  await read(`(()=>{
    const sendMessage=chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.permissions.request=async({origins})=>origins?.[0]==='https://api.deepseek.com/*';
    chrome.runtime.sendMessage=message=>message.namespace==='orna-reader'&&message.type==='translate'
      ?Promise.resolve({ok:true,text:'Fixture: '+message.target}):sendMessage(message);
  })()`);
  const translateWord=async()=>{
    await wait(()=>read('('+selectedWord+')(true)'),'select Reader text');
    await wait(()=>read("!document.querySelector('#selection-toolbar').hidden"),'translation action visible');
    await clickAt(target.targetId,await targetBox('#selection-translate'));
    await wait(()=>read("document.querySelector('#translation-result').textContent==='Fixture: ja'"),'translation starts in plugin language');
  };
  for(const palette of ['green','night']){
    await read("document.querySelector('button[data-palette="+palette+"]').click()");
    await translateWord();
    const style=await read(`(async()=>{
      const select=document.querySelector('#translation-target');
      select.focus({preventScroll:true});
      await Promise.all(select.getAnimations().map(animation=>animation.finished));
      const style=getComputedStyle(select);
      return {target:select.value,appearance:style.appearance,outline:style.outlineStyle,
        border:style.borderTopColor,ring:style.boxShadow,accent:getComputedStyle(document.querySelector('#translation-copy')).color};
    })()`);
    assert.equal(style.target,'ja');
    assert.equal(style.appearance,'base-select');
    assert.equal(style.outline,'none');
    assert.notEqual(style.ring,'none');
    assert.equal(style.border,style.accent);
    await clickAt(target.targetId,await targetBox('#translation-target'));
    await wait(()=>read("document.querySelector('#translation-target').matches(':open')"),'branded language menu opened');
    assert.equal(await read("getComputedStyle(document.querySelector('#translation-target option:checked')).color"),style.accent);
    await clickAt(target.targetId,await targetBox('#translation-target option[value=en]'));
    await wait(()=>read("document.querySelector('#translation-target').value==='en'"),'choose another target language');
    await read("document.querySelector('#translation-run').click()");
    await wait(()=>read("document.querySelector('#translation-result').textContent==='Fixture: en'"),'manual translation language');
    await read("document.querySelector('#translation-close').click()");
  }
  await translateWord();
  await ctl("chrome.storage.local.set({uiLanguage:'zh-TW'})");
  await wait(()=>read("document.querySelector('#translation-target').value==='zh-TW'&&!document.querySelector('#translation-result').textContent"),'live plugin language update');
  await read("document.querySelector('#translation-run').click()");
  await wait(()=>read("document.querySelector('#translation-result').textContent==='Fixture: zh-TW'"),'use updated plugin language');
  await read("document.querySelector('#translation-close').click();document.querySelector('button[data-palette=green]').click()");
  await wait(()=>read('('+selectedWord+')()'),'restore Reader page after palette change');
  // Exercise the actual extension UI with a disposable model port. The first
  // turn and PDF context must never appear in the chat log.
  await read(`(()=>{
    const connect=chrome.runtime.connect.bind(chrome.runtime);
    window.chatCalls=[];
    chrome.runtime.connect=options=>{
      if(options?.name!=='orna-reader-chat')return connect(options);
      let receive;
      return {onMessage:{addListener:fn=>{receive=fn;}},onDisconnect:{addListener(){}},disconnect(){},
        postMessage({messages}){
          window.chatCalls.push(messages);
          if(window.chatCalls.length===1)receive({delta:'Private reading note'});
          else {receive({delta:'**Fixture '});receive({delta:'answer**'});}
          receive({done:true});
        }};
    };
  })()`);
  await wait(()=>read('('+selectedWord+')(true)'),'select quote for chat');
  await wait(()=>read("!!document.querySelector('#selection-chat').getClientRects().length"),'chat action visible');
  await clickAt(target.targetId,await targetBox('#selection-chat'));
  await wait(()=>read("window.chatCalls.length===1&&document.querySelector('#chat-feedback').hidden"),'silent initialization');
  assert.equal(await read("document.querySelector('#chat-quote-text').textContent"),'Reader');
  assert.ok(await read("window.chatCalls[0][0].content.includes('Orna Reader page 3')"));
  assert.doesNotMatch(await read("document.querySelector('#chat-panel').textContent"),/Private reading note|Orna Reader page 3/);
  await read("document.querySelector('#chat-input').value='Explain this';document.querySelector('#chat-compose').requestSubmit()");
  await wait(()=>read("document.querySelector('#chat-log .chat-answer strong')?.textContent==='Fixture answer'"),'rendered Markdown answer');
  assert.ok(await read("window.chatCalls[1].at(-1).content.includes('Quoted PDF text (pages 3–3)')"));
  await read("document.querySelector('#chat-pop').click()");
  assert.deepEqual(await read(`(()=>{
    const chat=document.querySelector('#chat-panel'),scroller=document.querySelector('#scroller');
    scroller.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    scroller.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    scroller.dispatchEvent(new Event('scroll'));
    return [chat.hidden,getComputedStyle(chat).position,!!document.querySelector('#chat-pin')];
  })()`),[false,'fixed',false]);
  await read("document.querySelector('#chat-pop').click();document.querySelector('#chat-close').click()");
  assert.equal(await read('window.chatCalls.length'),2);
  await wait(()=>read("!!document.querySelector('.pdf-page[data-page=\"3\"][data-rendered=true] .textLayer span')"),'restore text layer after chat');
  const word=await read('('+selectedWord+')(true)');
  assert.ok(word.width>0&&word.top>0&&word.bottom<await read('innerHeight'));
  await wait(()=>read("!document.querySelector('#selection-toolbar').hidden"),'selection actions for title text');
  assert.deepEqual(await read(`['copy','translate','highlight'].map(action=>!!document.querySelector('#selection-'+action)?.getClientRects().length)`),[true,true,true]);
  await clickAt(target.targetId,await read("document.querySelector('#selection-highlight').getBoundingClientRect().toJSON()"));
  const markSelector='.pdf-page[data-page="3"][data-rendered=true] .highlight-layer .highlight-rect';
  async function markGeometry(evaluate,color){
    const mark=await wait(()=>evaluate(`(()=>{
      const nodes=document.querySelectorAll('${markSelector}'),node=nodes[0];
      if(nodes.length!==1||node.dataset.color!=='${color}')return false;
      const style=getComputedStyle(node);
      if(style.visibility!=='visible'||+style.opacity<=0||style.backgroundColor==='rgba(0, 0, 0, 0)')return false;
      return {id:node.dataset.id,fill:style.backgroundColor,box:node.getBoundingClientRect().toJSON(),word:(${selectedWord})()};
    })()`),'one highlight on page 3 with color '+color);
    assert.ok(mark.id);
    for(const edge of ['left','right','top','bottom']){
      assert.ok(Math.abs(mark.box[edge]-mark.word[edge])<3,'highlight follows selected text '+edge+' '+JSON.stringify(mark));
    }
    return mark;
  }
  async function clickAt(targetId,box){
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    try{
      for(const type of ['mousePressed','mouseReleased']){
        await send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:box.x+box.width/2,y:box.y+box.height/2},sessionId);
      }
    }finally{await send('Target.detachFromTarget',{sessionId});}
  }
  async function editMark(targetId,evaluate,{box},action){
    // A real pointer must reach the text layer through the transparent overlay.
    await clickAt(targetId,box);
    await wait(()=>evaluate("!document.querySelector('#highlight-toolbar').hidden"),'click highlight to edit');
    await clickAt(targetId,await evaluate('document.querySelector('+JSON.stringify('#highlight-toolbar '+action)+').getBoundingClientRect().toJSON()'));
  }
  const added=await markGeometry(read,0);
  await read("document.querySelector('#zoom-in').click()");
  const zoomed=await markGeometry(read,0);
  assert.equal(zoomed.id,added.id);
  assert.ok(zoomed.box.width>added.box.width*1.1,'highlight scales with the rerendered PDF');
  await editMark(target.targetId,read,zoomed,'[data-color="2"]');
  const recolored=await markGeometry(read,2);
  assert.equal(recolored.id,added.id);
  assert.notEqual(recolored.fill,added.fill,'color choice changes the visible fill');
  assert.equal(await ctl('chrome.tabs.get('+originalTab.id+').then(t=>t.url)'),source,'scrolling preserves the original address');
  const readingTime=await savedOperation();
  assert.ok(Number.isSafeInteger(readingTime)&&readingTime>0);
  const beforeReload=await read("performance.timeOrigin"),beforeSourceRequests=bookDownloads;
  await ctl("chrome.tabs.reload("+originalTab.id+")");
  const reloaded=await renderedFrame(3,openedFrame.frame.targetId);
  read=reloaded.evaluate;
  assert.notEqual(await read('performance.timeOrigin'),beforeReload);
  assert.equal(await backDisabled(),true,'the return stack stays local to the current view');
  await wait(()=>savedPage(3),'reload did not restore the old opening page');
  assert.equal(bookDownloads,beforeSourceRequests+1,'reload uses only the browser navigation for the source PDF');
  // Some browsers expose only a subset of the source response headers.
  const strongSource=(await read('globalThis.fixtureTag'))==='"book-1"';
  if(strongSource)await wait(async()=>await cachedBodies()===1,'the saved source has a strong ETag');
  else assert.ok(await cachedBodies()<=0,'without an exposed validator the live stream is used');
  const reloadedMark=await markGeometry(read,2);
  assert.equal(reloadedMark.id,added.id,'same-tab reload restores the saved highlight on the resumed page');
  // Opening the original URL without a fragment must restore the durable page.
  await ctl("chrome.tabs.remove("+originalTab.id+")");
  const shelfTitle='在云边 · 第一章';
  assert.equal((await action('rename-record',{bookId:enroll.book.id,title:shelfTitle})).ok,true);
  const openSaved=await action('open-record',{bookId:enroll.book.id});
  assert.equal(openSaved.ok,true,JSON.stringify(openSaved));
  const ordinary=await nativeTab(url);
  const restored=await wait(async()=>(await send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.type==='page'&&t.url===url),'reopened Orna Reader');
  const resumed=(await renderedFrame(3,reloaded.frame.targetId)).evaluate;
  assert.equal((await action('open-record',{bookId:enroll.book.id})).timings?.reusedTab,true);
  assert.equal(await ctl("chrome.tabs.get("+ordinary.id+").then(t=>t.url)"),url);
  await wait(()=>resumed("document.querySelector('#page-number').value==='3' && !!document.querySelector('[data-page=\"3\"][data-rendered=\"true\"]')"),'durable resume without anchor');
  await checkTabTitle(ordinary.id,url,shelfTitle);
  assert.equal((await action('rename-record',{bookId:enroll.book.id,title:'书架改名 · 读书笔记'})).ok,true);
  await checkTabTitle(ordinary.id,url,'书架改名 · 读书笔记');
  const persisted=await markGeometry(resumed,2);
  assert.equal(persisted.id,added.id,'reopening the record restores the same colored highlight');
  assert.equal(persisted.fill,recolored.fill);
  assert.equal(await savedOperation(),readingTime,'reload and ordinary reopen must preserve the observation timestamp');
  await editMark(restored.targetId,resumed,persisted,'#highlight-remove');
  await wait(()=>resumed("!document.querySelector('.highlight-rect')"),'remove highlight');
  assert.equal(annotationRequests,0,'local-only book must not read or write cloud annotations');
  // A view bound to a removed record must not write to a newly enrolled
  // record for the same URL.
  const remove=await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'remove-book',bookId:"+JSON.stringify(enroll.book.id)+"}))");
  assert.equal(remove.ok,true);
  if(strongSource)await wait(async()=>await cachedBodies()===0,'removing a book drops its local body');
  const reenroll=await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'enroll-link',url:"+JSON.stringify(url)+",title:'Re-enrolled PDF',shelfId:'reading'}))");
  assert.equal(reenroll.ok,true);
  assert.notEqual(reenroll.book.id,enroll.book.id);
  await resumed("document.querySelector('#next').click()");
  await wait(()=>resumed("document.querySelector('#page-number').value==='4'"),'old view navigates after reenrollment');
  await sleep(700);
  assert.equal(await savedPage(4),false,'old view cannot write to the replacement record');
  await refresh();
  assert.equal(await allowed(),true,'Reader stays available with sync off');
  const replacementOpen=await action('open-record',{bookId:reenroll.book.id});
  assert.equal(replacementOpen.ok,true,JSON.stringify(replacementOpen));
  assert.notEqual(replacementOpen.timings?.reusedTab,true,'never reuse a removed record');
  await wait(()=>ctl('chrome.tabs.query({}).then(ts=>ts.filter(t=>t.url==='+JSON.stringify(url)+').length===2)'),'distinct Reader for the replacement record');
  // The public address serves only the locked notice. The actual PDF must
  // come from the signed download, wholly inside the authenticated Reader.
  assert.equal(await ctl('('+closeFixtureTabs.toString()+')(chrome.tabs,'+JSON.stringify(url)+')'),true);
  const noReaderFrame=async()=>!(await send('Target.getTargets',{filter:[{}]})).targetInfos.some(t=>t.url===frameUrl);
  await wait(noReaderFrame,'source Reader closed');
  cloudEnabled=true;
  await action('rename-record',{bookId:reenroll.book.id,title:cloudName});
  await refresh();
  const openCloud=async()=>{
    const opened=await action('open-record',{bookId:reenroll.book.id});
    assert.equal(opened.ok,true,JSON.stringify(opened));
    return opened;
  };
  async function cloudView(grantNumber,cached=false){
    await wait(()=>cloudGrants===grantNumber,'fresh cloud grant '+grantNumber);
    if(!cached&&!largeArchive)await wait(()=>finishCloudDownload,'signed cloud download');
    const top=await wait(async()=>(await send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url===cloudUrl),'stable cloud PDF address');
    const tab=await wait(()=>ctl('chrome.tabs.query({}).then(ts=>ts.find(t=>t.url==='+JSON.stringify(cloudUrl)+'))'),'cloud PDF tab');
    const frame=await wait(async()=>(await send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.url===frameUrl),'cloud PDF MIME frame');
    const evaluate=await attach(frame.targetId);
    assert.equal((await readerTabs()).length,0,'no top-level extension reader');
    assert.equal(await ctl("chrome.tabs.query({}).then(ts=>ts.some(t=>[t.url,t.pendingUrl].some(u=>/X-Amz-|[?&](ticket|session|record)=/.test(u))))"),false,'no signed or session URL in a browser tab');
    return {top,tab,evaluate};
  }
  async function finishArchive(view,page){
    finishCloudDownload?.();finishCloudDownload=undefined;
    const label=largeArchive?'Sparse archive':'Orna archive';
    await wait(()=>view.evaluate(`document.querySelector('#status').dataset.stage==='ready' &&
      document.querySelector('#status').hidden && document.getElementById('page-number').value==='${page}' &&
      document.querySelector('[data-page="${page}"][data-rendered=true] .textLayer')?.textContent.includes('${label} page ${page}')`),'private archive content at page '+page);
    assert.equal(await view.evaluate('document.title'),cloudName);
    await checkTabTitle(view.tab.id,cloudUrl,cloudName);
    assert.equal(await ctl('chrome.tabs.get('+view.tab.id+').then(t=>t.url)'),cloudUrl);
  }
  const lastVisit=()=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.get("+JSON.stringify(reenroll.book.id)+")).then(book=>book.lastOpenedAt||0)");
  const previousVisit=await lastVisit();
  await openCloud();
  const firstCloud=await cloudView(1);
  const {top,evaluate:cloudRead,tab:{id:cloudTabId}}=firstCloud;
  const loading=await wait(async()=>{const state=await cloudRead("({stage:document.querySelector('#status')?.dataset.stage,visible:!document.querySelector('#status')?.hidden,progress:parseInt(document.querySelector('#loading-detail')?.textContent),logo:document.querySelector('#loading-logo')?.complete,animation:getComputedStyle(document.querySelector('#loading-logo')).animationName,painted:!!document.querySelector('.pdf-page[data-painted=true]')})");return state.stage==='download'&&state.logo&&state.progress>0&&state.progress<100&&state;},'real download progress before first page');
  assert.ok(loading.visible&&!loading.painted);
  assert.equal(loading.animation,'orna-breathe');
  assert.equal(loading.progress,Math.floor(100*Math.floor(archive.length/2)/archive.length));
  // The top-level tab already exists during the controlled download. Its
  // document must only answer after the visible canvas has been painted.
  const probe=()=>ctl(`chrome.runtime.sendMessage({namespace:'orna-reader',type:'reading-sample',tabId:${cloudTabId}}).then(r=>r??null,()=>null)`);
  assert.equal(await probe(),null);
  assert.equal(await lastVisit(),previousVisit,'a pending cloud download is not a visit');
  await finishArchive(firstCloud,1);
  const firstVisit=await wait(async()=>{
    const time=await lastVisit();
    return time>previousVisit&&time;
  },'visible archive updates recency');
  await send('Target.activateTarget',{targetId:top.targetId});
  const painted=await wait(probe,'painted Reader answers the foreground sample');
  assert.equal(painted.tabId,cloudTabId);
  assert.equal(painted.recordId,reenroll.book.id);
  assert.equal(painted.accessId,await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(s=>s.accessId)"));
  assert.ok(painted.period);
  await send('Target.activateTarget',{targetId:control.targetId});
  await wait(()=>cloudRead('document.hidden'),'Reader is in the background');
  assert.equal(await probe(),null);
  assert.equal((await openCloud()).timings?.reusedTab,true,'reuse the existing cloud MIME tab');
  assert.notEqual((await wait(probe,'Reader returned to foreground')).period,painted.period);
  assert.equal(await ctl('chrome.tabs.get('+cloudTabId+').then(t=>t.active)'),true);
  await wait(async()=>await lastVisit()>firstVisit,'reactivated archive updates recency');
  assert.deepEqual(downloads,['r2']);
  const firstLoad=await cloudRead('performance.timeOrigin');
  await cloudRead(`(()=>{
    const input=document.getElementById('page-number');
    input.value='7';input.dispatchEvent(new Event('change'));
  })()`);
  await wait(()=>savedPage(7),'cloud progress saved against the original URL');
  await wait(async()=>await cachedBodies()===1,'first paint caches the private document');
  signedUrl=refreshedUrl;
  await ctl('chrome.tabs.reload('+cloudTabId+')');
  const reloadedCloud=await cloudView(2,true);
  assert.equal(reloadedCloud.tab.id,cloudTabId);
  await finishArchive(reloadedCloud,7);
  assert.notEqual(await reloadedCloud.evaluate('performance.timeOrigin'),firstLoad);
  assert.deepEqual(downloads,['r2'],'a new signed URL for the same version reuses the archive');
  assert.equal(await reloadedCloud.evaluate('globalThis.localPdfLookup===true'),true);
  await ctl('chrome.tabs.remove('+cloudTabId+')');
  await wait(noReaderFrame,'R2 reader closed');
  // Unlike reload, a shelf reopen can reuse the bytes already checked
  // during navigation. Verify the actual transfer, not just a cache hit.
  await openCloud();
  const reopened=await cloudView(3,true);
  await finishArchive(reopened,7);
  assert.deepEqual(downloads,['r2'],'a shelf hit does not download the archive again');
  if(await reopened.evaluate('Boolean(navigator.serviceWorker?.controller)'))
    assert.equal(await reopened.evaluate('globalThis.localPdfLookup===true'),false,'the MIME page did not read the PDF twice');
  await ctl('chrome.tabs.remove('+reopened.tab.id+')');
  await wait(noReaderFrame,'cached reader closed');
  // A new cloud version supersedes the small complete cache. Page streams
  // are far apart, so a jump must request a block the initial view never used.
  largeArchive=sparsePdf();
  cacheVersion='r'.repeat(42)+'A';
  await openCloud();
  const large=await cloudView(4);
  await finishArchive(large,7);
  // Let the adjacent renders finish before counting blocks. Otherwise closing
  // the tab can interrupt a read that would then complete on the next open.
  await wait(()=>large.evaluate(`[6,8].every(page=>
    document.querySelector('[data-page="'+page+'"][data-rendered=true] canvas'))`),'adjacent archive pages');
  assert.ok(largeArchive.requested(7)&&!largeArchive.requested(11));
  await wait(async()=>await cachedBodies()===largeArchive.count,'persist requested blocks after first paint');
  const initialBytes=largeArchive.transferred();
  await ctl('chrome.tabs.remove('+large.tab.id+')');
  await wait(noReaderFrame,'large archive closed');
  await openCloud();
  const again=await cloudView(5,true);
  await finishArchive(again,7);
  assert.equal(largeArchive.transferred(),initialBytes,'reopening the saved page reuses the authorized blocks');
  for(const page of [11,7]){
    await again.evaluate(`(()=>{
      const input=document.getElementById('page-number');
      input.value='${page}';input.dispatchEvent(new Event('change'));
    })()`);
    await finishArchive(again,page);
    await wait(()=>savedPage(page),'save the jumped page '+page);
  }
  assert.ok(largeArchive.requested(11));
  assert.ok(largeArchive.transferred()<largeArchive.length/10,'opening and jumping must not download the entire file');
  console.log('PASS cloud PDF ranges',{length:largeArchive.length,initialBytes,totalBytes:largeArchive.transferred()});
  await ctl('chrome.tabs.remove('+again.tab.id+')');
  await wait(noReaderFrame,'reopened large archive closed');
  largeArchive=undefined;
  // A third-party archive uses exactly the same browser address, with the
  // temporary read ticket confined to the authenticated download.
  signedUrl=externalTicket;cacheVersion='e'.repeat(42)+'A';
  await openCloud();
  const external=await cloudView(6),externalRead=external.evaluate;
  await finishArchive(external,7);
  assert.equal((await openCloud()).timings?.reusedTab,true);
  assert.deepEqual(downloads,['r2','external'],'a changed archive version requires fresh bytes');

  // Chromium applies CDP density emulation only to a top-level target.
  // Exercise the packaged Reader on the local raster fixture at both DPRs.
  const dpiTarget=await send('Target.createTarget',{url:'chrome-extension://'+extension.id+'/src/reader/_raster.html'});
  const dpiRead=await attach(dpiTarget.targetId);
  await wait(()=>dpiRead("document.readyState==='complete'&&!!document.getElementById('scroller')"),'raster fixture layout');
  await dpiRead(`(async()=>{
    const {getDocument,GlobalWorkerOptions,TextLayer}=await import(chrome.runtime.getURL('vendor/pdf.mjs'));
    const {openReaderDocument}=await import(chrome.runtime.getURL('src/reader/document.mjs'));
    const {installReaderView}=await import(chrome.runtime.getURL('src/reader/view.mjs'));
    const {installReaderLoading}=await import(chrome.runtime.getURL('src/reader/loading.mjs'));
    const loading=installReaderLoading(document,s=>s);
    const resourceUrl=path=>chrome.runtime.getURL(path),source=resourceUrl('src/reader/_raster.pdf');
    GlobalWorkerOptions.workerSrc=resourceUrl('vendor/pdf.worker.mjs');
    const bytes=new Uint8Array(await (await fetch(source)).arrayBuffer());
    const session=await openReaderDocument(bytes,{getDocument,resourceUrl});
    const view=installReaderView({pdf:session.pdf,title:'Raster fixture',source,TextLayer,initialPage:7,onFirstPaint:()=>loading.complete()});
    await view.ready;
  })()`);
  await wait(()=>dpiRead("document.getElementById('status').dataset.stage==='ready' && !!document.querySelector('[data-page=\"7\"][data-rendered=true] canvas')"),'high-DPI fixture page');
  const dpiSession=(await send('Target.attachToTarget',{targetId:dpiTarget.targetId,flatten:true})).sessionId;
  const raster=()=>dpiRead(`(()=>{const c=document.querySelector('[data-page="7"][data-rendered=true] canvas');const r=c?.getBoundingClientRect();return {width:c?.width,height:c?.height,cssWidth:r?.width,cssHeight:r?.height,left:r?.left,top:r?.top,dpr:devicePixelRatio,page:document.querySelector('#page-number').value,viewport:innerWidth,mode:document.querySelector('#fit').dataset.mode,palette:document.documentElement.dataset.palette,status:document.querySelector('#status').dataset.stage,scroll:document.querySelector('#scroller').scrollTop};})()`);
  async function verifySmallText(dpr,palette='original'){
    if(palette==='original'){
      await send('Emulation.setDeviceMetricsOverride',{width:1100,height:800,deviceScaleFactor:dpr,mobile:false},dpiSession);
    }else{
      await dpiRead("document.querySelector('button[data-palette="+palette+"]').click();document.activeElement.blur()");
    }
    const colors=READER_PALETTES[palette];
    const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
    const foreground=rgb(colors.pageInk),background=rgb(colors.paper);
    const hi=await wait(async()=>{
      const r=await raster();return r?.dpr===dpr&&r.viewport===1100&&r.page==='7'&&r.palette===palette&&
        [r.width-r.cssWidth*dpr,r.height-r.cssHeight*dpr,r.left*dpr-Math.round(r.left*dpr),r.top*dpr-Math.round(r.top*dpr)].every(v=>Math.abs(v)<.15)&&r;
    },dpr+'x DPR canvas and physical pixel origin').catch(async error=>{throw Error(error.message+' actual '+JSON.stringify(await raster()));});
    console.log('READER DPR READY',JSON.stringify(hi));
    assert.ok(hi.width*hi.height<=16000000);
    assert.ok(hi.cssWidth<=937,'automatic width retains reading margins');
    await dpiRead("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const shot=await send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false},dpiSession);
    // Compare the composed screenshot with the actual raster over 8/10pt
    // text. A backing-store-only check cannot detect a second CSS resample.
    const result=await dpiRead(`(async()=>{
      const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+${JSON.stringify(shot.data)})).blob());
      const c=document.querySelector('[data-page="7"][data-rendered=true] canvas'),rect=c.getBoundingClientRect(),dpr=devicePixelRatio;
      const {x,y,w,h}=(${smallTextCrop.toString()})(c);
      const sx=Math.round(rect.left*dpr)+x,sy=Math.round(rect.top*dpr)+y;
      if(sx<0||sy<0||sx+w>image.width||sy+h>image.height)throw Error('small-text crop not visible: '+JSON.stringify({sx,sy,w,h,width:image.width,height:image.height}));
      const imageSize={width:image.width,height:image.height};
      const out=new OffscreenCanvas(w,h),ctx=out.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(image,sx,sy,w,h,0,0,w,h);image.close();
      const actual=ctx.getImageData(0,0,w,h).data,expected=c.getContext('2d').getImageData(x,y,w,h).data;
      const palette=${JSON.stringify(palette)},fg=${JSON.stringify(foreground)},bg=${JSON.stringify(background)};
      // Use the exact source pixels that this canvas's color mapping read.
      // For original mode no mapping occurs; the unmodified canvas is source.
      const source=palette==='original'?{w,h,rows:h,data:expected}:globalThis.__smallTextSources?.get(c);
      if(source?.w!==w||source?.h!==h||source?.rows!==h)throw Error('Missing exact pre-map crop');
      const measured=(${measureSmallText.toString()})(actual,expected,source.data,fg,bg);
      // Independently check total glyph coverage against white mode to detect
      // gross rendering regressions without requiring two separately rendered
      // browser canvases to be bit-identical (hinting/backend may differ).
      if(palette==='original')globalThis.__smallTextReference={w,h,dark:measured.dark,inkCoverage:measured.inkCoverage};
      const reference=globalThis.__smallTextReference;
      if(reference?.w!==w||reference?.h!==h)throw Error('Theme changed PDF geometry');
      return {imageSize,sx,sy,w,h,...measured,originalDarkRatio:measured.dark/Math.max(1,reference.dark),
        originalCoverageRatio:measured.inkCoverage/Math.max(1,reference.inkCoverage)};
    })()`);
    console.log('READER SMALL TEXT COMPOSITING',JSON.stringify({dpr,palette,...hi,...result}));
    assert.ok(result.dark>100,'fixture contains visible small text');
    assert.ok(result.maxColorError<=1&&result.coverageError<=1,'theme must retain original pixel coverage: '+JSON.stringify(result));
    assert.ok(result.originalDarkRatio>=.85&&result.originalDarkRatio<=1.15&&result.originalCoverageRatio>=.9&&result.originalCoverageRatio<=1.1,'theme must retain white-mode glyph coverage: '+JSON.stringify(result));
    assert.ok(result.meanDifference<=25&&result.darkRatio>=.85&&result.darkRatio<=1.15,'display must preserve small-text raster without material filtering: '+JSON.stringify(result));
  }
  try{
    for(const dpr of [1.25,2.5]){
      await verifySmallText(dpr);
      for(const palette of ['warm','green','night'])await verifySmallText(dpr,palette);
      await dpiRead("document.querySelector('button[data-palette=original]').click();document.activeElement.blur();delete globalThis.__smallTextReference");
      await wait(async()=>{const r=await raster();return r.palette==='original'&&r.page==='7'&&r.width>0;},'restore original palette');
    }
    await send('Emulation.clearDeviceMetricsOverride',{},dpiSession);
    await wait(async()=>{const r=await raster();return r&&r.dpr!==2.5&&Math.abs(r.width-r.cssWidth*r.dpr)<.15&&r.page==='7';},'restore real screen density and page').catch(async error=>{throw Error(error.message+' actual '+JSON.stringify(await raster()));});
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:760,deviceScaleFactor:1,mobile:false},dpiSession);
    await dpiRead("document.getElementById('search-toggle').click()");
    await wait(()=>dpiRead(`(()=>{
      const bar=document.getElementById('search-panel'),toolbar=document.getElementById('toolbar');
      return innerWidth===390&&!bar.hidden&&bar.offsetTop>=toolbar.offsetHeight+8&&
        bar.offsetLeft>=0&&bar.offsetLeft+bar.offsetWidth<=innerWidth;
    })()`),'search bar below both rows of the narrow toolbar',3500);
  }finally{
    await send('Emulation.clearDeviceMetricsOverride',{},dpiSession).catch(()=>{});
    await send('Target.detachFromTarget',{sessionId:dpiSession}).catch(()=>{});
    await send('Target.closeTarget',{targetId:dpiTarget.targetId});
  }

  await send('Target.activateTarget',{targetId:external.top.targetId});
  // Credential loss invalidates the previous session without disabling the viewer.
  await ctl("chrome.storage.local.remove('swordlabAccountCredential')");
  await wait(()=>externalRead("document.getElementById('status').dataset.stage==='error' && !document.querySelector('.pdf-page')"),'logout revokes access to the private document');
  await wait(async()=>await cachedBodies()===0,'logout evicts private PDF bytes');
  assert.equal(await allowed(),true,'logout keeps public PDF reading available');
  assert.equal(annotationRequests,0,'enabling sync without a known catalog record cannot sync annotations');
  console.log('PASS',version.trim(),'actual Orna worker/settings, record reader, palette, navigation, tracked progress, search, translation language, local highlights and logout');
}finally{
  if(send)await send('Browser.close').catch(()=>{});
  if(proc&&proc.exitCode===null){proc.kill('SIGTERM');await Promise.race([once(proc,'exit'),sleep(2000)]);}
  server.closeAllConnections();await new Promise(r=>server.close(r));
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
