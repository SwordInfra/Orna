import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {edgePdfRecordId,parseEdgeProgress,edgeDatabaseUrl,applyNativeProgress,markImportedProgress,armRestore,prepareReaderHandoff,readingUrl,relinkLocalPdf,fetchNativeSnapshot} from '../src/native-progress.mjs';
import {createBackup,mergeBackup} from '../src/backup.mjs';

const source='file:///home/dj/wl-edge-probe.FneK6K/progress-test.pdf';
const record={id:'a',url:source,kind:'pdf',type:'local',tracked:true,title:'Test PDF',shelfId:'reading',firstOpenedAt:1,lastOpenedAt:2,readSeconds:0,openCount:1};
const sample=(page,stamp)=>new Map([[edgePdfRecordId(source),{page,stamp}]]);
test('Edge 158 real ID vectors retain escaped path, query and Base32 padding',()=>{
 for(const [url,id] of [[source,'GM2DQOJSGE3DOMJY'],['file:///home/dj/wl-edge-probe.FneK6K/with%20space.pdf','GEYTAMJUGEZDSOJQ'],['file:///home/dj/wl-edge-probe.FneK6K/%E4%B8%AD%E6%96%87%E8%AF%BB%E4%B9%A6.pdf','GI4DKNBRGQ3DMOJS'],['http://127.0.0.1:41379/other.pdf?x=2#page=2','GE3DMNZVGEYDINZT'],['file:///home/dj/wl-edge-probe.FneK6K/short-hash-13.pdf','GE4DAMRRGI2DQ===']]) assert.equal(edgePdfRecordId(url),id);
 assert.equal(edgePdfRecordId('https://a.example/document.pdf#page=3'),edgePdfRecordId('https://a.example/document.pdf'));
});
test('only explicitly selected Edge progress database paths are accepted',()=>{
 assert.equal(edgeDatabaseUrl('/Users/dj/Library/Application Support/Microsoft Edge/Default'),'file:///Users/dj/Library/Application%20Support/Microsoft%20Edge/Default/Pdf/pdfSQLite');
 assert.equal(edgeDatabaseUrl('file:///tmp/Profile%201/Pdf/pdfSQLite'),'file:///tmp/Profile%201/Pdf/pdfSQLite');
 assert.equal(edgeDatabaseUrl('/tmp/a%20b'),'file:///tmp/a%2520b/Pdf/pdfSQLite');
 for(const s of ['', 'relative/Default','https://example.org/Pdf/pdfSQLite','file:///tmp/Pdf/pdfSQLite?x=1','file://remote/tmp/Default','/tmp/Profile/../Default']) assert.throws(()=>edgeDatabaseUrl(s));
});
test('real SQLite fixtures parse desired records only; malformed and WAL snapshots fail closed',async()=>{
 const bytes=await readFile(new URL('./fixtures/edge-progress.sqlite',import.meta.url));
 const key=edgePdfRecordId(source);
 assert.deepEqual([...parseEdgeProgress(bytes,new Set([key]))],[[key,{page:8,stamp:12345}]]);
 const multi=await readFile(new URL('./fixtures/edge-progress-multipage.sqlite',import.meta.url));
 assert.deepEqual([...parseEdgeProgress(multi,new Set([key]))],[[key,{page:8,stamp:12345}]]);
 assert.equal(parseEdgeProgress(bytes,new Set(['missing'])).size,0);
 assert.throws(()=>parseEdgeProgress(bytes.subarray(0,100),new Set([key])));
 const wal=Buffer.from(bytes);wal[18]=2;assert.throws(()=>parseEdgeProgress(wal,new Set([key])));
 const header=Buffer.from(bytes);header.writeUInt32BE(999,28);assert.throws(()=>parseEdgeProgress(header,new Set([key])));
 const other=Buffer.from(bytes);other.write('not a database',0);assert.throws(()=>parseEdgeProgress(other,new Set([key])));
});
test('read snapshots twice, reject inconsistent data, never fetch other paths',async()=>{
 const bytes=await readFile(new URL('./fixtures/edge-progress.sqlite',import.meta.url));
 const url=edgeDatabaseUrl('/tmp/Default'),calls=[];
 const fetcher=async(u,options)=>{calls.push(u);assert.equal(options.cache,'no-store');return new Response(bytes)};
 assert.equal((await fetchNativeSnapshot(url,new Set([edgePdfRecordId(source)]),fetcher)).get(edgePdfRecordId(source)).page,8);
 assert.deepEqual(calls,[url,url]);
 let i=0;
 await assert.rejects(fetchNativeSnapshot(url,new Set([edgePdfRecordId(source)]),async()=>new Response(++i===1?bytes:Buffer.concat([bytes,Buffer.from([0])]))));
 await assert.rejects(fetchNativeSnapshot('https://evil.test/Pdf/pdfSQLite',new Set([edgePdfRecordId(source)]),fetcher));
});
test('new page captures, unchanged native row does not advance backup timestamp; user can read backwards',()=>{
 const first=applyNativeProgress([record],sample(8,100),1000);
 assert.deepEqual(first[0].progress,{version:2,page:8,updatedAt:1000});
 assert.equal(applyNativeProgress(first,sample(8,100),2000),first);
 assert.equal(applyNativeProgress(first,sample(8,101),2000)[0].progress.updatedAt,1000);
 const next=applyNativeProgress(first,sample(3,102),3000);
 assert.deepEqual(next[0].progress,{version:2,page:3,updatedAt:3000});
 const web={...record,kind:'web'};
 assert.equal(applyNativeProgress([web],sample(8,100),1000)[0],web);
});
test('backup v4 round-trips page-only progress without internal samples; imports guard stale local state',()=>{
 const a=applyNativeProgress([record],sample(8,100),1000);
 const backup=createBackup({books:a,shelves:[{id:'reading',name:'未分类'}]});
 assert.equal(backup.schemaVersion,4);
 assert.deepEqual(backup.records[0].progress,{version:2,page:8,updatedAt:1000});
 assert.ok(!JSON.stringify(backup).includes('nativeProgress'));
 const imported=markImportedProgress([],mergeBackup({books:[],shelves:[]},backup).books);
 assert.equal(imported[0].nativeProgressRestore,'pending');
 const observed=applyNativeProgress(imported,sample(2,200),2000);
 assert.equal(observed[0].progress.page,8);
 assert.equal(observed[0].nativeProgressRestore,'pending');
 assert.equal(applyNativeProgress(observed,sample(8,201),2000)[0].nativeProgressRestore,'pending');
 const armed=armRestore(observed[0]);
 assert.equal(applyNativeProgress([armed],sample(2,200),2000)[0],armed);
 const confirmed=applyNativeProgress([armed],sample(8,202),2000);
 assert.equal(confirmed[0].nativeProgressRestore,undefined);
 assert.equal(confirmed[0].progress.updatedAt,1000);
 const later=applyNativeProgress(confirmed,sample(9,203),3000);
 assert.equal(later[0].progress.page,9);
 assert.equal(mergeBackup({books:later,shelves:[]},backup).books[0].progress.page,9);
 assert.equal(markImportedProgress(later,mergeBackup({books:later,shelves:[]},backup).books)[0].nativeProgressRestore,undefined);
 assert.equal(readingUrl(imported[0]),source+'#page=8');
 assert.equal(readingUrl({...record,kind:'web',url:'https://example.org/#hello'}),'https://example.org/#hello');
 const re=markImportedProgress(a,mergeBackup({books:a,shelves:[]},createBackup({books:[{...record,progress:{version:2,page:4,updatedAt:4000}}],shelves:[]})).books);
 assert.equal(re[0].progress.page,4);assert.equal(re[0].nativeProgressRestore,'pending');
});
test('Edge can restore a page without persisting it; a new native row after resume is valid but unchanged stale row never wins',()=>{
 const imported=markImportedProgress([],[{...record,progress:{version:2,page:8,updatedAt:1000}}]);
 const before=applyNativeProgress(imported,sample(2,200),2000);
 const armed=armRestore(before[0]);
 assert.equal(applyNativeProgress([armed],sample(2,200),2100)[0],armed);
 const moved=applyNativeProgress([armed],sample(10,201),2200)[0];
 assert.equal(moved.progress.page,10);
 assert.equal(moved.nativeProgressRestore,undefined);
 const empty=applyNativeProgress(imported,new Map(),2000);
 assert.equal(empty[0].nativeProgressSample,null);
 assert.equal(applyNativeProgress([armRestore(empty[0])],sample(9,100),3000)[0].progress.page,9);
 // A database configured only after navigation has no trusted baseline.
 const unknown=armRestore(before[0],false);
 const baseline=applyNativeProgress([unknown],sample(2,200),2000)[0];
 assert.equal(baseline.progress.page,8);
 assert.equal(baseline.nativeProgressRestore,'armed');
 assert.equal(applyNativeProgress([baseline],sample(9,201),3000)[0].progress.page,9);
});
test('relink keeps ID, history and imported progress; rejects nonlocal and existing paths',()=>{
 const b={...record,progress:{version:2,page:8,updatedAt:1000}};
 const next=relinkLocalPdf([b],b.id,'/Users/other/Books/renamed.pdf');
 assert.equal(next[0].url,'file:///Users/other/Books/renamed.pdf');
 assert.equal(next[0].id,b.id);
 assert.deepEqual(next[0].progress,b.progress);
 assert.equal(next[0].nativeProgressRestore,'pending');
 assert.equal(readingUrl(next[0]),next[0].url+'#page=8');
 for(const u of ['https://example.org/a.pdf','/tmp/a.txt','relative.pdf'])assert.throws(()=>relinkLocalPdf([b],b.id,u));
 assert.throws(()=>relinkLocalPdf([b,{...record,id:'b',url:'file:///tmp/b.pdf'}],b.id,'/tmp/b.pdf'));
});
test('full library has no experimental profile configuration UI; retains local PDF relink',async()=>{
 const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
 assert.equal(doc.querySelector('#native-progress-settings'),null);
 assert.equal(doc.querySelector('#native-progress-dialog'),null);
 assert.ok(doc.querySelector('#relink-pdf-dialog'));
});

test('source/cloud/signed URL renewal/rename handoffs protect the canonical page from native initialization',()=>{
  const b={...record,type:'online',url:'https://example.test/book.pdf'};
  const signed=(name,signature)=>'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+'b'.repeat(43)+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/'+name+'.pdf?X-Amz-Signature='+signature.repeat(64);
  const urls=[b.url,signed('book','c'),signed('book','d'),signed('renamed','e'),b.url];
  let current={...b,progress:{version:2,page:45,updatedAt:1000},nativeProgressSample:{page:45,stamp:10}};
  let stamp=10;
  for(let i=1;i<urls.length;i++){
    const previousKey=edgePdfRecordId(urls[i-1]),targetKey=edgePdfRecordId(urls[i]);
    const old={page:current.progress.page,stamp};
    const targetBaseline=i===urls.length-1?{page:45,stamp:10}:null;
    const samples=new Map([[previousKey,old]]);if(targetBaseline)samples.set(targetKey,targetBaseline);
    const before=current.progress.page;
    current=prepareReaderHandoff(current,urls[i],i===urls.length-1?null:{path:new URL(urls[i]).origin+new URL(urls[i]).pathname,nativeKey:targetKey,scope:'scope'},samples);
    assert.equal(current.url,b.url);
    assert.equal(new URL(readingUrl({...current,url:urls[i]})).hash,'#page='+before);
    current=applyNativeProgress([current],new Map([[previousKey,old],[targetKey,{page:1,stamp:++stamp}]]))[0];
    assert.equal(current.progress.page,before);
    current=applyNativeProgress([current],new Map([[previousKey,{page:2,stamp:++stamp}],[targetKey,{page:1,stamp:++stamp}]]))[0];
    assert.equal(current.progress.page,before);
    current=applyNativeProgress([current],new Map([[targetKey,{page:before,stamp:++stamp}]]))[0];
    assert.equal(current.progress.page,before);
    current=applyNativeProgress([current],new Map([[targetKey,{page:before+3,stamp:++stamp}]]))[0];
    assert.equal(current.progress.page,before+3);
    current=applyNativeProgress([current],new Map([[targetKey,{page:before-1,stamp:++stamp}]]))[0];
    assert.equal(current.progress.page,before-1);
  }
  current=applyNativeProgress([current],new Map([[edgePdfRecordId(b.url),{page:1,stamp:++stamp}]]))[0];
  assert.equal(current.progress.page,1,'genuine backward reading to page one after restore must work');
});
