import assert from 'node:assert/strict';

// Only an exact native callback, ready event and live runtime qualify.
// Persist every attempt, including a throttled or failed round.
export async function verifyNativeSeries({versions,processId,verify,publish,request,ready,activate,retain,record,now=Date.now}){
 assert.equal(versions.length,6,'six fixture versions required for five upgrades');
 assert.equal(new Set(versions).size,6,'fixture versions must be distinct');
 const pid=processId();
 assert.ok(Number.isSafeInteger(pid)&&pid>0,'live browser required');
 const same=()=>assert.equal(processId(),pid,'browser process changed during continuous native upgrade');
 const rounds=[];
 assert.ok(await verify(versions[0]),'initial running version mismatch');
 let lastActivatedAt=null;
 for(let i=1;i<versions.length;i++){
  const from=versions[i-1],to=versions[i],startedAt=now();
  const r={round:i,from,to,pid,startedAt,status:'running',sincePreviousActivationMs:lastActivatedAt===null?null:startedAt-lastActivatedAt};
  try{
   same();
   assert.ok(await verify(from),'previous running version mismatch');
   await publish(to);same();
   r.requestedAt=now();
   r.nativeCheck=await request(to);
   same();
   assert.equal(r.nativeCheck?.status,'update_available','native check returned '+(r.nativeCheck?.status??'no result'));
   assert.equal(r.nativeCheck.details?.version??r.nativeCheck.version,to,'native check offered wrong version');
   r.readyVersion=await ready(to);
   same();
   assert.equal(r.readyVersion,to,'browser did not confirm target package ready');
   r.readyAt=now();
   await activate(to);same();
   assert.ok(await verify(to),'target running version mismatch');
   r.activatedAt=now();
   r.dataRetained=await retain();
   assert.equal(r.dataRetained,true,'reading data was not retained');
   same();
   r.status='passed';lastActivatedAt=r.activatedAt;
   rounds.push(r);
  }catch(e){
   r.status='failed';r.error=e.message;
   throw e;
  }finally{
   r.durationMs=now()-startedAt;
   await record(r);
  }
 }
 return rounds;
}
