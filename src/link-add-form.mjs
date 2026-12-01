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
  const localField=doc.querySelector('#local-pdf-field');
  const empty=doc.querySelector('#local-pdf-empty');
  const selection=doc.querySelector('#local-pdf-selection');
  const fileName=doc.querySelector('#local-pdf-name');
  const filePath=doc.querySelector('#local-pdf-path');
  const replace=doc.querySelector('#replace-local-pdf');
  const remove=doc.querySelector('#remove-local-pdf');
  const methodButtons=doc.querySelectorAll('[data-add-method]');
  let categories=[],busy=false,mode='link',localUrl='';
  const activeValue=()=>mode==='local'?localUrl:url.value.trim();
  function localDescriptor(value){
    const target=describeRecordUrl(value);
    return target?.kind==='pdf'&&target.url.startsWith('file:')?target:null;
  }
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
    browse.disabled=replace.disabled=remove.disabled=busy;
    for(const button of methodButtons) button.disabled=busy;
    doc.querySelector('#link-url-field').hidden=mode==='local';
    localField.hidden=mode!=='local';
    empty.hidden=Boolean(localUrl);
    selection.hidden=!localUrl;
    submit.disabled=busy||!categories.length||!activeValue();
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
    render();
    return true;
  }
  function setMode(value){
    if(busy||!['link','local'].includes(value)) return false;
    mode=value;
    picker.close();
    render();
    return true;
  }
  function setLocalUrl(value){
    const target=localDescriptor(value);
    if(!target) return false;
    localUrl=target.url;
    const path=decodeURIComponent(new URL(localUrl).pathname).replace(/^\/([A-Za-z]:\/)/,'$1');
    fileName.textContent=path.split('/').at(-1);
    fileName.title=fileName.textContent;
    filePath.textContent=path;
    filePath.title=path;
    onClear();
    render();
    return true;
  }
  remove.addEventListener('click',()=>{
    if(busy) return;
    localUrl='';
    onClear();
    render();
    browse.focus();
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy||!categories.length||!activeValue()) return;
    picker.close();
    onClear();
    const target=mode==='local'?localDescriptor(localUrl):describeRecordUrl(url.value);
    const focusTarget=()=> (mode==='local'?(localUrl?replace:browse):url).focus();
    if(!target||(mode==='link'&&target.url.startsWith('file:'))){
      onError(new Error('请输入有效的网页或 PDF 链接。'));
      focusTarget();
      return;
    }
    if(findTrackedRecord(getRecords(),target.url)){
      onError(new Error('该记录已存在'));
      focusTarget();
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
      if(mode==='local') localUrl='';
      else url.value='';
      success=true;
    }catch(error){onError(error);}
    finally{
      busy=false;
      render();
      if(success && !form.hidden && !form.closest('[hidden]')) focusTarget();
    }
  });
  for(const input of [url,name]) input.addEventListener('input',()=>{onClear();render();});
  render();
  return {refresh,setUrl,setMode,setLocalUrl,close:()=>picker.close()};
}
