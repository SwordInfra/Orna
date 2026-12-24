import {pinchZoom,searchHit,jumpPanel} from './touch.mjs';
import {getDocument, GlobalWorkerOptions, TextLayer} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {openReaderDocument} from '../../src/reader/document.mjs';
import {installReaderView} from '../../src/reader/view.mjs';
import {installReaderLoading} from '../../src/reader/loading.mjs';
import {setLocale, resolveLanguage, getLocale, localizeStatic, t} from '../../src/i18n.mjs';

const el=id=>document.getElementById(id);
const send=(type,values={})=>window.webkit.messageHandlers.reader.postMessage({type,...values});
const notify=(type,values)=>void send(type,values).catch(()=>{});
const abort=new AbortController();
const resourceUrl=path=>new URL(path,location.href).href;
const loading=installReaderLoading(document,t);
const compact=()=>matchMedia('(max-width: 849px)').matches;
let view,session,worker,painted=false,closed=false;
let intentUntil=0;

function stop(){
  if(closed)return;
  closed=true;
  view?.close();
  abort.abort();
  void session?.close().catch(()=>{});
  if(worker)URL.revokeObjectURL(worker);
}
el('back').onclick=()=>{
  const chapter=el('outline-items').querySelector('[aria-current=location]')?.textContent||'';
  const page=Number(el('page-number').value);
  stop();
  notify('close',{chapter:chapter.slice(0,160),page});
};
window.addEventListener('pagehide',stop,{once:true});

function password(reason){
  const dialog=el('password'),input=el('secret');
  el('password-hint').textContent=t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。');
  el('cancel').onclick=()=>dialog.close('cancel');
  dialog.returnValue='';
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      const value=input.value;
      input.value='';
      resolve(dialog.returnValue==='ok'?value:null);
    };
    dialog.showModal();
    input.focus();
  });
}

function updateSlider(page){
  const slider=el('slider');
  slider.value=String(page);
  const fraction=(page-1)/Math.max(1,Number(slider.max)-1);
  slider.style.setProperty('--progress',fraction*100+'%');
}

function installTouchControls(total,initial){
  const slider=el('slider'),number=el('page-number'),scroller=el('scroller');
  slider.max=String(total);
  updateSlider(initial);
  number.style.width=Math.max(34,12+String(total).length*11)+'px';
  const intent=()=>{intentUntil=performance.now()+1300;};
  const idle=()=>{intentUntil=0;};
  const scroll=()=>{intent();document.body.classList.add('quiet');};
  // Restoring page, rotating, pinch zooming and fitting the sidebar must
  // not turn a layout observation into an edit of the cloud reading point.
  window.addEventListener('resize',idle);
  pinchZoom(scroller,view,idle,scroll);
  jumpPanel(total,getLocale());
  scroller.addEventListener('wheel',e=>e.ctrlKey?idle():scroll(),{passive:true});
  scroller.addEventListener('scroll',()=>{
    if(intentUntil>performance.now()){
      intent();
    }
  },{passive:true});
  scroller.addEventListener('click',()=>{
    if(getSelection()?.isCollapsed)document.body.classList.toggle('quiet');
  });
  document.addEventListener('keydown',e=>{
    if(['PageUp','PageDown','ArrowUp','ArrowDown','Home','End',' '].includes(e.key))intent();
  });
  document.addEventListener('click',e=>{
    if(e.target.closest('#previous,#next,.outline-link,#search-prev,#search-next'))intent();
    if(e.target.closest('#outline-toggle,#outline-close,#fit,#zoom-in,#zoom-out,#palette-panel'))idle();
  },true);
  number.addEventListener('change',intent,true);

  slider.oninput=()=>{
    intent();
    number.value=slider.value;
    number.dispatchEvent(new Event('change'));
  };
  el('outline').addEventListener('click',e=>{
    if(compact()&&e.target.closest('.outline-link'))el('outline-close').click();
  });
  el('veil').onclick=()=>{
    for(const name of ['search','palette'])el(name+'-close').click();
    if(compact()&&!el('outline').hidden)el('outline-close').click();
  };
  for(const sheet of document.querySelectorAll('.reader-panel,#outline')){
    let start;
    sheet.addEventListener('touchstart',e=>{
      const y=e.touches[0].clientY;
      start=compact()&&sheet.scrollTop===0&&y-sheet.getBoundingClientRect().top<66?y:null;
    },{passive:true});
    sheet.addEventListener('touchend',e=>{
      if(start!==null&&e.changedTouches[0].clientY-start>56)el('veil').click();
      start=null;
    },{passive:true});
  }
  el('search-input').addEventListener('input',idle);
  el('search-input').addEventListener('keydown',event=>{if(event.key==='Enter')intent();});
  // Keep the shared desktop fit-mode state machine, exposing just Fit Width.
  const fit=el('fit'),cycle=fit.onclick;
  const fitWidth=()=>{
    for(let i=0;i<3&&fit.dataset.mode!=='width';i++)cycle();
    fit.title=t('适应宽度');
    fit.setAttribute('aria-label',fit.title);
  };
  fit.onclick=fitWidth;
  fitWidth();
  el('palette-toggle').disabled=false;
  el('navigation').hidden=false;
  if(getLocale()!=='en')for(const swatch of document.querySelectorAll('.swatch'))swatch.textContent='文';
}

async function open(){
  const {title,page,palette}=await send('open');
  setLocale(resolveLanguage('auto',navigator.language));
  localizeStatic(document);
  el('reader-title').textContent=el('outline-title').textContent=title;
  el('back-label').textContent=({'zh-CN':'书架','zh-TW':'書架',ja:'本棚',en:'Library'})[getLocale()];
  const appearance=({'zh-CN':'阅读外观','zh-TW':'閱讀外觀',ja:'表示設定',en:'Appearance'})[getLocale()];
  const search=({'zh-CN':'文内搜索','zh-TW':'文內搜尋',ja:'文書内検索',en:'Search in document'})[getLocale()];
  el('search-panel').querySelector('strong').textContent=search;
  el('search-panel').setAttribute('aria-label',search);
  el('palette-panel').querySelector('strong').textContent=appearance;
  for(const id of ['palette-panel','palette-toggle'])el(id).setAttribute('aria-label',appearance);
  el('password').querySelector('[value=ok]').textContent=({'zh-CN':'确定','zh-TW':'確定',ja:'決定',en:'OK'})[getLocale()];
  loading.stage('parse');
  const read=async path=>{
    const r=await fetch(resourceUrl(path),{signal:abort.signal,credentials:'omit',cache:'no-store'});
    if(!r.ok&&r.status!==0)throw Error();
    return r.arrayBuffer();
  };
  // A blob worker avoids WebKit's module worker origin restrictions for app schemes.
  const workerBytes=await read('vendor/pdf.worker.mjs');
  worker=URL.createObjectURL(new Blob([workerBytes],{type:'text/javascript'}));
  GlobalWorkerOptions.workerSrc=worker;
  const bytes=new Uint8Array(await read('document.pdf'));
  session=await openReaderDocument(bytes,{getDocument,resourceUrl,signal:abort.signal,onPassword:password});
  loading.stage('render');
  const pdf=session.pdf;
  const initial=Number.isInteger(page)&&page>=1&&page<=pdf.numPages?page:1;
  const author=await pdf.getMetadata().then(data=>data.info?.Author).catch(()=>null);
  const name=typeof author==='string'?author.trim().slice(0,200):'';
  await send('document',{pages:pdf.numPages,author:name});
  const count=pdf.numPages;
  const pages=({'zh-CN':'共 '+count+' 页','zh-TW':'共 '+count+' 頁',ja:'全 '+count+' ページ',en:count+' pages'})[getLocale()];
  el('outline-credit').textContent=[name,pages].filter(Boolean).join('　·　');
  el('outline-toggle').addEventListener('click',async()=>{
    try{
      const page=await pdf.getPage(1),size=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:Math.min(160/size.width,240/size.height)});
      const canvas=el('outline-cover');
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      await page.render({canvas,viewport}).promise;
      if(!closed)canvas.hidden=false;
    }catch{/* A thumbnail is optional. Keep the table of contents usable. */}
  },{once:true});
  if(closed)return;
  view=installReaderView({pdf,source:location.href,title,TextLayer,initialPage:initial,initialPalette:palette,
    onSearchHit:searchHit,
    savePalette:palette=>notify('palette',{palette}),
    onPage(page){
      updateSlider(page);
      if(painted&&!closed&&performance.now()<intentUntil)notify('page',{page});
    },
    onFirstPaint(){painted=true;loading.complete();},
    onError(){loading.error(t('此页面暂时无法渲染。'));},
  });
  await view.ready;
  if(!closed)installTouchControls(pdf.numPages,initial);
}
open().catch(()=>{if(!closed)loading.error(t('无法读取 PDF。'));});
