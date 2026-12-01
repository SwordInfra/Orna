import test from 'node:test';
import assert from 'node:assert/strict';
import {createPriorityQueue} from '../src/priority-queue.mjs';
test('foreground work interrupts a cooperative background request and overtakes queued background jobs',async()=>{
 const q=createPriorityQueue(),order=[];
 let entered;
 const ready=new Promise(r=>entered=r);
 const background=q.run(async signal=>{
  order.push('background');entered();
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  order.push('background-aborted');
 },{background:true});
 await ready;
 const later=q.run(()=>order.push('later'),{background:true});
 const edit=q.run(()=>order.push('edit'));
 const foreground=q.run(()=>order.push('open'),{foreground:true});
 await Promise.all([background,later,edit,foreground]);
 assert.deepEqual(order,['background','background-aborted','edit','open','later']);
});
test('foreground operations cannot interrupt a pending durable mutation',async()=>{
 const q=createPriorityQueue();let release;const order=[];
 const edit=q.run(async()=>{order.push('edit');await new Promise(r=>release=r);order.push('commit');});
 const open=q.run(()=>order.push('open'),{foreground:true});await Promise.resolve();release();
 await Promise.all([edit,open]);assert.deepEqual(order,['edit','commit','open']);
});
