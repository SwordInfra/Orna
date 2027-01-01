import {articleColumns,caption} from './columns.mjs';

// Work in unscaled PDF coordinates so changing font size or rotating the
// device cannot change the reading order.
const cjk=/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}，。；：！？、]/u;
function join(left,right,space){
  const end=left.at(-1);
  if(!space||/[-‐‑(“‘]/u.test(end)||/^[,.;:!?%)”’、，。；：！？]/u.test(right)||
    (cjk.test(end)&&cjk.test(right[0])))return left+right;
  return left+' '+right;
}

const reference=/^\[\d+\]\s/u;

// Measure the text that survived layout checks, without letting labels in
// figures, wide headline glyphs or many tiny PDF runs set the base size.
function bodyType(lines){
  const normal=lines.filter(l=>!l.author&&!caption.test(l.text)&&/\p{L}/u.test(l.text));
  const sorted=(normal.length?normal:lines).sort((a,b)=>a.size-b.size);
  // Longer lines count more, but one spanning title should not outweigh
  // several shorter lines in the article columns beneath it.
  const weight=l=>Math.sqrt(Math.min(l.text.length,(l.end-l.x)/l.size));
  let half=sorted.reduce((sum,l)=>sum+weight(l),0)/2;
  const size=sorted.find(l=>(half-=weight(l))<=0).size;
  const fonts=new Map();
  for(const l of sorted)if(l.font&&Math.abs(l.size-size)<.08*size)
    fonts.set(l.font,(fonts.get(l.font)??0)+weight(l));
  return {size,font:[...fonts].sort((a,b)=>b[1]-a[1])[0]?.[0]};
}

function role(line,body,edge,height){
  const {text,font}=line,ratio=line.size/body.size;
  const distinct=font&&font!==body.font&&!line.mixed;
  if(line.author)return 'text';
  // "Figure 2 shows ..." in ordinary prose is not itself a caption.
  if(caption.test(text)&&(distinct||ratio<.93||/^\D+\d+(?:\s*[.:：、—–-]|$)/u.test(text)))return 'caption';
  if(!/\p{L}/u.test(text))return line.y<.1*height||line.y>.9*height?'small':'text';
  if(ratio<.93)return 'small';
  const section=/^(?:第[〇零一二三四五六七八九十百千\d]+[章节節部篇卷]|abstract$|摘要$|references$|参考文献$|(?:chapter|part)\s+\d+)/iu.test(text);
  if(section)return 'heading';
  if(ratio>=1.5)return 'title';
  const caps=/\p{Lu}{2}/u.test(text)&&!/\p{Ll}|[.!?]$/u.test(text);
  if(ratio>=1.27||caps&&(ratio>1.05||distinct||/^\d+\s/u.test(text)))return 'heading';
  // PDF.js font IDs are local to a document. A change in font alone
  // could just mean emphasis within a paragraph.
  if(ratio>1.055||distinct&&edge-line.end>1.5*line.size&&!/[.,:;!?。，；：！？]$/u.test(text))return 'subhead';
  return 'text';
}

function paragraphs(lines,body,width,height){
  if(!lines.length)return [];
  const result=[];
  let edge=0;
  for(const line of lines)if(!caption.test(line.text)&&line.size<=1.05*body.size)edge=Math.max(edge,line.end);
  let last,citation;
  for(const line of lines){
    const em=line.size,block=result.at(-1),dy=line.y-last?.y;
    const top=Math.max(0,line.y-.85*em),bottom=Math.min(height,(line.lastY??line.y)+.23*em);
    const x=Math.max(0,line.x),end=Math.min(width,line.end);
    const kind=role(line,body,edge,height);
    const hanging=citation&&line.x>block.x&&dy<1.85*em;
    const lead=kind==='text'&&line.lead&&line.lead.after===body.font&&!hanging&&line.lead.text;
    // Follow tightly set captions to the next line in the same typeface.
    const continuation=block?.kind==='caption'&&kind!=='caption'&&line.font===last.font&&dy<1.55*em&&
      !line.split&&!lead&&(line.font!==body.font||em<body.size*.93)&&Math.abs(last.size-em)<.08*em;
    if(!continuation&&(!last||lead||line.split||block.kind!==kind||kind!=='text'&&kind!=='small'||
      dy>1.85*em||Math.abs(last.size-em)>.2*Math.min(last.size,em)||
      (line.x-last.x>.85*em&&!hanging)||edge-last.end>3*em||
      reference.test(line.text)||!hanging&&/^(?:[•▪●]|\d+[.)]\s)/u.test(line.text))){
      const paragraph={text:line.text,x,end,top,bottom,size:em,kind,side:line.side??0};
      if(lead)paragraph.lead=lead;
      result.push(paragraph);
      citation=reference.test(line.text);
      last=line;
      continue;
    }
    block.text=join(block.text,line.text,true);
    block.x=Math.min(block.x,x);
    block.end=Math.max(block.end,end);
    block.bottom=Math.max(block.bottom,bottom);
    last=line;
  }
  return result;
}

function mergeFolio(lines,width,height){
  for(const i of [lines.length-2,0]){
    if(lines.length<3)return;
    const a=lines[i],b=lines[i+1],em=Math.max(a.size,b.size);
    if(a.x>width*.25||b.end<width*.75||b.y-a.y>.3*em||b.x-a.end<3*em)continue;
    if(i?(a.y<height*.9||a.y-lines[i-1].y<2*em):(a.y>height*.1||lines[2].y-b.y<2*em))continue;
    const number=/^(?:\d{1,5}|第\s*\d+\s*[页頁]|page\s+\d+)$/iu;
    if(number.test(a.text)!==number.test(b.text))lines.splice(i,2,{...a,end:b.end,text:a.text+' '+b.text});
  }
}

// Overlapping baselines need one consistent gutter. Refuse grids and
// ambiguous sequences rather than weaving the two columns together.
function readingOrder(lines,width,metadata){
  let left=0,right=width;
  for(let i=1;i<lines.length;i++){
    const a=lines[i-1],b=lines[i];
    const em=Math.min(a.size,b.size),dy=b.y-a.y;
    const end=Math.min(a.end,b.end),start=Math.max(a.x,b.x);
    // A staircase of alternating left/right lines can also be two columns.
    if(dy>=.9*em&&!(dy<1.5*em&&end<width/2&&start>width/2))continue;
    left=Math.max(left,end);
    right=Math.min(right,start);
    if(right-left<em)return [];
  }
  if(left===0&&right===width)return [lines];
  // Use the same paragraph and table evidence for an off-center gutter.
  return articleColumns(lines,width,metadata,(left+right)/2)??[];
}

// Keep single-column prose around a grid. Never join a sentence across it.
function aroundGrid(lines,width,metadata){
  const body=[];
  let omitted=false;
  for(let i=0;i<lines.length;){
    const first=lines[i++];
    const start=i;
    while(i<lines.length&&lines[i].y-first.y<.8*Math.min(lines[i].size,first.size))i++;
    if(i>start){omitted=true;continue;}
    body.push({...first,split:omitted});
    omitted=false;
  }
  if(body.length===lines.length||!body.some(l=>l.x<width/2&&l.end>width/2&&/\p{L}/u.test(l.text)))return [];
  metadata.reason='partial';
  return readingOrder(body,width,metadata);
}

function orderedGroups(lines,width,metadata){
  function order(group){
    const columns=articleColumns(group,width,metadata);
    if(columns)return columns;
    const blocks=readingOrder(group,width,metadata);
    return blocks.length?blocks:aroundGrid(group,width,metadata);
  }
  const whole=order(lines);
  if(whole.length)return whole;
  // A separated full-width heading starts a new reading region. Finish
  // both columns above the heading before reading the ones below it.
  const result=[];
  let start=0;
  for(let i=1;i<lines.length-1;i++){
    const line=lines[i],before=lines[i-1],after=lines[i+1];
    if(line.x>=width/2||line.end<=width/2||line.size<=Math.max(before.size,after.size)||
      line.y-before.y<line.size||after.y-line.y<line.size)continue;
    const section=order(lines.slice(start,i));
    if(!section.length)return [];
    result.push(...section,[line]);
    start=i+1;
  }
  if(!start)return [];
  const tail=order(lines.slice(start));
  return tail.length?result.concat(tail):[];
}

// Use actual glyph baselines. A rotated page may store upright text with a
// rotated viewport, or sideways text with a compensating /Rotate entry.
function collectRuns(items,box,metadata){
  const [x0,y0,x1,y1]=box;
  const groups=Array.from({length:4},(_,turn)=>({runs:[],weight:0,turn}));
  const seen=new Set();
  let length=0,space=false;
  const omit=()=>{metadata.reason='partial';space=true;};
  for(const item of items){
    if(typeof item?.str!=='string')continue;
    const raw=item.str.trim();
    if(!raw){space=!!item.str&&!item.hasEOL;continue;}
    if(!Array.isArray(item.transform)||item.dir==='ttb'){omit();continue;}
    const [a,b,c,d,x,y]=item.transform;
    const size=item.height||Math.hypot(c,d);
    if(![a,b,c,d,x,y,item.width,size].every(Number.isFinite)||size<=0||item.width<=0||
        a*d-b*c<=0){omit();continue;}
    const vertical=Math.abs(b)>Math.abs(a);
    const turn=vertical?(b>0?1:3):(a>0?0:2);
    const left=[x-x0,y-y0,x1-x,y1-y][turn],top=[y1-y,x-x0,y-y0,x1-x][turn];
    const width=vertical?y1-y0:x1-x0,height=vertical?x1-x0:y1-y0;
    if(Math.min(Math.abs(a),Math.abs(b))>.1*Math.max(Math.abs(a),Math.abs(b))||
      left< -1||left+item.width<=0||left>=width||left+item.width>width+1||top<0||top>height){omit();continue;}
    const text=raw.replace(/[\p{Co}\p{Cc}]/gu,'\uFFFD');
    if(text.includes('\uFFFD')){
      omit();
      if(!/[\p{L}\p{N}]/u.test(text))continue;
    }
    const id=JSON.stringify([turn,left,top,item.width,size,text]);
    if(seen.has(id))continue;
    // Bound work on unique, visible text, not PDF operators or duplicate layers.
    length+=text.length;
    if(seen.size>=20000||length>160000)return null;
    seen.add(id);
    const group=groups[turn];
    group.width=width;
    group.height=height;
    group.weight+=text.length;
    group.runs.push({x:left,end:left+item.width,y:top,size,text,font:item.fontName,rtl:item.dir==='rtl',
      space:space||/^\s/u.test(item.str)});
    space=/\s$/u.test(item.str);
  }
  const [main,next]=groups.sort((a,b)=>b.weight-a.weight);
  if(next.weight)omit();
  return main;
}

export function reflowPage(items,viewport,metadata={}){
  for(const key of ['heading','reason','blocks','bodySize','pageWidth','pageHeight','turn','gutter'])delete metadata[key];
  const fail=(reason='layout')=>{delete metadata.gutter;metadata.reason=reason;return [];};
  if(!Array.isArray(items)||!viewport)return fail();
  const box=viewport.viewBox??[0,0,viewport.width,viewport.height];
  if(!box.every(Number.isFinite)||!(box[2]>box[0]&&box[3]>box[1]))return fail();
  const main=collectRuns(items,box,metadata);
  if(!main)return fail('dense');
  const {runs,width,height}=main;
  if(!runs.length)return fail(metadata.reason?'layout':'empty');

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
      if(gap>1.15*run.size||(gap>0&&caption.test(run.text)&&caption.test(line.text))){
        line={...run,longest:run.end-run.x};
        lines.push(line);
      }else{
        if(gap<-.3*run.size){
          // Drop only the ambiguous part, never concatenate competing layers.
          if(line.text===run.text&&Math.abs(line.x-run.x)<.2*run.size&&
            Math.abs(line.end-run.end)<.2*run.size)continue;
          if(!/^[○◯]$/u.test(run.text)||run.end<line.end)line.conflict=true;
          metadata.reason='partial';
          line.end=Math.max(line.end,run.end);
          continue;
        }
        (line.starts??=[]).push(run.x);
        if(run.font!==line.font){
          // A run-in heading ends at a punctuation and font boundary.
          // Preserve the prefix (including punctuation), not a guessed length.
          if(!line.mixed&&!line.rtl&&!run.rtl&&line.font&&run.font&&
            /^[\p{Lu}\p{Lo}]/u.test(line.text)&&/[.?!:。！？：]$/u.test(line.text)&&
            /\p{L}{2}/u.test(line.text))line.lead={text:line.text,after:run.font};
          line.mixed=true;
        }
        if(run.end-run.x>line.longest){
          line.longest=run.end-run.x;
          line.font=run.font;
          line.size=run.size;
        }
        const space=run.space||gap>.1*run.size;
        line.text=line.rtl&&run.rtl?join(run.text,line.text,space):join(line.text,run.text,space);
        line.end=run.end;
      }
    }
  }
  const clean=lines.filter(l=>!l.conflict);
  if(!clean.length)return fail();
  mergeFolio(clean,width,height);
  const groups=orderedGroups(clean,width,metadata);
  if(!groups.length)return fail();
  const body=bodyType(groups.flat());
  const blocks=groups.flatMap(lines=>paragraphs(lines,body,width,height));
  const folio=/^(?:第\s*\d+\s*[页頁]|page\s+\d+)$/iu;
  if(!blocks.some(({text})=>/[\p{L}\p{N}]/u.test(text)&&!folio.test(text))||
    clean.every(l=>/^\d+$/u.test(l.text)&&(l.y<.1*height||l.y>.9*height)))return fail('noBody');
  // Use the PDF's typography, not the length or language of a short line.
  if(blocks.length>1&&blocks[0].text===clean[0].text&&clean[0].size>clean[1]?.size*1.2)
    metadata.heading=true;
  Object.assign(metadata,{blocks,bodySize:body.size,pageWidth:width,pageHeight:height,turn:main.turn});
  return blocks.map(block=>block.text);
}
