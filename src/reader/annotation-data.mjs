// Shared by the extension worker and the bundled iOS reader. No storage,
// browser APIs, or credentials belong in the document validation path.
export const documentIdentity=(pdf,byteLength)=>JSON.stringify([pdf.fingerprints,byteLength]);
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const validRect=r=>Array.isArray(r)&&r.length===5&&Number.isInteger(r[0])&&r[0]>=1&&r[0]<=10000000&&
  r.slice(1).every(x=>Number.isFinite(x)&&Math.abs(x)<=10000000)&&r[1]<r[3]&&r[2]<r[4];
const validItem=m=>m&&typeof m==='object'&&Object.keys(m).length===3&&typeof m.id==='string'&&idPattern.test(m.id)&&
  Number.isInteger(m.color)&&m.color>=0&&m.color<=3&&Array.isArray(m.rects)&&m.rects.length>=1&&m.rects.length<=512&&m.rects.every(validRect);
const fits=({items,version,fingerprint})=>items.length<=100&&
  JSON.stringify({items,version:version+1,fingerprint}).length<=32768; // all validated fields are ASCII

export {idPattern,fingerprintPattern,validItem,fits};

export function validSnapshot(remote){
  return Number.isSafeInteger(remote?.version)&&remote.version>=0&&Array.isArray(remote.items)&&
    remote.items.length<=100&&remote.items.every(validItem)&&
    new Set(remote.items.map(m=>m.id)).size===remote.items.length&&fits(remote);
}
