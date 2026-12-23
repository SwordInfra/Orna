import {ACCOUNT_KEY,cloudCredential,credentialScope,sameCredential} from './account-client.mjs';
import {CLOUD_KEY,resetHeaders} from './reading-reset.mjs';
import {LIBRARY_KEY,libraryKey,payload as recordPayload} from './cloud-library.mjs';
import {bookKey} from './record-store.mjs';

const API='https://swordlab.dev/api/orna/v1/annotations/';
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const validRect=r=>Array.isArray(r)&&r.length===5&&Number.isInteger(r[0])&&r[0]>=1&&r[0]<=10000000&&
  r.slice(1).every(x=>Number.isFinite(x)&&Math.abs(x)<=10000000)&&r[1]<r[3]&&r[2]<r[4];
const validItem=m=>m&&typeof m==='object'&&Object.keys(m).length===3&&typeof m.id==='string'&&idPattern.test(m.id)&&
  Number.isInteger(m.color)&&m.color>=0&&m.color<=3&&Array.isArray(m.rects)&&m.rects.length>=1&&m.rects.length<=512&&m.rects.every(validRect);
const fits=({items,version,fingerprint})=>items.length<=100&&
  JSON.stringify({items,version:version+1,fingerprint}).length<=32768; // all validated fields are ASCII
const colors=items=>items.map(({id,color})=>[id,color]);
const failure=error=>({ok:false,error});

// Geometry is immutable. Reapply just local changes since the last acknowledged
// snapshot. Never resurrect a remotely deleted highlight by recoloring it.
function merge(items,base,remote){
  const before=new Map(base),local=new Map(items.map(item=>[item.id,item]));
  const merged=[];
  for(const item of remote){
    const edit=local.get(item.id);
    if(edit)merged.push(before.get(item.id)!==edit.color?edit:item);
    else if(!before.has(item.id))merged.push(item);
    local.delete(item.id);
  }
  for(const item of local.values())if(!before.has(item.id))merged.push(item);
  return merged;
}

export function createPdfAnnotations({storage,store,authorizedFetch,serialize=fn=>fn(),notify=()=>{},onSettingsInvalidated=()=>{}}){
  const timers=new Map(),running=new Map();
  let disposed=false;
  async function context(id,data){
    data??=await storage.get([ACCOUNT_KEY,CLOUD_KEY,LIBRARY_KEY,bookKey(id)]);
    const c=cloudCredential(data[ACCOUNT_KEY]),cfg=data[CLOUD_KEY],catalog=data[LIBRARY_KEY];
    if(disposed||!c?.user?.id||c.activationRequired||c.onlineLeaseBlocked||
       cfg?.mode!=='orna_cloud'||cfg.userId!==c.user.id||cfg.readingReset?.clearing||
       catalog?.mode!=='orna_cloud'||catalog.userId!==cfg.userId||catalog.consentRequired||
       cfg.settingsScope!==await credentialScope(c))return null;
    const book=data[bookKey(id)],pdf=book&&recordPayload(book);
    if(!pdf||pdf.source==='web')return null;
    const key=await libraryKey(cfg.userId,pdf);
    const known=catalog.known?.[key]?.payload;
    if(known?.kind!=='record'||known.source!==pdf.source||known.created_at!==pdf.created_at||
       catalog.deletes?.[key]||catalog.quotaRejected?.[key])return null;
    return {key,c,createdAt:known.created_at,reset:cfg.readingReset?.version};
  }

  async function sync(id,fingerprint,read){
    // Keep network waits outside the library queue. Serialize only the local
    // commit against edits, account resets and catalog membership changes.
    for(let attempt=0;attempt<3&&!disposed;attempt++){
      const row=await store.get(id);
      if(row&&row.fingerprint!==fingerprint)return;
      const write=Boolean(row?.base);
      if(!write&&!read)return;
      const ctx=await context(id);
      if(!ctx||row&&row.createdAt!==ctx.createdAt)return;
      const headers={...resetHeaders(ctx.reset),'X-Orna-Record-Created-At':String(ctx.createdAt),Authorization:'Bearer '+ctx.c.token};
      if(write)headers['Content-Type']='application/json';
      const response=await authorizedFetch(API+ctx.key,{
        method:write?'PUT':'GET',headers,credentials:'omit',redirect:'error',cache:'no-store',
        body:write?JSON.stringify({version:row.version,items:row.items,fingerprint}):undefined,signal:AbortSignal.timeout(12000)
      },ctx.c);
      if(disposed)return;
      if(response.status===413){notify(id,fingerprint,'limit');return;}
      if(!response.ok&&response.status!==409)return;
      const remote=await response.json();
      if(response.status===409&&remote.error!=='annotations_conflict'){
        if(remote.error==='annotations_fingerprint_mismatch')notify(id,fingerprint,'conflict');
        else onSettingsInvalidated();
        return;
      }
      if(!Number.isSafeInteger(remote.version)||remote.version<0||!Array.isArray(remote.items)||
         !remote.items.every(validItem)||new Set(remote.items.map(m=>m.id)).size!==remote.items.length||!fits(remote))return;
      if(remote.fingerprint!==fingerprint&&!(remote.fingerprint===null&&!remote.version&&!remote.items.length)){
        notify(id,fingerprint,'conflict');return;
      }
      const retry=await serialize(async()=>{
        const latest=await context(id);
        if(!latest||latest.key!==ctx.key||latest.createdAt!==ctx.createdAt||latest.reset!==ctx.reset||!sameCredential(ctx.c,latest.c))return;
        const current=await store.get(id);
        if((row&&!current)||current&&(current.fingerprint!==fingerprint||current.createdAt!==ctx.createdAt))return;
        const next={fingerprint,createdAt:ctx.createdAt,version:remote.version,items:remote.items};
        if(current?.base){
          const base=write&&response.ok?colors(row.items):current.base;
          next.items=merge(current.items,base,remote.items);
          if(!fits(next)){notify(id,fingerprint,'limit');return;}
          if(JSON.stringify(next.items)!==JSON.stringify(remote.items))next.base=colors(remote.items);
        }
        if(!current&&!next.items.length||JSON.stringify(current)===JSON.stringify(next))return;
        await store.put(id,next);
        notify(id,fingerprint);
        return next.base&&response.status===409;
      });
      if(!retry)return;
    }
    notify(id,fingerprint,'conflict');
  }
  function start(id,fingerprint,read=false){
    if(disposed)return;
    if(running.has(id))return running.get(id);
    // An interrupted/offline write stays in the durable dirty index.
    const task=sync(id,fingerprint,read).catch(()=>{}).finally(()=>running.delete(id));
    running.set(id,task);
    return task;
  }
  function schedule(id,fingerprint,read){
    clearTimeout(timers.get(id));
    timers.set(id,setTimeout(()=>{
      timers.delete(id);
      const pending=running.get(id);
      if(pending)void pending.then(()=>start(id,fingerprint,read));
      else void start(id,fingerprint,read);
    },read?0:2000));
  }
  async function handle(book,{action,fingerprint,item,id:target}){
    if(disposed||typeof fingerprint!=='string'||!fingerprintPattern.test(fingerprint))return failure('unavailable');
    const id=book.id,createdAt=book.firstOpenedAt??0;
    const existing=await store.get(id);
    const row=existing?.createdAt===createdAt?existing:null;
    if(row&&row.fingerprint!==fingerprint)return failure('conflict');
    const items=row?.items??[];
    if(action==='open'||action==='read'){
      if(action==='open')schedule(id,fingerprint,true);
      return {ok:true,items};
    }
    let changed;
    if(action==='put'&&validItem(item)){
      const old=items.find(m=>m.id===item.id);
      if(old&&JSON.stringify(old.rects)!==JSON.stringify(item.rects))return failure('conflict');
      changed=old?items.map(m=>m===old?item:m):[...items,item];
    }else if(action==='remove'&&typeof target==='string'&&idPattern.test(target)){
      changed=items.filter(m=>m.id!==target);
      if(changed.length===items.length)return {ok:true,items};
    }else return failure('unavailable');
    const next={fingerprint,createdAt,version:row?.version??0,items:changed,base:row?.base??colors(items)};
    if(!fits(next))return failure('limit');
    await store.put(id,next);
    notify(id,fingerprint);
    schedule(id,fingerprint,false);
    return {ok:true,items:changed};
  }
  async function flush(){
    const ids=await store.dirty();
    if(!ids.length||disposed)return;
    // Do not reread a full catalog for every local-only PDF on every alarm.
    const snapshot=await storage.get([ACCOUNT_KEY,CLOUD_KEY,LIBRARY_KEY,...ids.map(bookKey)]);
    for(const id of ids){
      if(disposed)return;
      if(!await context(id,snapshot))continue;
      const row=await store.get(id);
      if(row?.base)await start(id,row.fingerprint);
    }
  }
  function dispose(){
    disposed=true;
    for(const timer of timers.values())clearTimeout(timer);
    timers.clear();
  }
  return {handle,flush,dispose};
}
