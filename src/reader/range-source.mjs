import {readReaderBytes,PDF_BLOCK_SIZE,MAX_DOCUMENT_SIZE} from './loading.mjs';
const invalid=()=>Error('无法读取 PDF。');

async function validator(response){
  const tag=response.headers.get('etag');
  if(!/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag??''))return;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(tag));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

// Only for the worker's validated, reusable object URL. Never replay a
// browser stream or a one-use provider ticket. The URL remains in this tab.
export async function openCloudRanges({getUrl,renew,current,signal,onProgress,cached,fetcher=fetch}){
  const chunkSize=PDF_BLOCK_SIZE;
  let refreshing;
  async function authorize(){
    signal.throwIfAborted();
    if(!await current())throw invalid();
    signal.throwIfAborted();
  }
  async function request(begin,end){
    const options={signal,credentials:'omit',
      redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'};
    if(begin!==undefined)options.headers={Range:'bytes='+begin+'-'+(end-1)};
    await authorize();
    const url=getUrl();
    const response=await fetcher(url,options);
    if(response.status!==401&&response.status!==403)return response;
    await response.body?.cancel().catch(()=>{});
    // Coalesce concurrent expired requests. The caller verifies the renewed
    // grant still names this record, version and immutable object.
    if(getUrl()===url){
      refreshing??=renew().finally(()=>{refreshing=null;});
      await refreshing;
    }
    await authorize();
    return fetcher(getUrl(),options);
  }
  async function part(begin,expected){
    let response=await request(begin,Math.min(begin+chunkSize,expected?.length??chunkSize));
    try{
      async function whole(){
        if(response.status!==200||response.headers.has('content-range'))throw invalid();
        const complete=await readReaderBytes(response,{signal,onProgress});
        await authorize();
        return {complete};
      }
      if(!expected&&response.status===200)return await whole();
      const range=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range')??'');
      const encoding=response.headers.get('content-encoding');
      if(response.status!==206||!range||Number(range[1])!==begin||encoding&&encoding!=='identity')throw invalid();
      const length=Number(range[3]),size=Math.min(chunkSize,length-begin);
      if(!Number.isSafeInteger(length)||length>MAX_DOCUMENT_SIZE||size<=0||
         Number(range[2])!==begin+size-1||expected&&length!==expected.length||
         response.headers.has('content-length')&&Number(response.headers.get('content-length'))!==size)throw invalid();
      const etagHash=length>chunkSize?await validator(response):undefined;
      if(expected&&expected.etagHash!==etagHash)throw invalid();
      if(!expected&&length>chunkSize&&!etagHash){
        // An unversioned first response cannot safely be joined to a later
        // response. Discard it before asking for a single representation.
        await response.body?.cancel().catch(()=>{});
        response=await request();
        return await whole();
      }
      const data=await readReaderBytes(response,{limit:size,signal});
      if(data.length!==size)throw invalid();
      await authorize();
      return {length,etagHash,initialData:data};
    }catch(error){
      await response.body?.cancel().catch(()=>{});
      throw error;
    }
  }
  if(cached&&(cached.chunkSize!==chunkSize||cached.initialData.length!==chunkSize||
      !Number.isSafeInteger(cached.length)||cached.length<=chunkSize||cached.length>MAX_DOCUMENT_SIZE||
      !/^[a-f0-9]{64}$/.test(cached.etagHash)))return;
  const {length,etagHash,initialData,complete}=cached??await part(0);
  if(complete)return complete;
  if(initialData.length===length)return initialData;
  return {length,chunkSize,initialData,etagHash,async read(begin,end){
    if(!Number.isSafeInteger(begin)||begin<0||begin>=length||begin%chunkSize||
       end!==Math.min(begin+chunkSize,length))throw invalid();
    return (await part(begin,{length,etagHash})).initialData;
  }};
}
