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
  cancelAnimationFrame(s.raf);
  removeEventListener('scroll',s.scroll);removeEventListener('resize',s.resize);removeEventListener('hashchange',s.hash);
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
    const response=await fetch(url,{signal:controller.signal,credentials:'same-origin'});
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
async function start(url,token,bookId,pages,language='en'){
  assertDocument(url);
  const key='book:'+bookId;
  const valid=book=>book?.tracked===true&&book.kind!=='web'&&book.url===url;
  if(!valid((await api.storage.local.get(key))[key]))throw Error('PDF record is no longer available');
  assertDocument(url);
  if(ticket!==token)throw Error('PDF document changed');
  stop();
  const embed=native(),model=buildGeometry(pages,1.2),height=estimateHeight(model);
  const zh=language==='zh-CN',tr=(en,cn)=>zh?cn:en;
  const panel=document.createElement('div');
  panel.style.cssText='position:fixed;top:10px;right:20px;z-index:2147483647;';
  const root=panel.attachShadow({mode:'closed'});
  // Only constant UI strings are used as markup. No PDF text or URL is displayed.
  root.innerHTML='<style>:host{all:initial}section{font:13px -apple-system,sans-serif;color:#292136;background:#fff;border:1px solid #b5a0dd;border-radius:10px;padding:10px;width:235px;box-shadow:0 3px 14px #0002}strong,small{display:block;margin:6px 0}strong{font-size:22px}button,input,textarea{font:inherit;margin:3px;border:1px solid #c5b7df;border-radius:5px;padding:4px;color:#51368a;background:#fff}input{width:65px}textarea{width:95%;height:90px}</style><section><b>Orna · Safari PDF</b><button id="close" style="float:right">×</button><strong id="page"></strong><small id="note"></small><input id="to" type="number" min="1" value="1"><button id="jump"></button><button id="copy"></button><textarea id="report" hidden readonly></textarea></section>';
  const $=id=>root.getElementById(id);
  $('jump').textContent=tr('Jump','跳页');$('copy').textContent=tr('Copy report','复制报告');$('to').max=pages.length;
  const styles=[[document.documentElement,'overflow','auto'],[document.body,'overflow','visible'],[embed,'height',height+'px']].map(([el,prop,value])=>[el,prop,el.style.getPropertyValue(prop),el.style.getPropertyPriority(prop),value]);
  const s={panel,styles,model,height,initialY:scrollY,raf:0,invalid:false,events:[],current:null};
  const report=(kind,extra={})=>{s.events.push({kind,...extra});if(s.events.length>60)s.events.shift();};
  function sample(){
    if(state!==s||s.invalid)return;
    if(base()!==url||native()!==embed){stop();return;}
    const r=embed.getBoundingClientRect(),top=scrollY+r.top;
    s.current=locatePage(model,scrollY+innerHeight/2-top-centeringOffset(model,r.height));
    $('page').textContent=s.current.page+' / '+pages.length;
  }
  function jump(page){
    if(s.invalid)return;
    const r=embed.getBoundingClientRect(),target=pageScrollTarget(model,page,{height:r.height,top:r.top+scrollY,viewport:innerHeight});
    scrollTo(0,target);requestAnimationFrame(()=>{if(state!==s)return;sample();report('jump',{page,target,actual:scrollY,observed:s.current?.page});});
  }
  s.scroll=()=>{cancelAnimationFrame(s.raf);s.raf=requestAnimationFrame(sample);};
  s.resize=()=>{s.invalid=true;$('page').textContent='—';$('note').textContent=tr('Viewport changed; close and start again.','视口变化，请关闭后重新启动。');$('jump').disabled=true;report('resize');};
  s.hash=()=>{if(base()!==url)stop();else s.resize();};
  s.changed=(changes,area)=>{if(area==='local'&&Object.hasOwn(changes,key)&&!valid(changes[key].newValue))stop();};
  $('close').onclick=stop;
  $('jump').onclick=()=>{try{jump(Number($('to').value));}catch(e){$('note').textContent=e.message;}};
  $('copy').onclick=async()=>{
    const r=embed.getBoundingClientRect();
    const value=JSON.stringify({confidence:s.invalid?'invalid':'estimated',pageCount:pages.length,current:s.invalid?null:s.current,scale:model.scale,modelHeight:model.total,embedHeight:r.height,embedWidth:r.width,scrollY,viewport:{width:innerWidth,height:innerHeight},events:s.events},null,2);
    try{await navigator.clipboard.writeText(value);}catch{const ta=$('report');ta.hidden=false;ta.value=value;ta.select();}
  };
  state=s;
  try{
    for(const [el,prop,,,value] of styles)el.style.setProperty(prop,value,'important');
    document.body.append(panel);
    $('note').textContent=tr('Estimated layout — not saved or synced.','估算布局，不保存或同步。');
    addEventListener('scroll',s.scroll,{passive:true});addEventListener('resize',s.resize,{passive:true});addEventListener('hashchange',s.hash);
    api.storage.onChanged?.addListener(s.changed);
    const requested=Number(new URLSearchParams(location.hash.slice(1)).get('page'));
    requestAnimationFrame(()=>{if(state!==s)return;jump(Number.isInteger(requested)&&requested>=1&&requested<=pages.length?requested:1);sample();});
    report('layout',{height,modelHeight:model.total,scale:model.scale,first:pages[0],last:pages.at(-1)});
    return {pageCount:pages.length,height,confidence:'estimated'};
  }catch(e){stop();throw e;}
}
if(!globalThis[KEY]){globalThis[KEY]={begin,chunk,release,finish,start,stop};addEventListener('pagehide',stop);}
