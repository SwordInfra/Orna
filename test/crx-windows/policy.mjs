import {fixtureSpec} from '../crx-acceptance/r2-fixture.mjs';
export function windowsPolicy(meta){
 const spec=fixtureSpec(meta);
 const sources=[spec.installUrl+'*',spec.url+'*','https://'+spec.r2Account+'.r2.cloudflarestorage.com/swordlab-downloads/'+spec.prefix+'*'];
 if(spec.source!==sources[0]||spec.assetSource!==sources[1]||spec.r2Source!==sources[2])throw Error('Invalid fixture policy sources');
 return {browser:spec.browser,ExtensionInstallSources:sources,ExtensionInstallAllowlist:[spec.id]};
}
