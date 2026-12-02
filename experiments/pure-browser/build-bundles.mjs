// The test server owns only fresh test keys. This builds the normal release
// tree twice, from two real commits, then applies experiment-only metadata.
import {readFile,writeFile,readdir,mkdir,symlink} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const repo=resolve(here,'../..');
export const BASELINE='c4f895506618785cc0af32fae54aa8c8c91b6030'; // actual 0.0.53 release
export async function buildBundles(root,{origin,key,token}){
 const baseline=join(root,'baseline-source');
 await mkdir(baseline);
 execFileSync('bash',['-c','set -o pipefail; git archive "$1" | tar -x -C "$2"','archive',BASELINE,baseline],{cwd:repo,stdio:'inherit'});
 await symlink(join(repo,'node_modules'),join(baseline,'node_modules'),'dir');
 const signer=generateKeyPairSync('ed25519');
 const publicKey=signer.publicKey.export({type:'spki',format:'der'}).toString('base64');
 const versionOf=async dir=>JSON.parse(await readFile(join(dir,'manifest.json'),'utf8')).version;
 const from=await versionOf(baseline),to=await versionOf(repo);
 if(from!=='0.0.53'||from===to)throw Error('Actual older release required');
 const config='export default '+JSON.stringify({origin,identity:key,publicKey,from,to})+';\n';
 const extras=Object.fromEntries(await Promise.all(['files.mjs','package.mjs','full-page.mjs'].map(async name=>[name,await readFile(join(here,name))])));
 extras['fixture.html']=Buffer.from((await readFile(join(here,'fixture.html'),'utf8')).replace('page.mjs','full-page.mjs'));
 extras['fixture-config.mjs']=Buffer.from(config);
 extras['installation-token.txt']=Buffer.from(token);
 const build=async(dir,version)=>{
  const out=join(root,'build-'+version);
  execFileSync(process.execPath,[join(dir,'scripts/build-installer-payload.mjs'),out],{cwd:dir,stdio:'inherit'});
  const manifest=JSON.parse(await readFile(join(out,'manifest.json'),'utf8'));
  manifest.name='Orna — isolated browser update experiment';
  manifest.key=key;
  manifest.permissions=manifest.permissions.filter(p=>p!=='nativeMessaging');
  // No production credential or host access is needed. The synthetic test
  // API lives on loopback; public routes remain disabled in the test profile.
  manifest.host_permissions=['http://127.0.0.1/*','file:///*'];
  delete manifest.externally_connectable;
  await writeFile(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  const tree=new Map();
  async function walk(path=''){
   for(const entry of await readdir(join(out,path),{withFileTypes:true})){
    const rel=path?path+'/'+entry.name:entry.name;
    if(entry.isDirectory())await walk(rel);
    else if(entry.isFile())tree.set(rel,await readFile(join(out,rel)));
    else throw Error('Unexpected build entry');
   }
  }
  await walk();
  for(const [name,contents] of Object.entries(extras))tree.set(name,contents);
  const files=[...tree].map(([path,bytes])=>({path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')}));
  const metadata=JSON.stringify({version,files:files.map(({data,...entry})=>entry)});
  const envelope={metadata,signature:sign(null,Buffer.from(metadata),signer.privateKey).toString('base64'),files:files.map(({path,data})=>({path,data}))};
  return {tree,envelope,files:files.length,bytes:files.reduce((sum,file)=>sum+file.size,0)};
 };
 return {from,to,old:await build(baseline,from),next:await build(repo,to),extras,config};
}
