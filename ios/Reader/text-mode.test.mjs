import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {textMode} from './text-mode.mjs';

test('retry only a failed extraction, preserving the current mode and size',async t=>{
  const {window}=new JSDOM('<input id="slider" value="1"><div id="scroller"><div id="pages">'+
    '<div data-page="1" data-rendered="true"></div></div></div>');
  t.after(()=>window.close());
  for(const [name,value] of Object.entries({document:window.document,innerWidth:393,
    MutationObserver:window.MutationObserver,ResizeObserver:class {observe(){} disconnect(){}}
  })){
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    t.after(()=>original?Object.defineProperty(globalThis,name,original):delete globalThis[name]);
    globalThis[name]=value;
  }
  let attempts=0;
  const pdf={async getPage(){
    return {
      getViewport:()=>({width:595,height:842}),
      async getTextContent(){
        if(!attempts++)throw Error('temporary read failure');
        return {items:[{str:'序',width:12,height:12,transform:[12,0,0,12,100,650]}]};
      }
    };
  }};
  const controller=new window.AbortController();
  const flow=textMode({pdf,signal:controller.signal,changed(){}});
  flow.set(true);
  flow.resize(26);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(flow.reason,'error');
  assert.equal(flow.unsupported,true);
  assert.equal(flow.visible,false);
  flow.retry();
  flow.retry();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts,2);
  assert.equal(flow.enabled,true);
  assert.equal(flow.reason,undefined);
  assert.equal(flow.visible,true);
  assert.equal(document.querySelector('#pages').style.getPropertyValue('--reading-size'),'26px');
  assert.equal(document.querySelector('.flowing p').textContent,'序');
  controller.abort();
  assert.equal(document.querySelector('.flow-text'),null);
});
