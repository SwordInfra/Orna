// PDF.js may split a phrase at a line break or inside a word. Use the same
// item boundaries for the excerpt and the rendered layer. The text divs and
// strings are parallel arrays, including empty items that produce only a BR.
export function findReaderText(strings,query){
  if(!query)return;
  const literal=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+');
  const pattern=new RegExp(literal,'giu');
  for(const separator of [' ','']){
    const text=strings.join(separator),match=pattern.exec(text);
    if(match)return {text,offset:match.index,length:match[0].length,separator,pattern};
  }
}

export function markReaderText(layer,query){
  const {textContentItemsStr:strings,textDivs:divs}=layer;
  for(const [i,div] of divs.entries())if(div.childElementCount)div.textContent=strings[i];
  const found=findReaderText(strings,query);
  if(!found)return;
  const {text,separator,pattern}=found;
  pattern.lastIndex=0;
  let match=pattern.exec(text),base=0;
  for(const [i,value] of strings.entries()){
    const end=base+value.length;
    if(value&&match.index<end){
      const div=divs[i];
      div.replaceChildren();
      let cursor=0;
      while(match&&match.index<end){
        const from=Math.max(0,match.index-base),to=match.index+match[0].length-base;
        const mark=document.createElement('mark');
        mark.className='match';
        mark.textContent=value.slice(from,to);
        div.append(value.slice(cursor,from),mark);
        cursor=to;
        if(to>value.length)break; // Continue this same match in the next div.
        match=pattern.exec(text);
      }
      div.append(value.slice(cursor));
      if(!match)break;
    }
    base=end+separator.length;
  }
}
