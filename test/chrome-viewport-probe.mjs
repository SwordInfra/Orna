// Candidate observations are only from the public outer document, never the
// built-in extension's protected frame. No image or document text is retained.
export function installViewportProbe(){
  const key='__ornaViewportProbe';
  if(globalThis[key])return globalThis[key].capability;
  const messages=[];
  const state={messages,dropped:0,capability:null,outerEvents:{}};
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
    if(messages.length<4096)messages.push(entry);
    else state.dropped++;
  });
  const embed=document.querySelector('embed,object'),frame=document.querySelector('iframe');
  const capability={embed:!!embed,iframe:!!frame,embedPostMessage:typeof embed?.postMessage,framePostMessage:!!frame?.contentWindow,handshake:'unavailable'};
  // Only observe the authorized outer document, never a child PDF frame.
  for(const [name,target] of [['window',window],['document',document],['embed',embed],['visualViewport',window.visualViewport]]){
    if(!target)continue;
    for(const type of ['scroll','scrollend']){
      const key=name+type[0].toUpperCase()+type.slice(1);
      state.outerEvents[key]=0;
      target.addEventListener(type,()=>{state.outerEvents[key]++;},{passive:true});
    }
  }
  state.capability=capability;
  globalThis[key]=state;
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
  if(!state)return {messages:[],dropped:0};
  const embed=document.querySelector('embed,object,iframe'),scroller=document.scrollingElement;
  const values={
    windowX:window.scrollX,windowY:window.scrollY,
    documentX:scroller?.scrollLeft,documentY:scroller?.scrollTop,
    embedX:embed?.scrollLeft,embedY:embed?.scrollTop,
    visualPageX:window.visualViewport?.pageLeft,visualPageY:window.visualViewport?.pageTop,
    visualOffsetX:window.visualViewport?.offsetLeft,visualOffsetY:window.visualViewport?.offsetTop,
    embedRectX:embed?.getBoundingClientRect().x,embedRectY:embed?.getBoundingClientRect().y
  };
  const offsets=Object.fromEntries(Object.entries(values).filter(([,v])=>Number.isFinite(v)));
  const outer={offsets,events:{...state.outerEvents}};
  for(const key of Object.keys(state.outerEvents))state.outerEvents[key]=0;
  const batch={messages:state.messages.splice(0),dropped:state.dropped,outer};
  state.dropped=0;
  return batch;
}
export function classifyViewportSamples(samples){
  if(samples.length>=2&&new Set(samples.map(s=>s.expected)).size>=2&&samples.every(s=>{
    const pages=s.messages.filter(m=>m.type==='viewport'&&Number.isSafeInteger(m.page)).map(m=>m.page);
    return pages.length>0&&pages.every(p=>p===s.expected);
  }))return 'explicit-page-matched';
  if(samples.some(s=>s.messages.some(m=>m.type==='viewport'&&Number.isFinite(m.pageY))))return 'geometry-only';
  return 'no-verified-page';
}

// Research-only model: uniform US-letter pages, continuous single-column
// wheel scrolling, known URL anchor, no layout changes. Screen-relative
// geometry cannot identify arbitrary jumps, and matching samples do not prove
// a reliable page API. Never use this estimator for stored reading progress.
export function estimateUniformScroll(state,events,dropped){
  let {page,previous}=state;
  const reject=reason=>({page:null,previous:null,reason});
  if(!Number.isSafeInteger(page))return reject('anchor-lost');
  if(dropped)return reject('events-dropped');
  const viewport=events.filter(e=>e.type==='viewport');
  if(!viewport.length)return reject('no-geometry');
  for(const event of viewport){
    if(!['pageY','pageWidth','viewportWidth','viewportHeight'].every(k=>Number.isFinite(event[k]))||
       event.pageWidth<=0||event.viewportWidth<=0||event.viewportHeight<=0)return reject('invalid-geometry');
    if(previous){
      if(['pageWidth','viewportWidth','viewportHeight'].some(k=>Math.abs(event[k]-previous[k])>0.5))return reject('layout-changed');
      const pitch=event.pageWidth*792/612;
      const dy=event.pageY-previous.pageY;
      // A large discontinuity during smooth scrolling may mark a transition
      // between adjacent pages. The threshold is not a native page identifier.
      if(Math.abs(dy)>pitch*1.5)return reject('ambiguous-discontinuity');
      if(Math.abs(dy)>pitch*0.5)page+=Math.sign(dy);
      if(page<1||page>12)return reject('outside-fixture');
    }
    previous=event;
  }
  return {page,previous,reason:'continuous-scroll-hypothesis'};
}

// A single settled rectangle is not a document-wide position.
export function hasGeometryCollision(samples){
  const seen=new Map();
  for(const sample of samples){
    const m=sample.messages?.at(-1);
    const fields=['pageX','pageY','pageWidth','viewportWidth','viewportHeight'];
    if(m?.type!=='viewport'||!Number.isInteger(sample.expected)||!fields.every(k=>Number.isFinite(m[k])))continue;
    const key=JSON.stringify(fields.map(k=>m[k]));
    if(seen.has(key)&&seen.get(key)!==sample.expected)return true;
    seen.set(key,sample.expected);
  }
  return false;
}


// Different native page numbers with invariant outer offsets disprove
// an absolute position signal. Variations alone are not page evidence.
export function classifyOuterScroll(samples){
  const eventCounts={};
  for(const sample of samples){
    for(const [key,value] of Object.entries(sample.outer?.events??{})){
      eventCounts[key]=(eventCounts[key]??0)+value;
    }
  }
  const changedFields=[];
  const result=r=>({result:r,changedFields,eventCounts});
  if(new Set(samples.map(s=>s.expected)).size<2)return result('insufficient-samples');
  const fields=Object.keys(samples[0].outer?.offsets??{}).filter(key=>samples.every(s=>Number.isFinite(s.outer?.offsets?.[key])));
  if(!fields.length)return result('no-offsets');
  for(const key of fields){
    if(new Set(samples.map(s=>s.outer.offsets[key])).size>1)changedFields.push(key);
  }
  return result(changedFields.length?'varying-offsets-unverified':'invariant-offsets');
}
