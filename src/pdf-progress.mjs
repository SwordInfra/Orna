// Portable PDF progress, independent of the browser or reader.
// v1 carries detailed positions; v2 carries only an observed page.

export const MAX_PDF_PAGE=10000000;
export const validPage=n=>Number.isSafeInteger(n)&&n>=1&&n<=MAX_PDF_PAGE;
export const validOperationTime=n=>Number.isSafeInteger(n)&&n>0;
const nonNegative=n=>Number.isSafeInteger(n)&&n>=0;
const assert=(condition,message)=>{if(!condition)throw Error(message);};

export function normalizeProgress(raw,{allowPageOnly=true}={}){
  assert(raw&&typeof raw==='object'&&!Array.isArray(raw),'阅读进度无效');
  assert(raw.version===1||(allowPageOnly&&raw.version===2),'阅读进度版本不支持');
  if(raw.version===2){
    assert(validPage(raw.page),'阅读进度页码超出范围');
    assert(nonNegative(raw.updatedAt),'进度时间无效');
    assert(raw.operationAt===undefined||validOperationTime(raw.operationAt),'阅读操作时间无效');
    return {version:2,page:raw.page,updatedAt:raw.updatedAt,...(raw.operationAt===undefined?{}:{operationAt:raw.operationAt})};
  }
  // Preserve the existing backup v1 contract (including precision and range).
  assert(Number.isSafeInteger(raw.page)&&raw.page>=1&&nonNegative(raw.pageCount)&&raw.page<=raw.pageCount,'阅读进度页码超出范围');
  assert(typeof raw.offset==='number'&&Number.isFinite(raw.offset)&&raw.offset>=0&&raw.offset<=1,'页内进度无效');
  assert(typeof raw.zoom==='number'&&Number.isFinite(raw.zoom)&&raw.zoom>=.5&&raw.zoom<=3,'缩放比例无效');
  assert(nonNegative(raw.updatedAt),'进度时间无效');
  return {version:1,page:raw.page,offset:raw.offset,zoom:raw.zoom,pageCount:raw.pageCount,updatedAt:raw.updatedAt};
}

export function pageProgress(previous,page,now=Date.now()){
  assert(validPage(page),'阅读进度页码超出范围');
  assert(nonNegative(now),'进度时间无效');
  if(previous?.page===page)return previous;
  const before=nonNegative(previous?.updatedAt)?previous.updatedAt:0;
  return {version:2,page,updatedAt:Math.max(now,Math.min(Number.MAX_SAFE_INTEGER,before+1)),...(validOperationTime(now)?{operationAt:now}:{})};
}
