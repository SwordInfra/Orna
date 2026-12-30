import {validItem} from '../../src/reader/annotation-data.mjs';
import {projectHighlight} from '../../src/reader/highlight-geometry.mjs';
import {normalizeTextRuns} from '../../src/reader/search.mjs';

// PDF.js exposes an advance per run, not per glyph. Only quote a complete
// run. Guessing offsets from character count can expose unselected text.
// Work in the same unrotated PDF coordinates as captureHighlight.
function textRun(item,style){
  const {str,transform,width}=item;
  if(typeof str!=='string'||!str.trim()||style?.vertical||item.dir!=='ltr'||
    !Array.isArray(transform)||transform.length!==6||!transform.every(Number.isFinite)||
    !Number.isFinite(width)||width<=0)return null;
  const [a,b,c,d,x,y]=transform;
  const vertical=Math.abs(a)<1e-6;
  if((vertical?Math.abs(d):Math.max(Math.abs(b),Math.abs(c)))>1e-6||a*d-b*c<=0)return null;
  const height=Math.hypot(c,d);
  const ascent=Number.isFinite(style?.ascent)?style.ascent:.8;
  const start=vertical?y:x,end=start+width*Math.sign(vertical?b:a);
  const center=vertical?x+c*(ascent-.5):y+d*(ascent-.5);
  return {vertical,center,height,lo:Math.min(start,end),hi:Math.max(start,end)};
}

function covers([,x1,y1,x2,y2],{vertical,center,height,lo,hi}){
  const [left,right,bottom,top]=vertical?[y1,y2,x1,x2]:[x1,x2,y1,y2];
  // Allow rounding in the stored hundredths of a PDF unit, never a
  // character-sized gap. Ignore oversized boxes spanning unrelated lines.
  return left<=lo+.02&&right>=hi-.02&&bottom<center&&center<top&&
    top-bottom>=height*.5&&top-bottom<=height*2;
}

async function readPage(page,entries,signal){
  const reader=page.streamTextContent().getReader();
  const cancel=()=>{void reader.cancel(new Error('Highlight excerpt stopped')).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  const styles=Object.create(null);
  const targets=entries.map(({id,rects})=>({id,rects,parts:[],length:0}));
  // Limit both text work and the product of text runs and rectangles.
  let checks=65536,remaining=2048,characters=32768,lastYield=performance.now(),done=false;
  try{
    scan:for(let chunk=0;chunk<128&&!signal.aborted;chunk++){
      const next=await reader.read();
      if(next.done){done=true;break;}
      if(signal.aborted)break;
      for(const name in next.value.styles){
        if(--remaining<0)break scan;
        styles[name]=next.value.styles[name];
      }
      for(const item of next.value.items){
        if(--remaining<0||(characters-=item.str?.length??0)<0)break scan;
        const run=textRun(item,styles[item.fontName]);
        if(!run&&!item.str?.trim())continue;
        for(const target of targets){
          if(target.length>=192)continue;
          if((checks-=target.rects.length)<0)break scan;
          if(run&&target.rects.some(rect=>covers(rect,run))){
            target.parts.push(item.str.slice(0,192));
            target.length+=item.str.length;
          }else if(target.parts.length)target.length=192; // first contiguous passage only
        }
        if(targets.every(t=>t.length>=192))break scan;
        if(performance.now()-lastYield>12){
          await new Promise(resolve=>setTimeout(resolve,0));
          if(signal.aborted)break scan;
          lastYield=performance.now();
        }
      }
    }
  }finally{
    signal.removeEventListener('abort',cancel);
    if(!done&&!signal.aborted)cancel();
    reader.releaseLock();
  }
  if(signal.aborted)return [];
  return targets.map(({id,parts})=>{
    const {text}=normalizeTextRuns(parts);
    return [id,Array.from(text).slice(0,96).join('')];
  });
}

// One instance per authorized document and immutable highlight snapshot.
// Rows and locations never require a page load. Excerpts remain in this
// closure only, with at most two pages active and eight outstanding.
export function createHighlightIndex({pdf,items,signal,isActive=()=>true}){
  const fingerprint=JSON.stringify(pdf.fingerprints);
  const live=()=>!signal.aborted&&JSON.stringify(pdf.fingerprints)===fingerprint;
  const marks=new Map(),byPage=new Map(),geometry=new Map(),rows=[];
  if(live()&&Array.isArray(items)&&items.length<=100){
    for(const item of items){
      if(!validItem(item)||marks.has(item.id)||item.rects.some(r=>r[0]>pdf.numPages))continue;
      const {id,color}=item;
      const pages=item.rects.map(r=>r[0]),page=Math.min(...pages),endPage=Math.max(...pages);
      // A multi-page selection has one row but needs every page's rectangles.
      const rects=[];
      for(const source of item.rects){
        const rect=source.slice(),number=rect[0];
        if(!geometry.has(number))geometry.set(number,[]);
        geometry.get(number).push({id,color,rect});
        if(number===page)rects.push(rect);
      }
      rects.sort((a,b)=>b[4]-a[4]||a[1]-b[1]);
      const entry={id,page,rects};
      marks.set(id,entry);
      if(!byPage.has(page))byPage.set(page,[]);
      byPage.get(page).push(entry);
      rows.push({id,page,endPage,color});
    }
  }
  rows.sort((a,b)=>a.page-b.page||marks.get(b.id).rects[0][4]-marks.get(a.id).rects[0][4]||
    marks.get(a.id).rects[0][1]-marks.get(b.id).rects[0][1]);

  // Always reproject for the mounted page. Never cache pixels across zoom,
  // rotation, cropping, or split-view layout changes.
  function boxes(number,viewport){
    if(!live()||typeof viewport?.convertToViewportPoint!=='function'||!Number.isFinite(viewport.width)||
      !Number.isFinite(viewport.height)||viewport.width<=0||viewport.height<=0)return [];
    const result=[];
    for(const {id,color,rect} of geometry.get(number)??[]){
      let box;
      try{box=projectHighlight(rect,viewport);}catch{return [];}
      if(box)result.push({id,color,box});
    }
    return result;
  }
  function idsAt(number){
    return new Set(live()?geometry.get(number)?.map(entry=>entry.id):[]);
  }
  function locate(id,{page,viewport}={}){
    const mark=marks.get(id);
    if(!mark||!live()||page!==undefined&&page!==mark.page)return null;
    let box=null;
    for(const entry of boxes(mark.page,viewport)){
      const next=entry.box;
      if(entry.id===id&&(!box||next.top<box.top||next.top===box.top&&next.left<box.left))box=next;
    }
    return {id,page:mark.page,box};
  }

  const cache=new Map(),jobs=new Map(),waiting=[];
  let running=0;
  async function load(number,task){
    let page;
    try{
      page=await pdf.getPage(number);
      if(!live()||task.aborted)return;
      const snippets=await readPage(page,byPage.get(number),task);
      if(live()&&!task.aborted)for(const [id,text] of snippets)cache.set(id,text);
    }finally{
      if(page&&!isActive(number))page.cleanup?.();
    }
  }
  function pump(){
    if(!live()){clear();return;}
    while(running<2&&waiting.length){
      const number=waiting.shift(),job=jobs.get(number);
      if(job.signal.aborted){jobs.delete(number);continue;}
      running++;
      // A broken stream or discarded page still has a page location.
      void load(number,job.signal).catch(()=>{}).finally(()=>{
        running--;
        job.finish();
        jobs.delete(number);
        pump();
      });
    }
  }
  async function excerpt(id,rowSignal){
    const mark=marks.get(id);
    if(!mark||!live()||rowSignal?.aborted)return null;
    if(!cache.has(id)){
      const {page}=mark;
      if(!jobs.has(page)){
        if(jobs.size>=8)return null;
        let resolve;
        const promise=new Promise(done=>{resolve=done;});
        // A stalled page request must not hold a list row open. Keep its
        // worker slot until the underlying PDF.js operation really settles.
        const controller=new AbortController();
        const finish=()=>{clearTimeout(timer);controller.abort();resolve();};
        const timer=setTimeout(finish,2000);
        jobs.set(page,{promise,finish,signal:controller.signal});
        waiting.push(page);
      }
      const job=jobs.get(page);
      pump();
      // PDF.js page lookups may outlive a recycled row. Let that caller
      // return immediately without cancelling another row's shared work.
      if(rowSignal){
        let cancelled;
        const stop=new Promise(done=>{cancelled=done;});
        rowSignal.addEventListener('abort',cancelled,{once:true});
        try{await Promise.race([job.promise,stop]);}
        finally{rowSignal.removeEventListener('abort',cancelled);}
      }else await job.promise;
    }
    const text=cache.get(id);
    return live()&&!rowSignal?.aborted&&text?{id,page:mark.page,text}:null;
  }
  function clear(){
    rows.length=0;
    waiting.length=0;
    for(const job of jobs.values())job.finish();
    jobs.clear();cache.clear();marks.clear();byPage.clear();geometry.clear();
  }
  signal.addEventListener('abort',clear,{once:true});
  return {rows,locate,boxes,idsAt,excerpt};
}
