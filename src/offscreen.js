/* Chromium MV3 offscreen document. Permission checks and queue ownership
 * remain in the background worker. Only runtime messaging is available here. */
import {requestSchemaReady} from './schema-page.mjs';
import {renderCoverJob,removeCover,scopedCoverRenderer} from './cover-document.mjs';
import {createScopedCoverCache} from './scoped-cover-cache.mjs';

async function coverAccess(message){
  const reply=await chrome.runtime.sendMessage({...message,namespace:'orna-cover-access'});
  if(!reply?.ok)throw Error('Account library scope changed');
  if(!reply.scoped)return null;
  const {owner,accessId}=reply;
  if(accessId!==message.accessId||typeof owner!=='string')throw Error('Account library scope changed');
  const lease={owner,accessId,assertActive:async()=>{
    const current=await chrome.runtime.sendMessage({namespace:'orna-cover-access',type:'check',accessId});
    if(!current?.ok||!current.scoped||current.owner!==owner||current.accessId!==accessId)throw Error('Account library scope changed');
  }};
  return {lease,cache:createScopedCoverCache(lease)};
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if(message?.namespace!=='weblibrary-offscreen'||sender.id!==chrome.runtime.id)return false;
  if(sender.url&&sender.url!==chrome.runtime.getURL('src/background.js'))return false;
  if(!['render-cover','remove-cover'].includes(message.type))return false;
  const report=progress=>{chrome.runtime.sendMessage({namespace:'orna-cover-progress',jobId:message.jobId,...progress}).catch(()=>{});};
  requestSchemaReady().then(async()=>{
    const access=await coverAccess(message);
    if(message.type==='remove-cover'){
      await (access?.cache.removeCover||removeCover)(message.bookId);
      return {ok:true};
    }
    const render=access?scopedCoverRenderer(access.lease,access.cache):renderCoverJob;
    const result=await render(message,{report});
    await access?.lease.assertActive();
    return result;
  }).then(sendResponse).catch(error=>sendResponse({ok:false,error:error?.message||String(error)}));
  return true;
});
