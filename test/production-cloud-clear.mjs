import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {validateExport} from './production-cloud-export.mjs';

const origin='https://swordlab.dev';
const clearPath='/api/products/orna/data/v1/clear';
const inventoryError=()=>Error('Unrecognised or incomplete synthetic fixture inventory; refusing to clear');
const pdfTitles=new Set(['Orna acceptance fixture','Orna acceptance PDF','Orna acceptance renamed PDF','Online upgrade PDF']);
const localTitles=new Set(['Orna acceptance local PDF','Orna acceptance renamed local PDF','Local upgrade PDF','Scoped local PDF']);
const fixtureUrl=/^https:\/\/mozilla\.github\.io\/pdf\.js\/web\/compressed\.tracemonkey-pldi-09\.pdf\?orna-ci=\d+-\d+(?:-[AB])?$/;
const webUrl=/^https:\/\/mozilla\.github\.io\/pdf\.js\/\?orna-ci=\d+-\d+$/;
const readyUrl=/^https:\/\/example\.com\/\?orna-upgrade-ready=\d+-\d+$/;
const upgradeUrl=/^https:\/\/example\.com\/\?orna-upgrade=\d+(?:-[AB])?$/;
const localUrl=/^file:\/\/\/tmp\/orna-local-acceptance-\d+-\d+(?:-[AB])?\/Orna 本地 PDF \(acceptance\)\.pdf$/;
const counter=x=>Number.isSafeInteger(x)&&x>=0;
export const clearApproval=value=>value==='true';

function knownFixture(p){
 if(p.kind==='category')return /^Orna upgrade \d+-\d+$/.test(p.name)||['Upgrade retention','Scoped upgrade baseline'].includes(p.name);
 if(p.source==='online_pdf')return pdfTitles.has(p.title)&&fixtureUrl.test(p.url);
 if(p.source==='web')return (p.title==='Orna acceptance web'&&webUrl.test(p.url))||(p.title==='Orna upgrade ready'&&readyUrl.test(p.url))||(p.title==='Upgrade article'&&upgradeUrl.test(p.url));
 if(p.source==='local_pdf'){
  try{return localTitles.has(p.title)&&localUrl.test(decodeURIComponent(p.url));}catch{return false;}
 }
 return false;
}
function validStatus(s){
 return s?.scope==='all_reading_data'&&typeof s.user_id==='string'&&!!s.user_id&&counter(s.reset_version)&&typeof s.clearing==='boolean'&&(s.settings_updated_at===null||counter(s.settings_updated_at))&&['catalog','progress','uploads','activity'].every(k=>counter(s.remaining?.[k]));
}
// These exact historical production CI runs were independently matched to
// retained progress hashes during a read-only audit on 2026-12-13.
const historicalProgressRuns=['47053567144-1','46799839769-1'];
export function assertDisposableLibrary(data,status,ownerId){
 const counts=validateExport(data);
 if(!validStatus(status)||ownerId&&status.user_id!==ownerId||status.clearing||status.remaining.uploads!==0||status.remaining.activity!==0||counts.activityDays!==0||
  status.remaining.catalog!==data.catalog.length||status.remaining.progress!==data.progress.length||
  counts.records<1||!data.catalog.every(row=>knownFixture(row.payload)))throw inventoryError();
 const keys=new Set(data.catalog.map(row=>row.progress_key).filter(Boolean));
 if(typeof ownerId==='string'&&ownerId.length>0){
  for(const run of historicalProgressRuns){
   const url='https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci='+run;
   keys.add(createHash('sha256').update(JSON.stringify(['orna-progress-v1',ownerId,url])).digest('base64url'));
  }
 }
 if(data.progress.some(row=>!keys.has(row.key)))throw inventoryError();
 return counts;
}
export function assertUnchangedStatus(before,after){
 if(!validStatus(before)||!validStatus(after)||before.user_id!==after.user_id||before.reset_version!==after.reset_version||
  before.settings_updated_at!==after.settings_updated_at||before.clearing!==after.clearing||
  ['catalog','progress','uploads','activity'].some(k=>before.remaining[k]!==after.remaining[k]))throw Error('Fixture inventory changed; refusing to clear');
}
export function assertClearedStatus(before,after){
 if(!validStatus(before)||!validStatus(after)||before.user_id!==after.user_id||after.clearing||after.reset_version!==before.reset_version+1||
  after.settings_updated_at!==before.settings_updated_at||['catalog','progress','uploads','activity'].some(k=>after.remaining[k]!==0))throw Error('Cloud clear did not complete');
}
async function json(response,label){
 if(!response.ok())throw Error(label+' returned HTTP '+response.status());
 return response.json();
}
async function downloadMetadata(page,password){
 await page.locator('#data-download').click({timeout:15000});
 await page.locator('#data-password').fill(password);
 const [download]=await Promise.all([page.waitForEvent('download',{timeout:120000}),page.locator('#data-submit').click()]);
 try{
  if(!/^Orna-cloud-data-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()))throw Error('Unexpected metadata filename');
  const file=await download.path();
  if(!file||await download.failure())throw Error('Metadata download failed');
  return JSON.parse(await readFile(file,'utf8'));
 }finally{await download.delete();}
}

export async function verifyProductionClear({email,password,approved}){
 if(!approved||!email||!password)throw Error('Dedicated synthetic account and explicit clear approval required');
 const {chromium}=await import('playwright');
 const browser=await chromium.launch({headless:true});
 let context;
 try{
  context=await browser.newContext({locale:'en-US',acceptDownloads:true});
  const headers={Origin:origin};
  const get=async(path,label)=>json(await context.request.get(origin+path,{timeout:15000,maxRedirects:0}),label);
  const status=()=>get(clearPath,'Clear status');
  const session=()=>get('/api/auth/get-session','Session');
  const billing=()=>get('/api/products/orna/billing/v1/entitlements','Entitlements');
  const settings=()=>get('/api/products/orna/settings','Settings');
  const noDevices=async()=>{
   const devices=await get('/api/products/orna/devices','Devices');
   if(devices.online!==0||!Array.isArray(devices.devices)||devices.devices.length!==0)throw Error('Acceptance account has active devices; refusing to clear');
  };
  await json(await context.request.post(origin+'/api/auth/sign-in/email',{headers,data:{email,password},maxRedirects:0,timeout:30000}),'Login');
  const owner=(await session())?.user;
  if(!owner?.id||!owner.emailVerified||owner.email?.toLowerCase()!==email.toLowerCase())throw Error('Dedicated acceptance identity not verified');
  await noDevices();
  const before=await status(),initialBilling=await billing(),initialMode=(await settings()).sync_mode;
  if(!['off','orna_cloud'].includes(initialMode))throw Error('Unrecognised sync mode');
  const page=await context.newPage();
  await page.goto(origin+'/console/orna/data/',{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('#clear-card').waitFor({state:'visible'});
  const counts=assertDisposableLibrary(await downloadMetadata(page,password),before,owner.id);
  await noDevices();assertUnchangedStatus(before,await status());

  // The start request must still match the inspected snapshot. Never issue
  // an authorised clear for a different operation/settings version.
  let allowedStart=false;
  await page.route(origin+clearPath,async route=>{
   if(route.request().method()==='GET')return route.continue();
   const input=route.request().postDataJSON();
   if(allowedStart||route.request().method()!=='POST'||input?.confirm!==true||input.expected_user_id!==owner.id||input.scope!=='all_reading_data'||input.expected_clearing!==false||
    input.reset_version!==before.reset_version||input.settings_updated_at!==before.settings_updated_at){
    return route.abort();
   }
   allowedStart=true;return route.continue();
  });
  await page.locator('#clear-action').click({timeout:15000});
  await page.locator('#clear-verify').waitFor({state:'visible'});
  await noDevices();assertUnchangedStatus(before,await status());
  await page.locator('#clear-password').fill(password);
  await page.locator('#clear-submit').click();
  await page.locator('#clear-message[data-tone="success"]').waitFor({state:'visible',timeout:120000});
  if(!allowedStart)throw Error('Clear start was not observed');
  assertClearedStatus(before,await status());
  const after=validateExport(await downloadMetadata(page,password));
  if(after.records||after.categories||after.progress||after.activityDays)throw Error('Metadata still exists after clear');
  const current=(await session())?.user,finalBilling=await billing();
  if(current?.id!==owner.id||!current.emailVerified||finalBilling.effective_plan!==initialBilling.effective_plan||
   JSON.stringify(finalBilling.subscription)!==JSON.stringify(initialBilling.subscription))throw Error('Account or subscription changed during clear');
  if((await settings()).sync_mode!==initialMode)throw Error('Cloud Sync setting changed');
  return {cleared:counts,remaining:after,cloudSync:initialMode,accountPreserved:true,subscriptionPreserved:true};
 }finally{
  if(context){await context.request.post(origin+'/api/auth/sign-out',{headers:{Origin:origin},data:{},timeout:15000}).catch(()=>{});await context.close();}
  await browser.close();
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const result=await verifyProductionClear({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,approved:clearApproval(process.env.ORNA_CLEAR_APPROVED)});
  console.log('PASS: production synthetic cloud clear',JSON.stringify(result));
 }catch(error){
  // Do not echo request bodies, account identifiers, fixture content or
  // Playwright error messages (which may contain secrets).
  console.error('FAIL: synthetic cloud clear acceptance; inspect dedicated account inventory and protected workflow prerequisites');
  process.exitCode=1;
 }
}
