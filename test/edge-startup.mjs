// Test infrastructure only. Do not retry actual acceptance assertions.
import {setTimeout as sleep} from 'node:timers/promises';

export async function waitEdgeCDP({readPort,fetchVersion,processState,
  diagnostic=()=>'',pause=sleep,now=Date.now,timeout=45000}){
  const deadline=now()+timeout;
  let last='port not ready';
  while(now()<deadline){
    const exited=processState();
    if(exited)throw Error('Edge exited before CDP readiness: '+exited);
    try{
      const raw=await readPort();
      const port=Number(raw.split('\n')[0]);
      if(Number.isInteger(port)&&port>0&&port<=65535){
        const info=await fetchVersion(port);
        if(info?.webSocketDebuggerUrl){
          const ws=new URL(info.webSocketDebuggerUrl);
          if(ws.protocol==='ws:'&&ws.hostname==='127.0.0.1'&&Number(ws.port)===port&&ws.pathname.startsWith('/devtools/browser/'))
            return {port,info};
        }
        last='CDP version endpoint not ready';
      }else last='invalid or incomplete CDP port file';
    }catch(e){last=e.message;}
    await pause(500);
  }
  throw Error('Timed out: Edge CDP readiness ('+last+')\n'+diagnostic());
}

export async function startEdgeWithRetry(launch,{pause=sleep,onFailure=()=>{}}={}){
  for(let attempt=1;attempt<=2;attempt++){
    const device=await launch(attempt);
    try{return {device,info:await device.ready()};}
    catch(error){
      onFailure(error,attempt);
      await device.stop();
      if(attempt===2)throw error;
      await pause(1000);
    }
  }
}
