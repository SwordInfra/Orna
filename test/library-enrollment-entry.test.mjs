import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
test('library opens records and exposes enrollment only in the popup',()=>{
 const doc=name=>new JSDOM(readFileSync('src/'+name+'.html','utf8')).window.document;
 const library=doc('library'),popup=doc('popup');
 assert.equal(library.querySelector('#view-add'),null);
 assert.equal(library.querySelector('[data-view="add"]'),null);
 assert.equal(library.querySelector('#view-records').hidden,false);
 assert.ok(popup.querySelector('#add-current'));
 assert.ok(popup.querySelector('#add-mode-toggle'));
 assert.ok(popup.querySelector('#add-category-picker'));
 assert.ok(popup.querySelector('#file-hint'));
});
