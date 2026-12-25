// Test-only bounded waits. Never substitute inferred pages or permission grants.
import {setTimeout as sleep} from 'node:timers/promises';
// Desktop input, rather than CDP-injected wheel events, also exercises the
// real browser/OS idle detection used by foreground tracking.
export async function scrollReaderPage({readPage,scroll,expected,targetPage,attempts=60,pause=sleep}){
  for(let i=0;i<attempts;i++){
    const page=await readPage();
    if(Number.isInteger(page)){
      if(targetPage===undefined?page>expected:page===targetPage)return page;
      const direction=targetPage===undefined||page<targetPage?1:-1;
      await scroll(direction,targetPage!==undefined&&Math.abs(page-targetPage)===1?1:3);
    }
    await pause(350);
  }
  throw Error('Reader page did not change to the requested position');
}
