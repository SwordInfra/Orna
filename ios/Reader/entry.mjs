import {phoneFit} from './content-fit.mjs';
import {readerHighlights} from './annotations.mjs';
import {pinchZoom,searchHit,jumpPanel} from './touch.mjs';
import {installMobileTranslation,readerTranslation} from './translation.mjs';
import {installReadingSheets} from './reading-sheets.mjs';
import {getDocument, GlobalWorkerOptions, InvalidPDFException, TextLayer} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {openReaderDocument} from '../../src/reader/document.mjs';
import {installReaderView,READER_MAX_PAGES} from '../../src/reader/view.mjs';
import {installReaderLoading} from '../../src/reader/loading.mjs';
import {setLocale, resolveLanguage, getLocale, localizeStatic, t} from '../../src/i18n.mjs';

const el=id=>document.getElementById(id);
const send=(type,values={})=>window.webkit.messageHandlers.reader.postMessage({type,...values});
const notify=(type,values)=>void send(type,values).catch(()=>{});
const abort=new AbortController();
const resourceUrl=path=>new URL(path,location.href).href;
const loading=installReaderLoading(document,t);
const compact=()=>matchMedia('(max-width: 849px)').matches;
let view,session,worker,highlights,marks,painted=false,closed=false;
let intentUntil=0;

function stop(){
  if(closed)return;
  closed=true;
  view?.close();
  abort.abort();
  highlights=null;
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
    if(getSelection()?.isCollapsed){
      idle();
      document.body.classList.toggle('quiet');
    }
  });
  document.addEventListener('keydown',e=>{
    if(['PageUp','PageDown','ArrowUp','ArrowDown','Home','End',' '].includes(e.key))intent();
  });
  document.addEventListener('click',e=>{
    if(e.target.closest('#outline-toggle,#outline-close,#fit,#zoom-in,#zoom-out,#palette-panel,#marks-toggle,.reading-sheet,#reading-veil,#selection-toolbar'))idle();
  },true);

  slider.oninput=()=>{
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
  el('palette-toggle').disabled=false;
  el('navigation').hidden=false;
  if(getLocale()!=='en')for(const swatch of document.querySelectorAll('.swatch'))swatch.textContent='文';
}

async function renderCover(pdf){
  try{
    const page=await pdf.getPage(1),size=page.getViewport({scale:1});
    if(closed)return;
    const viewport=page.getViewport({scale:Math.min(256/size.width,384/size.height)});
    const canvas=el('outline-cover');
    canvas.width=Math.min(256,Math.ceil(viewport.width));
    canvas.height=Math.min(384,Math.ceil(viewport.height));
    await page.render({canvas,viewport}).promise;
    if(closed)return;
    canvas.hidden=false;
    return canvas;
  }catch{/* The outline and reading progress don't require a cover. */}
}

function scheduleThumbnail(cover){
  const exportCover=async()=>{
    if(closed)return;
    const canvas=await cover();
    if(!canvas||closed)return;
    canvas.toBlob(blob=>{
      if(closed||!blob?.size||blob.type!=='image/jpeg'||blob.size>128*1024)return;
      const reader=new FileReader();
      reader.onload=()=>{
        if(!closed)notify('thumbnail',{jpeg:reader.result.split(',')[1]});
      };
      reader.readAsDataURL(blob);
    },'image/jpeg',.8);
  };
  requestAnimationFrame(()=>{
    if(window.requestIdleCallback)window.requestIdleCallback(exportCover,{timeout:1500});
    else setTimeout(exportCover,100);
  });
}

async function open(){
  const {title,page,palette,needsThumbnail}=await send('open');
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
  // The native bridge exposes only the already authorized reading copy.
  const [workerBytes,documentBytes]=await Promise.all([read('vendor/pdf.worker.mjs'),read('document.pdf')]);
  if(closed)return;
  worker=URL.createObjectURL(new Blob([workerBytes],{type:'text/javascript'}));
  GlobalWorkerOptions.workerSrc=worker;
  const bytes=new Uint8Array(documentBytes);
  const byteLength=bytes.byteLength; // PDF.js transfers the buffer to its worker.
  try{
    session=await openReaderDocument(bytes,{getDocument,resourceUrl,signal:abort.signal,onPassword:password});
  }catch(error){
    // A cancelled password dialog, worker failure or aborted session says
    // nothing about the validity of the user's file.
    if(!closed&&error instanceof InvalidPDFException)notify('failure',{reason:'invalid_pdf'});
    throw error;
  }
  if(closed)return;
  const pdf=session.pdf;
  const count=pdf.numPages;
  if(!Number.isInteger(count)||count<1||count>READER_MAX_PAGES){
    const tooMany=count>READER_MAX_PAGES;
    notify('failure',{reason:tooMany?'too_many_pages':'invalid_pdf'});
    loading.error(t(tooMany?'暂不支持超过 20,000 页的 PDF。':'无法读取 PDF。'));
    void session.close().catch(()=>{});
    return;
  }
  loading.stage('render');
  const initial=Number.isInteger(page)&&page>=1&&page<=count?page:1;
  // Native page validation needs the count before navigation starts. Author
  // lookup can wait until the restored page is visible.
  await send('document',{pages:count});
  if(closed)return;
  const pages=({'zh-CN':'共 '+count+' 页','zh-TW':'共 '+count+' 頁',ja:'全 '+count+' ページ',en:count+' pages'})[getLocale()];
  el('outline-credit').textContent=pages;
  const loadAuthor=async()=>{
    if(closed)return;
    const author=await pdf.getMetadata().then(data=>data.info?.Author).catch(()=>null);
    const name=typeof author==='string'?author.trim().slice(0,200):'';
    if(closed||!name)return;
    el('outline-credit').textContent=name+'　·　'+pages;
    notify('author',{name});
  };
  // Deduplicate scrolling against the last report, not the page label.
  // An explicit jump is a new operation even if it targets the saved page.
  let coverTask,pendingPage,reportedPage=initial;
  const report=page=>{
    if(closed)return;
    reportedPage=page;
    notify('page',{page});
  };
  const cover=()=>coverTask??=renderCover(pdf);
  highlights=readerHighlights({pdf,byteLength,send,signal:abort.signal,isActive:n=>view?.isPageActive(n)});
  el('outline-toggle').addEventListener('click',cover,{once:true});
  view=installReaderView({pdf,source:location.href,title,TextLayer,initialPage:initial,initialPalette:palette,
    ...readerTranslation({send,signal:abort.signal,document}),
    onSearchHit:searchHit,contentFit:phoneFit(getLocale()),
    savePalette:palette=>notify('palette',{palette}),
    onPage(page,{fromJump}={}){
      updateSlider(page);
      // Search, outline and page controls all use the shared jump path.
      // Only scrolling needs a time window to include inertial motion.
      if(fromJump)intentUntil=0;
      const deliberate=fromJump||(page!==reportedPage&&performance.now()<intentUntil);
      // The controls can be used while PDF.js is still painting. Defer only
      // the latest intentional destination until it is actually visible.
      if(!painted)pendingPage=deliberate?page:null;
      else if(deliberate)report(page);
    },
    // The shared view waits two animation frames after the initial canvas.
    // Highlight loading must not delay the text layer or reader controls.
    onPresented(){void highlights?.presented()?.then(()=>marks?.refresh());},
    onFirstPaint(){
      painted=true;
      loading.complete();
      performance.measure('orna.reader.firstPaint');
      notify('painted');
      if(pendingPage)report(pendingPage);
      requestAnimationFrame(loadAuthor);
      if(needsThumbnail===true)scheduleThumbnail(cover);
    },
    onPageError(node,retry){
      // The initial page can fail before the first successful canvas paint.
      // Uncover the document without marking an unread page as painted.
      loading.complete();
      const message=document.createElement('div'),button=document.createElement('button');
      message.className='page-error';
      message.textContent=t('此页面暂时无法渲染。');
      button.type='button';
      button.textContent=t('重试');
      button.onclick=event=>{event.stopPropagation();retry();};
      message.append(button);
      node.append(message);
    },
  });
  const controls={document,signal:abort.signal,locale:getLocale(),view};
  installMobileTranslation(controls);
  marks=installReadingSheets({...controls,highlights});
  await view.ready;
  if(!closed)installTouchControls(count,initial);
}
open().catch(()=>{
  abort.abort();
  if(!closed)loading.error(t('无法读取 PDF。'));
});
