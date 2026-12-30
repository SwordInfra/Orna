// Use a bounded sample of the already rendered page. A text-only bounding
// box would miss illustrations, marginal notes and scanned pages.
export function phoneFit(locale){
  const label=({'zh-CN':'适应正文','zh-TW':'適應正文',en:'Fit content',ja:'本文に合わせる'})[locale];
  let sample;
  function measure(canvas,paper){
    sample??=document.createElement('canvas');
    const width=192,height=Math.min(384,Math.round(width*canvas.height/canvas.width));
    sample.width=width;sample.height=height;
    const ctx=sample.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(canvas,0,0,width,height);
    const {data}=ctx.getImageData(0,0,width,height);
    const [r,g,b]=paper.slice(1).match(/../g).map(hex=>parseInt(hex,16));
    let left=width,right=-1,rows=0;
    for(let y=0;y<height;y++){
      let ink=false;
      for(let x=0;x<width;x++){
        const i=(y*width+x)*4;
        if(data[i+3]<16||Math.max(Math.abs(data[i]-r),Math.abs(data[i+1]-g),Math.abs(data[i+2]-b))<12)continue;
        ink=true;
        left=Math.min(left,x);right=Math.max(right,x);
      }
      if(ink)rows++;
    }
    // Leave sparse title pages, blank sheets and edge-to-edge artwork alone.
    // Both margins must be clear. Keep a safety margin on each side.
    if(rows<height*.08||right-left<width*.35)return 1;
    const inset=Math.min(left,width-1-right)-5;
    return inset>3?width/(width-2*inset):1;
  }
  // Compact layouts include a 20 px scroll gutter on each side. A narrow
  // split view and portrait tablets benefit from the same margin check.
  return {label,maxZoom:1.65,enabled:width=>width<=600||
    (width<=900&&matchMedia('(orientation: portrait)').matches),measure};
}
