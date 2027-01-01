// Generates one resource folder for Copy Bundle Resources (blue folder reference).
import {build, transform} from 'esbuild';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(here,'../..');
// PDF.js eagerly resolves every child of /Pages even for its first/last
// page checks. In scanned books a flat tree often places each dictionary
// beside a different image, turning this into an almost complete download.
// Specialize only our bundled worker. Leave nested trees and recovery to
// PDF.js and fail the build on changes to the upstream insertion point.
async function buildWorker(vendor,out){
  const source=await readFile(join(vendor,'legacy/build/pdf.worker.mjs'),'utf8');
  const loop='      for (let last = kids.length - 1; last >= 0; last--) {';
  const start=source.indexOf('  async getPageDict(pageIndex) {');
  const end=source.indexOf('  async getAllPageDicts(',start);
  const index=source.indexOf(loop,start);
  if(start<0||index<start||index>=end||source.lastIndexOf(loop,end)!==index||
     !source.includes('pdfjsVersion = 6.5.438\n'))
    throw Error('Review the iOS PDF.js flat page tree optimization');
  const direct=`
      if (xref.stream instanceof ChunkedStream && currentNode === this.toplevelPagesDict &&
          count === kids.length && pagesRef instanceof Ref &&
          kids[pageIndex] instanceof Ref && !pageDictCache.has(kids[pageIndex])) {
        const ref = kids[pageIndex];
        const leaf = await xref.fetchAsync(ref);
        if (leaf instanceof Dict && isName(leaf.getRaw("Type"), "Page") &&
            !leaf.has("Kids") && leaf.getRaw("Parent") === pagesRef &&
            (!pageIndexCache.has(ref) || pageIndexCache.get(ref) === pageIndex)) {
          pageKidsCountCache.put(ref, 1);
          pageIndexCache.put(ref, pageIndex);
          return [leaf, ref];
        }
      }
`;
  const {code}=await transform(source.slice(0,index)+direct+source.slice(index),{minify:true,format:'esm'});
  const notice=source.slice(0,source.indexOf('*/')+2);
  await writeFile(join(out,'vendor/pdf.worker.mjs'),notice+'\n// Modified by Orna for lazy flat page lookup.\n'+code);
}
export async function buildReader(out) {
  const vendor=join(root,'node_modules/pdfjs-dist');
  await mkdir(join(out,'vendor'),{recursive:true});
  await Promise.all([
    ...['index.html','mobile.css'].map(name=>cp(join(here,name),join(out,name))),
    cp(join(root,'src/reader/view.css'),join(out,'reader/view.css')),
    ...['bookmark-scenes.webp','bookmark-fonts'].map(name=>cp(join(here,name),join(out,'assets',name),{recursive:true})),
    cp(join(root,'src/assets/activity-covers.webp'),join(out,'assets/activity-covers.webp')),
    cp(join(root,'src/assets/activity-landscape.webp'),join(out,'assets/activity-landscape.webp')),
    ...[32,128].map(size=>cp(join(root,'src/assets/icon-'+size+'.png'),join(out,'assets/icon-'+size+'.png'))),
    ...['cmaps','wasm','standard_fonts','iccs','LICENSE'].map(dir=>
      cp(join(vendor,dir),join(out,'vendor',dir),{recursive:true})),
    buildWorker(vendor,out),
    // Use the project's pinned PDF.js version with WebKit polyfills. A classic script
    // can bootstrap locally without relying on cross-scheme ES module navigation.
    build({entryPoints:[join(here,'entry.mjs')],bundle:true,platform:'browser',target:'safari17',
      format:'iife',outfile:join(out,'reader.js'),legalComments:'inline',
      logOverride:{'empty-import-meta':'silent'}}),
  ]);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  await buildReader(resolve(process.argv[2]||join(here,'../Generated/OrnaReader')));
