import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {setLocale} from '../src/i18n.mjs';
import {installCategoryShelves} from '../src/category-shelves.mjs';

function fixture(){
  const doc=new JSDOM('<section hidden></section>').window.document,root=doc.querySelector('section');
  return {root,update:installCategoryShelves(root),find:q=>root.querySelector(q),list:q=>[...root.querySelectorAll(q)]};
}
const categories=['reading','science','art','empty','history','code'].map(id=>({id,name:id}));
const book=(shelfId,id,fields={})=>({shelfId,id,tracked:true,kind:'pdf',url:'https://example.org/'+id+'.pdf',title:id,...fields});
const sample=[book('code','c'),book('reading','r'),book('science','s'),book('art','a'),book('history','h')];

test('only nonempty saved categories appear, in library order, with at most three actual covers each',()=>{
  const {root,find,list,update}=fixture(),loads=[];
  const records=[book('empty','ghost',{tracked:false}),...sample,book('art','a2'),book('science','s2'),
    book('science','s3'),book('science','last',{firstOpenedAt:1,lastOpenedAt:1000})];
  const options={loadCover:async b=>{loads.push(b.id);return null;}};
  update(categories,records,options);
  assert.equal(root.hidden,false);
  assert.deepEqual(list('.shelf-stack').map(b=>b.dataset.shelf),['reading','science','art','history']);
  assert.deepEqual(list('.shelf-stack').map(b=>b.querySelectorAll('.o-cover').length),[1,3,2,1]);
  assert.equal(find('[data-shelf=science] .o-cover:last-child').textContent,'last');
  assert.equal(find('[data-shelf=science] .shelf-meta span').textContent,'4 本');
  assert.equal(find('.shelf-meta strong').textContent,'未分类');
  assert.equal(loads.length,7);
  assert.ok(!loads.includes('ghost')&&!loads.includes('c'));
  update(categories,records,options);
  assert.equal(loads.length,7);
  find('.shelf-all').click();
  assert.equal(list('.shelf-stack').length,5);
  assert.equal(loads.length,8);
  assert.equal(find('.shelf-all').getAttribute('aria-expanded'),'true');
  find('[data-shelf=code]').click();
  assert.equal(find('.shelf-books [data-book]').dataset.book,'c');
  find('.shelf-breadcrumb button').click();
  assert.equal(list('.shelf-stack').length,5);
  assert.equal(root.ownerDocument.activeElement.dataset.shelf,'code');
  find('.shelf-all').click();
  assert.equal(list('.shelf-stack').length,4);
  update(categories,[records[0]],options);
  assert.ok(root.hidden);
  assert.equal(list('button').length,0);
});

test('detail paging, refresh, rename and removal follow the active category without stale books',()=>{
  const {find,list,update}=fixture();
  const books=Array.from({length:5},(_,i)=>book('science','s'+i,{firstOpenedAt:10-i}));
  const records=[...books,book('art','other')];
  update(categories,records);
  assert.equal(find('.shelf-all'),null);
  find('[data-shelf=science]').click();
  assert.deepEqual(list('[data-book]').map(b=>b.dataset.book),['s0','s1','s2','s3']);
  assert.equal(find('.o-book-detail').textContent,'待读');
  assert.ok(find('.shelf-pager button').disabled);
  find('.shelf-pager button:last-child').click();
  const renamed=[{id:'science',name:'<b>New</b>'},categories[2]];
  update(renamed,records);
  assert.equal(find('.shelf-breadcrumb h2').textContent,'<b>New</b>');
  assert.equal(find('.shelf-breadcrumb h2 b'),null);
  assert.equal(find('[data-book]').dataset.book,'s4');
  assert.ok(find('.shelf-pager button:last-child').disabled);
  update(renamed,records.slice(1));
  assert.equal(find('.shelf-pager'),null);
  assert.equal(list('[data-book]').length,4);
  update([categories[2]],[records.at(-1)]);
  assert.equal(find('[data-book]'),null);
  assert.equal(find('.shelf-stack').dataset.shelf,'art');
});

test('book actions use saved progress, preserve in-flight opens and recover from a failed open',async()=>{
  const {find,update}=fixture(),called=[],errors=[];
  let fail;
  const options={onOpen:b=>{called.push(b.id);return new Promise((_,reject)=>{fail=reject;});},onError:m=>errors.push(m)};
  const books=[book('science','pdf',{title:'<em>PDF</em>',progress:{page:27,pageCount:90}}),
    book('science','web',{kind:'web',readingStatus:'finished'})];
  update(categories,books,options);
  find('.shelf-stack').click();
  assert.equal(find('[data-book=pdf] .o-book-detail').textContent,'30%');
  assert.equal(find('[data-book=web] .o-book-detail').textContent,'已读完');
  assert.equal(find('.o-book-name em'),null);
  const tile=find('[data-book=pdf]');
  tile.click();
  update(categories,books,options);
  find('[data-book=pdf]').click();
  assert.deepEqual(called,['pdf']);
  fail(Error('记录不存在。'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(errors.length,1);
  assert.equal(find('[data-book=pdf]').disabled,false);
  update(categories,[],options);
  tile.click();
  assert.deepEqual(called,['pdf']);
});

test('late thumbnails cannot leak into another shelf and their object URLs are released',async t=>{
  const {find,update}=fixture(),released=[],pending=[];
  t.mock.method(URL,'revokeObjectURL',url=>released.push(url));
  const options={loadCover:b=>new Promise(resolve=>pending.push(resolve))};
  update(categories,[sample[0]],options);
  update(categories,[sample[1]],options);
  pending[0]('blob:old');
  pending[1]('blob:current');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(find('img').src,'blob:current');
  assert.deepEqual(released,['blob:old']);
  find('img').dispatchEvent(new (find('img').ownerDocument.defaultView.Event)('error'));
  assert.deepEqual(released,['blob:old','blob:current']);
  assert.equal(find('.o-lettering').textContent,'r');
});

test('shelf labels and expand/collapse actions follow the interface language',()=>{
  try{
    for(const [lang,title,less] of [['en','Bookshelves','Show less'],['ja','カテゴリー別の本棚','折りたたむ'],['zh-TW','分類書架','收起']]){
      setLocale(lang);
      const {find,update}=fixture();
      update(categories,sample);
      assert.equal(find('h2').textContent,title);
      find('.shelf-all').click();
      assert.equal(find('.shelf-all').textContent,less);
    }
  }finally{setLocale('zh-CN');}
});
