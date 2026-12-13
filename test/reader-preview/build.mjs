import {mkdir,cp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
const output=process.argv[2];
if(!output)throw Error('Usage: node test/reader-preview/build.mjs OUTPUT');
const out=resolve(output);
await mkdir(out);
await mkdir(join(out,'src'));
await mkdir(join(out,'src/assets'));
await cp('src/assets/icon-32.png',join(out,'src/assets/icon-32.png'));
await cp('src/reader',join(out,'src/reader'),{recursive:true});
await cp('vendor',join(out,'vendor'),{recursive:true});
await cp('test/reader-preview/reader.html',join(out,'src/reader/reader.html'));
await cp('test/reader-preview/preview-entry.mjs',join(out,'src/reader/preview-entry.mjs'));
await writeFile(join(out,'manifest.json'),JSON.stringify({
  manifest_version:3,name:'Orna Reader — Preview',description:'Isolated PDF reading preview; no account, records or cloud access.',
  version:'0.1.0',minimum_chrome_version:'151',permissions:['storage'],
  icons:{32:'src/assets/icon-32.png'},
  mime_types_handler:{'application/pdf':{handler_url:'src/reader/reader.html',can_embed:false,enabled:true}},
  content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"}
},null,2)+'\n');
console.log('Built independent unpacked preview',out);
