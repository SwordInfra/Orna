import {t} from './i18n.mjs';
import {UPDATE_STATE_KEY} from './native-update.mjs';

// One shared UI for the popup and full library. Only the Update buttons send
// the install command; checking, rendering and dismissing are read-only.
export function installNativeUpdateUI(doc=document,api=chrome){
 const manifest=api.runtime.getManifest();
 if(!manifest.key||!manifest.permissions?.includes('nativeMessaging'))return null;
 const header=doc.querySelector('header'),dialog=doc.querySelector('#about-dialog');
 if(!header||!dialog)return null;
 const banner=doc.createElement('section');
 banner.className='native-update-banner';banner.hidden=true;
 banner.innerHTML='<span data-status role="status" aria-live="polite"></span><button class="primary" data-install type="button"></button><button class="icon-button" data-dismiss type="button">×</button>';
 const about=doc.createElement('section');
 about.className='native-update-about';about.hidden=true;
 about.innerHTML='<strong></strong><p data-status role="status" aria-live="polite"></p><div><button class="outline" data-check type="button"></button><button class="primary" data-install type="button"></button></div><div class="native-host-update" hidden><span data-host-status role="status"></span><button class="outline" data-host-install type="button"></button></div>';
 header.after(banner);
 const details=dialog.querySelector('.about-details');
 if(details)details.after(about);else dialog.append(about);
 about.querySelector('strong').textContent=t('软件更新');
 about.querySelector('[data-check]').textContent=t('检查更新');
 const hostRow=about.querySelector('.native-host-update'),hostButton=about.querySelector('[data-host-install]');
 hostButton.textContent=t('更新 Native Host');
 banner.querySelector('[data-dismiss]').setAttribute('aria-label',t('关闭更新提示'));
 let state={},busy=false;
 function render(next=state){
  state=next;
  const available=Boolean(state.availableVersion);
  const updating=busy||state.updating;
  const dismissed=state.dismissedVersion===state.availableVersion;
  const message=state.updating?t('正在更新 Orna…'):state.error==='install'?t('更新失败，请重试。'):state.error==='check'?t('无法检查更新，请使用最新安装器修复。'):available?t('Orna {0} 可用',state.availableVersion):t('已是最新版本');
  banner.hidden=!state.supported||!available||dismissed;
  about.hidden=!state.supported;
  for(const box of [banner,about]){
   box.querySelector('[data-status]').textContent=message;
   const install=box.querySelector('[data-install]');
   install.textContent=t('立即更新');install.hidden=!available;install.disabled=Boolean(updating);
  }
  banner.querySelector('[data-dismiss]').disabled=Boolean(updating);
  about.querySelector('[data-check]').disabled=Boolean(updating);
  hostRow.hidden=!state.hostVersion;
  hostRow.querySelector('[data-host-status]').textContent=state.error==='hostInstall'?t('Native Host 更新失败，请重试。'):state.hostCheckError?t('无法检查 Native Host 更新。'):state.availableHostVersion?t('Native Host {0} 可用',state.availableHostVersion):t('Native Host {0}',state.hostVersion);
  hostButton.hidden=!state.availableHostVersion;hostButton.disabled=Boolean(updating);
 }
 async function send(type,version){
  try{
   const reply=await api.runtime.sendMessage({namespace:'orna-native-update',type,...(version?{version}:{})});
   if(reply?.state)render(reply.state);
   if(!reply?.ok&&type==='install')render({...state,error:'install',updating:false});
  }catch{if(type==='install'||type==='installHost')render({...state,error:type==='installHost'?'hostInstall':'install',updating:false});}
 }
 for(const box of [banner,about])box.querySelector('[data-install]').addEventListener('click',async()=>{
  if(busy||state.updating||!state.availableVersion)return;
  busy=true;render();try{await send('install',state.availableVersion);}finally{busy=false;render();}
 });
 hostButton.addEventListener('click',async()=>{
  if(busy||state.updating||!state.availableHostVersion)return;
  busy=true;render();try{await send('installHost',state.availableHostVersion);}finally{busy=false;render();}
 });
 banner.querySelector('[data-dismiss]').addEventListener('click',()=>send('dismiss',state.availableVersion));
 about.querySelector('[data-check]').addEventListener('click',async()=>{
  if(busy||state.updating)return;
  busy=true;render();try{await send('check');}finally{busy=false;render();}
 });
 api.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes[UPDATE_STATE_KEY]?.newValue)render(changes[UPDATE_STATE_KEY].newValue);
 });
 void send('status');
 return {banner,about};
}
