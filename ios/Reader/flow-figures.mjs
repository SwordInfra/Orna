// Work only on the existing render. PDF.js image coordinates cover photos,
// but axes, labels and vector artwork have to be recovered from the paper.
function sample(canvas,width,height){
  const paper=canvas.ownerDocument.createElement('canvas');
  const scale=Math.min(1,416/Math.max(width,height),canvas.width/width,canvas.height/height);
  const w=paper.width=Math.ceil(width*scale),h=paper.height=Math.ceil(height*scale);
  const ctx=paper.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(canvas,0,0,w,h);
  const {data}=ctx.getImageData(0,0,w,h);
  paper.width=paper.height=0;
  // The predominant color at the edges works for tinted and dark papers.
  const colors=new Map(),rgba=new Uint32Array(data.buffer,data.byteOffset,w*h);
  let base=0,most=0;
  for(let i=0;i<w*h;i+=Math.max(1,Math.floor(w/24))){
    if(i>=w&&i<w*(h-1)&&i%w>w*.04&&i%w<w*.96)continue;
    const key=rgba[i];
    const n=(colors.get(key)??0)+1;
    colors.set(key,n);
    if(n>most){base=i;most=n;}
  }
  const bg=rgba[base],r=data[base*4],g=data[base*4+1],b=data[base*4+2],a=data[base*4+3];
  function ink(i){
    if(rgba[i]===bg)return false;
    const p=4*i;
    return data[p+3]>24&&Math.max(Math.abs(data[p]-r),Math.abs(data[p+1]-g),
      Math.abs(data[p+2]-b),Math.abs(data[p+3]-a))>18;
  }
  return {ink,w,sx:w/width,sy:h/height};
}

// Image coordinates are three normalized corners. Include the fourth corner,
// so a skewed or reflected photograph retains the entire painted area.
function images(points,width,height,em){
  const result=[];
  for(let i=0;i+5<(points?.length??0)&&i<6*512;i+=6){
    const [a,b,c,d,e,f]=points.slice(i,i+6);
    const x=Math.max(0,width*Math.min(a,c,e,c+e-a)),end=Math.min(width,width*Math.max(a,c,e,c+e-a));
    const top=Math.max(0,height*Math.min(b,d,f,d+f-b)),bottom=Math.min(height,height*Math.max(b,d,f,d+f-b));
    if(end-x>=2*em&&bottom-top>=1.5*em)result.push({x,end,top,bottom});
  }
  return result;
}

// A figure can contain disconnected legends. Keep nearby ink together,
// but do not bridge an empty gap between two independent illustrations.
function bands({ink,w,sx,sy},left,right,start,stop,em,gutter,photos){
  const lo=Math.round(left*sx),hi=Math.round(right*sx);
  const result=[];
  let band;
  for(let y=Math.ceil(start*sy);y<Math.floor(stop*sy);y++){
    let a=hi,b=lo,cross=false;
    for(let x=lo;x<hi;x++){
      if(!ink(y*w+x))continue;
      if(x<a)a=x;
      b=x+1;
      if(gutter&&Math.abs(x/sx-gutter)<.25*em)cross=true;
    }
    if(a>=b)continue;
    if(!band||y/sy-band.bottom>2*em&&!photos.some(p=>
      p.x<right&&p.end>left&&p.top<=band.bottom&&p.bottom>=y/sy)){
      band={x:right,end:left,top:y/sy,rows:0};
      result.push(band);
    }
    band.rows++;
    band.x=Math.min(band.x,a/sx);
    band.end=Math.max(band.end,b/sx);
    band.bottom=(y+1)/sy;
    band.cross||=cross;
  }
  return result;
}

export function flowFigures(canvas,metadata,imageCoordinates){
  const {pageWidth:width,pageHeight:height,bodySize:em,blocks,turn,gutter}=metadata;
  if(!canvas?.width||!canvas.height||turn||!blocks?.length||
    ![width,height,em].every(v=>Number.isFinite(v)&&v>0)||
    Math.abs(canvas.width*height/(canvas.height*width)-1)>.02)return [];
  const photos=images(imageCoordinates,width,height,em);
  // Scanned pages with an OCR overlay have one bitmap behind all the text.
  if(photos.some(p=>(p.end-p.x)*(p.bottom-p.top)>width*height*.75))return [];
  let pixels;
  try{pixels=sample(canvas,width,height);}catch{return [];}
  const figures=[];
  // Short legends painted over a bitmap are not boundaries between figures.
  // Leave the original text blocks and indices intact for selection and search.
  const label=b=>(b.kind==='small'||b.kind==='text')&&b.text?.length<=32&&
    b.bottom-b.top<=em&&b.end-b.x<=10*em&&photos.some(p=>
      b.x>=p.x&&b.end<=p.end&&b.top>=p.top&&b.bottom<=p.bottom&&
      b.end-b.x<.65*(p.end-p.x)&&b.bottom-b.top<.3*(p.bottom-p.top));
  const sorted=blocks.map((b,i)=>({...b,i})).filter(b=>!label(b)).sort((a,b)=>a.top-b.top);
  function scan(side,lines){
    const left=side===2?gutter:0,right=side===1?gutter:width;
    let prev;
    for(const next of [...lines,{top:height,i:blocks.length}]){
      const start=prev?.bottom??0,stop=next.top;
      // Insert an illustration at the end of a column before the next
      // column's first paragraph, not just before a shared page number.
      const before=side&&prev?.side===side&&next.side!==side?prev.i+1:next.i;
      const caption=next.kind==='caption'||prev?.kind==='caption';
      if(!prev||next.bottom>prev.bottom)prev=next;
      if(stop-start<1.5*em)continue;
      for(const {x,end,top,bottom,rows,cross} of bands(pixels,left,right,start,stop,em,gutter,photos)){
        if(!caption&&(bottom<height*.1||top>height*.9))continue;
        const photo=photos.find(p=>p.x<end&&p.end>x&&p.top<bottom&&p.bottom>top);
        // Scan spanning illustrations first. Never emit two clipped halves.
        if(gutter&&!side&&!cross&&!(photo?.x<gutter&&photo.end>gutter))continue;
        if(photo&&(photo.x<left||photo.end>right||photo.top<start-.15*em||photo.bottom>stop+.15*em))continue;
        const strong=caption||photo;
        if(rows/pixels.sy<(strong?0.8:2)*em||end-x<(strong?2:6)*em||bottom-top<(strong?1.3:3)*em)continue;
        const pad=.45*em;
        figures.push({x:Math.max(left,Math.min(x,photo?.x??x)-pad),
          end:Math.min(right,Math.max(end,photo?.end??end)+pad),
          top:Math.max(start,Math.min(top,photo?.top??top)-pad),
          bottom:Math.min(stop,Math.max(bottom,photo?.bottom??bottom)+pad),before});
      }
    }
  }
  scan(0,sorted);
  if(gutter){
    const spans=figures.map(f=>({...f,i:f.before}));
    for(const side of [1,2]){
      const lines=sorted.filter(b=>!b.side||b.side===side);
      scan(side,lines.concat(spans).sort((a,b)=>a.top-b.top));
    }
  }
  return figures.sort((a,b)=>a.before-b.before||a.top-b.top);
}
