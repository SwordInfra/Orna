import {gateSchemaPage} from './schema-page.mjs';
import { initLocale } from './i18n.mjs';
import { installWelcome } from './welcome.mjs';
if(await gateSchemaPage()){await initLocale();await installWelcome(document,chrome,{offerTrial:async()=>{
  const r=await chrome.runtime.sendMessage({namespace:'swordlab-account',type:'billing-config'});return r?.ok===true&&r.enabled===true;
}}).refresh();}
