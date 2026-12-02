import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {windowsPolicy} from './policy.mjs';
const ps=(file,args)=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve('test/crx-windows',file),...args],{encoding:'utf8',timeout:25000}).trim();
export function executable(kind){
 const relative=kind==='edge'?'Microsoft/Edge/Application/msedge.exe':'Google/Chrome/Application/chrome.exe';
 const paths=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean).map(p=>join(p,relative));
 const path=paths.find(existsSync);
 if(!path)throw Error('Branded browser missing: '+kind);
 return path;
}
export async function applyPolicy(meta,evidence){
 const file=join(evidence,'windows-policy.json');
 await writeFile(file,JSON.stringify(windowsPolicy(meta)));
 ps('policy.ps1',['apply',file,evidence]);
}
export function removePolicy(evidence){
 if(existsSync(join(evidence,'registry-created.json')))ps('policy.ps1',['remove',join(evidence,'windows-policy.json'),evidence]);
}
export function consent(pid,title,evidence){return ps('consent.ps1',[String(pid),title,evidence]);}
