// A DPR-only transition need not resize the CSS viewport. Use media-query
// notification plus a cheap periodic scalar check while the view is alive.
export function watchReaderResolution({read=()=>globalThis.devicePixelRatio,
 changed,matchMedia=query=>globalThis.matchMedia(query),
 start=fn=>setInterval(fn,250),stop=id=>clearInterval(id)}){
 const density=()=>{const value=read();return Number.isFinite(value)&&value>0?value:1;};
 let current=density(),query,closed=false;
 function arm(){
  query?.removeEventListener('change',check);
  query=matchMedia('(resolution: '+current+'dppx)');
  query.addEventListener('change',check);
 }
 function check(){
  if(closed)return;
  const next=density();
  if(next===current)return;
  current=next;arm();changed(next);
 }
 arm();
 const timer=start(check);
 return ()=>{closed=true;query?.removeEventListener('change',check);stop(timer);};
}
