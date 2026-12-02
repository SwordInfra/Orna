import {browserKind,hasFileSchemeAccess} from './browser/identity.mjs';
import {normalizePdfUrl} from './core.mjs';

// Safari may ignore the file host permission or report false through the
// Chromium-compatible API. A declared permission allows an experimental
// read attempt, not a claim that access was granted. The browser enforces
// access at fetch time. Chromium retains its explicit file-access gate.
export async function localPdfAccess(api,userAgent){
  let granted=false;
  try{granted=await hasFileSchemeAccess(api);}catch{}
  if(browserKind(userAgent)!=='safari')return {granted,canAttempt:granted};
  try{granted=granted||Boolean(await api.permissions?.contains?.({origins:['file:///*']}));}catch{}
  const declared=api.runtime?.getManifest?.()?.host_permissions?.includes('file:///*')===true;
  return {granted,canAttempt:granted||declared};
}
export const mayAttemptLocalPdfRead=async(api,userAgent)=>(await localPdfAccess(api,userAgent)).canAttempt;
const fail=(code,message=code)=>Object.assign(Error(message),{code});

// Callers check record ownership, source permission and (for cloud upload)
// consent before accessing this source. Never send credentials to file URLs.
export async function readLocalPdf(raw,{signal}={}, {fetcher=fetch}={}){
  const url=normalizePdfUrl(raw);
  if(!url?.startsWith('file:'))throw fail('invalid_pdf');
  signal?.throwIfAborted();
  try{
    const response=await fetcher(url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal});
    signal?.throwIfAborted();
    if(!response.ok&&response.status!==404)throw fail('local_file_read_failed','无法读取本地 PDF，请检查文件是否存在以及浏览器的文件访问权限。');
    return response;
  }catch(error){
    if(signal?.aborted)throw signal.reason;
    throw fail('local_file_read_failed','无法读取本地 PDF，请检查文件是否存在以及浏览器的文件访问权限。');
  }
}
