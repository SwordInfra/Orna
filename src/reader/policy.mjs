// The authoritative expiry is returned with the existing account settings.
// Do not infer Reader eligibility from Cloud Sync or the Console user agent.
export const READER_OFFLINE_MAX_MS=60*60*1000;
export function readerPolicyFromSettings(remote,now=Date.now()){
  const expires=remote?.reader_entitled_until;
  if(typeof remote?.reader_enabled!=='boolean'||!Number.isSafeInteger(expires)||expires<=now)return null;
  return {enabled:remote.reader_enabled,validUntil:Math.min(expires,now+READER_OFFLINE_MAX_MS)};
}
export function readerEnabled(policy,kind,now=Date.now()){
  return Number.isSafeInteger(policy?.validUntil)&&policy.validUntil>now&&
    (kind==='chrome'||kind==='edge'&&policy.enabled===true);
}
export function matchingReaderSource(a,b){
  try{
    const x=new URL(a),y=new URL(b);
    if(!['http:','https:','file:'].includes(x.protocol)||x.username||x.password||y.username||y.password)return false;
    x.hash='';y.hash='';
    return x.href===y.href;
  }catch{return false;}
}
