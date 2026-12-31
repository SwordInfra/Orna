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
function paragraphs(lines){
  if(!lines.length)return [];
  const result=[],edge=Math.max(...lines.map(line=>line.end));
  let last;
  for(const line of lines){
    const em=line.size;
    if(!last||line.split||line.y-last.y>1.85*em||Math.abs(last.size-em)>.2*Math.min(last.size,em)||
      (line.x-last.x>.85*em&&!reference.test(last.text))||edge-last.end>3*em||
      reference.test(line.text)||/^(?:[•▪●]|\d+[.)]\s)/u.test(line.text)){
      result.push(line.text);
    }else result[result.length-1]=join(result.at(-1),line.text,true);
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
  if(left===0&&right===width)return paragraphs(lines);
  // Use the same paragraph and table evidence for an off-center gutter.
  return articleColumns(lines,width,metadata,(left+right)/2)?.flatMap(paragraphs)??[];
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

function orderedBlocks(lines,width,metadata){
  function order(group){
    const columns=articleColumns(group,width,metadata);
    if(columns)return columns.flatMap(paragraphs);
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
    result.push(...section,line.text);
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
  const groups=Array.from({length:4},()=>({runs:[],weight:0}));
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
      left< -1||left+item.width>width+1||top<0||top>height){omit();continue;}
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
    group.runs.push({x:left,end:left+item.width,y:top,size,text,rtl:item.dir==='rtl',
      space:space||/^\s/u.test(item.str)});
    space=/\s$/u.test(item.str);
  }
  const [main,next]=groups.sort((a,b)=>b.weight-a.weight);
  if(next.weight)omit();
  return main;
}

export function reflowPage(items,viewport,metadata={}){
  delete metadata.heading;
  delete metadata.reason;
  const fail=(reason='layout')=>{metadata.reason=reason;return [];};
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
        line={...run};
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
        const space=run.space||gap>.1*run.size;
        line.text=line.rtl&&run.rtl?join(run.text,line.text,space):join(line.text,run.text,space);
        line.end=run.end;
      }
    }
  }
  const clean=lines.filter(l=>!l.conflict);
  if(!clean.length)return fail();
  mergeFolio(clean,width,height);
  const blocks=orderedBlocks(clean,width,metadata);
  if(!blocks.length)return fail();
  const folio=/^(?:第\s*\d+\s*[页頁]|page\s+\d+)$/iu;
  if(!blocks.some(text=>/[\p{L}\p{N}]/u.test(text)&&!folio.test(text))||
    clean.every(l=>/^\d+$/u.test(l.text)&&(l.y<.1*height||l.y>.9*height)))return fail('noBody');
  // Use the PDF's typography, not the length or language of a short line.
  if(blocks.length>1&&blocks[0]===clean[0].text&&clean[0].size>clean[1]?.size*1.2)
    metadata.heading=true;
  return blocks;
}
