import {findTrackedRecord} from './core.mjs';
import {notifyReader} from './reader/mime.mjs';
import {parseDirectReader} from './reader/route.mjs';

function matches(book,tab,route){
  const direct=route&&parseDirectReader(tab?.pendingUrl||tab?.url,route.base);
  if(direct)return direct.accessId===route.accessId&&direct.bookId===book.id&&Number.isInteger(tab.id)&&Number.isInteger(tab.windowId);
  return Number.isInteger(tab?.id)&&Number.isInteger(tab.windowId)&&
    Boolean(findTrackedRecord([book],tab.pendingUrl||tab.url));
}

// Activate a matching tab without navigating or reloading it. A tab may
// close or navigate between query and activation; only fall back to opening
// a new tab if no matching tab remains, not if focusing a live tab fails.
export async function focusOpenRecord(book,api=chrome,assertActive=()=>Promise.resolve(),route){
  const tabs=(await api.tabs.query({})).filter(tab=>matches(book,tab,route))
    .sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0)||Number(b.active)-Number(a.active)||a.id-b.id);
  for(const candidate of tabs){
    let tab;
    try{tab=await api.tabs.get(candidate.id);}catch{continue;}
    if(!matches(book,tab,route))continue;
    if(route&&!parseDirectReader(tab.pendingUrl||tab.url,route.base)){
      const live=await notifyReader(api.runtime,tab.id,'mime-binding');
      if(live?.accessId!==route.accessId||live.recordId!==book.id||live.createdAt!==(book.firstOpenedAt??0))continue;
    }
    try{
      await assertActive();
      const activated=await api.tabs.update(tab.id,{active:true});
      if(!matches(book,activated,route))continue;
      const window=await api.windows.get(activated.windowId);
      await assertActive();
      if(window.state==='minimized')await api.windows.update(window.id,{state:'normal'});
      await assertActive();
      await api.windows.update(window.id,{focused:true});
      return true;
    }catch(error){
      let remaining;
      try{remaining=await api.tabs.get(candidate.id);}catch{/* Closed. */}
      if(matches(book,remaining,route))throw error;
    }
  }
  return false;
}
