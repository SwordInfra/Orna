import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
test('reader toolbar has three independent groups and no duplicate document title',()=>{
 const doc=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8')).window.document;
 assert.equal(doc.querySelector('#document-title'),null);
 const ids=id=>Array.from(doc.querySelectorAll('#'+id+' button,#'+id+' input,#'+id+' img'),n=>n.id);
 assert.deepEqual(ids('toolbar-left'),['brand-icon','outline-toggle','reading-back']);
 assert.equal(doc.getElementById('reading-back').disabled,true);
 assert.deepEqual(ids('toolbar-center'),['previous','page-number','next','zoom-out','zoom-in','fit']);
 assert.deepEqual(ids('toolbar-right'),['search-toggle','palette-toggle','chat-toggle']);
 for(const file of ['entry.mjs','view.mjs'])assert.doesNotMatch(readFileSync(new URL('../src/reader/'+file,import.meta.url),'utf8'),/document-title/);
});

test('scrollable reading surface suppresses its viewport focus outline without removing control focus',()=>{
 const css=readFileSync(new URL('../src/reader/view.css',import.meta.url),'utf8');
 const doc=new JSDOM('<style>'+css+'</style><div id="scroller" tabindex="0"></div><button>Next</button>').window.document;
 const surface=doc.getElementById('scroller');
 surface.focus();
 assert.equal(doc.defaultView.getComputedStyle(surface).outlineStyle,'none');
 assert.match(css,/button:focus-visible,input:focus-visible\s*\{\s*outline:2px solid/);
});
