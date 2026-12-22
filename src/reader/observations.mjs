import {pageFromAnchor} from './model.mjs';
import {validPage} from '../pdf-progress.mjs';

export function readerInitialObservation(source,total,saved){
  const anchor=pageFromAnchor(source,total);
  return {page:anchor??(validPage(saved)&&saved<=total?saved:1),observe:anchor!==null&&anchor!==saved};
}

// An explicit PDF page is a one-time navigation, not the resume position.
// Call only after first paint so failed downloads and permission retries keep it.
export function consumeReaderAnchor(source,total,{location,history}=globalThis){
  if(location.href!==source||pageFromAnchor(source,total)===null)return;
  const url=new URL(source),fragment=new URLSearchParams(url.hash.slice(1));
  fragment.delete('page');
  url.hash=fragment.toString();
  try{history.replaceState(history.state,'',url.href);}
  catch{/* History updates can be refused during navigation. Keep reading. */}
}

// A bounded coalescing window, not a trailing debounce: continuous scrolling
// cannot starve persistence. Retry the newest failed observation only, retaining
// its actual operation time. The serialized record service fences old writes.
export function createReaderObservations({send,now=Date.now,schedule=setTimeout,cancel=clearTimeout,delay=180,retryDelay=400,maxRetries=3}){
  let timer=null,pending=null,latest=0,closed=false;
  function clear(){if(timer!==null){cancel(timer);timer=null;}}
  function arm(ms){if(!closed&&timer===null)timer=schedule(()=>{timer=null;flush();},ms);}
  function flush(){
    clear();
    const entry=pending;pending=null;
    if(!entry||closed)return;
    function retry(){
      if(closed||entry.sequence!==latest||entry.retries>=maxRetries)return;
      pending={...entry,retries:entry.retries+1};arm(retryDelay);
    }
    try{Promise.resolve(send(entry.sample)).then(result=>{if(result?.ok!==true)retry();},retry);}
    catch{retry();}
  }
  function capture(page){
    if(closed||!validPage(page))return;
    pending={sequence:++latest,retries:0,sample:{page,operationAt:now()}};
    arm(delay);
  }
  function close({flush:write=false}={}){
    if(closed)return;
    if(write)flush();
    closed=true;clear();pending=null;
  }
  return {capture,flush,close};
}
