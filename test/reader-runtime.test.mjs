import test from 'node:test';
import assert from 'node:assert/strict';
import {readerAccess,scopedReaderAllowed} from '../src/reader/runtime.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {openAccountLibrary,LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';

const credential={token:'a'.repeat(43),expiresAt:Date.now()+60000,user:{id:'reader'},scope:'device:reader'};
test('Reader works offline for guests and every account plan without any settings read',async()=>{
  for(const value of [undefined,credential,{...credential,expiresAt:0,refreshToken:'renewable'}]){
    const reads=[],storage={get:async key=>{reads.push(key);return {[ACCOUNT_KEY]:value};}};
    assert.equal(await scopedReaderAllowed(storage),true);
    assert.deepEqual(reads,[ACCOUNT_KEY]);
  }
});

test('an invalid or blocked account cannot fall through to guest access',async()=>{
  for(const value of [null,{}, {...credential,expiresAt:0},{...credential,user:null},{...credential,user:{id:1}},
    {...credential,activationRequired:true},{...credential,onlineLeaseBlocked:true}]){
    const raw={get:async()=>({[ACCOUNT_KEY]:value})};
    assert.equal(await scopedReaderAllowed(raw),false);
    assert.deepEqual(await readerAccess({storage:{local:raw}},{openLibrary:assert.fail}),{allowed:false});
  }
});

test('Reader uses the library session for guests, sign-in and a subsequent logout',async()=>{
  const data={[LIBRARY_LAYOUT_KEY]:{version:1}},raw={get:async()=>data};
  const grant=()=>readerAccess({storage:{local:raw}},{openLibrary:openAccountLibrary});
  const guest=await grant();
  assert.deepEqual(guest,{allowed:true,signedIn:false,accessId:(await openAccountLibrary(raw)).accessId});
  data[ACCOUNT_KEY]=credential;
  data[ACCOUNT_EPOCH_KEY]='sign-in';
  const account=await grant();
  assert.equal(account.allowed,true);
  assert.equal(account.signedIn,true);
  assert.notEqual(account.accessId,guest.accessId);
  delete data[ACCOUNT_KEY];
  data[ACCOUNT_EPOCH_KEY]='logout';
  const after=await grant();
  assert.equal(after.allowed,true);
  assert.notEqual(after.accessId,guest.accessId);
  assert.notEqual(after.accessId,account.accessId);
});

test('Reader rechecks activation while opening and releases the denied lease',async()=>{
  let account=credential,disposed=false;
  const raw={get:async()=>({[ACCOUNT_KEY]:account})};
  const openLibrary=async()=>{
    account={...account,activationRequired:true};
    return {accessId:'stale',assertActive:async()=>{},dispose(){disposed=true;}};
  };
  assert.deepEqual(await readerAccess({storage:{local:raw}},{openLibrary}),{allowed:false});
  assert.equal(disposed,true);
});
