// The worker can restart at any time. Ask the live extension page at each
// sample, so no persisted "ready" flag can survive a reload or a failed open.
export async function listenForReadingSamples({browser,doc,signal,accessId,record,streamTabId}){
  const win=doc.defaultView;
  if(signal.aborted||win.top!==win&&streamTabId===undefined)return;
  const tabId=streamTabId??(await browser.tabs.getCurrent())?.id;
  if(!Number.isInteger(tabId)||signal.aborted)return;
  let period=crypto.randomUUID();
  const interrupt=()=>{period=crypto.randomUUID();};
  win.addEventListener('blur',interrupt,{signal});
  doc.addEventListener('visibilitychange',interrupt,{signal});
  const respond=(message,sender,reply)=>{
    if(sender.id!==browser.runtime.id||message?.namespace!=='orna-reader'||message.type!=='reading-sample'||
        message.tabId!==tabId||doc.visibilityState!=='visible'||!doc.hasFocus())return false;
    reply({tabId,period,accessId,recordId:record.recordId,createdAt:record.createdAt});
    return false;
  };
  browser.runtime.onMessage.addListener(respond);
  signal.addEventListener('abort',()=>browser.runtime.onMessage.removeListener(respond),{once:true});
}

export async function readerForegroundPeriod(runtime,tabId,accessId,book){
  // Only send the tab ID to extension pages. The painted page must supply its
  // own binding from reader-state, including the record's creation timestamp.
  let timer;
  const reply=await Promise.race([
    runtime.sendMessage({namespace:'orna-reader',type:'reading-sample',tabId}),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000);})
  ]).catch(()=>null).finally(()=>clearTimeout(timer));
  if(!reply||reply.tabId!==tabId||reply.accessId!==accessId||reply.recordId!==book.id||
     reply.createdAt!==(book.firstOpenedAt??0)||typeof reply.period!=='string'||!reply.period)return null;
  return reply.period;
}
