import test from 'node:test';
import assert from 'node:assert/strict';
import {findEdgeProfile,resolveEdgeProgressDb,parseDirectoryListing} from './legacy-native/edge-profile.mjs';

const id='a'.repeat(32), marker='wl-profile-test-marker';
const root='file:///Users/dj/Library/Application%20Support/Microsoft%20Edge/';
const db=root+'Profile%202/Pdf/pdfSQLite';
const settings=p=>root+p+'/Local%20Extension%20Settings/'+id+'/';
const listing=(...rows)=>new Response(rows.map(([name,dir,size=0])=>'<script>addRow('+[name,encodeURIComponent(name),dir?1:0,size,'',0,''].map(JSON.stringify).join(',')+');</script>').join('\n'));
const pdf={tracked:true,kind:'pdf',url:'file:///Users/dj/Books/test.pdf'};
function fakeFetch(files,calls=[]){
  return async(url,options)=>{calls.push(url);assert.ok(url.startsWith('file:///'));assert.equal(options.cache,'no-store');const value=files.get(url);if(!value)throw Error('missing');return typeof value==='function'?value():new Response(value);};
}
function profiles(){
  return new Map([
    [root,()=>listing(['Default',true],['Profile 2',true],['Other',true])],
    [settings('Default'),()=>listing(['000003.log',false,100])],
    [settings('Default')+'000003.log','not the marker'],
    [settings('Profile%202'),()=>listing(['000005.log',false,100])],
    [settings('Profile%202')+'000005.log','prefix '+marker+' suffix']
  ]);
}
test('directory listings are parsed as inert data and unsafe names are rejected',async()=>{
  const text=await listing(['Profile 2',true],['../escape',true],['a/b',true],['a\\b',true],['.hidden',true],['000003.log',false,13]).text();
  assert.deepEqual(parseDirectoryListing(text).map(r=>[r.name,r.directory,r.size]),[['Profile 2',true,0],['000003.log',false,13]]);
});
test('mac profile discovery uses saved PDF home hint but confirms the active profile with its own marker',async()=>{
  const calls=[];
  assert.equal(await findEdgeProfile({os:'mac',books:[pdf],extensionId:id,marker,fetcher:fakeFetch(profiles(),calls)}),db);
  assert.ok(!calls.includes('file:///Users/'),'known home avoids enumeration');
  assert.ok(!calls.some(u=>u.endsWith('pdfSQLite')),'no progress database is read before identity is verified');
  assert.ok(!calls.some(u=>u.includes('/Other/')));
});
test('online-only library discovers standard home directory and verifies the profile; a stale cached path is only a hint',async()=>{
 const f=profiles(),calls=[];
 f.set('file:///Users/',()=>listing(['dj',true],['Shared',true]));
 assert.equal(await findEdgeProfile({os:'mac',books:[{tracked:true,kind:'pdf',url:'https://example.org/a.pdf'}],hint:root+'Default/Pdf/pdfSQLite',extensionId:id,marker,fetcher:fakeFetch(f,calls)}),db);
 assert.ok(calls.includes('file:///Users/'));
 assert.ok(!calls.some(u=>u.includes('/Shared/')));
});
test('Linux and a custom legacy path are supported only if the active marker is verified; missing marker fails closed',async()=>{
 const r='file:///home/dj/.config/microsoft-edge/Default/';
 const s=r+'Local%20Extension%20Settings/'+id+'/';
 const files=new Map([[s,()=>listing(['000003.log',false,30])],[s+'000003.log',marker]]);
 assert.equal(await findEdgeProfile({os:'linux',books:[{...pdf,url:'file:///home/dj/book.pdf'}],extensionId:id,marker,fetcher:fakeFetch(files)}),r+'Pdf/pdfSQLite');
 files.set(s+'000003.log','stale');
 assert.equal(await findEdgeProfile({os:'linux',books:[{...pdf,url:'file:///home/dj/book.pdf'}],hint:r+'Pdf/pdfSQLite',extensionId:id,marker,fetcher:fakeFetch(files)}),null);
});
test('resolver gates on Edge and existing file authorization, writes one fresh marker, caches only a verified path and never reads private databases in unverified profiles',async()=>{
 const local={},session={},calls=[];
 const area=data=>({get:async key=>({[key]:data[key]}),set:async v=>Object.assign(data,v)});
 let allowed=false;
 const api={runtime:{id,getPlatformInfo:async()=>({os:'mac'})},extension:{isAllowedFileSchemeAccess:async()=>allowed},storage:{local:area(local),session:area(session)}};
 const f=profiles();f.set(settings('Profile%202')+'000005.log',()=>new Response(local.nativeProgressProfileMarker));
 const resolve=(ua='Edg/156.0')=>resolveEdgeProgressDb([pdf],{api,userAgent:ua,fetcher:fakeFetch(f,calls),now:1000});
 assert.equal(await resolve(),null);assert.equal(calls.length,0);
 allowed=true;
 assert.equal(await resolve('Chrome/156.0'),null);assert.equal(calls.length,0);
 assert.equal(await resolve(),db);
 assert.match(local.nativeProgressProfileMarker,/^wl-profile-/);
 assert.equal(local.nativeProgressDb,db);
 const n=calls.length;assert.equal(await resolve(),db);assert.equal(calls.length,n);
 allowed=false;assert.equal(await resolve(),null);
});
test('failed resolution is rate limited and does not trust an unverified legacy path',async()=>{
 const local={nativeProgressDb:db},session={},calls=[];
 const area=data=>({get:async key=>({[key]:data[key]}),set:async v=>Object.assign(data,v)});
 const api={runtime:{id,getPlatformInfo:async()=>({os:'mac'})},extension:{isAllowedFileSchemeAccess:async()=>true},storage:{local:area(local),session:area(session)}};
 const resolve=()=>resolveEdgeProgressDb([pdf],{api,userAgent:'Edg/156.0',fetcher:fakeFetch(new Map(),calls),now:1000});
 assert.equal(await resolve(),null);const n=calls.length;assert.ok(n>0);
 assert.equal(await resolve(),null);assert.equal(calls.length,n);
 assert.ok(!session.nativeProgressDiscovery.db);
});
