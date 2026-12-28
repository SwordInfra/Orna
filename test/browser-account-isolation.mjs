import {commercialFixture} from './commercial-ui-fixture.mjs';
import {testCommercialUI} from './browser-commercial-ui.mjs';
import {waitForAsync} from './browser-wait.mjs';
import {setFixtureCredential} from './browser-fixture-login.mjs';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {installReaderProbe} from './reader-probe.mjs';
// Real MV3 acceptance of the shipped scoped worker and library pages.
// Only the disposable fixture account API is mocked; no production credentials.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {libraryKey} from '../src/cloud-library.mjs';
import {createEnrolledBook} from '../src/core.mjs';
import {pageProgress} from '../src/pdf-progress.mjs';
import {periodsForDay} from '../src/reading-activity.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root=await mkdtemp(join(tmpdir(),'orna-account-isolation-'));
const extension=join(root,'extension'),profile=join(root,'profile');
let context,commercial=null;
let online=true,mode='orna_cloud',reset;
const requests=[];
let cloudRows=[],releaseCovers,coverGate,failedCover=false,coverAttempts=0,cloudJpeg;
const server=createServer(async(req,res)=>{
  const user=req.headers.authorization==='Bearer '+'a'.repeat(43)?'A':req.headers.authorization==='Bearer '+'b'.repeat(43)?'B':req.headers.authorization==='Bearer '+'c'.repeat(43)?'C':req.headers.authorization==='Bearer '+'d'.repeat(43)?'D':null;
  requests.push({path:req.url,user});
  const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type,x-orna-reset-version','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(body));};
  if(req.method==='OPTIONS')return json({});
  if(/^\/reading-\d\.pdf$/.test(req.url)){
    res.writeHead(200,{'content-type':'application/pdf'});
    return res.end(fixturePdf('Test'));
  }
  if(commercial&&await commercial.handle(req,json,user))return;
  if(!online)return json({error:'offline'},503);
  if(!user)return json({error:'sign_in_required'},401);
  if(req.url==='/api/orna/v1/reading-activity/sync'){
    let body='';for await(const part of req)body+=part;const input=JSON.parse(body);
    return json({reset_version:user==='A'&&reset?reset.version:0,summaries:user==='A'&&!reset?periodsForDay(input.date).map(period=>({period,read_seconds:120,active_days:1})):[],...(input.mutation_id?{ack:input.mutation_id}:{})});
  }
  if(req.url==='/api/orna/v1/settings')return json({user_id:user,sync_mode:mode,updated_at:1,...(user==='A'&&reset?{reading_reset:reset}:{})});
  if(req.url==='/api/orna/v1/account/heartbeat')return json({enabled:true});
  if(req.url==='/api/orna/v1/account/me')return json({user:{id:user,name:user,email:user+'@test.invalid'}});
  if(user==='C'&&req.url==='/api/orna/v1/library/list'){
    let body='';for await(const part of req)body+=part;
    const after=JSON.parse(body).after;
    const records=cloudRows.filter(row=>row.sequence>after);
    return json({records,next_cursor:records.at(-1)?.sequence??after,has_more:false,pdf_metadata_supported:true});
  }
  if(user==='C'&&req.url==='/api/orna/v1/progress/pull')return json({records:[]});
  if(user==='C'&&req.url.startsWith('/api/orna/v1/pdf-metadata/')&&req.url.endsWith('/cover')){
    coverAttempts++;await coverGate;
    if(req.url.includes(cloudRows[0].key)&&!failedCover){failedCover=true;return json({error:'temporary_failure'},503);}
    res.writeHead(200,{'content-type':'image/jpeg','cache-control':'no-store','access-control-allow-origin':'*'});return res.end(cloudJpeg);
  }
  if(req.url==='/api/orna/v1/library/list')return json({error:'library_consent_required'},403);
  return json({error:'unavailable'},503);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const apiOrigin='http://127.0.0.1:'+server.address().port;

try{
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture'],{stdio:'inherit'});
  await installReaderProbe(extension);
  await configureCloudFixtureOrigin(extension,apiOrigin);
  const pdfStoragePath=join(extension,'src/cloud-pdf-storage.mjs');
  const pdfSource=await readFile(pdfStoragePath,'utf8');
  const pdfOrigin='https://swordlab.dev/api/orna/v1/pdf/';
  assert.equal(pdfSource.split(pdfOrigin).length,2);
  await writeFile(pdfStoragePath,pdfSource.replace(pdfOrigin,apiOrigin+'/api/orna/v1/pdf/'));
  const manifestPath=join(extension,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  manifest.host_permissions.push('http://127.0.0.1/*');
  await writeFile(manifestPath,JSON.stringify(manifest));
  await writeFile(join(extension,'src/isolation-fixture.html'),'<!doctype html><title>Isolation fixture</title>');
  context=await chromium.launchPersistentContext(profile,{channel:'chromium',...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),headless:true,locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const origin='chrome-extension://'+new URL(worker.url()).host;
  const control=await context.newPage();await control.goto(origin+'/src/isolation-fixture.html');
  assert.equal((await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}))).ok,true);
  await waitForAsync(control,async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
  await control.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
  const login=(id,epoch)=>control.evaluate(({id,epoch})=>chrome.storage.local.set({
    swordlabAccountCredential:{user:{id,name:id,email:id+'@test.invalid'},token:(id==='A'?'a':'b').repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000},
    ornaAccountAccessEpoch:epoch
  }),{id,epoch});
  const send=async(type,fields={})=>control.evaluate(async({type,fields})=>{
    const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const lease=await storage();
    return chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId:lease.accessId,...fields});
  },{type,fields});
  const books=()=>control.evaluate(async()=>{
    const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    return (await (await records()).list()).books;
  });
  const backend=()=>control.evaluate(async()=>{
    const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const access=await storage();
    return {owner:access.owner,indexed:Number.isSafeInteger(await access.revision())};
  });
  assert.deepEqual(await backend(),{owner:'guest',indexed:true});
  assert.equal((await books()).length,0);
  let firstLogin=await context.newPage();await firstLogin.goto(origin+'/src/library.html');
  await firstLogin.locator('#category-filter .category-trigger').waitFor();
  assert.equal(await firstLogin.locator('[data-view=activity]').isVisible(),false);
  assert.equal(await firstLogin.locator('#activity-shelves').isVisible(),false);
  firstLogin=await setFixtureCredential(firstLogin,{user:{id:'A',name:'A',email:'A@test.invalid'},token:'a'.repeat(43),refreshToken:'r'.repeat(43),scope:'device:A',expiresAt:Date.now()+3600000});
  const status=await waitForAsync(firstLogin,async()=>{
    const {send}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const status=await send({namespace:'orna-cloud',type:'status'});
    return status.state==='enabled'&&status.syncState!=='syncing'&&status;
  },undefined,{timeout:45000,polling:250}).catch(error=>{
    console.error('SETTINGS_DIAGNOSTIC',JSON.stringify(requests));
    throw error;
  });
  assert.equal(status.state,'enabled',JSON.stringify({status,requests}));
  assert.ok(requests.some(r=>r.path==='/api/orna/v1/settings'&&r.user==='A'));
  assert.deepEqual(await backend(),{owner:'account:A',indexed:true});
  await firstLogin.close();
  mode='off';
  const created=await send('create-category-and-enroll',{name:'A private category',title:'A secret',url:'https://example.test/private-a'});
  assert.equal(created.ok,true);
  const stale=await control.evaluate(async()=>{
    const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    return (await storage()).accessId;
  });
  const library=await context.newPage();await library.goto(origin+'/src/library.html');
  const second=await context.newPage();await second.goto(origin+'/src/library.html#records');
  {
    const page=library;
    await page.setViewportSize({width:1280,height:720});
    // Activity is the signed-in landing page: the navigation remains on the left,
    // the dashboard alone scrolls, and My Records retains its existing layout.
    await page.locator('#activity-metrics .activity-value').first().filter({hasText:'2 min'}).waitFor({timeout:20000});
    assert.deepEqual(await page.locator('.library-tabs .top-tab').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.view)),['activity','records']);
    assert.ok(await page.evaluate(()=>{
      const tabs=[...document.querySelectorAll('.library-tabs .top-tab:not([hidden])')].map(el=>el.getBoundingClientRect());
      return tabs.length===2&&tabs.every(tab=>tab.width>0&&tab.height>0)&&tabs[0].bottom<=tabs[1].top&&tabs[0].left===tabs[1].left&&tabs[0].right===tabs[1].right;
    }),'signed-in tabs are aligned vertically');
    assert.ok(requests.some(r=>r.path==='/api/orna/v1/reading-activity/sync'&&r.user==='A'));
    await page.locator('#activity-metrics .activity-metric').nth(3).waitFor();
    assert.equal(await page.locator('#view-records').isVisible(),false);
    assert.equal(await page.locator('[data-view="activity"]').getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('[data-view="records"]').getAttribute('aria-selected'),'false');
    assert.equal(await page.locator('.activity-bar-column').count(),30);
    assert.ok(await page.evaluate(()=>{
      const grid=document.querySelector('#activity-calendar'),scroll=grid.parentElement;
      const cells=[...grid.querySelectorAll('.activity-cell')],rects=cells.map(cell=>cell.getBoundingClientRect());
      const gridRect=grid.getBoundingClientRect(),scrollRect=scroll.getBoundingClientRect();
      return Math.abs(gridRect.right-scrollRect.right)<=4
        && Math.abs(Math.max(...rects.map(rect=>rect.right))-gridRect.right)<2
        && rects.every(rect=>Math.abs(rect.width-rect.height)<1);
    }),'desktop calendar fills available width with square day cells');
    await page.locator('.activity-cell[data-date]').last().hover();
    await page.locator('.activity-tooltip').filter({hasText:'2 min'}).waitFor();
    await page.locator('.activity-bar-column').last().hover();
    await page.locator('.activity-tooltip').filter({hasText:'2 min'}).waitFor();
    assert.deepEqual(await page.locator('.activity-axis-label').allTextContents(),['0 sec','30 sec','1 min','1 min 30 sec','2 min']);
    if(process.env.ORNA_UI_SCREENSHOTS){
      await mkdir(process.env.ORNA_UI_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'reading-activity-trend-hover.png')});
      await page.locator('.activity-cell[data-date]').last().hover();
      await page.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'reading-activity-calendar-hover.png')});
    }
    await page.locator('[data-period=year]').click();
    await page.waitForFunction(()=>document.querySelector('[data-period=year]').getAttribute('aria-pressed')==='true');
    assert.equal(await page.locator('.activity-bar-column').count(),30);
    await page.setViewportSize({width:1280,height:540});
    const activityBounds=()=>page.evaluate(()=>{
      const nav=document.querySelector('.library-tabs').getBoundingClientRect();
      const view=document.querySelector('#view-activity'),rect=view.getBoundingClientRect();
      return {sidebar:nav.right<=rect.left,navTop:nav.top,navBottom:nav.bottom,scrollable:view.scrollHeight>view.clientHeight};
    });
    const activityBefore=await activityBounds();
    assert.equal(activityBefore.sidebar,true);
    assert.equal(activityBefore.scrollable,true);
    assert.equal(await page.locator('#view-activity').evaluate(view=>getComputedStyle(view).scrollbarWidth),'none');
    const activityPane=await page.locator('#view-activity').boundingBox();
    await page.mouse.move(activityPane.x+activityPane.width/2,activityPane.y+activityPane.height/2);
    await page.mouse.wheel(0,10000);
    await page.waitForFunction(()=>{
      const view=document.querySelector('#view-activity');
      return view.scrollTop>0&&view.scrollTop+view.clientHeight>=view.scrollHeight-1;
    });
    assert.deepEqual(await activityBounds(),activityBefore);
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    await page.locator('#view-activity').press('Home');
    await page.waitForFunction(()=>document.querySelector('#view-activity').scrollTop===0);
    await page.keyboard.press('PageDown');
    await page.waitForFunction(()=>document.querySelector('#view-activity').scrollTop>0);
    await page.setViewportSize({width:600,height:680});
    assert.ok(await page.evaluate(()=>{
      const nav=document.querySelector('.library-tabs').getBoundingClientRect();
      const view=document.querySelector('#view-activity').getBoundingClientRect();
      return nav.bottom<=view.top&&document.documentElement.scrollWidth<=window.innerWidth&&
        getComputedStyle(document.scrollingElement).scrollbarWidth==='none';
    }));
    await page.mouse.move(300,340);
    await page.mouse.wheel(0,10000);
    await page.waitForFunction(()=>window.scrollY>0&&window.scrollY+innerHeight>=document.scrollingElement.scrollHeight-1);
    await page.mouse.wheel(0,-10000);
    await page.waitForFunction(()=>window.scrollY===0);
    await page.setViewportSize({width:1280,height:720});
    await page.locator('[data-view="records"]').click();
    assert.equal(await page.locator('#view-activity').isVisible(),false);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.scrollingElement).scrollbarWidth),'auto');
    console.log('PASS activity navigation, dashboard scrolling, responsive layout and return to records');
  }
  for(const page of [library,second])await page.getByText('A secret',{exact:true}).first().waitFor({timeout:15000});
  // Token expiry alone must not clear the two open views.
  await control.evaluate(async()=>{
    const {swordlabAccountCredential:c}=await chrome.storage.local.get('swordlabAccountCredential');
    await chrome.storage.local.set({swordlabAccountCredential:{...c,expiresAt:0}});
  });
  assert.equal((await books())[0].title,'A secret');
  online=false;
  const logout=await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'logout'}));
  assert.equal(logout.state,'signed-out');assert.equal(logout.revoked,false);
  for(const page of [library,second]){
    await page.getByText('A secret',{exact:true}).first().waitFor({state:'detached'});
    await page.locator('#category-filter .category-trigger').waitFor();
    assert.equal(await page.getByText('A secret',{exact:true}).count(),0);
    assert.equal(await page.locator('[data-view=activity]').isVisible(),false);
  }
  assert.equal((await books()).length,0);
  assert.equal((await send('open-record',{bookId:created.book.id})).ok,false);
  assert.equal((await send('open-record',{accessId:stale,bookId:created.book.id})).ok,false);
  assert.equal((await send('enroll-link',{title:'Guest record',url:'https://example.test/guest'})).ok,true);
  await library.getByText('Guest record',{exact:true}).first().waitFor();
  // Verify the same fixture login helper used by real Edge acceptance can
  // switch identities without racing the library's privacy-driven reload.
  let probe=await context.newPage();await probe.goto(origin+'/src/library.html');
  await probe.locator('#category-filter .category-trigger').waitFor();
  probe=await setFixtureCredential(probe,{user:{id:'B',name:'B',email:'B@test.invalid'},token:'b'.repeat(43),refreshToken:'s'.repeat(43),scope:'device:B',expiresAt:Date.now()+3600000});
  assert.deepEqual(await backend(),{owner:'account:B',indexed:true});
  await probe.close();
  await library.getByText('Guest record',{exact:true}).first().waitFor({state:'detached'});
  assert.equal((await books()).length,0);
  // Account B is offline. Load real scoped records and ensure the first paint
  // can resume from the library even when statistics cannot reach the server.
  const shelves=[
    {id:'reading',name:'未分类'},{id:'books',name:'文学随笔'},{id:'design',name:'设计艺术'},
    {id:'nature',name:'自然科学'},{id:'history',name:'历史人文'},
    {id:'research',name:'DistributedSystemsResearchAndEngineering'}
  ];
  const titles=['山河笔记 I (上卷).pdf','月亮与六便士','设计中的设计','瓦尔登湖','古都','配色手册','自然笔记','乡土中国','历史笔记'];
  const reads=['books','books','design','nature','books','design','nature','history','history'].map((shelfId,index)=>{
    const i=index+1;
    const at=Date.now()-i*3600000,url=apiOrigin+'/reading-'+i+'.pdf';
    const record=createEnrolledBook({url,title:titles[index]},at-60000,shelfId);
    return {...record,lastOpenedAt:at,progress:pageProgress(null,10-i,at),pdfMetadata:{url,pageCount:12}};
  });
  // The newest enrollment has never been read. It belongs at the end of
  // View All, and should not displace a read title on the activity page.
  const unread=createEnrolledBook({url:apiOrigin+'/reading-10.pdf',title:'Added today'},Date.now(),'research');
  await control.evaluate(async ({rows,shelves})=>{
    const {records,storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    await (await records()).replace(rows,{shelves});
    // A varied, local-only reading history exercises all five heatmap levels.
    const {readingDate,activityKey,periodsForDay}=await import(chrome.runtime.getURL('src/reading-activity.mjs'));
    const history={};
    for(let i=0;i<30;i++){
      const date=new Date();date.setDate(date.getDate()-i);
      const minutes=(i*37+45)%83;
      if(!minutes||i%7===4)continue;
      for(const period of periodsForDay(readingDate(date))){
        const row=history[activityKey(period)]??={seconds:0,activeDays:0};
        row.seconds+=60*minutes;row.activeDays++;
      }
    }
    await (await storage()).set(history);
  },{rows:[...reads,unread].reverse(),shelves});
  const home=await context.newPage();
  const desktop={width:1024,height:1280};
  await home.setViewportSize(desktop);
  await home.goto(origin+'/src/library.html');
  const recent=home.locator('#activity-recent');
  await recent.locator('.o-mini').nth(2).waitFor();
  assert.equal(await recent.locator('.o-feature-name').textContent(),titles[0]);
  assert.match(await recent.locator('.o-pages').textContent(),/9 \/ 12.*75%/);
  assert.deepEqual(await recent.locator('.o-book-name').allTextContents(),titles.slice(1,4));
  const shelf=home.locator('#activity-shelves'),stacks=shelf.locator('.shelf-stack');
  await stacks.nth(3).waitFor();
  assert.deepEqual(await stacks.evaluateAll(nodes=>nodes.map(node=>node.dataset.shelf)),['books','design','nature','history']);
  assert.equal(await shelf.locator('[data-shelf=books] .o-cover').count(),3);
  assert.ok(await shelf.evaluate(node=>{
    const before=document.querySelector('#activity-recent').getBoundingClientRect();
    const after=document.querySelector('.activity-overview').getBoundingClientRect();
    const rect=node.getBoundingClientRect();
    return before.bottom<=rect.top&&rect.bottom<=after.top;
  }),'shelves sit between recent reading and the overview');
  await home.locator('[data-period=month][aria-pressed=true]').waitFor();
  const labelsFit=()=>home.locator('.library-tabs .top-tab').evaluateAll(buttons=>buttons.every(button=>{
    const range=document.createRange();range.selectNodeContents(button.lastChild);
    return range.getClientRects().length===1&&button.scrollWidth<=button.clientWidth;
  }));
  assert.ok(await labelsFit(),'English tabs fit the sidebar at 1024px');
  await home.setViewportSize({width:711,height:800});
  // A focus refresh can replace a card between locator resolution and measurement.
  assert.ok(await recent.evaluate(root=>{
    const detail=root.querySelector('.o-mini .o-book-detail');
    const time=detail.firstElementChild,progress=detail.lastElementChild;
    const original=time.textContent;
    time.textContent='365 days ago';
    const fits=time.scrollWidth>time.clientWidth&&progress.textContent.includes('%')&&
      progress.scrollWidth<=progress.clientWidth&&detail.scrollWidth<=detail.clientWidth;
    time.textContent=original;
    return fits;
  }),'a long timestamp shrinks before the reading percentage');
  await home.setViewportSize(desktop);
  assert.ok(await home.locator('.activity-bar[data-nonzero]').count()>20);
  if(process.env.ORNA_UI_SCREENSHOTS){
    await home.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'reading-home-en.png'),animations:'disabled'});
    await home.setViewportSize({width:768,height:900});
    await control.evaluate(()=>chrome.storage.local.set({uiLanguage:'ja'}));
    await home.locator('html[lang=ja] #activity-recent .o-mini').nth(2).waitFor();
    assert.ok(await labelsFit(),'Japanese tabs fit the sidebar at 768px');
    await home.setViewportSize(desktop);
    await control.evaluate(()=>chrome.storage.local.set({uiLanguage:'zh-CN'}));
    await home.locator('html[lang=zh-CN] #activity-recent .o-mini').nth(2).waitFor();
    await home.locator('[data-period=month][aria-pressed=true]').waitFor();
    assert.equal(await home.locator('#activity-all').textContent(),'查看全部');
    for(const colorScheme of ['light','dark']){
      await home.emulateMedia({colorScheme});
      await home.waitForFunction(mode=>document.documentElement.dataset.theme===mode,colorScheme);
      await home.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'reading-home-'+colorScheme+'.png'),animations:'disabled'});
      await home.setViewportSize({width:390,height:960});
      await home.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'reading-home-narrow-'+colorScheme+'.png'),animations:'disabled'});
      await home.setViewportSize(desktop);
    }
    await control.evaluate(()=>chrome.storage.local.remove('uiLanguage'));
    await home.locator('html[lang=en] #activity-recent .o-mini').nth(2).waitFor();
  }
  await home.setViewportSize({width:360,height:800});
  const fits=()=>shelf.evaluate(node=>node.scrollWidth<=node.clientWidth&&document.documentElement.scrollWidth<=window.innerWidth);
  await shelf.locator('.shelf-all').click();
  const research=shelf.locator('[data-shelf=research]');
  assert.equal(await stacks.count(),5);
  await research.scrollIntoViewIfNeeded();
  await research.locator('.o-cover').first().waitFor();
  assert.equal(await research.locator('.o-cover').count(),1,'the lone unread record still has a cover');
  assert.ok(await fits(),'expanded shelves with a long category name fit a narrow window');
  await research.click();
  assert.equal(await shelf.locator('.shelf-books [data-book]').getAttribute('data-book'),unread.id);
  assert.ok(await fits(),'the category title and back button fit a narrow window');
  await shelf.locator('.shelf-breadcrumb button').click();
  assert.equal(await stacks.count(),5);
  await shelf.locator('.shelf-all').click();
  assert.equal(await stacks.count(),4);
  await home.setViewportSize(desktop);
  await home.locator('#activity-settings').click();
  await home.locator('#exit-settings').click();
  await home.locator('#view-activity').waitFor();
  await home.locator('[data-period=year]').click();
  await home.locator('[data-period=year][aria-pressed=true]').waitFor();
  assert.equal(await recent.locator('.o-lead').getAttribute('data-book'),reads[0].id);
  await home.locator('#activity-all').click();
  await home.locator('#view-records .record-row').nth(reads.length).waitFor();
  assert.deepEqual(await home.locator('.record-row .record-title').allTextContents(),[...reads,unread].map(b=>b.title));
  await home.locator('[data-view=activity]').click();
  const resume=async(shortcut,book)=>{
    await shortcut.click();
    const tab=await waitForAsync(control,async ({url,page})=>{
      const current=(await chrome.tabs.query({active:true})).find(t=>t.url===url);
      if(!current)return false;
      const view=await chrome.runtime.sendMessage({namespace:'orna-test-reader',tabId:current.id,fixturePage:true}).catch(()=>null);
      return view?.ready&&view.rendered&&view.tracked&&view.fixturePage===page&&current;
    },{url:book.url,page:book.progress.page});
    await control.evaluate(id=>chrome.tabs.remove(id),tab.id);
    await home.bringToFront();
  };
  await resume(recent.locator('.o-lead'),reads[0]);
  await resume(recent.locator('.o-mini').first(),reads[1]);
  await shelf.locator('[data-shelf=design]').click();
  await resume(shelf.locator('.shelf-books [data-book="'+reads[2].id+'"]'),reads[2]);
  console.log('PASS signed-in activity home: four recent reads, category shelves, full list and resume on the saved PDF page');
  await login('A','a2');
  await home.locator('#activity-recent .o-empty').waitFor();
  assert.equal(await recent.locator('[data-book]').count(),0,'no previous-account titles after re-authentication');
  assert.equal(await shelf.locator('[data-shelf=design], [data-book]').count(),0,'no previous-account shelf or detail after re-authentication');
  await home.close();
  for(const page of [library,second])await page.getByText('A secret',{exact:true}).first().waitFor();
  assert.equal((await books())[0].title,'A secret');
  assert.equal((await send('remove-book',{accessId:stale,bookId:created.book.id})).ok,false);
  assert.equal((await books()).length,1);
  console.log('PASS real browser: offline identity, logout across open tabs, guest/account isolation, stale command rejection, same-account restoration');
  // A is offline at clear time. Both open pages should refresh on reconnect.
  reset={version:1,cleared_at:created.book.firstOpenedAt,clearing:false};
  const fresh=await send('enroll-link',{title:'Offline addition',url:'https://example.test/after-clear'});
  assert.ok(fresh.ok&&fresh.book.firstOpenedAt>reset.cleared_at,JSON.stringify(fresh));
  online=true;
  await waitForAsync(control,async()=>{
    const {send}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const status=await send({namespace:'orna-cloud',type:'sync'});
    return status.state==='disabled';
  },undefined,{timeout:20000,polling:300});
  for(const page of [library,second]){
    await page.getByText('A secret',{exact:true}).first().waitFor({state:'detached',timeout:10000});
    await page.getByText('Offline addition',{exact:true}).first().waitFor({timeout:10000});
  }
  assert.deepEqual((await books()).map(b=>b.id),[fresh.book.id]);
  await library.close();await second.close();
  // Check through the original guest's active lease, never through raw
  // account keys that were removed after migration.
  const signedOut=await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'logout'}));
  assert.equal(signedOut.state,'signed-out');
  assert.deepEqual(await backend(),{owner:'guest',indexed:true});
  const guest=await books();
  assert.equal(guest.length,1);
  assert.equal(guest[0].title,'Guest record');
  console.log('PASS account clear across two open views, with offline enrollment and guest isolation');
  // A fresh identity has no records or cache. Hold both cloud GETs to
  // inspect the initial UI, fail one download, then exercise its retry.
  online=true;mode='orna_cloud';
  coverGate=new Promise(resolve=>releaseCovers=resolve);
  cloudJpeg=Buffer.from(await control.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=32;canvas.height=40;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#8261c5';ctx.fillRect(0,0,32,40);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }),'base64');
  cloudRows=await Promise.all(['Alpha','Beta'].map(async(title,i)=>{
    const payload={kind:'record',source:'online_pdf',url:apiOrigin+'/original/'+title+'.pdf',local_id:null,content_hash:null,title,category_id:null,reading_status:'unread',created_at:1};
    return {key:await libraryKey('C',payload),payload,revision:1,sequence:i+1,mutation_id:crypto.randomUUID(),updated_at:1,pdf_metadata:{page_count:12,cover_id:crypto.randomUUID()}};
  }));
  let coverPage=await context.newPage();await coverPage.goto(origin+'/src/library.html');
  coverPage=await setFixtureCredential(coverPage,{user:{id:'C',name:'C',email:'C@test.invalid'},token:'c'.repeat(43),refreshToken:'r'.repeat(43),scope:'device:C',expiresAt:Date.now()+3600000});
  const row=title=>coverPage.locator('.record-row').filter({hasText:title});
  try{
    for(const title of ['Alpha','Beta']){
      await row(title).locator('.record-cover').getByText('Downloading…',{exact:true}).waitFor({timeout:30000});
      assert.equal(await row(title).getByRole('button',{name:'Generate cover',exact:true}).count(),0);
    }
    const deadline=Date.now()+5000;
    while(coverAttempts<2&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
    assert.equal(coverAttempts,2,'both cloud GETs must be in flight before either completes');
  }finally{releaseCovers();}
  const retry=row('Alpha').getByRole('button',{name:'Retry download',exact:true});
  await retry.waitFor({timeout:15000});await retry.click();
  for(const title of ['Alpha','Beta'])await row(title).locator('.record-cover img').waitFor({timeout:15000});
  assert.equal(coverAttempts,3,'one failed GET is retried exactly once');
  assert.equal(requests.filter(r=>r.path.startsWith('/original/')).length,0,'never fetch original PDF for a known cloud thumbnail');
  await coverPage.reload();
  for(const title of ['Alpha','Beta'])await row(title).locator('.record-cover img').waitFor({timeout:15000});
  assert.equal(coverAttempts,3,'cached cloud covers survive a page reload');
  await coverPage.close();
  console.log('PASS first login: concurrent cloud cover GETs, download-only UI, retry, cached reload, no original PDF read');

  commercial=commercialFixture('D');
  await testCommercialUI({context,control,origin,apiOrigin,fixture:commercial});
}finally{releaseCovers?.();await context?.close();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
