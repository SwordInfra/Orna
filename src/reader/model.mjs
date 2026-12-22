// The view owns presentation only. Neither source access nor account state is
// inferred from document contents or from the browser used to visit Console.
export const READER_PALETTES=Object.freeze({
  original:Object.freeze({workspace:'#eae9ed',paper:'#ffffff',pageInk:'#000000',ink:'#33343a',line:'#d4d2da',selection:'#dcd9e4'}),
  warm:Object.freeze({workspace:'#e5dcc8',paper:'#f5eedc',pageInk:'#221d14',ink:'#514535',line:'#cfc2a8',selection:'#d8cbb0'}),
  green:Object.freeze({workspace:'#d4e2cc',paper:'#e5efdf',pageInk:'#19281b',ink:'#354936',line:'#bdcdb5',selection:'#c4d8bc'}),
  night:Object.freeze({workspace:'#1e2024',paper:'#2b2e33',pageInk:'#f1f2f4',ink:'#d8dbe0',line:'#43474d',selection:'#41464e'})
});
export const normalizePalette=value=>Object.hasOwn(READER_PALETTES,value)?value:'original';

export function pageFromAnchor(source,total){
  try{
    const values=new URLSearchParams(new URL(source).hash.slice(1)).getAll('page');
    if(values.length!==1||!/^\d+$/.test(values[0]))return null;
    const page=Number(values[0]);
    return Number.isSafeInteger(page)&&page>=1&&page<=total?page:null;
  }catch{return null;}
}

// Align both CSS and physical pixel grids for common fractional display
// ratios. Chromium can snap fractional CSS geometry again during painting;
// e.g. at 1.25x, a multiple of 4 CSS pixels is exactly 5 physical pixels.
// Bound the CSS rounding to a few pixels, falling back to the physical grid
// for unusual ratios rather than rounding an entire page by a large amount.
export function readerPixelGrid(dpr=1){
  for(let denominator=1;denominator<=8;denominator++){
    if(Math.abs(dpr*denominator-Math.round(dpr*denominator))<1e-6)return denominator;
  }
  return 1/dpr;
}
export function readerPageGeometry(width,height,dpr=1){
  const grid=readerPixelGrid(dpr);
  const snap=value=>Math.max(1,Math.round(value/grid))*grid;
  return {width:snap(width),height:snap(height)};
}
export function readerPixelOffset(origin,dpr){
  const grid=readerPixelGrid(dpr);
  return Math.round(origin/grid)*grid-origin;
}
export function boundedViewport(page,scale,dpr=1,maxPixels=16000000){
  if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(dpr)||dpr<=0||
    !Number.isSafeInteger(maxPixels)||maxPixels<1)throw Error('Invalid render scale or budget');
  const viewport=page.getViewport({scale});
  const {width,height}=viewport;
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)
    throw Error('Invalid PDF page dimensions');
  const css=readerPageGeometry(width,height,dpr);
  const physicalWidth=Math.round(css.width*dpr),physicalHeight=Math.round(css.height*dpr);
  const outputScale=Math.min(dpr,Math.sqrt(maxPixels/width/height),maxPixels/width,maxPixels/height);
  const unrestricted=physicalWidth*physicalHeight<=maxPixels;
  const pixelWidth=unrestricted?physicalWidth:Math.max(1,Math.floor(width*outputScale));
  const pixelHeight=unrestricted?physicalHeight:Math.max(1,Math.min(Math.floor(height*outputScale),Math.floor(maxPixels/pixelWidth)));
  return {viewport,outputScale:unrestricted?dpr:outputScale,pixelWidth,pixelHeight,cssWidth:css.width,cssHeight:css.height};
}

// Page slots are vertically ordered, including mixed-size PDFs. Locate the
// first intersection by its bottom edge, then read only the visible range.
export function readerVisibleRects(count,read,top,bottom){
  const rects=[];
  if(bottom<=top)return rects;
  let lo=0,hi=count;
  while(lo<hi){
    const mid=Math.floor((lo+hi)/2);
    if(read(mid).bottom<=top)lo=mid+1;else hi=mid;
  }
  for(let i=lo;i<count;i++){
    const rect=read(i);
    if(rect.top>=bottom)break;
    rects.push({page:i+1,top:rect.top,bottom:rect.bottom});
  }
  return rects;
}

export function visiblePage(rects,top,bottom,requested){
  let selected=null,max=0;
  for(const rect of rects){
    const overlap=Math.max(0,Math.min(rect.bottom,bottom)-Math.max(rect.top,top));
    // Scroll clamping at the end can leave several complete pages in view.
    if(rect.page===requested&&overlap>0&&rect.top>=top-1&&rect.bottom<=bottom+1)return requested;
    if(overlap>max||(overlap>0&&overlap===max&&rect.page<selected)){
      selected=rect.page;max=overlap;
    }
  }
  return selected;
}

// PDF outlines may refer to named destinations, page indices or PDF references.
// Never execute external links, scripts or launch actions from outline entries.
export async function resolveOutline(pdf){
  const roots=await pdf.getOutline();
  async function visit(items){
    const result=[];
    for(const item of items??[]){
      const children=await visit(item.items);
      let page=null;
      try{
        const dest=typeof item.dest==='string'?await pdf.getDestination(item.dest):item.dest;
        const ref=Array.isArray(dest)?dest[0]:null;
        if(ref!==null&&ref!==undefined){
          const index=Number.isInteger(ref)?ref:await pdf.getPageIndex(ref);
          if(Number.isInteger(index)&&index>=0&&index<pdf.numPages)page=index+1;
        }
      }catch{/* Invalid destinations should not break navigation elsewhere. */}
      const title=typeof item.title==='string'?item.title.trim():'';
      if(title&&(page!==null||children.length))result.push({title,page,children});
      else result.push(...children);
    }
    return result;
  }
  return visit(roots);
}

export const READER_PAGE_GUTTER=40;
export function fitReaderScale(pageWidth,availableWidth){
  if(!Number.isFinite(pageWidth)||pageWidth<=0||!Number.isFinite(availableWidth)||availableWidth<=0)return 1;
  return Math.min(8,Math.max(.1,(availableWidth-READER_PAGE_GUTTER)/pageWidth));
}
export function readerDocumentTitle(source,recordTitle){
  if(typeof recordTitle==='string'&&recordTitle.trim())return recordTitle.trim();
  try{
    const name=decodeURIComponent(new URL(source).pathname.split('/').pop()||'').replace(/\.pdf$/i,'').replace(/\s+/g,' ').trim();
    return name||'PDF';
  }catch{return 'PDF';}
}

// 1 PDF point = 96/72 CSS pixels at nominal 100%. Automatic reading
// preserves margins when possible and caps enlargement relative to paper
// size. Explicit fit width/page remain available independently.
export const PDF_CSS_SCALE=96/72;
export const READER_PAGE_VERTICAL_GUTTER=44;
export function readerScale(mode,width,height,availableWidth,availableHeight){
  const fitWidth=fitReaderScale(width,availableWidth);
  const fitHeight=Number.isFinite(height)&&height>0&&Number.isFinite(availableHeight)&&availableHeight>0?
    Math.max(.1,(availableHeight-READER_PAGE_VERTICAL_GUTTER)/height):fitWidth;
  if(mode==='width')return fitWidth;
  if(mode==='page')return Math.min(fitWidth,fitHeight);
  const natural=PDF_CSS_SCALE;
  const limit=natural*1.5;
  const comfortableWidth=Number.isFinite(width)&&width>0&&Number.isFinite(availableWidth)&&availableWidth>0?Math.max(natural,availableWidth*.85/width):fitWidth;
  return width>height?Math.min(fitWidth,fitHeight,limit):Math.min(fitWidth,comfortableWidth,limit);
}

// Render at physical screen density rather than capping Retina at 2x.
// Normally the current and adjacent pages fit this three-canvas budget.
// At smaller zoom, share the same 48M backing pixels across visible pages.
export const READER_MAX_CANVAS_PIXELS=16000000;
export const READER_MAX_ACTIVE_PAGES=3;
export function readerRasterOptions(dpr){
  return {dpr:Number.isFinite(dpr)&&dpr>0?dpr:1,maxPixels:READER_MAX_CANVAS_PIXELS};
}
