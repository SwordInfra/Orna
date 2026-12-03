import {accountCoverKey} from './account-library-storage.mjs';
import * as rawCache from './cover-cache.mjs';

export function createScopedCoverCache(lease,cache=rawCache){
  const key=id=>{
    if(typeof id!=='string'||!id)throw Error('Invalid cover key');
    return accountCoverKey(lease.owner,id);
  };
  const guarded=fn=>async(...args)=>{
    await lease.assertActive();
    const result=await fn(...args);
    await lease.assertActive();
    return result;
  };
  return {
    getCoverBlob:guarded(id=>cache.getCoverBlob(key(id))),
    putCover:guarded((id,blob)=>cache.putCover(key(id),blob)),
    removeCover:guarded(id=>cache.removeCover(key(id)))
  };
}
