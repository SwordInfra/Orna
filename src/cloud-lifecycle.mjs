import {cloudPdfUrl,cloudLocalPdf} from './cloud-progress.mjs';

// Ignore title, time, restore guards and other local metadata changes.
export function changedOnlineIds(before,after){
  const previous=new Map(before.map(b=>[b.id,b.progress?.page]));
  return after.filter(b=>(cloudPdfUrl(b)||cloudLocalPdf(b))&&Number.isSafeInteger(b.progress?.page)&&
    b.progress.page!==previous.get(b.id)).map(b=>b.id);
}

// Queue only locally captured page changes, never cloud-applied pages.
// Dirty pages themselves already live in storage; the periodic alarm is
// the durable fallback if Chromium suspends the worker and loses this timer.
export function createCloudLifecycle(sync,{delay=2000,schedule=setTimeout,cancel=clearTimeout}={}){
  const pending=new Set();
  let timer=null;
  let active=null;
  function mark(ids){
    for(const id of ids)pending.add(id);
    if(!ids.length)return;
    if(timer!==null)cancel(timer);
    timer=schedule(()=>{timer=null;return flush();},delay);
  }
  function flush(){
    if(timer!==null){cancel(timer);timer=null;}
    if(active)return active.then(()=>pending.size?flush():undefined);
    if(!pending.size)return Promise.resolve();
    const ids=[...pending];
    pending.clear();
    active=(async()=>{
      for(let i=0;i<ids.length;i+=20){
        try{await sync(ids.slice(i,i+20));}
        catch{
          for(const id of ids.slice(i))pending.add(id);
          break;
        }
      }
    })().finally(()=>{active=null;});
    return active;
  }
  return {mark,flush};
}
