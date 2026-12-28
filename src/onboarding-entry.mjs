// A first visit belongs to the installation, not to an individual account.
// The toolbar and the reader never start this controller.
export function createLibraryGuide({
  signedIn=false,canShow=()=>true,storage=chrome.storage.local,
  locks=navigator.locks,load=()=>import('./onboarding.mjs')
}={}){
  let checked=false;
  async function open(replay){
    if(!replay&&checked)return;
    // Two library tabs can be opened while the first tab is still starting.
    await locks.request('orna-library-guide',async()=>{
      const pending=(await storage.get('onboardingPending')).onboardingPending===true;
      if(pending||replay){
        const {showOnboarding}=await load();
        if(!replay&&!canShow())return;
        showOnboarding({signedIn});
        if(pending)await storage.remove('onboardingPending');
      }
      checked=true;
    });
  }
  return {visit:()=>open(false),replay:()=>open(true)};
}
