import {drawBookmark,photo,chineseFonts,latinFonts,isLatin} from './bookmark-art.mjs';

const labels={
  'zh-CN':{
    make:'制作书签',result:'预览书签',cancel:'取消',reset:'重置',edit:'编辑',done:'完成',preview:'预览',save:'保存图片',share:'分享书签',
    more:'排版设置',credit:'书名',dated:'日期',qr:'二维码',restored:'已恢复默认样式',
    theme:['主题','扉页','相纸','映色'],type:['字体','书宋','黑体','文楷','手书'],size:['字号','小','中','大'],
    form:['正文','左对齐','居中','竖排'],scene:['背景','林雾','归帆','远岫','潮汐','青丘','花影'],
    saved:'已保存到相册',denied:'请在设置中允许 Orna 添加照片',failed:'操作失败，请重试',long:'选文过长，请缩小字号或重新选择较短的段落',loading:'正在制作书签…',
  },
  'zh-TW':{
    make:'製作書籤',result:'預覽書籤',cancel:'取消',reset:'重設',edit:'編輯',done:'完成',preview:'預覽',save:'儲存圖片',share:'分享書籤',
    more:'排版設定',credit:'書名',dated:'日期',qr:'二維碼',restored:'已恢復預設樣式',
    theme:['主題','扉頁','相紙','映色'],type:['字體','書宋','黑體','文楷','手書'],size:['字級','小','中','大'],
    form:['正文','靠左','置中','直排'],scene:['背景','林霧','歸帆','遠岫','潮汐','青丘','花影'],
    saved:'已儲存到相簿',denied:'請在設定中允許 Orna 加入照片',failed:'操作失敗，請重試',long:'選文過長，請縮小字級或重新選取較短的段落',loading:'正在製作書籤…',
  },
  ja:{
    make:'しおり作成',result:'プレビュー',cancel:'キャンセル',reset:'リセット',edit:'編集',done:'完了',preview:'確認',save:'画像を保存',share:'共有',
    more:'書式設定',credit:'書名',dated:'日付',qr:'QR',restored:'書式をリセットしました',
    theme:['様式','扉絵','写真','彩り'],type:['書体','明朝','角ゴ','楷書','毛筆'],size:['字幅','小','中','大'],
    form:['本文','左揃え','中央','縦書き'],scene:['背景','霧の森','帰帆','遠山','潮汐','青丘','花影'],
    saved:'写真に保存しました',denied:'設定で Orna に写真の追加を許可してください',failed:'もう一度お試しください',long:'文字を小さくするか、短い文章を選択してください',loading:'作成中…',
  },
  en:{
    make:'Bookmark',result:'Preview bookmark',cancel:'Cancel',reset:'Reset',edit:'Edit',done:'Done',preview:'Preview',save:'Save image',share:'Share',
    more:'Layout',credit:'Title',dated:'Date',qr:'QR code',restored:'Defaults restored',
    theme:['Theme','Cover','Print','Tint'],type:['Font','Serif','Sans','Kai','Brush'],size:['Size','Small','Medium','Large'],
    form:['Text','Left','Center','Vertical'],scene:['Scene','Forest','Sail','Peaks','Tide','Hills','Blossom'],
    saved:'Saved to Photos',denied:'Allow Orna to add photos in Settings',failed:'Please try again',long:'Try a smaller font or a shorter passage',loading:'Creating bookmark…',
  },
};

export function installBookmark({document,signal,locale,title,send}){
  const $=id=>document.getElementById('bookmark-'+id);
  const dialog=$('editor'),art=$('art'),canvas=art.querySelector('canvas');
  const strings=labels[locale]??labels.en;
  let text='',date,options,hero,assets,preview=false,busy=false,timer;
  const defaults=()=>({theme:0,scene:0,type:isLatin(text)?1:2,size:1,form:0,credit:true,dated:true,qr:true});
  // The selection toolbar opens the editor on touchstart. WebKit can
  // retarget the rest of that same tap to the newly painted canvas.
  // Require a fresh press in the editor, but keep non-pointer activation.
  let pressedInEditor=false;
  dialog.addEventListener('pointerdown',()=>{pressedInEditor=true;},{capture:true,signal});
  const click=(node,fn)=>node.addEventListener('click',event=>{
    if(event.detail>0&&!pressedInEditor)return;
    if(dialog.open&&!busy&&!signal.aborted)fn(event);
  },{signal});
  dialog.lang=locale;
  $('label').textContent=strings.make;
  document.getElementById('selection-bookmark').setAttribute('aria-label',strings.make);
  $('preview').setAttribute('aria-label',strings.result);
  $('more').setAttribute('aria-label',strings.more);
  $('cancel').setAttribute('aria-label',strings.cancel);
  $('details').querySelector('b').textContent=strings.more;
  $('finish').textContent=strings.done;
  const switches=['credit','dated','qr'];
  for(const key of ['edit','reset','done','save','share','preview',...switches])
    ($(key).querySelector('span')??$(key)).textContent=strings[key];

  const groups={theme:'themes',type:'types',scene:'swatches',size:'sizes',form:'forms'};
  for(const [key,id] of Object.entries(groups)){
    const parent=$(id),[label,...values]=strings[key];
    parent.setAttribute('aria-label',label);
    parent.previousElementSibling.textContent=label;
    values.forEach((value,i)=>{
      const button=document.createElement('button');
      button.setAttribute('data-bookmark-'+key,i);
      if(key==='theme')button.append(document.createElement('i'));
      if(key==='scene'){
        button.setAttribute('aria-label',value);
        const thumb=document.createElement('canvas');
        thumb.width=thumb.height=154;
        button.append(thumb);
      }else button.append(value);
      parent.append(button);
      click(button,()=>{options[key]=i;paint();});
    });
  }
  for(const key of switches)click($(key),()=>{options[key]=!options[key];paint();});
  function message(value,temporary=false){
    clearTimeout(timer);
    $('message').hidden=!value;
    $('message').textContent=value||'';
    if(temporary)timer=setTimeout(()=>message(),2800);
  }

  // Only the bookmark editor needs these assets. Load once per reader and
  // wait for real font faces before drawing to avoid a different first PNG.
  async function asset(name){
    const response=await fetch('assets/'+name,{signal,credentials:'omit'});
    if(!response.ok&&response.status!==0)throw Error('bookmark_asset');
    return response;
  }
  async function loadArt(){
    const families={Wen:'wen',Brush:'brush',Garamond:'cormorant-garamond',Lora:'lora',Inter:'inter',Caveat:'caveat'};
    const fonts=Object.entries(families).map(async ([family,file])=>{
      const response=await asset('bookmark-fonts/'+file+'.woff2');
      return new FontFace(family,await response.arrayBuffer()).load();
    });
    const [image,...faces]=await Promise.all([asset('bookmark-scenes.webp').then(r=>r.blob()),...fonts]);
    if(signal.aborted)return;
    const url=URL.createObjectURL(image);
    try{
      const picture=new Image();
      picture.src=url;
      await picture.decode();
      if(signal.aborted)return;
      for(const face of faces)document.fonts.add(face);
      $('swatches').querySelectorAll('canvas').forEach((thumb,i)=>{
        photo(thumb.getContext('2d'),picture,i,0,0,154,154,.91);
      });
      hero=picture;
    }finally{URL.revokeObjectURL(url);}
  }
  function place(){
    if(!dialog.open||canvas.hidden)return;
    const style=getComputedStyle(art);
    const w=art.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    const h=art.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom);
    const range=preview?490:dialog.clientWidth>=700?425:340;
    const width=Math.min(w,h*1080/canvas.height,range);
    const long=canvas.height>1870||width<Math.min(w,214);
    canvas.classList.toggle('long',long);
    canvas.style.width=Math.round(long?Math.min(w,range):width)+'px';
  }
  const observer=new ResizeObserver(place);
  observer.observe(art);
  function paint(){
    for(const [key,id] of Object.entries(groups)){
      [...$(id).children].forEach((button,i)=>button.setAttribute('aria-pressed',options[key]===i));
    }
    for(const key of switches)$(key).setAttribute('aria-checked',options[key]);
    let ready=false,notice=strings.loading;
    if(hero){
      try{
        ready=drawBookmark(canvas,{...options,text,title,hero,date});
        notice=strings.long;
      }catch{notice=strings.failed;}
    }
    canvas.hidden=$('preview').disabled=$('save').disabled=$('share').disabled=!ready;
    art.scrollTop=0;
    message(ready?'':notice);
    place();
  }
  function details(show){
    $('quick').hidden=show;
    $('details').hidden=!show;
    $('more').setAttribute('aria-expanded',show);
  }
  function showResult(show){
    if(show&&canvas.hidden)return;
    preview=show;
    dialog.classList.toggle('result',show);
    $('heading').textContent=show?strings.result:strings.make;
    for(const id of ['tray','cancel','preview','more'])$(id).hidden=show;
    for(const id of ['edit','done'])$(id).hidden=!show;
    if(!canvas.hidden)message();
    art.classList.remove('zoomed');
    art.scrollTop=art.scrollLeft=0;
    if(dialog.open)$('heading').focus({preventScroll:true});
    place();
  }
  async function output(action,event){
    if(!event.isTrusted||canvas.hidden)return;
    busy=true;
    $('panel').inert=true;
    for(const node of dialog.querySelectorAll('header button'))node.disabled=true;
    message();
    try{
      const data=canvas.toDataURL('image/png');
      if(!data.startsWith('data:image/png;base64,'))throw Error('export');
      // Bound the message before crossing the native 8 MiB bridge.
      const padding=data.endsWith('==')?2:data.endsWith('=')?1:0;
      if((data.length-22)*.75-padding>8*1024*1024){message(strings.long);return;}
      const payload={action,png:data.slice(22)};
      if(action==='share'&&options.qr)payload.includeWebsite=true;
      const result=await send('bookmark',payload);
      if(!signal.aborted&&dialog.open&&result!=='cancelled'&&result!=='shared')
        message(result==='saved'?strings.saved:result==='denied'?strings.denied:strings.failed,true);
    }catch{if(!signal.aborted)message(strings.failed,true);}
    finally{
      busy=false;
      $('panel').inert=false;
      for(const node of dialog.querySelectorAll('header button'))node.disabled=false;
    }
  }
  function close(){
    if(dialog.open)dialog.close();
    text='';
    canvas.removeAttribute('aria-label');
    canvas.width=canvas.height=1;
    message();
  }
  function inspect(){
    if(!preview)showResult(true);
    else{
      art.classList.toggle('zoomed');
      art.scrollTop=art.scrollLeft=0;
    }
  }
  dialog.addEventListener('keydown',event=>event.stopPropagation(),{signal});
  canvas.addEventListener('keydown',event=>{
    if(!busy&&['Enter',' '].includes(event.key)){event.preventDefault();inspect();}
  },{signal});
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)close();},{signal});
  signal.addEventListener('abort',()=>{observer.disconnect();close();},{once:true});
  for(const id of ['cancel','done'])click($(id),close);
  for(const id of ['save','share'])click($(id),event=>output(id,event));
  click($('preview'),()=>showResult(true));
  click(canvas,inspect);
  click($('edit'),()=>showResult(false));
  click($('more'),()=>details($('details').hidden));
  click($('finish'),()=>details(false));
  click($('reset'),()=>{
    options=defaults();
    paint();
    if(!canvas.hidden)message(strings.restored,true);
  });
  return async selection=>{
    if(signal.aborted||dialog.open||busy||!selection.trim())return;
    text=selection.trim();
    const now=new Date();
    date=[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('.');
    options=defaults();
    const latin=isLatin(text);
    $('types').classList.toggle('latin',latin);
    [...$('types').children].forEach((button,i)=>{
      button.textContent=latin?latinFonts[i]:strings.type[i+1];
      button.style.fontFamily=latin?latinFonts[i]:chineseFonts[i];
    });
    $('forms').lastElementChild.disabled=latin;
    canvas.setAttribute('aria-label',text);
    details(false);
    showResult(false);
    pressedInEditor=false;
    dialog.showModal();
    paint();
    if(hero)return;
    try{
      await (assets??=loadArt());
      if(!signal.aborted&&dialog.open&&!preview)paint();
    }catch{
      assets=null;
      if(!signal.aborted&&dialog.open)message(strings.failed);
    }
  };
}
