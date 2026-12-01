import {ACCOUNT_KEY} from './account-client.mjs';
import {LIBRARY_KEY,libraryKey} from './cloud-library.mjs';
import {cloudPdfUrl} from './cloud-progress.mjs';
export const PDF_STORAGE_KEY='ornaPdfStorageV1';
const API='https://swordlab.dev/api/orna/v1/pdf/';
const LIMIT=32*1024*1024;
const pattern=/^[A-Za-z0-9_-]{43}$/;
async function scopeOf(token){
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}
async function readPdf(response){
  if(!response.ok||Number(response.headers.get('content-length'))>LIMIT)throw Error('invalid PDF');
  const reader=response.body?.getReader();if(!reader)throw Error('empty PDF');
  const chunks=[];let total=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>LIMIT)throw Error('PDF too large');chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
  if(total<5||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')throw Error('invalid PDF');
  return bytes;
}
export function createPdfStorage(browser,fetcher=fetch){
  const storage=browser.storage.local;
  let config=null,running=null,queue=Promise.resolve();
  const serial=fn=>{const p=queue.then(fn,fn);queue=p.catch(()=>{});return p;};
  async function credential(){
    const c=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    return c&&pattern.test(c.token||'')&&c.expiresAt>Date.now()?c:null;
  }
  async function sessionScope(){const c=await credential();return c?scopeOf(c.token):null;}
  async function snapshot(){
    const scope=await sessionScope(),state=(await storage.get(PDF_STORAGE_KEY))[PDF_STORAGE_KEY];
    return scope&&state?.scope===scope?state:{records:{},enabled:false,preference:'source'};
  }
  async function configure(remote,expectedToken){
    const c=await credential();if(!c||expectedToken&&c.token!==expectedToken)return;
    const scope=await scopeOf(c.token);
    const next={scope,userId:remote.user_id,enabled:remote.sync_mode==='orna_cloud'&&remote.store_online_pdfs===true,preference:remote.online_pdf_preference==='cloud'?'cloud':'source'};
    await serial(async()=>{
      if((await credential())?.token!==c.token)return;
      const state=await snapshot();
      if(config&&JSON.stringify(config)===JSON.stringify(next)&&state.scope===scope)return;
      config=next;
      const records=next.enabled&&state.userId===next.userId&&state.scope===scope?state.records:{};
      // Do not write status for legacy servers that do not advertise PDF storage.
      if(remote.store_online_pdfs!==undefined||state.scope===scope)
        await storage.set({[PDF_STORAGE_KEY]:{...next,records}});
    });
  }
  const active=async(c,cfg)=>config===cfg&&(await credential())?.token===c.token;
  async function request(key,c,method='GET',body,op=''){
    const response=await fetcher(API+key+op,{method,headers:{Authorization:'Bearer '+c.token,...(body?{'Content-Type':'application/pdf'}:{})},body,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(method==='PUT'?60000:10000)});
    if(!response.ok)throw Error('PDF storage unavailable');
    return response.json();
  }
  async function setRecord(c,cfg,book,status){
    await serial(async()=>{
      if(!await active(c,cfg))return;
      const state=await snapshot();
      const records={...state.records,[book.id]:{status,title:book.title,checkedAt:Date.now()}};
      await storage.set({[PDF_STORAGE_KEY]:{...cfg,records}});
    });
  }
  async function eligible(c,cfg,book,key){
    if(!await active(c,cfg))return false;
    const {books=[],[LIBRARY_KEY]:catalog}=await storage.get(['books',LIBRARY_KEY]);
    return catalog?.userId===cfg.userId&&catalog.mode==='orna_cloud'&&!catalog.consentRequired&&catalog.known?.[key]?.payload?.url===book.url&&
      books.some(b=>b.id===book.id&&cloudPdfUrl(b)===book.url);
  }
  async function process(c,cfg,book,key){
    try{
      if(!await eligible(c,cfg,book,key))return;
      const result=await request(key,c);
      if(result.status==='stored'){await setRecord(c,cfg,book,'stored');return;}
      if(result.status!=='missing')throw Error('invalid storage status');
      const source=new URL(book.url),origins=[source.protocol+'//'+source.hostname+'/*'];
      if(!await browser.permissions.contains({origins})){await setRecord(c,cfg,book,'missing');return;}
      const response=await fetcher(book.url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'follow',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
      if(response.url){
        const final=new URL(response.url);
        if(!['https:','http:'].includes(final.protocol)||!await browser.permissions.contains({origins:[final.protocol+'//'+final.hostname+'/*']}))throw Error('unapproved source');
      }
      const bytes=await readPdf(response);
      if(!await eligible(c,cfg,book,key)||!await browser.permissions.contains({origins}))return;
      if((await request(key,c,'PUT',bytes)).status!=='stored')throw Error('archive not confirmed');
      await setRecord(c,cfg,book,'stored');
    }catch{await setRecord(c,cfg,book,'error');}
  }
  function sync(){
    if(running)return running;
    const cfg=config;
    if(!cfg?.enabled)return Promise.resolve();
    running=(async()=>{
      const c=await credential();if(!c||!await active(c,cfg))return;
      const {books=[],[LIBRARY_KEY]:catalog}=await storage.get(['books',LIBRARY_KEY]);
      if(catalog?.userId!==cfg.userId||catalog.mode!=='orna_cloud'||catalog.consentRequired)return;
      const state=await snapshot();
      const list=books.filter(b=>b.type!=='local'&&cloudPdfUrl(b)).sort((a,b)=>{
        const at=state.records[a.id],bt=state.records[b.id];
        return (at?.title===a.title?at.checkedAt:0)-(bt?.title===b.title?bt.checkedAt:0);
      });
      // Bound each background pass, rotating through unchecked/oldest records.
      for(const book of list.slice(0,5)){
        if(!await active(c,cfg))break;
        const key=await libraryKey(cfg.userId,{kind:'record',source:'online_pdf',url:book.url});
        await process(c,cfg,book,key);
      }
    })().finally(()=>{running=null;});
    return running;
  }
  async function open(book){
    const c=await credential(),state=await snapshot();
    if(!c||!state.enabled||state.preference!=='cloud'||!cloudPdfUrl(book))return null;
    try{
      const key=await libraryKey(state.userId,{kind:'record',source:'online_pdf',url:book.url});
      const {url}=await request(key,c,'POST',undefined,'/open');
      const u=new URL(url);
      if(u.origin!=='https://swordlab.dev'||u.pathname!=='/api/orna/v1/pdf/'+key+'/content'||!u.searchParams.get('ticket')||u.username||u.password||u.hash||
        (await credential())?.token!==c.token)return null;
      return {url:u.href,scope:state.scope};
    }catch{return null;}
  }
  return {configure,snapshot,sync,open,sessionScope};
}
