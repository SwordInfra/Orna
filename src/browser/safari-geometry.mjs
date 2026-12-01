// Safari V2.1 empirical continuous single-page layout. Native scale is private.
// This is a candidate model, never a proof of a native reader's position.
export const MAX_EMBED_HEIGHT=10_000_000;
export function buildGeometry(pages,scale,gap=16,margin=18){
  if(!Array.isArray(pages)||!pages.length||pages.length>20000||
     !Number.isFinite(scale)||scale<=0||scale>10||
     !Number.isFinite(gap)||gap<0||gap>100||!Number.isFinite(margin)||margin<0||margin>100)throw Error('Invalid PDF geometry');
  const starts=[],ends=[];
  let y=margin,width=0,uniform=true;
  for(const p of pages){
    if(!Number.isFinite(p.w)||!Number.isFinite(p.h)||p.w<=0||p.h<=0)throw Error('Invalid page dimensions');
    starts.push(y*scale);y+=p.h;ends.push(y*scale);y+=gap;
    width=Math.max(width,p.w);uniform&&=p.h===pages[0].h;
  }
  return {starts,ends,total:(y-gap+margin)*scale,width:(width+32)*scale,scale,gap,margin,uniform,stride:(pages[0].h+gap)*scale};
}
export function estimateHeight(model){
  // 0.6% experimental headroom covers the observed 17-page double-scrollbar
  // discrepancy. It is not a universally valid native scale or guarantee.
  const height=Math.ceil(model.total+Math.max(8,model.total*0.006));
  if(!Number.isSafeInteger(height)||height<1||height>MAX_EMBED_HEIGHT)throw Error('PDF layout exceeds experimental height limit');
  return height;
}
export function locatePage(m,y){
  if(!Number.isFinite(y))throw Error('Invalid scroll position');
  const n=m.starts.length;
  let i;
  if(m.uniform)i=Math.max(0,Math.min(n-1,Math.floor((y-m.starts[0]+m.gap*m.scale/2)/m.stride)));
  else {
    let l=0,r=n-1;
    while(l<r){const mid=(l+r)>>1;if(y>=(m.ends[mid]+m.starts[mid+1])/2)l=mid+1;else r=mid;}
    i=l;
  }
  return {page:i+1,offset:Math.max(0,Math.min(1,(y-m.starts[i])/(m.ends[i]-m.starts[i])))};
}
export const centeringOffset=(m,height)=>Math.max(0,(height-m.total)/2);
export function pageScrollTarget(m,page,{height,top,viewport,offset=0,anchor='top'}){
  if(!Number.isInteger(page)||page<1||page>m.starts.length||!Number.isFinite(offset)||offset<0||offset>1||
    ![height,top,viewport].every(Number.isFinite)||height<=0||viewport<=0||!['top','center'].includes(anchor))throw Error('Invalid PDF destination');
  const i=page-1;
  return Math.max(0,top+centeringOffset(m,height)+m.starts[i]+offset*(m.ends[i]-m.starts[i])-(anchor==='center'?viewport/2:0));
}
