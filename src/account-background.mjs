import {createAccountClient,accountErrorCode} from './account-client.mjs';
export function installAccountBackground(browser=chrome,onLogin=()=>{}){
  const client=createAccountClient(browser);
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='swordlab-account')return false;
    // Only bundled extension pages may request an account operation.
    if(sender.id!==browser.runtime.id||!sender.url?.startsWith(browser.runtime.getURL('src/')))return false;
    const method={status:'status','local-status':'localStatus',login:'signIn',logout:'signOut'}[message.type];
    if(!method)return false;
    client[method]().then(value=>{reply({ok:true,...value});if(method==='signIn'&&value.state==='signed-in')onLogin();},error=>reply({ok:false,error:accountErrorCode(error)}));
    return true;
  });
}
