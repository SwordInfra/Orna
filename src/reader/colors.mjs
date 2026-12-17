// Render normal PDF colors first. Apply an in-place sRGB endpoint mapping
// without a second drawImage, luminance conversion, gamma remap or CSS filter.
// Neutral antialiasing coverage is preserved to within one quantization step.
function rgb(hex){
 if(!/^#[0-9a-f]{6}$/i.test(hex))throw Error('Invalid reader color');
 return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
}
export function readerPageColorTables({background,foreground}){
 const paper=rgb(background),ink=rgb(foreground);
 return ink.map((low,c)=>Uint8Array.from({length:256},(_,i)=>Math.round(low+(paper[c]-low)*i/255)));
}
export function mapReaderPixels(data,tables){
 const [r,g,b]=tables;
 for(let i=0;i<data.length;i+=4){
  data[i]=r[data[i]];data[i+1]=g[data[i+1]];data[i+2]=b[data[i+2]];
 }
}
export async function applyReaderPageColors(canvas,colors,{signal,yieldControl=()=>new Promise(resolve=>setTimeout(resolve,0))}={}){
 const tables=readerPageColorTables(colors),ctx=canvas.getContext('2d');
 // Keep temporary readback below ~1M pixels, even for wide canvases.
 const rows=Math.max(1,Math.min(128,Math.floor(1000000/canvas.width)));
 for(let y=0;y<canvas.height;y+=rows){
  signal?.throwIfAborted();
  const height=Math.min(rows,canvas.height-y);
  const image=ctx.getImageData(0,y,canvas.width,height);
  mapReaderPixels(image.data,tables);
  ctx.putImageData(image,0,y);
  if(y+height<canvas.height)await yieldControl();
 }
 signal?.throwIfAborted();
}
