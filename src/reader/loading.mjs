export const READER_BYTE_LIMIT=128*1024*1024;

export function downloadProgress(loaded,total){
  return Number.isFinite(total)&&total>0&&loaded>=0&&loaded<=total?Math.floor(100*loaded/total):null;
}

// Consume only the already authorized stream; no replay or additional request.
export async function readReaderBytes(response,{limit=READER_BYTE_LIMIT,signal,onProgress=()=>{}}={}){
  signal?.throwIfAborted();
  if(!response.ok||!response.body)throw Error('无法读取 PDF。');
  const length=Number(response.headers.get('content-length'));
  const encoding=response.headers.get('content-encoding');
  let total=(!encoding||encoding==='identity')&&Number.isSafeInteger(length)&&length>0?length:null;
  if(total!==null&&total>limit){await response.body.cancel().catch(()=>{});throw Error('暂不支持超过 128 MiB 的 PDF。');}
  const reader=response.body.getReader(),chunks=[];
  let loaded=0;
  const cancel=()=>{void reader.cancel(signal?.reason).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    signal?.throwIfAborted();onProgress({loaded,total});
    for(;;){
      const {done,value}=await reader.read();signal?.throwIfAborted();
      if(done)break;
      loaded+=value.byteLength;
      if(loaded>limit)throw Error('暂不支持超过 128 MiB 的 PDF。');
      if(total!==null&&loaded>total)total=null;
      chunks.push(value);onProgress({loaded,total});
    }
    if(!loaded||total!==null&&loaded!==total)throw Error('无法读取 PDF。');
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
