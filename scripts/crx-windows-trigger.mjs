import {execFileSync} from 'node:child_process';
import {readFileSync,appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {comparisonForEvent} from './crx-macos-trigger.mjs';

const shared=new Set(['scripts/crx_package.py','scripts/crx-release.mjs','scripts/build-extension-payload.mjs','scripts/crx-macos-trigger.mjs','scripts/crx-windows-trigger.mjs','.github/workflows/crx-windows-acceptance.yml','test/crx-acceptance/run.mjs','test/crx-acceptance/prepare.py','test/crx-acceptance/r2-fixture.mjs','test/crx-acceptance/policy-state.mjs','test/crx-acceptance/update-state.mjs','test/crx-acceptance/views.mjs','test/crx-acceptance/deadline.mjs','test/crx-acceptance/native-series.mjs']);
export function needsWindows(paths){
 return paths.some(path=>shared.has(path)||(path.startsWith('test/crx-windows/')&&!path.endsWith('.md')));
}
export function shouldRunWindows(name,event,diff){
 const comparison=comparisonForEvent(name,event);
 if(!comparison)return true;
 try{return needsWindows(diff(comparison));}catch{return true;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
 const run=shouldRunWindows(process.env.GITHUB_EVENT_NAME,event,refs=>execFileSync('git',['diff','--no-renames','--name-only','-z',...refs,'--'],{encoding:'utf8'}).split('\0').filter(Boolean));
 appendFileSync(process.env.GITHUB_OUTPUT,'windows='+String(run)+'\n');
 console.log('Native Windows acceptance required for this change:',run);
}
