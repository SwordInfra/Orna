// Keep storage/CAS mutations serialized, but never make foreground actions
// wait for cancellable background network I/O or an entire queued sync.
export function createPriorityQueue(){
  const normal=[],background=[];
  let active=null;
  function drain(){
    if(active)return;
    const task=normal.shift()||background.shift();
    if(!task)return;
    const controller=new AbortController();
    active={task,controller};
    (async()=>task.fn(controller.signal))().then(task.resolve,task.reject).finally(()=>{
      active=null;drain();
    });
  }
  function run(fn,{background:low=false,foreground=false}={}){
    return new Promise((resolve,reject)=>{
      (low?background:normal).push({fn,low,resolve,reject});
      if(foreground&&active?.task.low)
        active.controller.abort(new DOMException('Yield to foreground action','AbortError'));
      drain();
    });
  }
  return {run};
}
