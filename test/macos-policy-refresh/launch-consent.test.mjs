import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseEdgeLaunchConsent} from './launch-consent.mjs';

const lines=[
 {text:'“Microsoft Edge” is an app',x:512,y:238},
 {text:'downloaded from the Internet.',x:512,y:255},
 {text:'Are you sure you want to open it?',x:512,y:271},
 {text:'Homebrew Cask downloaded this file on',x:512,y:295},
 {text:'November 23, 2026. Apple checked it for',x:512,y:310},
 {text:'malicious software and none was',x:512,y:324},
 {text:'detected.',x:512,y:338},
 {text:'Cancel',x:453,y:374},
 {text:'Open',x:571,y:374}
];
test('recognizes only the normal first-open consent for verified Edge',()=>{
 assert.deepEqual(chooseEdgeLaunchConsent(lines),{x:571,y:374});
});
test('never accepts verification progress, other apps, malware warnings or unrelated Open controls',()=>{
 for(const modified of [
  [{text:'Verifying “Microsoft Edge”…',x:512,y:220}],
  lines.map(l=>({...l,text:l.text.replace('Microsoft Edge','Other app')})),
  lines.filter(l=>!l.text.includes('malicious software and none was')),
  lines.map(l=>({...l,text:l.text.replace('none was','malware was')})),
  lines.filter(l=>l.text!=='Cancel'),
  lines.map(l=>l.text==='Open'?{...l,y:99}:l),
  [...lines,{text:'Open',x:800,y:600}]
 ])assert.equal(chooseEdgeLaunchConsent(modified),null);
});

test('codesign verifies the pinned identity and sealed links without imposing sideband restrictions on a vendor bundle',async()=>{
 const {edgeSignatureVerificationArgs}=await import('./launch-consent.mjs');
 const args=edgeSignatureVerificationArgs();
 assert.deepEqual(args,[
  '--verify','--strict=symlinks','-R',
  '=anchor apple generic and identifier "com.microsoft.edgemac" and certificate leaf[subject.OU] = "UBF8T346G9"',
  '/Applications/Microsoft Edge.app'
 ]);
});
