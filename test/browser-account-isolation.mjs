// Real MV3 browser acceptance of the staged scoped worker and library pages.
// Only the disposable fixture activates the new layout before legacy recovery
// has shipped. No production credentials or network requests are used.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root=await mkdtemp(join(tmpdir(),'orna-account-isolation-'));
const extension=join(root,'extension'),profile=join(root,'profile');
let context;
try{
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture'],{stdio:'inherit'});
  await writeFile(join(extension,'src/background.js'),`import {ensureSchema} from './data-schema.mjs';
import {initializeAccountLibraries} from './account-library-storage.mjs';
import {createAccountLibraryRouter} from './account-library-router.mjs';
import {createAccountClient} from './account-client.mjs';
import {installAccountBackground} from './account-background.mjs';
import {libraryKey} from './cloud-library.mjs';
import {identity} from './record-store.mjs';
const fetcher=async(url,options)=>{
 if(url.endsWith('/settings'))return Response.json({user_id:options.headers.Authorization.endsWith('a'.repeat(43))?'A':'B',sync_mode:'off',updated_at:1});
 throw Error('offline fixture');
};
const ready=(async()=>{
 // Simulate a real legacy shared library before migration. Its local
 // title differs from A's acknowledged cloud title. The unowned record
 // must remain inaccessible from every active library.
 if(!(await chrome.storage.local.get('ornaDataSchema')).ornaDataSchema){
   const shared={id:'legacy-shared',tracked:true,kind:'web',type:'online',url:'https://example.test/legacy',title:'Ambiguous private title',shelfId:'reading'};
   const unowned={...shared,id:'legacy-unowned',url:'https://example.test/unowned',title:'Unowned private title'};
   const payload={kind:'record',source:'web',url:shared.url,local_id:null,content_hash:null,title:'Confirmed A legacy record',category_id:null,reading_status:'unread',created_at:1};
   const key=await libraryKey('A',payload);
   await chrome.storage.local.set({bookIndex:[identity(shared),identity(unowned)],'book:legacy-shared':shared,'book:legacy-unowned':unowned,shelves:[{id:'reading',name:'未分类'}],ornaCloudLibraryV1:{userId:'A',mode:'orna_cloud',cursor:1,known:{[key]:{key,payload,revision:1,sequence:1,mutation_id:'11111111-1111-4111-8111-111111111111',updated_at:1}},pending:{},deletes:{}}});
 }
 const version=await ensureSchema(chrome.storage.local);
 await initializeAccountLibraries(chrome.storage.local);
 await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
 await chrome.storage.local.set({welcomeIntroduced:true,welcomeAuthorizationPending:false});
 return version;
})();
const client=createAccountClient(chrome,fetcher),router=createAccountLibraryRouter(chrome,client,{schemaReadyPromise:ready,fetcher});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(message?.namespace!=='orna-schema'||message.type!=='ready'||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
 ready.then(version=>reply({ok:true,version}),()=>reply({ok:false}));
 return true;
});
installAccountBackground(chrome,router.onLogin,fetcher,()=>ready,client);
`);
  await writeFile(join(extension,'src/isolation-fixture.html'),'<!doctype html><title>Isolation fixture</title>');
  context=await chromium.launchPersistentContext(profile,{channel:'chromium',...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),headless:true,locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const origin='chrome-extension://'+new URL(worker.url()).host;
  const control=await context.newPage();await control.goto(origin+'/src/isolation-fixture.html');
  assert.equal((await control.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}))).ok,true);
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
  await library.getByText('Confirmed A legacy record',{exact:true}).first().waitFor({timeout:15000});
  await library.getByText('Your previous reading data is preserved.',{exact:false}).waitFor();
  assert.equal(await library.getByText('Ambiguous private title',{exact:true}).count(),0);
  assert.equal(await library.getByText('Unowned private title',{exact:true}).count(),0);
  // Token expiry alone must not clear the two open views.
  await control.evaluate(async()=>{
    const {swordlabAccountCredential:c}=await chrome.storage.local.get('swordlabAccountCredential');
    await chrome.storage.local.set({swordlabAccountCredential:{...c,expiresAt:0}});
  });
  assert.deepEqual((await send('export-backup')).backup.records.map(b=>b.title).sort(),['A secret','Confirmed A legacy record']);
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
  await login('B','b1');
  await library.getByText('Guest record',{exact:true}).first().waitFor({state:'detached'});
  assert.equal((await send('export-backup')).backup.records.length,0);
  await login('A','a2');
  for(const page of [library,second])await page.getByText('A secret',{exact:true}).first().waitFor();
  assert.deepEqual((await send('export-backup')).backup.records.map(b=>b.title).sort(),['A secret','Confirmed A legacy record']);
  assert.equal((await send('remove-book',{accessId:stale,bookId:created.book.id})).ok,false);
  assert.equal((await send('export-backup')).backup.records.length,2);
  assert.equal(await control.evaluate(async()=>{const {libraryStorageKey}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));const key=libraryStorageKey('quarantine','book:legacy-unowned');return (await chrome.storage.local.get(key))[key].title;}),'Unowned private title');
  console.log('PASS real browser: offline identity, logout across open tabs, guest/account isolation, stale command rejection, same-account restoration');
}finally{await context?.close();await rm(root,{recursive:true,force:true});}
