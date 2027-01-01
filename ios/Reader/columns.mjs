const phrase=/\p{L}[\p{M}'’-]*\s+\p{L}|\p{L}[.!?。！？]|[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]{2}/u;

export const caption=/^(?:fig(?:ure)?\.?|table|图|圖|表)\s*\d+/iu;

// A paragraph can be very short. Look for neighboring baselines with
// consistent type, left edge and leading. Rows with more cells on the same
// baseline are not evidence for a column, regardless of their text length.
function anchors(lines){
  const found=new Set();
  let last;
  for(const [i,l] of lines.entries()){
    const crowded=other=>other&&Math.abs(l.y-other.y)<.8*Math.min(l.size,other.size);
    if(crowded(lines[i-1])||crowded(lines[i+1])||!/\p{L}/u.test(l.text)){
      last=null;
      continue;
    }
    const em=l.size;
    if(last&&Math.abs(l.size-last.size)<.25*em&&l.y-last.y<=2.1*em&&Math.abs(l.x-last.x)<3*em){
      // Require a phrase, sentence or continuous East Asian text. Isolated
      // labels such as 'Cell 01' or '2025' must not establish reading order.
      if(phrase.test(l.text)||phrase.test(last.text)){
        found.add(last);
        found.add(l);
      }
    }
    last=l;
  }
  return [...found];
}

// A table may straddle the gutter, leaving just one cell on each side.
// Look for repeated, synchronized short labels separated by more blank
// space than either label occupies, with no sentence punctuation.
function tableCells(lines,mid){
  const cells=new Set();
  let previous;
  for(let i=0;i<lines.length;){
    const a=lines[i++],em=a.size;
    let end=i;
    while(end<lines.length&&lines[end].y-a.y<.3*em)end++;
    const b=lines[i];
    const pair=end===i+1&&a.end<=mid&&b.x>=mid&&b.x-a.end>Math.max(a.end-a.x,b.end-b.x)&&
      ![a,b].some(l=>/\p{L}[.!?;,。！？，；、]/u.test(l.text));
    i=end;
    if(!pair){previous=null;continue;}
    if(previous&&a.y-previous[0].y<=2.1*em&&
      Math.abs(previous[0].x-a.x)<em&&Math.abs(previous[1].x-b.x)<em){
      for(const line of [...previous,a,b])cells.add(line);
    }
    previous=[a,b];
  }
  return cells;
}

// null leaves simple pages to the normal layout check. [] vetoes reflow.
export function articleColumns(lines,width,metadata,mid=width/2){
  const cells=tableCells(lines,mid);
  const spans=lines.filter(l=>l.x<mid&&l.end>mid);
  let cursor=0;
  const candidates=lines.filter(l=>{
    while(spans[cursor]?.y<l.y-.3*l.size)cursor++;
    return !cells.has(l)&&!(spans[cursor]?.y<=l.y+.3*l.size);
  });
  const sides=[anchors(candidates.filter(l=>l.end<=mid)),anchors(candidates.filter(l=>l.x>=mid))];
  if(sides.some(col=>!col.length))return null;
  // Weight type size by printed area so numerous small diagram labels do
  // not displace the real text on an otherwise sparse page.
  const samples=sides.flat().sort((a,b)=>a.size-b.size);
  const area=l=>(l.end-l.x)*l.size;
  let half=samples.reduce((sum,l)=>sum+area(l),0)/2;
  const em=samples.find(l=>(half-=area(l))<=0).size;
  const [left,right]=sides.map(col=>col.filter(l=>Math.abs(l.size-em)<.24*em));
  if(!left.length||!right.length)return null;
  const gap=Math.min(...right.map(l=>l.x))-Math.max(...left.map(l=>l.end));
  const overlap=Math.min(left.at(-1).y,right.at(-1).y)-Math.max(left[0].y,right[0].y);
  if(overlap<0||gap<.6*em)return null;

  const first=Math.min(left[0].y,right[0].y),last=Math.max(left.at(-1).y,right.at(-1).y);
  if(spans.some(l=>l.y>=first-em*.5&&l.y<=last+em*.5))return [];
  const top=spans.filter(l=>l.y<first).at(-1)?.y??-Infinity;
  const bottom=spans.find(l=>l.y>last)?.y??Infinity;
  const body=lines.filter(l=>!cells.has(l)&&l.y>top+.3*em&&l.y<bottom-.3*em);
  const header=lines.filter(l=>l.y<=top+.3*em);
  const footer=lines.filter(l=>l.y>=bottom-.3*em);
  const centered=(l,i,rows)=>l.x<mid&&l.end>mid&&l.size>=.95*em&&
    !(l.y-rows[i-1]?.y<.3*em||rows[i+1]?.y-l.y<.3*em);
  const before=header.filter((l,i)=>centered(l,i,header)&&(l.size>1.25*em||l.end-l.x>.5*width));
  const after=footer.filter(centered);
  // A short grid below a prominent title may contain centered author
  // details. Preserve it only when its entire alignment is consistent.
  const titles=new Set(before),authors=header.filter(l=>!titles.has(l));
  const groups=before.length&&before[0].size>1.25*em?byAuthor(authors,em):[];
  const columns=[body.filter(l=>l.end<=mid),body.filter(l=>l.x>=mid)].map(col=>prose(col,em));
  if(columns.some(col=>!col))return [];
  // Never silently discard the very lines that established reading order.
  const retained=new Set(columns.flat());
  if([...left,...right].some(l=>!retained.has(l)))return [];
  // Physical side stays fixed even when the reading order starts on the right.
  metadata.gutter=mid;
  for(const [side,col] of columns.entries())for(const line of col)line.side=side+1;
  if([...left,...right].every(l=>l.rtl))columns.reverse();
  const result=[before,...groups,...columns,after];
  const length=rows=>rows.reduce((n,l)=>n+l.text.replace(/\s/gu,'').length,0);
  if(length(result.flat())<length(lines))metadata.reason='partial';
  return result;
}

function byAuthor(lines,em){
  if(!lines.length||lines.length>12)return [];
  const center=l=>(l.x+l.end)/2;
  const count=lines.filter(l=>l.y-lines[0].y<.3*em).length;
  if(count<2||count>3||lines.length%count)return [];
  const groups=Array.from({length:count},()=>[]);
  for(const [i,line] of lines.entries()){
    const col=i%count;
    if(line.size<.9*em||Math.abs(center(line)-center(lines[col]))>.5*em||
      Math.abs(line.y-lines[i-col].y)>.3*em)return [];
    groups[col].push({...line,author:true});
  }
  return groups;
}

// Omit diagram labels and cell rows. Multi-line captions can have a
// tightly set first row that looked like one line before the split below.
function prose(lines,em){
  const keep=[];
  const references=lines.filter(l=>/^\[\d+\]\s/u.test(l.text)).length>=2;
  for(let i=0;i<lines.length;){
    const a=lines[i++];
    if(a.size<.76*em&&!caption.test(a.text))continue;
    const row=[a];
    while(i<lines.length&&lines[i].y-a.y<.8*Math.min(a.size,lines[i].size))row.push(lines[i++]);
    if(row.length===1){keep.push(a);continue;}
    const previous=keep.at(-1);
    if(previous&&a.y-previous.y<1.6*em&&Math.abs(a.x-previous.x)<.2*em&&
      row.slice(1).some(l=>previous.starts?.some(x=>Math.abs(x-l.x)<.2*em))){
      keep.pop();
    }
    const full=row.filter(l=>Math.abs(l.size-em)<.1*em||caption.test(l.text));
    // Do not remove a body line if another run collides with it. A large
    // ambiguous block is different from a row of short table cells.
    if(full.some((l,j)=>j&&l.x<full[j-1].end))return null;
    if(full.length!==2)continue;
    const [first,second]=full;
    if(Math.abs(first.y-second.y)>.3*em)continue;
    if(row.length===2&&caption.test(first.text)&&caption.test(second.text)){
      // A pair of labelled captions may sit inside one article column.
      // Follow each caption's own left edge through the continuation rows.
      const pair=[first,second].map(l=>({...l,split:true}));
      let y=first.y;
      while(i+1<lines.length&&lines[i].y-y<1.6*em&&lines[i].y-y>.8*em&&
        Math.abs(lines[i+1].y-lines[i].y)<.3*em&&lines[i].end<=second.x&&
        pair.every((l,k)=>Math.abs(l.x-lines[i+k].x)<.3*em&&!caption.test(lines[i+k].text))){
        y=lines[i].y;
        for(const l of pair){
          const next=lines[i++];
          l.text+=(/[-‐]$/u.test(l.text)?'':' ')+next.text;
          l.x=Math.min(l.x,next.x);
          l.end=Math.max(l.end,next.end);
          l.lastY=next.y;
        }
      }
      keep.push(...pair);
    }else if(row.length===2&&references&&second.x-first.end<1.5*em){
      // Keep unusually wide justified spaces only in numbered references.
      keep.push({...first,end:second.end,text:first.text+' '+second.text});
    }else if(row.length>2&&row.every(l=>full.includes(l)||l.size<.9*em&&l.x>=first.end&&l.end<=second.x)){
      // Preserve prose around a stacked fraction without joining across it.
      while(i<lines.length&&lines[i].y-first.y<.7*em&&lines[i].size<.9*em&&
        lines[i].x>=first.end&&lines[i].end<=second.x)i++;
      keep.push(first,{...second,split:true});
    }
  }
  return keep;
}
