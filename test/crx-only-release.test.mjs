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

test('retired native code and packaging are absent from the runtime and repository',async()=>{
 for(const path of ['installer','src/native-update.mjs','src/native-update-ui.mjs','src/installed-update.mjs','src/update-resume.mjs','scripts/build-installer-payload.mjs','scripts/windows-release.mjs','scripts/sign-update.mjs','scripts/extension-release.mjs'])await assert.rejects(access(path));
 const background=await readFile('src/background.js','utf8');
 assert.doesNotMatch(background,/orna-native-update|orna-installed-update|sendNativeMessage|nativeMessaging/);
});

test('user guidance does not instruct users to load unpacked or update files manually',async()=>{
 for(const path of ['README.md','docs/architecture.md','src/library.html','src/i18n-en.mjs']){
  const content=await readFile(path,'utf8');
  assert.doesNotMatch(content,/Load unpacked|覆盖原目录|unpacked updates|upgrading the unpacked extension|overwrite in the same directory/i,path);
 }
});
