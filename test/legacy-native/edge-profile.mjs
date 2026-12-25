// Edge has no public extension API for its profile path. Confirm ownership
// before reading any native progress DB: a fresh nonce written to this
// extension's own storage must occur in its active LevelDB journal.
// Never inspect other extensions, browser preferences, cookies or history.
import {edgeDatabaseUrl} from './native-progress.mjs';
import {browserKind} from './browser/identity.mjs';

const HOME_LAYOUTS = {
  mac: {root:'file:///Users/', suffix:'Library/Application%20Support/Microsoft%20Edge/'},
  linux: {root:'file:///home/', suffix:'.config/microsoft-edge/'}
};
const MAX_LIST_BYTES=256*1024;
const MAX_LOG_BYTES=8*1024*1024;
const MAX_HOMES=32;
const MAX_PROFILES=32;
const RETRY_MS=120000;
const SAFE_NAME=/^[^./\\\0][^/\\\0]*$/;
const PROFILE_NAME=/^(Default|Profile [0-9]+)$/;
const LOG_NAME=/^[0-9]{6,}\.log$/;

export function parseDirectoryListing(html) {
  const rows=[];
  // Chromium's file directory listing is generated HTML. Parse the JSON
  // arguments as inert data, never execute any script from the listing.
  for(const match of html.matchAll(/<script>addRow\(([^\r\n]*?)\);<\/script>/g)){
    try {
      const [name,,directory,size]=JSON.parse('['+match[1]+']');
      if(typeof name!=='string'||!SAFE_NAME.test(name)||name.length>255)continue;
      if((directory!==0&&directory!==1)||!Number.isSafeInteger(size)||size<0)continue;
      rows.push({name,directory:directory===1,size});
    } catch { /* Not a Chromium directory entry. */ }
  }
  return rows;
}

async function readLocal(url, limit, fetcher, signal, directory=false) {
  const response=await fetcher(url,{cache:'no-store',signal});
  // Chromium/Edge generated file-directory listings have status 0 and a
  // readable body. Normal local files require a successful status.
  if((!response.ok&&!(directory&&response.status===0))
    ||Number(response.headers.get('content-length'))>limit)throw Error('Local resource unavailable');
  const reader=response.body?.getReader();
  if(!reader)throw Error('Local resource unavailable');
  const chunks=[];let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>limit)throw Error('Local resource too large');
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const result=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}
  return result;
}

function userHomeHints(books,layout){
  const homes=new Set();
  for(const book of books){
    if(!book.tracked)continue;
    try{
      const url=new URL(book.url);
      if(!url.href.startsWith(layout.root)||url.protocol!=='file:'||url.host)continue;
      const component=url.href.slice(layout.root.length).split('/')[0];
      const name=decodeURIComponent(component);
      if(SAFE_NAME.test(name)&&name.length<=255&&name!=='Shared')homes.add(layout.root+encodeURIComponent(name)+'/');
      if(homes.size>=MAX_HOMES)break;
    }catch{/* Invalid saved URL is not a discovery hint. */}
  }
  return homes;
}

export async function findEdgeProfile({os,books=[],hint,extensionId,marker,fetcher=fetch,signal:externalSignal}){
  const layout=HOME_LAYOUTS[os];
  if(!layout||!/^[a-p]{32}$/.test(extensionId)||typeof marker!=='string'||!marker)return null;
  const deadline=AbortSignal.timeout(6500);
  const signal=externalSignal?AbortSignal.any([externalSignal,deadline]):deadline;
  const decoder=new TextDecoder();
  const checked=new Set();
  async function list(url){
    if(signal.aborted)return [];
    try{return parseDirectoryListing(decoder.decode(await readLocal(url,MAX_LIST_BYTES,fetcher,signal,true)));}
    catch{return [];}
  }
  async function verify(profile){
    if(signal.aborted||checked.has(profile)||checked.size>=MAX_PROFILES)return null;
    checked.add(profile);
    const dir=profile+'Local%20Extension%20Settings/'+extensionId+'/';
    const logs=(await list(dir)).filter(r=>!r.directory&&LOG_NAME.test(r.name)&&r.size<=MAX_LOG_BYTES)
      .sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true})).slice(0,2);
    for(const log of logs){
      try{
        const bytes=await readLocal(dir+log.name,MAX_LOG_BYTES,fetcher,signal);
        // Only look for our own newly written random marker. Nothing from
        // other profiles' extension journals is retained or decoded as records.
        if(decoder.decode(bytes).includes(marker))return profile+'Pdf/pdfSQLite';
      }catch{/* A locked, missing or rotated journal is not proof of identity. */}
    }
    return null;
  }
  if(typeof hint==='string'){
    try{
      if(edgeDatabaseUrl(hint)===hint&&!/%2f|%5c/i.test(hint)){
        const match=await verify(new URL('../',hint).href);
        if(match)return match;
      }
    }catch{/* Old debug/manual paths are hints, never trusted. */}
  }
  const homes=userHomeHints(books,layout);
  const visitedHomes=new Set();
  async function visit(home){
    if(visitedHomes.has(home)||visitedHomes.size>=MAX_HOMES||signal.aborted)return null;
    visitedHomes.add(home);
    const base=home+layout.suffix;
    const profiles=await list(base);
    const names=new Set(['Default',...profiles.filter(r=>r.directory&&PROFILE_NAME.test(r.name)).map(r=>r.name)]);
    for(const name of names){
      const match=await verify(base+encodeURIComponent(name)+'/');
      if(match)return match;
      if(signal.aborted||checked.size>=MAX_PROFILES)break;
    }
    return null;
  }
  for(const home of homes){const match=await visit(home);if(match)return match;}
  // For online-only libraries, enumerate just the conventional home root;
  // never recurse through home folders or search the filesystem.
  for(const row of await list(layout.root)){
    if(!row.directory||row.name==='Shared')continue;
    const match=await visit(layout.root+encodeURIComponent(row.name)+'/');
    if(match)return match;
    if(visitedHomes.size>=MAX_HOMES||checked.size>=MAX_PROFILES||signal.aborted)break;
  }
  return null;
}

// The positive cache is session-local: a previous run's disk path is only a
// hint and must be proven with a fresh marker after restart. Negative
// results are throttled. The caller serializes this with book writes.
export async function resolveEdgeProgressDb(books,{api=chrome,userAgent=globalThis.navigator?.userAgent||'',fetcher=fetch,now=Date.now(),signal}={}){
  signal?.throwIfAborted();
  if(browserKind(userAgent)!=='edge'||!books.some(b=>b.tracked&&b.kind!=='web'))return null;
  if(!await api.extension.isAllowedFileSchemeAccess())return null;
  const {os}=await api.runtime.getPlatformInfo();
  if(!HOME_LAYOUTS[os])return null;
  const {nativeProgressDiscovery:cached}=await api.storage.session.get('nativeProgressDiscovery');
  if(cached?.db)return cached.db;
  if(cached?.retryAt>now)return null;
  const {nativeProgressDb:hint}=await api.storage.local.get('nativeProgressDb');
  const marker='wl-profile-'+crypto.randomUUID();
  await api.storage.local.set({nativeProgressProfileMarker:marker});
  const db=await findEdgeProfile({os,books,hint,extensionId:api.runtime.id,marker,fetcher,signal});
  signal?.throwIfAborted();
  if(db){
    await api.storage.local.set({nativeProgressDb:db});
    await api.storage.session.set({nativeProgressDiscovery:{db}});
  }else{
    await api.storage.session.set({nativeProgressDiscovery:{retryAt:now+RETRY_MS}});
  }
  return db;
}
