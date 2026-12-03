// Match only the browser root owning this unique disposable profile.
// The test directory is whitespace-free because ps renders argv as text.
export function findOwnedEdgePid(list,executable,profileDir){
 const pids=[];
 const token='--user-data-dir='+profileDir;
 for(const line of list.split(/\r?\n/)){
  const match=line.match(/^\s*(\d+)\s+(.+)$/);
  if(!match)continue;
  const command=match[2];
  if(!command.startsWith(executable+' '))continue;
  const args=command.slice(executable.length+1);
  if(!(' '+args+' ').includes(' '+token+' ')||/(?:^|\s)--type(?:=|\s|$)/.test(args))continue;
  pids.push(Number(match[1]));
 }
 if(pids.length>1)throw Error('Multiple browser roots for disposable data directory');
 return pids[0]??null;
}

// LaunchServices may return before or after the app starts. In particular,
// waiting for inherited stdio pipes to close can block on the app itself.
// Wait for the owned browser PID, not the launcher's completion.
export async function waitForDesktopPid({readPid,launcherState,timeout=45000,interval=250}){
 const deadline=Date.now()+timeout;
 do{
  const pid=await readPid();
  if(Number.isSafeInteger(pid)&&pid>0)return pid;
  const {exitCode,signalCode,error}=launcherState();
  if(error)throw error;
  if(exitCode!==null&&exitCode!==0)throw Error('LaunchServices launcher exited with code '+exitCode);
  if(signalCode)throw Error('LaunchServices launcher terminated with '+signalCode);
  const remaining=deadline-Date.now();
  if(remaining<=0)break;
  await new Promise(resolve=>setTimeout(resolve,Math.min(interval,remaining)));
 }while(Date.now()<deadline);
 throw Error('LaunchServices browser process timed out');
}

// Request an ephemeral loopback port for the isolated desktop test. The
// caller separately verifies the listener's PID before connecting to CDP.
export async function reserveLoopbackPort(){
 const {createServer}=await import('node:net');
 const server=createServer();
 await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',resolve);
 });
 const {port}=server.address();
 await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 return port;
}
