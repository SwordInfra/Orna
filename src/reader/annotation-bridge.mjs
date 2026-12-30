import {documentIdentity} from './annotation-data.mjs';

// Only the background worker can change stored highlights. Broadcasts carry
// invalidations, never geometry, document contents or account credentials.
export const annotationChannel=(accessId,id)=>'orna:annotations:'+accessId+':'+id;

async function documentFingerprint(pdf,byteLength){
  const identity=new TextEncoder().encode(documentIdentity(pdf,byteLength));
  const hash=await crypto.subtle.digest('SHA-256',identity);
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}

export function createAnnotationBridge({pdf,byteLength,recordId,createdAt,accessId,command,signal}){
  const channel=new BroadcastChannel(annotationChannel(accessId,recordId));
  const listeners=new Set(),errors=new Set();
  const identity=documentFingerprint(pdf,byteLength);
  let items=[];
  const report=code=>{for(const fn of errors)fn(code);};
  async function request(action,fields){
    try{
      const fingerprint=await identity;
      signal.throwIfAborted();
      const response=await command('reader-annotations',{recordId,createdAt,fingerprint,action,...fields});
      if(signal.aborted||!response?.ok||!Array.isArray(response.items))return {ok:false,error:response?.error||'unavailable'};
      items=response.items;
      for(const fn of listeners)fn(items);
      return {ok:true};
    }catch{return {ok:false,error:'storage'};}
  }
  // Keep a late response to an initial load from overwriting a later edit.
  let pending=Promise.resolve();
  const run=(action,fields)=>pending=pending.then(()=>request(action,fields));
  const refresh=async action=>{
    const result=await run(action);
    if(!result.ok&&!signal.aborted)report(result.error);
  };
  channel.onmessage=async({data})=>{
    if(signal.aborted||data.fingerprint&&data.fingerprint!==await identity)return;
    if(data.error)report(data.error);
    else void refresh('read');
  };
  signal.addEventListener('abort',()=>{channel.close();listeners.clear();errors.clear();},{once:true});
  void refresh('open');
  return {
    subscribe(fn){listeners.add(fn);fn(items);return ()=>listeners.delete(fn);},
    onError(fn){errors.add(fn);return ()=>errors.delete(fn);},
    put:item=>run('put',{item}),
    remove:id=>run('remove',{id})
  };
}
