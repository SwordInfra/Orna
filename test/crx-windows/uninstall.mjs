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
// Edge's details UI can expose removal as a link instead of a button.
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
 if(matches===1&&await text.evaluate(el=>!!el.closest('a,button,[role=button],[role=link]')||el.ownerDocument.defaultView.getComputedStyle(el).cursor==='pointer'))return text;
 return null;
}
export async function removeFromEdge({details,meta,nativeConsent}){
 if(details.url()!==extensionDetailsUrl(meta.id))throw Error('Unexpected extension details page');
 await details.getByText(meta.title,{exact:true}).first().waitFor({state:'visible',timeout:15000});
 const label=removalLabel(meta.title);
 const remove=await pollUntil(()=>findRemovalControl(details,label),15000,'No exact removal control on test extension details');
 await remove.scrollIntoViewIfNeeded({timeout:5000});
 await remove.click({timeout:5000,noWaitAfter:true});
 return async()=>{
  const dialog=details.getByRole('dialog').filter({hasText:meta.title});
  if(await dialog.count()===1&&await dialog.isVisible()){
   const confirm=dialog.getByRole('button',{name:label});
   if(await confirm.count()===1&&await confirm.isEnabled()){await confirm.click({timeout:5000});return true;}
  }
  return nativeConsent();
 };
}
