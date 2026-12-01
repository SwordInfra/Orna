import {findTrackedRecord,normalizePdfUrl,recordKind} from './core.mjs';

function matches(book,tab){
  return Number.isInteger(tab?.id)&&Number.isInteger(tab.windowId)&&
    Boolean(findTrackedRecord([book],tab.pendingUrl||tab.url));
}

// Activate a matching tab without navigating or reloading it. A tab may
// close or navigate between query and activation; only fall back to opening
// a new tab if no matching tab remains, not if focusing a live tab fails.
export async function focusOpenRecord(book,api=chrome){
  const tabs=(await api.tabs.query({})).filter(tab=>matches(book,tab))
    .sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0)||Number(b.active)-Number(a.active)||a.id-b.id);
  for(const candidate of tabs){
    let tab;
    try{tab=await api.tabs.get(candidate.id);}catch{continue;}
    if(!matches(book,tab))continue;
    try{
      const activated=await api.tabs.update(tab.id,{active:true});
      if(!matches(book,activated))continue;
      const window=await api.windows.get(activated.windowId);
      if(window.state==='minimized')await api.windows.update(window.id,{state:'normal'});
      await api.windows.update(window.id,{focused:true});
      return true;
    }catch(error){
      let remaining;
      try{remaining=await api.tabs.get(candidate.id);}catch{/* Closed. */}
      if(matches(book,remaining))throw error;
    }
  }
  return false;
}

// Read at most one byte to distinguish a restored-but-missing local path
// from an accessible file. Never send a path to the network. Unknown access
// (permission or deadline) can still fall back to native browser navigation.
export async function probeLocalPdf(book,api=chrome,fetcher=fetch){
  if(!book?.tracked||book.type!=='local'||recordKind(book)!=='pdf')return null;
  const url=normalizePdfUrl(book.url);
  if(!url?.startsWith('file:'))return false;
  try{if(!await api.extension?.isAllowedFileSchemeAccess())return null;}catch{return null;}
  const signal=AbortSignal.timeout(500);
  try{
    const response=await fetcher(url,{method:'GET',headers:{Range:'bytes=0-0'},credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal});
    if(response.body)void response.body.cancel().catch(()=>{});
    return response.ok;
  }catch{return signal.aborted?null:false;}
}
