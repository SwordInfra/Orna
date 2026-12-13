// Independent of manifest and server schema versions.
import {BOOK_INDEX,BOOK_PREFIX,bookKey,identity} from './record-store.mjs';
export const SCHEMA_KEY='ornaDataSchema';
export const JOURNAL_KEY='ornaDataMigration';
export const CURRENT_SCHEMA=1;
export const MIN_SUPPORTED_SCHEMA=1;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const own=(o,k)=>Object.hasOwn(o,k);
function equal(a,b){
  if(a===b)return true;
  if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>own(b,k)&&equal(a[k],b[k]));
}
function requireValid(condition,message){if(!condition)throw new Error('Orna data schema: '+message);}
const v1Objects=['coverStatuses','swordlabAccountCredential','ornaCloudLibraryV1','ornaCloudProgressV1','ornaPdfStorageV1','ornaCloudSyncStatusV1'];
const currentKeys=new Set([BOOK_INDEX,'shelves',...v1Objects,'uiTheme','uiLanguage','welcomeIntroduced','coverAuthorizationIntroSeen','welcomeAuthorizationPending','nativeProgressDb','nativeProgressProfileMarker']);
export function validateV1(data,{unversioned=false}={}){
  requireValid(object(data),'invalid storage snapshot');
  requireValid(!own(data,'books'),'unsupported legacy record array');
  // Identify the current layout, not an exhaustive inventory of everything
  // ever written to storage. Retired keys and unrelated diagnostics are not
  // schema fields and their values are neither inspected nor modified.
  if(unversioned){
    const keys=Object.keys(data);
    requireValid(!keys.length||keys.some(k=>currentKeys.has(k)||k.startsWith(BOOK_PREFIX)),'unknown unversioned layout');
  }
  const index=own(data,BOOK_INDEX)?data[BOOK_INDEX]:[];
  requireValid(Array.isArray(index),'invalid record index');
  const ids=new Set();
  for(const entry of index){
    requireValid(object(entry)&&typeof entry.id==='string'&&entry.id.length>0&&!ids.has(entry.id),'invalid or duplicate index identity');
    ids.add(entry.id);
    const book=data[bookKey(entry.id)];
    requireValid(object(book)&&book.id===entry.id&&typeof book.url==='string'&&(book.url.length>0||(book.type==='local'&&typeof book.cloudLocalId==='string'&&book.cloudLocalId.length>0))&&typeof book.tracked==='boolean'&&equal(identity(book),entry),'record/index mismatch');
  }
  for(const [key,record] of Object.entries(data)){
    if(key.startsWith(BOOK_PREFIX)&&record!==null)requireValid(ids.has(key.slice(BOOK_PREFIX.length)),'unindexed record');
  }
  if(own(data,'shelves')){
    requireValid(Array.isArray(data.shelves),'invalid categories');
    const seen=new Set();
    for(const shelf of data.shelves){
      requireValid(object(shelf)&&typeof shelf.id==='string'&&shelf.id.length>0&&typeof shelf.name==='string'&&!seen.has(shelf.id),'invalid or duplicate category');
      seen.add(shelf.id);
    }
  }
  for(const key of v1Objects)if(own(data,key))requireValid(object(data[key]),'invalid '+key);
}

// Each transition prepares a deterministic, non-destructive replacement patch.
// Journal it first; replay the same patch after interruption rather than
// recalculating against partially migrated data. Version advances only after
// persisted values and target invariants are re-read and checked.
// A future cross-store transition needs its own durable transaction protocol.
export function createSchemaRunner({current=CURRENT_SCHEMA,minimum=MIN_SUPPORTED_SCHEMA,migrations=new Map()}={}){
  const inFlight=new WeakMap();
  async function initialSnapshot(storage){
    // Only V1's root schema is validated here. Account-owned partitions
    // are opaque to that validator, so avoid copying their record payloads.
    // Unversioned layouts and migration journals still need the full snapshot.
    if(current===1&&typeof storage.getKeys==='function'){
      const keys=await storage.getKeys();
      if(keys.includes(SCHEMA_KEY)){
        const root=await storage.get(keys.filter(key=>key===SCHEMA_KEY||key===JOURNAL_KEY||key==='books'||currentKeys.has(key)||key.startsWith(BOOK_PREFIX)));
        if(root[SCHEMA_KEY]===1&&root[JOURNAL_KEY]==null)return root;
      }
    }
    return storage.get(null);
  }
  async function migrate(storage){
    let data=await initialSnapshot(storage);
    if(!own(data,SCHEMA_KEY)){
      requireValid(!data[JOURNAL_KEY],'journal without version');
      validateV1(data,{unversioned:true});
      await storage.set({[SCHEMA_KEY]:1});
      data=await storage.get(null);
    }
    let version=data[SCHEMA_KEY];
    requireValid(Number.isInteger(version)&&version>=minimum&&version<=current,'unsupported version');
    while(version<current){
      const step=migrations.get(version);
      requireValid(step&&typeof step.prepare==='function'&&typeof step.validate==='function','missing migration');
      let journal=data[JOURNAL_KEY];
      if(journal==null){
        const patch=await step.prepare(structuredClone(data));
        requireValid(object(patch)&&!own(patch,SCHEMA_KEY)&&!own(patch,JOURNAL_KEY)&&Object.values(patch).every(v=>v!==undefined),'invalid migration patch');
        await step.validate({...data,...patch});
        journal={from:version,to:version+1,patch};
        await storage.set({[JOURNAL_KEY]:journal});
      }
      requireValid(object(journal)&&journal.from===version&&journal.to===version+1&&object(journal.patch)&&!own(journal.patch,SCHEMA_KEY)&&!own(journal.patch,JOURNAL_KEY),'invalid migration journal');
      await step.validate({...data,...journal.patch});
      await storage.set(journal.patch);
      data=await storage.get(null);
      requireValid(Object.entries(journal.patch).every(([k,v])=>equal(data[k],v)),'migration verification failed');
      await step.validate(data);
      await storage.set({[SCHEMA_KEY]:++version,[JOURNAL_KEY]:null});
      data=await storage.get(null);
      requireValid(data[SCHEMA_KEY]===version&&data[JOURNAL_KEY]===null,'version commit verification failed');
    }
    requireValid(data[JOURNAL_KEY]==null,'unexpected migration journal');
    if(version===1)validateV1(data);
    else await migrations.get(version-1)?.validate(data);
    if(own(data,JOURNAL_KEY))await storage.remove(JOURNAL_KEY);
    return version;
  }
  return storage=>{
    if(inFlight.has(storage))return inFlight.get(storage);
    const work=migrate(storage).catch(error=>{inFlight.delete(storage);throw error;});
    inFlight.set(storage,work);
    return work;
  };
}
export const ensureSchema=createSchemaRunner();
