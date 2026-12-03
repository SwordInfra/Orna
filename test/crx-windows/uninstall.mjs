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
export async function removeFromEdge({details,meta,nativeConsent}){
 if(details.url()!==extensionDetailsUrl(meta.id))throw Error('Unexpected extension details page');
 await details.getByText(meta.title,{exact:true}).first().waitFor({state:'visible',timeout:15000});
 const remove=details.getByRole('button',{name:/^Remove(?: extension)?$/i});
 if(await remove.count()!==1)throw Error('Expected one removal button on test extension details');
 await remove.click({timeout:5000,noWaitAfter:true});
 return async()=>{
  const dialog=details.getByRole('dialog').filter({hasText:meta.title});
  if(await dialog.count()===1&&await dialog.isVisible()){
   const confirm=dialog.getByRole('button',{name:/^Remove(?: extension)?$/i});
   if(await confirm.count()===1&&await confirm.isEnabled()){await confirm.click({timeout:5000});return true;}
  }
  return nativeConsent();
 };
}
