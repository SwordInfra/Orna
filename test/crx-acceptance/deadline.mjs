import {setTimeout as sleep} from 'node:timers/promises';
class DeadlineError extends Error {}
export async function within(operation,ms,label){
 let timer;
 try{
  return await Promise.race([
   Promise.resolve().then(operation),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(new DeadlineError(label+' timed out after '+ms+' ms')),ms);})
  ]);
 }finally{clearTimeout(timer);}
}
export async function pollUntil(probe,ms,label,interval=1000){
 const end=Date.now()+ms;let last;
 do{
  try{
   const value=await within(probe,Math.max(1,end-Date.now()),label);
   if(value)return value;
  }catch(error){
   // A stuck probe may still have pending browser work; never start another.
   if(error instanceof DeadlineError)throw error;
   last=error;
  }
  const remaining=end-Date.now();
  if(remaining<=0)break;
  await sleep(Math.min(interval,remaining));
 }while(Date.now()<end);
 throw new DeadlineError(label+' timed out'+(last?': '+last.message:''));
}
