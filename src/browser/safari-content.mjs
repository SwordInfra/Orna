import {cloudReaderPath,matchTrackedPdfTab} from '../core.mjs';
import {createSafariAutoCapture,checkpointDistance} from './safari-auto.mjs';
import {buildGeometry,estimateHeight,locatePage,pageScrollTarget,centeringOffset} from './safari-geometry.mjs';

const KEY='__ornaSafariGeometry';
const MAX_BYTES=96*1024*1024;
const CHUNK=192*1024;
const api=globalThis.browser||globalThis.chrome;
const base=()=>{const u=new URL(location.href);u.hash='';return u.href;};
let transfer=null,state=null,ticket=null;
const native=()=>document.contentType==='application/pdf'&&document.querySelector('embed[type="application/pdf"]');
function assertDocument(url){if(base()!==url||!native())throw Error('Not the selected native PDF');}
function cancelTransfer(){
  if(!transfer)return;
  const t=transfer;transfer=null;clearTimeout(t.timer);t.controller.abort();t.bytes=null;
}
function stop(){
  cancelTransfer();ticket=null;
  if(!state)return;
  const s=state;state=null;
  cancelAnimationFrame(s.raf);s.pauseAuto?.();
  removeEventListener('scroll',s.scroll);document.removeEventListener('visibilitychange',s.visibility);removeEventListener('resize',s.resize);removeEventListener('hashchange',s.hash);
  api.storage.onChanged?.removeListener(s.changed);
  s.panel.remove();
  for(const [el,prop,value,priority] of s.styles){
    if(value)el.style.setProperty(prop,value,priority);else el.style.removeProperty(prop);
  }
  // Return to the original native page rather than pretending the native scroll
  // can be preserved after the outer document is collapsed.
  window.scrollTo(0,s.initialY);
}
async function begin(url,token){
  assertDocument(url);cancelTransfer();ticket=token;
  const controller=new AbortController(),t={url,token,controller,bytes:null,timer:null};transfer=t;
  function reset(){clearTimeout(t.timer);t.timer=setTimeout(()=>{if(transfer===t)cancelTransfer();},20000);}
  reset();
  try{
    const signed=Boolean(cloudReaderPath(url));
    const response=await fetch(url,{signal:controller.signal,credentials:signed?'omit':'same-origin',...(signed?{redirect:'error',referrerPolicy:'no-referrer'}:{})});
    if(!response.ok&&response.status!==0)throw Error('PDF fetch failed ('+response.status+')');
    if(Number(response.headers.get('content-length'))>MAX_BYTES||!response.body)throw Error('PDF exceeds transfer limit or has no response stream');
    const reader=response.body.getReader(),parts=[];let size=0;
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
        if(size>MAX_BYTES)throw Error('PDF exceeds transfer limit');parts.push(value);reset();}
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    assertDocument(url);if(transfer!==t)throw Error('PDF transfer cancelled');
    const bytes=new Uint8Array(size);let at=0;for(const p of parts){bytes.set(p,at);at+=p.byteLength;}
    if(!new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-'))throw Error('Not PDF bytes');
    t.bytes=bytes;reset();return size;
  }catch(e){if(transfer===t)cancelTransfer();throw e;}
}
function chunk(url,token,offset){
  assertDocument(url);
  const t=transfer;if(t?.token!==token||!t.bytes||!Number.isSafeInteger(offset)||offset<0||offset>=t.bytes.length)throw Error('Invalid PDF transfer');
  clearTimeout(t.timer);t.timer=setTimeout(()=>{if(transfer===t)cancelTransfer();},20000);
  const a=t.bytes.subarray(offset,offset+CHUNK);let s='';
  for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.subarray(i,i+8192));
  return btoa(s);
}
function release(token){if(transfer?.token===token)cancelTransfer();}
function finish(token){release(token);if(ticket===token)ticket=null;}
async function start(url,token,bookId,pages,language='en',readerScope=null){
  assertDocument(url);
  const key='book:'+bookId;
  const valid=book=>Boolean(matchTrackedPdfTab(book?[book]:[],{url,status:'complete'},readerScope));
  const book=(await api.storage.local.get(key))[key];
  if(!valid(book))throw Error('PDF record is no longer available');
  assertDocument(url);
  if(ticket!==token)throw Error('PDF document changed');
  stop();
  const embed=native(),model=buildGeometry(pages,1.2),height=estimateHeight(model);
  const zh=language==='zh-CN',tr=(en,cn)=>zh?cn:en;
  const panel=document.createElement('div');
  panel.style.cssText='position:fixed;top:10px;right:20px;z-index:2147483647;';
  const root=panel.attachShadow({mode:'closed'});
  // Only constant UI strings are used as markup. No PDF text or URL is displayed.
  root.innerHTML='<style>:host{all:initial}section{font:13px -apple-system,sans-serif;color:#292136;background:#fff;border:1px solid #b5a0dd;border-radius:10px;padding:10px;width:235px;box-shadow:0 3px 14px #0002}strong,small{display:block;margin:6px 0}strong{font-size:22px}button,input,textarea{font:inherit;margin:3px;border:1px solid #c5b7df;border-radius:5px;padding:4px;color:#51368a;background:#fff}input{width:65px}textarea{width:95%;height:90px}</style><section><b>Orna · Safari PDF</b><button id="close" style="float:right">×</button><strong id="page"></strong><small id="note"></small><input id="to" type="number" min="1" value="1"><button id="jump"></button><button id="copy"></button><hr><label id="confirm-label" for="confirmed"></label><input id="confirmed" type="number" min="1" placeholder="—"><button id="save"></button><small id="save-note" role="status"></small><hr><button id="checkpoint"></button><button id="auto-stop" hidden></button><small id="auto-note" role="status"></small><textarea id="report" hidden readonly></textarea></section>';
  const $=id=>root.getElementById(id);
  $('jump').textContent=tr('Jump','跳页');$('copy').textContent=tr('Copy report','复制报告');$('to').max=pages.length;
  $('confirmed').max=pages.length;
  $('checkpoint').textContent=tr('Verify & enable auto-save','校验并开启自动保存');$('auto-stop').textContent=tr('Stop auto-save','停止自动保存');
  $('confirm-label').textContent=tr('Actual page','实际页码');$('save').textContent=tr('Save verified page','保存确认页码');
  const styles=[[document.documentElement,'overflow','auto'],[document.body,'overflow','visible'],[embed,'height',height+'px']].map(([el,prop,value])=>[el,prop,el.style.getPropertyValue(prop),el.style.getPropertyPriority(prop),value]);
  const s={panel,styles,model,height,initialY:scrollY,raf:0,invalid:false,events:[],current:null,revision:book.progress?.updatedAt??null,savedPage:book.progress?.page??null,saving:false,stale:false,auto:createSafariAutoCapture(pages.length),autoId:null,serial:0,timer:null,layout:null,arming:false,initializing:true};
  const report=(kind,extra={})=>{s.events.push({kind,...extra});if(s.events.length>60)s.events.shift();};
  function signature(){
    const r=embed.getBoundingClientRect();
    return JSON.stringify([r.width,r.height,innerWidth,innerHeight,devicePixelRatio,globalThis.visualViewport?.scale??1]);
  }
  function sample(){
    if(state!==s||s.invalid)return;
    if(base()!==url||native()!==embed){stop();return;}
    if(s.layout!==null&&signature()!==s.layout){s.resize();return;}
    const r=embed.getBoundingClientRect(),top=scrollY+r.top;
    s.current=locatePage(model,scrollY+innerHeight/2-top-centeringOffset(model,r.height));
    $('page').textContent=s.current.page+' / '+pages.length;
  }
  function jump(page){
    if(s.invalid)return;
    if(s.auto.active||s.arming)pauseAuto(tr('Jumped; verify layout again to auto-save.','已跳页，请重新校验布局后自动保存。'));
    const r=embed.getBoundingClientRect(),target=pageScrollTarget(model,page,{height:r.height,top:r.top+scrollY,viewport:innerHeight});
    scrollTo(0,target);requestAnimationFrame(()=>{if(state!==s)return;sample();report('jump',{page,target,actual:scrollY,observed:s.current?.page});});
  }
  function observation(){return s.current&&{page:s.current.page,y:scrollY};}
  const message=(type,page,extra={})=>api.runtime.sendMessage({namespace:'orna-safari-progress',type,bookId,page,pageCount:pages.length,expectedRevision:s.revision,expectedPage:s.savedPage,...(cloudReaderPath(url)?{readerScope}:{}),...extra});
  function cancelTimer(){if(s.timer!==null)clearTimeout(s.timer);s.timer=null;}
  function pauseAuto(note){
    cancelTimer();s.auto.reset();
    const sessionId=s.autoId;s.autoId=null;
    if(sessionId)message('disable-auto',s.current?.page||1,{sessionId}).catch(()=>{});
    $('checkpoint').disabled=s.invalid||s.stale||s.arming||s.saving||s.initializing;
    $('auto-stop').hidden=true;
    if(note)$('auto-note').textContent=note;
  }
  s.pauseAuto=pauseAuto;
  function schedule(){
    cancelTimer();
    if(!s.auto.active||s.invalid||s.stale||s.initializing||document.hidden)return;
    s.timer=setTimeout(async()=>{
      s.timer=null;
      if(state!==s||!s.auto.active||s.invalid||s.stale||document.hidden)return;
      if(s.saving){schedule();return;}
      sample();
      if(state!==s||!s.auto.active||!s.current)return;
      const page=s.auto.observe(observation());
      if(page!==null&&page!==s.savedPage)await savePage(page,'auto-page',s.autoId);
    },800);
  }
  s.scroll=event=>{
    cancelAnimationFrame(s.raf);s.raf=requestAnimationFrame(sample);
    if(event.isTrusted)schedule();
  };
  s.visibility=()=>{
    cancelTimer();
    if(!document.hidden&&s.auto.active){sample();s.auto.rebase(observation());}
  };
  s.resize=()=>{s.invalid=true;pauseAuto(tr('Layout changed; automatic saving stopped.','布局已变化，自动保存已停止。'));$('page').textContent='—';$('note').textContent=tr('Viewport changed; close and start again.','视口变化，请关闭后重新启动。');$('jump').disabled=true;$('save').disabled=true;report('resize');};
  s.hash=()=>{if(base()!==url)stop();else s.resize();};
  const updateSavedNote=()=>{$('save-note').textContent=s.savedPage===null?tr('No saved page.','尚无已保存页码。'):tr('Saved page: ','已保存页码：')+s.savedPage;};
  function stale(){
    s.stale=true;pauseAuto(tr('Progress or account changed; automatic saving stopped.','进度或账号已变化，自动保存已停止。'));$('save').disabled=true;
    $('save-note').textContent=tr('Progress or account changed; restart the experiment.','进度或账号已变化，请重新启动实验。');
  }
  s.changed=(changes,area)=>{
    if(area!=='local')return;
    if(Object.hasOwn(changes,key)){
      const next=changes[key].newValue;
      if(!valid(next)){stop();return;}
      if(!s.saving&&((next.progress?.updatedAt??null)!==s.revision||(next.progress?.page??null)!==s.savedPage))stale();
    }
    if(Object.hasOwn(changes,'swordlabAccountCredential'))stale();
  };
  async function savePage(page,type,sessionId){
    if(state!==s||s.stale||s.saving||s.invalid)return;
    s.saving=true;$('save').disabled=true;$('checkpoint').disabled=true;
    try{
      const result=await message(type,page,sessionId?{sessionId}:{});
      if(state!==s)return;
      if(!result?.ok||result.progress?.page!==page)throw Error(result?.error||'Save failed');
      s.revision=result.progress.updatedAt;s.savedPage=page;
      const latest=(await api.storage.local.get(key))[key];
      if(state!==s)return;
      if(!valid(latest)){stop();return;}
      if(latest.progress?.updatedAt!==s.revision||latest.progress?.page!==page){stale();return;}
      if(!s.stale){
        updateSavedNote();$('confirmed').value='';
        if(type==='auto-page'&&s.autoId===sessionId)s.auto.saved(page);
        report(type==='auto-page'?'auto-save':'confirmed-save',{page});
      }
    }catch(e){if(state===s){stale();report('save-rejected');}}
    finally{if(state===s){s.saving=false;$('save').disabled=s.stale||s.invalid;$('checkpoint').disabled=s.stale||s.invalid||s.auto.active||s.arming||s.initializing;}}
  }
  $('save').onclick=async event=>{
    if(!event.isTrusted||state!==s||s.stale||s.saving||s.invalid||s.arming)return;
    const page=Number($('confirmed').value);
    if(!Number.isInteger(page)||page<1||page>pages.length){$('save-note').textContent=tr('Enter the actual page number.','请输入实际页码。');return;}
    if(s.auto.active)pauseAuto(tr('Manual save; automatic saving stopped.','手动保存，自动保存已停止。'));
    await savePage(page,'confirm-page');
  };
  $('checkpoint').onclick=async event=>{
    if(!event.isTrusted||state!==s||s.invalid||s.stale||s.arming||s.saving||s.initializing||s.auto.active)return;
    sample();
    if(state!==s||s.invalid)return;
    const page=Number($('confirmed').value),obs=observation();
    if(!obs||page!==obs.page){
      s.auto.reset();$('auto-note').textContent=tr('Actual page must match estimate. Check the native PDF.','实际页码与估算不一致，请核对 PDF。');return;
    }
    const matched=s.auto.checkpoint(page,obs);
    $('confirmed').value='';
    if(!matched){
      $('auto-note').textContent=tr('Verify another page at least ','请再校验相距至少 ')+checkpointDistance(pages.length)+tr(' pages away.',' 页的位置。');return;
    }
    s.arming=true;$('checkpoint').disabled=true;$('save').disabled=true;
    const sessionId=token+'-'+(++s.serial);s.autoId=sessionId;
    try{
      const result=await message('enable-auto',page,{sessionId,checkpoints:s.auto.checkpoints});
      sample();
      if(state!==s||s.autoId!==sessionId||s.invalid||s.stale||!result?.ok||!result.enabled||!s.auto.enable(observation())){
        await message('disable-auto',page,{sessionId}).catch(()=>{});
        if(state===s)pauseAuto(tr('Layout changed or activation failed. Verify again.','布局变化或启用失败，请重新校验。'));
        return;
      }
      $('auto-stop').hidden=false;
      $('auto-note').textContent=tr('Experimental auto-save on. Use the outer scrollbar.','实验性自动保存已开启，请使用外层滚动条。');
      report('auto-enabled',{checkpoints:s.auto.checkpoints});
    }catch(e){if(state===s)pauseAuto(tr('Automatic saving unavailable.','无法启用自动保存。'));}
    finally{if(state===s){s.arming=false;$('save').disabled=s.stale||s.invalid;$('checkpoint').disabled=s.stale||s.invalid||s.auto.active;}}
  };
  $('auto-stop').onclick=event=>{if(event.isTrusted)pauseAuto(tr('Automatic saving stopped.','自动保存已停止。'));};
  $('close').onclick=stop;
  $('jump').onclick=()=>{try{jump(Number($('to').value));}catch(e){$('note').textContent=e.message;}};
  $('copy').onclick=async()=>{
    const r=embed.getBoundingClientRect();
    const value=JSON.stringify({confidence:s.invalid?'invalid':'estimated',pageCount:pages.length,current:s.invalid?null:s.current,savedPage:s.savedPage,autoEnabled:s.auto.active,checkpoints:s.auto.checkpoints,scale:model.scale,modelHeight:model.total,embedHeight:r.height,embedWidth:r.width,scrollY,viewport:{width:innerWidth,height:innerHeight},events:s.events},null,2);
    try{await navigator.clipboard.writeText(value);}catch{const ta=$('report');ta.hidden=false;ta.value=value;ta.select();}
  };
  state=s;
  try{
    for(const [el,prop,,,value] of styles)el.style.setProperty(prop,value,'important');
    document.body.append(panel);
    $('note').textContent=tr('Estimate only until verified. Enter actual pages to enable auto-save.','估算布局，校验实际页码后可开启自动保存。');
    updateSavedNote();
    $('checkpoint').disabled=true;
    $('auto-note').textContent=tr('Verify two actual pages. Auto-save writes estimated pages to records and Cloud Sync when enabled.','校验两处实际页码。开启后，估算页码将写入记录，并在启用云同步时同步。');
    document.addEventListener('visibilitychange',s.visibility);
    addEventListener('scroll',s.scroll,{passive:true});addEventListener('resize',s.resize,{passive:true});addEventListener('hashchange',s.hash);
    api.storage.onChanged?.addListener(s.changed);
    const requested=Number(new URLSearchParams(location.hash.slice(1)).get('page'));
    const inRange=p=>Number.isInteger(p)&&p>=1&&p<=pages.length;
    const resume=inRange(requested)?requested:inRange(s.savedPage)?s.savedPage:1;
    requestAnimationFrame(()=>{if(state!==s)return;jump(resume);sample();requestAnimationFrame(()=>{if(state!==s||s.invalid)return;s.layout=signature();s.initializing=false;$('checkpoint').disabled=s.stale;});});
    report('layout',{height,modelHeight:model.total,scale:model.scale,first:pages[0],last:pages.at(-1)});
    return {pageCount:pages.length,height,confidence:'estimated'};
  }catch(e){stop();throw e;}
}
if(!globalThis[KEY]){globalThis[KEY]={begin,chunk,release,finish,start,stop};addEventListener('pagehide',stop);}
