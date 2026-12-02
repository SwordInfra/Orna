// Decide from the incremental PR update, not the cumulative PR path filter.
// A missing comparison is deliberately fail-safe: run native acceptance.
import {execFileSync} from 'node:child_process';
import {readFileSync,appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function needsMacOS(paths){
 return paths.some(path=>path==='scripts/crx_package.py'||path==='scripts/build-installer-payload.mjs'||path==='scripts/crx-release.mjs'||
  path==='scripts/crx-macos-trigger.mjs'||path==='.github/workflows/crx-acceptance.yml'||
  (path.startsWith('test/crx-acceptance/')&&!/\.(?:md|test\.mjs)$/.test(path)&&!path.endsWith('_test.py')));
}
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)&&v!=='0'.repeat(40);
export function comparisonForEvent(name,event){
 if(name!=='pull_request')return null;
 const head=event.pull_request?.head?.sha,base=event.pull_request?.base?.sha;
 if(!sha(head))return null;
 if(event.action==='synchronize'){
  return sha(event.before)&&event.after===head?[event.before,head]:null;
 }
 return sha(base)?[base+'...'+head]:null;
}
export function shouldRunMacOS(name,event,diff){
 const comparison=comparisonForEvent(name,event);
 if(!comparison)return true;
 try{return needsMacOS(diff(comparison));}catch{return true;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
 const run=shouldRunMacOS(process.env.GITHUB_EVENT_NAME,event,refs=>{
  // Disable rename detection: deleting or renaming a relevant file counts.
  const output=execFileSync('git',['diff','--no-renames','--name-only','-z',...refs,'--'],{encoding:'utf8'});
  return output.split('\0').filter(Boolean);
 });
 console.log('Native macOS acceptance required for this change:',run);
 appendFileSync(process.env.GITHUB_OUTPUT,'macos='+String(run)+'\n');
}
