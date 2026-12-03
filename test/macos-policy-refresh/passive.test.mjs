import test from 'node:test';
import assert from 'node:assert/strict';
import {passiveQualified, PASSIVE_BUDGET_MS} from './passive.mjs';

const meta={id:'abcdefghijklmnopabcdefghijklmnop',source:'https://swordlab.dev/test/*',assetSource:'https://assets.swordlab.dev/test/*',r2Source:'https://example.com/test/*'};
const row=(name,value)=>({name,value,source:'Platform',scope:'Current user',level:'Mandatory',status:'OK'});
const good={profileInstalled:true,readyAtMs:10000,rows:[row('ExtensionInstallAllowlist',[meta.id]),row('ExtensionInstallSources',[meta.source,meta.assetSource,meta.r2Source])],sameProcessAndTabs:true,newTargets:[],newPages:[]};
test('passive qualification requires both exact policies within ten seconds and preserves existing tabs',()=>{
 assert.equal(PASSIVE_BUDGET_MS,10000);
 assert.equal(passiveQualified(good,meta),true);
 for(const patch of [{readyAtMs:10001},{readyAtMs:undefined},{readyAtMs:-1},{profileInstalled:false},{rows:[]},{sameProcessAndTabs:false},{newTargets:[{}]},{newPages:['about:blank']},{invocation:{status:0}}]){
  assert.equal(passiveQualified({...good,...patch},meta),false);
 }
});
