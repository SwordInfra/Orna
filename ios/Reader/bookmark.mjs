// Keep the editor, preview and shared PNG on one surface. Nothing from the
// reader chrome (page, account, URL, annotations) is part of the artwork.
const faces=[
  '"Songti SC","STSong","Noto Serif CJK SC","Hiragino Mincho ProN",serif',
  '"PingFang SC","Hiragino Sans","Noto Sans CJK SC",sans-serif',
  '"Songti SC","STSong","Noto Serif CJK SC","Hiragino Mincho ProN",serif',
];
const width=1080;
const maxHeight=8192;

function wrap(ctx,value,font,maxWidth,limit){
  ctx.font=font;
  let line='';
  const lines=[];
  // Never split a combining character, flag, or emoji sequence.
  const units=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(value);
  for(const {segment:ch} of units){
    // Allow a single hanging punctuation mark within the paper margin.
    const edge=/[，。、！？；：’”]/u.test(ch)?maxWidth+60:maxWidth;
    if(ch==='\n'||(line&&ctx.measureText(line+ch).width>edge)){
      lines.push(line);
      if(lines.length>=limit)return null;
      line='';
      if(ch==='\n')continue;
    }
    line+=ch;
  }
  if(line)lines.push(line);
  return lines;
}

function landscape(ctx,image,y,style){
  const tinted=style===3||style===4;
  ctx.save();
  ctx.beginPath();ctx.rect(0,y,width,style===4||style===1?540:530);ctx.clip();
  // Canvas filters are optional on older WebKit. Use the same image and
  // a luminance tint there so the green and lilac variants remain distinct.
  const fallback=tinted&&typeof ctx.filter!=='string';
  if(tinted&&!fallback)ctx.filter=style===3?'grayscale(1) sepia(.31) hue-rotate(102deg)':
    'grayscale(1) sepia(.4) hue-rotate(225deg)';
  ctx.drawImage(image,0,y,width,540);
  if(fallback){
    const region=ctx.getImageData(0,y,width,540),pixels=region.data;
    for(let i=0;i<pixels.length;i+=4){
      const l=.213*pixels[i]+.715*pixels[i+1]+.072*pixels[i+2];
      pixels[i]=l*(style===3?.90:1.10);
      pixels[i+1]=l*(style===3?1.09:.96);
      pixels[i+2]=l*(style===3?1:1.18);
    }
    ctx.putImageData(region,0,y);
  }
  ctx.restore();
}

export function drawBookmark(canvas,{text,title,style,type,size,hero,logo}){
  const dark=style===2,paper=style===1||style===4;
  const ctx=canvas.getContext('2d');
  const weight=type===2?700:type===0?400:500;
  const fontSize=[46,52,58][size],lineHeight=fontSize*1.83;
  const face=faces[type],font=weight+' '+fontSize+'px '+face;
  const ink=dark?'#f5efe3':'#302830',soft=dark?'#d0c9d6':'#837360',gold=dark?'#e2bc92':'#b48959';
  const start=paper?310:718,tail=paper?620:342;
  if(!text||text.length>8192)return false;
  const lines=wrap(ctx,text.replace(/\r\n?/g,'\n'),font,837,Math.floor((maxHeight-start-tail)/lineHeight));
  if(!lines?.length)return false;
  const height=Math.ceil(Math.max(1540,start+lines.length*lineHeight+tail));
  canvas.width=width;canvas.height=height;
  const rule=(x,y,w,color,h=2)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
  function words(s,x,y,style,color=ink,align='left'){
    ctx.font=style;ctx.textAlign=align;ctx.fillStyle=color;ctx.fillText(s,x,y);
  }
  const baseColor=['#fffbf4','#faf3e5','#232334','#eef3eb','#f6f0fc'][style];
  rule(0,0,width,baseColor,height);
  if(!paper){
    landscape(ctx,hero,0,style);
    if(dark){
      rule(0,0,width,'#1e1c43aa',530);
      const shade=ctx.createLinearGradient(0,290,0,530);
      shade.addColorStop(0,'#23233400');shade.addColorStop(1,'#232334');
      rule(0,290,width,shade,240);
    }else rule(0,530,width,'#cbab78',3);
    ctx.beginPath();ctx.moveTo(888,0);ctx.lineTo(974,0);ctx.lineTo(974,180);
    ctx.lineTo(931,145);ctx.lineTo(888,180);ctx.closePath();
    ctx.fillStyle=style===3?'#304f46':dark?'#503d72':'#663c74';ctx.fill();
    rule(929,0,3,'#eed3a1',80);
    words('✧',931,117,'50px Georgia','#f9dfb5','center');
  }else{
    ctx.strokeStyle=style===4?'#c9b3de':'#dcc7a6';ctx.lineWidth=2;
    ctx.strokeRect(38,38,width-76,height-76);
    // Fade the illustration into the paper, keeping the excerpt legible.
    landscape(ctx,hero,height-624,style);
    const fade=ctx.createLinearGradient(0,height-634,0,height-75);
    fade.addColorStop(0,baseColor);fade.addColorStop(.6,baseColor+(style===4?'c6':'d5'));fade.addColorStop(1,baseColor);
    rule(0,height-634,width,fade,564);
  }
  let seed=9;
  ctx.fillStyle=dark?'#ffffff09':'#5a3a1d0a';
  for(let i=0;i<34000;i++){
    seed=seed*16807%2147483647;
    const x=seed%width;
    seed=seed*16807%2147483647;
    ctx.fillRect(x,seed%height,2,2);
  }
  let y=start+Math.max(0,(height-(paper?880:342)-start-lines.length*lineHeight)/2);
  words('“',98,y-26,'160px Georgia,serif',gold);
  for(const line of lines){words(line,116,y+36,font);y+=lineHeight;}
  const base=paper?y+72:height-218;
  // A link can be the fallback title of an unnamed shelf item.
  if(title?.trim()&&!/(?:https?|file|orna):\/\//i.test(title)){
    rule(116,base-14,66,gold,3);
    ctx.font=weight+' 40px '+face;
    const book=title.trim().replace(/\s+/g,' ').replace(/^《(.*)》$/u,'$1');
    let label='';
    for(const {segment} of new Intl.Segmenter().segment(book)){
      if(ctx.measureText('《'+label+segment+'…》').width>785){label+='…';break;}
      label+=segment;
    }
    words('《'+label+'》',203,base,ctx.font,soft);
  }
  const x=width/2-97,y0=height-128;
  ctx.save();ctx.beginPath();ctx.roundRect(x,y0,61,61,14);ctx.clip();
  ctx.drawImage(logo,x,y0,61,61);ctx.restore();
  words('Orna',x+77,y0+48,'600 52px -apple-system,BlinkMacSystemFont,Arial,sans-serif',dark?'#f8ebfa':'#453853');
  rule(x-158,y0+30,117,gold,1.6);rule(x+239,y0+30,117,gold,1.6);
  return true;
}

const labels={
  'zh-CN':{
    make:'制作书签',result:'分享书签',cancel:'取消',reset:'重置',edit:'编辑',done:'完成',preview:'预览书签',save:'保存图片',share:'分享',
    theme:['背景','山岚','素笺','暮夜','松烟','藤萝'],type:['字体','书宋','黑体','粗宋'],size:['字号','小号','中号','大号'],
    saved:'已保存到相册',denied:'请在设置中允许 Orna 添加照片',failed:'操作失败，请重试',long:'选文过长，请缩小字号或重新选择较短的段落',loading:'正在制作书签…',
  },
  'zh-TW':{
    make:'製作書籤',result:'分享書籤',cancel:'取消',reset:'重設',edit:'編輯',done:'完成',preview:'預覽書籤',save:'儲存圖片',share:'分享',
    theme:['背景','山嵐','素箋','暮夜','松煙','藤蘿'],type:['字體','書宋','黑體','粗宋'],size:['字級','小','中','大'],
    saved:'已儲存到相簿',denied:'請在設定中允許 Orna 加入照片',failed:'操作失敗，請重試',long:'選文過長，請縮小字級或重新選取較短的段落',loading:'正在製作書籤…',
  },
  ja:{
    make:'しおり作成',result:'しおりを共有',cancel:'キャンセル',reset:'リセット',edit:'編集',done:'完了',preview:'プレビュー',save:'画像を保存',share:'共有',
    theme:['背景','山霞','便箋','夜空','松林','藤色'],type:['書体','明朝','ゴシック','太明朝'],size:['文字サイズ','小','中','大'],
    saved:'写真に保存しました',denied:'設定で Orna に写真の追加を許可してください',failed:'もう一度お試しください',long:'文字を小さくするか、短い文章を選択してください',loading:'作成中…',
  },
  en:{
    make:'Bookmark',result:'Share bookmark',cancel:'Cancel',reset:'Reset',edit:'Edit',done:'Done',preview:'Preview bookmark',save:'Save image',share:'Share',
    theme:['Background','Mist','Paper','Dusk','Pine','Lilac'],type:['Font','Serif','Sans','Bold'],size:['Text size','Small','Medium','Large'],
    saved:'Saved to Photos',denied:'Allow Orna to add photos in Settings',failed:'Please try again',long:'Try a smaller font or a shorter passage',loading:'Creating bookmark…',
  },
};

export function installBookmark({document,signal,locale,title,send}){
  const $=id=>document.getElementById('bookmark-'+id);
  const dialog=$('editor'),art=$('art'),canvas=art.querySelector('canvas');
  const strings=labels[locale]??labels.en;
  let text='',theme=0,type=0,size=1,hero,logo,assets,preview=false,busy=false,timer;
  const defaults=()=>{theme=0;type=0;size=1;};
  const click=(node,fn)=>node.addEventListener('click',event=>{
    if(dialog.open&&!busy&&!signal.aborted)fn(event);
  },{signal});

  $('label').textContent=strings.make;
  document.getElementById('selection-bookmark').setAttribute('aria-label',strings.make);
  $('expand').setAttribute('aria-label',strings.preview);
  for(const key of ['cancel','edit','reset','done','save','share','preview'])
    ($(key).querySelector('span')??$(key)).textContent=strings[key];

  function group(key,choose){
    const parent=$(key+'s'),[label,...values]=strings[key];
    parent.setAttribute('aria-label',label);
    return values.map((value,i)=>{
      const button=document.createElement('button');
      button.setAttribute('data-bookmark-'+key,i);
      if(key==='theme')button.append(document.createElement('i'));
      if(key==='size'){
        button.setAttribute('aria-label',value);
        button.style.fontSize=[14,18,21][i]+'px';
      }
      button.append(key==='size'?'A':value);
      parent.append(button);
      click(button,()=>{choose(i);paint();});
      return button;
    });
  }
  const themes=group('theme',i=>theme=i),types=group('type',i=>type=i),sizes=group('size',i=>size=i);
  function select(buttons,active){
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(active===i)));
  }
  function message(value,temporary=false){
    clearTimeout(timer);
    $('message').hidden=!value;
    $('message').textContent=value||'';
    if(temporary)timer=setTimeout(()=>message(),2800);
  }

  // The illustration stays bundled in the app. Only read it on first use.
  async function localImage(name){
    const response=await fetch('assets/'+name,{signal,credentials:'omit'});
    if(!response.ok&&response.status!==0)throw Error('bookmark_asset');
    const blob=await response.blob();
    if(signal.aborted)return;
    const url=URL.createObjectURL(blob);
    signal.addEventListener('abort',()=>URL.revokeObjectURL(url),{once:true});
    const image=new Image();
    image.src=url;
    await image.decode();
    return image;
  }
  async function loadArt(){
    [hero,logo]=await Promise.all([localImage('activity-landscape.webp'),localImage('icon-128.png')]);
    if(hero)dialog.style.setProperty('--scenery','url("'+hero.src+'")');
  }
  function paint(){
    select(themes,theme);select(types,type);select(sizes,size);
    let ready=false,notice=strings.loading;
    if(hero){
      try{
        ready=drawBookmark(canvas,{text,title,style:theme,type,size,hero,logo});
        notice=strings.long;
      }catch{notice=strings.failed;}
    }
    canvas.hidden=$('preview').disabled=$('expand').disabled=!ready;
    art.classList.toggle('long',canvas.height>2100);
    art.scrollTop=0;
    message(ready?'':notice);
  }
  function showResult(show){
    if(show&&canvas.hidden)return;
    preview=show;
    dialog.classList.toggle('result',show);
    $('heading').textContent=show?strings.result:strings.make;
    for(const id of ['tray','cancel','expand','reset'])$(id).hidden=show;
    for(const id of ['actions','edit','done'])$(id).hidden=!show;
    if(!canvas.hidden)message();
    art.scrollTop=0;
    if(dialog.open)$('heading').focus({preventScroll:true});
  }
  async function output(action,event){
    if(!event.isTrusted||!preview||canvas.hidden)return;
    busy=true;
    for(const id of ['save','share','done','edit'])$(id).disabled=true;
    message();
    try{
      const data=canvas.toDataURL('image/png');
      if(!data.startsWith('data:image/png;base64,'))throw Error('export');
      const result=await send('bookmark',{action,png:data.slice(22)});
      if(!signal.aborted&&dialog.open&&result!=='cancelled'&&result!=='shared')
        message(result==='saved'?strings.saved:result==='denied'?strings.denied:strings.failed,true);
    }catch{if(!signal.aborted)message(strings.failed,true);}
    finally{
      busy=false;
      for(const id of ['save','share','done','edit'])$(id).disabled=false;
    }
  }
  function close(){
    if(dialog.open)dialog.close();
    text='';
    canvas.removeAttribute('aria-label');
    canvas.width=canvas.height=1;
    message();
  }
  dialog.addEventListener('keydown',event=>event.stopPropagation(),{signal});
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)close();},{signal});
  signal.addEventListener('abort',close,{once:true});
  for(const id of ['cancel','done'])click($(id),close);
  for(const id of ['save','share'])click($(id),event=>output(id,event));
  for(const id of ['preview','expand'])click($(id),()=>showResult(true));
  click(canvas,()=>{if(!preview)showResult(true);});
  click($('edit'),()=>showResult(false));
  click($('reset'),()=>{defaults();paint();});
  return async selection=>{
    if(signal.aborted||dialog.open||busy||!selection.trim())return;
    defaults();
    text=selection.trim();
    canvas.setAttribute('aria-label',text);
    showResult(false);
    paint();
    dialog.showModal();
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
