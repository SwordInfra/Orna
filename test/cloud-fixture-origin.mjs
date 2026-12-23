import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Rewrite only the disposable, already-minified acceptance payload.
export async function configureCloudFixtureOrigin(payload,origin){
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok((await readFile(join(payload,'installed-version.json'),'utf8')).length,'fixture payload required');
  for(const [name,suffix] of [['cloud-progress.mjs','/api/orna/v1/'],['account-client.mjs',''],['cloud-pdf-metadata.mjs','/api/orna/v1/pdf-metadata/'],['account-library-services.mjs','/api/orna/v1/reading-activity/sync'],['pdf-annotations.mjs','/api/orna/v1/annotations/']]){
    const path=join(payload,'src',name),source=await readFile(path,'utf8');
    const expected=JSON.stringify('https://swordlab.dev'+suffix);
    assert.equal(source.split(expected).length,2,'unique built API origin in '+name);
    await writeFile(path,source.replace(expected,JSON.stringify(origin+suffix)));
  }
}
