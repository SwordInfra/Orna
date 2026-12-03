import test from 'node:test';
import assert from 'node:assert/strict';
import {findOwnedEdgePid} from './process.mjs';
const exe='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const dir='/private/var/folders/runner/orna/browser';
test('selects only the browser root owning the exact disposable directory',()=>{
 const rows=[
  '1 '+exe+' --no-first-run',
  '2 '+exe+' --user-data-dir='+dir+'-other',
  '3 '+exe+' --type=renderer --user-data-dir='+dir,
  '4 '+exe+' Helper --user-data-dir='+dir+' --type=gpu-process',
  '  42 '+exe+' --user-data-dir='+dir+' --remote-debugging-port=0 about:blank'
 ];
 assert.equal(findOwnedEdgePid(rows.join('\n'),exe,dir),42);
 assert.equal(findOwnedEdgePid(rows.slice(0,4).join('\n'),exe,dir),null);
 assert.throws(()=>findOwnedEdgePid([rows[4],rows[4].replace('42','43')].join('\n'),exe,dir),/Multiple/);
});

test('desktop readiness depends on the actual browser and not launcher completion',async()=>{
 const {waitForDesktopPid}=await import('./process.mjs');
 let calls=0;
 const pid=await waitForDesktopPid({
  readPid:()=>++calls>=3?42:null,
  launcherState:()=>({exitCode:null,signalCode:null}),
  timeout:1000,interval:1
 });
 assert.equal(pid,42);
 assert.equal(calls,3);
});
test('desktop readiness reports a launcher failure and never claims a missing browser is ready',async()=>{
 const {waitForDesktopPid}=await import('./process.mjs');
 await assert.rejects(waitForDesktopPid({
  readPid:()=>null,launcherState:()=>({exitCode:1,signalCode:null}),
  timeout:1000,interval:1
 }),/launcher exited with code 1/);
 await assert.rejects(waitForDesktopPid({
  readPid:()=>null,launcherState:()=>({exitCode:0,signalCode:null}),
  timeout:15,interval:1
 }),/LaunchServices browser process timed out/);
});

test('desktop diagnostic port is allocated on loopback and accepts a new listener',async()=>{
 const {reserveLoopbackPort}=await import('./process.mjs');
 const {createServer}=await import('node:net');
 const port=await reserveLoopbackPort();
 assert.ok(Number.isInteger(port)&&port>0&&port<65536);
 const server=createServer();
 try{
  await new Promise((resolve,reject)=>{
   server.once('error',reject);server.listen(port,'127.0.0.1',resolve);
  });
  assert.equal(server.address().address,'127.0.0.1');
 }finally{if(server.listening)await new Promise(resolve=>server.close(resolve));}
});
