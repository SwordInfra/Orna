// Safari's nonpersistent MV3 background page already has a DOM. Keep all
// cover rendering private to that page; no new tabs or native app needed.
export function createSafariCoverRenderer({load=()=>import('../cover-document.mjs')}={}){
  const running=new Map();
  async function render(message,report){
    const controller=new AbortController();
    const {jobId}=message;
    if(running.has(jobId))throw Error('Duplicate cover job');
    running.set(jobId,controller);
    try{
      const renderer=await load();
      controller.signal.throwIfAborted();
      const response=await renderer.renderCoverJob(message,{
        signal:controller.signal,report:progress=>{if(!controller.signal.aborted)report(progress);}
      });
      controller.signal.throwIfAborted();
      return response;
    }finally{running.delete(jobId);}
  }
  function cancel(jobId){running.get(jobId)?.abort(new Error('Cover rendering cancelled'));}
  async function remove(bookId){await (await load()).removeCover(bookId);}
  return {render,cancel,remove};
}
