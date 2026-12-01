// Experimental numeric OCR for the native Chrome toolbar, not a product API.
// Only a page field followed by "/" and a numeric total is accepted.
// This first probe intentionally covers the observed 1x dark Linux toolbar.
const W=12,H=18;
function glyph(data,width,x0,x1,y0,y1,threshold){
  const bright=(x,y)=>data[(y*width+x)*4]>=threshold&&data[(y*width+x)*4+1]>=threshold&&data[(y*width+x)*4+2]>=threshold;
  let l=x1,r=x0,t=y1,b=y0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(bright(x,y)){l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);}
  if(l>=r||t>=b)return null;
  const mask=[];
  for(let y=0;y<H;y++)for(let x=0;x<W;x++)mask.push(+bright(l+Math.min(r-l-1,Math.floor((x+.5)*(r-l)/W)),t+Math.min(b-t-1,Math.floor((y+.5)*(b-t)/H))));
  return {mask,ratio:(r-l)/(b-t),height:b-t};
}
function distance(a,b){
  let errors=0;for(let i=0;i<a.mask.length;i++)errors+=a.mask[i]!==b.mask[i];
  return errors/a.mask.length+Math.min(.3,Math.abs(a.ratio-b.ratio)*.3);
}
let templates;
function getTemplates(){
  if(templates)return templates;
  templates=new Map();
  const c=new OffscreenCanvas(40,40),ctx=c.getContext('2d',{willReadFrequently:true});
  for(const char of '0123456789/'){
    const list=[];
    for(const font of ['Arial','Roboto','sans-serif','Liberation Sans','DejaVu Sans'])for(const size of [12,13,14,15])for(const offset of [0,.5]){
      ctx.fillStyle='#1e1e1e';ctx.fillRect(0,0,40,40);
      ctx.fillStyle='#f1f1f1';ctx.font=size+'px '+font;ctx.fillText(char,8+offset,24);
      const d=ctx.getImageData(0,0,40,40).data;
      for(const th of [100,120,150]){const g=glyph(d,40,0,40,0,40,th);if(g)list.push(g);}
    }
    templates.set(char,list);
  }
  return templates;
}
function recognize(g){
  const scores=[...getTemplates()].map(([char,items])=>({char,score:Math.min(...items.map(t=>distance(g,t)))})).sort((a,b)=>a.score-b.score);
  const [best,next]=scores;
  return {...best,margin:next.score-best.score};
}
function text(data,w,x0,x1,y0,y1){
  const groups=[];let start=-1;
  for(let x=x0;x<=x1;x++){
    let ink=false;
    if(x<x1)for(let y=y0;y<y1;y++)if(data[(y*w+x)*4]>=120){ink=true;break;}
    if(ink&&start<0)start=x;
    if(!ink&&start>=0){groups.push([start,x]);start=-1;}
  }
  const chars=groups.map(([l,r])=>{const g=glyph(data,w,l,r,y0,y1,120);return g?recognize(g):null;});
  if(!chars.length||chars.some(c=>!c||c.score>.24||c.margin<.018))return null;
  return {value:chars.map(c=>c.char).join(''),confidence:Math.min(...chars.map(c=>1-c.score)),scores:chars};
}
export function recognizeToolbarPage(image){
  const {width:w,height:h,data}=image;
  if(w<600||h<56)return {page:null,reason:'unsupported toolbar size'};
  const pixel=(x,y)=>data[(y*w+x)*4];
  const bg=pixel(0,19);
  if(bg<45||bg>85)return {page:null,reason:'unsupported toolbar color'};
  const fields=[];let start=-1;
  for(let x=100;x<=w-100;x++){
    const dark=x<w-100&&pixel(x,19)<bg-15&&pixel(x,36)<bg-15;
    if(dark&&start<0)start=x;
    if(!dark&&start>=0){if(x-start>=15&&x-start<=90)fields.push([start,x]);start=-1;}
  }
  const candidates=[];
  for(const [l,r] of fields){
    const pageText=text(data,w,l+2,r-2,20,36);
    if(!pageText||!/^\d+$/.test(pageText.value))continue;
    // Stop before the next toolbar separator or a long blank gap.
    let end=r+2,last=-1;
    for(let x=r+2;x<Math.min(w-1,r+85);x++){
      let ink=false;for(let y=20;y<36;y++)if(pixel(x,y)>=120){ink=true;break;}
      if(ink)last=x;
      if(last>=0&&x-last>10)break;
      if(last<0&&x-r>12)break;
      end=x+1;
    }
    const totalText=text(data,w,r+2,end,20,36);
    if(!totalText||!/^\/\d+$/.test(totalText.value))continue;
    const page=Number(pageText.value),total=Number(totalText.value.slice(1));
    if(!Number.isSafeInteger(page)||!Number.isSafeInteger(total)||page<1||page>total)continue;
    candidates.push({page,total,confidence:Math.min(pageText.confidence,totalText.confidence)});
  }
  return candidates.length===1?candidates[0]:{page:null,reason:'missing or ambiguous page field',candidates};
}
