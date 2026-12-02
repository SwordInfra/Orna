import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';

test('production has one CRX release channel and no installer workflows',async()=>{
 const workflow=await readFile('.github/workflows/extension-release.yml','utf8');
 assert.match(workflow,/crx-publish:/);
 assert.match(workflow,/ORNA_CRX_RELEASE_ENABLED/);
 assert.doesNotMatch(workflow,/scripts\/extension-release\.mjs|build-extension-zip\.py|ORNA_UPDATE_SIGNING_KEY|\n  publish:|\n  package:/);
 for(const path of ['.github/workflows/macos-installer.yml','.github/workflows/windows-installer.yml'])await assert.rejects(access(path));
});
