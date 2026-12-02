// Candidate observations are only from the public outer document, never the
// built-in extension's protected frame. No image or document text is retained.
export function installViewportProbe(){
  const key='__ornaViewportProbe';
  if(globalThis[key])return globalThis[key].capability;
  const messages=[];
  const allowed=['viewport','documentLoaded','passwordPrompted'];
  window.addEventListener('message',e=>{
    const m=e.data;
    if(!m||!allowed.includes(m.type))return;
    // Only keep known numeric fields. No text, URLs, or arbitrary payloads.
    const entry={type:m.type};
    for(const k of ['page','pageNumber','pageIndex','pageX','pageY','pageWidth','viewportWidth','viewportHeight']){
      if(Number.isFinite(m[k]))entry[k]=m[k];
    }
    if(!Object.hasOwn(entry,'page')&&Number.isSafeInteger(entry.pageNumber))entry.page=entry.pageNumber;
    if(!Object.hasOwn(entry,'page')&&Number.isSafeInteger(entry.pageIndex))entry.page=entry.pageIndex+1;
    if(messages.length<128)messages.push(entry);
  });
  const embed=document.querySelector('embed,object'),frame=document.querySelector('iframe');
  const capability={embed:!!embed,iframe:!!frame,embedPostMessage:typeof embed?.postMessage,framePostMessage:!!frame?.contentWindow,handshake:'unavailable'};
  globalThis[key]={messages,capability};
  try{
    // Chromium's own embedder tests use this ordinary message. Only the
    // synthetic fixture is involved; replies containing text are discarded.
    if(typeof embed?.postMessage==='function'){
      embed.postMessage({type:'getSelectedText'});
      capability.handshake='embed';
    }else if(frame?.contentWindow&&new URL(frame.src).origin===location.origin){
      frame.contentWindow.postMessage({type:'getSelectedText'},location.origin);
      capability.handshake='same-origin-iframe';
    }
  }catch(error){capability.handshake='denied';capability.error=error.message;}
  return capability;
}
export function readViewportProbe(){
  const state=globalThis.__ornaViewportProbe;
  return state?state.messages.splice(0):[];
}
export function classifyViewportSamples(samples){
  if(samples.length>=2&&new Set(samples.map(s=>s.expected)).size>=2&&samples.every(s=>{
    const pages=s.messages.filter(m=>m.type==='viewport'&&Number.isSafeInteger(m.page)).map(m=>m.page);
    return pages.length>0&&pages.every(p=>p===s.expected);
  }))return 'explicit-page-matched';
  if(samples.some(s=>s.messages.some(m=>m.type==='viewport'&&Number.isFinite(m.pageY))))return 'geometry-only';
  return 'no-verified-page';
}
