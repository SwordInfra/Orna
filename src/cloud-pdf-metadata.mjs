import {createRecordStore} from './record-store.mjs';
import {ACCOUNT_KEY,storedCredential,sameCredential} from './account-client.mjs';
import {LIBRARY_KEY,libraryKey} from './cloud-library.mjs';
import {resetHeaders} from './reading-reset.mjs';
import {recordKind} from './core.mjs';
import {getCoverBlob,putCover} from './cover-cache.mjs';
import {COVER_RENDERER_VERSION} from './cover-state.mjs';
const API='https://swordlab.dev/api/orna/v1/pdf-metadata/';
const valid=n=>Number.isSafeInteger(n)&&n>0&&n<=10000000;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
export function createCloudPdfMetadata(browser,fetcher=fetch,{getScope,cache={getCoverBlob,putCover},onMissingCount=()=>{},authorizedFetch=(url,opts)=>fetcher(url,opts)}={}){
  const storage=browser.storage.local,records=createRecordStore(storage);
  const acknowledged=new Map();
  let running=null,requested=false;
  async function context(){
    const data=await storage.get([ACCOUNT_KEY,LIBRARY_KEY,'ornaCloudProgressV1']);
    const c=data[ACCOUNT_KEY],catalog=data[LIBRARY_KEY],cfg=data.ornaCloudProgressV1;
    if(!storedCredential(c)||!catalog?.metadataSupported||catalog.consentRequired||catalog.mode!=='orna_cloud'||cfg?.mode!=='orna_cloud'||cfg.readingReset?.clearing||cfg.userId!==catalog.userId||cfg.settingsScope!==await getScope())return null;
    return {c,catalog,userId:catalog.userId,version:cfg.readingReset?.version};
  }
  const active=async ctx=>{const next=await context();return sameCredential(next?.c,ctx.c)&&next.userId===ctx.userId&&next.version===ctx.version;};
  async function identity(ctx,book){
    if(!book?.tracked||recordKind(book)!=='pdf'||book.type==='local'&&!uuid(book.cloudLocalId))return null;
    const source=book.type==='local'?'local_pdf':'online_pdf';
    const key=await libraryKey(ctx.userId,{kind:'record',source,url:book.url,local_id:book.cloudLocalId});
    const row=ctx.catalog.known?.[key];
    return row?.payload?.source===source?{key,row}:null;
  }
  async function request(ctx,key,{body,cover=false}={}){
    if(!await active(ctx))throw new DOMException('Account changed','AbortError');
    const r=await authorizedFetch(API+key+(cover?'/cover':''),{method:body?'POST':'GET',headers:{...resetHeaders(ctx.version),Authorization:'Bearer '+ctx.c.token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)},ctx.c);
    if(!r.ok)throw Error('PDF metadata unavailable');
    const result=cover?r:await r.json();
    if(!await active(ctx))throw new DOMException('Account changed','AbortError');
    return result;
  }
  async function restoreCover(book){
    const ctx=await context();if(!ctx||book.cloudPdfMetadata?.userId!==ctx.userId||!uuid(book.cloudPdfMetadata?.coverId))return false;
    const entry=await identity(ctx,book);if(!entry)return false;
    try{
      const r=await request(ctx,entry.key,{cover:true});
      if(!/^image\/jpeg(?:;|$)/i.test(r.headers.get('content-type')||''))return false;
      const blob=await r.blob();
      const latest=await records.get(book.id);
      if(blob.size<4||blob.size>128*1024||latest?.url!==book.url||latest?.cloudPdfMetadata?.coverId!==book.cloudPdfMetadata.coverId||!await active(ctx))return false;
      await cache.putCover(book.id,blob);
      return true;
    }catch{return false;}
  }
  async function scan(){
    const ctx=await context();if(!ctx){acknowledged.clear();return;}
    if(acknowledged.size>5000)acknowledged.clear();
    // A complete catalog needs no local snapshot. Match gaps by the same
    // source identity as libraryKey, then verify only actual uploads.
    const local=new Map(),online=new Map();
    for(const [key,row] of Object.entries(ctx.catalog.known||{})){
      const p=row?.payload;
      if(p?.source!=='local_pdf'&&p?.source!=='online_pdf')continue;
      const ack=ctx.userId+':'+key+':'+row.mutation_id;
      const previous=acknowledged.get(ack);
      const m=row.pdf_metadata||{};
      const hasCount=valid(m.page_count)||valid(previous?.page_count);
      const hasCover=uuid(m.cover_id)||uuid(previous?.cover_id);
      if(hasCount&&hasCover)continue;
      const gap={key,ack,hasCount,hasCover};
      if(p.source==='local_pdf')local.set(p.local_id,gap);
      else online.set(p.url,gap);
    }
    if(!local.size&&!online.size)return;
    const {books=[],coverStatuses={}}=await records.list(['coverStatuses']);
    const rerender=[];
    let sent=0,checkedCache=false;
    for(const book of books){
      if(sent>=10)break;
      if(!book?.tracked||recordKind(book)!=='pdf')continue;
      const gap=book.type==='local'?local.get(book.cloudLocalId):online.get(book.url);
      if(!gap)continue;
      const {key,ack,hasCount,hasCover}=gap;
      const status=coverStatuses[book.id]||{};
      const count=(book.pdfMetadata?.url===book.url?book.pdfMetadata.pageCount:undefined)??(status.url===book.url?status.pageCount:undefined)??book.progress?.pageCount;
      const body={};
      if(!hasCount&&valid(count))body.page_count=count;
      else if(!hasCount&&book.url&&status.state==='ready'&&status.rendererVersion!==COVER_RENDERER_VERSION)rerender.push(book);
      if(!hasCover&&status.state==='ready'){
        // The scoped cache also checks its account lease around each read.
        if(!checkedCache&&!await active(ctx))return;
        checkedCache=true;
        const blob=await cache.getCoverBlob(book.id).catch(()=>null);
        if(blob?.type==='image/jpeg'&&blob.size>0&&blob.size<=128*1024){
          const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
          for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
          body.cover=btoa(binary);
        }
      }
      if(!Object.keys(body).length)continue;
      try{
        const latest=await records.get(book.id);
        if(latest?.url!==book.url||(await identity(ctx,latest))?.key!==key)continue;
        sent++;
        const m=await request(ctx,key,{body});
        if((m.page_count===null||valid(m.page_count))&&(m.cover_id===null||uuid(m.cover_id)))acknowledged.set(ack,m);
      }catch(error){
        if(error?.name==='AbortError')return;
        // Retry individual failures at the next catalog sync.
      }
    }
    if(rerender.length&&await active(ctx))for(const book of rerender)onMissingCount(book);
  }
  function sync(){
    requested=true;
    if(!running)running=(async()=>{while(requested){requested=false;await scan();}})().finally(()=>{running=null;});
    return running;
  }
  return {sync,restoreCover};
}
