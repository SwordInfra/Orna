// Portable PDF progress, independent of the browser or reader.
// v1 carries detailed positions; v2 carries only an observed page.

export const MAX_PDF_PAGE=10000000;
export const validPage=n=>Number.isSafeInteger(n)&&n>=1&&n<=MAX_PDF_PAGE;
export const validOperationTime=n=>Number.isSafeInteger(n)&&n>0;
const nonNegative=n=>Number.isSafeInteger(n)&&n>=0;
const assert=(condition,message)=>{if(!condition)throw Error(message);};

export function pageProgress(previous,page,now=Date.now(),{observed=false}={}){
  assert(validPage(page),'阅读进度页码超出范围');
  assert(nonNegative(now),'进度时间无效');
  // Reconciliation/restoration is not a new reading event. A caller with a
  // genuine later observation may retain its time even at the same page.
  if(previous?.page===page&&!observed)return previous;
  const before=nonNegative(previous?.updatedAt)?previous.updatedAt:0;
  return {version:2,page,updatedAt:Math.max(now,Math.min(Number.MAX_SAFE_INTEGER,before+1)),...(validOperationTime(now)?{operationAt:now}:{})};
}
