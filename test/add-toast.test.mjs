import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {createToast} from '../src/toast.mjs';
import {setLocale} from '../src/i18n.mjs';

function clock(){
  let next=0;const tasks=new Map();
  return {tasks,setTimeout(fn,delay){const id=++next;tasks.set(id,{fn,delay});return id;},clearTimeout(id){tasks.delete(id);},
    fire(id){const task=tasks.get(id);tasks.delete(id);task?.fn();}};
}
test('addition toast is one non-modal accessible floating message; latest wins and timer is reset',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const timer=clock();
  const toast=createToast(doc,{timer});
  const root=doc.querySelector('#add-toast');
  const message=root.querySelector('[data-toast-message]');
  const input=doc.querySelector('#online-url');
  doc.querySelector('#view-add').hidden=false;doc.querySelector('#add-link-fields').hidden=false;
  input.focus();
  assert.equal(root.hidden,true);
  assert.equal(doc.querySelector('#add-status'),null);
  toast.success('添加成功');
  assert.equal(root.hidden,false);
  assert.equal(root.dataset.kind,'success');
  assert.equal(message.textContent,'添加成功');
  assert.equal(doc.activeElement,input);
  assert.equal(message.getAttribute('role'),'status');
  const [first]=timer.tasks.keys();
  assert.equal(timer.tasks.get(first).delay,2000);
  toast.clearError();
  assert.equal(root.hidden,false);
  toast.success('添加成功');
  assert.equal(timer.tasks.has(first),false);
  assert.equal(timer.tasks.size,1);
  const [second]=timer.tasks.keys();
  timer.fire(second);
  assert.equal(root.dataset.leaving,'true');
  assert.equal(root.hidden,false);
  toast.error('该记录已存在');
  assert.equal(root.dataset.leaving,undefined);
  assert.equal(root.dataset.kind,'error');
  assert.equal(message.textContent,'该记录已存在');
  assert.equal(timer.tasks.size,1);
  assert.equal([...timer.tasks.values()][0].delay,5000);
  root.querySelector('[data-toast-close]').click();
  assert.equal(root.hidden,true);
  assert.equal(timer.tasks.size,0);
  toast.error('失败');toast.clearError();
  assert.equal(root.hidden,true);
  toast.success('添加成功');
  timer.fire([...timer.tasks.keys()][0]);
  timer.fire([...timer.tasks.keys()][0]);
  assert.equal(root.hidden,true);
  assert.equal(message.textContent,'');
});
test('toast localizes accessible close action',async()=>{
  setLocale('en');
  try{
    const doc=new JSDOM('<body></body>').window.document;
    createToast(doc,{timer:clock()});
    assert.equal(doc.querySelector('[data-toast-close]').getAttribute('aria-label'),'Close');
  }finally{setLocale('zh-CN');}
});

test('quota toast is a dismissible six-second warning with a subscription action, not a failure',()=>{
 const doc=new JSDOM('<body></body>').window.document;
 const timer=clock(),toast=createToast(doc,{timer});
 toast.warning('已添加到本地','云存储空间不足，PDF 暂未上传。');
 const root=doc.querySelector('#add-toast');
 assert.equal(root.dataset.kind,'warning');
 assert.equal(root.querySelector('[data-toast-message]').textContent,'已添加到本地');
 assert.match(root.querySelector('[data-toast-detail]').textContent,/空间不足/);
 assert.equal(root.querySelector('a').href,'https://swordlab.dev/console/orna/subscription/');
 assert.equal(root.querySelector('a').hidden,false);
 assert.equal([...timer.tasks.values()][0].delay,6000);
 toast.success('添加成功');assert.equal(root.querySelector('a').hidden,true);
});
