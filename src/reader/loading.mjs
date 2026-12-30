export const PDF_BLOCK_SIZE=1024*1024;
export const MAX_DOCUMENT_SIZE=1024**3;
export const WHOLE_CACHE_LIMIT=128*PDF_BLOCK_SIZE;

export function downloadProgress(loaded,total){
  return Number.isFinite(total)&&total>0&&loaded>=0&&loaded<=total?Math.floor(100*loaded/total):null;
}

// Consume only the already authorized stream; no replay or additional request.
export async function readReaderBytes(response,{limit=MAX_DOCUMENT_SIZE,signal,onProgress=()=>{}}={}){
  signal?.throwIfAborted();
  if(!response.ok||!response.body)throw Error('无法读取 PDF。');
  const length=Number(response.headers.get('content-length'));
  const encoding=response.headers.get('content-encoding');
  let total=(!encoding||encoding==='identity')&&Number.isSafeInteger(length)&&length>0?length:null;
  if(total!==null&&total>limit){await response.body.cancel().catch(()=>{});throw Error('无法读取 PDF。');}
  const reader=response.body.getReader(),chunks=[],parts=[];
  let loaded=0,spooled=0;
  const cancel=()=>{void reader.cancel(signal?.reason).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    signal?.throwIfAborted();onProgress({loaded,total});
    for(;;){
      const {done,value}=await reader.read();signal?.throwIfAborted();
      if(done)break;
      loaded+=value.byteLength;
      if(loaded>limit)throw Error('无法读取 PDF。');
      if(total!==null&&loaded>total)total=null;
      chunks.push(value);onProgress({loaded,total});
      // A single-use stream may have no trustworthy length. Hand completed
      // groups to the browser instead of keeping the entire stream in JS.
      if(limit>PDF_BLOCK_SIZE&&(total===null||total>WHOLE_CACHE_LIMIT)&&loaded-spooled>=PDF_BLOCK_SIZE){
        parts.push(new Blob(chunks));
        chunks.length=0;spooled=loaded;
      }
    }
    if(!loaded||total!==null&&loaded!==total)throw Error('无法读取 PDF。');
    if(parts.length){
      const blob=new Blob([...parts,...chunks]);
      async function read(begin,end){
        signal?.throwIfAborted();
        const data=new Uint8Array(await blob.slice(begin,end).arrayBuffer());
        signal?.throwIfAborted();
        return data;
      }
      if(loaded<=WHOLE_CACHE_LIMIT)return read(0,loaded);
      return {length:loaded,chunkSize:PDF_BLOCK_SIZE,initialData:await read(0,PDF_BLOCK_SIZE),read};
    }
    const bytes=new Uint8Array(loaded);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return bytes;
  }finally{
    signal?.removeEventListener('abort',cancel);
    await reader.cancel().catch(()=>{});
  }
}

export function installReaderLoading(doc,t){
  const status=doc.getElementById('status'),label=doc.getElementById('loading-label'),
    detail=doc.getElementById('loading-detail'),workspace=doc.getElementById('workspace');
  const stages={opening:'正在打开 PDF…',download:'正在加载 PDF…',parse:'正在解析 PDF…',render:'正在渲染页面…'};
  let failed=false,finished=false;
  function stage(name,{loaded=0,total=null}={}){
    if(failed||finished)return;
    status.hidden=false;workspace.setAttribute('aria-busy','true');
    if(status.dataset.stage!==name){
      status.dataset.stage=name;label.textContent=t(stages[name]);
      detail.textContent='';
    }else if(label.textContent!==t(stages[name]))label.textContent=t(stages[name]);
    if(name==='download'){
      const value=downloadProgress(loaded,total);
      const text=value!==null?value+'%':loaded>0?(loaded<1048576?Math.ceil(loaded/1024)+' KiB':(loaded/1048576).toFixed(1)+' MiB'):'';
      if(detail.textContent!==text)detail.textContent=text;
    }
  }
  return {stage,complete(){if(!failed){finished=true;status.hidden=true;status.dataset.stage='ready';workspace.setAttribute('aria-busy','false');}},
    error(message){failed=true;status.dataset.stage='error';status.hidden=false;label.textContent=message;detail.hidden=true;workspace.setAttribute('aria-busy','false');}};
}
