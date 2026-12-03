import {gateSchemaPage} from './schema-page.mjs';
if(await gateSchemaPage()){
// Fresh installations must finish the browser-specific permission guide.
// Upgrades and subsequent permission revocation do not erase existing data.
const {welcomeAuthorizationPending}=await chrome.storage.local.get('welcomeAuthorizationPending');
const popup=location.pathname.endsWith('/popup.html');
if(welcomeAuthorizationPending===true){
  if(popup){
    const url=chrome.runtime.getURL('src/welcome.html');
    const [existing]=await chrome.tabs.query({url});
    if(existing)await chrome.tabs.update(existing.id,{active:true});
    else await chrome.tabs.create({url});
    window.close();
  }else location.replace('welcome.html');
}else if(popup)await import('./popup.js');
else await import('./library.js');

}
