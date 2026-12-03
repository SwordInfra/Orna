import test from 'node:test';
import assert from 'node:assert/strict';
import {managedPreferenceHandles, diagnosticControlQualified} from './watcher.mjs';

test('retain only managed preference paths from the browser descriptor snapshot',()=>{
 const input='p123\nf12\nn/Library/Managed Preferences\nf13\nn/Library/Managed Preferences/runner\nf14\nn/System/Volumes/Data/Library/Managed Preferences/runner/com.microsoft.Edge.plist\nf15\nn/Users/runner/private\nf16\nn/Library/Managed Preferences-extra\n';
 assert.deepEqual(managedPreferenceHandles(input),['/Library/Managed Preferences','/Library/Managed Preferences/runner','/System/Volumes/Data/Library/Managed Preferences/runner/com.microsoft.Edge.plist']);
});
test('native diagnostic requires previously inactive policy, exact values and no change of browser or tabs',()=>{
 const meta={id:'abcdefghijklmnopabcdefghijklmnop',source:'https://swordlab.dev/test/*',assetSource:'https://assets.swordlab.dev/test/*',r2Source:'https://example.com/test/*'};
 const row=(name,value)=>({name,value,source:'Platform',scope:'Current user',level:'Mandatory',status:'OK'});
 const rows=[row('ExtensionInstallAllowlist',[meta.id]),row('ExtensionInstallSources',[meta.source,meta.assetSource,meta.r2Source])];
 const control={before:[],invocation:{status:0},rows,sameProcessAndTabs:true,newTargets:[],newPages:[]};
 assert.equal(diagnosticControlQualified(control,meta),true);
 for(const patch of [{before:rows},{before:undefined},{rows:[]},{invocation:{status:1}},{newPages:['about:blank']},{sameProcessAndTabs:false}]){
  assert.equal(diagnosticControlQualified({...control,...patch},meta),false);
 }
});
