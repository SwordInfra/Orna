// Work in unscaled PDF coordinates so changing font size or rotating the
// device cannot change the reading order. Only the PDF's own rotation matters.
const cjk=/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}，。；：！？、]/u;
function join(left,right,space){
  const end=left.at(-1);
  if(!space||/[-‐‑(“‘]/u.test(end)||/^[,.;:!?%)”’、，。；：！？]/u.test(right)||
    (cjk.test(end)&&cjk.test(right[0])))return left+right;
  return left+' '+right;
}

function paragraphs(lines){
  if(!lines.length)return [];
  const result=[],edge=Math.max(...lines.map(line=>line.end));
  let last;
  for(const line of lines){
    const em=line.size;
    if(!last||line.y-last.y>1.85*em||Math.abs(last.size-em)>.2*em||
      line.x-last.x>.85*em||edge-last.end>3*em||/^(?:[•▪●]|\d+[.)]\s)/u.test(line.text)){
      result.push(line.text);
    }else result[result.length-1]=join(result.at(-1),line.text,true);
    last=line;
  }
  return result;
}

// Overlapping baselines need one consistent gutter. Refuse grids and
// ambiguous sequences rather than weaving the two columns together.
function readingOrder(lines,width){
  let left=0,right=width,first=-1,last;
  for(let i=1;i<lines.length;i++){
    const a=lines[i-1],b=lines[i];
    const em=Math.min(a.size,b.size),dy=b.y-a.y;
    const end=Math.min(a.end,b.end),start=Math.max(a.x,b.x);
    // A staircase of alternating left/right lines can also be two columns.
    if(dy>=.9*em&&!(dy<1.5*em&&end<width/2&&start>width/2))continue;
    left=Math.max(left,end);
    right=Math.min(right,start);
    if(right-left<em)return [];
    if(first<0)first=i-1;
    last=i;
  }
  if(first<0)return paragraphs(lines);
  const middle=(left+right)/2;
  if(middle<width*.3||middle>width*.7)return [];
  const before=[],after=[],columns=[[],[]];
  for(const [i,line] of lines.entries()){
    if(line.end<=middle)columns[0].push(line);
    else if(line.x>=middle)columns[1].push(line);
    else if(i<first)before.push(line);
    else if(i>last)after.push(line);
    else return [];
  }
  // Short aligned cells alone are not evidence of a two-column article.
  if(columns.some(col=>col.filter(line=>line.end-line.x>=width*.18&&line.text.length>=12).length<3))return [];
  return [before,...columns,after].flatMap(paragraphs);
}

export function reflowPage(items,viewport,metadata={}){
  if(!Array.isArray(items)||!viewport||viewport.rotation||items.length>20000)return [];
  const [x0,y0,x1,y1]=viewport.viewBox??[0,0,viewport.width,viewport.height];
  if(!(x1>x0&&y1>y0))return [];
  const runs=[];
  let letters=0,length=0,space=false;
  for(const item of items){
    if(typeof item?.str!=='string')continue;
    const text=item.str.trim();
    if(!text){space=!!item.str&&!item.hasEOL;continue;}
    length+=text.length;
    if(length>160000||/[\uFFFD\p{Co}\p{Cc}]/u.test(text))return [];
    letters+=text.match(/\p{L}/gu)?.length??0;
    if(!Array.isArray(item.transform))return [];
    const [a,b,c,d,x,y]=item.transform;
    const size=item.height||d;
    if((item.dir&&item.dir!=='ltr')||![a,b,c,d,x,y,item.width,size].every(Number.isFinite)||
      a<=0||d<=0||size<=0||Math.abs(b)>.05*a||item.width<=0||
      x<x0-1||x+item.width>x1+1||y<y0||y>y1)return [];
    runs.push({x:x-x0,end:x-x0+item.width,y:y1-y,size,text,space:space||/^\s/u.test(item.str)});
    space=/\s$/u.test(item.str);
  }
  if(letters<24)return [];

  // Group baselines first. PDF operators need not occur in visual order.
  const rows=[];
  for(const run of runs.sort((a,b)=>a.y-b.y)){
    const top=rows.at(-1)?.[0];
    if(!top||run.y-top.y>.3*Math.min(top.size,run.size))rows.push([]);
    rows.at(-1).push(run);
  }
  const lines=[];
  for(const row of rows){
    let line;
    for(const run of row.sort((a,b)=>a.x-b.x)){
      const gap=line?run.x-line.end:Infinity;
      if(gap>1.15*run.size){
        line={...run};
        lines.push(line);
      }else{
        if(gap<-.3*run.size)return [];
        line.text=join(line.text,run.text,run.space||gap>.1*run.size);
        line.end=run.end;
      }
    }
  }
  const blocks=readingOrder(lines,x1-x0);
  // Use the PDF's typography, not the length or language of a short line.
  if(blocks.length>1&&blocks[0]===lines[0].text&&lines[0].size>lines[1].size*1.2)
    metadata.heading=true;
  return blocks;
}
