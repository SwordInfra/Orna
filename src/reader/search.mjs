// PDF.js exposes the same ordered strings on extracted pages and mounted
// TextLayers. Keep one mapping per run of non-space text, in UTF-16 units
// shared by RegExp, String.slice and DOM Range.
const cjkEnd=/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}，！？：；]$/u;
const cjkStart=/^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}，！？：；]/u;

export function normalizeTextRuns(runs){
  let text='',previous='';
  const parts=[];
  for(const [item,run] of runs.entries()){
    for(const token of run.matchAll(/\S+/gu)){
      const word=token[0];
      if(previous&&!(cjkEnd.test(previous)&&cjkStart.test(word)))text+=' ';
      parts.push({item,offset:token.index,start:text.length,end:text.length+word.length});
      text+=word;
      previous=word;
    }
  }
  return {text,parts};
}

export function searchPattern(value){
  const {text}=normalizeTextRuns([value]);
  // Case conversion can expand a character (e.g. İ), shifting every later
  // offset. Match the escaped literal directly against the original case.
  return text?new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'):null;
}

export function searchPage(runs,pattern){
  const {text,parts}=normalizeTextRuns(runs);
  const hits=[];
  let index=0;
  for(const match of text.matchAll(pattern)){
    const offset=match.index,length=match[0].length;
    // Matches are ordered, non-overlapping and never start or end in whitespace.
    while(parts[index].end<=offset)index++;
    const start=parts[index];
    while(parts[index].end<offset+length)index++;
    const end=parts[index];
    hits.push({offset,length,
      startItem:start.item,startOffset:start.offset+offset-start.start,
      endItem:end.item,endOffset:end.offset+offset+length-end.start});
  }
  return {text,hits};
}

export async function scanDocument(pdf,pattern,{signal,getLayer,isActive,onMatches}){
  let lastYield=performance.now();
  for(let n=1;n<=pdf.numPages&&!signal.aborted;n++){
    let page;
    try{
      let runs=getLayer(n)?.textContentItemsStr;
      if(!runs){
        page=await pdf.getPage(n);
        if(signal.aborted)return;
        const content=await page.getTextContent();
        if(signal.aborted)return;
        runs=content.items.filter(item=>typeof item.str==='string').map(item=>item.str);
      }
      const result=searchPage(runs,pattern);
      if(result.hits.length)onMatches(n,result);
    }finally{
      if(page&&!isActive(n))page.cleanup();
    }
    // Cached pages can resolve entirely in microtasks. Let the first result
    // paint and process edits/cancellation even in a long, warm document.
    if(!signal.aborted&&performance.now()-lastYield>16){
      await new Promise(resolve=>setTimeout(resolve,0));
      lastYield=performance.now();
    }
  }
}
