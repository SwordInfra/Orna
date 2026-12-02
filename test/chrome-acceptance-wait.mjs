// Test-only bounded waits. Never substitute inferred pages or permission grants.
import {setTimeout as sleep} from 'node:timers/promises';
export async function waitForRecognizedPage(capture,expected,{attempts=8,pause=sleep}={}){
  for(let i=0;i<attempts;i++){
    const result=await capture();
    if(result?.page){
      if(result.page.page!==expected)throw Error('expected page '+expected+', recognized '+result.page.page);
      return result;
    }
    if(i+1<attempts)await pause(750);
  }
  throw Error('Native toolbar page not recognized: '+expected);
}
export async function confirmOptionalAccess({granted,request,pending,confirm,pause=sleep}){
  if(await granted())return;
  for(let attempt=0;attempt<3;attempt++){
    await request();
    // Chromium's native extension prompt initially disables acceptance.
    await pause(1500);
    if(await granted())return;
    if(await pending())await confirm(attempt);
    for(let i=0;i<20;i++){
      if(await granted())return;
      if(!await pending())break;
      await pause(200);
    }
    if(await granted())return;
    if(await pending())throw Error('Native permission prompt did not settle');
  }
  throw Error('Native permission grant not confirmed');
}

// Desktop input, rather than CDP-injected wheel events, also exercises the
// real browser/OS idle detection used by foreground tracking.
export async function scrollNativePage({readPage,scroll,expected,targetPage,attempts=60,pause=sleep}){
  for(let i=0;i<attempts;i++){
    const page=await readPage();
    if(Number.isInteger(page)){
      if(targetPage===undefined?page>expected:page===targetPage)return page;
      const direction=targetPage===undefined||page<targetPage?1:-1;
      await scroll(direction,targetPage!==undefined&&Math.abs(page-targetPage)===1?1:3);
    }
    await pause(350);
  }
  throw Error('native page did not change to the requested position');
}

// External acceptance harness only. Worker disappearance also happens on idle
// shutdown; require the browser's exact enabled registration before opening UI.
export async function waitForUpgradeRegistration(read,expected,{attempts=120,pause=sleep}={}){
  let last=null;
  for(let i=0;i<attempts;i++){
    last=await read();
    if(last?.version===expected&&last.state==='ENABLED')return last;
    if(i+1<attempts)await pause(250);
  }
  throw Error('Chrome registration did not activate '+expected+'; last='+JSON.stringify(last));
}
