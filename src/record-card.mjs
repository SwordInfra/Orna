// Purely device-local UI preference; never part of an account's record data.
export const RECORD_VIEW_KEY='orna.recordView';
export const CARD_PAGE_SIZE=24;
export function installRecordView(group,storage,onChange){
  let value='list';
  try{if(storage.getItem(RECORD_VIEW_KEY)==='grid')value='grid';}catch{}
  const buttons=[...group.querySelectorAll('[data-record-view]')];
  const update=()=>buttons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.recordView===value)));
  for(const button of buttons)button.addEventListener('click',()=>{
    const next=button.dataset.recordView;
    if(next===value)return;
    value=next;
    try{storage.setItem(RECORD_VIEW_KEY,value);}catch{}
    update();
    onChange(value);
  });
  update();
  return {get value(){return value;}};
}
