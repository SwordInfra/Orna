import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyCloudUpgrade,verifyCloudUpgradePair} from './cloud-upgrade-evidence.mjs';
const before={version:'1.2.3',permissions:{permissions:['tabs','storage'],origins:['file:///*']},extensionId:'a'.repeat(32),account:'account-hash',device:'dev-a',credential:'credential-hash',settings:{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'cloud',updated_at:1},record:{id:'record',localId:'local',title:'PDF',category:'category',status:'reading',page:7,count:1},archive:{identity:'archive-hash',sha256:'file-hash',bytes:123,coverId:'cover',coverHash:'cover-hash',pageCount:12},remote:{page:7,revision:1,deviceId:'dev-a'}};
const after={...structuredClone(before),version:'1.2.4'};
test('rejects any change in account, device, settings, record, archive, cover or progress',()=>{
  verifyCloudUpgrade(before,after,'1.2.4');
  for(const change of [x=>x.account='other',x=>x.credential='other',x=>x.device='other',x=>x.permissions.permissions.pop(),x=>x.permissions.origins.pop(),x=>x.extensionId='other',x=>x.settings.sync_mode='off',x=>x.record.count=2,x=>x.record.page=1,x=>x.archive.identity='other',x=>x.archive.coverId='other',x=>x.remote.revision=2,x=>x.version=before.version]){
    const bad=structuredClone(after);change(bad);assert.throws(()=>verifyCloudUpgrade(before,bad,'1.2.4'));
  }
});
test('both independent hosts must retain data after reload and restart before round trip',()=>{
  const make=(device)=>({version:'1.2.4',upgrade:{before:{...before,device},after:{...after,device},restarted:{...after,device}},first:before.remote,reverse:{page:3,revision:2,deviceId:'dev-b'}});
  const a=make('dev-a'),b=make('dev-b');verifyCloudUpgradePair(a,b,'edge_to_chrome');
  for(const change of [x=>delete x.upgrade.restarted,x=>x.upgrade.before.device='dev-a',x=>x.reverse.deviceId='dev-a']){
    const bad=structuredClone(b);change(bad);assert.throws(()=>verifyCloudUpgradePair(a,bad,'edge_to_chrome'));
  }
});
