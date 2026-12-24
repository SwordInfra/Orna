// Reader URLs, local paths and temporary cloud downloads are never model input.
export function chatSource(record){
  if(record.sourceKind!=='online')return '';
  let url;
  try{url=new URL(record.downloadUrl);}catch{return '';}
  const host=url.hostname.toLowerCase().replace(/\.$/,'');
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||
     !host.includes('.')||/^[\d.]+$|\.(local|internal|localhost|lan)$/.test(host))return '';
  url.search='';url.hash='';
  return url.href.length<=2048?url.href:'';
}

function requestedPage(question){
  const match=question.match(/(?:第\s*|(?:\bpage|\bp\.?)\s*)(\d{1,5})(?!\d)|(\d{1,5})\s*(?:页|頁|ページ)/i);
  return Number(match?.[1]??match?.[2]);
}

// Ask PDF.js only for a small window. Never crawl or render the document for chat.
export async function readChatPages({pdf,current,question='',quote,signal,isActive=()=>false}){
  const pages=[],requested=requestedPage(question);
  const candidates=new Set([current,quote?.page,requested,1,quote?.endPage,current+1,current-1,2]);
  let remaining=24000;
  for(const number of candidates){
    signal?.throwIfAborted();
    if(!remaining)break;
    if(!Number.isInteger(number)||number<1||number>pdf.numPages)continue;
    let page;
    try{
      page=await pdf.getPage(number);
      signal?.throwIfAborted();
      const {items}=await page.getTextContent();
      let text='';
      const limit=Math.min(6000,remaining);
      for(const item of items){
        if(!item.str)continue;
        text+=item.str+(item.hasEOL?'\n':' ');
        if(text.length>=limit)break;
      }
      text=text.slice(0,limit).trim();
      if(text){pages.push({page:number,text});remaining-=text.length;}
    }catch{
      // One broken page must not suppress evidence on the other pages.
      signal?.throwIfAborted();
    }finally{
      if(!isActive(number))page?.cleanup?.();
    }
  }
  signal?.throwIfAborted();
  return pages.sort((a,b)=>a.page-b.page);
}

function ask({question,quote,page,language}){
  const request=question||'Prepare a short internal reading note for later questions. Summarize only the provided excerpts in at most two sentences with page numbers. Do not quote them or repeat the URL. If no text is available, say so.';
  const citation=quote?'\nQuoted PDF text (pages '+quote.page+'–'+quote.endPage+'):\n'+quote.text:'';
  return 'Reading page '+page+'. Reply in '+language+' unless asked otherwise.'+citation+'\nRequest:\n'+request;
}

// Keep PDF evidence out of the history. Refresh it for the current page each turn.
export function chatMessages({url,page,total,language,pages,history=[],question,quote}){
  const evidence=pages.map(item=>'[PDF page '+item.page+']\n'+item.text).join('\n\n');
  const context='PDF ('+total+' pages)'+(url?' — '+url:'')+'\n'+evidence+'\n[End of PDF excerpts]\n';
  const latest={role:'user',content:context+ask({question,quote,page,language})};
  const messages=[latest];
  let budget=115000-latest.content.length;
  for(let i=history.length-1;i>=0&&messages.length<21;i--){
    const turn=history[i],content=ask(turn);
    budget-=content.length+turn.answer.length;
    if(budget<0)break;
    messages.unshift({role:'user',content},{role:'assistant',content:turn.answer});
  }
  return messages;
}
