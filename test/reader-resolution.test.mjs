import test from 'node:test';
import assert from 'node:assert/strict';
import {watchReaderResolution} from '../src/reader/resolution.mjs';

test('tracks repeated resolution changes even when the media query does not notify, and stops on close',()=>{
 let dpr=1,check,ticks=0,removed=0,listener,cleared=false;
 const changes=[];
 const stop=watchReaderResolution({read:()=>dpr,changed:value=>changes.push(value),
  matchMedia:()=>({addEventListener(type,fn){listener=fn;},removeEventListener(){removed++;}}),
  start:fn=>{check=fn;return 1;},stop:()=>{cleared=true;}});
 dpr=1.25;listener();check();
 dpr=2.5;check();check();
 dpr=1;listener();
 assert.deepEqual(changes,[1.25,2.5,1]);
 stop();dpr=2;check();listener();
 assert.deepEqual(changes,[1.25,2.5,1]);assert.equal(cleared,true);assert.ok(removed>=3);
});
