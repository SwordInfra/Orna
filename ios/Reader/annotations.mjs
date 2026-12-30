import {createHighlightIndex} from './highlight-index.mjs';
import {documentIdentity,fingerprintPattern,validSnapshot} from '../../src/reader/annotation-data.mjs';

// Call after the first paint, with the byte length captured before PDF.js
// transfers its buffer. The native reader hashes this identity and checks it
// against the response. The page never supplies a record key or a URL.
export async function readHighlights({pdf,byteLength,send,signal}){
  if(signal.aborted||!Number.isSafeInteger(byteLength)||byteLength<1||
    !Number.isInteger(pdf?.numPages)||pdf.numPages<1||!Array.isArray(pdf.fingerprints))return null;
  try{
    const identity=documentIdentity(pdf,byteLength);
    const raw=await send('annotations',{identity});
    if(signal.aborted||typeof raw!=='string'||raw.length>32768||identity!==documentIdentity(pdf,byteLength))return null;
    const snapshot=JSON.parse(raw);
    if(!validSnapshot(snapshot)||Object.keys(snapshot).length!==3)return null;
    const {version,items,fingerprint}=snapshot;
    const empty=fingerprint===null&&version===0&&items.length===0;
    if(!empty&&(typeof fingerprint!=='string'||!fingerprintPattern.test(fingerprint)))return null;
    if(items.some(item=>item.rects.some(([page])=>page>pdf.numPages)))return null;
    return {version,items};
  }catch{return null;}
}

// Own one snapshot for this open PDF. Repaints, layout changes and repeated
// consumers share a single bridge call. Only the native transport retries.
export function readerHighlights({pdf,byteLength,signal,send,isActive}){
  let request,identity,index=null,settled=false;
  const active=()=>!signal.aborted&&identity===documentIdentity(pdf,byteLength);
  signal.addEventListener('abort',()=>{index=null;},{once:true});
  async function load(){
    identity=documentIdentity(pdf,byteLength);
    const snapshot=await readHighlights({pdf,byteLength,signal,send});
    if(snapshot&&active()){
      index=createHighlightIndex({pdf,items:snapshot.items,signal,isActive});
    }
  }
  return {
    get index(){
      // A torn-down PDF.js proxy must never fail the main page renderer.
      try{return index&&active()?index:null;}catch{return null;}
    },
    get settled(){return settled;},
    presented(){
      if(!signal.aborted)request??=load().catch(()=>{}).finally(()=>{settled=true;});
      return request;
    }
  };
}
