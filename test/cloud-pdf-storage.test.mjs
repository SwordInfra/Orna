import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createPdfStorage,PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {createPdfCloudIcon} from '../src/pdf-storage-ui.mjs';
import {findTrackedRecord,describeRecordUrl} from '../src/core.mjs';
import {edgePdfRecordId,progressKeys,applyNativeProgress} from '../src/native-progress.mjs';

const book={id:'book',title:'My PDF',url:'https://example.test/a.pdf',kind:'pdf',type:'online',tracked:true};
const payload={kind:'record',source:'online_pdf',url:book.url,title:book.title};
const token='a'.repeat(43),userId='user';
const settings={user_id:userId,sync_mode:'orna_cloud',store_online_pdfs:true,online_pdf_preference:'source'};
async function setup(){
  const key=await libraryKey(userId,payload),path='https://swordlab.dev/api/orna/v1/pdf/'+key;
  const data={books:[book],[ACCOUNT_KEY]:{token,expiresAt:Date.now()+100000},[LIBRARY_KEY]:{userId,mode:'orna_cloud',known:{[key]:{payload}}}};
  let allowed=true,stored=false,sourceError=false,requests=[];
  const browser={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async patch=>Object.assign(data,structuredClone(patch))}},permissions:{contains:async()=>allowed}};
  const api=createPdfStorage(browser,async(url,options)=>{
    requests.push([url,options.method,options.headers?.Authorization]);
    if(url===book.url){
      assert.equal(options.credentials,'omit');assert.equal(options.headers?.Authorization,undefined);
      return sourceError?new Response('html'):new Response('%PDF-1.7 test');
    }
    assert.equal(options.headers.Authorization,'Bearer '+token);
    if(url===path&&options.method==='GET')return Response.json({status:stored?'stored':'missing'});
    if(url===path&&options.method==='PUT'){assert.match(new TextDecoder().decode(options.body),/^%PDF-/);stored=true;return Response.json({status:'stored'});}
    if(url===path+'/open')return Response.json({url:path+'/content?ticket=abc'});
    assert.fail('unexpected URL '+url);
  });
  return {api,data,key,path,requests,deny:()=>allowed=false,fail:()=>sourceError=true};
}
test('opt-in and catalog consent; source never receives account bearer; archive only once',async()=>{
  const {api,data,key,requests}=await setup();
  await api.configure({...settings,store_online_pdfs:false});
  await api.sync();assert.equal(requests.length,0);
  await api.configure(settings);
  data[LIBRARY_KEY].consentRequired=true;await api.sync();assert.equal(requests.length,0);
  data[LIBRARY_KEY].consentRequired=false;
  await api.sync();
  assert.equal((await api.snapshot()).records.book.status,'stored');
  assert.deepEqual(requests.map(r=>r[1]),['GET','GET','PUT']);
  await api.sync();assert.equal(requests.filter(r=>r[1]==='PUT').length,1);
  assert.equal(await api.open(book),null);
  await api.configure({...settings,online_pdf_preference:'cloud'});
  assert.match((await api.open(book)).url,/ticket=abc/);
  data[ACCOUNT_KEY]={token:'b'.repeat(43),expiresAt:Date.now()+100000};
  assert.deepEqual((await api.snapshot()).records,{});
  assert.equal(await api.open(book),null);
  assert.equal(data[PDF_STORAGE_KEY].records.book.status,'stored');
});
test('missing content permission stays grey; invalid PDF turns yellow and is never uploaded',async()=>{
  const a=await setup();a.deny();await a.api.configure(settings);await a.api.sync();
  assert.equal((await a.api.snapshot()).records.book.status,'missing');
  assert.equal(a.requests.length,1);
  const b=await setup();b.fail();await b.api.configure(settings);await b.api.sync();
  assert.equal((await b.api.snapshot()).records.book.status,'error');
  assert.equal(b.requests.some(r=>r[1]==='PUT'),false);
});
test('cloud icon states share a single accessible outline and do not appear for local PDFs or web pages',()=>{
  const {document}=new JSDOM('').window;
  for(const status of ['missing','stored','error']){
    const icon=createPdfCloudIcon(document,book,{status,title:book.title},s=>s);
    assert.equal(icon.dataset.status,status);assert.ok(icon.getAttribute('aria-label'));assert.ok(icon.title);
  }
  assert.equal(createPdfCloudIcon(document,{...book,type:'local'},null),null);
  assert.equal(createPdfCloudIcon(document,{...book,kind:'web'},null),null);
});
test('native cloud reader is an alias, never a second enrolled URL; progress remains on original record',async()=>{
  const {api}=await setup();await api.configure({...settings,online_pdf_preference:'cloud'});
  const {url,scope}=await api.open(book);
  const path=new URL(url).pathname,key=edgePdfRecordId(url);
  const aliased={...book,cloudReader:{path,nativeKey:key,scope}};
  assert.equal(findTrackedRecord([aliased],url+'#page=7'),aliased);
  assert.equal(describeRecordUrl(url,'pdf'),null);
  assert.ok(progressKeys([aliased]).has(key));
  const next=applyNativeProgress([aliased],new Map([[key,{page:7,stamp:9}]]));
  assert.equal(next[0].url,book.url);assert.equal(next[0].progress.page,7);
});

test('an expired or replaced cloud reader alias cannot roll progress back to an older source sample',()=>{
  const cloudKey=edgePdfRecordId('https://swordlab.dev/api/orna/v1/pdf/abcdef/content?ticket=2');
  const previous={...book,cloudReader:{nativeKey:cloudKey},progress:{page:90,updatedAt:100},nativeProgressSample:{page:90,stamp:10}};
  const oldSource=new Map([[edgePdfRecordId(book.url),{page:12,stamp:5}]]);
  assert.equal(applyNativeProgress([previous],oldSource)[0].progress.page,90);
  oldSource.set(cloudKey,{page:88,stamp:11});
  assert.equal(applyNativeProgress([previous],oldSource)[0].progress.page,88);
});
