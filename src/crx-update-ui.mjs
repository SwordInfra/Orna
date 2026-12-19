import {t,getLocale} from './i18n.mjs';
import {isCrxDistribution,RELEASE_ORIGIN,UPDATE_STATE_KEY,UPDATE_NAMESPACE} from './crx-update-controller.mjs';
import {NOTE_GROUPS} from './release-notes.mjs';
export {isCrxDistribution};
// Symmetric circular arrows, shared by the notification and settings navigation.
const icon='<svg class="crx-update-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 0 1 13.66-5.66L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-13.66 5.66L4 15"/><path d="M4 20v-5h5"/></svg>';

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
    <div class="crx-release-notes" data-notes hidden></div>
    <div class="crx-update-actions">
      <button class="outline" type="button" data-check>检查更新</button>
      <button class="outline" type="button" data-later hidden>稍后更新</button>
      <button class="primary" type="button" data-install hidden>立即更新</button>
    </div>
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

// Discovery and native update decisions are shared by both views through the
// event-driven background controller. A transient popup cannot lose intent.
export function installCrxUpdateUI(doc=document,api=chrome,{onOpenUpdate}={}){
 const runtime=api.runtime,manifest=runtime.getManifest();
 if(!isCrxDistribution(manifest))return null;
 const card=doc.querySelector('#settings-update'),header=doc.querySelector('header');
 if(!card||!header)return null;
 const banner=doc.createElement('section');
 banner.className='crx-update-banner crx-update-pop';banner.hidden=true;
 banner.innerHTML='<button type="button" data-open-update>'+icon+'<span role="status" aria-live="polite"></span></button><button class="icon-button" type="button" data-dismiss>×</button>';
 const openUpdate=banner.querySelector('[data-open-update]');
 openUpdate.addEventListener('click',()=>{
  if(onOpenUpdate){onOpenUpdate();return;}
  // The compact popup already has its own settings dialog.
  if(!card.closest('dialog')?.open)doc.querySelector('#open-settings')?.click();
  card.scrollIntoView({block:'start',behavior:'instant'});
 });
 banner.querySelector('[data-dismiss]').setAttribute('aria-label',t('关闭更新提示'));
 header.after(banner);
 const check=card.querySelector('[data-check]'),install=card.querySelector('[data-install]'),status=card.querySelector('.crx-update-status');
 const later=card.querySelector('[data-later]'),notes=card.querySelector('[data-notes]');
 let renderedNotes='';
 let state={installed:manifest.version,latest:'',ready:'',phase:'idle',revision:-1,dismissed:'',deadline:0};
 let localMode='',busy=false,timer;
 const newer=(a,b)=>{if(!a)return false;const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]>y[i];}return false;};
 function renderNotes(pending){
  notes.hidden=!pending;
  const history=Array.isArray(state.notes)?state.notes:[];
  const start=history.findIndex(note=>note.version===pending);
  const entries=start===-1?[]:history.slice(start);
  const locale=getLocale(),key=JSON.stringify([pending,locale,entries]);
  if(key===renderedNotes)return;
  renderedNotes=key;notes.replaceChildren();
  if(!pending)return;
  const element=(tag,content,container)=>{
   const node=doc.createElement(tag);node.textContent=content;container.append(node);return node;
  };
  element('h4',t('版本更新说明'),notes);
  if(!entries.length){element('p',t('暂无版本说明'),notes);return;}
  const labels={features:'新功能',improvements:'体验优化',fixes:'问题修复'};
  entries.forEach((note,index)=>{
   const container=doc.createElement(index?'details':'div');
   container.className='crx-release-entry';notes.append(container);
   const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(note.publishedAt));
   element(index?'summary':'p','Orna '+note.version+' · '+date,container).className='crx-release-heading';
   const localized=note.locales[locale]||note.locales.en;
   for(const group of NOTE_GROUPS){
    if(!localized[group].length)continue;
    element('h5',t(labels[group]),container);
    const list=doc.createElement('ul');container.append(list);
    for(const item of localized[group])element('li',item,list);
   }
  });
 }
 function render(){
  const pending=state.ready||(newer(state.latest,manifest.version)?state.latest:'');
  const mode=localMode||state.phase;
  const working=busy||['checking','installing','restarting'].includes(mode);
  card.dataset.state=mode;
  check.hidden=!!pending;check.disabled=working;
  check.textContent=t(mode==='checking'?'检查中…':mode==='check-error'||mode==='permission-error'?'重新检查':'检查更新');
  install.hidden=!pending;install.disabled=working;
  later.hidden=!pending;later.disabled=working;later.textContent=t('稍后更新');
  renderNotes(pending);
  install.textContent=t(mode==='installing'?'正在下载更新…':mode==='restarting'?'正在重新启动 Orna…':['install-error','native-unavailable','throttled'].includes(mode)?'重新更新':'立即更新');
  card.querySelector('[data-target]').hidden=!pending;
  card.querySelector('[data-target] span').textContent=t(state.ready&&state.latest&&newer(state.latest,state.ready)?'待安装版本':'最新版本');
  card.querySelector('[data-target-version]').textContent=pending;
  const message={current:'已是最新版本',available:'发现新版本。',ready:'新版本已准备就绪。',installing:'浏览器正在准备更新，请稍候。',restarting:'正在重新启动 Orna…',throttled:'浏览器暂时限制更新，请等待自动更新或稍后重试。','native-unavailable':'浏览器暂未提供新版，请稍后重试。','check-error':'无法检查更新，请重试。','permission-error':'检查更新需要访问 SwordLab，请授权后重试。','install-error':'更新失败，请重试。'}[mode];
  status.hidden=!message;status.textContent=message?t(message):'';
  for(const badge of doc.querySelectorAll('[data-update-badge]'))badge.hidden=!pending;
  banner.hidden=!pending||state.dismissed===pending;
  openUpdate.querySelector('span').textContent=t(mode==='restarting'?'正在重新启动 Orna…':'Orna {0} 可用',pending);
  banner.querySelector('[data-dismiss]').disabled=working;
 }
 function apply(next){
  if(!next||next.error||next.installed!==manifest.version||next.revision<state.revision)return false;
  state=next;
  doc.defaultView.clearTimeout(timer);
  // Session state expires by wall clock even if the worker or popup was closed.
  if(['installing','restarting'].includes(state.phase)&&state.deadline)
   timer=doc.defaultView.setTimeout(()=>{void send('snapshot').catch(()=>{});},Math.max(0,state.deadline-Date.now())+50);
  render();return true;
 }
 async function send(action,extra={}){
  const result=await runtime.sendMessage({namespace:UPDATE_NAMESPACE,action,...extra});
  if(!apply(result)&&(!result||result.error))throw Error('Update service unavailable');
  return result;
 }
 api.storage.onChanged.addListener((changes,area)=>{
  if(area==='session'&&changes[UPDATE_STATE_KEY])apply(changes[UPDATE_STATE_KEY].newValue);
 });
 check.addEventListener('click',async()=>{
  if(busy)return;
  busy=true;localMode='checking';render();
  try{
   // This is the only permission request; the explicit user gesture can grant
   // the already optional SwordLab origin. Automatic discovery never prompts.
   if(!await api.permissions.request({origins:[RELEASE_ORIGIN]})){
    localMode='permission-error';return;
   }
   await send('discover',{force:true});localMode='';
  }catch{localMode='check-error';}
  finally{busy=false;render();}
 });
 install.addEventListener('click',async()=>{
  if(busy||install.disabled)return;
  busy=true;localMode='';render();
  try{await send('install');}
  catch{localMode='install-error';}
  finally{busy=false;render();}
 });
 const dismiss=()=>{void send('dismiss').catch(()=>{});};
 later.addEventListener('click',dismiss);
 banner.querySelector('[data-dismiss]').addEventListener('click',dismiss);
 // No periodic native checks, no extra permission prompts on opening Orna.
 void send('snapshot').then(()=>send('discover')).catch(()=>{});
 render();
 return {card,banner};
}


// A route alone cannot claim success: consume the receipt written by the
// new runtime after a verified user-initiated version transition.
export async function showUpdateSuccess(api,notify){
 try{
  const result=await api.runtime.sendMessage({namespace:UPDATE_NAMESPACE,action:'consumeSuccess'});
  if(result?.version&&result.version===api.runtime.getManifest().version){
   notify(t('Orna 已成功更新至 {0}。',result.version),5000);
   return true;
  }
 }catch{/* No receipt or background unavailable: never invent success. */}
 return false;
}
