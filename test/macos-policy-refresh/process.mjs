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
