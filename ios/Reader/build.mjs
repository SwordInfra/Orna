// Generates one resource folder for Copy Bundle Resources (blue folder reference).
import {build} from 'esbuild';
import {cp, mkdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(here,'../..');
export async function buildReader(out) {
  const vendor=join(root,'node_modules/pdfjs-dist');
  await mkdir(join(out,'vendor'),{recursive:true});
  await Promise.all([
    ...['index.html','mobile.css'].map(name=>cp(join(here,name),join(out,name))),
    cp(join(root,'src/reader/view.css'),join(out,'reader/view.css')),
    cp(join(root,'src/assets/activity-landscape.webp'),join(out,'assets/activity-landscape.webp')),
    ...[32,128].map(size=>cp(join(root,'src/assets/icon-'+size+'.png'),join(out,'assets/icon-'+size+'.png'))),
    ...['cmaps','wasm','standard_fonts','iccs','LICENSE'].map(dir=>
      cp(join(vendor,dir),join(out,'vendor',dir),{recursive:true})),
    cp(join(vendor,'legacy/build/pdf.worker.min.mjs'),join(out,'vendor/pdf.worker.mjs')),
    // Use the project's pinned PDF.js version with WebKit polyfills. A classic script
    // can bootstrap locally without relying on cross-scheme ES module navigation.
    build({entryPoints:[join(here,'entry.mjs')],bundle:true,platform:'browser',target:'safari17',
      format:'iife',outfile:join(out,'reader.js'),legalComments:'inline',
      logOverride:{'empty-import-meta':'silent'}}),
  ]);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  await buildReader(resolve(process.argv[2]||join(here,'../Generated/OrnaReader')));
