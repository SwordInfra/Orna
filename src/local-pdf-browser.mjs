import {hasFileSchemeAccess} from './browser/identity.mjs';
import { describeRecordUrl } from './core.mjs';

export function localPdfDirectory(records, os) {
  const windows=os==='win';
  // Cloud Sync also retains paths from other devices. A POSIX root is not
  // navigable on Windows, and a Windows drive is not a POSIX directory.
  const latest=records.filter(b=>{
    const descriptor=describeRecordUrl(b.url);
    if(descriptor?.kind!=='pdf'||!descriptor.url.startsWith('file:'))return false;
    const url=new URL(descriptor.url);
    const drive=/^\/[a-z]:\//i.test(url.pathname);
    return !url.host && (windows ? drive : !drive);
  }).sort((a,b)=>(b.lastOpenedAt||0)-(a.lastOpenedAt||0))[0];
  return latest ? new URL('.', latest.url).href : windows ? 'file:///C:/' : 'file:///';
}

// Ordinary file inputs do not disclose the absolute filesystem path. Let
// Chromium display its native directory listing instead; only observe the
// tab explicitly created for this operation, and never enumerate files.
export function createLocalPdfBrowser({api=chrome,onSelect,onError=console.error}) {
  let browsing, opening=false;
  function stop() {
    browsing=undefined;
    api.tabs.onUpdated.removeListener(updated);
    api.tabs.onRemoved.removeListener(removed);
  }
  async function select(url, current) {
    stop();
    onSelect(url);
    try {
      await api.tabs.update(current.ownerId,{active:true});
      await api.tabs.remove(current.id);
    } catch(error) { onError(error); }
  }
  function updated(id,change,tab) {
    if(!browsing || id!==browsing.id || change.status!=='complete') return;
    const descriptor=describeRecordUrl(tab.url);
    if(descriptor?.kind==='pdf' && descriptor.url.startsWith('file:')) {
      select(descriptor.url,browsing).catch(onError);
    }
  }
  function removed(id) {
    if(browsing && (id===browsing.id || id===browsing.ownerId)) stop();
  }
  async function open(records) {
    if(opening) return;
    if(browsing) { await api.tabs.update(browsing.id,{active:true}); return; }
    opening=true;
    try {
      if(!await hasFileSchemeAccess(api)) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
      const {os}=await api.runtime.getPlatformInfo();
      const directory=localPdfDirectory(records,os);
      const owner=await api.tabs.getCurrent();
      if(!owner?.id) throw new Error('无法打开文件浏览器。');
      const tab=await api.tabs.create({url:directory,windowId:owner.windowId,active:true});
      browsing={id:tab.id,ownerId:owner.id};
      api.tabs.onUpdated.addListener(updated);
      api.tabs.onRemoved.addListener(removed);
    } finally {opening=false;}
  }
  return {open};
}
