import test from 'node:test';
import assert from 'node:assert/strict';
import {findOwnedEdgePid} from './process.mjs';
const exe='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const dir='/private/var/folders/runner/orna/browser';
test('selects only the browser root owning the exact disposable directory',()=>{
 const rows=[
  '1 '+exe+' --no-first-run',
  '2 '+exe+' --user-data-dir='+dir+'-other',
  '3 '+exe+' --type=renderer --user-data-dir='+dir,
  '4 '+exe+' Helper --user-data-dir='+dir+' --type=gpu-process',
  '  42 '+exe+' --user-data-dir='+dir+' --remote-debugging-port=0 about:blank'
 ];
 assert.equal(findOwnedEdgePid(rows.join('\n'),exe,dir),42);
 assert.equal(findOwnedEdgePid(rows.slice(0,4).join('\n'),exe,dir),null);
 assert.throws(()=>findOwnedEdgePid([rows[4],rows[4].replace('42','43')].join('\n'),exe,dir),/Multiple/);
});
