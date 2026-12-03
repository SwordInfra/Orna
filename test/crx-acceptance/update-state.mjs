const matches=(name,version)=>typeof name==='string'&&(name===version||name.startsWith(version+'_'));
export function updatePackagePresent(state,version){
 return (state.directories||[]).some(name=>matches(name,version));
}
export function activeVersionRecorded(state,version){
 return [state.Preferences,state['Secure Preferences']].filter(Boolean).some(entry=>
  !entry.disableReasons?.length&&(entry.manifestVersion===version||matches(entry.path?.split('/').at(-1),version)));
}


// A staged directory alone is not success. Only the actual running extension
// can establish activation, and no browser restart is allowed in this path.
export async function activateStagedUpdate({version,processId,read,check,reload,wait}){
 const pid=processId();
 if(!Number.isSafeInteger(pid)||pid<=0)throw Error('No live browser process');
 const same=()=>{if(processId()!==pid)throw Error('browser process changed during direct activation');};
 if(!updatePackagePresent(await read(),version))throw Error('Direct CRX not staged');
 same();
 const active=await check(version);
 same();
 if(active)return 'idle';
 const attempted=await reload();
 same();
 await wait(async()=>{same();const active=await check(version);same();return active;},45000,'direct CRX not active after extension reload');
 same();
 return attempted===false?'idle':'extension-reload';
}
