import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPublicKey, createHash } from 'node:crypto';
import {installReaderProbe} from './reader-probe.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';

test('test fixture has pinned ID, only runtime files and no source maps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orna-payload-'));
  try {
    const output = join(root, 'extension');
    execFileSync(process.execPath, ['scripts/build-extension-payload.mjs', output, '--upgrade-fixture']);
    assert.deepEqual((await readdir(output)).sort(), ['_locales', 'installed-version.json', 'manifest.json', 'src', 'vendor']);
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json')));
    const original = JSON.parse(await readFile('manifest.json'));
    assert.equal(manifest.version, original.version);
    assert.deepEqual(JSON.parse(await readFile(join(output, 'installed-version.json'))),{version:manifest.version});
    assert.equal(original.key, undefined, 'store builds must not use direct distribution ID');
    assert.ok(!manifest.permissions.includes('nativeMessaging'));
    assert.equal(manifest.externally_connectable,undefined);
    assert.equal(original.externally_connectable,undefined);
    assert.ok(!original.permissions.includes('nativeMessaging'), 'native host permission is retired');
    const key = Buffer.from(manifest.key, 'base64');
    assert.equal(createPublicKey({key, format:'der', type:'spki'}).asymmetricKeyType, 'rsa');
    const id = createHash('sha256').update(key).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c,16)));
    assert.equal(id, (await readFile('test/fixtures/upgrade/extension-id.txt', 'utf8')).trim());
    const paths = await readdir(output, { recursive: true });
    assert.ok(paths.every(p => !/\.(map|pem|p12|key|ts)$/.test(p)));
    assert.ok(paths.includes('src/background.js') && paths.includes('vendor/wasm/openjpeg.wasm'));
    assert.ok(paths.includes('src/_test-library-access.mjs'));
    const built = await readFile(join(output,'src/background.js'),'utf8');
    assert.ok(built.length < (await readFile('src/background.js','utf8')).length);
    assert.doesNotMatch(built, /sourceMappingURL/);
    execFileSync(process.execPath,['--input-type=module','--check'],{input:built});
    const fixtureOrigin='http://127.0.0.1:54321';
    await configureCloudFixtureOrigin(output,fixtureOrigin);
    // Chrome, Edge and upgrade acceptance instrument the packaged MIME
    // and cache boundaries without replaying either operation.
    await installReaderProbe(output);
    execFileSync(process.execPath,['--check',join(output,'src/reader/entry.mjs')]);
    for(const [name,suffix] of [['cloud-progress.mjs','/api/orna/v1/'],['account-client.mjs',''],['account-library-services.mjs','/api/orna/v1/reading-activity/sync']]){
      const client=await readFile(join(output,'src',name),'utf8');
      assert.ok(client.includes(JSON.stringify(fixtureOrigin+suffix)));
      assert.ok(!client.includes(JSON.stringify('https://swordlab.dev'+suffix)));
      execFileSync(process.execPath,['--input-type=module','--check'],{input:client});
    }
  } finally { await rm(root, {recursive:true, force:true}); }
});

test('production payload excludes fixture identity, marker and native update code',async()=>{
 const root=await mkdtemp(join(tmpdir(),'orna-production-payload-'));
 try{
  const output=join(root,'extension');
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',output]);
  const manifest=JSON.parse(await readFile(join(output,'manifest.json')));
  assert.equal(manifest.key,undefined);
  assert.equal(manifest.update_url,undefined);
  assert.equal(manifest.externally_connectable,undefined);
  assert.ok(!manifest.permissions.includes('nativeMessaging'));
  assert.deepEqual((await readdir(output)).sort(),['_locales','manifest.json','src','vendor']);
  const reader=await readFile(join(output,'src/reader/entry.mjs'),'utf8');
  const shelf=await readFile(join(output,'src/library.js'),'utf8');
  // Count distinct entry dependencies, including lazy imports. Shared locale
  // state must not fork between the initial view and optional UI.
  for(const code of [reader,shelf]){
    const modules=new Set([...code.matchAll(/(?:from|import\()\s*["']([^"']+\.m?js)["']/g)].map(m=>m[1]));
    assert.ok(modules.size<=10,[...modules].join(', '));
    assert.ok([...modules].some(path=>path.endsWith('/i18n.mjs')));
  }
  const html=await readFile(join(output,'src/reader/reader.html'),'utf8');
  const start=html.indexOf('<script type="module" async src="parser.mjs"></script>');
  assert.ok(start>=0&&start<html.indexOf('rel="stylesheet"'));
  assert.doesNotMatch(html,/modulepreload[^>]*vendor\/pdf\.mjs/,'let the parser start both modules together');
  assert.match(reader,/from\s*["']\.\/parser\.mjs["']/);
  assert.doesNotMatch(reader,/vendor\/pdf\.mjs/,'the entry shares the early parser module');
  const tools=await readFile(join(output,'src/reader/reading-tools.mjs'),'utf8');
  assert.match(reader,/import\("\.\/reading-tools\.mjs"\)/);
  assert.doesNotMatch(reader,/chat-compose/);
  assert.match(tools,/import\("\.\/chat-markdown\.mjs"\)/);
  assert.match(shelf,/import\("\.\/onboarding\.mjs"\)/);
  assert.doesNotMatch(shelf,/from\s*["'][^"']*vendor\/pdf\.mjs/);
  const paths=await readdir(output,{recursive:true});
  assert.ok(paths.every(p=>!/(native-update|installed-update|update-resume|extension-public-key|_test-library-access)/.test(p)));
 }finally{await rm(root,{recursive:true,force:true});}
});
