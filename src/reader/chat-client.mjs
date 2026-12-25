export const CHAT_PORT='orna-reader-chat';

// One port per turn. Closing the tab or cancelling disconnects the worker
// immediately. Credentials and provider-specific payloads stay in the worker.
export async function chatCompletion(messages,{signal,onDelta,accessId}={},runtime=chrome.runtime){
  signal?.throwIfAborted();
  const port=runtime.connect({name:CHAT_PORT});
  return new Promise((resolve,reject)=>{
    let text='',settled=false;
    function finish(error){
      if(settled)return;
      settled=true;
      signal?.removeEventListener('abort',cancel);
      if(error)reject(error);else resolve(text);
      port.disconnect();
    }
    function cancel(){finish(signal.reason);}
    signal?.addEventListener('abort',cancel,{once:true});
    port.onDisconnect.addListener(()=>{
      void runtime.lastError;
      finish(Error('translation_unavailable'));
    });
    port.onMessage.addListener(message=>{
      if(settled)return;
      if(message?.done&&text.trim())return finish();
      if(typeof message?.delta!=='string')return finish(Error(message?.error||'translation_unavailable'));
      text+=message.delta;
      try{onDelta?.(message.delta);}catch(error){finish(error);}
    });
    try{port.postMessage({messages,accessId});}catch{finish(Error('translation_unavailable'));}
  });
}
