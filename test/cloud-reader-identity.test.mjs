import test from 'node:test';
import assert from 'node:assert/strict';
import {matchTrackedPdfTab,cloudReaderPath} from '../src/core.mjs';
import {matchVisualBook} from './legacy-native/browser/chrome-visual-progress.mjs';
const signed='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+'b'.repeat(43)+'/12345678-1234-1234-1234-123456789abc/book.pdf?X-Amz-Signature='+'c'.repeat(64);
const book={id:'a',tracked:true,kind:'pdf',type:'online',url:'https://example.test/book.pdf',cloudReader:{path:cloudReaderPath(signed),scope:'account-a'},progress:{version:2,page:8,updatedAt:100}};
const tab={id:7,url:signed+'#page=8',active:true,status:'complete'};
test('shared PDF matcher recognizes original and rotated signed URLs only for current scope',()=>{
  assert.equal(matchTrackedPdfTab([book],tab,'account-a'),book);
  assert.equal(matchVisualBook([book],tab,'account-a'),book);
  assert.equal(matchTrackedPdfTab([book],{...tab,url:signed.replace('c'.repeat(64),'d'.repeat(64))},'account-a'),book);
  for(const scope of [null,'account-b'])assert.equal(matchTrackedPdfTab([book],tab,scope),null);
  assert.equal(matchTrackedPdfTab([book],{...tab,url:signed.replace('/user/','/other/')},'account-a'),null);
  assert.equal(matchTrackedPdfTab([book],{...tab,pendingUrl:book.url},'account-a'),null);
  assert.equal(matchTrackedPdfTab([book],{...tab,url:book.url},null),book);
});
