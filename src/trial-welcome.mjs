export async function installTrialWelcome(doc=document,api=chrome,{navigate=path=>doc.defaultView.location.replace(path)}={}){
  let enabled=false;
  try{const response=await api.runtime.sendMessage({namespace:'swordlab-account',type:'billing-config'});enabled=response?.ok===true&&response.enabled===true;}catch{}
  if(!enabled){navigate('library.html');return false;}
  doc.getElementById('trial-card').hidden=false;
  doc.getElementById('trial-skip').onclick=()=>navigate('library.html');
  doc.getElementById('trial-start').onclick=()=>navigate('account.html#trial');
  return true;
}
