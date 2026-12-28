import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureStorage} from './record-storage-fixture.mjs';
import {createLibraryGuide} from '../src/onboarding-entry.mjs';

function fixture(data){
  const opened=[];
  let queue=Promise.resolve();
  const locks={request:(_,run)=>queue=queue.catch(()=>{}).then(run)};
  const storage=fixtureStorage(data);
  const load=async()=>({showOnboarding:({signedIn})=>opened.push(signedIn)});
  return {opened,tab:(options={})=>createLibraryGuide({storage,locks,load,...options})};
}

test('guest and signed-in library tabs share one first visit, including concurrent opens',async()=>{
  for(const signedIn of [false,true]){
    const data={onboardingPending:true};
    const {opened,tab}=fixture(data);
    const first=tab({signedIn});
    await Promise.all([first.visit(),tab({signedIn:!signedIn}).visit()]);
    assert.deepEqual(opened,[signedIn]);
    assert.equal(data.onboardingPending,undefined);
    await first.visit();
    await tab().visit();
    assert.equal(opened.length,1);
    await first.replay();
    await first.replay();
    assert.deepEqual(opened,[signedIn,signedIn,signedIn]);
  }
});

test('a settings detour defers the first visit, and an explicit replay also counts',async()=>{
  const data={onboardingPending:true};
  let settings=true;
  const {opened,tab}=fixture(data);
  const library=tab({canShow:()=>!settings});
  await library.visit();
  assert.equal(data.onboardingPending,true);
  assert.deepEqual(opened,[]);
  settings=false;
  await library.visit();
  assert.deepEqual(opened,[false]);
  data.onboardingPending=true;
  const another=tab({canShow:()=>false});
  await another.replay();
  await tab().visit();
  assert.equal(opened.length,2);
});

test('existing installations do not load the guide, and failed first display can retry',async()=>{
  const data={welcomeIntroduced:true,welcomeAuthorizationPending:false};
  const {opened,tab}=fixture(data);
  const broken=tab({load:async()=>{throw Error('load failed');}});
  await broken.visit();
  assert.deepEqual(opened,[]);
  data.onboardingPending=true;
  await assert.rejects(tab({load:async()=>{throw Error('load failed');}}).visit(),/load failed/);
  assert.equal(data.onboardingPending,true);
  await tab().visit();
  assert.deepEqual(opened,[false]);
});
