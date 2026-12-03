// Choose the most recently crossed heading, including the short final card
// when the viewport reaches the end of a scrollable settings page.
export function sectionAtScroll(positions, scrollTop, maxScroll, viewportHeight=0, inset=24) {
  if (scrollTop<=1) return 0;
  if (maxScroll>1 && scrollTop>=maxScroll-1) return positions.length-1;
  // At the end of a short page, lower headings cannot reach the top.
  // Move the activation line through the visible pane as scroll progresses.
  const ratio=maxScroll>0?Math.min(1,scrollTop/maxScroll):0;
  const line=scrollTop+inset+ratio*Math.max(0,viewportHeight-2*inset);
  let current=0;
  for (let i=1;i<positions.length;i++) {
    if (positions[i]>line+1) break;
    current=i;
  }
  return current;
}

export function installSettingsNavigation(doc=document) {
  const nav=doc.querySelector('#settings-nav');
  const scroll=doc.querySelector('#view-settings');
  const buttons=[...nav.querySelectorAll('[data-settings-section]')];
  const sections=buttons.map(button=>doc.getElementById(button.getAttribute('aria-controls')));
  let destination=null;
  function select(index) {
    buttons.forEach((button,i)=>{
      button.classList.toggle('active',i===index);
      sections[i].classList.toggle('settings-section-active',i===index);
      if (i===index) button.setAttribute('aria-current','location');
      else button.removeAttribute('aria-current');
    });
  }
  const maxScroll=()=>Math.max(0,scroll.scrollHeight-scroll.clientHeight);
  const positions=()=>sections.map(section=>section.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop);
  function update() {
    if (scroll.hidden || destination!==null) return;
    select(sectionAtScroll(positions(),scroll.scrollTop,maxScroll(),scroll.clientHeight));
  }
  function navigate(index,instant=false){
    select(index);
    const target=Math.max(0,Math.min(maxScroll(),positions()[index]-24));
    if (Math.abs(target-scroll.scrollTop)<=1) {
      if (destination!==null) scroll.scrollTo({top:target,behavior:'instant'});
      destination=null;
      return;
    }
    destination=target;
    const reduced=instant||doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroll.scrollTo({top:target,behavior:reduced?'instant':'smooth'});
  }
  buttons.forEach((button,index)=>button.addEventListener('click',()=>navigate(index)));
  scroll.addEventListener('scroll',()=>{
    if (destination!==null) return;
    update();
  },{passive:true});
  scroll.addEventListener('scrollend',()=>{destination=null;});
  // A user's gesture takes precedence over an in-flight anchor animation.
  for (const event of ['wheel','touchstart','pointerdown','keydown']) {
    scroll.addEventListener(event,()=>{destination=null;},{passive:true});
  }
  doc.defaultView.addEventListener('resize',update);
  return {reset(){destination=null;scroll.scrollTop=0;select(0);},open(section){const index=buttons.findIndex(button=>button.dataset.settingsSection===section);if(index>=0)navigate(index,true);}};
}

export function openSettingsRoute(hash,showSettings,navigation){
  if(!['#settings','#settings-update','#settings-update-success'].includes(hash))return false;
  showSettings();
  if(hash!=='#settings')navigation.open('update');
  return true;
}
