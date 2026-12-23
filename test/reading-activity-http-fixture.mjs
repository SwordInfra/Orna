// Strict, disposable browser fixture for the independent reading-activity
// endpoint. One instance represents one account, not one browser/device.
import assert from 'node:assert/strict';
import {periodsForDay,snapshotPeriods} from '../src/reading-activity.mjs';

const keys=(value,expected)=>assert.deepEqual(Object.keys(value).sort(),expected);
const dateValid=value=>typeof value==='string'&&/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function createReadingActivityFixture(){
  const rows=new Map(),receipts=new Map();
  return {sync(body){
    assert.ok(dateValid(body?.date),'valid activity snapshot date');
    const push=Object.hasOwn(body,'mutation_id');
    keys(body,push?['date','deltas','mutation_id','reset_version']:['date']);
    if(push){
      assert.match(body.mutation_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(body.reset_version,0);
      assert.ok(Array.isArray(body.deltas)&&body.deltas.length>=1&&body.deltas.length<=31);
      for(const delta of body.deltas){
        keys(delta,['date','seconds']);
        assert.ok(dateValid(delta.date)&&Number.isSafeInteger(delta.seconds)&&delta.seconds>0&&delta.seconds<=1000000000);
      }
      assert.equal(new Set(body.deltas.map(delta=>delta.date)).size,body.deltas.length);
      const previous=receipts.get(body.mutation_id);
      if(previous)assert.deepEqual(body.deltas,previous,'a retry must preserve its original deltas');
      else{
        for(const {date,seconds} of body.deltas){
          const first=!rows.has(date);
          for(const period of periodsForDay(date)){
            const row=rows.get(period)??{period,read_seconds:0,active_days:0};
            rows.set(period,{...row,read_seconds:row.read_seconds+seconds,active_days:row.active_days+Number(first)});
          }
        }
        receipts.set(body.mutation_id,structuredClone(body.deltas));
      }
    }
    return {reset_version:0,summaries:snapshotPeriods(body.date).map(period=>rows.get(period)).filter(Boolean),
      ...(push?{ack:body.mutation_id}:{})};
  }};
}
