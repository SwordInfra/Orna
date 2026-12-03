/* Chromium MV3 offscreen document. Permission checks and queue ownership
 * remain in the background worker. */
import {requestSchemaReady} from './schema-page.mjs';
import {renderCoverJob,removeCover} from './cover-document.mjs';

chrome.runtime.onMessage.addListener((message,_sender,sendResponse)=>{
  if(message?.namespace!=='weblibrary-offscreen')return false;
  if(message.type==='remove-cover'){
    requestSchemaReady().then(()=>removeCover(message.bookId)).then(()=>sendResponse({ok:true})).catch(error=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if(message.type!=='render-cover')return false;
  const report=progress=>{chrome.runtime.sendMessage({namespace:'orna-cover-progress',jobId:message.jobId,...progress}).catch(()=>{});};
  requestSchemaReady().then(()=>renderCoverJob(message,{report})).then(sendResponse)
    .catch(error=>sendResponse({ok:false,error:error?.message||String(error)}));
  return true;
});
