const matches=(name,version)=>typeof name==='string'&&(name===version||name.startsWith(version+'_'));
export function updatePackagePresent(state,version){
 return (state.directories||[]).some(name=>matches(name,version));
}
export function activeVersionRecorded(state,version){
 return [state.Preferences,state['Secure Preferences']].filter(Boolean).some(entry=>
  !entry.disableReasons?.length&&(entry.manifestVersion===version||matches(entry.path?.split('/').at(-1),version)));
}
