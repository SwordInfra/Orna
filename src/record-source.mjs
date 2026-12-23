// Formatting is presentation-only. Never use this value to navigate or copy.
function abbreviate(value,limit=36){
  const chars=Array.from(value);
  return chars.length<=limit?value:chars.slice(0,21).join('')+'…'+chars.slice(-12).join('');
}
function decode(value){try{return decodeURIComponent(value);}catch{return value;}}
export function shortRecordSource(address){
  if(!address)return '';
  try{
    const url=new URL(address);
    if(url.protocol==='file:'){
      const parts=url.pathname.split('/').filter(Boolean).map(decode);
      const name=abbreviate(parts.pop()||'');
      const directory=parts.pop();
      return (parts.length?'…/':'')+(directory?abbreviate(directory)+'/':'')+name;
    }
    if(url.protocol==='https:'||url.protocol==='http:'){
      const path=url.pathname==='/'?'':url.pathname;
      return url.host+(path.length>30?'/…/'+abbreviate(decode(path.split('/').filter(Boolean).pop()||'')):decode(path));
    }
  }catch{}
  return abbreviate(address);
}
export async function copyRecordSource(address,clipboard){
  if(typeof address!=='string'||!address)throw new Error('Missing source address');
  if(typeof clipboard?.writeText!=='function')throw new Error('Clipboard unavailable');
  await clipboard.writeText(address);
}
