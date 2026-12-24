import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createReaderOutline} from '../src/reader/outline.mjs';

const items=[
 {title:'First chapter',page:1,children:[{title:'A section with a long title',page:2,children:[]}]},
 {title:'Second chapter',page:7,children:[{title:'Nested heading',page:null,children:[{title:'A subsection',page:8,children:[]}]}]}
];
test('outline separates navigation from expansion and reveals active ancestors without reopening on every scroll',()=>{
 const dom=new JSDOM('<ul id="outline"></ul>'),root=dom.window.document.getElementById('outline'),jumps=[];
 try{
  const tree=createReaderOutline(root,items,{jump:n=>jumps.push(n),translate:x=>x});
  tree.select(2);
  const rows=root.querySelectorAll('.outline-link'),toggles=root.querySelectorAll('.outline-expand');
  assert.equal(root.querySelector('[data-page]'),null,'the page selector must only match rendered PDF slots');
  assert.equal(rows[2].dataset.destination,'7');
  assert.equal(rows[1].getAttribute('aria-current'),'location');
  assert.equal(toggles[0].getAttribute('aria-expanded'),'true');
  assert.equal(toggles[1].getAttribute('aria-expanded'),'false');
  toggles[0].click();assert.deepEqual(jumps,[]);
  assert.equal(toggles[0].getAttribute('aria-expanded'),'false');
  tree.select(2);assert.equal(toggles[0].getAttribute('aria-expanded'),'false');
  tree.select(8);
  assert.equal(toggles[1].getAttribute('aria-expanded'),'true');
  assert.equal(toggles[2].getAttribute('aria-expanded'),'true');
  assert.equal(rows[3].getAttribute('aria-current'),'location');
  rows[3].click();assert.deepEqual(jumps,[8]);
  assert.equal(root.querySelectorAll('[aria-current="location"]').length,1);
  assert.equal(root.querySelector('.outline-heading').textContent,'Nested heading');
 }finally{dom.window.close();}
});
test('no chapter is selected before its destination and PDF titles are plain text',()=>{
 const dom=new JSDOM('<ul id="outline"></ul>'),root=dom.window.document.querySelector('ul');
 try{
  const tree=createReaderOutline(root,[{title:'<img onerror=evil()>',page:3,children:[]}],{jump:()=>{}});
  tree.select(1);assert.equal(root.querySelector('[aria-current]'),null);
  assert.equal(root.querySelector('img'),null);
  tree.select(3);assert.equal(root.querySelector('[aria-current]').textContent,'<img onerror=evil()>');
 }finally{dom.window.close();}
});
