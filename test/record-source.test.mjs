import test from 'node:test';
import assert from 'node:assert/strict';
import {shortRecordSource,copyRecordSource} from '../src/record-source.mjs';

test('source display is compact without modifying the original address',()=>{
  const local='file:///Users/reader/Documents/Research/NVMe-over-Fabrics-Architecture-and-Performance-Evaluation.pdf';
  const remote='https://example.org/research/long/path/with/metadata/document.pdf?token=example#page=5';
  assert.match(shortRecordSource(local),/^…\/Research\/NVMe.*\.pdf$/);
  assert.ok(shortRecordSource(local).length<local.length);
  assert.equal(shortRecordSource(remote),'example.org/…/document.pdf');
  assert.equal(shortRecordSource('file:///Users/reader/Reading%20Notes.pdf'),'…/reader/Reading Notes.pdf');
  assert.equal(shortRecordSource(''),'');
  assert.equal(shortRecordSource('https://example.org/'),'example.org');
});
test('copy writes the exact original address, including escapes, query and fragment',async()=>{
  const url='https://example.org/a%20b.pdf?download=1#page=3';
  const written=[];
  await copyRecordSource(url,{writeText:async text=>written.push(text)});
  assert.deepEqual(written,[url]);
  await assert.rejects(copyRecordSource('',{writeText:async()=>assert.fail('must not copy missing source')}));
  await assert.rejects(copyRecordSource(url,{writeText:async()=>{throw Error('denied')}}),/denied/);
});
