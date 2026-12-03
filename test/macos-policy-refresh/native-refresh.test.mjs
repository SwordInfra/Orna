import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeRefreshArgs, nativeRefreshQualified, exportedPolicyRows} from './native-refresh.mjs';

const meta={id:'abcdefghijklmnopabcdefghijklmnop',source:'https://swordlab.dev/test/*',assetSource:'https://assets.swordlab.dev/test/*',r2Source:'https://example.com/test/*'};
const allow={level:'mandatory',scope:'user',source:'platform',value:[meta.id]};
const sources={...allow,value:[meta.source,meta.assetSource,meta.r2Source]};
const rows=()=>exportedPolicyRows({edgePolicies:{ExtensionInstallAllowlist:allow,ExtensionInstallSources:sources}});
test('native handoff never overrides the default browser data directory',()=>{
 assert.deepEqual(nativeRefreshArgs(),['--refresh-platform-policy','--no-startup-window']);
 assert.deepEqual(nativeRefreshArgs('/tmp/Edge profile'),['--user-data-dir=/tmp/Edge profile','--refresh-platform-policy','--no-startup-window']);
});
test('native qualification requires exact effective policies, actual command success, original process and pages',()=>{
 const result={invocation:{status:0},rows:rows(),sameProcessAndTabs:true,newPages:[],newTargets:[]};
 assert.equal(nativeRefreshQualified(result,meta),true);
 for(const patch of [{invocation:undefined},{invocation:{status:1}},{rows:[]},{sameProcessAndTabs:false},{newTargets:[{}]},{newPages:['about:blank']}])
  assert.equal(nativeRefreshQualified({...result,...patch},meta),false);
});
test('export evidence must come from the browser policy export, not the profile file or conflicted policies',()=>{
 assert.deepEqual(exportedPolicyRows({ExtensionInstallAllowlist:[meta.id]}),[]);
 const bad=exportedPolicyRows({edgePolicies:{ExtensionInstallAllowlist:{...allow,error:'invalid'},ExtensionInstallSources:sources}});
 assert.equal(nativeRefreshQualified({invocation:{status:0},rows:bad,sameProcessAndTabs:true,newPages:[],newTargets:[]},meta),false);
});
