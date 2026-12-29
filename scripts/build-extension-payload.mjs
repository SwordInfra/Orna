import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey, createHash } from 'node:crypto';
import { build, transform } from 'esbuild';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2]) throw new Error('Usage: node scripts/build-extension-payload.mjs OUTPUT_DIRECTORY');
const output = resolve(process.argv[2]);
const fixture=process.argv[3]==='--upgrade-fixture';
if(process.argv.length>4 || (process.argv[3]&&!fixture))throw Error('Unexpected arguments');
// Never overwrite an existing directory, including the source checkout.
await mkdir(output);
const manifest = JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
if(fixture){
  // Disposable unpacked browser acceptance uses the historical test identity,
  // never the production CRX signing key or a native messaging permission.
  const key=(await readFile(join(root,'test/fixtures/upgrade/extension-public-key.txt'),'utf8')).trim();
  const der=Buffer.from(key,'base64');
  if(createPublicKey({key:der,format:'der',type:'spki'}).asymmetricKeyType!=='rsa')throw Error('Invalid fixture public key');
  const id=createHash('sha256').update(der).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
  if(id!==(await readFile(join(root,'test/fixtures/upgrade/extension-id.txt'),'utf8')).trim())throw Error('Fixture ID mismatch');
  manifest.key=key;
  await writeFile(join(output,'installed-version.json'),JSON.stringify({version:manifest.version})+'\n');
}
await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const options={minify:true,format:'esm',target:'chrome120',legalComments:'inline',sourcemap:false};
// Collapse the deep startup and locale graphs. Keep singletons shared with other
// page scripts, optional UI lazy, and PDF.js in its original vendor module.
const entries=new Set(['src/library.js','src/reader/entry.mjs','src/i18n.mjs',
  'src/reader/reading-tools.mjs','src/reader/mime.mjs','src/reader/pdf-cache.mjs'].map(path=>resolve(root,path)));
async function compile(path){
  const file=resolve(root,path);
  if(!entries.has(file))return (await transform(await readFile(file,'utf8'),options)).code;
  // Resolve external paths against the original tree, mirrored in the payload.
  const result=await build({...options,absWorkingDir:root,entryPoints:[file],bundle:true,
    write:false,outfile:file,external:['./vendor/*','./src/core.mjs',
      ...(path==='src/reader/entry.mjs'?[]:['./src/account-client.mjs']),
      './src/reader/parser.mjs','./src/reader/reading-tools.mjs','./src/reader/chat-client.mjs',
      './src/theme.mjs','./src/i18n.mjs','./src/onboarding.mjs','./src/reader/chat-markdown.mjs',
      './src/reader/colors.mjs','./src/reader/mime.mjs','./src/reader/pdf-cache.mjs']});
  return result.outputFiles[0].contents;
}
async function copyRuntime(dir) {
  for (const entry of await readdir(join(root,dir),{withFileTypes:true})) {
    const path = join(dir,entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink: '+path);
    if (entry.name.startsWith('.') || /\.(map|pem|p12|pfx|key|ts)$/i.test(entry.name)) continue;
    if (entry.isDirectory()) { await mkdir(join(output,path)); await copyRuntime(path); }
    else if (entry.isFile()) {
      if (dir.startsWith('src') && /\.(m?js)$/.test(path)) {
        await writeFile(join(output,path),await compile(path));
      } else await cp(join(root,path),join(output,path));
    } else throw new Error('Unexpected file type: '+path);
  }
}
for (const dir of ['src','vendor','_locales']) { await mkdir(join(output,dir)); await copyRuntime(dir); }
if(fixture)await cp(join(root,'test/browser-library-access.mjs'),join(output,'src/_test-library-access.mjs'));
console.log('Built Orna extension payload',manifest.version,relative(process.cwd(),output));
