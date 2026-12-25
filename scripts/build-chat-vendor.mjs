// Regenerate from the lockfile after npm ci. Run with --check for a byte comparison.
import { build, transform } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(root,'vendor/chat');
const check=process.argv.includes('--check');
const sources=new Set();
if(!check)await mkdir(output,{recursive:true});

async function emit(filename,contents){
  const dest=join(output,filename);
  if(check){
    if((await readFile(dest,'utf8'))!==contents)throw Error('Outdated chat vendor file: '+filename);
  }else await writeFile(dest,contents);
}

async function bundle(name,contents){
  const result=await build({
    absWorkingDir:root,stdin:{contents,resolveDir:root},
    platform:'browser',format:'esm',target:'chrome120',
    bundle:true,minify:true,supported:{'template-literal':false},charset:'utf8',legalComments:'inline',
    write:false,metafile:true
  });
  for(const input of Object.keys(result.metafile.inputs)){
    if(input==='<stdin>')continue;
    const path=input.match(/^((?:node_modules\/[^/]+\/)*node_modules\/[^/]+)\//);
    if(!path)throw Error('Unexpected package input: '+input);
    sources.add(path[1]);
  }
  await emit(name+'.mjs',result.outputFiles[0].text);
}

await bundle('markdown',"export {default} from 'markdown-it'");
await bundle('math',"export {default} from 'temml'");
const languages=[
  'javascript','typescript','python','go','bash','shell','c','cpp','rust',
  'java','sql','json','yaml','xml','css','markdown','diff'
];
await bundle('highlight',[
  "import hljs from 'highlight.js/lib/core'",
  ...languages.map(name=>"import "+name+" from 'highlight.js/lib/languages/"+name+"'"),
  ...languages.map(name=>"hljs.registerLanguage('"+name+"',"+name+")"),
  'export default hljs'
].join(';\n'));

// Use system math fonts. The optional Temml.woff2 includes a non-commercial notice.
const css=(await readFile(join(root,'node_modules/temml/dist/Temml-Local.css'),'utf8'))
  .replace(/@font-face\s*\{[^}]*\}/g,'')
  .replace(/(?:math \.mathscr|mo\.tml-prime)\s*\{[^}]*\}/g,'')
  .replace(/\bbody\s*\{/g,'.chat-answer {');
const styles=await transform(css,{loader:'css',minify:true,target:'chrome120'});
if(/@font-face|\.woff|@import/.test(styles.code))throw Error('Expected only local system fonts');
await emit('math.css',styles.code);

// Include notices for all libraries actually bundled, including nested dependencies.
const notices=[];
for(const source of [...sources].sort()){
  const dir=join(root,source);
  const pkg=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
  const file=({'uc.micro':'LICENSE.txt','punycode.js':'LICENSE-MIT.txt'})[pkg.name]||'LICENSE';
  const license=(await readFile(join(dir,file),'utf8')).replace(/[ \t]+$/gm,'').trim();
  notices.push(pkg.name+' '+pkg.version+' ('+pkg.license+')\n\n'+license);
}
await emit('LICENSES.txt',notices.join('\n\n--------------------\n\n')+'\n');
