import {hasVisualPermission} from './identity.mjs';
// Conservative recognition of the native PDF toolbar. No OCR engine or
// image storage. Only known glyphs and the page/total control are accepted.
import {createRecordStore} from '../record-store.mjs';
import {DIGITS} from './chrome-digit-templates.mjs';
import {findTrackedRecord,recordKind,cloudReaderPath} from '../core.mjs';
import {pageProgress,validPage} from '../pdf-progress.mjs';

function runs(start,end,predicate){
  const result=[];let left=-1;
  for(let x=start;x<=end;x++){
    const on=x<end&&predicate(x);
    if(on&&left<0)left=x;
    if(!on&&left>=0){result.push([left,x]);left=-1;}
  }
  return result;
}
function readGlyphs(pixel,l,r){
  const result=[];
  for(const [a,b] of runs(l,r,x=>{
    for(let y=20;y<36;y++)if(pixel(x,y)>=120)return true;
    return false;
  })){
    let top=20,bottom=36;
    const ink=y=>{for(let x=a;x<b;x++)if(pixel(x,y)>=120)return true;return false;};
    while(top<bottom&&!ink(top))top++;
    while(bottom>top&&!ink(bottom-1))bottom--;
    if(top===bottom)return null;
    const mask=Array.from({length:bottom-top},(_,y)=>Array.from({length:b-a},(_,x)=>pixel(a+x,top+y)>=120?'1':'0').join(''));
    const candidates=Object.entries(DIGITS).filter(([,variants])=>variants.some(v=>v.length===mask.length&&v.every((row,i)=>row===mask[i])));
    if(candidates.length!==1)return null;
    result.push(candidates[0][0]);
  }
  return result.join('');
}
export function recognizeChromePage({width,height,data}){
  if(!Number.isInteger(width)||width<600||height<56||data.length<width*56*4)return null;
  // Current glyphs are verified for the 1x Chrome 158 dark toolbar only.
  // Unknown scale, theme, or glyphs fail closed rather than guessing a page.
  const pixel=(x,y)=>data[(y*width+x)*4];
  const bg=pixel(0,19);
  if(bg<45||bg>85||pixel(width-1,19)!==bg)return null;
  const fields=runs(100,width-100,x=>pixel(x,19)<bg-15&&pixel(x,36)<bg-15).filter(([l,r])=>r-l>=15&&r-l<=90);
  const hits=[];
  for(let i=0;i<fields.length-1;i++){
    const [l,r]=fields[i],next=fields[i+1][0];
    if(next-r<30||next-r>160)continue;
    const page=readGlyphs(pixel,l,r);
    if(!page||!/^\d{1,7}$/.test(page))continue;
    // The total begins with a slash just after the input. Stop before the
    // next group of buttons (the gap after the total is longer).
    const glyphRuns=runs(r+1,Math.min(next-1,r+95),x=>{
      for(let y=20;y<36;y++)if(pixel(x,y)>=120)return true;return false;
    });
    if(!glyphRuns.length||glyphRuns[0][0]-r>12)continue;
    let end=glyphRuns[0][1];
    for(const [a,b] of glyphRuns.slice(1)){if(a-end>9)break;end=b;}
    const total=readGlyphs(pixel,r+1,end);
    if(!total||!/^\/\d{1,7}$/.test(total))continue;
    const value=Number(page),count=Number(total.slice(1));
    if(validPage(value)&&validPage(count)&&value<=count)hits.push({page:value,total:count});
  }
  return hits.length===1?hits[0]:null;
}
export async function captureChromePage(api,tab){
  const start=performance.now();
  const data=await api.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  const captureMs=performance.now()-start;
  const bitmap=await createImageBitmap(await (await fetch(data)).blob());
  const decodeMs=performance.now()-start-captureMs;
  const bytes=bitmap.width*bitmap.height*4;
  try{
    const canvas=new OffscreenCanvas(bitmap.width,Math.min(bitmap.height,64));
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    const croppedBytes=canvas.width*canvas.height*4;
    const t=performance.now(),page=recognizeChromePage(ctx.getImageData(0,0,canvas.width,canvas.height));
    return {page,metrics:{captureMs,decodeMs,recognizeMs:performance.now()-t,bitmapBytes:bytes,croppedBytes,totalMs:performance.now()-start}};
  }finally{bitmap.close();}
}
export const VISUAL_SESSIONS='chromeVisualProgressSessions';
export function matchVisualBook(books,tab,scope){
  if(!tab||tab.pendingUrl||tab.status!=='complete')return null;
  const book=findTrackedRecord(books,tab.url);
  if(!book||recordKind(book)!=='pdf')return null;
  if(cloudReaderPath(tab.url)&&(!scope||book.cloudReader?.scope!==scope))return null;
  return book;
}
// A fresh remote/imported revision must not be overwritten by an old open tab.
// Require a genuine observed page change after baselining that revision.
export function applyVisualPage(book,page,previous,now=Date.now()){
  if(!validPage(page))return {book,observation:previous};
  const observation={page,revision:book.progress?.updatedAt??null};
  if(book.progress?.page===page)return {book,observation};
  if(book.progress&&(!previous||previous.revision!==observation.revision||previous.page===page))return {book,observation};
  const next={...book,progress:pageProgress(book.progress,page,now)};
  delete next.nativeProgressRestore;delete next.nativeProgressRestoreSource;delete next.nativeProgressSample;
  return {book:next,observation:{page,revision:next.progress.updatedAt}};
}

// Session-local opt-in, never a global screenshot grant. Call through the
// background's serialized queue. A synchronous epoch invalidates in-flight
// captures on tab/window transitions, even if the original tab is refocused.
export function createChromeVisualProgress(api,{getScope=async()=>null,capture=captureChromePage,onChanged=()=>{}}={}){
  const records=createRecordStore(api.storage.local);
  let epoch=0;
  const sessions=async()=>(await api.storage.session?.get(VISUAL_SESSIONS))?.[VISUAL_SESSIONS]||{};
  const save=entries=>api.storage.session.set({[VISUAL_SESSIONS]:entries});
  async function active(){
    const w=await api.windows.getLastFocused();
    if(!w?.focused||await api.idle.queryState(60)!=='active')return null;
    const [tab]=await api.tabs.query({active:true,windowId:w.id});
    return tab?.status==='complete'&&!tab.pendingUrl?tab:null;
  }
  async function record(tab){
    const {books=[]}=await records.list();
    const scope=cloudReaderPath(tab.url)?await getScope():null;
    return {books,book:matchVisualBook(books,tab,scope)};
  }
  async function sample(signal){
    const entries=await sessions();
    if(!Object.keys(entries).length)return {sampled:false};
    if(!await hasVisualPermission(api)){await save({});return {sampled:false};}
    const generation=epoch,tab=await active();
    const entry=tab&&entries[tab.id];
    if(!entry||entry.url!==tab.url)return {sampled:false};
    const {book}=await record(tab);
    if(!book||book.id!==entry.bookId)return {sampled:false};
    signal?.throwIfAborted();
    if(generation!==epoch)return {sampled:false};
    let result;
    try{result=await capture(api,tab);}catch{return {sampled:false};}
    signal?.throwIfAborted();
    const after=await active();
    if(generation!==epoch||after?.id!==tab.id||after.windowId!==tab.windowId||after.url!==tab.url)return {sampled:false};
    const {books,book:latest}=await record(after);
    if(!latest||latest.id!==entry.bookId||generation!==epoch||latest.progress?.updatedAt!==book.progress?.updatedAt)return {sampled:false};
    if(!result?.page)return {sampled:true,recognized:false,metrics:result?.metrics};
    const applied=applyVisualPage(latest,result.page.page,entry.observation);
    signal?.throwIfAborted();
    if(generation!==epoch||!await hasVisualPermission(api))return {sampled:false};
    if(applied.book!==latest){
      const next=books.map(b=>b.id===latest.id?applied.book:b);
      await records.update(applied.book,latest);
      onChanged(books,next);
    }
    await save({...entries,[tab.id]:{...entry,observation:applied.observation}});
    return {sampled:true,recognized:true,page:result.page.page,updated:applied.book!==latest,metrics:result.metrics};
  }
  return {
    sample,
    invalidate(){epoch++;},
    async start(tabId,url,signal){
      if(!await hasVisualPermission(api))throw Error('请先授权页码采集。');
      // The browser action popup can temporarily own focus. Resolve the
      // explicit tab from the gesture, not the last focused popup window.
      const tab=await api.tabs.get(tabId);
      const [selected]=tab?await api.tabs.query({active:true,windowId:tab.windowId}):[];
      if(tab?.id!==tabId||selected?.id!==tabId||selected.url!==url||tab.url!==url||tab.status!=='complete'||tab.pendingUrl)throw Error('当前 PDF 标签页已切换。');
      const {book}=await record(tab);
      if(!book)throw Error('请先收藏当前 PDF。');
      const entries=await sessions();
      await save({...entries,[tabId]:{url,bookId:book.id}});
      return {enabled:true,...await sample(signal)};
    },
    async stop(tabId){
      const entries=await sessions();
      if(Object.hasOwn(entries,tabId)){delete entries[tabId];await save(entries);}
      return {enabled:false};
    }
  };
}
