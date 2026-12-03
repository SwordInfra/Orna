// Runs inside the real browser's internal policy page via Playwright evaluate.
// Chromium displays a truncated summary (256 chars); inspect the full value
// from the row's model or the expanded detail, never the abbreviated cell.
export function readPolicyRows(doc=globalThis.document){
 const names=new Set(['ExtensionInstallSources','ExtensionInstallAllowlist']);
 const rows=[];
 function parse(value){
  if(typeof value==='string'){try{value=JSON.parse(value);}catch{return null;}}
  return Array.isArray(value)&&value.every(v=>typeof v==='string')?Array.from(value):null;
 }
 function visit(root){
  for(const row of root.querySelectorAll('policy-row, .policy-data')){
   const content=row.shadowRoot||row;
   const summary=content.querySelector('.policy.row')||content.querySelector('.policy')||content;
   const label=summary.querySelector('#name')||summary.querySelector('.name');
   const model=row.policy||row.policy_;
   const name=label?.textContent.trim()||model?.name;
   if(!names.has(name))continue;
   const field=selector=>summary.querySelector(selector)?.textContent.trim()||'';
   let value=model?.name===name?parse(model.value):null;
   if(!value){
    const detail=content.querySelector('.value.row > .value')||content.querySelector('.expanded .value');
    value=parse(detail?.textContent.trim());
   }
   // The short summary is usable only if it is itself complete JSON.
   if(!value)value=parse(field('.value'));
   if(!value){
    const toggle=summary.querySelector('.toggle')||summary.querySelector('button[aria-expanded="false"]')||summary.querySelector('[aria-label="Show More"]')||summary.querySelector('[aria-label="Show more"]')||summary.querySelector('.show-more');
    if(toggle&&row.expanded!==true&&row.getAttribute('expanded')===null)toggle.click();
   }
   rows.push({name,value,source:field('.source'),scope:field('.scope'),level:field('.level'),status:field('.messages')||field('.status')});
  }
  // Edge 158 uses a React-rendered ARIA table rather than policy-row.
  // Match the real browser's row headers and columns; the title and summary
  // are both truncated. Expanded details must belong to this exact row.
  for(const row of root.querySelectorAll('#chrome-table [role="row"]')){
   const header=row.querySelector(':scope > [role="rowheader"]');
   const name=header?.textContent.trim();
   if(!names.has(name))continue;
   const cells=Array.from(row.querySelectorAll(':scope > [role="cell"]'));
   if(cells.length<6)continue;
   const summary=cells[0].textContent.trim();
   let value=parse(summary);
   if(!value){
    const prefix=summary.endsWith('…')?summary.slice(0,-1):null;
    const candidate=el=>{
     if(!el||!prefix)return null;
     for(const node of [el,...el.querySelectorAll('*')]){
      const parsed=parse(node.textContent.trim());
      if(parsed&&JSON.stringify(parsed).startsWith(prefix))return parsed;
     }
     return null;
    };
    // Scan this row and its expanded siblings, stopping at the next
    // policy row. A value from an unrelated policy is never accepted.
    value=candidate(row);
    for(let detail=row.nextElementSibling;!value&&detail;detail=detail.nextElementSibling){
     if(detail.matches('.entry')||detail.querySelector('[role="rowheader"] a[title^="ExtensionInstall"]'))break;
     if(detail.matches('[role="row"]')&&names.has(detail.querySelector('[role="rowheader"]')?.textContent.trim()))break;
     value=candidate(detail);
    }
    if(!value){
     const toggle=cells[5].querySelector('button[aria-label="Show more for '+name+'"]');
     if(toggle)toggle.click();
    }
   }
   rows.push({name,value,source:cells[1].textContent.trim(),scope:cells[2].textContent.trim(),level:cells[3].textContent.trim(),status:cells[4].textContent.trim()});
  }
  for(const el of root.querySelectorAll('*'))if(el.shadowRoot)visit(el.shadowRoot);
 }
 visit(doc);
 return rows;
}
export function policyConfirmed(rows,meta){
 const exact=(name,expected)=>{
  const matches=rows.filter(row=>row.name===name);
  if(matches.length!==1)return false;
  const row=matches[0];
  return row.source==='Platform'&&row.scope==='Current user'&&row.level==='Mandatory'&&row.status==='OK'&&
   Array.isArray(row.value)&&row.value.length===expected.length&&new Set(row.value).size===expected.length&&expected.every(v=>row.value.includes(v));
 };
 return exact('ExtensionInstallSources',[meta.source,meta.assetSource,meta.r2Source])&&exact('ExtensionInstallAllowlist',[meta.id]);
}

// Exercise the browser's own reload action in the very same live process.
// An OS-level write or a newly started browser is not evidence of hot refresh.
export async function refreshLivePolicy({processId,reload,wait,read,meta}){
 const pid=processId();
 if(!Number.isSafeInteger(pid)||pid<=0)throw Error('No live browser process');
 await reload();
 await wait(async()=>{
  if(processId()!==pid)throw Error('browser process changed during policy refresh');
  const rows=await read();
  if(processId()!==pid)throw Error('browser process changed during policy refresh');
  return policyConfirmed(rows,meta);
 },45000,'live browser policy not active');
 if(processId()!==pid)throw Error('browser process changed during policy refresh');
}
