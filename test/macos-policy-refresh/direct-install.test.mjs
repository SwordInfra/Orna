import test from 'node:test';
import assert from 'node:assert/strict';
import {directInstallQualified} from './direct-install.mjs';

const meta={id:'abcdefghijklmnopabcdefghijklmnop',versions:['1.0.0'],source:'https://swordlab.dev/test/*',assetSource:'https://assets.swordlab.dev/test/*',r2Source:'https://example.com/test/*'};
const row=(name,value)=>({name,value,source:'Platform',scope:'Current user',level:'Mandatory',status:'OK'});
const rows=[row('ExtensionInstallAllowlist',[meta.id]),row('ExtensionInstallSources',[meta.source,meta.assetSource,meta.r2Source])];
const good={clicked:true,clickAfterProfileMs:1000,consentAtMs:4000,runtime:{id:meta.id,version:'1.0.0'},rows,sameProcessAndTabs:true,https:true,invocation:undefined};
test('qualifies only actual normal consent and verified runtime in original browser within prompt budget',()=>{
 assert.equal(directInstallQualified(good,meta),true);
 for(const patch of [{clicked:false},{clickAfterProfileMs:10001},{consentAtMs:10001},{consentAtMs:undefined},{runtime:{id:meta.id,version:'1.0.1'}},{rows:[]},{sameProcessAndTabs:false},{https:false},{invocation:{status:0}}]){
  assert.equal(directInstallQualified({...good,...patch},meta),false);
 }
});
