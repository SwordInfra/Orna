// Real Chromium extension test: no mocked extension APIs or PDF.js renderer.
// Only the localhost fixture origin is preauthorized in the temporary manifest.
import { chromium } from 'playwright';
import {waitForAsync} from './browser-wait.mjs';
import {assertPdfUrlLayout} from './browser-pdf-url-layout.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, cp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const root = fileURLToPath(new URL('../', import.meta.url));
function makePdf(scan = false) {
  const content = scan
    ? 'q 480 0 0 600 60 90 cm /Im0 Do Q'
    : '0.15 0.4 0.7 rg 60 160 480 550 re f 1 1 1 rg BT /F1 36 Tf 80 640 Td (Orna cover) Tj ET';
  const image = 'ff000000ff000000ffffa500>';
  const resource = scan ? '/XObject << /Im0 5 0 R >>' : '/Font << /F1 5 0 R >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << ' + resource + ' >> /Contents 4 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    scan
      ? '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ' + image.length + ' >>\nstream\n' + image + '\nendstream'
      : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let doc = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(doc.length);
    doc += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = doc.length;
  doc += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  doc += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(doc);
}

const temp = await mkdtemp(join(tmpdir(), 'weblibrary-cover-browser-'));
const extension = join(temp, 'extension');
const profile = join(temp, 'profile');
const localFile = join(temp, 'scan.pdf');
const normalPdf = makePdf();
const scanPdf = makePdf(true);
const heroPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAACYElEQVR4nO3TQQ0AIBDAsDOEIVzhGA98yJImFbDPZu0DRM33AuCZgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEXyciAALKhrsQAAAAASUVORK5CYII=', 'base64');
let webRequests = 0;
const server = createServer((req, res) => {
  if (req.url.startsWith('/article') || req.url.startsWith('/plain')) {
    webRequests++;
    res.writeHead(200, {'content-type':'text/html'});
    res.end(req.url.startsWith('/article') ? '<title>Article</title><meta property="og:image" content="/hero.png">' : '<title>Plain Article</title>');
    return;
  }
  if (req.url === '/hero.png') {
    res.writeHead(200, {'content-type':'image/png'});
    res.end(heroPng);
    return;
  }
  if (req.url === '/favicon.ico') { res.writeHead(404); res.end(); return; }
  const bytes = req.url.startsWith('/scan') ? scanPdf : normalPdf;
  res.writeHead(200, {'content-type': 'application/pdf', 'content-length': bytes.length});
  res.end(bytes);
});
let context;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// record-entry imports popup.js asynchronously after the schema gate. The
// initial static HTML is visible before its handlers and data are ready.
// Add is usable without ever visiting or building the records panel.
async function waitPopupReady(popup) {
  await popup.locator('#view-add[aria-busy="false"]').waitFor({state:'attached'});
}

// Run in both a toolbar popup (CDP) and a popup-sized extension page.
function categoryMenuLayout() {
  const picker=document.querySelector('#add-category-picker');
  const content=picker.closest('main').getBoundingClientRect();
  const menu=picker.querySelector('.category-popover').getBoundingClientRect();
  const trigger=picker.querySelector('.category-trigger').getBoundingClientRect();
  const submit=document.querySelector('#add-current').getBoundingClientRect();
  const footer=picker.querySelector('.category-footer-action');
  const rect=footer.getBoundingClientRect();
  return {
    visible:menu.height>0&&menu.top>=content.top&&menu.bottom<=content.bottom&&menu.left>=content.left&&menu.right<=content.right,
    above:menu.bottom<=trigger.top&&trigger.bottom<=submit.top,
    clickable:footer.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
  };
}

try {
  await mkdir(extension);
  for (const path of ['src', 'vendor', '_locales', 'manifest.json']) {
    await cp(join(root, path), join(extension, path), {recursive: true});
  }
  await cp(join(root,'test/browser-library-access.mjs'),join(extension,'src/_test-library-access.mjs'));
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions.push('http://127.0.0.1/*');
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(extension, 'src/test.html'), '<!doctype html><title>Extension test</title>');
  await writeFile(localFile, scanPdf);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      ...(process.env.WEBLIBRARY_CHROME ? {executablePath: process.env.WEBLIBRARY_CHROME} : {}),
      headless: true,
      locale: 'en-US',
      colorScheme: 'light',
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout: 15000});
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto('chrome-extension://' + id + '/src/test.html');
    return {id, page};
  }
  let {id, page} = await launch();
  // Fresh install must actually open the welcome tab, without a host grant.
  const welcomeUrl='chrome-extension://'+id+'/src/welcome.html';
  let welcome;
  for(let i=0;i<100&&!welcome;i++){
    welcome=context.pages().find(p=>p.url()===welcomeUrl);
    if(!welcome) await sleep(100);
  }
  assert.ok(welcome,'fresh installation opens a welcome tab');
  assert.deepEqual(await welcome.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'})),{ok:true,version:1});
  assert.equal(await welcome.evaluate(async()=>(await chrome.storage.local.get('ornaDataSchema')).ornaDataSchema),1,'fresh install establishes V1');
  await welcome.waitForFunction(()=>document.documentElement.lang==='en' && !document.querySelector('#welcome-access').disabled);
  assert.equal(await welcome.locator('h1').textContent(),'Welcome to Orna');
  assert.equal(await welcome.evaluate(()=>chrome.permissions.contains({origins:['http://*/*','https://*/*']})),false);
  // Real browser state controls both the button label and its availability.
  const fileAccess=await welcome.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess());
  const files=welcome.locator('#welcome-files');
  await welcome.waitForFunction(allowed=>document.querySelector('#welcome-files').dataset.granted===String(allowed),fileAccess);
  assert.equal(await welcome.locator('#welcome-files-status').isVisible(),false);
  assert.equal(await files.textContent(),fileAccess?'Granted':'Settings');
  assert.equal(await files.isDisabled(),fileAccess);
  if(fileAccess){
    await welcome.waitForFunction(()=>{
      const local=getComputedStyle(document.querySelector('#welcome-files'));
      const online=getComputedStyle(document.querySelector('#welcome-access'));
      return local.backgroundColor===online.backgroundColor && local.borderColor===online.borderColor;
    });
  }else{
    await files.click();
    const guideSettings=await waitForAsync(welcome, async id=>{
      const tabs=await chrome.tabs.query({});
      return tabs.find(t=>(t.url||t.pendingUrl)==='chrome://extensions/?id='+id);
    },id);
    await welcome.evaluate(id=>chrome.tabs.remove(id),guideSettings.id);
  }
  assert.equal(await welcome.locator('#welcome-start').isDisabled(),true);
  const blocked=await context.newPage();
  await blocked.goto('chrome-extension://'+id+'/src/library.html');
  await blocked.waitForURL(welcomeUrl);
  await blocked.close();
  // The rest of this suite intentionally exercises individual missing-permission
  // states. Simulate completion of initial permissions on the isolated profile.
  await page.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false,onboardingPending:true}));
  await welcome.close();
  console.log('PASS fresh install welcome: permission gate and direct library entry blocked');
  // Only the full library consumes the initial walkthrough. Its sample book
  // and practice actions live entirely inside an open shadow root.
  const localePage=await context.newPage();
  const guide=localePage.locator('orna-onboarding dialog[open]');
  await localePage.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(localePage);
  assert.equal(await guide.count(),0);
  await localePage.goto('chrome-extension://'+id+'/src/library.html#settings');
  await localePage.locator('#exit-settings').waitFor();
  assert.equal(await guide.count(),0);
  assert.equal(await localePage.evaluate(async()=>(await chrome.storage.local.get('onboardingPending')).onboardingPending),true);
  await localePage.locator('#exit-settings').click();
  for(const action of ['step2','openAll','read'])await guide.locator('[data-a="'+action+'"]').click();
  assert.equal(await guide.locator('.pnum').textContent(),'12');
  await guide.locator('[data-a=next]').click();
  await guide.waitFor({state:'detached'});
  assert.equal(await localePage.evaluate(async()=>(await chrome.storage.local.get('onboardingPending')).onboardingPending),undefined);
  await localePage.reload();
  await localePage.locator('.guide-replay').waitFor();
  assert.equal(await guide.count(),0);
  await localePage.locator('.guide-replay').click();
  await guide.locator('[data-a=skip]').click();
  await guide.waitFor({state:'detached'});
  console.log('PASS first library visit, simulated reading, reload and manual replay');
  // Real browser defaults, preference persistence, synchronized UI and settings navigation.
  await localePage.waitForFunction(()=>document.documentElement.lang==='en' && Boolean(document.querySelector('#ui-language')));
  assert.equal(await localePage.locator('#cover-authorization-dialog').isVisible(),false);
  await localePage.locator('.empty-state-description').waitFor({state:'visible'});
  await localePage.waitForFunction(()=>document.querySelector('[data-account-entry]').dataset.accountState==='signed-out' &&
    getComputedStyle(document.querySelector('[data-account-entry]')).backgroundColor==='rgb(121, 82, 200)');
  assert.equal(await localePage.locator('.records-page-title').textContent(),'My records');
  assert.equal(await localePage.locator('.empty-state-title').textContent(),'No reading records yet');
  assert.match(await localePage.locator('.empty-state-description').textContent(),/Orna icon/);
  assert.equal(await localePage.locator('.site-header').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
  assert.equal(await localePage.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(239, 237, 242)');
  const emptyLayout=await localePage.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const panel=rect('#view-records'), empty=rect('.empty-state'), nav=rect('.library-tabs');
    return {panelBottom:panel.bottom,viewport:innerHeight,emptyBottom:empty.bottom,
      points:[[Math.round(panel.left+panel.width/2),innerHeight-16],
        [Math.round(nav.left+nav.width/2),innerHeight-16],
        [Math.round(empty.left+20),Math.round(empty.top+20)]]};
  });
  assert.ok(emptyLayout.viewport-emptyLayout.panelBottom>=80,JSON.stringify(emptyLayout));
  assert.ok(emptyLayout.panelBottom>=emptyLayout.emptyBottom && emptyLayout.panelBottom-emptyLayout.emptyBottom<100,JSON.stringify(emptyLayout));
  // Check painted pixels, not only the declared CSS tokens. The screenshot is
  // the same one retained by CI for visual inspection.
  const emptyScreenshot=await localePage.screenshot({scale:'css'});
  if(process.env.ORNA_UI_SCREENSHOTS){
    await mkdir(process.env.ORNA_UI_SCREENSHOTS,{recursive:true});
    await writeFile(join(process.env.ORNA_UI_SCREENSHOTS,'empty-library-light.png'),emptyScreenshot);
  }
  const painted=await localePage.evaluate(async({png,points})=>{
    const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
    return points.map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3));
  },{png:emptyScreenshot.toString('base64'),points:emptyLayout.points});
  assert.deepEqual(painted,[[239,237,242],[239,237,242],[245,243,248]]);
  assert.equal(await localePage.locator('#view-add').count(),0);
  await localePage.locator('.top-tab[data-view="records"]').click();
  // The settings and popup must no longer offer local file export/import.
  await localePage.locator('#open-settings').click();
  assert.equal(await localePage.locator('#view-records').isVisible(),false);
  assert.equal(await localePage.locator('#view-settings').isVisible(),true);
  assert.equal(await localePage.locator('#settings-dialog').evaluate(el=>el.matches(':modal')),false);
  for(const selector of ['#settings-backup','#export-backup','#import-backup','#backup-info-dialog'])assert.equal(await localePage.locator(selector).count(),0);
  // The Settings header now replaces its entry button with My Records.
  // Return through the real navigation before reopening Settings.
  await localePage.locator('#exit-settings').click();
  assert.equal(await localePage.locator('#view-records').isVisible(),true);
  await localePage.locator('#open-settings').click();
  assert.match(await localePage.locator('#ui-language .category-trigger').textContent(),/English/);
  const sibling=await context.newPage();
  await sibling.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(sibling);
  await sibling.waitForFunction(()=>document.documentElement.lang==='en' && Boolean(document.querySelector('#ui-language')));
  await localePage.locator('#ui-language .category-trigger').click();
  await localePage.locator('#ui-language [data-option-id="zh-CN"]').click();
  await localePage.waitForFunction(()=>document.documentElement.lang==='zh-CN' && Boolean(document.querySelector('#ui-language')));
  await sibling.waitForFunction(()=>document.documentElement.lang==='zh-CN' && Boolean(document.querySelector('#ui-language')));
  assert.equal(await sibling.locator('[data-view="add"]').textContent(),'添加记录');
  assert.equal(await localePage.locator('[data-view="add"]').count(),0);
  assert.equal(await localePage.locator('#settings-backup').count(),0);
  assert.equal(await sibling.locator('.settings-backup-link').count(),0);
  await sibling.close();
  await localePage.close();
  console.log('PASS browser default locale, synchronized language switch and settings without backup controls');

  // Normal use never opens an authorization dialog; it remains accessible from Settings.
  const intro=await context.newPage();
  await intro.goto('chrome-extension://'+id+'/src/library.html');
  await intro.locator('#category-filter .category-trigger').waitFor();
  const auth=intro.locator('#cover-authorization-dialog');
  assert.equal(await auth.isVisible(),false);
  await intro.locator('#open-settings').click();
  await intro.locator('[data-cover-authorization]').click();
  await auth.waitFor({state:'visible'});
  assert.ok(await auth.locator('[data-cover-enable]').isVisible());
  await auth.locator('[data-cover-skip]').click();
  await intro.close();
  console.log('PASS manual content access in Settings; no first-use modal');

  const send = (type, fields = {}) => page.evaluate(message => import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send(message)), {namespace:'weblibrary', type, ...fields});
  async function waitReady(bookId) {
    let status;
    for (let i = 0; i < 100; i++) {
      status = await page.evaluate(async id => (await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses')))).coverStatuses?.[id], bookId);
      if (status?.state === 'ready') return;
      if (status?.state === 'error') break;
      await sleep(250);
    }
    assert.fail('Cover did not reach ready: ' + JSON.stringify(status));
  }
  async function verifyCover(bookId) {
    const result = await page.evaluate(async id => {
      const {getCoverBlob}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.cache());
      const blob = await getCoverBlob(id);
      if (!blob) return null;
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let colored = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.min(pixels[i], pixels[i+1], pixels[i+2]) < 180) colored++;
      }
      bitmap.close();
      return {type: blob.type, bytes: blob.size, width: canvas.width, height: canvas.height, colored};
    }, bookId);
    assert.ok(result?.bytes > 100 && result.type === 'image/jpeg');
    assert.ok(result.width > 100 && result.height > 100 && result.colored > 100, JSON.stringify(result));
  }
  const first = await send('enroll-link', {url: origin + '/text.pdf', title: 'Text PDF'});
  assert.equal(first.ok, true, first.error);
  await waitReady(first.book.id);
  await verifyCover(first.book.id);
  assert.equal(await page.evaluate(async id=>(await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses')))).coverStatuses[id].pageCount,first.book.id),1);
  console.log('PASS online PDF: real offscreen renderer, non-blank JPEG and cache');

  // In Chrome's own extension management page grant file URL access as the user can.
  const settings = await context.newPage();
  await settings.goto('chrome://extensions/?id=' + id);
  await settings.evaluate(id => chrome.developerPrivate.updateExtensionConfiguration({extensionId: id, fileAccess: true}), id);
  await settings.close();
  await waitForAsync(page, () => chrome.extension.isAllowedFileSchemeAccess());
  const tab = await context.newPage();
  await tab.goto(pathToFileURL(localFile).href, {waitUntil: 'commit'});
  // A Playwright navigation commit can precede chrome.tabs publishing the
  // committed URL (especially for the browser's built-in PDF viewer).
  // Wait for the real extension-visible tab, not a fixed delay or pending URL.
  const localTab = await waitForAsync(page, async url => {
    const tabs = await chrome.tabs.query({});
    return tabs.find(t => t.url === url && Number.isInteger(t.id)) || false;
  }, pathToFileURL(localFile).href, {timeout: 15000, polling: 50});
  assert.equal(localTab.url, pathToFileURL(localFile).href);
  const local = await send('enroll-current', {tabId: localTab.id});
  assert.equal(local.ok, true, local.error);
  await waitReady(local.book.id);
  await verifyCover(local.book.id);
  console.log('PASS local image-only PDF: original tab URL, file access and non-blank JPEG');

  const article = await send('enroll-link', {url:origin + '/article', title:'Article with image'});
  assert.equal(article.ok,true,article.error);
  await waitReady(article.book.id);
  await verifyCover(article.book.id);
  const plain = await send('enroll-link', {url:origin + '/plain', title:'Plain Article'});
  assert.equal(plain.ok,true,plain.error);
  await waitForAsync(page, id => (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses'))).then(s=>s.coverStatuses?.[id]?.state === 'web-fallback'),plain.book.id);
  const denied = await send('enroll-link', {url:'https://example.invalid/not-authorized',title:'Offline Article'});
  assert.equal(denied.ok,true,denied.error);
  await waitForAsync(page, id => (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses'))).then(s=>s.coverStatuses?.[id]?.state === 'permission-required'),denied.book.id);
  console.log('PASS web cover: authorized image cached; plain and unauthorized pages fall back');
  const requestsBeforeRestart = webRequests;

  // Seed legacy statuses, then restart the actual persistent extension profile.
  const legacyIds = ['legacy-stuck', 'legacy-error', 'legacy-cache-missing'];
  await page.evaluate(async ({origin, legacyIds}) => {
    const {records:fixtureRecords,storage:fixtureStorage,cache:fixtureCache}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const store=(await fixtureRecords());
    const {books,coverStatuses}=await store.list(['coverStatuses']);
    const records = legacyIds.map((id, index) => ({
      ...books[0], id, title: id, url: origin + '/old' + index + '.pdf'
    }));
    await store.replace([...books, ...records, {
      ...books[0], id:'legacy-web', kind:'web', type:'online', title:'Legacy web article', url:origin + '/article-legacy'
    }], {
      coverStatuses: {...coverStatuses,
        [legacyIds[0]]: {state:'rendering'},
        [legacyIds[1]]: {state:'error', error:'old failure'},
        [legacyIds[2]]: {state:'ready'}}
    },books);
    const persisted=await store.get(legacyIds[0]);
    if(persisted?.id!==legacyIds[0])throw Error('Cover recovery fixture was not persisted');
    if((await chrome.storage.local.get('books')).books!==undefined)throw Error('Obsolete array layout');
  }, {origin, legacyIds});
  await context.close();
  context = undefined;
  ({id, page} = await launch());
  assert.equal(context.pages().some(p=>p.url().endsWith('/src/welcome.html')),false,'profile restart never reopens welcome');
  await page.goto('chrome-extension://' + id + '/src/library.html');
  for (const bookId of legacyIds) {
    await waitReady(bookId);
    // A ready-but-missing status is repaired asynchronously by the list.
    const row = page.locator('.record-row').filter({hasText:bookId});
    await row.locator('.record-cover img').waitFor({timeout:25000});
    await verifyCover(bookId);
    // A visible <img> can still be decoding or be replaced by a storage refresh.
    await page.waitForFunction(title=>{
      const row=[...document.querySelectorAll('.record-row')].find(el=>el.textContent.includes(title));
      const img=row?.querySelector('.record-cover img');
      return img?.complete && img.naturalWidth>0;
    },bookId,{timeout:25000});
  }
  assert.deepEqual(await page.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'})),{ok:true,version:1});
  assert.equal(await page.evaluate(async()=>(await chrome.storage.local.get('ornaDataSchema')).ornaDataSchema),1,'current V1 persists across restart');
  const rows = page.locator('.record-row');
  assert.equal(await rows.count(), 9);
  await waitReady('legacy-web');
  await verifyCover('legacy-web');
  await page.locator('.record-row').filter({hasText:'Article with image'}).locator('.record-cover img').waitFor();
  for (const title of ['Plain Article','Offline Article']) {
    const fallback = page.locator('.record-row').filter({hasText:title}).locator('.web-cover-art');
    await fallback.waitFor();
    assert.ok((await fallback.textContent()).includes(title));
  }
  assert.equal(webRequests, requestsBeforeRestart + 1, 'only the legacy uncached web record is downloaded on restart');
  await page.locator('.record-row').filter({hasText:'Text PDF'}).locator('.record-cover img').waitFor();
  const pdfRow=page.locator('.record-row').filter({hasText:'Text PDF'});
  await pdfRow.evaluate(async row=>{
    const {books}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list());
    const book=books.find(b=>b.title==='Text PDF');
    await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.replace(books.map(b=>b.id===book.id?{...b,progress:{version:2,page:1,updatedAt:Date.now()}}:b)));
  });
  // An unread PDF now already has a progress track at zero. Wait for the
  // actual persisted reading observation and a visible, settled row.
  const recordGeometry=await (await page.waitForFunction(()=>{
    const row=[...document.querySelectorAll('.record-row')].find(el=>el.textContent.includes('Text PDF'));
    if(row?.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')!=='100'||!row.getBoundingClientRect().height)return false;
    const box=selector=>row.querySelector(selector).getBoundingClientRect();
    const title=box('.record-name'),progress=box('.reading-top'),bar=box('.record-progress-track'),url=box('.record-descriptor'),stats=box('.reading-bottom');
    const buttons=[...row.querySelectorAll('.record-actions > *')].map(n=>n.getBoundingClientRect());
    return {ordered:title.bottom<=url.top&&progress.bottom<=bar.top&&bar.bottom<=stats.top&&url.right<=progress.left,
      coverHeight:box('.record-cover').height,aligned:buttons.every(b=>Math.abs(b.top-buttons[0].top)<2),widths:buttons.map(b=>b.width)};
  })).jsonValue();
  assert.ok(recordGeometry.ordered,JSON.stringify(recordGeometry));
  assert.ok(recordGeometry.coverHeight>=76,JSON.stringify(recordGeometry));
  assert.ok(recordGeometry.aligned,JSON.stringify(recordGeometry));
  assert.equal(await pdfRow.locator('[role=progressbar]').getAttribute('aria-valuenow'),'100');
  // Direct copy never copies the abbreviated address. The browser fixture
  // observes the clipboard API call without changing the host clipboard.
  const originalSource=await pdfRow.locator('.file-origin').getAttribute('title');
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__recordCopied=value;}}});
  });
  await pdfRow.locator('.record-copy').click();
  await page.waitForFunction(expected=>window.__recordCopied===expected,originalSource);
  assert.notEqual(await pdfRow.locator('.file-origin').textContent(),originalSource);
  await pdfRow.locator('.record-category-line .category-trigger').click();
  await pdfRow.locator('.record-category-line .category-popover').waitFor();
  await pdfRow.locator('.record-category-line .category-trigger').click();
  assert.equal(await pdfRow.locator('.record-category-line .category-popover').isVisible(),false);

  const shots=process.env.ORNA_UI_SCREENSHOTS;
  if(shots){await mkdir(shots,{recursive:true});await pdfRow.screenshot({path:join(shots,'record-row.png')});}
  await pdfRow.locator('.record-status-menu summary').click();
  await pdfRow.locator('.record-status-menu .reading-menu-panel').waitFor();
  if(shots)await pdfRow.locator('.record-status-menu .reading-menu-panel').screenshot({path:join(shots,'reading-status.png')});
  assert.equal(await pdfRow.locator('.record-status-menu .menu-action-icon').count(),3);
  assert.equal(await pdfRow.locator('.record-status-menu .selected .menu-check').count(),1);
  await pdfRow.locator('.record-status-menu summary').click();
  await pdfRow.locator('.record-more-menu summary').click();
  assert.ok(await pdfRow.locator('[data-move-category] svg').isVisible());
  assert.ok(await pdfRow.locator('.danger svg').isVisible());
  assert.equal(await pdfRow.locator('.record-category-line .category-popover').isVisible(),false);
  assert.ok((await pdfRow.locator('.record-more-menu .reading-menu-panel').boundingBox()).width<=170);
  if(shots)await pdfRow.locator('.record-more-menu .reading-menu-panel').screenshot({path:join(shots,'more-actions.png')});
  await pdfRow.locator('.record-more-menu summary').click();
  // Use the same persisted PDF in both actual views (not a mocked page count).
  await page.locator('[data-record-view=grid]').click();
  const pdfCard=page.locator('.record-card').filter({hasText:'Text PDF'});
  await pdfCard.locator('.record-cover img').waitFor();
  assert.equal(await pdfCard.locator('[role=progressbar]').getAttribute('aria-valuenow'),'100');
  assert.equal(await pdfCard.locator('.pdf-reading-progress').textContent(),'第 1 / 1 页');
  assert.equal(await pdfCard.locator('.record-progress-percent').textContent(),'100%');
  assert.equal(await pdfCard.locator('.file-origin').getAttribute('title'),originalSource);
  assert.ok(await pdfCard.evaluate(card=>{
    const box=selector=>card.querySelector(selector).getBoundingClientRect();
    const category=box('.record-category-line'),source=box('.record-descriptor'),reading=box('.reading-top'),bar=box('.record-progress-track'),bottom=box('.reading-bottom'),copy=box('.record-copy'),bounds=card.getBoundingClientRect();
    return category.bottom<=source.top && source.bottom<=reading.top && reading.bottom<=bar.top && bar.bottom<=bottom.top && copy.right<=bounds.right && bottom.bottom<=bounds.bottom;
  }));
  await page.mouse.move(0,0);
  if(shots){
    await pdfCard.screenshot({path:join(shots,'pdf-record-card-light.png')});
    await page.screenshot({path:join(shots,'mixed-record-cards-light.png')});
  }
  await page.evaluate(()=>{window.__recordCopied=null;});
  await pdfCard.locator('.record-copy').click();
  await page.waitForFunction(expected=>window.__recordCopied===expected,originalSource);
  await pdfCard.locator('.record-more-menu summary').click();
  await pdfCard.locator('[data-menu-action=details]').click();
  const pdfDetails=page.locator('#record-details-dialog');
  await pdfDetails.waitFor();
  assert.equal(await pdfDetails.locator('.record-full-address code').textContent(),originalSource);
  if(shots)await pdfDetails.screenshot({path:join(shots,'pdf-record-details-light.png')});
  await pdfDetails.locator('.about-close').click();
  await page.locator('[data-record-view=list]').click();
  await pdfRow.waitFor();
  console.log('PASS approved record layout: ordered metadata, real progress, aligned actions and menu icons');

  console.log('PASS persistent profile: legacy stuck/error/missing cache recovered; existing records preserved and UI displays covers');
  // Exercise the actual full-page and popup status menus and combined filtering.
  const articleRow = page.locator('.record-row').filter({hasText:'Article with image'});
  // Only the status views are chips; the category uses the shared dropdown.
  assert.equal(await page.locator('#category-filters').count(),0);
  assert.equal(await page.locator('#source-filter').isVisible(),false);
  const category = await send('create-category',{name:'AI'});
  assert.equal(category.ok,true);
  assert.equal((await send('move-book',{bookId:article.book.id,shelfId:category.category.id})).ok,true);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'AI'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===1);
  await articleRow.waitFor();
  assert.equal(await rows.count(),1);
  assert.equal(await page.locator('#category-context-name').textContent(),'AI');
  assert.ok(await page.locator('#source-filter').isVisible());
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'全部类别'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===9);

  await articleRow.locator('.record-status-menu summary').click();
  await articleRow.locator('[data-reading-status="finished"]').click();
  await waitForAsync(page, id => import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(s=>s.books.some(b=>b.id===id && b.readingStatus==='finished')),article.book.id);
  await page.locator('[data-reading-view="finished"]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===1);
  await articleRow.waitFor();
  assert.equal(await rows.count(),1);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'未分类'}).click();
  await page.locator('.empty-state').waitFor();
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'AI'}).click();
  await articleRow.waitFor();
  await page.locator('#search').fill('no matching article');
  await page.locator('.empty-state').waitFor();
  assert.equal(await rows.count(),0);
  await page.locator('#search').fill('');
  await articleRow.waitFor();
  await page.locator('#source-filter .category-trigger').click();
  await page.locator('#source-filter .category-option').filter({hasText:'在线 PDF'}).click();
  await page.locator('.empty-state').waitFor();
  assert.equal(await rows.count(),0);
  await page.locator('#source-filter .category-trigger').click();
  await page.locator('#source-filter .category-option').filter({hasText:'网页'}).click();
  await articleRow.waitFor();
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + id + '/src/popup.html');
  await waitPopupReady(popup);
  await popup.locator('[data-view="records"]').click();
  await popup.locator('#view-records').waitFor({state:'visible'});
  await popup.locator('[data-reading-view="finished"]').click();
  const popupRow = popup.locator('.compact-record').filter({hasText:'Article with image'});
  await popupRow.waitFor();
  await popupRow.locator('.record-status-menu summary').click();
  await popupRow.locator('[data-reading-status="reading"]').click();
  await popup.locator('.compact-record').waitFor({state:'detached'});
  await popup.locator('[data-reading-view="reading"]').click();
  await popupRow.waitFor();
  assert.equal(await popupRow.locator('.reading-state').textContent(),'阅读中');
  await popup.close();
  await page.locator('.empty-state').waitFor();
  console.log('PASS reading views: status persisted and shared between popup/full page; search and type filters compose');
  // Seed a multi-page mixed-category library, keeping all prior records.
  await page.evaluate(async ({categoryId}) => {
    const {books,coverStatuses={}} = await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['coverStatuses']));
    const base = Date.now()+100000;
    const seed = Array.from({length:22},(_,i)=>({
      id:'paging-'+i,kind:'web',type:'online',tracked:true,title:'Paging article '+String(i).padStart(2,'0'),
      url:'https://example.invalid/paging-'+i,shelfId:i%2?categoryId:'reading',
      firstOpenedAt:base+i,lastOpenedAt:base+i,readSeconds:i%2?300:0,openCount:1
    }));
    for (const b of seed) coverStatuses[b.id]={state:'web-fallback'};
    await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.replace([...books,...seed],{coverStatuses}));
  },{categoryId:category.category.id});
  await page.locator('[data-reading-view="all"]').click();
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'全部类别'}).click();
  await page.locator('#source-filter').waitFor({state:'hidden'});
  assert.equal(await page.locator('#source-filter').isVisible(),false);
  await page.locator('#search').fill('Paging article');
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===10 && document.querySelector('.pagination-info')?.textContent.includes('共 22 条'));
  assert.equal(await page.locator('#records .record-rows').count(),1);
  assert.equal(await page.locator('.group-header').count(),0);
  const firstTitles=await rows.locator('.record-title').allTextContents();
  assert.deepEqual(firstTitles,Array.from({length:10},(_,i)=>'Paging article '+String(21-i).padStart(2,'0')));
  // A long library has a single scrolling record region. Every control
  // stays at the exact same viewport coordinate while the user wheels.
  const originalViewport=page.viewportSize();
  await page.setViewportSize({width:1600,height:720});
  // Exercise the actual full-library card view with the same record data.
  await page.locator('[data-record-view=grid]').click();
  const cards=page.locator('.record-card');
  await page.waitForFunction(()=>document.querySelectorAll('.record-card').length===22);
  assert.deepEqual(await cards.locator('.record-title').allTextContents(),Array.from({length:22},(_,i)=>'Paging article '+String(21-i).padStart(2,'0')));
  assert.match(await page.locator('.pagination-info').textContent(),/显示 1–22 条，共 22 条/);
  const assertCardColumns=async(expected)=>{
    const columns=await page.locator('.record-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert.equal(columns,expected);
    const layout=await cards.evaluateAll(nodes=>nodes.map(n=>({y:n.getBoundingClientRect().top,w:n.getBoundingClientRect().width})));
    assert.ok(layout.slice(0,expected).every(c=>Math.abs(c.y-layout[0].y)<1&&Math.abs(c.w-layout[0].w)<1));
    assert.ok(layout[expected].y>layout[0].y);
  };
  const assertCardMoreIcons=async()=>{
    const geometry=await cards.evaluateAll(nodes=>nodes.map(card=>{
      const trigger=card.querySelector('.record-more-menu > summary');
      const icon=trigger.querySelector('.card-more-icon');
      const b=trigger.getBoundingClientRect(),i=icon.getBoundingClientRect(),c=card.getBoundingClientRect();
      return {buttonWidth:b.width,buttonHeight:b.height,iconWidth:i.width,iconHeight:i.height,
        centered:Math.abs((b.left+b.right)-(i.left+i.right))<1&&Math.abs((b.top+b.bottom)-(i.top+i.bottom))<1,
        contained:i.left>b.left&&i.right<b.right&&i.top>b.top&&i.bottom<b.bottom&&b.right<c.right};
    }));
    for(const box of geometry)assert.deepEqual(box,{buttonWidth:22,buttonHeight:22,iconWidth:14,iconHeight:14,centered:true,contained:true});
  };
  await assertCardColumns(4);
  assert.ok(await cards.evaluateAll(nodes=>nodes.every(card=>{
    const box=selector=>card.querySelector(selector).getBoundingClientRect();
    const name=box('.record-name'),category=box('.record-category-line'),source=box('.record-descriptor'),reading=box('.record-reading');
    const copy=box('.record-copy'),bounds=card.getBoundingClientRect();
    return category.top>=name.top && category.bottom<=source.top && source.bottom<=reading.top && copy.right<=bounds.right;
  })));

  await assertCardMoreIcons();
  await page.setViewportSize({width:790,height:720});
  await assertCardColumns(2);
  await assertCardMoreIcons();
  await page.setViewportSize({width:1600,height:720});
  const card=cards.first();
  await card.locator('.record-more-menu summary').click();
  const grouped=card.locator('.card-action-panel');
  assert.equal(await grouped.locator('.reading-menu-header').count(),0);
  assert.equal(await grouped.locator('[data-menu-action=rename]').count(),0);
  assert.equal(await grouped.locator('.card-menu-status-group').count(),0);
  assert.ok(await grouped.locator('[data-menu-action=copy]').isVisible());
  assert.equal(await card.locator('.record-status-menu [data-reading-status]').count(),3);
  await card.locator('[data-menu-action=details]').click();
  const details=page.locator('#record-details-dialog');
  await details.waitFor();
  assert.match(await details.textContent(),/Paging article 21.*example\.invalid\/paging-21/s);
  await details.locator('.about-close').click();
  const pencil=card.locator('.title-edit-button');
  assert.equal(await pencil.isVisible(),true);
  await pencil.click();
  await card.locator('.inline-title-input').waitFor();
  await card.locator('.inline-title-input').press('Escape');
  assert.equal(await pencil.isVisible(),true);
  await page.locator('#search').fill('');
  await page.waitForFunction(()=>document.querySelectorAll('.record-card').length===24);
  await page.locator('[data-page="2"]').click();
  await page.locator('.pagination-info').filter({hasText:'显示 25–'}).waitFor();
  assert.match(await page.locator('.pagination-info').textContent(),/显示 25–/);
  const reopened=await context.newPage();
  await reopened.goto('chrome-extension://'+id+'/src/library.html');
  await reopened.locator('.record-card').first().waitFor();
  assert.equal(await reopened.locator('[data-record-view=grid]').getAttribute('aria-pressed'),'true');
  await reopened.close();
  await page.locator('#search').fill('Paging article');
  await page.locator('[data-record-view=list]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===10);
  assert.equal(await page.locator('[data-record-view=list]').getAttribute('aria-pressed'),'true');
  console.log('PASS card view: four columns, responsive grid, shared filters, 24 per page, menu, details and persisted preference');
  const centeredLayout=()=>page.evaluate(()=>{
    const main=document.querySelector('.library-main').getBoundingClientRect();
    const nav=document.querySelector('.library-tabs:not([hidden]),#settings-nav:not([hidden])').getBoundingClientRect();
    const visible=[...document.querySelectorAll('.library-main > .tab-view')].find(el=>!el.hidden).getBoundingClientRect();
    const brand=document.querySelector('.site-header .brand').getBoundingClientRect();
    return {width:main.width,left:main.left,right:document.documentElement.clientWidth-main.right,navLeft:nav.left,contentRight:visible.right,mainRight:main.right,brandLeft:brand.left};
  });
  const assertCentered=async()=>{
    const centered=await centeredLayout();
    assert.equal(centered.width,1180);
    assert.ok(centered.left>=190,JSON.stringify(centered));
    assert.ok(Math.abs(centered.left-centered.right)<1,JSON.stringify(centered));
    assert.equal(centered.navLeft,centered.left);
    assert.equal(centered.brandLeft,centered.left);
    assert.equal(centered.contentRight,centered.mainRight);
  };
  await assertCentered();
  const cardGeometry=selector=>page.locator(selector).evaluate(el=>{
    const card=el.getBoundingClientRect();
    const nav=document.querySelector('.library-tabs .top-tab:not([hidden])').getBoundingClientRect();
    return {left:card.left,right:card.right,top:card.top,navTop:nav.top};
  });
  for(const width of [1600,1024,760,600,420]){
    await page.setViewportSize({width,height:720});
    await page.locator('[data-view="records"]').click();
    const records=await cardGeometry('#view-records');
    assert.equal(await page.locator('#view-add').count(),0);
    if(width>650)assert.equal(records.navTop,records.top);
  }
  await page.setViewportSize({width:1600,height:720});
  await assertCentered();
  await page.locator('#open-settings').click();
  await assertCentered();
  assert.equal(await page.locator('.library-tabs').isVisible(),false);
  assert.equal(await page.locator('#settings-nav').isVisible(),true);
  assert.equal(await page.locator('.site-header #exit-settings').isVisible(),true);
  assert.equal(await page.locator('#open-settings').isVisible(),false);
  assert.equal(await page.locator('[data-account-entry]').isVisible(),false);
  const consoleLink=page.locator('#settings-cloud-manage');
  assert.equal(await consoleLink.getAttribute('href'),'https://swordlab.dev/console/orna/');
  assert.equal(await consoleLink.getAttribute('target'),'_blank');
  assert.match(await consoleLink.textContent(),/Console/);
  assert.deepEqual(await page.locator('#settings-dialog > .settings-card').evaluateAll(cards=>cards.map(card=>card.id)),
    ['settings-general','settings-appearance','settings-permissions','settings-cloud','settings-about']);
  // A short viewport guarantees that every anchor is exercised in a real scroller.
  await page.setViewportSize({width:1600,height:480});
  const navBounds=await page.locator('#settings-nav').boundingBox();
  const activeSetting=()=>page.locator('#settings-nav [aria-current="location"]').getAttribute('data-settings-section');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('[data-settings-section="cloud"]').click();
  assert.equal(await activeSetting(),'cloud');
  await page.waitForFunction(()=>{
    const scroller=document.querySelector('#view-settings');
    const card=document.querySelector('#settings-cloud').getBoundingClientRect();
    const viewport=scroller.getBoundingClientRect();
    return scroller.scrollTop>0&&card.bottom>viewport.top&&card.top<viewport.bottom;
  });
  await page.locator('[data-settings-section="about"]').click();
  assert.equal(await activeSetting(),'about');
  await page.waitForFunction(()=>{const el=document.querySelector('#view-settings');return el.scrollTop>=el.scrollHeight-el.clientHeight-1;});
  const pane=await page.locator('#view-settings').boundingBox();
  await page.mouse.move(pane.x+pane.width/2,pane.y+pane.height/2);
  await page.mouse.wheel(0,-10000);
  await page.waitForFunction(()=>document.querySelector('#view-settings').scrollTop===0&&document.querySelector('#settings-nav [aria-current="location"]')?.dataset.settingsSection==='general');
  await page.mouse.wheel(0,10000);
  await page.waitForFunction(()=>document.querySelector('#settings-nav [aria-current="location"]')?.dataset.settingsSection==='about');
  assert.deepEqual(await page.locator('#settings-nav').boundingBox(),navBounds);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.locator('#exit-settings').click();
  assert.equal(await page.locator('#view-records').isVisible(),true);
  assert.equal(await page.locator('#exit-settings').isVisible(),false);
  assert.equal(await page.locator('#settings-nav').isVisible(),false);
  await page.locator('[data-view="records"]').click();
  await page.setViewportSize({width:1280,height:720});
  const headerRects=()=>page.evaluate(()=>Object.fromEntries(
    ['.site-header','.library-tabs','.records-page-title','#reading-views','#category-filter','#search'].map(selector=>{
      const r=document.querySelector(selector).getBoundingClientRect();
      return [selector,[r.top,r.bottom,r.left,r.right]];
    })));
  const scroller=page.locator('#records-scroll');
  const headerBefore=await headerRects();
  const layout=await page.evaluate(()=>{
    const nav=document.querySelector('.library-tabs').getBoundingClientRect();
    const content=document.querySelector('#view-records').getBoundingClientRect();
    const title=document.querySelector('.records-page-title').getBoundingClientRect();
    const filter=document.querySelector('#reading-views').getBoundingClientRect();
    const tabs=[...document.querySelectorAll('.library-tabs .top-tab:not([hidden])')].map(el=>el.getBoundingClientRect());
    return {sidebar:nav.right<=content.left, guestTab:tabs.length===1&&tabs[0].width>0&&tabs[0].height>0&&tabs[0].left>=nav.left&&tabs[0].right<=nav.right, titleHeight:title.height, topGap:title.top-content.top, filterGap:filter.top-title.bottom};
  });
  assert.equal(layout.sidebar,true);
  assert.equal(layout.guestTab,true);
  assert.ok(layout.titleHeight>0 && layout.topGap>=0 && layout.topGap<32,JSON.stringify(layout));
  assert.ok(layout.filterGap>=0 && layout.filterGap<=16,JSON.stringify(layout));
  // Guest has no Reading Activity entry; layout and record scrolling remain usable.
  assert.equal(await page.locator('[data-view="activity"]').isVisible(),false);
  assert.equal(await page.locator('#view-activity').isVisible(),false);
  assert.deepEqual(await page.locator('.library-tabs .top-tab:visible').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.view)),['records']);
  assert.deepEqual(await headerRects(),headerBefore);
  const scrollBounds=await scroller.boundingBox();
  assert.ok(scrollBounds.height>180);
  await page.mouse.move(scrollBounds.x+scrollBounds.width/2,scrollBounds.y+60);
  await page.mouse.wheel(0,10000);
  await page.waitForFunction(()=>{const el=document.querySelector('#records-scroll');return el.scrollTop>0 && el.scrollTop>=el.scrollHeight-el.clientHeight-2;});
  assert.deepEqual(await headerRects(),headerBefore);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  const recordScroll=await scroller.evaluate(el=>el.scrollTop);
  await page.locator('#open-settings').click();
  await page.locator('#exit-settings').click();
  assert.equal(await scroller.evaluate(el=>el.scrollTop),recordScroll);
  // The last row's dropdown is not clipped by the list or viewport.
  const last=rows.last();
  await last.locator('.record-more-menu summary').click();
  await last.locator('[data-move-category]').click();
  const rowMenu=last.locator('.category-popover');
  await rowMenu.waitFor();
  const panel=await rowMenu.boundingBox();
  assert.ok(panel.y>=0 && panel.y+panel.height<=720);
  await rowMenu.getByRole('option').first().click();
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'AI'}).click();
  await page.locator('#source-filter').waitFor();
  assert.equal(await scroller.evaluate(el=>el.scrollTop),0);
  assert.ok(await page.locator('#source-filter').isVisible());
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'全部类别'}).click();
  await page.locator('#source-filter').waitFor({state:'hidden'});
  await page.locator('[data-page-action="next"]').click();
  await page.locator('[aria-current=page]').filter({hasText:'2'}).waitFor();
  assert.equal(await page.locator('[aria-current="page"]').textContent(),'2');
  assert.equal(await scroller.evaluate(el=>el.scrollTop),0);
  assert.deepEqual(await headerRects(),headerBefore);
  const statusBefore=await page.locator('#records-status').textContent();
  await page.locator('#open-settings').click();
  assert.equal(await page.locator('#settings-backup,#export-backup,#import-backup,#export-error').count(),0);
  assert.equal(await page.locator('#records-status').textContent(),statusBefore);
  await page.locator('#exit-settings').click();
  if(originalViewport) await page.setViewportSize(originalViewport);
  console.log('PASS pinned library controls, independent scroll, row dropdown, pagination and settings');
  assert.equal(await rows.locator('.record-title').first().textContent(),'Paging article 11');
  await page.locator('[data-page="3"]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===2);
  assert.equal(await rows.count(),2);
  await page.evaluate(async () => {
    const {books}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list());
    await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.replace(books.filter(b=>!['paging-0','paging-1'].includes(b.id))));
  });
  await page.waitForFunction(()=>document.querySelector('[aria-current="page"]')?.textContent==='2' && document.querySelectorAll('.record-row').length===10);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'AI'}).click();
  await page.locator('.pagination-info').filter({hasText:'共 10 条'}).waitFor();
  assert.equal(await rows.count(),10);
  assert.match(await page.locator('.pagination-info').textContent(),/显示 1–10 条，共 10 条/);
  assert.equal(await page.locator('[data-page-action="next"]').count(),0);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'全部类别'}).click();
  await page.locator('[data-page-action="next"]').click();
  await page.locator('[aria-current=page]').filter({hasText:'2'}).waitFor();
  await page.locator('#search').fill('Paging article 21');
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length===1);
  assert.match(await page.locator('.pagination-info').textContent(),/显示 1–1 条，共 1 条/);
  console.log('PASS flat pagination: global sort, mixed categories, 10 per page, filter reset, clamping after removal');
  // Compact add form: real extension page, actual tab metadata and durable background writes.
  const currentTab = await context.newPage();
  await currentTab.goto(origin + '/plain-current');
  const addPopup = await context.newPage();
  await addPopup.goto('chrome-extension://' + id + '/src/popup.html');
  await currentTab.bringToFront();
  await waitForAsync(page, async url => {
    const [active] = await chrome.tabs.query({active:true,currentWindow:true});
    return active?.url === url && active.title === 'Plain Article';
  }, origin + '/plain-current', {timeout: 15000, polling: 50});
  await addPopup.reload();
  await addPopup.locator('#current-title').filter({hasText:'Plain Article'}).waitFor({timeout:10000});
  assert.equal(await addPopup.locator('#link-fields').isVisible(),false);
  assert.equal(await addPopup.locator('#view-add .primary').count(),1);
  assert.equal(await addPopup.locator('#add-category-picker .category-trigger #category-label').textContent(),'分类书架');
  assert.equal(await addPopup.locator('header #open-about').count(),0);
  assert.equal(await addPopup.locator('#current-kind').innerText(),'网页');
  assert.equal(await addPopup.locator('#current-source').innerText(),new URL(origin).hostname);
  assert.match(await addPopup.locator('#current-file').evaluate(el=>getComputedStyle(el,'::before').backgroundImage),/activity-landscape\.webp/);
  assert.equal(await addPopup.locator('#add-current').textContent(),'添加到书架');
  const currentTitle=addPopup.locator('#current-title-input');
  await addPopup.locator('#current-title').click();
  assert.equal(await currentTitle.inputValue(),'Plain Article');
  await currentTitle.fill('Canceled');
  await currentTitle.press('Escape');
  assert.equal(await addPopup.locator('#current-title').textContent(),'Plain Article');
  await addPopup.locator('#edit-current-title').click();
  await currentTitle.fill('  My article  ');
  await currentTitle.press('Enter');
  assert.equal(await addPopup.locator('#current-title').textContent(),'My article');
  assert.equal(await addPopup.locator('#add-current').isEnabled(),true);
  await addPopup.locator('#add-mode-toggle').click();
  assert.equal(await addPopup.locator('#current-file').isVisible(),false);
  await addPopup.locator('#online-url').fill(origin + '/suffixless-pdf');
  const linkTitle=addPopup.locator('#link-title');
  await linkTitle.fill('My other link');
  assert.equal(await addPopup.locator('#link-kind').count(),0);
  await addPopup.locator('#add-mode-toggle').click();
  assert.equal(await addPopup.locator('#current-title').textContent(),'My article');
  await addPopup.locator('#add-current').click();
  await waitForAsync(addPopup, url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(s=>s.books.some(b=>b.url===url && b.kind==='web')),origin+'/plain-current');
  await addPopup.locator('#add-current:disabled').filter({hasText:'已添加到书架'}).waitFor();
  await addPopup.locator('#add-category-picker .category-trigger').click();
  await addPopup.locator('#add-category-picker [data-option-id="'+category.category.id+'"]').click();
  await addPopup.locator('#add-current').filter({hasText:'移动到所选分类'}).click();
  await addPopup.locator('#add-current:disabled').filter({hasText:'已添加到书架'}).waitFor();
  await waitForAsync(addPopup,async ({url,shelfId})=>{
    const {books}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list());
    const matches=books.filter(b=>b.url===url);
    return matches.length===1&&matches[0].shelfId===shelfId&&matches[0].title==='My article';
  },{url:origin+'/plain-current',shelfId:category.category.id});
  assert.equal(await addPopup.locator('#edit-current-title').isDisabled(),true);
  await addPopup.locator('#add-mode-toggle').click();
  assert.equal(await addPopup.locator('#online-url').inputValue(),origin+'/suffixless-pdf');
  assert.equal(await linkTitle.inputValue(),'My other link');
  assert.equal(await addPopup.locator('#link-kind').count(),0);
  await addPopup.locator('#add-category-picker .category-trigger').click();
  await addPopup.locator('#add-category-picker .category-footer-action[data-option-id="__new_category__"]').click();
  await addPopup.locator('#new-category-name').fill('Compact popup test');
  await addPopup.locator('#confirm-category').click();
  await addPopup.locator('#add-category-picker .category-trigger').filter({hasText:'Compact popup test'}).waitFor();
  const pending=await addPopup.evaluate(async url=>{
    const {books,shelves}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves']));
    return {added:books.some(b=>b.url===url),created:shelves.some(c=>c.name==='Compact popup test')};
  },origin+'/suffixless-pdf');
  assert.deepEqual(pending,{added:false,created:false});
  assert.equal(await linkTitle.inputValue(),'My other link');
  await addPopup.locator('#add-current').click();
  await waitForAsync(addPopup, url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves'])).then(s=>{
    const cat=s.shelves.find(c=>c.name==='Compact popup test');
    return cat && s.books.some(b=>b.url===url && b.kind==='web' && b.shelfId===cat.id && b.title==='My other link');
  }),origin+'/suffixless-pdf');
  await addPopup.locator('#add-current:disabled').filter({hasText:'已添加到书架'}).waitFor();
  await addPopup.locator('#add-mode-toggle').click();
  assert.equal(await addPopup.locator('#link-fields').isVisible(),false);
  await addPopup.close();
  await currentTab.close();
  console.log('PASS compact add popup: one target, move without duplication, mode switch, automatic URL type and atomic category enrollment');
  // The full-page add view has only online links and local PDF modes.
  const tabA=await context.newPage();
  await tabA.goto(origin+'/plain-full-a');
  await tabA.evaluate(()=>{document.title='Full add test A';});
  const tabAId=await waitForAsync(page,async url=>(await chrome.tabs.query({})).find(t=>t.url===url&&t.title==='Full add test A')?.id,origin+'/plain-full-a');
  // Seed a named record through the retained current-tab enrollment for rename tests.
  await page.evaluate(async ({tabId,url,shelfId})=>{
    const result=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'enroll-current',tabId,expectedUrl:url,shelfId}));
    if(!result.ok) throw new Error(result.error);
  },{tabId:tabAId,url:origin+'/plain-full-a',shelfId:category.category.id});
  await page.bringToFront();
  assert.equal(await page.locator('#view-add').count(),0);
  const linkPopup=await context.newPage();
  await linkPopup.goto('chrome-extension://'+id+'/src/popup.html');
  await linkPopup.locator('#add-mode-toggle').click();
  const linkTrigger=linkPopup.locator('#add-category-picker .category-trigger');
  const linkInput=linkPopup.locator('#online-url');
  const linkSubmit=linkPopup.locator('#add-current');
  assert.equal(await linkSubmit.textContent(),'添加链接');
  await linkTrigger.click();
  await linkPopup.locator('#add-category-picker [data-option-id="'+category.category.id+'"]').click();
  assert.equal(await linkSubmit.isDisabled(),true);
  await linkInput.fill('invalid');
  assert.equal(await linkSubmit.isDisabled(),true);
  await linkInput.fill(origin+'/full-link.PDF?token=1');
  await linkPopup.locator('#link-title').fill('Discard when changing URL');
  await linkInput.fill(origin+'/plain-replacement');
  assert.equal(await linkPopup.locator('#link-title').inputValue(),new URL(origin).hostname+'/plain-replacement');
  await linkInput.fill(origin+'/full-link.PDF?token=1');
  await linkPopup.locator('#link-title').fill('  ');
  await linkSubmit.click();
  await linkSubmit.filter({hasText:'已添加'}).waitFor();
  assert.equal(await linkSubmit.isDisabled(),true);
  assert.equal(await linkInput.inputValue(),origin+'/full-link.PDF?token=1');
  await waitForAsync(page,async ({url,shelfId})=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.some(b=>b.url===url&&b.kind==='pdf'&&b.shelfId===shelfId),{url:origin+'/full-link.PDF?token=1',shelfId:category.category.id});
  await linkInput.fill(origin+'/plain-consecutive-link');
  await linkInput.press('Enter');
  await linkSubmit.filter({hasText:'已添加'}).waitFor();
  await waitForAsync(page,async ({url,shelfId})=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.some(b=>b.url===url&&b.kind==='web'&&b.shelfId===shelfId),{url:origin+'/plain-consecutive-link',shelfId:category.category.id});
  await linkTrigger.click();
  await linkPopup.locator('#add-category-picker .category-footer-action[data-option-id="__new_category__"]').click();
  await linkPopup.locator('#new-category-name').fill('Link form category');
  await linkPopup.locator('#confirm-category').click();
  await linkTrigger.filter({hasText:'Link form category'}).waitFor();
  await linkInput.fill(origin+'/plain-new-link-category');
  await linkSubmit.click();
  await linkSubmit.filter({hasText:'已添加'}).waitFor();
  await waitForAsync(page,async url=>{
    const {books,shelves}=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves']));
    const c=shelves.find(c=>c.name==='Link form category');
    return c&&books.some(b=>b.url===url&&b.shelfId===c.id);
  },origin+'/plain-new-link-category');
  await linkPopup.close();
  const browseFile=join(temp,'Browse selected PDF.PDF');
  await writeFile(browseFile,normalPdf);
  const browseUrl=pathToFileURL(browseFile).href;
  const browsePage=await context.newPage();
  await browsePage.goto(pathToFileURL(temp+'/').href);
  await browsePage.getByRole('link',{name:'Browse selected PDF.PDF',exact:true}).click({noWaitAfter:true});
  await browsePage.waitForURL(browseUrl);
  const localPopup=await context.newPage();
  await localPopup.goto('chrome-extension://'+id+'/src/popup.html');
  await browsePage.bringToFront();
  await localPopup.reload();
  await localPopup.locator('#current-title').filter({hasText:/Browse selected PDF/i}).waitFor();
  await localPopup.bringToFront();
  await localPopup.locator('#add-category-picker .category-trigger').click();
  await localPopup.locator('#add-category-picker [data-option-id="reading"]').click();
  await localPopup.locator('#edit-current-title').click();
  await localPopup.locator('#current-title-input').fill('本地阅读 · 第一册');
  await localPopup.locator('#add-current').click();
  const browsed=await waitForAsync(page,async url=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.url===url),browseUrl);
  assert.equal(browsed.kind,'pdf');
  assert.equal(browsed.type,'local');
  assert.equal(browsed.title,'本地阅读 · 第一册');
  await waitReady(browsed.id);
  await verifyCover(browsed.id);
  await localPopup.close();
  await browsePage.close();
  await page.bringToFront();
  console.log('PASS popup URL and native local PDF enrollment, category, duplicates and cover');
  // The new title is saved on the original record and reflected in both UIs.
  await page.locator('.top-tab[data-view="records"]').click();
  await page.locator('#search').fill('Full add test A');
  const renamedRow=page.locator('.record-row').filter({hasText:'Full add test A'});
  await renamedRow.waitFor();
  const before=await page.evaluate(async url=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.url===url),origin+'/plain-full-a');
  await renamedRow.locator('.title-edit-button').click();
  const inlineInput=renamedRow.locator('.inline-title-input');
  await inlineInput.fill('Discard this');
  await inlineInput.press('Escape');
  assert.equal(await renamedRow.locator('.record-title').textContent(),'Full add test A');
  await renamedRow.locator('.title-edit-button').click();
  await inlineInput.fill('  ');
  await inlineInput.press('Enter');
  assert.equal(await inlineInput.isVisible(),true);
  // A storage-driven render must not interrupt the user's draft.
  await inlineInput.fill('Renamed Full Article');
  await page.evaluate(async()=>{
    const {coverStatuses}=await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses')));
    await (await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage())).set({coverStatuses:{...coverStatuses,inlineEditTest:{state:'ready'}}});
  });
  assert.equal(await inlineInput.inputValue(),'Renamed Full Article');
  await inlineInput.press('Enter');
  await inlineInput.waitFor({state:'hidden'});
  await page.locator('#search').fill('Renamed Full Article');
  await page.locator('.record-title').filter({hasText:'Renamed Full Article'}).waitFor();
  const after=await page.evaluate(async bookId=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.id===bookId),before.id);
  for(const key of ['id','url','kind','shelfId','firstOpenedAt']) assert.equal(after[key],before[key]);
  assert.equal(after.title,'Renamed Full Article');
  const renamePopup=await context.newPage();
  await renamePopup.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(renamePopup);
  await renamePopup.locator('[data-view="records"]').click();
  await renamePopup.locator('#view-records').waitFor({state:'visible'});
  // Older entries only mount when scrolled into range. Find the original
  // ID and still assert the saved title and edit the actual row below.
  await renamePopup.waitForFunction(id=>{
    const main=document.querySelector('main');
    const row=document.querySelector('[data-record-id="'+CSS.escape(id)+'"]');
    if(row){row.scrollIntoView({block:'center'});return true;}
    main.scrollBy(0,main.clientHeight*0.75);
    return false;
  },before.id,{polling:100});
  const compact=renamePopup.locator('.compact-record').filter({hasText:'Renamed Full Article'});
  await compact.waitFor();
  const tabCount=await renamePopup.evaluate(async()=> (await chrome.tabs.query({})).length);
  await compact.locator('.record-more-menu summary').click();
  await compact.locator('.record-more-menu [data-menu-action="rename"]').click();
  await compact.locator('.inline-title-input').fill('Popup renamed article');
  await compact.locator('.inline-title-input').press('Enter');
  await compact.locator('.inline-title-input').waitFor({state:'hidden'});
  assert.equal(await renamePopup.evaluate(async()=> (await chrome.tabs.query({})).length),tabCount);
  const renamedMenu=renamePopup.locator('.compact-record').filter({hasText:'Popup renamed article'}).locator('.record-more-menu');
  await renamedMenu.locator('summary').click();
  await renamedMenu.locator('[data-move-category]').click();
  await renamedMenu.locator('.category-option[data-option-id="reading"]').click();
  await waitForAsync(page,async id=>{
    const book=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.get(id));
    return book?.title==='Popup renamed article'&&book.shelfId==='reading';
  },before.id);
  await page.locator('#search').fill('Popup renamed article');
  await page.locator('.record-title').filter({hasText:'Popup renamed article'}).waitFor();
  await renamePopup.close(); await tabA.close();
  console.log('PASS full add and rename: category menus, consecutive enrollment, link mode, title preservation and both UIs');
  // Category management uses a fixed footer action, not a selectable category.
  await page.locator('#search').fill('');
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('.category-footer-action').click();
  const manager=page.locator('#category-manager');
  await manager.waitFor({state:'visible'});
  const uncategorized=manager.locator('[data-manage-category="reading"]');
  assert.equal(await uncategorized.locator('button').count(),0);
  await manager.getByRole('button',{name:'新建类别',exact:true}).click();
  const newCategoryInput=manager.locator('.category-name-editor');
  await newCategoryInput.fill('AI');
  await newCategoryInput.press('Enter');
  assert.match(await manager.locator('.category-manager-error').textContent(),/已存在/);
  await newCategoryInput.fill('Temporary category');
  await newCategoryInput.press('Enter');
  const newManagedRow=manager.locator('.managed-category').filter({has:page.locator('.managed-category-name',{hasText:'Temporary category'})});
  await newManagedRow.waitFor();
  const tempId=await newManagedRow.getAttribute('data-manage-category');
  // Rename in place, preserve draft on storage changes, and confirm with Enter.
  await newManagedRow.getByRole('button',{name:'重命名 Temporary category'}).click();
  await manager.locator('.category-name-editor').fill('Renamed category');
  await page.evaluate(async()=>{
    const {coverStatuses}=await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses')));
    await (await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage())).set({coverStatuses:{...coverStatuses,categoryEditTest:{state:'ready'}}});
  });
  assert.equal(await manager.locator('.category-name-editor').inputValue(),'Renamed category');
  await manager.locator('.category-name-editor').press('Enter');
  const managed=manager.locator('[data-manage-category="'+tempId+'"]');
  await managed.locator('.managed-category-name').filter({hasText:'Renamed category'}).waitFor();
  await manager.locator('.about-close').click();
  await manager.waitFor({state:'hidden'});
  // Move a real saved record into this category and filter to it.
  assert.equal((await send('move-book',{bookId:article.book.id,shelfId:tempId})).ok,true);
  await page.waitForFunction(id=>[...document.querySelectorAll('#category-filter .category-option')].some(el=>el.textContent.includes('Renamed category')&&el.querySelector('.category-count')?.textContent==='1'),tempId);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'Renamed category'}).click();
  await page.locator('#category-context-name').filter({hasText:'Renamed category'}).waitFor();
  assert.equal(await page.locator('#category-context-name').textContent(),'Renamed category');
  await page.locator('#source-filter .category-trigger').click();
  await page.locator('#source-filter .category-option').filter({hasText:'在线 PDF'}).click();
  await page.locator('.empty-state').waitFor();
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('.category-footer-action').click();
  await managed.locator('.delete-category-button').click();
  assert.match(await managed.locator('.delete-category-detail').textContent(),/1 条记录/);
  await managed.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await managed.locator('.delete-category-confirm').count(),0);
  const beforeDelete=await page.evaluate(async id=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.id===id),article.book.id);
  await managed.locator('.delete-category-button').click();
  await managed.getByRole('button',{name:'确认删除'}).click();
  await managed.waitFor({state:'detached'});
  await manager.locator('.about-close').click();
  assert.equal(await page.locator('#source-filter').isVisible(),false);
  assert.match(await page.locator('#category-filter .category-trigger').textContent(),/全部类别/);
  const afterDelete=await page.evaluate(async id=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.id===id),article.book.id);
  // Deleting the category is a real assignment change, not a rename or
  // reading-status edit. Only that field's operation time may advance.
  const categoryTime=afterDelete.libraryFieldTimes.category_id;
  assert.ok(Number.isSafeInteger(categoryTime)&&categoryTime>beforeDelete.libraryFieldTimes.category_id);
  assert.deepEqual(afterDelete,{...beforeDelete,shelfId:'reading',libraryFieldTimes:{...beforeDelete.libraryFieldTimes,category_id:categoryTime}});
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'未分类'}).click();
  await page.locator('#source-filter').waitFor();
  assert.match(await page.locator('#source-filter .category-trigger').textContent(),/全部类型/);
  await page.locator('#category-filter .category-trigger').click();
  await page.locator('#category-filter .category-option').filter({hasText:'全部类别'}).click();
  await page.locator('#search').fill('Popup renamed article');
  await page.locator('.record-title').filter({hasText:'Popup renamed article'}).waitFor();
  console.log('PASS category management: fixed entry, scoped type filter, create/rename/delete and safe migration');

  // About is shared, independent of the active feature tab, and reads the
  // installed version. Verify the actual local documentation routes as well.
  assert.equal(await page.locator('[data-about-version]').count(),0);
  assert.equal(await page.locator('header #open-about').count(),0);
  assert.equal(await page.locator('header #open-settings').textContent(),'设置');
  await page.locator('#open-settings').click();
  await page.locator('#settings-dialog #open-about').click();
  const about=page.locator('#about-dialog');
  await about.waitFor({state:'visible'});
  assert.equal(await about.locator('[data-current-version]').textContent(),manifest.version);
  assert.equal(await about.locator('.about-brand .about-version, .about-details').count(),0);
  assert.equal(await about.locator('.about-brand + .about-version-card').count(),1);
  if(shots)await about.screenshot({path:join(shots,'about-library.png')});
  assert.equal(await about.locator('[data-about-contact]').getAttribute('href'),'mailto:dj@swordlab.dev');
  assert.equal(await about.locator('[data-about-guide]').getAttribute('href'),'library.html#onboarding');
  const docLinks=await about.locator('[data-about-document]').evaluateAll(nodes=>nodes.map(node=>node.href));
  for(const [i,url] of docLinks.entries()){
    const info=await context.newPage();
    await info.goto(url);
    await info.locator('h1').first().waitFor();
    assert.equal(await info.locator('h1').first().textContent(),['隐私政策','第三方许可','版本更新记录'][i]);
    await info.close();
  }
  await page.bringToFront();
  await about.locator('[data-about-guide]').click();
  await about.waitFor({state:'hidden'});
  await page.locator('orna-onboarding dialog[open] #dismiss').click();
  assert.equal(await page.locator('#view-settings').isVisible(),true);
  await page.locator('#exit-settings').click();
  assert.equal(await page.locator('#view-records').isVisible(),true);
  const aboutPopup=await context.newPage();
  await aboutPopup.setViewportSize({width:420,height:512});
  await aboutPopup.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(aboutPopup);
  assert.ok(await aboutPopup.locator('#expand').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
  await aboutPopup.locator('#open-settings').click();
  await aboutPopup.locator('#settings-dialog #open-about').click();
  const smallAbout=aboutPopup.locator('#about-dialog');
  await smallAbout.waitFor({state:'visible'});
  assert.equal(await smallAbout.locator('[data-current-version]').textContent(),manifest.version);
  assert.equal(await smallAbout.locator('#ui-language, [data-cover-authorization]').count(),0);
  assert.equal(await smallAbout.locator('.about-brand + .about-version-card').count(),1);
  if(shots)await smallAbout.screenshot({path:join(shots,'about-popup.png')});
  await smallAbout.locator('.about-close').click();
  const smallSettings=aboutPopup.locator('#settings-dialog');
  await smallSettings.waitFor({state:'visible'});
  const langPicker=smallSettings.locator('#ui-language');
  await langPicker.locator('.category-trigger').click();
  const langPanel=langPicker.locator('.category-popover');
  await langPanel.waitFor({state:'visible'});
  assert.equal(await langPanel.locator('[aria-selected="true"]').textContent(),'简体中文');
  const geometry=await langPanel.evaluate(el=>{
    const menu=el.getBoundingClientRect(),dialog=el.closest('dialog').getBoundingClientRect();
    const option=el.querySelector('.is-selected');
    return {inside:menu.top>=dialog.top && menu.bottom<=dialog.bottom && menu.left>=dialog.left && menu.right<=dialog.right,
      selected:getComputedStyle(option).backgroundColor,
      expected:getComputedStyle(document.documentElement).getPropertyValue('--accent-pale').trim()};
  });
  assert.equal(geometry.inside,true,JSON.stringify(geometry));
  assert.notEqual(geometry.selected,'rgba(0, 0, 0, 0)');
  await langPicker.locator('.category-trigger').press('Escape');
  assert.equal(await langPanel.isVisible(),false);
  assert.equal(await smallSettings.isVisible(),true);

  await aboutPopup.keyboard.press('Escape');
  await smallSettings.waitFor({state:'hidden'});
  assert.equal(await aboutPopup.locator('#view-add').isVisible(),true);
  await aboutPopup.locator('[data-view="records"]').click();
  await aboutPopup.locator('#open-settings').click();
  await aboutPopup.locator('#settings-dialog #open-about').click();
  await smallAbout.waitFor({state:'visible'});
  await smallAbout.locator('.about-close').click();
  assert.equal(await smallSettings.isVisible(),true);
  await smallSettings.locator('.about-close').click();
  assert.equal(await aboutPopup.locator('#view-records').isVisible(),true);
  await aboutPopup.close();
  console.log('PASS about: version, developer, local documents, modal and both feature tabs');
  // Theme propagation updates data-theme immediately, while the buttons retain
  // their short CSS color transitions. Wait for the actual final palette,
  // including every record's controls, rather than sleeping or disabling motion.
  async function waitForRecordPalette(theme){
    await page.mouse.move(0,0);
    const expected=theme==='dark'
      ?{background:'rgb(57, 41, 79)',color:'rgb(208, 186, 255)',border:'rgb(111, 88, 146)'}
      :{background:'rgb(240, 234, 251)',color:'rgb(101, 66, 183)',border:'rgb(213, 197, 237)'};
    await page.waitForFunction(({theme,expected})=>{
      if(document.documentElement.dataset.theme!==theme)return false;
      const controls=[...document.querySelectorAll(
        '#category-filter .category-trigger,.library-about-entry > .outline'
      )].filter(el=>el.getClientRects().length>0 && (theme==='dark'||!el.closest('.library-about-entry')));
      const active=document.querySelector('.library-tabs .top-tab.active');
      return controls.length>=(theme==='dark'?3:1) && active &&
        getComputedStyle(active).backgroundColor===(theme==='dark'?expected.background:'rgb(233, 225, 244)') &&
        controls.every(el=>{
          const css=getComputedStyle(el);
          return css.backgroundColor===expected.background &&
            css.color===expected.color && css.borderTopColor===expected.border;
        });
    },{theme,expected},{polling:50,timeout:10000});
  }
  await waitForRecordPalette('light');
  // Actual computed styles use the shared violet palette in every extension
  // view. Real thumbnails and semantic success/error states remain distinct.
  assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(239, 237, 242)');
  assert.equal(await page.locator('.top-tab.active').evaluate(el=>getComputedStyle(el).color),'rgb(101, 66, 183)');
  assert.equal(await page.locator('.record-row .record-read').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(240, 234, 251)');
  assert.equal(await page.locator('.reading-view.active').evaluate(el=>getComputedStyle(el,'::after').backgroundColor),'rgb(121, 82, 200)');
  // A single search result is also the last row: no trailing divider.
  assert.equal(await page.locator('.record-row').count(),1);
  assert.equal(await page.locator('.record-row').evaluate(el=>getComputedStyle(el).borderBottomWidth),'0px');
  await page.locator('#search').fill('');
  await page.waitForFunction(()=>document.querySelectorAll('.record-row').length>1);
  async function assertLayeredRecords(theme){
    await waitForRecordPalette(theme);
    const layout=await page.evaluate(theme=>{
      const style=selector=>getComputedStyle(document.querySelector(selector));
      const canvas=style('body').backgroundColor;
      const panel=style('#view-records');
      const control=style('.record-read');
      const controls=['#category-filter .category-trigger','.library-about-entry .outline'];
      const palette=controls.filter(selector=>theme==='dark'||!selector.startsWith('.library-about-entry')).map(selector=>style(selector));
      const row=style('.record-row'), group=style('.record-rows');
      const rows=[...document.querySelectorAll('.record-row')];
      const buttons=rows.map(row=>['.record-read','.record-status-menu summary'].map(selector=>row.querySelector(selector).getBoundingClientRect()));
      const headerButtons=[...document.querySelectorAll('.library-about-entry > .outline')].map(el=>el.getBoundingClientRect());
      return {
        unified:style('.library-tabs').backgroundColor===canvas && style('.site-header').backgroundColor===(theme==='dark'?canvas:panel.backgroundColor),
        panel:panel.backgroundColor,
        panelBorder:panel.borderTopWidth==='1px' && panel.borderRadius==='12px',
        headerMatches:style('.records-header').backgroundColor===panel.backgroundColor,
        branded:palette.every(s=>s.backgroundColor===control.backgroundColor && s.color===control.color),
        active:style('.library-tabs .top-tab.active').backgroundColor===(theme==='dark'?control.backgroundColor:'rgb(233, 225, 244)'),
        control:control.backgroundColor,
        threeLayers:new Set([canvas,panel.backgroundColor,control.backgroundColor]).size===3,
        flat:row.backgroundColor==='rgba(0, 0, 0, 0)' && group.backgroundColor==='rgba(0, 0, 0, 0)' && row.borderTopWidth==='0px' && group.borderTopWidth==='0px' && row.borderRadius==='0px',
        divider:rows.length>1 && rows.every((row,i)=>getComputedStyle(row).borderBottomWidth===(i===rows.length-1?'0px':'1px')),
        quietStatus:buttons.every(([a,b])=>a.width>0 && b.width>0) && style('.record-status-menu summary').backgroundColor==='rgba(0, 0, 0, 0)' && style('.record-more-menu summary').backgroundColor==='rgba(0, 0, 0, 0)',
        compact:style('.record-read').minWidth==='0px' && style('.record-status-menu summary').minWidth==='0px',
        equalButtons:headerButtons.length===2 && Math.abs(headerButtons[0].width-headerButtons[1].width)<1 && headerButtons[0].height===headerButtons[1].height,
        canvas
      };
    },theme);
    assert.deepEqual(layout,{unified:true,panel:theme==='dark'?'rgb(38, 32, 51)':'rgb(255, 255, 255)',panelBorder:true,headerMatches:true,branded:true,active:true,control:theme==='dark'?'rgb(57, 41, 79)':'rgb(240, 234, 251)',threeLayers:true,flat:true,divider:true,quietStatus:true,compact:true,equalButtons:true,canvas:theme==='dark'?'rgb(23, 19, 33)':'rgb(239, 237, 242)'});
    const status=page.locator('.record-status-menu').first();
    await status.locator('summary').click();
    const menu=await status.locator('.reading-menu-panel').evaluate(el=>({
      panel:getComputedStyle(el).backgroundColor,
      selected:getComputedStyle(el.querySelector('.selected')).backgroundColor
    }));
    assert.deepEqual(menu,{panel:layout.panel,selected:layout.control});
    if(shots)await status.locator('.reading-menu-panel').screenshot({path:join(shots,'layered-reading-menu-'+theme+'.png')});
    await status.locator('summary').click();
    await waitForRecordPalette(theme);
    if(shots)await page.screenshot({path:join(shots,'layered-records-'+theme+'.png')});
    await page.locator('[data-record-view=grid]').click();
    await page.locator('.record-card').first().waitFor();
    assert.equal(await page.locator('.record-card').first().evaluate(el=>getComputedStyle(el).backgroundColor),layout.panel);
    await assertCardMoreIcons();
    const menuCard=page.locator('.record-card').first();
    await menuCard.locator('.record-more-menu summary').click();
    const actionPanel=menuCard.locator('.card-action-panel');
    const menuTheme=await actionPanel.evaluate(panel=>{
      const danger=panel.querySelector('.danger');
      const selected=panel.closest('.record-card').querySelector('.record-status-menu .selected');
      const expected=document.createElement('span');
      expected.style.color='var(--danger)';
      expected.style.backgroundColor='var(--accent-pale)';
      panel.append(expected);
      const style=getComputedStyle(expected);
      const result={danger:getComputedStyle(danger).color===style.color,icon:getComputedStyle(danger.querySelector('svg')).color===style.color,selected:getComputedStyle(selected).backgroundColor===style.backgroundColor};
      expected.remove();return result;
    });
    assert.deepEqual(menuTheme,{danger:true,icon:true,selected:true});
    if(shots)await actionPanel.screenshot({path:join(shots,'card-actions-'+theme+'.png')});
    await menuCard.locator('.record-more-menu summary').click();
    if(shots)await page.screenshot({path:join(shots,'card-records-'+theme+'.png')});
    await page.locator('[data-record-view=list]').click();
    await waitForRecordPalette(theme);
  }
  await assertLayeredRecords('light');

  await page.locator('#open-settings').click();
  await page.locator('#settings-dialog #open-about').click();
  assert.equal(await page.locator('#about-dialog').evaluate(el=>getComputedStyle(el).color),'rgb(41, 36, 59)');
  await page.locator('#about-dialog .about-close').click();
  await page.locator('#exit-settings').click();
  const themePopup=await context.newPage();
  await themePopup.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(themePopup);
  assert.equal(await themePopup.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
  await themePopup.locator('#add-mode-toggle').click();
  await themePopup.locator('#online-url').fill(origin+'/plain-theme');
  await themePopup.locator('#add-current:enabled').waitFor();
  await themePopup.waitForFunction(()=>getComputedStyle(document.querySelector('#add-current')).backgroundColor==='rgb(121, 82, 200)');
  assert.match(await themePopup.locator('#add-current').evaluate(el=>getComputedStyle(el).backgroundImage),/linear-gradient\(108deg, rgb\(123, 88, 202\), rgb\(103, 69, 184\)\)/);
  await themePopup.locator('[data-view="records"]').click();
  await themePopup.locator('#view-records').waitFor({state:'visible'});
  assert.equal(await themePopup.locator('.reading-view.active').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(241, 237, 252)');
  // A real settings selection propagates to already-open pages and new documents.
  await themePopup.locator('#open-settings').click();
  await themePopup.locator('#ui-theme .category-trigger').click();
  await themePopup.locator('#ui-theme [data-option-id="dark"]').click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  assert.equal(await themePopup.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(36, 33, 46)');
  assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 19, 33)');
  await assertLayeredRecords('dark');
  // Verify the packaged transparent logo composites onto the dark header.
  const logoCorners=await page.locator('.site-header .brand-icon').evaluate(async img=>{
    await img.decode();
    const canvas=new OffscreenCanvas(img.naturalWidth,img.naturalHeight);
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
    const w=canvas.width,h=canvas.height;
    return {source:img.getAttribute('src'),background:getComputedStyle(img).backgroundColor,
      alpha:[[0,0],[w-1,0],[0,h-1],[w-1,h-1]].map(([x,y])=>ctx.getImageData(x,y,1,1).data[3])};
  });
  assert.deepEqual(logoCorners,{source:'assets/icon-128.png',background:'rgba(0, 0, 0, 0)',alpha:[0,0,0,0]});
  const darkLogo=await page.locator('.site-header .brand-icon').screenshot({scale:'css'});
  const darkCorner=await page.evaluate(async png=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],{type:'image/png'}));
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
    return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
  },darkLogo.toString('base64'));
  assert.deepEqual(darkCorner,[23,19,33]);

  for(const filename of ['account','welcome','privacy','licenses','changelog']){
    const themed=await context.newPage();
    await themed.goto('chrome-extension://'+id+'/src/'+filename+'.html');
    await themed.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
    assert.equal(await themed.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 19, 33)');
    await themed.close();
  }
  await themePopup.locator('#ui-theme .category-trigger').click();
  await themePopup.locator('#ui-theme [data-option-id="light"]').click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await themePopup.locator('#ui-theme .category-trigger').click();
  await themePopup.locator('#ui-theme [data-option-id="system"]').click();
  await themePopup.emulateMedia({colorScheme:'dark'});
  await themePopup.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await themePopup.emulateMedia({colorScheme:'light'});
  await themePopup.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await themePopup.close();
  console.log('PASS purple theme: actual styles in library, popup, reading filters and About');
  // No nested document scrollbar; real wheel events reach the entire list
  // at both normal and constrained popup heights, with the header visible.
  const scrollPopup=await context.newPage();
  await scrollPopup.setViewportSize({width:420,height:512});
  await scrollPopup.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(scrollPopup);
  assert.equal(await scrollPopup.locator('.compact-record').count(),0);
  await scrollPopup.locator('[data-view="records"]').click();
  await scrollPopup.waitForFunction(()=>document.querySelectorAll('.compact-record').length>=5);
  await scrollPopup.locator('#view-records').waitFor({state:'visible'});
  assert.equal(await scrollPopup.locator('[data-view="records"]').getAttribute('aria-selected'),'true');
  assert.equal(await scrollPopup.locator('#view-add').isVisible(),false);
  for(const height of [512,360]){
    await scrollPopup.setViewportSize({width:420,height});
    await scrollPopup.evaluate(()=>{document.querySelector('main').scrollTop=0;});
    const metrics=await scrollPopup.evaluate(()=>{
      const main=document.querySelector('main'),header=document.querySelector('.popup-header'),root=document.documentElement;
      return {rootOverflow:getComputedStyle(root).overflowY,rootBar:getComputedStyle(root).scrollbarWidth,bodyScroll:document.body.scrollHeight-document.body.clientHeight,
        mainScroll:main.scrollHeight-main.clientHeight,mainBar:getComputedStyle(main).scrollbarWidth,
        listOverflow:getComputedStyle(document.querySelector('#recent-records')).overflowY,
        headerBottom:header.getBoundingClientRect().bottom,viewport:innerHeight,mainRect:main.getBoundingClientRect().toJSON()};
    });
    assert.equal(metrics.viewport,height);
    assert.equal(metrics.mainRect.height,height-105);
    assert.equal(metrics.rootOverflow,'hidden');
    assert.equal(metrics.rootBar,'none');
    assert.ok(metrics.bodyScroll<=1,JSON.stringify(metrics));
    assert.ok(metrics.mainScroll>0,JSON.stringify(metrics));
    assert.equal(metrics.mainBar,'none');
    assert.equal(metrics.listOverflow,'visible');
    assert.ok(metrics.headerBottom<=metrics.viewport+1,JSON.stringify(metrics));
    const pinned=()=>scrollPopup.locator('#reading-views, #open-all').evaluateAll(controls=>controls.map(el=>{
      const rect=el.getBoundingClientRect();
      if (!el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))) return null;
      return rect.y;
    }));
    const positions=await pinned();
    assert.equal(positions.length,2);
    assert.ok(positions.every(Number.isFinite),JSON.stringify(positions));
    await scrollPopup.mouse.move(210,metrics.mainRect.top+Math.min(100,metrics.mainRect.height/2));
    await scrollPopup.mouse.wheel(0,10000);
    await scrollPopup.waitForFunction(()=>{const main=document.querySelector('main');return main.scrollTop>=main.scrollHeight-main.clientHeight-2;});
    assert.equal(await scrollPopup.evaluate(()=>window.scrollY),0);
    assert.deepEqual(await pinned(),positions);
    assert.ok(await scrollPopup.locator('#open-all').evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('main').getBoundingClientRect().bottom+1));
    await scrollPopup.mouse.wheel(0,-10000);
    await scrollPopup.waitForFunction(()=>document.querySelector('main').scrollTop===0);
  }
  await scrollPopup.locator('[data-view="add"]').click();
  await scrollPopup.locator('#open-settings').click();
  await scrollPopup.locator('#settings-dialog #open-about').click();
  assert.ok(await scrollPopup.locator('#about-dialog').isVisible());
  await scrollPopup.keyboard.press('Escape');
  await scrollPopup.close();
  console.log('PASS popup scroll: single hidden-scrollbar content area, wheel navigation and pinned header');
  // Native toolbar popup, not a tab displaying popup.html: the browser
  // starts auto-sizing the view from 25x25. Regress the real failure mode.
  const activePage=await context.newPage();
  await activePage.goto(origin+'/plain-native-popup');
  await activePage.bringToFront();
  await waitForAsync(page, async url=>(await chrome.tabs.query({active:true,currentWindow:true}))[0]?.url===url,origin+'/plain-native-popup');
  const extensionWorker=context.serviceWorkers().find(w=>w.url().includes(id)) || await context.waitForEvent('serviceworker',{timeout:15000});
  await extensionWorker.evaluate(()=>chrome.action.openPopup());
  const client=await context.newCDPSession(activePage);
  let nativeTarget;
  for(let i=0;i<50&&!nativeTarget;i++){
    nativeTarget=(await client.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/src/popup.html');
    if(!nativeTarget) await sleep(100);
  }
  assert.ok(nativeTarget,'the native action popup should actually open');
  const {sessionId}=await client.send('Target.attachToTarget',{targetId:nativeTarget.targetId,flatten:false});
  let seq=0;
  async function nativeCommand(method,params={}){
    const requestId=++seq;
    let listener,timer;
    try{
      const response=new Promise((resolve,reject)=>{
        listener=event=>{
          if(event.sessionId!==sessionId)return;
          const msg=JSON.parse(event.message);
          if(msg.id===requestId){
            if(msg.error)reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        };
        client.on('Target.receivedMessageFromTarget',listener);
        timer=setTimeout(()=>reject(new Error('Native popup CDP timeout: '+method)),10000);
      });
      await client.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:requestId,method,params})});
      return await response;
    }finally{clearTimeout(timer);client.off('Target.receivedMessageFromTarget',listener);}
  }
  async function nativeEval(expression){
    const response=await nativeCommand('Runtime.evaluate',{expression,returnByValue:true});
    assert.ok(!response.exceptionDetails,JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function nativeWait(expression,predicate){
    let last;
    for(let i=0;i<100;i++){
      last=await nativeEval(expression);
      if(predicate(last))return last;
      await sleep(100);
    }
    assert.fail('Native popup did not settle: '+JSON.stringify(last));
  }
  const nativeMetrics=`(()=>{const main=document.querySelector('main'),header=document.querySelector('header');return {width:innerWidth,height:innerHeight,preferred:document.documentElement.offsetHeight,body:document.body.offsetHeight,mainHeight:main.clientHeight,scroll:main.scrollHeight-main.clientHeight,bar:getComputedStyle(main).scrollbarWidth,headerBottom:header.getBoundingClientRect().bottom,title:document.querySelector('#current-title').textContent}})()`;
  // The headless toolbar can grant 510px of the requested 512. Check the
  // intrinsic size and the actual client area independently, then require
  // identical dimensions through both tab transitions, without a tolerance.
  const initial=await nativeWait(nativeMetrics,m=>m.width===420&&m.preferred===512&&m.height>=510&&m.height<=512&&m.title==='Plain Article');
  assert.equal(initial.body,initial.height);
  assert.equal(initial.mainHeight,initial.height-105);
  assert.equal(initial.scroll,0);
  assert.ok(initial.headerBottom<=initial.height+2,JSON.stringify(initial));
  assert.equal(initial.bar,'none');
  // Use a real mouse event against the visible toolbar popup.
  async function nativeClick(selector){
    const point=await nativeEval(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await nativeCommand('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await nativeCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  }
  assert.equal(await nativeEval("document.querySelector('#cover-authorization-dialog').open"),false);
  await nativeClick('#add-category-picker .category-trigger');
  await nativeWait("!document.querySelector('#add-category-picker .category-popover').hidden",Boolean);
  assert.deepEqual(await nativeEval('('+categoryMenuLayout.toString()+')()'),{visible:true,above:true,clickable:true});
  await nativeClick('#add-category-picker .category-trigger');
  await nativeClick('[data-view="records"]');
  const recordsSize=await nativeWait(nativeMetrics,m=>m.preferred===initial.preferred&&m.width===initial.width&&m.height===initial.height&&m.body===initial.body&&m.scroll>0&&m.headerBottom<=m.height+2);
  assert.equal(recordsSize.mainHeight,initial.mainHeight);
  const wheelPoint=await nativeEval("(()=>{const r=document.querySelector('main').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await nativeCommand('Input.dispatchMouseEvent',{type:'mouseWheel',...wheelPoint,deltaX:0,deltaY:10000});
  await nativeWait("document.querySelector('main').scrollTop",v=>v>0);
  await nativeClick('#open-settings');
  await nativeWait("document.querySelector('#settings-dialog').open",Boolean);
  await nativeEval("document.querySelector('#open-about').scrollIntoView({block:'nearest'})");
  await nativeClick('#open-about');
  await nativeWait("document.querySelector('#about-dialog').open",Boolean);
  await nativeClick('#about-dialog .about-close');
  await nativeWait("!document.querySelector('#about-dialog').open",Boolean);
  await nativeEval("document.querySelector('#settings-dialog .about-close').scrollIntoView({block:'nearest'})");
  await nativeClick('#settings-dialog .about-close');
  await nativeClick('[data-view="add"]');
  await nativeWait("!document.querySelector('#view-add').hidden",Boolean);
  await nativeWait(nativeMetrics,m=>m.preferred===initial.preferred&&m.width===initial.width&&m.height===initial.height&&m.body===initial.body&&m.mainHeight===initial.mainHeight);
  await client.send('Target.detachFromTarget',{sessionId});
  await client.detach();
  await activePage.close();
  console.log('PASS native toolbar popup: equal tabs and unobstructed category menu',initial);
  // Saving from either interface, on an ungranted origin, is still a real
  // local mutation. No browser permission request should be triggered.
  const noAccess=await context.newPage();
  await noAccess.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(noAccess);
  await noAccess.locator('#add-mode-toggle').click();
  const ungrantedUrl='https://example.invalid/no-permission-web';
  await noAccess.locator('#online-url').fill(ungrantedUrl);
  assert.equal(await noAccess.locator('#link-kind').count(),0);
  await noAccess.locator('#add-current').click();
  await noAccess.locator('#add-current').filter({hasText:'已添加'}).waitFor();
  await waitForAsync(noAccess, url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['coverStatuses'])).then(s=>{
    const b=s.books.find(b=>b.url===url);
    return b&&s.coverStatuses?.[b.id]?.state==='permission-required';
  }),ungrantedUrl);
  assert.equal(await noAccess.locator('#cover-authorization-dialog').isVisible(),false);
  assert.equal(await noAccess.evaluate(()=>chrome.permissions.contains({origins:['https://example.invalid/*']})),false);
  await noAccess.close();
  assert.equal(await page.locator('#view-add').count(),0);
  console.log('PASS no permission prompts during ungranted popup enrollment');
  const beforeLanguage=await page.evaluate(()=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves'])));
  await page.locator('#open-settings').click();
  await page.locator('#ui-language .category-trigger').click();
  await page.locator('#ui-language [data-option-id="en"]').click();
  await page.waitForFunction(()=>document.documentElement.lang==='en' && Boolean(document.querySelector('#category-filter .category-trigger')));
  await page.locator('#exit-settings').click();
  await page.locator('#category-filter .category-trigger').click();
  assert.ok(await page.locator('#category-filter .category-option').filter({hasText:'Uncategorized'}).isVisible());
  await page.locator('.category-footer-action').click();
  const englishManager=page.locator('#category-manager');
  assert.equal(await englishManager.locator('h2').textContent(),'Manage categories');
  assert.equal(await englishManager.locator('[data-manage-category="reading"] .managed-category-name').textContent(),'Uncategorized');
  await englishManager.getByRole('button',{name:'New category',exact:true}).click();
  await englishManager.locator('.category-name-editor').fill('AI');
  await englishManager.locator('.category-name-editor').press('Enter');
  assert.match(await englishManager.locator('.category-manager-error').textContent(),/already exists/);
  await englishManager.locator('.about-close').click();
  await page.locator('#search').fill('Popup renamed article');
  await page.locator('.record-title').filter({hasText:'Popup renamed article'}).waitFor();
  assert.match(await page.locator('.pagination-info').textContent(),/Showing/);
  assert.equal(await page.locator('.record-row .source-tag').first().textContent(),'Webpage');
  const afterLanguage=await page.evaluate(()=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves'])));
  assert.deepEqual(afterLanguage.shelves,beforeLanguage.shelves);
  assert.deepEqual(afterLanguage.books.map(b=>[b.id,b.title,b.url,b.shelfId]),beforeLanguage.books.map(b=>[b.id,b.title,b.url,b.shelfId]));
  await page.locator('#open-settings').click();
  await page.locator('#ui-language .category-trigger').click();
  await page.locator('#ui-language [data-option-id="auto"]').click();
  // Browser default is English; changing the preference without changing the
  // effective language should not reset the open dialog.
  await waitForAsync(page, ()=>chrome.storage.local.get('uiLanguage').then(s=>s.uiLanguage==='auto'));
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.match(await page.locator('#ui-language .category-trigger').textContent(),/English/);
  await page.locator('#exit-settings').click();
  console.log('PASS English dynamic categories, validation, pagination, record labels and data preservation');
  await assertPdfUrlLayout(page);
  console.log('PASS cloud icon remains fixed before short and truncated PDF URLs in narrow and wide rows');
  // Exercise large jumps, recycled rows, filtering and keyboard navigation on
  // the real scroll container. This disposable profile is discarded below.
  await page.evaluate(async()=>{
    const m=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const store=await m.records();
    const books=Array.from({length:150},(_,i)=>({
      id:'scroll-'+i,kind:'web',title:'Article '+i,url:'https://example.invalid/'+i,
      tracked:true,firstOpenedAt:1,lastOpenedAt:150-i,shelfId:'reading',readingStatus:i===149?'finished':'unread'
    }));
    const coverStatuses=Object.fromEntries(books.map(book=>[book.id,{state:'web-fallback'}]));
    const shelves=[{id:'reading',name:'未分类'},...Array.from({length:16},(_,i)=>({id:'shelf-'+i,name:'Shelf '+i}))];
    await store.replace(books,{coverStatuses,shelves});
  });
  const largePopup=await context.newPage();
  await largePopup.setViewportSize({width:420,height:512});
  await largePopup.goto('chrome-extension://'+id+'/src/popup.html');
  await waitPopupReady(largePopup);
  assert.equal(await largePopup.locator('.compact-record').count(),0);
  await largePopup.locator('#add-mode-toggle').click();
  await largePopup.locator('#online-url').fill(origin+'/plain-must-not-submit');
  await largePopup.locator('#add-current:enabled').waitFor();
  await largePopup.locator('#add-form').evaluate(form=>{
    form.addEventListener('submit',()=>{form.dataset.submitted='true';});
  });
  const longPicker=largePopup.locator('#add-category-picker');
  const choices=longPicker.locator('.category-options');
  const create=longPicker.locator('.category-footer-action');
  await longPicker.locator('.category-trigger').click();
  await create.waitFor();
  for(const height of [360,512]){
    await largePopup.setViewportSize({width:420,height});
    assert.deepEqual(await largePopup.evaluate(categoryMenuLayout),{visible:true,above:true,clickable:true});
  }
  const fixed=await create.boundingBox();
  await choices.hover();
  await largePopup.mouse.wheel(0,2000);
  await largePopup.waitForFunction(()=>{
    const list=document.querySelector('#add-category-picker .category-options');
    return list.scrollTop>0&&list.scrollTop+list.clientHeight>=list.scrollHeight-2;
  });
  assert.deepEqual(await create.boundingBox(),fixed);
  await choices.locator('[data-option-id="shelf-15"]').click();
  await longPicker.locator('.category-trigger').filter({hasText:'Shelf 15'}).click();
  await create.click();
  await largePopup.locator('#new-category-name').fill('Draft');
  await largePopup.locator('#new-category-name').press('Enter');
  await longPicker.locator('.category-trigger').filter({hasText:'Draft'}).waitFor();
  assert.equal(await largePopup.locator('#add-form').getAttribute('data-submitted'),null);
  console.log('PASS long category menu: pinned create action, reachable last option and no implicit enrollment');
  await largePopup.locator('[data-view="records"]').click();
  const firstArticle=largePopup.locator('[data-record-id="scroll-0"]');
  const lastArticle=largePopup.locator('[data-record-id="scroll-149"]');
  // Simulate wrapped status/locale text expanding the estimated row height.
  await largePopup.evaluate(()=>{
    const sheet=document.styleSheets[0];
    sheet.insertRule('.compact-record { min-height:106px }',sheet.cssRules.length);
  });
  await firstArticle.waitFor();
  assert.ok(await largePopup.locator('.compact-record').count()<40);
  await largePopup.locator('main').evaluate(el=>el.scrollTop=el.scrollHeight);
  await lastArticle.waitFor();
  await firstArticle.waitFor({state:'detached'});
  assert.ok(await largePopup.locator('main').evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=2));
  await largePopup.locator('main').evaluate(el=>el.scrollTop=0);
  await firstArticle.waitFor();
  await firstArticle.locator('.cover-read').focus();
  await largePopup.evaluate(async()=>{
    const m=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    const storage=await m.storage();
    const {coverStatuses}=await storage.get('coverStatuses');
    coverStatuses['scroll-0']={state:'permission-required'};
    await storage.set({coverStatuses});
  });
  for(let i=0;i<65&&!await largePopup.locator('[data-record-id="scroll-12"] :focus').count();i++)await largePopup.keyboard.press('Tab');
  assert.ok(await largePopup.locator('[data-record-id="scroll-12"] :focus').count());
  await largePopup.locator('[data-reading-view="finished"]').click();
  await lastArticle.waitFor();
  assert.equal(await largePopup.locator('.compact-record').count(),1);
  await largePopup.locator('[data-view="add"]').click();
  assert.equal(await largePopup.locator('.compact-record').count(),0);
  assert.equal(await largePopup.locator('#reading-views button').count(),0);
  await waitPopupReady(largePopup);
  await largePopup.locator('[data-view="records"]').click();
  await lastArticle.waitFor();
  assert.equal(await largePopup.locator('.compact-record').count(),1);
  await largePopup.close();
  console.log('PASS lazy popup rows, large scroll jumps, keyboard traversal and filter');

} finally {
  await context?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(temp, {recursive:true, force:true});
}
