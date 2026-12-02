// Development-only Safari WebExtension directory. Production release and
// Chromium's stable extension ID are deliberately unaffected.
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,basename} from 'node:path';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length!==3)throw new Error('Usage: node scripts/build-safari-payload.mjs OUTPUT_DIRECTORY');
const output=resolve(process.argv[2]);
// As with the Chromium build, never overwrite any existing directory.
await mkdir(output);
const manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
delete manifest.minimum_chrome_version;
delete manifest.key;
// Safari supports MV3 nonpersistent background documents with DOM access.
manifest.background={page:"src/browser/safari-background.html",persistent:false};
const unsupported=new Set(['idle','offscreen','identity','nativeMessaging']);
manifest.permissions=[...new Set([...manifest.permissions.filter(p=>!unsupported.has(p)),'scripting'])];
// Retain the common installation-time file permission for real Safari testing.
// A declaration alone does not establish that Safari grants access.
manifest.optional_permissions=(manifest.optional_permissions||[]).filter(p=>!unsupported.has(p)&&p!=='activeTab');
manifest.permissions.push('activeTab');
await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
for(const dir of ['src','vendor','_locales']){
  await cp(join(root,dir),join(output,dir),{recursive:true,filter:path=>!basename(path).startsWith('.')&&!/\.(map|pem|p12|pfx|key|ts)$/i.test(path)});
}
await build({entryPoints:[join(root,'src/browser/safari-content.mjs')],outfile:join(output,'src/browser/safari-content.bundle.js'),bundle:true,format:'iife',target:'safari18.4',legalComments:'inline'});
console.log('Built experimental Safari payload',manifest.version,output);
