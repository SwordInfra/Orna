// Copied ONLY into the CI temporary extension. The real Safari background
// document runs all native APIs and file reads; no fake browser or file fetch.
import {config} from './ci-config.mjs';
import {localPdfAccess,readLocalPdf} from '../local-pdf-source.mjs';
import {createPdfStorage} from '../cloud-pdf-storage.mjs';
import {createRecordStore} from '../record-store.mjs';
import {ACCOUNT_KEY} from '../account-client.mjs';
import {LIBRARY_KEY,libraryKey} from '../cloud-library.mjs';
import {enrollBook,normalizePdfUrl} from '../core.mjs';
import {browserKind} from './identity.mjs';
const api=globalThis.browser||globalThis.chrome;
const report={completed:false,version:api.runtime.getManifest().version,ua:navigator.userAgent,transport:'mock-cloud/native-file-fetch',checks:{}};
const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
function check(value){if(!value)throw Error('assertion failed');}
async function step(name,fn){try{report.checks[name]={ok:true,detail:await fn()};}catch(e){report.checks[name]={ok:false,error:e.code||e.name||'Error',message:String(e.message||e).slice(0,160)};}return report.checks[name];}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function emit(){
  // Navigation, not cross-origin fetch: works without adding a localhost host
  // grant to the extension under test. Only a synthetic result is sent.
  await api.tabs.create({active:false,url:config.report+'?data='+encodeURIComponent(JSON.stringify(report))});
}
async function read(url,expected){const response=await readLocalPdf(url,{signal:AbortSignal.timeout(15000)});check(response.ok);const data=await response.arrayBuffer();const digest=await hash(data);check(digest===expected);return {bytes:data.byteLength,sha256:digest};}
async function main(){
  // Do not rerun if Safari wakes this nonpersistent background document.
  if((await api.storage.local.get('ciNativeStarted')).ciNativeStarted)return;
  await api.storage.local.set({ciNativeStarted:true});
  await step('nativeBackground',()=>{check(location.protocol==='safari-web-extension:'&&browserKind()==='safari'&&document.documentElement&&api.tabs?.query);return location.protocol;});
  await step('permission',async()=>({...(await localPdfAccess(api)),declared:api.runtime.getManifest().host_permissions.includes('file:///*')}));
  await emit();
  let tab,book;
  await step('originalPath',async()=>{
    for(let i=0;i<40;i++){tab=(await api.tabs.query({})).find(t=>normalizePdfUrl(t.url)===config.open.url&&t.status==='complete');if(tab)break;await wait(250);}
    check(tab&&Number.isInteger(tab.id));book=enrollBook([],{url:tab.url,kind:'pdf'},Date.now(),'reading').book;book.cloudLocalId=crypto.randomUUID();check(book.url===config.open.url);return {captured:true};
  });
  await step('readWhileOpen',()=>read(config.open.url,config.open.sha256));
  await step('nativePageRead',async()=>{
    check(tab);const rows=await api.scripting.executeScript({target:{tabId:tab.id},func:async()=>{const url=location.href.split('#')[0];const response=await fetch(url);const bytes=new Uint8Array(await response.arrayBuffer());return {contentType:document.contentType,bytes:Array.from(bytes)};}});
    const result=rows?.[0]?.result;check(result?.contentType==='application/pdf');check(await hash(new Uint8Array(result.bytes))===config.open.sha256);return {bytes:result.bytes.length};
  });
  await step('tabClosed',async()=>{check(tab);await api.tabs.remove(tab.id);check(!(await api.tabs.query({})).some(t=>normalizePdfUrl(t.url)===config.open.url));return true;});
  await step('readAfterClose',async()=>{check(report.checks.tabClosed.ok);return read(config.open.url,config.open.sha256);});
  await step('readNeverOpened',async()=>{check(!(await api.tabs.query({})).some(t=>normalizePdfUrl(t.url)===config.unopened.url));return read(config.unopened.url,config.unopened.sha256);});
  await emit();
  await step('coverAndPageCount',async()=>{
    check(book);const {ensureCover,removeCover}=await import('../covers.mjs');let pages;
    try{const blob=await ensureCover(book,{permissionChecked:true,needPageCount:true,onPageCount:n=>pages=n,signal:AbortSignal.timeout(30000)});check(blob?.type==='image/jpeg'&&blob.size>0&&pages===12);return {pages,coverBytes:blob.size};}finally{await removeCover(book.id).catch(()=>{});}
  });
  // Use real extension storage under an isolated prefix, never write test
  // credentials into the product's real account namespace. Network endpoints
  // are deterministic doubles, while the local byte read is native Safari.
  let calls=0,uploaded=[],stored=false,aborted=0,missing=false;
  const storage={get:async keys=>{const ks=Array.isArray(keys)?keys:[keys];const out=await api.storage.local.get(ks.map(k=>'ci:'+k));return Object.fromEntries(ks.map(k=>[k,out['ci:'+k]]));},set:async patch=>api.storage.local.set(Object.fromEntries(Object.entries(patch).map(([k,v])=>['ci:'+k,v]))),remove:async keys=>api.storage.local.remove((Array.isArray(keys)?keys:[keys]).map(k=>'ci:'+k))};
  const testApi={storage:{local:storage},runtime:api.runtime,extension:api.extension,permissions:api.permissions};
  const user='ci-fixture',token='a'.repeat(43),settings={user_id:user,sync_mode:'orna_cloud',store_online_pdfs:false,sync_local_pdfs:true};
  const records=createRecordStore(storage);
  let key;
  const fetcher=async(url,options)=>{
    if(url.startsWith('file:')){calls++;return fetch(url,options);}
    if(url.includes('.r2.cloudflarestorage.com/')){check(options.method==='PUT');uploaded.push(new Uint8Array(options.body));return new Response(null,{headers:{ETag:'a'.repeat(32)}});}
    check(url.startsWith('https://swordlab.dev/api/orna/v1/pdf/'+key));
    if(url.endsWith('/upload-start')){uploaded=[];return Response.json({session:'ci',partSize:8*1024*1024,maxBytes:1024**3});}
    if(url.endsWith('/upload-part'))return Response.json({url:'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/'+user+'/'+key+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/fixture.pdf?X-Amz-Signature='+'b'.repeat(64)+'&uploadId=ci&partNumber='+JSON.parse(options.body).partNumber});
    if(url.endsWith('/upload-abort')){aborted++;return Response.json({status:'aborted'});}
    if(url.endsWith('/upload-complete')){stored=true;return Response.json({status:'stored'});}
    check(options.method==='GET');return Response.json({status:stored?'stored':'missing'});
  };
  async function setup(b){const payload={kind:'record',source:'local_pdf',local_id:b.cloudLocalId,title:b.title};key=await libraryKey(user,payload);await records.replace([b]);await storage.set({[ACCOUNT_KEY]:{token,expiresAt:Date.now()+600000},[LIBRARY_KEY]:{userId:user,mode:'orna_cloud',known:{[key]:{payload}},consentRequired:false}});}
  await step('disabledUpload',async()=>{
    check(book);await setup(book);const client=createPdfStorage(testApi,fetcher);await client.configure({...settings,sync_local_pdfs:false});await client.sync();check(calls===0&&!stored);return true;
  });
  await step('uploadAfterClose',async()=>{
    check(book&&report.checks.tabClosed.ok);await setup(book);const client=createPdfStorage(testApi,fetcher);await client.configure(settings);await client.sync();const state=(await client.snapshot()).records[book.id];check(state?.status==='stored'&&stored&&uploaded.length>0);const bytes=new Blob(uploaded);check(await hash(await bytes.arrayBuffer())===config.open.sha256);return {bytes:bytes.size,sha256:config.open.sha256};
  });
  await step('retryMissingFile',async()=>{
    check(book);stored=false;uploaded=[];const b={...book,id:crypto.randomUUID(),cloudLocalId:crypto.randomUUID(),url:config.missing};await setup(b);const client=createPdfStorage(testApi,fetcher);await client.configure(settings);await client.sync();const state=(await client.snapshot()).records[b.id];check(state?.status==='error'&&!stored&&uploaded.length===0&&aborted>0);return {status:state.status,reason:state.reason};
  });
  report.completed=true;await emit();
}
main().catch(async e=>{report.fatal=String(e.message||e).slice(0,160);await emit().catch(()=>{});});
