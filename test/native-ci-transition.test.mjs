import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('native CI is scoped to native source changes or explicit dispatch, not plugin version bumps',()=>{
  const yaml=read('.github/workflows/macos-installer.yml');
  const triggers=yaml.split('\npermissions:')[0];
  assert.match(triggers,/pull_request:\n    paths:\n/);
  assert.match(triggers,/push:\n    branches: \[main\]\n    paths:\n/);
  assert.match(triggers,/workflow_dispatch:/);
  assert.doesNotMatch(triggers,/'manifest\.json'|'package\*\.json'|'src\/\*\*'|'test\/\*\*'|'scripts\/build-installer-payload\.mjs'/);
  assert.match(triggers,/'installer\/macos\/\*\*'/);
  assert.match(yaml,/preflight:\n    runs-on: ubuntu-latest/);
  assert.match(yaml,/publish:[\s\S]*?runs-on: ubuntu-latest/);
  assert.equal([...yaml.matchAll(/runs-on: macos-15/g)].length,1);
});
test('new DMG contains native app only and uses independent version',()=>{
  const build=read('installer/macos/scripts/build-macos.sh');
  assert.match(build,/VERSION=\$\(cat "\$ROOT\/version\.txt"\)/);
  assert.doesNotMatch(build,/PAYLOAD|manifest\.json|Contents\/Resources\/Extension"/);
  assert.match(build,/ExtensionPublicKey\.txt/);
  assert.match(read('scripts/release-version.mjs'),/installer\/macos\/version\.txt/);
  assert.doesNotMatch(read('scripts/release-version.mjs'),/manifest\.json/);
  assert.match(read('installer/macos/version.txt').trim(),/^\d+\.\d+\.\d+$/);
});

test('native installer compile flags are safe for macOS Bash 3.2 in release and preview builds', async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {execFileSync}=await import('node:child_process');
  const dir=await mkdtemp(join(tmpdir(),'orna-native-flags-'));
  try{
    await writeFile(join(dir,'xcrun'),'#!/bin/sh\nif [ "$1" = "--sdk" ]; then echo /mock/sdk; else printf "%s\\n" "$@"; fi\n',{mode:0o755});
    const compile=mode=>execFileSync('bash',['installer/macos/scripts/compile-installer.sh','arm64',join(dir,'installer')],{
      encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,RELEASE_BUILD:mode}
    }).trim().split('\n');
    const release=compile('1'),preview=compile('0');
    assert.deepEqual(release.slice(0,6),['swiftc','-O','-target','arm64-apple-macosx12.0','-sdk','/mock/sdk']);
    assert.deepEqual(preview.slice(0,8),['swiftc','-O','-D','ORNA_PREVIEW','-target','arm64-apple-macosx12.0','-sdk','/mock/sdk']);
    assert.deepEqual(preview.slice(8),release.slice(6));
    assert.ok(!release.includes('ORNA_PREVIEW'));
    assert.match(read('installer/macos/scripts/build-macos.sh'),/compile-installer\.sh/);
    assert.doesNotMatch(read('installer/macos/scripts/build-macos.sh'),/PREVIEW\[@\]/);
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('both native windows compile the same full-height action button instead of fixed AppKit bezels',()=>{
  const manager=read('installer/macos/Sources/main.swift');
  const installer=read('installer/macos/Sources/Installer/main.swift');
  const setup=read('installer/macos/Sources/SetupWindow.swift');
  assert.match(manager,/let action = OrnaActionButton\(/);
  assert.match(installer,/let primary = OrnaActionButton\(/);
  assert.match(setup,/let button = OrnaActionButton\(/);
  assert.doesNotMatch(manager,/action\.bezelStyle\s*=/);
  assert.doesNotMatch(installer,/primary\.bezelStyle\s*=/);
  for(const path of ['installer/macos/scripts/build-macos.sh','installer/macos/scripts/compile-installer.sh']){
    assert.match(read(path),/Sources\/OrnaActionButton\.swift/);
  }
  assert.match(manager,/action\.verifyRenderedHeight\(/);
  assert.match(installer,/primary\.verifyRenderedHeight\(/);
});

test('uninstall shares the custom action renderer rather than the native image/title layout',()=>{
  const manager=read('installer/macos/Sources/main.swift');
  const button=read('installer/macos/Sources/OrnaActionButton.swift');
  assert.match(manager,/let uninstallButton = OrnaActionButton\(title: "Uninstall…", style: \.destructive\)/);
  assert.doesNotMatch(manager,/class DangerButton|uninstallButton\.image\s*=|uninstallButton\.imagePosition\s*=/);
  assert.match(button,/case \.destructive:/);
  assert.match(button,/trashIconSize: CGFloat = 12/);
  assert.match(manager,/uninstallButton\.verifyDestructiveRendering\(/);
});

test('destructive button uses a solid red surface and white label and icon',()=>{
  const button=read('installer/macos/Sources/OrnaActionButton.swift');
  assert.match(button,/case \.destructive:\s*let fill = pressed \? pressedDanger : dangerFill[\s\S]*?textColor = isEnabled \? \.white :/);
  assert.match(button,/if style == \.secondary \{/);
  assert.match(button,/red: 255, green: 255, blue: 255/);
  assert.match(button,/let redPixels = /);
});

test('button pixel verification renders into an explicit offscreen sRGB context before sampling',()=>{
  const button=read('installer/macos/Sources/OrnaActionButton.swift');
  const verification=button.slice(button.indexOf('func verifyDestructiveRendering()'),button.indexOf('/// Optional CI evidence'));
  assert.match(button,/private func renderForVerification\(/);
  assert.match(button,/CGColorSpace\(name: CGColorSpace\.sRGB\)/);
  assert.match(button,/NSGraphicsContext\(cgContext: context, flipped: isFlipped\)/);
  assert.equal((verification.match(/renderForVerification\(appearance: name\)/g)||[]).length,2);
  assert.doesNotMatch(verification,/cacheDisplay\(|bitmapImageRepForCachingDisplay\(/);
});

test('button verification reads explicit RGBA bytes without AppKit color conversion',()=>{
  const button=read('installer/macos/Sources/OrnaActionButton.swift');
  const verification=button.slice(button.indexOf('private struct VerificationBitmap'),button.indexOf('/// Optional CI evidence'));
  assert.match(button,/CGBitmapInfo\.byteOrder32Big\.rawValue/);
  assert.match(button,/Data\(bytes: data, count: context\.bytesPerRow \* height\)/);
  assert.match(verification,/let offset = y \* bytesPerRow \+ x \* 4/);
  assert.match(verification,/red: 117, green: 65, blue: 187/);
  assert.match(verification,/red: 166, green: 28, blue: 47/);
  assert.match(verification,/red: 255, green: 255, blue: 255/);
  assert.doesNotMatch(verification,/colorAt\(|usingColorSpace\(/);
});

test('multi-browser setup is driven by independently detected status rather than a global Done marker',()=>{
  const core=read('installer/macos/Sources/BrowserSetupState.swift');
  const setup=read('installer/macos/Sources/SetupWindow.swift');
  const install=read('installer/macos/Sources/Installer/main.swift');
  const manager=read('installer/macos/Sources/main.swift');
  assert.match(core,/extensions.*ui.*developer_mode/);
  assert.match(core,/Secure Preferences/);
  assert.match(core,/NativeActivation\.reports/);
  assert.match(setup,/selected: Set<InstallerBrowser>/);
  assert.match(setup,/allSelectedReady/);
  assert.match(setup,/Set up later/);
  assert.doesNotMatch(setup,/completeBrowserSetup|withTitle: "Done"/);
  assert.doesNotMatch(install,/primary\.title = .*"Continue"/);
  assert.doesNotMatch(manager,/needsBrowserSetup\(/);
  assert.match(manager,/setup\.actionTitle/);
});

test('manual drag step prominently identifies a real folder and the browser destination',()=>{
  const setup=read('installer/macos/Sources/SetupWindow.swift');
  assert.match(setup,/Drag & drop to install/);
  assert.match(setup,/final class ExtensionDropIllustration/);
  for(const browser of ['chrome','edge']){
    const svg=read('installer/macos/assets/setup/drag-'+browser+'.svg');
    assert.match(svg,/Drop here/);
    assert.match(svg,/stroke-dasharray/);
  }
  assert.match(setup,/setupImage\("drag-folder"\)/);
  assert.match(setup,/setupImage\("drag-" \+ setupBrowserID/);
  assert.match(setup,/NSDraggingItem\(pasteboardWriter: folder as NSURL\)/);
  assert.match(setup,/Waiting for you to drop the folder/);
  assert.match(setup,/Can.t drag\? Install using Load unpacked/);
  assert.match(setup,/if fallbackExpanded/);
  assert.match(setup,/autoOpenDragStep\(/);
  assert.match(setup,/autoOpenedDragKey != key/);
  assert.match(setup,/window\.isFloatingPanel = true/);
  assert.match(setup,/NSScrollView/);
});

test('background native messaging and setup dismissal cannot implicitly open Orna manager',()=>{
  const host=read('installer/macos/Sources/NativeActivation.swift');
  const build=read('installer/macos/scripts/build-macos.sh');
  const setup=read('installer/macos/Sources/SetupWindow.swift');
  const installer=read('installer/macos/Sources/Installer/main.swift');
  const helper=read('installer/macos/Sources/NativeHost/main.swift');
  assert.match(host,/Contents\/Helpers\/OrnaNativeHost/);
  assert.match(build,/Sources\/NativeHost\/main.swift/);
  assert.doesNotMatch(helper,/import AppKit|NSApplication|NSWorkspace/);
  const updater=read('installer/macos/Sources/NativeUpdate.swift');
  assert.match(helper,/NativeUpdateHost.run\(application: application\)/);
  assert.match(updater,/NativeActivation.receive\(body\)/);
  assert.doesNotMatch(updater,/import AppKit|NSApplication|NSWorkspace/);
  assert.match(installer,/onDismiss:.*terminate/s);
  assert.match(installer,/guard !busy, setup\?\.window.isVisible != true/);
  const dismissal=setup.slice(setup.indexOf('func windowWillClose('),setup.indexOf('#if ORNA_PREVIEW',setup.indexOf('func windowWillClose(')));
  assert.match(dismissal,/onDismiss\(\)/);
  assert.doesNotMatch(dismissal,/onLater\(\)|onDone\(\)/);
});

test('both installers embed the same illustrated developer mode and drag guides',()=>{
  const mac=read('installer/macos/Sources/SetupWindow.swift');
  const windows=read('installer/windows/SetupWizard.cs');
  const project=read('installer/windows/Orna.csproj');
  const build=read('installer/macos/scripts/build-macos.sh');
  for(const [browser,position] of [['chrome','top-right corner'],['edge','left sidebar']]){
    const svg=read('installer/macos/assets/setup/developer-'+browser+'.svg');
    assert.match(svg,/Developer mode/);
    assert.match(svg,/Turn this on/);
    assert.ok(svg.includes(browser+'://extensions'));
    assert.ok(mac.includes(position));
    assert.ok(windows.includes(position));
    for(const image of ['developer-'+browser,'drag-'+browser,'drag-folder']){
      assert.ok(project.includes('/setup/'+image+'.png'));
    }
  }
  assert.match(build,/assets\/setup\/\*\.png/);
  assert.match(mac,/Waiting for Developer mode to be enabled/);
  assert.match(windows,/Waiting for Developer mode to be enabled/);
  assert.match(windows,/DoDragDrop\(FolderDragData\(extensionFolder\),DragDropEffects.Copy\)/);
  assert.match(windows,/if\(!ready\)AddButton\(root,"Set up later"/);
  assert.match(mac,/if !allSelectedReady \{/);
  assert.match(mac,/StudioWordmark/);
  assert.match(windows,/Ui.Footer\(root\)/);
});
test('reopening or updating an installer with incomplete browser setup cannot directly open the companion',()=>{
  const mac=read('installer/macos/Sources/Installer/main.swift');
  const windows=read('installer/windows/Window.cs');
  assert.match(mac,/if needsBrowserSetup\(\) \{\s*presentSetup\(version:/);
  assert.match(mac,/if self.needsBrowserSetup\(\) \{ self.presentSetup/);
  assert.match(windows,/if\(needsSetup\)PresentSetup\(\);else OpenCompanion/);
  assert.match(windows,/needsSetup=NeedsBrowserSetup\(\);RefreshInstaller\(\);\s*if\(needsSetup\)PresentSetup\(\);/);
  assert.match(windows,/setup.ShowDialog\(this\)/);
});
