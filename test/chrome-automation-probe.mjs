// Research only: request the browser's normal, read-only tab automation
// tree on the actual supported channel. Never request desktop automation,
// use allowlisted IDs, change browser security flags or bypass denied access.
export async function readAutomationPage(address){
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if(tab?.url!==address)throw Error('unexpected active fixture');
  if(typeof chrome.automation?.getTree!=='function')return {available:false,controls:[]};
  try{
    const root=await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('automation tree timeout')),4500);
      chrome.automation.getTree(tab.id,node=>{
        clearTimeout(timeout);
        if(chrome.runtime.lastError)reject(Error(chrome.runtime.lastError.message));
        else resolve(node);
      });
    });
    const stack=root?[root]:[],seen=new Set(),controls=[];
    while(stack.length&&seen.size<20000){
      const node=stack.pop();
      if(!node||seen.has(node))continue;
      seen.add(node);
      if(node.name==='Page number'&&['textField','spinButton','textFieldWithComboBox'].includes(node.role)){
        const value=String(node.value??'');
        if(/^\d{1,7}$/.test(value))controls.push({page:Number(value),role:node.role});
      }
      // No text from the document is retained or returned.
      for(const child of node.children||[])stack.push(child);
    }
    return {available:true,nodes:seen.size,controls};
  }catch(error){return {available:true,error:error.message,controls:[]};}
}
export function classifyAutomationSamples(rows){
  if(rows.length&&rows.every(r=>!r.available))return 'api-unavailable';
  if(rows.some(r=>r.error))return 'api-error';
  if(rows.length>=2&&new Set(rows.map(r=>r.expected)).size>=2&&rows.every(r=>r.available&&r.controls?.length===1&&r.controls[0].page===r.expected))return 'exact-page-matched';
  return 'no-verified-page';
}

export function hasCompleteAutomationEvidence(row){
  if(row.result==='api-unavailable')return row.samples.length>0&&row.samples.every(s=>s.available===false);
  return row.result!=='experiment-error'&&row.samples.length===3&&row.samples.every((s,i)=>s.expected===[2,5,3][i]&&s.available===true);
}
