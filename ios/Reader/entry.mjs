import {illustrationBudget} from './flow-article.mjs';
import {phoneFit} from './content-fit.mjs';
import {continuousFind} from './continuous-find.mjs';
import {textMode} from './text-mode.mjs';
import {pinchZoom,searchHit,jumpPanel} from './touch.mjs';
import {getDocument, GlobalWorkerOptions, InvalidPDFException, PDFDataRangeTransport, PDFWorker, TextLayer} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {readerHighlights} from './annotations.mjs';
import {installMobileTranslation,readerTranslation} from './translation.mjs';
import {installBookmark} from './bookmark.mjs';
import {installReadingSheets} from './reading-sheets.mjs';
import {openReaderDocument} from '../../src/reader/document.mjs';
import {installReaderView,READER_MAX_PAGES} from '../../src/reader/view.mjs';
import {installReaderLoading,PDF_BLOCK_SIZE,MAX_DOCUMENT_SIZE} from '../../src/reader/loading.mjs';
import {setLocale, resolveLanguage, getLocale, localizeStatic, t} from '../../src/i18n.mjs';

const el=id=>document.getElementById(id);
const send=(type,values={})=>window.webkit.messageHandlers.reader.postMessage({type,...values});
const notify=(type,values)=>void send(type,values).catch(()=>{});
const abort=new AbortController();
const resourceUrl=path=>new URL(path,location.href).href;
const loading=installReaderLoading(document,t);
const position=document.createElement('div');
position.id='loading-position';
position.hidden=true;
el('loading-label').after(position);
const compact=()=>matchMedia('(max-width: 849px)').matches;
let view,session,worker,parser,appearance,retrying,highlights,marks,painted=false,closed=false;
let intentUntil=0;

function closeDocument(){
  // A caller-owned PDFWorker outlives its loading task.
  void session?.close().catch(()=>{}).finally(()=>parser?.destroy());
}

function stop(){
  if(closed)return;
  closed=true;
  view?.close();
  abort.abort();
  highlights=null;
  closeDocument();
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
  position.hidden=true;
  el('password-hint').textContent=t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。');
  el('cancel').onclick=()=>dialog.close('cancel');
  dialog.returnValue='';
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      position.hidden=!!retrying;
      const value=input.value;
      input.value='';
      resolve(dialog.returnValue==='ok'?value:null);
    };
    dialog.showModal();
    input.focus();
  });
}

function layout(stage,page,total){
  loading.stage(stage);
  const n=Number.isInteger(page)&&page>0&&page<=READER_MAX_PAGES?page:1;
  const known=Number.isInteger(total)&&total>=n&&total<=READER_MAX_PAGES;
  const [label,detail]=({
    'zh-CN':['正在排版','第 '+n+' 页'+(known?'　/　共 '+total+' 页':'')],
    'zh-TW':['正在排版','第 '+n+' 頁'+(known?'　/　共 '+total+' 頁':'')],
    ja:['レイアウト中',n+' ページ'+(known?'　/　全 '+total+' ページ':'')],
    en:['Preparing layout','Page '+n+(known?' of '+total:'')]
  })[getLocale()];
  el('loading-label').textContent=label;
  position.textContent=detail;
  position.hidden=false;
}

function updateSlider(page){
  const slider=el('slider');
  slider.value=String(page);
  const total=Number(slider.max);
  if(total>0){
    el("reading-pages").textContent=page+" / "+total;
    const percent=page===total?100:Math.min(99.9,Math.max(0.1,Math.round(page*1000/total)/10));
    el("reading-percent").textContent=percent+"%";
  }
  const fraction=(page-1)/Math.max(1,Number(slider.max)-1);
  slider.style.setProperty('--progress',fraction*100+'%');
}

function installAppearance(pdf,reflow,fontSize){
  const [paper,text,size,reset,zoom,smaller,larger,notes]=({
    'zh-CN':['原版','图文重排','字号','默认','缩放','减小字号','增大字号',{
      empty:'此页未提取到文字。其他页将继续尝试。',noBody:'此页未找到可读正文，已保留原版。',
      dense:'此页文字过多，已保留原版。',
      layout:'此页版面复杂，已保留原版。其他页将继续尝试。',
      error:'文字提取失败。点「图文重排」重试。',partial:'部分内容可能未保留，可切换到原版核对。'
    }],
    'zh-TW':['原版','圖文重排','字級','預設','縮放','縮小字級','放大字級',{
      empty:'此頁未擷取到文字。其他頁會繼續嘗試。',noBody:'此頁未找到可讀正文，已保留原版。',
      dense:'此頁文字過多，已保留原版。',
      layout:'此頁版面複雜，已保留原版。其他頁會繼續嘗試。',
      error:'文字擷取失敗。點「圖文重排」重試。',partial:'部分內容可能未保留，可切換到原版確認。'
    }],
    ja:['原版','リフロー','文字サイズ','標準','倍率','文字を小さく','文字を大きく',{
      empty:'文字が見つかりません。他のページで再試行します。',noBody:'本文が見つからないため、原版を表示します。',
      dense:'文字量が多すぎるため、原版を表示します。',
      layout:'複雑なレイアウトのため、他のページで再試行します。',
      error:'文字を抽出できません。「リフロー」をタップして再試行してください。',partial:'一部の内容が含まれない場合があります。原版でご確認ください。'
    }],
    en:['Original','Reflow','Size','Reset','Zoom','Decrease font size','Increase font size',{
      empty:'No text found. Reflow will try other pages.',noBody:'No body text found. Showing Original.',
      dense:'Too much text on this page. Showing Original.',
      layout:'Complex layout. Reflow will try other pages.',
      error:'Text extraction failed. Tap Reflow to retry.',partial:'Some content may be missing. Check Original for the full page.'
    }]
  })[getLocale()];
  el('paper-mode').textContent=paper;
  el('text-mode').textContent=text;
  el('font-caption').textContent=size;
  el('font-default').textContent=reset;
  el('zoom-caption').textContent=zoom;
  el('font-smaller').setAttribute('aria-label',smaller);
  el('font-larger').setAttribute('aria-label',larger);
  let font=Number.isInteger(fontSize)&&fontSize%2===0&&fontSize>=14&&fontSize<=32?fontSize:20;
  let preferred=reflow===true;
  const flow=textMode({pdf,signal:abort.signal,changed:refresh,locale:getLocale()});
  function refresh(){
    const showSize=flow.enabled&&!flow.unsupported;
    el('paper-mode').setAttribute('aria-pressed',String(!flow.enabled));
    el('text-mode').setAttribute('aria-pressed',String(flow.enabled));
    el('zoom').hidden=showSize;
    el('font-controls').hidden=!showSize;
    el('flow-note').textContent=notes[flow.reason]??'';
    el('flow-note').hidden=!flow.reason;
    el('font-size').textContent=String(font);
    el('font-smaller').disabled=font<=14;
    el('font-larger').disabled=font>=32;
  }
  function resize(value){
    const next=Math.max(14,Math.min(32,Math.round(value/2)*2));
    if(font===next)return;
    font=next;
    flow.resize(font);
    refresh();
    notify('fontSize',{fontSize:font});
  }
  for(const [id,enabled] of [['paper-mode',false],['text-mode',true]]){
    el(id).onclick=()=>{
      if(enabled&&flow.reason==='error')return flow.retry();
      if(!el('find-controls').hidden)view.endFind();
      preferred=enabled;
      flow.set(enabled);
      notify('reflow',{enabled});
    };
  }
  el('font-smaller').onclick=()=>resize(font-2);
  el('font-larger').onclick=()=>resize(font+2);
  el('font-default').onclick=()=>resize(20);
  // The shared palette dismisses after a pick. Keep the iOS sheet open
  // in the same event so paper and size can be compared side by side.
  el('palette-grid').addEventListener('click',event=>{
    const swatch=event.target.closest('button[data-palette]');
    if(!swatch||!el('palette-panel').hidden)return;
    el('palette-toggle').click();
    swatch.focus({preventScroll:true});
  });
  // The same jump handles touch, keyboard and repeated matches. Only an
  // explicit appearance action changes the preference or the font size.
  const restore=(node,align)=>{if(preferred)flow.restore(node,align);};
  function beforeJump(kind){
    flow.cancelRestore();
    if(!flow.enabled||(kind!=='search'&&kind!=='highlight'))return;
    flow.set(false);
    return restore;
  }
  flow.resize(font);
  flow.set(preferred);
  refresh();
  return {refresh,beforeJump,zoom(ratio,page){
    if(flow.visible)resize(font*ratio);
    else view.zoom(ratio,page);
  }};
}

function installTouchControls(total){
  const slider=el('slider'),number=el('page-number'),scroller=el('scroller');
  number.style.width=Math.max(34,12+String(total).length*11)+'px';
  const intent=()=>{intentUntil=performance.now()+1300;};
  const idle=()=>{intentUntil=0;};
  const scroll=()=>{intent();document.body.classList.add('quiet');};
  // Restoring page, rotating, pinch zooming and fitting the sidebar must
  // not turn a layout observation into an edit of the cloud reading point.
  window.addEventListener('resize',idle);
  pinchZoom(scroller,appearance,idle,scroll);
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
    if(el('bookmark-editor').open||el('figure-viewer').open)return;
    if(e.key==='Tab'&&(e.target===scroller||e.target===document.body))document.body.classList.remove('quiet');
    if(['PageUp','PageDown','ArrowUp','ArrowDown','Home','End',' '].includes(e.key))intent();
  });
  document.addEventListener('click',e=>{
    if(e.target.closest('#outline-toggle,#outline-close,#fit,#zoom-in,#zoom-out,#palette-panel,#marks-toggle,.reading-sheet,#reading-veil,#selection-toolbar'))idle();
  },true);

  slider.oninput=()=>view.scrub(Number(slider.value));
  slider.onchange=slider.onpointerup=slider.onpointercancel=slider.onblur=view.endScrub;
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
  // Command-F can open search without a tap on the toolbar.
  el('search-input').addEventListener('focus',()=>document.body.classList.remove('quiet'));
  el('search-input').addEventListener('input',idle);
  el('palette-toggle').disabled=false;
  el('navigation').hidden=false;
  if(getLocale()!=='en')for(const swatch of document.querySelectorAll('.swatch'))swatch.textContent='文';
}

async function renderCover(pdf){
  const canvas=el('outline-cover');
  // Look up only the current document, after first paint or an explicit
  // outline tap. A hit needs no PDF page render or new JPEG export.
  try{
    const jpeg=await send('cachedThumbnail');
    if(closed)return;
    if(typeof jpeg==='string'&&jpeg.length>0&&jpeg.length<=Math.ceil(128*1024/3)*4){
      const image=new Image();
      image.src='data:image/jpeg;base64,'+jpeg;
      await image.decode();
      if(closed)return;
      if(image.naturalWidth<=384&&image.naturalHeight<=384){
        canvas.width=image.naturalWidth;
        canvas.height=image.naturalHeight;
        canvas.getContext('2d').drawImage(image,0,0);
        canvas.hidden=false;
        return;
      }
    }
  }catch{/* A missing or damaged thumbnail can be regenerated from the active PDF. */}
  if(closed)return;
  try{
    const page=await pdf.getPage(1),size=page.getViewport({scale:1});
    if(closed)return;
    const viewport=page.getViewport({scale:Math.min(256/size.width,384/size.height)});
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

// PDF.js has no way to resume a failed range transport. Keep its request
// pending while the reader retries only the missing block, or closes.
function waitForRetry(){
  if(retrying)return retrying;
  const status=el('status'),label=el('loading-label'),button=document.createElement('button');
  const stage=status.dataset.stage,previous=label.textContent;
  el('workspace').setAttribute('aria-busy','false');
  status.hidden=false;
  status.dataset.stage='error';
  position.hidden=true;
  label.textContent=t('无法读取 PDF。');
  button.type='button';
  button.textContent=t('重试');
  status.append(button);
  retrying=new Promise(resolve=>{
    const finish=()=>{
      abort.signal.removeEventListener('abort',finish);
      button.remove();
      status.dataset.stage=stage;
      label.textContent=previous;
      retrying=null;
      position.hidden=el('password').open;
      if(painted)loading.complete();
      else el('workspace').setAttribute('aria-busy','true');
      resolve();
    };
    button.onclick=finish;
    abort.signal.addEventListener('abort',finish,{once:true});
  });
  return retrying;
}

async function documentSource(length,read){
  if(!Number.isSafeInteger(length)||length<1||length>MAX_DOCUMENT_SIZE)throw Error();
  const chunkSize=PDF_BLOCK_SIZE,signal=abort.signal;
  async function block(begin,end){
    for(;;){
      signal.throwIfAborted();
      try{
        const bytes=await read('document-block/'+(begin/chunkSize));
        signal.throwIfAborted();
        if(bytes.byteLength===end-begin)return new Uint8Array(bytes);
      }catch{signal.throwIfAborted();}
      await waitForRetry();
    }
  }
  const initialData=await block(0,Math.min(length,chunkSize));
  return initialData.length===length?initialData:{length,chunkSize,initialData,read:block};
}

async function open(){
  const {title,page,pages:knownPages,palette,needsThumbnail,reflow,fontSize,length}=await send('open');
  if(closed)return;
  setLocale(resolveLanguage('auto',navigator.language));
  localizeStatic(document);
  el('reader-title').textContent=el('outline-title').textContent=title;
  el('back-label').textContent=({'zh-CN':'书架','zh-TW':'書架',ja:'本棚',en:'Library'})[getLocale()];
  const appearanceLabel=({'zh-CN':'阅读外观','zh-TW':'閱讀外觀',ja:'表示設定',en:'Appearance'})[getLocale()];
  const search=({'zh-CN':'文内搜索','zh-TW':'文內搜尋',ja:'文書内検索',en:'Search in document'})[getLocale()];
  el('search-panel').querySelector('strong').textContent=search;
  el('search-panel').setAttribute('aria-label',search);
  el('palette-panel').querySelector('strong').textContent=appearanceLabel;
  for(const id of ['palette-panel','palette-toggle'])el(id).setAttribute('aria-label',appearanceLabel);
  el('password').querySelector('[value=ok]').textContent=({'zh-CN':'确定','zh-TW':'確定',ja:'決定',en:'OK'})[getLocale()];
  layout('parse',page,knownPages);
  const read=async path=>{
    const r=await fetch(resourceUrl(path),{signal:abort.signal,credentials:'omit',cache:'no-store'});
    if(!r.ok&&r.status!==0)throw Error();
    return r.arrayBuffer();
  };
  // A blob worker avoids WebKit's module worker origin restrictions for app schemes.
  // The native bridge exposes only the already authorized reading copy.
  const [workerBytes,bytes]=await Promise.all([read('vendor/pdf.worker.mjs'),documentSource(length,read)]);
  if(closed)return;
  worker=URL.createObjectURL(new Blob([workerBytes],{type:'text/javascript'}));
  GlobalWorkerOptions.workerSrc=worker;
  // A worker blocked on a PDF range cannot acknowledge graceful shutdown.
  const ranged=!(bytes instanceof Uint8Array);
  if(ranged)parser=new PDFWorker();
  try{
    session=await openReaderDocument(bytes,{resourceUrl,signal:abort.signal,onPassword:password,
      getDocument:parser?options=>getDocument({...options,worker:parser}):getDocument,
      PDFDataRangeTransport,abortPendingRange:()=>parser.destroy()});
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
    position.hidden=true;
    loading.error(t(tooMany?'暂不支持超过 20,000 页的 PDF。':'无法读取 PDF。'));
    closeDocument();
    return;
  }
  const initial=Number.isInteger(page)&&page>=1&&page<=count?page:1;
  layout('render',initial,count);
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
    pendingPage=null;
    reportedPage=page;
    notify('page',{page});
  };
  // A jump can arrive well before the destination's PDF block. Only save
  // the latest deliberate destination, once its canvas actually exists.
  const paintedPage=n=>el('pages').children[n-1]?.dataset.painted==='true';
  if(ranged){
    const observer=new MutationObserver(()=>{
      if(painted&&pendingPage&&paintedPage(pendingPage))report(pendingPage);
    });
    observer.observe(el('pages'),{subtree:true,attributes:true,attributeFilter:['data-painted']});
    abort.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  }
  const cover=()=>coverTask??=renderCover(pdf);
  highlights=readerHighlights({pdf,byteLength:length,send,signal:abort.signal,isActive:n=>view?.isPageActive(n)});
  el('outline-toggle').addEventListener('click',cover,{once:true});
  view=installReaderView({pdf,source:location.href,title,TextLayer,initialPage:initial,initialPalette:palette,retainNearby:true,illustrationBudget,
    ...readerTranslation({send,signal:abort.signal,document}),
    onSearchHit:searchHit,contentFit:phoneFit(getLocale()),
    onFindChange:continuousFind({getView:()=>view,signal:abort.signal,locale:getLocale()}),
    beforeJump:kind=>appearance?.beforeJump(kind),
    savePalette:palette=>notify('palette',{palette}),
    onPage(page,{fromJump}={}){
      updateSlider(page);
      appearance?.refresh();
      // Search, outline and page controls all use the shared jump path.
      // Only scrolling needs a time window to include inertial motion.
      if(fromJump)intentUntil=0;
      const deliberate=fromJump||(page!==reportedPage&&performance.now()<intentUntil);
      // The controls can be used while PDF.js is still painting. Defer only
      // the latest intentional destination until it is actually visible.
      if(!painted||(ranged&&!paintedPage(page)))pendingPage=deliberate?page:null;
      else if(deliberate)report(page);
      else pendingPage=null;
    },
    // The shared view waits two animation frames after the initial canvas.
    // Highlight loading must not delay the text layer or reader controls.
    onPresented(){void highlights?.presented()?.then(()=>marks?.refresh());},
    onFirstPaint(){
      painted=true;
      // Switch atomically with the loading cover. An opening page error may
      // already have exposed the controls for navigation to a readable page.
      if(!el('status').hidden)document.body.classList.add('quiet');
      if(!retrying)loading.complete();
      performance.measure('orna.reader.firstPaint');
      notify('painted');
      if(pendingPage&&paintedPage(pendingPage))report(pendingPage);
      requestAnimationFrame(loadAuthor);
      if(needsThumbnail===true)scheduleThumbnail(cover);
    },
    onPageError(node,retry){
      // The initial page can fail before the first successful canvas paint.
      // Uncover the document without marking an unread page as painted.
      if(!retrying)loading.complete();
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
  const openBookmark=installBookmark({...controls,title,send});
  installMobileTranslation({...controls,openBookmark,notify});
  marks=installReadingSheets({...controls,highlights});
  await view.ready;
  if(closed)return;
  el('slider').max=String(count);
  updateSlider(Number(el('page-number').value)||initial);
  appearance=installAppearance(pdf,reflow,fontSize);
  installTouchControls(count);
}
open().catch(()=>{
  abort.abort();
  parser?.destroy();
  position.hidden=true;
  if(!closed)loading.error(t('无法读取 PDF。'));
});
