// Development-only Safari WebExtension directory. Production release and
// Chromium's stable extension ID are deliberately unaffected.
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length!==3)throw new Error('Usage: node scripts/build-safari-payload.mjs OUTPUT_DIRECTORY');
const output=resolve(process.argv[2]);
// As with the Chromium build, never overwrite any existing directory.
await mkdir(output);
const manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
delete manifest.minimum_chrome_version;
delete manifest.key;
const unsupported=new Set(['idle','offscreen','identity','nativeMessaging']);
manifest.permissions=[...new Set([...manifest.permissions.filter(p=>!unsupported.has(p)),'scripting'])];
manifest.host_permissions=manifest.host_permissions.filter(p=>!p.startsWith('file:'));
manifest.optional_permissions=(manifest.optional_permissions||[]).filter(p=>!unsupported.has(p));
await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
for(const dir of ['src','vendor','_locales']){
  await cp(join(root,dir),join(output,dir),{recursive:true,filter:path=>!basename(path).startsWith('.')&&!/\.(map|pem|p12|pfx|key|ts)$/i.test(path)});
}
console.log('Built experimental Safari payload',manifest.version,output);
