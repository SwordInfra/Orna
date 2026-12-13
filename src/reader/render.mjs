import {boundedViewport} from './model.mjs';

// Paint only an allocated, caller-owned canvas. Logical dimensions are
// independent of the capped raster resolution. No PDF actions are evaluated.
export async function renderReaderPage(page,canvas,{scale=1,dpr=1,maxPixels,signal,pageColors}={}){
  signal?.throwIfAborted();
  const size=boundedViewport(page,scale,dpr,maxPixels);
  const {viewport,pixelWidth,pixelHeight}=size;
  canvas.width=pixelWidth;canvas.height=pixelHeight;
  canvas.style.width=viewport.width+'px';
  canvas.style.height=viewport.height+'px';
  let task;
  const abort=()=>task?.cancel();
  try{
    task=page.render({
      canvas,viewport,...(pageColors?{pageColors}:{}),
      transform:[pixelWidth/viewport.width,0,0,pixelHeight/viewport.height,0,0]
    });
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
    await task.promise;
    signal?.throwIfAborted();
    return size;
  }catch(error){
    canvas.width=0;canvas.height=0;
    if(signal?.aborted)throw signal.reason;
    throw error;
  }finally{signal?.removeEventListener('abort',abort);}
}
