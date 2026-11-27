import { createOptionPicker } from './categories.mjs';
import { describeRecordUrl, findTrackedRecord } from './core.mjs';
import { NEW_CATEGORY } from './popup-add.mjs';
import { t, categoryDisplayName } from './i18n.mjs';

// The category selector never enrolls records. A single explicit submission
// uses the existing serialized enroll / create-category-and-enroll commands.
export function createLinkAddForm(doc,{getRecords,onAdd,onError,onClear=()=>{}}) {
  const form=doc.querySelector('#add-link-fields');
  const mount=doc.querySelector('#link-add-menu');
  const url=doc.querySelector('#online-url');
  const name=doc.querySelector('#link-new-category');
  const submit=doc.querySelector('#link-submit');
  const browse=doc.querySelector('#browse-local-pdf');
  let categories=[],busy=false;
  const picker=createOptionPicker(mount,{
    initialValue:'reading',
    onSelect(){
      onClear();
      render();
      if(picker.value===NEW_CATEGORY) name.focus();
    }
  });
  mount.querySelector('.category-trigger').setAttribute('aria-labelledby','link-category-label');
  function render(){
    const creating=picker.value===NEW_CATEGORY;
    name.hidden=!creating;
    name.disabled=busy||!creating;
    url.disabled=busy;
    browse.disabled=busy;
    submit.disabled=busy||!categories.length;
    submit.textContent=t(busy?'正在添加…':'＋ 添加');
    picker.setDisabled(busy||!categories.length);
  }
  function refresh(next){
    categories=next;
    picker.refresh(categories.length?[...categories.map(c=>({id:c.id,name:categoryDisplayName(c)})),{id:NEW_CATEGORY,name:t('＋ 新建类别')}]:[]);
    render();
  }
  function setUrl(value){
    if(busy) return false;
    url.value=value;
    picker.close();
    onClear();
    return true;
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy||!categories.length) return;
    picker.close();
    onClear();
    const target=describeRecordUrl(url.value);
    if(!target){
      onError(new Error('请输入有效的网页或 PDF 链接。'));
      url.focus();
      return;
    }
    if(findTrackedRecord(getRecords(),target.url)){
      onError(new Error('该记录已存在'));
      url.focus();
      return;
    }
    const creating=picker.value===NEW_CATEGORY;
    const trimmed=name.value.trim();
    if(creating&&(!trimmed||trimmed.length>40)){
      onError(new Error('请输入 1–40 个字符的类别名称。'));
      name.focus();
      return;
    }
    const choice=creating?{name:trimmed}:{shelfId:picker.value};
    busy=true;
    render();
    let success=false;
    try{
      const result=await onAdd(target.url,choice);
      if(!result.added) throw new Error('该记录已存在');
      if(result.category){
        if(!categories.some(c=>c.id===result.category.id)) refresh([...categories,result.category]);
        picker.select(result.category.id);
        name.value='';
      }
      url.value='';
      success=true;
    }catch(error){onError(error);}
    finally{
      busy=false;
      render();
      if(success && !form.hidden && !form.closest('[hidden]')) url.focus();
    }
  });
  for(const input of [url,name]) input.addEventListener('input',onClear);
  render();
  return {refresh,setUrl,close:()=>picker.close()};
}
