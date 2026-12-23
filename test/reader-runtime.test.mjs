import test from 'node:test';
import assert from 'node:assert/strict';
import {scopedReaderAllowed} from '../src/reader/runtime.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {CLOUD_KEY} from '../src/cloud-progress.mjs';

test('guest, expired non-renewable and blocked credentials never read cloud settings',async()=>{
 const token='a'.repeat(43),credential={token,expiresAt:Date.now()+60000,user:{id:'reader'},scope:'device:reader'};
 for(const value of [undefined,{...credential,expiresAt:0},{...credential,user:null},{...credential,activationRequired:true},{...credential,onlineLeaseBlocked:true}]){
  const reads=[],storage={get:async keys=>{
   reads.push(...(Array.isArray(keys)?keys:[keys]));
   return {[ACCOUNT_KEY]:value};
  }};
  assert.equal(await scopedReaderAllowed(storage,'chrome'),false);
  assert.deepEqual(reads,[ACCOUNT_KEY]);
 }
});
test('eligible Reader requires the current account and credential scope, including after a settings read',async()=>{
 const c={token:'a'.repeat(43),expiresAt:Date.now()+60000,user:{id:'reader'},scope:'device:reader'};
 const policy={userId:'reader',settingsScope:c.scope,readerPolicy:{enabled:true,validUntil:Date.now()+60000}};
 let value=c,config=policy,rotate=false;
 const storage={get:async keys=>{
  if(keys===ACCOUNT_KEY)return {[ACCOUNT_KEY]:value};
  if(keys===CLOUD_KEY){if(rotate)value={...c,scope:'device:other'};return {[CLOUD_KEY]:config};}
  return {[ACCOUNT_KEY]:value,[CLOUD_KEY]:config};
 }};
 assert.equal(await scopedReaderAllowed(storage,'edge'),true);
 config={...policy,settingsScope:'device:other'};
 assert.equal(await scopedReaderAllowed(storage,'edge'),false);
 config=policy;rotate=true;
 assert.equal(await scopedReaderAllowed(storage,'edge'),false);
});

test('Chrome uses Reader for a valid account without fetching plan or preference, even offline',async()=>{
 const c={token:'a'.repeat(43),expiresAt:Date.now()+60000,user:{id:'free'},scope:'device:free'};
 const reads=[],storage={get:async key=>{
  reads.push(key);assert.equal(key,ACCOUNT_KEY);return {[ACCOUNT_KEY]:c};
 }};
 assert.equal(await scopedReaderAllowed(storage,'chrome'),true);
 assert.deepEqual(reads,[ACCOUNT_KEY]);
});
