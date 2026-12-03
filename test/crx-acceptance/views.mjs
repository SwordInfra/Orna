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

// Normal browser input from the installed extension, without synthetic referrer.
export async function clickExtensionUpdateLink(page,id,url){
 if(!/^[a-p]{32}$/.test(id)||page.url()!=='chrome-extension://'+id+'/status.html')throw Error('Unexpected extension update source');
 if(!/^https:\/\/assets\.swordlab\.dev\/orna\/crx-ci\/[a-f0-9]{32}\/Orna-[0-9.]+\.crx$/.test(url))throw Error('Invalid update target');
 const link=page.locator('#direct-update');
 if(await link.getAttribute('href')!==url)throw Error('Unexpected extension update target');
 await link.click({timeout:20000,noWaitAfter:true});
}
