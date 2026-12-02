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
