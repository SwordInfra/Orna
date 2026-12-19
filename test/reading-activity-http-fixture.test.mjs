import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadingActivityFixture} from './reading-activity-http-fixture.mjs';

test('real browser account fixture accepts only daily activity, sums distinct active days and makes retries idempotent',()=>{
  const fixture=createReadingActivityFixture(),date='2026-12-19';
  assert.deepEqual(fixture.sync({date}),{reset_version:0,summaries:[]});
  const input={date,reset_version:0,mutation_id:crypto.randomUUID(),deltas:[{date,seconds:30}]};
  const first=fixture.sync(input);
  assert.equal(first.ack,input.mutation_id);
  assert.deepEqual(fixture.sync(input),first);
  const other=fixture.sync({...input,mutation_id:crypto.randomUUID(),deltas:[{date,seconds:20},{date:'2026-12-18',seconds:10}]});
  assert.deepEqual(other.summaries.find(row=>row.period==='ALL'),{period:'ALL',read_seconds:60,active_days:2});
  assert.throws(()=>fixture.sync({...input,device_id:'A'}));
  assert.throws(()=>fixture.sync({...input,deltas:[{date,seconds:30,document_id:'test'}]}));
  assert.throws(()=>fixture.sync({...input,mutation_id:crypto.randomUUID(),deltas:[{date,seconds:10},{date,seconds:10}]}));
  assert.deepEqual(fixture.sync({date}).summaries,other.summaries);
});
