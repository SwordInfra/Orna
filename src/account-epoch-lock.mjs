// Shared by the credential owner and all account-library contexts. Acquire
// this lock before any owner lock; never hold it across a network request.
export const ACCOUNT_EPOCH_LOCK='orna-account-epoch';
export function withAccountEpochLock(locks,mode,run){
  if(typeof locks?.request!=='function')throw Error('Account epoch lock unavailable');
  return locks.request(ACCOUNT_EPOCH_LOCK,{mode},lock=>{
    if(!lock||lock.name!==ACCOUNT_EPOCH_LOCK||lock.mode!==mode)throw Error('Account epoch lock not held');
    return run();
  });
}
