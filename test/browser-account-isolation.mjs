import {setFixtureCredential} from './browser-fixture-login.mjs';
// Real MV3 acceptance of the shipped scoped worker and library pages.
// Only the disposable fixture account API is mocked; no production credentials.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root=await mkdtemp(join(tmpdir(),'orna-account-isolation-'));
const extension=join(root,'extension'),profile=join(root,'profile');
let context;
try{
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture'],{stdio:'inherit'});
  const workerPath=join(extension,'src/background.js');
  await writeFile(join(extension,'src/_test-offline-fetch.mjs'),`const actual=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
 if(String(url).startsWith('https://swordlab.dev/api/orna/v1/')){
   if(String(url).endsWith('/settings'))return Response.json({user_id:options.headers.Authorization.endsWith('a'.repeat(43))?'A':'B',sync_mode:'off',updated_at:1});
   throw Error('offline fixture');
 }
 return actual(url,options);
};`);
  await writeFile(workerPath,"import './_test-offline-fetch.mjs';\n"+await readFile(workerPath,'utf8'));
  await writeFile(join(extension,'src/isolation-fixture.html'),'<!doctype html><title>Isolation fixture</title>');
  context=await chromium.launchPersistentContext(profile,{channel:'chromium',...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),headless:true,locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const origin='chrome-extension://'+new URL(worker.url()).host;
  const control=await context.newPage();await control.goto(origin+'/src/isolation-fixture.html');
  assert.equal((await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}))).ok,true);
  await control.waitForFunction(async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
  await control.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
  const login=(id,epoch)=>control.evaluate(({id,epoch})=>chrome.storage.local.set({
    swordlabAccountCredential:{user:{id,name:id,email:id+'@test.invalid'},token:(id==='A'?'a':'b').repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000},
    ornaAccountAccessEpoch:epoch
  }),{id,epoch});
  const send=async(type,fields={})=>control.evaluate(async({type,fields})=>{
    const {openAccountLibrary}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));
    const lease=await openAccountLibrary(chrome.storage.local);
    return chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId:lease.accessId,...fields});
  },{type,fields});
  assert.equal((await send('export-backup')).backup.records.length,0);
  await login('A','a1');
  const created=await send('create-category-and-enroll',{name:'A private category',title:'A secret',url:'https://example.test/private-a'});
  assert.equal(created.ok,true);
  const stale=await control.evaluate(async()=>{
    const {openAccountLibrary}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));
    return (await openAccountLibrary(chrome.storage.local)).accessId;
  });
  const library=await context.newPage();await library.goto(origin+'/src/library.html');
  const second=await context.newPage();await second.goto(origin+'/src/library.html');
  for(const page of [library,second])await page.getByText('A secret',{exact:true}).first().waitFor({timeout:15000});
  // Token expiry alone must not clear the two open views.
  await control.evaluate(async()=>{
    const {swordlabAccountCredential:c}=await chrome.storage.local.get('swordlabAccountCredential');
    await chrome.storage.local.set({swordlabAccountCredential:{...c,expiresAt:0}});
  });
  assert.equal((await send('export-backup')).backup.records[0].title,'A secret');
  const logout=await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'logout'}));
  assert.equal(logout.state,'signed-out');assert.equal(logout.revoked,false);
  for(const page of [library,second]){
    await page.getByText('A secret',{exact:true}).first().waitFor({state:'detached'});
    await page.locator('#category-filter .category-trigger').waitFor();
    assert.equal(await page.getByText('A secret',{exact:true}).count(),0);
  }
  assert.equal((await send('export-backup')).backup.records.length,0);
  assert.equal((await send('open-record',{bookId:created.book.id})).ok,false);
  assert.equal((await send('export-backup',{accessId:stale})).ok,false);
  assert.equal((await send('enroll-link',{title:'Guest record',url:'https://example.test/guest'})).ok,true);
  await library.getByText('Guest record',{exact:true}).first().waitFor();
  // Verify the same fixture login helper used by real Edge acceptance can
  // switch identities without racing the library's privacy-driven reload.
  let probe=await context.newPage();await probe.goto(origin+'/src/library.html');
  await probe.locator('#category-filter .category-trigger').waitFor();
  probe=await setFixtureCredential(probe,{user:{id:'B',name:'B',email:'B@test.invalid'},token:'b'.repeat(43),refreshToken:'s'.repeat(43),scope:'device:B',expiresAt:Date.now()+3600000});
  await probe.close();
  await library.getByText('Guest record',{exact:true}).first().waitFor({state:'detached'});
  assert.equal((await send('export-backup')).backup.records.length,0);
  await login('A','a2');
  for(const page of [library,second])await page.getByText('A secret',{exact:true}).first().waitFor();
  assert.equal((await send('export-backup')).backup.records[0].title,'A secret');
  assert.equal((await send('remove-book',{accessId:stale,bookId:created.book.id})).ok,false);
  assert.equal((await send('export-backup')).backup.records.length,1);
  console.log('PASS real browser: offline identity, logout across open tabs, guest/account isolation, stale command rejection, same-account restoration');
}finally{await context?.close();await rm(root,{recursive:true,force:true});}
