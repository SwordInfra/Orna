import {hasFileSchemeAccess} from '../browser/identity.mjs';

// Runs in the isolated world of the outer document. Chromium wraps a PDF
// in HTML. A URL match alone could rename an ordinary page after navigation.
function setOuterTitle(source,title){
  if(window.top!==window||location.href.split('#')[0]!==source||!document.body)return false;
  const root=chrome.dom?.openOrClosedShadowRoot?.(document.body);
  if(!root?.querySelector('iframe[type="application/pdf"][internalid]'))return false;
  document.title=title;
  return true;
}

// Only a browser-supplied, full-page MIME stream can create this binding.
// Keep writes ordered so a delayed rename cannot undo an account revocation.
export function createReaderTabTitle(api,doc,{tabId,source},signal){
  let pending=Promise.resolve(),version=0,documentId;
  return title=>{
    const current=++version,reset=title===undefined,label=title??'Orna Reader';
    doc.title=label;
    pending=pending.then(async()=>{
      if(current!==version||reset&&!documentId)return;
      const url=new URL(source);
      if(url.username||url.password)return;
      const allowed=url.protocol==='file:'?await hasFileSchemeAccess(api):
        ['https:','http:'].includes(url.protocol)&&await api.permissions.contains({origins:[url.protocol+'//'+url.hostname+'/*']});
      if(!allowed||version!==current||signal.aborted&&!reset)return;
      const [applied]=await api.scripting.executeScript({
        target:documentId?{tabId,documentIds:[documentId]}:{tabId,frameIds:[0]},
        world:'ISOLATED',injectImmediately:true,func:setOuterTitle,args:[source.split('#')[0],label]
      });
      if(applied?.result&&applied.frameId===0)documentId=applied.documentId;
    }).catch(()=>{}); // Site access may be withheld or the tab already gone.
  };
}
