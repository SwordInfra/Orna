// Range.getClientRects() for a multi-page range includes whole containers.
// Visit only intersecting text nodes, keeping the exact first/last offsets.
export function captureHighlight(range,pages){
  const selected=[...pages].filter(([,page])=>range.intersectsNode(page.text)).sort(([a],[b])=>a-b);
  if(!selected.length||!selected[0][1].text.contains(range.startContainer)||
      !selected.at(-1)[1].text.contains(range.endContainer)||
      selected.at(-1)[0]-selected[0][0]+1!==selected.length)return [];
  const result=[];
  for(const [number,{text,node,viewport}] of selected){
    const box=node.getBoundingClientRect();
    if(!box.width||!box.height)return [];
    const toPdf=(x,y)=>viewport.convertToPdfPoint(
      (x-box.left)*viewport.width/box.width,(y-box.top)*viewport.height/box.height
    ).map(value=>Math.round(value*100)/100);
    const walker=text.ownerDocument.createTreeWalker(text,4); // SHOW_TEXT
    const piece=text.ownerDocument.createRange();
    for(let run=walker.nextNode();run;run=walker.nextNode()){
      if(!range.intersectsNode(run))continue;
      piece.setStart(run,run===range.startContainer?range.startOffset:0);
      piece.setEnd(run,run===range.endContainer?range.endOffset:run.length);
      if(piece.collapsed)continue;
      for(const rect of piece.getClientRects()){
        const left=Math.max(box.left,rect.left),top=Math.max(box.top,rect.top);
        const right=Math.min(box.right,rect.right),bottom=Math.min(box.bottom,rect.bottom);
        if(!(right>left&&bottom>top))continue;
        const [a,b]=toPdf(left,top),[c,d]=toPdf(right,bottom);
        if(![a,b,c,d].every(Number.isFinite)||a===c||b===d)continue;
        const x1=Math.min(a,c),x2=Math.max(a,c),y1=Math.min(b,d),y2=Math.max(b,d);
        // Contiguous runs on the same line can share one rectangle.
        const previous=result.at(-1);
        if(previous?.[0]===number&&previous[2]===y1&&previous[4]===y2&&
          previous[3]+.5>=x1&&previous[1]-.5<=x2){
          previous[1]=Math.min(previous[1],x1);previous[3]=Math.max(previous[3],x2);
        }else{
          if(result.length>=512)return null;
          result.push([number,x1,y1,x2,y2]);
        }
      }
    }
  }
  return result;
}

// Relative percentages account for the device-pixel rounding of the canvas.
export function projectHighlight([,x1,y1,x2,y2],viewport){
  const [a,b]=viewport.convertToViewportPoint(x1,y1),[c,d]=viewport.convertToViewportPoint(x2,y2);
  const left=Math.max(0,Math.min(a,c)),right=Math.min(viewport.width,Math.max(a,c));
  const top=Math.max(0,Math.min(b,d)),bottom=Math.min(viewport.height,Math.max(b,d));
  if(!(left<right&&top<bottom))return null;
  return {left:left*100/viewport.width,top:top*100/viewport.height,
    width:(right-left)*100/viewport.width,height:(bottom-top)*100/viewport.height};
}
