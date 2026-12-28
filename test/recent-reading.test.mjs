import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createEnrolledBook} from '../src/core.mjs';
import {paginateRecords} from '../src/record-pagination.mjs';
import {setLocale} from '../src/i18n.mjs';
import {recentReadingAt,renderRecentReading} from '../src/recent-reading.mjs';

const now=new Date(2026,11,27,13,20).getTime(),minute=60000;
const root=()=>new JSDOM('<div id="activity-recent"></div>').window.document.querySelector('div');
function book(id,minutes,fields={}){
  const url='https://example.org/'+id+'.pdf';
  return {id,url,tracked:true,kind:'pdf',title:id,firstOpenedAt:now-10*86400000,lastOpenedAt:now,lastReadAt:now-minutes*minute,...fields};
}

test('enrollment, metadata extraction, renames and sync timestamps do not count as reading',()=>{
  const fresh=createEnrolledBook({url:'https://example.org/new.pdf'},now,'reading');
  assert.equal(recentReadingAt({...fresh,pdfMetadata:{url:fresh.url,pageCount:200},updatedAt:now}),0);
  assert.equal(recentReadingAt({...fresh,readingStatus:'reading',libraryFieldTimes:{reading_status:now}}),0);
  assert.equal(recentReadingAt({...fresh,readSeconds:8,lastOpenedAt:now+5}),0);
  assert.equal(recentReadingAt(book('restored',10,{lastReadAt:undefined,progress:{page:55,updatedAt:now}})),0);
  assert.equal(recentReadingAt(book('advanced',10,{progress:{page:5,operationAt:now-minute}})),now-minute);
  assert.equal(recentReadingAt(book('reborn',10,{firstOpenedAt:now,progress:{page:5,operationAt:now-minute}})),0);
  assert.equal(recentReadingAt(book('other',1,{tracked:false})),0);
});

test('two devices agree at the four-book cutoff and in All despite local tab opens, paths and IDs',()=>{
  for(const reverse of [false,true]){
    const books=['e','b','a','d','c'].map((title,i)=>book(title,10,{
      id:String(reverse?4-i:i),lastOpenedAt:now-(reverse?i:4-i),
      type:'local',cloudLocalId:title,url:'file:///'+(reverse?4-i:i)+'.pdf'
    }));
    books.push(book('z',5,{kind:'web'}),book('f',10,{type:'local',cloudLocalId:'f'}));
    const area=root();
    renderRecentReading(area,books,{now});
    const visible=[...area.querySelectorAll('button')].map(b=>books.find(x=>x.id===b.dataset.book).title);
    assert.deepEqual(visible,['z','a','b','c']);
    assert.deepEqual(paginateRecords(books,1,4,recentReadingAt).items.map(b=>b.title),visible);
    for(const item of books){item.type='online';item.url='https://example.org/'+item.title+'.pdf';}
    assert.deepEqual(paginateRecords(books,1,4,recentReadingAt).items.map(b=>b.title),visible);
  }
});

test('recent books are independent of filters and use the latest reading operation, with at most three cover requests',async()=>{
  const area=root(),loads=[];
  const current=book('one',300,{title:'<b>一</b>',progress:{page:128,operationAt:now-12*minute}});
  const records=[book('five',5000),book('three',1440),book('ghost',0,{tracked:false}),book('two',120),
    ...Array.from({length:50},(_,i)=>book('new'+i,0,{firstOpenedAt:now,lastReadAt:undefined})),current,book('four',1500)];
  const ids=records.map(b=>b.id);
  const options={now,coverStatuses:{one:{url:current.url,pageCount:320}},loadCover:async b=>{loads.push(b.id);return null;}};
  renderRecentReading(area,records,options);
  assert.deepEqual([...area.querySelectorAll('button')].map(b=>b.dataset.book),['one','two','three','four']);
  assert.deepEqual(ids,records.map(b=>b.id));
  assert.equal(area.querySelector('.o-lead .o-feature-name').textContent,current.title);
  assert.equal(area.querySelector('.o-feature-name b'),null);
  assert.equal(area.querySelector('.o-time').textContent,'12 分钟前');
  assert.equal(area.querySelector('.o-pages span').textContent,'第 128 / 320 页');
  assert.equal(area.querySelector('.o-pages b').textContent,'40%');
  assert.equal(area.querySelector('.o-track i').style.width,'40%');
  assert.equal(area.querySelector('.o-cta').textContent,'继续阅读');
  assert.match(area.querySelector('[data-book=three] .o-book-detail').textContent,/昨天/);
  assert.deepEqual([...area.querySelectorAll('.o-mini .o-cover')].map(c=>c.dataset.art),['3','0','5']);
  assert.deepEqual(loads,['two','three','four']);
  renderRecentReading(area,records,{...options,now:now+minute});
  assert.equal(area.querySelector('.o-time').textContent,'13 分钟前');
  assert.equal(loads.length,3);
});

test('no fabricated total, progress for a webpage, or item when the shelf contains only new books',()=>{
  const area=root();
  let opened=0;
  renderRecentReading(area,[book('new',0,{firstOpenedAt:now,lastReadAt:undefined})],{now,onGuide:()=>opened++});
  assert.equal(area.querySelectorAll('button[data-book]').length,0);
  const guide=area.querySelector('.o-empty button');
  assert.equal(guide.textContent,'查看使用引导');
  guide.click();
  assert.equal(opened,1);
  renderRecentReading(area,[book('old',1,{progress:{page:58}})],{now,coverStatuses:{old:{url:'https://other.test/',pageCount:80}}});
  assert.equal(area.querySelector('.o-pages').textContent,'第 58 页');
  assert.equal(area.querySelector('.o-track'),null);
  try{
    setLocale('en');
    renderRecentReading(area,[book('web',2,{kind:'web'}),book('done',3,{readingStatus:'finished'})],{now});
    assert.equal(area.querySelector('.o-pages'),null);
    assert.equal(area.querySelector('.o-cta').textContent,'Continue reading');
    assert.match(area.querySelector('.o-book-detail').textContent,/Finished/);
  }finally{setLocale('zh-CN');}
});

test('cover reads ignore stale results, release object URLs and recover after a matching status change',async t=>{
  const area=root(),revoked=[],pending=[];
  t.mock.method(URL,'revokeObjectURL',url=>revoked.push(url));
  const options={now,loadCover:()=>new Promise(resolve=>pending.push(resolve))};
  const books=[book('one',1),book('two',2)];
  renderRecentReading(area,books,options);
  renderRecentReading(area,books,{...options,coverStatuses:{two:{state:'ready'}}});
  pending[0]('blob:old');
  pending[1]('blob:current');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(revoked,['blob:old']);
  const image=area.querySelector('.o-cover img');
  assert.equal(image.src,'blob:current');
  image.dispatchEvent(new area.ownerDocument.defaultView.Event('load'));
  assert.deepEqual(revoked,['blob:old','blob:current']);
});

test('a sync reorder keeps keyboard focus on the same book without taking focus from other controls',()=>{
  const area=root(),doc=area.ownerDocument;
  const update=minutes=>renderRecentReading(area,[book('one',1),book('two',minutes)],{now});
  update(2);
  const tile=area.querySelector('.o-mini');
  tile.focus();
  update(0);
  assert.equal(doc.activeElement,tile);
  assert.ok(tile.classList.contains('o-lead'));
  const other=doc.body.appendChild(doc.createElement('button'));
  other.focus();
  update(2);
  assert.equal(doc.activeElement,other);
});

test('one click opens the selected record, concurrent clicks are ignored, and failed opens can retry',async()=>{
  const area=root(),calls=[],errors=[];
  let fail;
  const options={now,onOpen:b=>{calls.push(b.id);return new Promise((_,reject)=>{fail=reject;});},onError:m=>errors.push(m)};
  renderRecentReading(area,[book('one',1),book('two',2)],options);
  const tile=area.querySelector('.o-mini');
  tile.querySelector('.o-cover').click();tile.click();
  // While opening, a cloud progress event reorders the same record.
  renderRecentReading(area,[book('one',1),book('two',0,{title:'renamed'})],options);
  assert.equal(area.querySelector('.o-feature-name').textContent,'renamed');
  area.querySelector('.o-lead').click();
  assert.deepEqual(calls,['two']);
  fail(Error('记录不存在。'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,['无法打开文件：记录不存在。']);
  area.querySelector('.o-lead').click();
  assert.deepEqual(calls,['two','two']);
  renderRecentReading(area,[],options);
  fail(Error('scope changed'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(errors.length,1);
  tile.click();
  assert.equal(calls.length,2);
});

test('short CJK fallback titles can stack without relying on vertical font metrics',()=>{
  const area=root();
  const rows=[book('a',1),book('b',2),book('c',3),book('d',4,{title:'瓦尔登湖'})];
  renderRecentReading(area,rows,{now});
  const caption=()=>area.querySelector('.o-cover[data-art="5"] .o-lettering');
  assert.equal(caption().textContent,'瓦尔登湖');
  assert.ok(caption().classList.contains('is-stacked'));
  for(const title of ['Walden','一次很长很长的旅行']){
    renderRecentReading(area,[...rows.slice(0,3),{...rows[3],title}],{now});
    assert.equal(caption().textContent,title);
    assert.ok(!caption().classList.contains('is-stacked'));
  }
});
