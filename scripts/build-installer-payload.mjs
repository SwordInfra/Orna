import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey, createHash } from 'node:crypto';
import { transform } from 'esbuild';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2]) throw new Error('Usage: node scripts/build-installer-payload.mjs OUTPUT_DIRECTORY');
const output = resolve(process.argv[2]);
// Never overwrite an existing directory, including the source checkout.
await mkdir(output);
const key = (await readFile(join(root,'installer/macos/extension-public-key.txt'),'utf8')).trim();
const der = Buffer.from(key,'base64');
if (createPublicKey({key:der,format:'der',type:'spki'}).asymmetricKeyType !== 'rsa') throw new Error('Invalid public key');
const id = createHash('sha256').update(der).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
if (id !== (await readFile(join(root,'installer/macos/extension-id.txt'),'utf8')).trim()) throw new Error('Direct distribution ID mismatch');
const manifest = JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
if (manifest.key && manifest.key !== key) throw new Error('Unexpected manifest key');
await writeFile(join(output,'manifest.json'), JSON.stringify({...manifest,key,externally_connectable:{matches:['https://swordlab.dev/products/orna/download/*']},permissions:[...new Set([...manifest.permissions,'nativeMessaging'])],host_permissions:[...new Set([...manifest.host_permissions,'https://assets.swordlab.dev/*'])]},null,2)+'\n');
await writeFile(join(output,'installed-version.json'), JSON.stringify({version:manifest.version})+'\n');
async function copyRuntime(dir) {
  for (const entry of await readdir(join(root,dir),{withFileTypes:true})) {
    const path = join(dir,entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink: '+path);
    if (entry.name.startsWith('.') || /\.(map|pem|p12|pfx|key|ts)$/i.test(entry.name)) continue;
    if (entry.isDirectory()) { await mkdir(join(output,path)); await copyRuntime(path); }
    else if (entry.isFile()) {
      if (dir.startsWith('src') && /\.(m?js)$/.test(path)) {
        const source=await readFile(join(root,path),'utf8');
        const {code}=await transform(source,{loader:'js',minify:true,format:'esm',target:'chrome120',legalComments:'inline',sourcemap:false});
        await writeFile(join(output,path),code);
      } else await cp(join(root,path),join(output,path));
    } else throw new Error('Unexpected file type: '+path);
  }
}
for (const dir of ['src','vendor','_locales']) { await mkdir(join(output,dir)); await copyRuntime(dir); }
console.log('Built Orna installer payload',manifest.version,id,relative(process.cwd(),output));
