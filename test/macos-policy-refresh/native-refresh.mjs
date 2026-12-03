import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';

// The user's default instance needs no directory override. Custom test
// profiles need the identical explicit path used by the running process.
export function nativeRefreshArgs(profileDir){
 return [...(profileDir?['--user-data-dir='+profileDir]:[]),'--refresh-platform-policy','--no-startup-window'];
}
export function nativeRefreshQualified(result,meta){
 return result.invocation?.status===0&&result.sameProcessAndTabs===true&&
  Array.isArray(result.newTargets)&&result.newTargets.length===0&&
  Array.isArray(result.newPages)&&result.newPages.length===0&&policyConfirmed(result.rows||[],meta);
}
// Edge's Export to JSON is a read-only snapshot of live browser policies.
// Never substitute the installed mobileconfig or managed preference file.
export function exportedPolicyRows(doc){
 const entries=doc?.edgePolicies??doc?.chromePolicies;
 if(!entries||typeof entries!=='object'||Array.isArray(entries))return [];
 return ['ExtensionInstallAllowlist','ExtensionInstallSources'].flatMap(name=>{
  const row=entries[name];
  if(!row||typeof row!=='object')return [];
  return [{
   name,value:row.value,
   source:row.source==='platform'?'Platform':row.source,
   scope:row.scope==='user'?'Current user':row.scope,
   level:row.level==='mandatory'?'Mandatory':row.level,
   status:row.error||row.warning||row.ignored||row.conflicts?.length||row.superseded?.length?'Error':'OK'
  }];
 });
}
