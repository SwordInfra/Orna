// Real extension domain controller against Worker, D1 and R2. Browser/file
// APIs and signed R2 transport are the only simulated boundaries.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {startDomainController} from './worker-controller-fixture.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {recordKey,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {libraryKey} from '../src/cloud-library.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {COVER_RENDERER_VERSION} from '../src/cover-state.mjs';

const website=resolve(process.env.ORNA_WEBSITE_DIR||'website-fixture');
const requireWebsite=createRequire(join(website,'package.json'));
const {Miniflare,convertV4MiniflareOptions}=requireWebsite('miniflare');
const {default:worker}=await import(pathToFileURL(join(website,'src/index.mjs')));
const {seedDevice}=await import(pathToFileURL(join(website,'test/device-session-fixture.mjs')));
const {setAccountGrant}=await import(pathToFileURL(join(website,'src/products/orna/billing.mjs')));
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'entitlement-sync'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
const origin='https://swordlab.dev',clientId='a'.repeat(32),token='b'.repeat(43),user='entitlement-fixture';
const now=Date.now(),expires=now+3600000,iso=new Date(now).toISOString();
const env={AUTH_DB:db,ORNA_STORAGE:bucket,ORNA_CRX_EXTENSION_ID:clientId,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_R2_ACCOUNT_ID:'c'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'d'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'e'.repeat(64),ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true'};
const oldFetch=globalThis.fetch;
let controller;
function event(){const listeners=[];return {addListener:fn=>listeners.push(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args))};}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,label){const deadline=Date.now()+20000;while(Date.now()<deadline){if(await check())return;await pause(40);}assert.fail(label);}
try{
  for(const file of (await readdir(join(website,'migrations/auth'))).filter(f=>f.endsWith('.sql')).sort()){
    if(file==='0031_orna_automatic_trial.sql'){
      // Model an already verified account that predates automatic trials.
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',iso,iso).run();
    }
    const sql=(await readFile(join(website,'migrations/auth',file),'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const deviceId=await seedDevice(db,token,clientId,user,expires);
  // Retained explicit preferences/consent. Free cannot access them.
  await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs) VALUES (?,'orna_cloud',?,1,1)").bind(user,now).run();
  await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at) VALUES (?,1,?)').bind(user,now).run();
  const category=crypto.randomUUID(),localId=crypto.randomUUID();
  const makeBook=(id,type,url,page)=>({id,tracked:true,kind:'pdf',type,url,title:type+' PDF',shelfId:category,readingStatus:'reading',firstOpenedAt:now-100,lastOpenedAt:now-50,progress:{version:2,page,updatedAt:now-50},pdfMetadata:{url,pageCount:20},...(type==='local'?{cloudLocalId:id}:{})});
  const local=makeBook(localId,'local','file:///fixture/local.pdf',7),online=makeBook(crypto.randomUUID(),'online','https://example.test/online.pdf',9);
  const pdfs=new Map([[local.url,'%PDF-1.7\nlocal fixture\n%%EOF'],[online.url,'%PDF-1.7\nonline fixture\n%%EOF']]);
  const jpeg=new Blob([new Uint8Array([255,216,255,224,0,4,255,217])],{type:'image/jpeg'});
  const data={books:[local,online],shelves:[{id:'reading',name:'未分类'},{id:category,name:'Fixture category'}],coverStatuses:Object.fromEntries([local,online].map(b=>[b.id,{state:'ready',url:b.url,pageCount:20,rendererVersion:COVER_RENDERER_VERSION}])),[ACCOUNT_KEY]:{token,expiresAt:expires,scope:'device:'+deviceId,deviceId,user:{id:user,name:user,email:user+'@example.test'}}};
  const requests=[],uploads=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=new URL(url);
    if(pdfs.has(url)){assert.equal(opts.headers?.Authorization,undefined);return new Response(pdfs.get(url));}
    if(u.hostname.endsWith('.r2.cloudflarestorage.com')){
      assert.equal(opts.method,'PUT');assert.equal(opts.headers?.Authorization,undefined);
      const key=decodeURIComponent(u.pathname.slice('/orna-storage/'.length));
      const part=await bucket.resumeMultipartUpload(key,u.searchParams.get('uploadId')).uploadPart(Number(u.searchParams.get('partNumber')),opts.body);
      uploads.push(key);return new Response(null,{headers:{etag:part.etag}});
    }
    assert.equal(u.origin,origin);
    const response=await worker.fetch(new Request(url,opts),env,{});
    requests.push({path:u.pathname,status:response.status});
    return response;
  };
  const browser={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>true},extension:{isAllowedFileSchemeAccess:async()=>true},alarms:{create:async()=>{},onAlarm:event()},runtime:{id:clientId,getURL:p=>'chrome-extension://'+clientId+'/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[]}};
  const cache={getCoverBlob:async()=>jpeg,putCover:async()=>{},removeCover:async()=>{}};
  controller=startDomainController(browser,{cache});
  const poll=()=>controller.scheduleSettingsRefresh();
  const count=async table=>(await db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE user_id=?').bind(user).first()).n;
  const grant=plan=>setAccountGrant(db,user,{plan,ends_at:expires},'fixture');
  const libraryScans=()=>requests.filter(r=>r.path.endsWith('/library/list')).length;
  await poll();
  assert.equal(data[CLOUD_KEY].mode,'off');assert.equal(await count('orna_library'),0);assert.equal(uploads.length,0);
  assert.equal(await grant('plus'),true);
  await poll();
  await until(async()=>await count('orna_library')===3&&await count('orna_progress')===2&&await count('orna_pdf_metadata')===2&&data[PDF_STORAGE_KEY]?.records[online.id]?.status==='stored','Plus reconciliation did not complete');
  assert.equal(data[PDF_STORAGE_KEY].localEnabled,false);
  assert.equal(uploads.length,1,'Plus archives online bytes only');
  assert.equal(await count('orna_pdf_storage'),1);
  assert.equal((await db.prepare('SELECT page FROM orna_progress WHERE user_id=? AND record_key=?').bind(user,await recordKey(user,local)).first()).page,7);
  assert.equal((await db.prepare('SELECT page FROM orna_progress WHERE user_id=? AND record_key=?').bind(user,await recordKey(user,online)).first()).page,9);
  assert.equal((await bucket.list({prefix:'covers/'+user+'/'})).objects.length,2);
  const scans=libraryScans();await poll();await pause(650);assert.equal(libraryScans(),scans,'unchanged Plus does not rescan');
  // Model a full Plus account with logical usage, without allocating 20 GB
  // of physical fixture bytes. A real Worker quota rejection is required.
  const onlineKey=await libraryKey(user,{kind:'record',source:'online_pdf',url:online.url});
  await db.prepare('UPDATE orna_pdf_storage SET size_bytes=? WHERE user_id=? AND record_key=?').bind(20_000_000_000,user,onlineKey).run();
  const blocked=makeBook(crypto.randomUUID(),'online','https://example.test/quota.pdf',11);
  pdfs.set(blocked.url,'%PDF-1.7\nquota fixture\n%%EOF');
  data.books.push(blocked);
  data.coverStatuses[blocked.id]={state:'ready',url:blocked.url,pageCount:20,rendererVersion:COVER_RENDERER_VERSION};
  await controller.scheduleLibrarySync();
  await until(()=>data[PDF_STORAGE_KEY]?.records[blocked.id]?.reason==='storage_quota_exceeded','expected real Plus quota rejection');
  assert.equal(uploads.length,1);
  // Model exhausted backoff without six real-time retry intervals.
  Object.assign(data[PDF_STORAGE_KEY].records[blocked.id],{attempts:6,retryAt:Number.MAX_SAFE_INTEGER});
  // Restart with the Plus snapshot, then change only the grant.
  const before=data[CLOUD_KEY].settingsUpdatedAt;
  controller.dispose();controller=startDomainController(browser,{cache});
  assert.equal(await grant('pro'),true);await poll();
  await until(()=>[local,blocked].every(b=>data[PDF_STORAGE_KEY]?.records[b.id]?.status==='stored'),'Pro historical or quota-blocked PDF was not archived');
  assert.equal(data[CLOUD_KEY].settingsUpdatedAt,before);
  assert.equal(await count('orna_pdf_storage'),3);assert.equal(uploads.length,3,'existing online archive must not re-upload');
  await db.prepare('UPDATE orna_pdf_storage SET size_bytes=? WHERE user_id=? AND record_key=?').bind(Buffer.byteLength(pdfs.get(online.url)),user,onlineKey).run();
  for(const book of [local,online,blocked]){
    const key=await libraryKey(user,{kind:'record',source:book.type==='local'?'local_pdf':'online_pdf',local_id:book.cloudLocalId,url:book.url});
    const row=await db.prepare('SELECT object_key FROM orna_pdf_storage WHERE user_id=? AND record_key=?').bind(user,key).first();
    assert.equal(await (await bucket.get(row.object_key)).text(),pdfs.get(book.url),'R2 byte integrity');
  }
  console.log('PASS Free→Plus→Pro, existing catalog and pages, cover metadata, real quota rejection and exhausted retry recovery, R2 byte integrity, restart, unchanged CAS, no duplicate upload');
}finally{controller?.dispose();globalThis.fetch=oldFetch;await mf.dispose();}
