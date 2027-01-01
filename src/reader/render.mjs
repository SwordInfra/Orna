import {boundedViewport} from './model.mjs';
import {applyReaderPageColors} from './colors.mjs';

// Paint only an allocated, caller-owned canvas. Logical dimensions are
// independent of the capped raster resolution. No PDF actions are evaluated.
export async function renderReaderPage(page,canvas,{scale=1,dpr=1,maxPixels,signal,pageColors,openingCache,recordImages=false}={}){
  signal?.throwIfAborted();
  const size=boundedViewport(page,scale,dpr,maxPixels);
  const {viewport,pixelWidth,pixelHeight}=size;
  canvas.width=pixelWidth;canvas.height=pixelHeight;
  canvas.style.width=size.cssWidth+'px';
  canvas.style.height=size.cssHeight+'px';
  let task;
  const abort=()=>task?.cancel();
  try{
    const reuse=openingCache?.restore(canvas,page.pageNumber,scale,dpr,signal);
    if(reuse&&await reuse)return size;
    signal?.throwIfAborted();
    task=page.render({
      canvas,viewport,recordImages,
      transform:[pixelWidth/viewport.width,0,0,pixelHeight/viewport.height,0,0]
    });
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
    await task.promise;
    signal?.throwIfAborted();
    if(pageColors)await applyReaderPageColors(canvas,pageColors,{signal});
    return size;
  }catch(error){
    canvas.width=0;canvas.height=0;
    if(signal?.aborted)throw signal.reason;
    throw error;
  }finally{signal?.removeEventListener('abort',abort);}
}
