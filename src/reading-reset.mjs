// Only an authenticated, explicit account clear can erase a device library.
// An empty list, an old cloud-only reset_version or a missing CAS row cannot.
import {readingResetPatch} from './cloud-reading-activity.mjs';
import {LIBRARY_KEY} from './cloud-library.mjs';

export const CLOUD_KEY='ornaCloudProgressV1';
export const PDF_STORAGE_KEY='ornaPdfStorageV1';
export const resetHeaders=version=>version?{'X-Orna-Reset-Version':String(version)}:{};
const positive=n=>Number.isSafeInteger(n)&&n>0;

export function validatedReset(remote,credential,previous){
  const reset=remote.reading_reset;
  if(reset===undefined&&!previous)return null;
  if(credential.user?.id!==remote.user_id||!positive(reset?.version)||!positive(reset.cleared_at)||
    typeof reset.clearing!=='boolean'||previous&&(reset.version<previous.version||
      reset.cleared_at<previous.cleared_at||reset.version===previous.version&&
      (reset.cleared_at!==previous.cleared_at||reset.clearing&&!previous.clearing)))
    throw Error('Invalid account reading reset');
  return {version:reset.version,cleared_at:reset.cleared_at,clearing:reset.clearing};
}

// Called on the same queue as enroll, progress and reading ticks. Commit the
// new generation, membership, activity and sync baselines in one mutation.
// A retry after suspension sees either the whole old state or the whole new one.
export async function applyReadingReset({browser,records,cache,pdfStorage,cfg,assertActive}){
  const storage=browser.storage.local,reset=cfg.readingReset;
  const after=t=>positive(t)&&t>reset.cleared_at;
  const {books,shelves=[],coverStatuses={},[LIBRARY_KEY]:catalog}=await records.list(['shelves','coverStatuses',LIBRARY_KEY]);
  if(catalog&&catalog.userId!==cfg.userId)throw Error('Account library changed');
  const categories=[{id:'reading',name:'未分类'},...shelves.filter(s=>s.id!=='reading'&&after(s.libraryFieldTimes?.name))];
  const ids=new Set(categories.map(s=>s.id));
  // Membership is established by enrollment. Opening an old tab, observing
  // a page or refreshing its thumbnail does not enroll it again.
  const kept=books.filter(b=>b.tracked&&after(b.firstOpenedAt)).map(b=>
    ids.has(b.shelfId)?b:{...b,shelfId:'reading'});
  const keptIds=new Set(kept.map(b=>b.id));
  const removed=books.filter(b=>!keptIds.has(b.id)).map(b=>b.id);
  const activity=await readingResetPatch(storage,reset);
  // Include empty rollups inferred from old days as well as persisted keys.
  const keys=Object.keys(activity);
  const obsolete=keys.length?[...new Set([...keys,...await storage.activityKeys()])]
    .filter(k=>!Object.hasOwn(activity,k)||activity[k]?.seconds===0):[];
  for(const key of obsolete)activity[key]=null;
  // Retain a later offline delete for a book re-added on another device.
  // Rebase it against the next full pull, never against an old revision.
  const deletes=Object.fromEntries(Object.entries(catalog?.deletes||{}).filter(([,d])=>after(d.deleted_at))
    .map(([key,d])=>[key,{revision:0,mutation_id:crypto.randomUUID(),deleted_at:d.deleted_at}]));
  await pdfStorage?.invalidateForReset?.();
  await assertActive();
  await records.replace(kept,{
    shelves:categories,coverStatuses:Object.fromEntries(Object.entries(coverStatuses).filter(([id])=>keptIds.has(id))),
    [CLOUD_KEY]:cfg,[PDF_STORAGE_KEY]:null,ornaCloudSyncStatusV1:null,
    [LIBRARY_KEY]:{userId:cfg.userId,mode:cfg.mode,known:{},cursor:0,pending:{},deletes,consentRequired:true},
    ...activity
  },books);
  // Derived data is outside the library transaction. Only use account-scoped
  // cache keys. Never access a source path or open a user file for deletion.
  if(obsolete.length)await storage.remove(obsolete).catch(()=>{});
  await browser.storage.session?.set({readingSample:null,chromeVisualProgressSessions:{},nativeProgressDiscovery:null}).catch(()=>{});
  if(removed.length&&cache?.removeCovers)await cache.removeCovers(removed).catch(()=>{});
  else if(cache?.removeCover)await Promise.allSettled(removed.map(id=>cache.removeCover(id)));
}
