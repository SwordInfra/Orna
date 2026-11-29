import {ACCOUNT_KEY} from './account-client.mjs';
import {normalizePdfUrl,recordKind} from './core.mjs';

export const CLOUD_KEY='ornaCloudProgressV1';
const API='https://swordlab.dev/api/orna/v1/';
const validPage=n=>Number.isSafeInteger(n)&&n>=1&&n<=10000000;
const keyPattern=/^[A-Za-z0-9_-]{43}$/;
export async function recordKey(userId,book){
  if(!book.tracked||recordKind(book)!=='pdf')return null;
  const url=normalizePdfUrl(book.url,{allowSuffixlessOnline:true});
  if(!url||!/^https?:/.test(url))return null;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['orna-progress-v1',userId,url])));
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
function validRemote(r){
  return r&&typeof r.key==='string'&&keyPattern.test(r.key)&&validPage(r.page)&&Number.isSafeInteger(r.revision)&&r.revision>=1;
}
export function createCloudProgress(browser,fetcher=fetch){
  const storage=browser.storage.local;
  const credential=async()=>{
    const c=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    return c&&keyPattern.test(c.token||'')&&c.expiresAt>Date.now()?c:null;
  };
  async function request(path,token,body){
    const res=await fetcher(API+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(res.status===401)return null;
    if(!res.ok)throw Error('Cloud sync unavailable');
    return res.json();
  }
  async function principal(c){
    if(!c)return null;
    const res=await request('account/me',c.token);
    return typeof res?.user?.id==='string'&&res.user.id?res.user.id:null;
  }
  async function status(){
    const cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
    if(!cfg)return {state:'disabled',lastSyncAt:null};
    const c=await credential(),userId=await principal(c);
    return {state:!userId?'signed-out':userId!==cfg.userId?'account-changed':'enabled',lastSyncAt:cfg.lastSyncAt||null};
  }
  async function enable(){
    const c=await credential(),userId=await principal(c);
    if(!userId||(await credential())?.token!==c.token)throw Error('Sign in required');
    const cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
    if(cfg?.userId!==userId)await storage.set({[CLOUD_KEY]:{userId,deviceId:crypto.randomUUID(),known:{},cursor:0}});
    return status();
  }
  async function disable(){await storage.remove(CLOUD_KEY);return status();}
  // Caller serializes all library and sync mutations using the background queue.
  async function sync(){
    const {books=[],[CLOUD_KEY]:cfg}=await storage.get(['books',CLOUD_KEY]);
    if(!cfg)return {state:'disabled'};
    const c=await credential();
    if(!c)return {state:'signed-out'};
    const userId=await principal(c);
    if(!userId)return {state:'signed-out'};
    if(userId!==cfg.userId)return {state:'account-changed'};
    const entries=(await Promise.all(books.map(async b=>({book:b,key:await recordKey(userId,b)})))).filter(e=>e.key);
    const counts=new Map();
    for(const {key} of entries)counts.set(key,(counts.get(key)||0)+1);
    const eligible=entries.filter(e=>counts.get(e.key)===1).sort((a,b)=>a.key.localeCompare(b.key));
    if(!eligible.length)return {state:'enabled',lastSyncAt:cfg.lastSyncAt||null};
    const start=(cfg.cursor||0)%eligible.length, batch=eligible.slice(start,start+20);
    const active=async()=>(await credential())?.token===c.token&&(await storage.get(CLOUD_KEY))[CLOUD_KEY]?.userId===userId;
    if(!await active())return {state:'signed-out'};
    const pulled=await request('progress/pull',c.token,{keys:batch.map(e=>e.key)});
    if(!pulled)return {state:'signed-out'};
    if(!Array.isArray(pulled.records)||pulled.records.some(r=>!validRemote(r)||!batch.some(e=>e.key===r.key))||new Set(pulled.records.map(r=>r.key)).size!==pulled.records.length)throw Error('Invalid cloud response');
    const remote=new Map(pulled.records.map(r=>[r.key,r])),known=Object.fromEntries(eligible.filter(e=>cfg.known?.[e.key]?.bookId===e.book.id).map(e=>[e.key,cfg.known[e.key]]));
    const replacements=new Map(), changes=[];
    const accept=(entry,r)=>{
      const {book,key}=entry;
      if(book.progress?.page!==r.page){
        const next={...book,progress:{version:2,page:r.page,updatedAt:Math.max(Date.now(),(book.progress?.updatedAt||0)+1)},nativeProgressRestore:'pending'};
        delete next.nativeProgressSample;
        replacements.set(book.id,next);
      }
      known[key]={bookId:book.id,page:r.page,revision:r.revision};
    };
    for(const entry of batch){
      const {book,key}=entry,r=remote.get(key),previous=known[key],page=book.progress?.page;
      // Initial attach or a newer cloud version: server wins. Only actual
      // local page changes against the observed revision are candidates.
      if(r&&(!previous||previous.revision!==r.revision)){accept(entry,r);continue;}
      if(r&&(!validPage(page)||page===r.page)){accept(entry,r);continue;}
      if(!validPage(page))continue;
      changes.push({key,page,base_revision:r?.revision||0,device_id:cfg.deviceId,mutation_id:crypto.randomUUID()});
    }
    if(changes.length){
      if(!await active())return {state:'signed-out'};
      const pushed=await request('progress/push',c.token,{changes});
      if(!pushed)return {state:'signed-out'};
      if(!Array.isArray(pushed.results)||pushed.results.length!==changes.length||new Set(pushed.results.map(r=>r.key)).size!==changes.length)throw Error('Invalid cloud response');
      for(const result of pushed.results){
        const entry=batch.find(e=>e.key===result.key);
        if(!entry||!changes.some(c=>c.key===result.key)||!['applied','conflict','quota'].includes(result.status))throw Error('Invalid cloud response');
        if(result.status==='quota')throw Error('Cloud progress quota reached');
        if(!validRemote(result.record)||result.record.key!==result.key)throw Error('Invalid cloud response');
        accept(entry,result.record);
      }
    }
    if(!await active())return {state:'signed-out'};
    const lastSyncAt=Date.now();
    await storage.set({[CLOUD_KEY]:{...cfg,known,cursor:(start+batch.length)%eligible.length,lastSyncAt},...(replacements.size?{books:books.map(b=>replacements.get(b.id)||b)}:{})});
    return {state:'enabled',lastSyncAt};
  }
  return {status,enable,disable,sync};
}
