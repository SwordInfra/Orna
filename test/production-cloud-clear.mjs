import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {validateExport} from './production-cloud-export.mjs';

const origin='https://swordlab.dev';
const clearPath='/api/products/orna/data/v1/clear';
class SafeFailure extends Error{
 constructor(reason,message='Synthetic fixture inventory check failed',status){super(message);this.reason=reason;this.status=status;}
}
const inventoryError=reason=>new SafeFailure(reason);
const stages=new Set(['configuration','browser_launch','login','identity','active_devices','initial_status','entitlements','page_open','metadata_download','fixture_inventory','inventory_recheck','clear_confirmation','clear_completion','empty_export','account_preserved','settings_off']);
const reasons=new Set(['invalid_configuration','http_error','identity_not_verified','active_devices','invalid_inventory','clear_in_progress','pending_uploads','catalog_count_mismatch','progress_count_mismatch','empty_catalog','unrecognised_record','unmatched_progress','inventory_changed','clear_not_complete','unexpected_error']);
export function clearFailureEvidence(error,stage,forwarded){
 const reason=error instanceof SafeFailure&&reasons.has(error.reason)?error.reason:'unexpected_error';
 return {stage:stages.has(stage)?stage:'configuration',reason,...(reason==='http_error'&&Number.isInteger(error.status)&&error.status>=400&&error.status<=599?{status:error.status}:{}),clearRequestForwarded:forwarded===true};
}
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
 return !!s&&counter(s.reset_version)&&typeof s.clearing==='boolean'&&(s.settings_updated_at===null||counter(s.settings_updated_at))&&['catalog','progress','uploads'].every(k=>counter(s.remaining?.[k]));
}
export function assertDisposableLibrary(data,status){
 let counts;
 try{counts=validateExport(data);}catch{throw inventoryError('invalid_inventory');}
 if(!validStatus(status))throw inventoryError('invalid_inventory');
 if(status.clearing)throw inventoryError('clear_in_progress');
 if(status.remaining.uploads!==0)throw inventoryError('pending_uploads');
 if(status.remaining.catalog!==data.catalog.length)throw inventoryError('catalog_count_mismatch');
 if(status.remaining.progress!==data.progress.length)throw inventoryError('progress_count_mismatch');
 if(counts.records<1)throw inventoryError('empty_catalog');
 if(!data.catalog.every(row=>knownFixture(row.payload)))throw inventoryError('unrecognised_record');
 const keys=new Set(data.catalog.map(row=>row.progress_key).filter(Boolean));
 if(data.progress.some(row=>!keys.has(row.key)))throw inventoryError('unmatched_progress');
 return counts;
}
export function assertUnchangedStatus(before,after){
 if(!validStatus(before)||!validStatus(after)||before.reset_version!==after.reset_version||
  before.settings_updated_at!==after.settings_updated_at||before.clearing!==after.clearing||
  ['catalog','progress','uploads'].some(k=>before.remaining[k]!==after.remaining[k]))throw new SafeFailure('inventory_changed','Fixture inventory changed; refusing to clear');
}
export function assertClearedStatus(before,after){
 if(!validStatus(before)||!validStatus(after)||after.clearing||after.reset_version!==before.reset_version+1||
  after.settings_updated_at===null||['catalog','progress','uploads'].some(k=>after.remaining[k]!==0))throw new SafeFailure('clear_not_complete','Cloud clear did not complete');
}
async function json(response,label){
 if(!response.ok())throw new SafeFailure('http_error',label+' returned HTTP '+response.status(),response.status());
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

export async function verifyProductionClear({email,password,approved,launch=async()=>{const {chromium}=await import('playwright');return chromium.launch({headless:true});},readMetadata=downloadMetadata,onEvidence=()=>{}}){
 let stage='configuration',browser,context,allowedStart=false;
 const step=name=>{stage=name;onEvidence({stage:name,clearRequestForwarded:allowedStart});};
 try{
  if(typeof approved!=='boolean'||!email||!password)throw new SafeFailure('invalid_configuration');
  step('browser_launch');browser=await launch();
  context=await browser.newContext({locale:'en-US',acceptDownloads:true});
  const headers={Origin:origin};
  const get=async(path,label)=>json(await context.request.get(origin+path,{timeout:15000,maxRedirects:0}),label);
  const status=()=>get(clearPath,'Clear status');
  const session=()=>get('/api/auth/get-session','Session');
  const billing=()=>get('/api/products/orna/billing/v1/entitlements','Entitlements');
  const settings=()=>get('/api/products/orna/settings','Settings');
  const noDevices=async()=>{
   const devices=await get('/api/products/orna/devices','Devices');
   if(devices.online!==0||!Array.isArray(devices.devices)||devices.devices.length!==0)throw new SafeFailure('active_devices');
  };
  step('login');
  await json(await context.request.post(origin+'/api/auth/sign-in/email',{headers,data:{email,password},maxRedirects:0,timeout:30000}),'Login');
  step('identity');const owner=(await session())?.user;
  if(!owner?.id||!owner.emailVerified||owner.email?.toLowerCase()!==email.toLowerCase())throw new SafeFailure('identity_not_verified');
  step('active_devices');await noDevices();
  step('initial_status');const before=await status();
  step('entitlements');const initialBilling=await billing();
  step('page_open');const page=await context.newPage();
  if(!approved)await page.route(origin+clearPath+'**',route=>route.request().method()==='GET'?route.continue():route.abort());
  await page.goto(origin+'/console/orna/data/',{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('#clear-card').waitFor({state:'visible'});
  step('metadata_download');const metadata=await readMetadata(page,password);
  step('fixture_inventory');const counts=assertDisposableLibrary(metadata,before);
  step('inventory_recheck');await noDevices();assertUnchangedStatus(before,await status());
  if(!approved)return {preflight:true,inventory:counts,clearRequestForwarded:false};
  step('clear_confirmation');

  // The start request must still match the inspected snapshot. Never issue
  // an authorised clear for a different operation/settings version.
  await page.route(origin+clearPath,async route=>{
   if(route.request().method()==='GET')return route.continue();
   const input=route.request().postDataJSON();
   if(allowedStart||route.request().method()!=='POST'||input?.confirm!==true||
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
  step('clear_completion');
  if(!allowedStart)throw Error('Clear start was not observed');
  assertClearedStatus(before,await status());
  step('empty_export');const after=validateExport(await readMetadata(page,password));
  if(after.records||after.categories||after.progress)throw Error('Metadata still exists after clear');
  step('account_preserved');const current=(await session())?.user,finalBilling=await billing();
  if(current?.id!==owner.id||!current.emailVerified||finalBilling.effective_plan!==initialBilling.effective_plan||
   JSON.stringify(finalBilling.subscription)!==JSON.stringify(initialBilling.subscription))throw Error('Account or subscription changed during clear');
  step('settings_off');if((await settings()).sync_mode!=='off')throw Error('Cloud Sync was not turned off');
  return {cleared:counts,remaining:after,cloudSync:'off',accountPreserved:true,subscriptionPreserved:true};
 }catch(error){
  onEvidence(clearFailureEvidence(error,stage,allowedStart));
  throw error;
 }finally{
  if(context){await context.request.post(origin+'/api/auth/sign-out',{headers:{Origin:origin},data:{},timeout:15000}).catch(()=>{});await context.close();}
  if(browser)await browser.close();
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const result=await verifyProductionClear({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,approved:clearApproval(process.env.ORNA_CLEAR_APPROVED),onEvidence:e=>console.log('EVIDENCE:',JSON.stringify(e))});
  console.log(result.preflight?'PASS: non-destructive synthetic cloud clear preflight':'PASS: production synthetic cloud clear',JSON.stringify(result));
 }catch(error){
  // Do not echo request bodies, account identifiers, fixture content or
  // Playwright error messages (which may contain secrets).
  console.error('FAIL: synthetic cloud clear acceptance; inspect dedicated account inventory and protected workflow prerequisites');
  process.exitCode=1;
 }
}
