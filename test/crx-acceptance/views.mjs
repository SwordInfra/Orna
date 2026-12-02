export async function closeExtensionViews(context,id){
 const prefix='chrome-extension://'+id+'/';
 for(const page of context.pages()){
  if(page.url().startsWith(prefix)){
   console.log('Closing extension view:',page.url());
   await page.close();
  }
 }
}
export async function clickInstallLink(page,expectedUrl){
 if(page.url()!==expectedUrl)throw Error('Unexpected install page');
 // Normal browser input; connectOverCDP(noDefaults) leaves native
 // CRX download/install handling untouched.
 await page.locator('#install').click({timeout:20000,noWaitAfter:true});
}
