// Only the current worker controller can issue a cover lease. The
// offscreen document presents the original access ID, never a raw owner.
export async function validateCoverJob(lease,records,message){
  if(message.accessId!==lease.accessId)throw Error('Account library scope changed');
  await lease.assertActive();
  if(message.type==='render-cover'){
    const saved=await records.get(message.book?.id);
    if(!saved?.tracked||saved.url!==message.book?.url||saved.kind!==message.book?.kind)throw Error('Record unavailable');
  }else if(!['remove-cover','check'].includes(message.type))throw Error('Invalid cover operation');
  await lease.assertActive();
  return {ok:true,scoped:true,owner:lease.owner,accessId:lease.accessId};
}
