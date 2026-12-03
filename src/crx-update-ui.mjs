import {t} from './i18n.mjs';

const UPDATE_URL='https://assets.swordlab.dev/orna/crx/update.xml';
const PENDING_KEY='ornaCrxPendingUpdate';
const DISMISSED_KEY='ornaCrxDismissedUpdate';
const icon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 12-2L20 9M4 15l2.5 3a7 7 0 0 0 12-2"/></svg>';

export const isCrxDistribution=manifest=>manifest?.update_url===UPDATE_URL;
function newer(candidate,current){
 const valid=v=>typeof v==='string'&&/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(v)&&v.split('.').every(n=>Number(n)<=65535);
 if(!valid(candidate)||!valid(current))return false;
 const a=candidate.split('.').map(Number),b=current.split('.').map(Number);
 for(let i=0;i<4;i++){const diff=(a[i]||0)-(b[i]||0);if(diff)return diff>0;}
 return false;
}

// Construct the section before scroll-spy binds to the settings navigation.
export function createCrxUpdateSection(doc,manifest,inline){
 const section=doc.createElement('section');
 section.id='settings-update';section.className='settings-card crx-update-card';
 section.setAttribute('aria-labelledby','settings-update-title');
 section.innerHTML=`
  <h3 id="settings-update-title">软件更新</h3>
  <div class="crx-update-content">
    <div class="crx-update-versions">
      <div><span>当前版本</span><strong data-current-version></strong></div>
      <div data-target hidden><span>最新版本</span><strong data-target-version></strong></div>
    </div>
    <button class="outline" type="button" data-check>检查更新</button>
    <button class="primary" type="button" data-install hidden>立即更新</button>
  </div>
  <p class="crx-update-status" role="status" aria-live="polite" hidden></p>`;
 section.querySelector('[data-current-version]').textContent=manifest.version;
 if(inline){
  const nav=doc.querySelector('#settings-nav');
  const button=doc.createElement('button');
  button.type='button';button.className='settings-nav-item';button.dataset.settingsSection='update';
  button.setAttribute('aria-controls',section.id);
  button.innerHTML=icon+'<span>'+t('软件更新')+'</span>';
  nav?.querySelector('[data-settings-section="about"]')?.before(button);
  button.append(createBadge(doc));
 }else{
  section.querySelector('h3').append(createBadge(doc));
 }
 return section;
}

function createBadge(doc){
 const badge=doc.createElement('span');
 badge.className='crx-update-badge';badge.dataset.updateBadge='';
 badge.hidden=true;badge.textContent='1';
 badge.setAttribute('role','img');badge.setAttribute('aria-label',t('有 1 个软件更新'));
 return badge;
}

// Only live extension UI listens; do not keep the MV3 worker awake or override
// the browser's idle/restart auto-update policy. Session storage shares a
// browser-confirmed pending version across views and is cleared on update.
export function installCrxUpdateUI(doc=document,api=chrome){
 const runtime=api.runtime,manifest=runtime.getManifest();
 if(!isCrxDistribution(manifest))return null;
 const card=doc.querySelector('#settings-update'),header=doc.querySelector('header');
 if(!card||!header)return null;
 const banner=doc.createElement('section');
 banner.className='crx-update-banner crx-update-pop';banner.hidden=true;
 banner.innerHTML=icon+'<span role="status" aria-live="polite"></span><button class="primary" type="button" data-install></button><button class="icon-button" type="button" data-dismiss>×</button>';
 banner.querySelector('[data-dismiss]').setAttribute('aria-label',t('关闭更新提示'));
 banner.querySelector('[data-install]').textContent=t('立即更新');
 header.after(banner);
 const check=card.querySelector('[data-check]'),install=card.querySelector('[data-install]'),status=card.querySelector('.crx-update-status');
 let mode='idle',pending='',dismissed='',checking=false;
 const session=api.storage?.session;
 function render(){
  const working=mode==='checking'||mode==='restarting';
  card.dataset.state=mode;
  check.hidden=Boolean(pending);check.disabled=working;
  check.textContent=t(mode==='checking'?'检查中…':mode==='check-error'?'重新检查':'检查更新');
  install.hidden=!pending;install.disabled=working;
  install.textContent=t(mode==='restarting'?'正在重新启动 Orna…':mode==='install-error'?'重新更新':'立即更新');
  card.querySelector('[data-target]').hidden=!pending;
  card.querySelector('[data-target-version]').textContent=pending;
  const message={current:'已是最新版本',throttled:'检查更新过于频繁，请稍后再试。','check-error':'无法检查更新，请重试。',available:'新版本已准备就绪。',restarting:'正在重新启动 Orna…','install-error':'更新失败，请重试。'}[mode];
  status.hidden=!message;status.textContent=message?t(message):'';
  for(const badge of doc.querySelectorAll('[data-update-badge]'))badge.hidden=!pending;
  banner.hidden=!pending||dismissed===pending;
  banner.querySelector('span').textContent=t(mode==='restarting'?'正在重新启动 Orna…':'Orna {0} 可用',pending);
  banner.querySelector('[data-install]').disabled=working;
  banner.querySelector('[data-dismiss]').disabled=working;
 }
 function offer(version,persist=false){
  if(!newer(version,manifest.version)||pending&&!newer(version,pending))return;
  pending=version;mode='available';render();
  if(persist)void session?.set({[PENDING_KEY]:version}).catch(()=>{});
 }
 runtime.onUpdateAvailable?.addListener(({version})=>offer(version,true));
 api.storage?.onChanged?.addListener((changes,area)=>{
  if(area!=='session')return;
  if(changes[DISMISSED_KEY]?.newValue){dismissed=changes[DISMISSED_KEY].newValue;render();}
  offer(changes[PENDING_KEY]?.newValue);
 });
 void session?.get([PENDING_KEY,DISMISSED_KEY]).then(values=>{
  if(!dismissed&&values[DISMISSED_KEY])dismissed=values[DISMISSED_KEY];
  offer(values[PENDING_KEY]);render();
 }).catch(()=>{});
 check.addEventListener('click',()=>{
  if(checking||pending)return;
  checking=true;mode='checking';render();
  function done(result,details){
   if(!checking)return;
   checking=false;
   // Legacy callbacks return (status, details); modern bindings may return an object.
   const error=runtime.lastError;
   if(!error){
    const state=typeof result==='object'?result?.status:result;
    const version=typeof result==='object'?result?.version:details?.version;
    if(state==='update_available')offer(version,true);
    if(pending)return;
    mode=state==='no_update'?'current':state==='throttled'?'throttled':'check-error';
   }else if(!pending)mode='check-error';
   render();
  }
  try{runtime.requestUpdateCheck(done);}catch{checking=false;if(!pending)mode='check-error';render();}
 });
 function activate(){
  if(!pending||mode==='restarting')return;
  mode='restarting';render();
  try{runtime.reload();}catch{mode='install-error';render();}
 }
 install.addEventListener('click',activate);
 banner.querySelector('[data-install]').addEventListener('click',activate);
 banner.querySelector('[data-dismiss]').addEventListener('click',()=>{dismissed=pending;render();void session?.set({[DISMISSED_KEY]:dismissed}).catch(()=>{});});
 render();
 return {card,banner};
}
