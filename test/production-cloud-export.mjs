import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';

const origin='https://swordlab.dev';
const invalid=()=>{throw Error('Invalid cloud export metadata schema');};
const keys=(obj,required,optional=[])=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&required.every(k=>Object.hasOwn(obj,k))&&Object.keys(obj).every(k=>required.includes(k)||optional.includes(k));
const key=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const time=v=>Number.isSafeInteger(v)&&v>=0;
const string=v=>typeof v==='string';
const nullableString=v=>v===null||string(v);
export function validateExport(data){
 if(!keys(data,['format','schema_version','exported_at','catalog','progress','reading_activity'])||data.format!=='orna-cloud-metadata'||data.schema_version!==1||!string(data.exported_at)||!Number.isFinite(Date.parse(data.exported_at))||!Array.isArray(data.catalog)||!Array.isArray(data.progress)||!Array.isArray(data.reading_activity))invalid();
 const seen=new Set(),progressKeys=new Set();let records=0,categories=0;
 for(const row of data.catalog){
  if(!keys(row,['key','payload','updated_at'],['progress_key'])||!key(row.key)||seen.has(row.key)||!time(row.updated_at))invalid();seen.add(row.key);
  const p=row.payload;
  if(p?.kind==='category'){
   if(!keys(p,['kind','id','name'])||!string(p.id)||!string(p.name)||Object.hasOwn(row,'progress_key'))invalid();categories++;
  }else{
   if(!keys(p,['kind','source','url','local_id','content_hash','title','category_id','reading_status','created_at'])||p.kind!=='record'||!['web','online_pdf','local_pdf'].includes(p.source)||!nullableString(p.url)||!nullableString(p.local_id)||!nullableString(p.content_hash)||!string(p.title)||!nullableString(p.category_id)||!string(p.reading_status)||!time(p.created_at))invalid();
   if(Object.hasOwn(row,'progress_key')&&!key(row.progress_key))invalid();records++;
  }
 }
 for(const row of data.progress){
  if(!keys(row,['key','page','updated_at','operation_at'])||!key(row.key)||progressKeys.has(row.key)||!Number.isSafeInteger(row.page)||row.page<1||row.page>10000000||!time(row.updated_at)||!(row.operation_at===null||time(row.operation_at)))invalid();progressKeys.add(row.key);
 }
 const activityDates=new Set();
 for(const row of data.reading_activity){
  if(!keys(row,['date','read_seconds'])||typeof row.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!Number.isFinite(Date.parse(row.date))||new Date(row.date).toISOString().slice(0,10)!==row.date||activityDates.has(row.date)||!time(row.read_seconds)||row.read_seconds===0)invalid();
  activityDates.add(row.date);
 }
 return {records,categories,progress:progressKeys.size,activityDays:activityDates.size};
}

export async function verifyProductionExport({email,password}){
 if(!email||!password)throw Error('Dedicated production acceptance account is not configured');
 const {chromium}=await import('playwright');
 const browser=await chromium.launch({headless:true});
 let context;
 try{
  context=await browser.newContext({locale:'en-US',acceptDownloads:true});
  const headers={Origin:origin};
  const login=await context.request.post(origin+'/api/auth/sign-in/email',{headers,data:{email,password},maxRedirects:0,timeout:30000});
  if(login.status()!==200)throw Error('Production test account login failed');
  const session=await context.request.get(origin+'/api/auth/get-session',{timeout:15000});
  if(session.status()!==200||!(await session.json())?.user?.emailVerified)throw Error('Production test session is not verified');
  const page=await context.newPage();
  await page.goto(origin+'/console/orna/data/',{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('#data-download').click({timeout:15000});
  await page.locator('#data-password').fill(password);
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:180000}),page.locator('#data-submit').click()]);
  if(!/^Orna-cloud-data-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()))throw Error('Unexpected production export filename');
  const file=await download.path();
  if(!file||await download.failure())throw Error('Production export download failed');
  const result=validateExport(JSON.parse(await readFile(file,'utf8')));
  await download.delete();
  // Counts only; never log, screenshot, or upload personal data or credentials.
  return result;
 }finally{
  if(context){await context.request.post(origin+'/api/auth/sign-out',{headers:{Origin:origin},data:{},timeout:15000}).catch(()=>{});await context.close();}
  await browser.close();
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{const counts=await verifyProductionExport({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD});console.log('PASS: authenticated production cloud metadata JSON download',JSON.stringify(counts));}
 catch{console.error('FAIL: production cloud export acceptance; no sensitive request or response data logged');process.exitCode=1;}
}
