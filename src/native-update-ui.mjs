import {t} from './i18n.mjs';
import {UPDATE_STATE_KEY} from './native-update.mjs';
import {UPDATE_RESUME_KEY} from './update-resume.mjs';
import {createToast} from './toast.mjs';

const refresh='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 12-2L20 9M4 15l2.5 3a7 7 0 0 0 12-2"/></svg>';
const check='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>';
const alert='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/></svg>';
const direct=manifest=>Boolean(manifest.key&&manifest.permissions?.includes('nativeMessaging'));

// All distributions show the installed runtime version, even when the
// browser or installation channel does not support in-extension updates.
export function createAboutUpdateCard(doc,manifest){
 const about=doc.createElement('section');
 about.className='native-update-about';
 about.setAttribute('aria-label',t('软件更新'));
 about.innerHTML=`
  <div class="update-heading">${refresh}<strong></strong></div>
  <div class="update-versions">
    <div class="update-version"><span data-current-label></span><strong data-current-version></strong></div>
    <svg class="update-arrow" viewBox="0 0 24 24" aria-hidden="true" hidden><path d="M5 12h14m-5-5 5 5-5 5"/></svg>
    <div class="update-version update-target" hidden><span data-target-label></span><strong data-target-version></strong></div>
    <div class="update-status" role="status" aria-live="polite"><span data-status-icon aria-hidden="true"></span><span data-status></span></div>
  </div>
  <button class="outline" data-check type="button" hidden></button>
  <button class="primary" data-install type="button" hidden></button>
  <button class="outline update-working" data-working type="button" disabled hidden>${refresh}<span></span></button>`;
 about.querySelector('.update-heading strong').textContent=t('软件更新');
 about.querySelector('[data-current-label]').textContent=t('当前版本');
 about.querySelector('[data-current-version]').textContent=manifest.version||'—';
 renderAbout(about,direct(manifest)?'checking':'unsupported');
 return about;
}

function renderAbout(about,mode,target){
 about.dataset.state=mode;
 const offer=mode==='available'||mode==='updating'||mode==='restarting';
 const showTarget=offer&&Boolean(target);
 const working=['checking','updating','restarting'].includes(mode);
 const status=about.querySelector('.update-status');
 const icon=status.querySelector('[data-status-icon]');
 const message=status.querySelector('[data-status]');
 const text={
  current:'已是最新版本',
  'check-error':'无法检查更新，请重试。',
  'install-error':'更新失败，请重试。',
  unsupported:'更新由安装渠道管理'
 }[mode];
 status.hidden=!text;
 message.textContent=text?t(text):'';
 icon.innerHTML=mode==='current'?check:mode.endsWith('-error')?alert:'';
 icon.hidden=!icon.innerHTML;
 about.querySelector('.update-arrow').hidden=!showTarget;
 about.querySelector('.update-target').hidden=!showTarget;
 about.querySelector('[data-target-label]').textContent=t(mode==='available'?'最新版本':'目标版本');
 about.querySelector('[data-target-version]').textContent=showTarget?target:'';
 const checkButton=about.querySelector('[data-check]'),install=about.querySelector('[data-install]'),spinner=about.querySelector('[data-working]');
 checkButton.hidden=!(mode==='current'||mode==='check-error'||(mode==='install-error'&&!target));
 checkButton.textContent=t(mode.endsWith('-error')?'重新检查':'检查更新');
 install.hidden=!(mode==='available'||(mode==='install-error'&&target));
 install.textContent=t(mode==='install-error'?'重新更新':'立即更新');
 spinner.hidden=!working;
 spinner.querySelector('span').textContent=t(mode==='checking'?'检查中…':mode==='restarting'?'正在重新启动 Orna…':'正在更新…');
}

// Both interfaces share a card. Only explicit install clicks send install.
export function installNativeUpdateUI(doc=document,api=chrome,{toast}={}){
 const manifest=api.runtime.getManifest();
 if(!direct(manifest))return null;
 const header=doc.querySelector('header'),dialog=doc.querySelector('#about-dialog');
 if(!header||!dialog)return null;
 const banner=doc.createElement('section');
 banner.className='native-update-banner';banner.hidden=true;
 banner.innerHTML='<span data-status role="status" aria-live="polite"></span><button class="primary" data-install type="button"></button><button class="icon-button" data-dismiss type="button">×</button>';
 header.after(banner);
 let about=dialog.querySelector('.native-update-about');
 if(!about){
  about=createAboutUpdateCard(doc,manifest);
  const brand=dialog.querySelector('.about-brand');
  if(brand)brand.after(about);else dialog.prepend(about);
 }
 banner.querySelector('[data-dismiss]').setAttribute('aria-label',t('关闭更新提示'));
 let state={},busy='checking',target;
 function render(next=state){
  state=next;
  if(state.availableVersion||state.targetVersion)target=state.availableVersion||state.targetVersion;
  const available=Boolean(state.availableVersion);
  const updating=busy==='updating'||state.updating||state.restarting;
  const dismissed=state.dismissedVersion===state.availableVersion;
  const message=state.restarting?t('正在重新启动 Orna…'):updating?t('正在更新 Orna…'):state.error==='install'?t('更新失败，请重试。'):state.error==='check'?t(state.channel==='browser'?'无法检查更新，请重试。':'无法检查更新，请使用最新安装器修复。'):available?t('Orna {0} 可用',state.availableVersion):t('已是最新版本');
  banner.hidden=!state.supported||(!state.restarting&&(!available||dismissed));
  banner.querySelector('[data-status]').textContent=message;
  const install=banner.querySelector('[data-install]');
  install.textContent=t('立即更新');install.hidden=!available;install.disabled=Boolean(updating||busy);
  banner.querySelector('[data-dismiss]').hidden=Boolean(state.restarting);
  banner.querySelector('[data-dismiss]').disabled=Boolean(updating||busy);
  const mode=state.supported===false?'unsupported':state.restarting?'restarting':updating?'updating':busy==='checking'?'checking':state.error==='check'?'check-error':state.error==='install'?'install-error':available?'available':state.checkedAt!=null?'current':'checking';
  renderAbout(about,mode,mode==='install-error'?state.availableVersion:target);
 }
 async function send(type,version){
  try{
   const reply=await api.runtime.sendMessage({namespace:'orna-native-update',type,...(version?{version}:{})});
   if(reply?.state)render(reply.state);
   if(!reply?.ok&&type==='install')render({...state,error:'install',updating:false});
   if(!reply?.ok&&(type==='check'||type==='status'))render({...state,supported:true,error:'check'});
  }catch{
   if(type==='install')render({...state,error:'install',updating:false});
   if(type==='check'||type==='status')render({...state,supported:true,error:'check'});
  }
 }
 for(const box of [banner,about])box.querySelector('[data-install]').addEventListener('click',async()=>{
  if(busy||state.updating||state.restarting||!state.availableVersion)return;
  busy='updating';render();try{await send('install',state.availableVersion);}finally{busy=null;render();}
 });
 banner.querySelector('[data-dismiss]').addEventListener('click',()=>send('dismiss',state.availableVersion));
 about.querySelector('[data-check]').addEventListener('click',async()=>{
  if(busy||state.updating||state.restarting)return;
  busy='checking';render();try{await send('check');}finally{busy=null;render();}
 });
 let claiming=false;
 async function showCompletion(){
  if(claiming)return;
  claiming=true;
  try{
   const reply=await api.runtime.sendMessage({namespace:'orna-native-update',type:'completion'});
   if(reply?.ok&&reply.version===manifest.version){
    toast??=createToast(doc);
    toast.success(t('已成功更新至 Orna {0}',reply.version),5000);
   }
  }catch{}finally{claiming=false;}
 }
 api.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes[UPDATE_STATE_KEY]?.newValue)render(changes[UPDATE_STATE_KEY].newValue);
  if(area==='local'&&changes[UPDATE_RESUME_KEY]?.newValue?.restored)void showCompletion();
 });
 void send('status').finally(()=>{busy=null;render();});
 void showCompletion();
 return {banner,about};
}
