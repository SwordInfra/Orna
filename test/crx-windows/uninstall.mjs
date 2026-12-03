import {pollUntil} from '../crx-acceptance/deadline.mjs';
// Browser-owned UI only. Never invoke internal removal APIs or
// delete extension files to manufacture an uninstall.
export function extensionDetailsUrl(id){
 if(typeof id!=='string'||!(/^[a-p]{32}$/).test(id))throw Error('Invalid disposable extension identity');
 return 'edge://extensions/?id='+id;
}
export async function verifyNativeRemoval({installed,clickRemove,confirmRemove,wait,seedUnrelated,revoke,checkRegistry,restart,policyAbsent,verifyGone}){
 if(!await installed())throw Error('Test extension not installed before removal');
 await clickRemove();
 await wait(confirmRemove,60000,'native uninstall confirmation missing');
 await wait(async()=>!await installed(),30000,'test extension still present in browser UI');
 await seedUnrelated();
 await revoke();
 await checkRegistry();
 await restart();
 await wait(policyAbsent,30000,'revoked install policy still active after restart');
 await checkRegistry();
 await wait(verifyGone,30000,'uninstalled extension returned after restart');
}
// Edge 158's details UI exposes Remove as plain accessibility text.
// Do not assume a button/link role or CSS cursor on a browser-owned action.
// Exact names only, and reject ambiguity rather than picking an arbitrary action.
export function removalLabel(title){
 const escaped=title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 return new RegExp('^Remove(?: extension| '+escaped+')?(?: from (?:Microsoft )?Edge)?$','i');
}
export async function findRemovalControl(page,label){
 const semantic=page.getByRole('button',{name:label}).or(page.getByRole('link',{name:label})).filter({visible:true});
 const count=await semantic.count();
 if(count>1)throw Error('Ambiguous removal controls on extension details');
 if(count===1)return semantic;
 const text=page.getByText(label,{exact:true}).filter({visible:true});
 const matches=await text.count();
 if(matches>1)throw Error('Ambiguous removal labels on extension details');
 if(matches===1)return text;
 return null;
}
// If the browser's own component hides its action inside a closed shadow
// root, accessibility still exposes the exact text. Use its DOM geometry
// solely to perform real mouse input; never invoke an internal removal API.
export function uniqueAxRemovalText(nodes,label){
 const matches=new Set(nodes.filter(n=>!n.ignored&&n.role?.value==='StaticText'&&
  typeof n.name?.value==='string'&&label.test(n.name.value)&&
  Number.isSafeInteger(n.backendDOMNodeId)&&n.backendDOMNodeId>0).map(n=>n.backendDOMNodeId));
 if(matches.size>1)throw Error('Ambiguous removal text in accessibility tree');
 return matches.values().next().value??null;
}
// The installed list exposes each extension as an AX listitem. Restrict
// Remove to the one card identified by the exact disposable icon/title.
export function uniqueAxCardRemovalText(nodes,title,label){
 const byId=new Map(nodes.map(n=>[n.nodeId,n]));
 function descendants(root){
  const seen=new Set(),stack=[root],result=[];
  while(stack.length){
   const node=stack.pop();
   if(!node||seen.has(node.nodeId))continue;
   seen.add(node.nodeId);result.push(node);
   for(const id of node.childIds||[])stack.push(byId.get(id));
  }
  return result;
 }
 const cards=nodes.filter(n=>!n.ignored&&n.role?.value==='listitem').map(descendants)
  .filter(card=>card.some(n=>!n.ignored&&['image','img'].includes(n.role?.value)&&n.name?.value===title+' extension icon'));
 if(cards.length>1)throw Error('Ambiguous disposable extension cards');
 return cards.length===1?uniqueAxRemovalText(cards[0],label):null;
}
async function findAxRemovalControl(page,label,title){
 const session=await page.context().newCDPSession(page);
 try{
  const {nodes}=await session.send('Accessibility.getFullAXTree');
  const backendNodeId=title?uniqueAxCardRemovalText(nodes,title,label):uniqueAxRemovalText(nodes,label);
  if(!backendNodeId)return null;
  return {async click(){
   const group='orna-ci-removal';
   const input=await page.context().newCDPSession(page);
   try{
    const {object}=await input.send('DOM.resolveNode',{backendNodeId,objectGroup:group});
    const {result}=await input.send('Runtime.callFunctionOn',{
     objectId:object.objectId,objectGroup:group,
     functionDeclaration:'function(){return this.nodeType===3?this.parentElement:this;}'
    });
    if(!result.objectId)throw Error('No removal element geometry');
    await input.send('DOM.scrollIntoViewIfNeeded',{objectId:result.objectId});
    const {quads}=await input.send('DOM.getContentQuads',{objectId:result.objectId});
    if(quads.length!==1||quads[0].length!==8)throw Error('Ambiguous removal element geometry');
    const q=quads[0],x=(q[0]+q[2]+q[4]+q[6])/4,y=(q[1]+q[3]+q[5]+q[7])/4;
    const {width,height}=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<=0||y<=0||x>=width||y>=height)throw Error('Removal control outside viewport');
    await page.mouse.click(x,y);
   }finally{
    await input.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});
    await input.detach();
   }
  }};
 }finally{await session.detach();}
}
export async function removeFromEdge({details,meta,nativeConsent,record=async()=>{}}){
 if(details.url()!==extensionDetailsUrl(meta.id))throw Error('Unexpected extension details page');
 await details.getByText(meta.title,{exact:true}).first().waitFor({state:'visible',timeout:15000});
 // Verify the identity on its details page first, then use the actual
 // per-extension Remove control on the installed list. The details-page
 // control sometimes leaves the extension disabled instead of removed.
 const listUrl='edge://extensions/';
 await details.goto(listUrl,{waitUntil:'domcontentloaded'});
 const label=removalLabel(meta.title);
 const remove=await pollUntil(()=>findAxRemovalControl(details,label,meta.title),
  15000,'No exact removal control in disposable extension card');
 if(details.url()!==listUrl)throw Error('Extension list changed before removal');
 await record('before-remove',details);
 console.log('Native Remove control: exact extension list card');
 await remove.click();
 await record('after-remove',details);
 return async()=>{
  let dialog=details.getByRole('dialog').filter({hasText:meta.title,visible:true});
  if(await dialog.count()===0)dialog=details.getByRole('alertdialog').filter({hasText:meta.title,visible:true});
  if(await dialog.count()===1){
   const cancel=dialog.getByText('Cancel',{exact:true}).filter({visible:true});
   if(await cancel.count()===1){
    const confirm=await findRemovalControl(dialog,label);
    if(confirm){
     await record('before-confirm',details);
     await confirm.click({timeout:5000});
     console.log('Native removal confirmation: extension-specific dialog');
     await record('after-confirm',details);
     return true;
    }
   }
  }
  if(await nativeConsent()){
   console.log('Native removal confirmation: Windows UI Automation');
   await record('after-confirm',details);
   return true;
  }
  return false;
 };
}
