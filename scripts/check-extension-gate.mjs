import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
export function assertExtensionGate(results){
  for(const name of ['package','validate','real-edge','real-chrome','upgrade-retention','independent-smoke']){
    assert.equal(results?.[name]?.result,'success','Required acceptance dependency did not pass: '+name);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  assertExtensionGate(JSON.parse(process.env.ORNA_GATE_RESULTS));
  console.log('PASS: package, validation, real Edge/Chrome, independent hosts and upgrade retention');
}
