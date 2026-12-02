import {recordKind} from './core.mjs';
import {MAX_PDF_PAGE,validPage,pageProgress} from './pdf-progress.mjs';

// Observed on Edge 158, not a public/stable browser API. Use the escaped URL
// host/path/query, Chromium PersistentHash and padded Base32 of decimal hash.
export function edgePdfRecordId(raw) {
  const u=new URL(raw);
  const b=new TextEncoder().encode(u.host+u.pathname+u.search),n=b.length;
  let h=n>>>0,i=0,tmp;
  const u16=j=>b[j]|b[j+1]<<8, s8=j=>(b[j]<<24)>>24;
  for(;i+4<=n;i+=4){h=(h+u16(i))>>>0;tmp=((u16(i+2)<<11)^h)>>>0;h=((h<<16)^tmp)>>>0;h=(h+(h>>>11))>>>0;}
  switch(n-i){
    case 3:h=(h+u16(i))>>>0;h=(h^(h<<16)^(s8(i+2)<<18))>>>0;h=(h+(h>>>11))>>>0;break;
    case 2:h=(h+u16(i))>>>0;h=(h^(h<<11))>>>0;h=(h+(h>>>17))>>>0;break;
    case 1:h=(h+s8(i))>>>0;h=(h^(h<<10))>>>0;h=(h+(h>>>1))>>>0;
  }
  h=(h^(h<<3))>>>0;h=(h+(h>>>5))>>>0;h=(h^(h<<4))>>>0;h=(h+(h>>>17))>>>0;h=(h^(h<<25))>>>0;h=(h+(h>>>6))>>>0;
  let value=0,bits=0,out='';
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  for(const c of String(h)){value=(value<<8)|c.charCodeAt(0);bits+=8;while(bits>=5){bits-=5;out+=alphabet[(value>>>bits)&31];}}
  if(bits)out+=alphabet[(value<<(5-bits))&31];
  return out.padEnd(Math.ceil(out.length/8)*8,'=');
}

const DB_ERROR='无法读取 Edge 阅读进度数据库，请检查路径、文件访问授权或浏览器版本。';
const MAX_BYTES=16*1024*1024;
const MAX_PAGE=MAX_PDF_PAGE;
function localFileUrl(raw) {
  const input=typeof raw==='string'?raw.trim():'';
  if(!input || input.length>4096)throw Error('请输入有效的本地文件路径。');
  let url;
  try{
    if(input.startsWith('/')){
      if(input.split('/').some(part=>part==='.'||part==='..'))throw Error();
      url=new URL('file://'+input.split('/').map(encodeURIComponent).join('/'));
    }else if(/^file:\/\//i.test(input)){
      if(/(?:^|\/)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|$)/i.test(input))throw Error();
      url=new URL(input);
    }else throw Error();
    if(url.protocol!=='file:'||url.host||url.username||url.password||url.search||url.hash||!url.pathname.startsWith('/'))throw Error();
    if(decodeURIComponent(url.pathname).includes('\0'))throw Error();
  }catch{throw Error('请输入有效的本地文件路径。');}
  return url;
}

export function edgeDatabaseUrl(raw){
  const url=localFileUrl(raw);
  if(!url.pathname.endsWith('/Pdf/pdfSQLite')){
    url.pathname=url.pathname.replace(/\/+$/,'')+'/Pdf/pdfSQLite';
  }
  return url.href;
}

// Read only table b-tree pages for the known Edge schema; never expose other
// rows. Unsupported/corrupt SQLite data is rejected instead of guessed.
export function parseEdgeProgress(bytes,keys){
  const a=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),d=new DataView(a.buffer,a.byteOffset,a.byteLength);
  const dec=new TextDecoder('utf-8',{fatal:true});
  const check=ok=>{if(!ok)throw Error(DB_ERROR);};
  check(a.length>=100&&a.length<=MAX_BYTES&&dec.decode(a.slice(0,16))==='SQLite format 3\0');
  const rawSize=d.getUint16(16),pageSize=rawSize===1?65536:rawSize,usable=pageSize-a[20],pageCount=a.length/pageSize;
  check(pageSize>=512&&pageSize<=65536&&(pageSize&(pageSize-1))===0&&Number.isInteger(pageCount)&&pageCount>=1&&usable>=480);
  check(d.getUint32(56)===1&&a[18]===1&&a[19]===1);
  check(d.getUint32(24)===d.getUint32(92)&&d.getUint32(28)===pageCount);
  function varint(buf,p,limit=buf.length){
    let v=0n;
    for(let i=0;i<9;i++){check(p+i<limit);const x=buf[p+i];v=(v<<BigInt(i===8?8:7))|BigInt(i===8?x:x&127);if(i===8||!(x&128)){check(v<=BigInt(Number.MAX_SAFE_INTEGER));return [Number(v),p+i+1];}}
  }
  const base=p=>{check(Number.isInteger(p)&&p>=1&&p<=pageCount);return (p-1)*pageSize;};
  function record(buf){
    let [end,p]=varint(buf,0),types=[];
    check(end>=p&&end<=buf.length);
    while(p<end){let t;[t,p]=varint(buf,p,end);types.push(t);check(types.length<=32);}
    check(p===end);
    let offset=end;
    const result=types.map(t=>{
      const n=t===0||t===8||t===9?0:t<=6?[0,1,2,3,4,6,8][t]:t===7?8:t>=12?Math.floor((t-12)/2):-1;
      check(n>=0&&offset+n<=buf.length);
      const b=buf.subarray(offset,offset+n);offset+=n;
      if(t===0)return null;if(t===8||t===9)return t-8;
      if(t===7)return new DataView(b.buffer,b.byteOffset,8).getFloat64(0);
      if(t>=12)return t%2?dec.decode(b):b;
      let v=0n;for(const x of b)v=(v<<8n)|BigInt(x);
      if(n&&(b[0]&128))v-=1n<<BigInt(n*8);
      return Number(v);
    });
    check(offset===buf.length);
    return result;
  }
  function* rows(root){
    const seen=new Set();
    function* walk(page,depth){
      check(depth<=32&&!seen.has(page));seen.add(page);
      const st=base(page),head=st+(page===1?100:0),type=a[head],num=d.getUint16(head+3),end=st+usable;
      check(type===5||type===13);
      const hdr=type===5?12:8,pointers=head+hdr+num*2;
      check(pointers<=end);
      const offsets=new Set();
      for(let i=0;i<num;i++){
        const off=d.getUint16(head+hdr+2*i),cell=st+off;
        check(cell>=pointers&&cell<end&&!offsets.has(off));offsets.add(off);
        if(type===5){check(cell+4<=end);yield* walk(d.getUint32(cell),depth+1);continue;}
        let [n,p]=varint(a,cell,end);[,p]=varint(a,p,end);
        check(n<=65536);
        const max=usable-35,min=Math.floor((usable-12)*32/255)-23;
        let local=n<=max?n:min+(n-min)%(usable-4);if(local>max&&n>max)local=min;
        check(p+local<=end);
        const buf=new Uint8Array(n);buf.set(a.subarray(p,p+local));
        let got=local;
        if(got<n){
          check(p+local+4<=end);let next=d.getUint32(p+local);
          while(got<n){
            check(next&&!seen.has(next));seen.add(next);
            const s=base(next),size=Math.min(n-got,usable-4);
            buf.set(a.subarray(s+4,s+4+size),got);got+=size;next=d.getUint32(s);
          }
          check(next===0);
        }
        yield record(buf);
      }
      if(type===5)yield* walk(d.getUint32(head+8),depth+1);
    }
    yield* walk(root,0);
  }
  let root;
  for(const r of rows(1)){
    if(r[0]==='table'&&r[1]==='pdf_view_recovery_data'){
      check(typeof r[4]==='string'&&/\(\s*url\s+LONGVARCHAR\s+PRIMARY\s+KEY\s*,\s*view_info_data\s+BLOB\s*,\s*date_modified\s+REAL\s+NOT\s+NULL\s*\)/i.test(r[4]));
      root=r[3];break;
    }
  }
  check(root);
  const result=new Map();
  for(const r of rows(root)){
    if(!keys.has(r[0]))continue;
    check(r.length===3&&!result.has(r[0]));
    const info=JSON.parse(typeof r[1]==='string'?r[1]:dec.decode(r[1]));
    check(Number.isSafeInteger(info.page_index)&&info.page_index>=0&&info.page_index<MAX_PAGE);
    check(typeof r[2]==='number'&&Number.isFinite(r[2])&&r[2]>=0);
    result.set(r[0],{page:info.page_index+1,stamp:r[2]});
  }
  return result;
}

export async function fetchNativeSnapshot(url,keys,fetcher=fetch,signal){
  if(edgeDatabaseUrl(url)!==url||!new URL(url).pathname.endsWith('/Pdf/pdfSQLite'))throw Error(DB_ERROR);
  // Bound memory and timeout, and require two identical reads. This is a
  // best-effort rollback-journal snapshot, never a transaction with Edge.
  async function read(){
    signal?.throwIfAborted();
    const deadline=AbortSignal.timeout(3500);
    const response=await fetcher(url,{cache:'no-store',signal:signal?AbortSignal.any([signal,deadline]):deadline});
    if(!response.ok||Number(response.headers.get('content-length'))>MAX_BYTES)throw Error(DB_ERROR);
    const reader=response.body?.getReader();
    if(!reader)throw Error(DB_ERROR);
    const chunks=[];let total=0;
    try{
      while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>MAX_BYTES)throw Error(DB_ERROR);chunks.push(value);}
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    const out=new Uint8Array(total);let offset=0;for(const c of chunks){out.set(c,offset);offset+=c.length;}
    return out;
  }
  try{
    const first=await read(),second=await read();
    if(first.length!==second.length||first.some((x,i)=>x!==second[i]))throw Error(DB_ERROR);
    signal?.throwIfAborted();
    return parseEdgeProgress(second,keys);
  }catch{throw Error(DB_ERROR);}
}

function nativeKeys(book){
  const keys=book.url?[edgePdfRecordId(book.url)]:[];
  if(typeof book.cloudReader?.nativeKey==='string')keys.push(book.cloudReader.nativeKey);
  return [...new Set(keys)];
}
export function progressKeys(books){
  return new Set(books.filter(b=>b.tracked&&(b.url||b.cloudReader?.nativeKey)&&recordKind(b)==='pdf').flatMap(nativeKeys));
}

export function applyNativeProgress(books,samples,now=Date.now(),sampledKeys){
  // A 32-bit native key can collide. Never assign one row to two saved URLs.
  const counts=new Map();
  for(const b of books)if(b.tracked&&(b.url||b.cloudReader?.nativeKey)&&recordKind(b)==='pdf'){for(const key of nativeKeys(b))counts.set(key,(counts.get(key)||0)+1);}
  let changed=false;
  const next=books.map(book=>{
    if(!book.tracked||(!book.url&&!book.cloudReader?.nativeKey)||recordKind(book)!=='pdf')return book;
    const keys=nativeKeys(book).filter(key=>counts.get(key)===1);
    if(!keys.length)return book;
    const handoff=book.nativeProgressRestore==='armed'&&book.nativeProgressRestoreSource==='url-handoff';
    // During a URL handoff only the destination reader may confirm the
    // restored page. Other native rows still belong to the previous reader.
    const target=book.nativeReaderKey;
    const available=handoff&&target?keys.filter(key=>key===target):keys;
    const selected=available.map(key=>({key,row:samples.get(key)})).filter(e=>e.row).sort((a,b)=>b.row.stamp-a.row.stamp)[0];
    const row=selected?.row;
    if(row&&!validPage(row.page))return book;
    const sample=row??null;
    const previous=book.nativeProgressSample;
    // A freshly issued ticket has no native row yet. Never fall back to a stale source row.
    if(!handoff&&(book.cloudReader||book.nativeReaderKey)&&row&&previous&&row.stamp<previous.stamp)return book;
    const same=previous===sample||Boolean(previous&&sample&&previous.stamp===sample.stamp&&previous.page===sample.page);
    const observe=()=>{if(same)return book;changed=true;return {...book,nativeProgressSample:sample};};
    if(book.nativeProgressRestore==='pending'){
      // Remember the latest destination-device baseline without changing the
      // imported page. An explicit Continue reading must precede updates.
      return observe();
    }
    if(handoff){
      // Edge may first persist page 1 while loading a fresh URL, even after
      // navigation supplied #page=N. Never publish that ambiguous sample
      // before a real restore or a different subsequent page is observed.
      // A successful post-open read can prove absence even if the
      // destination database was unavailable before the reader opened.
      // Never reset an existing baseline or infer absence from partial reads.
      if(!row)return previous===undefined&&available.length===1&&sampledKeys?.has(available[0])?observe():book;
      if(row.page===book.progress?.page){
        changed=true;const out={...book,nativeProgressSample:row};
        delete out.nativeProgressRestore;delete out.nativeProgressRestoreSource;return out;
      }
      if(previous&&row.stamp<previous.stamp)return book;
      if(row.page===1&&book.progress?.page>1)return observe();
      if(previous===undefined||same)return observe();
      changed=true;
      const out={...book,nativeProgressSample:row,progress:pageProgress(book.progress,row.page,now)};
      delete out.nativeProgressRestore;delete out.nativeProgressRestoreSource;return out;
    }
    if(book.nativeProgressRestore==='armed'){
      // Edge does not necessarily persist the restored page itself. A
      // matching page confirms recovery; otherwise require a changed row
      // relative to a successful pre-open snapshot (null means no row).
      if(row?.page===book.progress?.page){
        changed=true;const out={...book,nativeProgressSample:row};delete out.nativeProgressRestore;delete out.nativeProgressRestoreSource;return out;
      }
      if(previous===undefined)return observe();
      if(!row||same)return book;
      changed=true;
      const out={...book,nativeProgressSample:row,progress:pageProgress(book.progress,row.page,now)};
      delete out.nativeProgressRestore;delete out.nativeProgressRestoreSource;return out;
    }
    if(!row||same)return book;
    changed=true;
    return {...book,nativeProgressSample:row,...(book.nativeReaderKey?{nativeReaderKey:selected.key}:{}),
      ...(book.progress?.page===row.page?{}:{progress:pageProgress(book.progress,row.page,now)})};
  });
  return changed?next:books;
}
export function markImportedProgress(previous,next){
  const old=new Map(previous.map(b=>[b.id,b]));
  return next.map(b=>{
    const p=old.get(b.id);
    if(recordKind(b)!=='pdf'||!b.progress||(p?.progress&&b.progress.updatedAt<=p.progress.updatedAt))return b;
    const out={...b,nativeProgressRestore:'pending',nativeProgressRestoreSource:'import'};delete out.nativeProgressSample;return out;
  });
}
export function armRestore(book,baselineKnown=true){
  if(book.nativeProgressRestore!=='pending'&&book.nativeProgressRestore!=='armed')return book;
  const out={...book,nativeProgressRestore:'armed'};
  if(!baselineKnown)delete out.nativeProgressSample;
  return out;
}
// A different signed URL is a different Edge database key, even when the
// file contents and logical Orna record are identical.
// A signed destination is often absent from the previous reader snapshot.
// Only a successful read of its exact key proves a missing native row.
export async function sampleReaderDestination(native,book,targetUrl,refreshed,{signal}={}){
  if(!book.progress)return refreshed;
  const key=native.recordKey(targetUrl);
  if(refreshed.sampledKeys?.has(key))return refreshed;
  const deadline=AbortSignal.timeout(250);
  const bounded=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    bounded.throwIfAborted();
    const db=await native.discover([book],{signal:bounded});
    if(!db)return refreshed;
    const rows=await native.read(db,new Set([key]),undefined,bounded);
    bounded.throwIfAborted();
    const samples=new Map(refreshed.samples||[]);
    if(rows.has(key))samples.set(key,rows.get(key));else samples.delete(key);
    return {...refreshed,sampled:true,samples,sampledKeys:new Set([...(refreshed.sampledKeys||[]),key])};
  }catch{return refreshed;}
}

export function prepareReaderHandoff(book,targetUrl,alias,samples,baselineKnown=true,sampledKeys){
  if(recordKind(book)!=='pdf')return book;
  const destination=edgePdfRecordId(targetUrl);
  const previous=book.nativeReaderKey||book.cloudReader?.nativeKey||(book.url?edgePdfRecordId(book.url):null);
  const aliased=alias?{...book,cloudReader:alias}:book;
  if(destination===previous)return armRestore(aliased,baselineKnown);
  const out={...aliased,nativeReaderKey:destination};
  if(!alias)delete out.cloudReader;
  delete out.nativeProgressSample;
  if(book.progress){
    out.nativeProgressRestore='armed';
    out.nativeProgressRestoreSource='url-handoff';
    // A pre-open row is only useful when it was actually sampled.
    if(samples?.has(destination))out.nativeProgressSample=samples.get(destination);
    else if(baselineKnown&&sampledKeys?.has(destination))out.nativeProgressSample=null;
  }
  return out;
}
export function readingUrl(book){
  if(!book.url||recordKind(book)!=='pdf'||!validPage(book.progress?.page))return book.url;
  const url=new URL(book.url);url.hash='page='+book.progress.page;return url.href;
}
