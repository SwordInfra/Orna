// Shared artwork for editing, preview, Photos and Share. The QR encodes only
// https://swordlab.dev/products/orna/ with a four-module quiet zone.
const qrMatrix=[
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000",
  "0000111111100011100110011011111110000",
  "0000100000100010000001100010000010000",
  "0000101110101111101010100010111010000",
  "0000101110101001000001001010111010000",
  "0000101110101001011101111010111010000",
  "0000100000101010111111001010000010000",
  "0000111111101010101010101011111110000",
  "0000000000001010110010011000000000000",
  "0000101111100100101001010011111000000",
  "0000001001011111000000110111100010000",
  "0000110010110011100110000000000000000",
  "0000110101011011001100111100110100000",
  "0000101010100010000101001001011000000",
  "0000010000011011111010011111100010000",
  "0000000111111001111100001011011000000",
  "0000101111000101110010001101000100000",
  "0000101001110101101001000000011000000",
  "0000100100000111000010111111101010000",
  "0000101101111000000101100101001000000",
  "0000100100011100101000001001100100000",
  "0000100110101110000111001111101110000",
  "0000000000001101011010001000111110000",
  "0000111111100000111110011010111000000",
  "0000100000101100110010111000100010000",
  "0000101110101001101001001111101100000",
  "0000101110101101010010001001011110000",
  "0000101110101100000111111111111100000",
  "0000100000100011000010001101010100000",
  "0000111111101001100001100110111000000",
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000",
  "0000000000000000000000000000000000000"
];

function rng(k){return ()=>{k=(48271*k)%2147483647;return k/2147483647}}
function path(c,d,fill,line,width=1){
 const p=new Path2D(d);
 if(fill){c.fillStyle=fill;c.fill(p)}
 if(line){c.strokeStyle=line;c.lineWidth=width;c.stroke(p)}
}
function star(c,x,y,r,color){
 c.save();c.translate(x,y);c.scale(r,r);
 path(c,'M0-1Q.06-.06 .75 0Q.06.06 0 1Q-.06.06-.75 0Q-.06-.06 0-1',color);
 c.restore()
}
let grain;
function texture(c,H,opacity=.12){
  if(!grain){
    const r=rng(338);const g=document.createElement('canvas');g.width=g.height=384;
    let ctx=g.getContext('2d'),img=ctx.createImageData(384,384);
    for(let i=0;i<img.data.length;i+=4){
      const v=r()*255;img.data[i]=v;img.data[i+1]=v;img.data[i+2]=v;img.data[i+3]=Math.round(6+r()*17)
    }
    ctx.putImageData(img,0,0);grain=g
  }
  c.save();c.fillStyle=c.createPattern(grain,'repeat');c.globalAlpha=opacity;c.fillRect(0,0,1080,H);c.restore()
}
const themesInk=[
  ['#1f3530','#416657','#edf5ef','#203f3a'],
  ['#3f2b26','#94563c','#fcf1e8','#582a1a'],
  ['#332d44','#745782','#f2edf6','#423044'],
  ['#203342','#456982','#eaf2f7','#112e42'],
  ['#333926','#6d7038','#f4f5e8','#323b21'],
  ['#422e28','#896542','#fbf4e8','#422c1a']
];
export function photo(c,hero,i,x,y,w,h,focus=.5,cy=.49) {
  // Source is a sheet of two columns by three rows. Cut inside each photo's bleed.
  const W=hero.naturalWidth/2,H=hero.naturalHeight/3;
  let sx=W*(i%2)+3, sy=H*Math.floor(i/2)+3, sw=W-6, sh=H-6;
  let fit=Math.max(w/sw,h/sh);
  sx+=(sw-w/fit)*focus;sy+=(sh-h/fit)*cy;
  c.save();c.imageSmoothingQuality='high';
  c.drawImage(hero,sx,sy,w/fit,h/fit,x,y,w,h);
  c.restore()
}
function line(c,x,y,w,color,height=2){
 c.save();c.fillStyle=color;c.fillRect(x,y,w,height);c.restore()
}
function sign(c,H,t,i,dated,qr){
 const [ink,accent]=themesInk[i],m=t===1?78:94,foot=qr?272:180;
 const y=H-foot/2-2;
 c.save();
 line(c,m,H-foot,1080-2*m,accent+'46',2);
 c.translate(qr||dated?m+83:540,y);
 c.fillStyle=accent;c.textAlign='left';c.textBaseline='middle';c.font='600 47px Arial,sans-serif';c.letterSpacing='-1.4px';
 c.fillText(qr?'Orna Reader':'Orna',-17,2);
 c.lineJoin='round';c.lineCap='round';
 path(c,'M-55 19Q-65 12-80 13V-15Q-70-15-60-9 M-55 19Q-45 12-30 13V-15Q-41-15-47-10 M-55 18V0',null,accent,3.8);
 star(c,-55,-15,12,accent);
 c.restore();
 if(dated){
   c.save(); c.textAlign=qr?'left':'right';c.textBaseline='middle';c.fillStyle=accent;
   c.font=(qr?'35':'38')+'px Lora';c.letterSpacing='1px';
   if(qr)line(c,m+374,y-17,2,accent+'6b',34);
   c.fillText(dated,qr?m+401:1080-m,y+2);c.restore()
 }
 if(!qr)return;
 c.save();
 const cell=6,side=cell*qrMatrix.length,x=1080-m-side,top=Math.round(y-side/2);
 c.fillStyle='#fff';c.fillRect(x,top,side,side);
 c.fillStyle=ink;
 qrMatrix.forEach((r,v)=>{
   for(let u=0;u<r.length;u++)if(r[u]==='1')c.fillRect(x+u*cell,top+v*cell,cell,cell);
 });
 c.restore()
}
function drawCover(c,hero,t,i,book,head,H){
 const {name,sub,latin:en}=book??{};
 const [ink,accent,paper,dark]=themesInk[i];

 c.save();
 c.fillStyle=t===0?'#fffefc':t===1?'#fffdf8':paper;
 c.fillRect(0,0,1080,H);
 c.textBaseline='middle';
 if(t===0){
   photo(c,hero,i,0,0,1080,head);
   if(book){
    const g=c.createLinearGradient(0,0,en?1040:680,0);
    g.addColorStop(0,'#0a09145e');g.addColorStop(.54,'#130b1c2b');g.addColorStop(1,'#16091600');
    c.fillStyle=g;c.fillRect(0,0,1080,head);
    c.fillStyle='#fffdf6';c.textAlign='center';
    c.shadowColor='#0b0a142e';c.shadowBlur=9;
    if(en){
      c.font='97px Garamond';c.textAlign='left';c.fillText(fit(c,name,905),87,sub?head*.445:head/2);
      c.font='38px Inter';if(sub)c.fillText(fit(c,sub,895),96,head*.445+99)
    }else{
      const units=chars(name),start=(head-386)/2;
      const groups=columns(units.length>24?units.slice(0,23).join('')+'…':name,4,6);
      c.font='84px Wen';c.lineJoin='round';c.strokeStyle='#fffdf6';c.lineWidth=1.3;
      groups.forEach((col,index)=>{
        const x=(sub?253:141)+(groups.length-index-1)*114;
        col.forEach((ch,idx)=>{
          const y=start+40+idx*Math.min(101,340/Math.max(1,col.length-1));
          c.fillText(ch,x,y);c.strokeText(ch,x,y);
        });
      });
      if(sub){
        const small=chars(sub);
        if(small.length>9)small.splice(8,small.length,'…');
        line(c,174,start,2,'#fffdf8a6',Math.max(118,small.length*48-8));
        c.font='36px "Songti SC",serif';
        small.forEach((ch,idx)=>c.fillText(ch,116,start+19+idx*48));
      }
    }
   }
 }else if(t===1){
   const margin=61;
   const imgH=book?405:head-margin;
   photo(c,hero,i,margin,margin,1080-2*margin,imgH,.5,.48);
   if(book){
     c.font=en?'76px Garamond':'64px "Songti SC","STSong","Noto Serif CJK SC",serif';c.fillStyle=ink;c.textAlign='left';c.letterSpacing=en?'0px':'2px';
     c.fillText(fit(c,name,sub?556:924),78,556);
     c.textAlign='right';c.letterSpacing='1px';c.font=en?'34px Lora':'39px Wen';c.fillStyle=accent;if(sub)c.fillText(fit(c,sub,330),1001,561);
     line(c,78,637,924,accent+'66',2)
   }
 }else{
   const h=book?510:head;
   photo(c,hero,i,0,0,1080,h,.5,.35);
   const veil=c.createLinearGradient(0,0,0,h);
   veil.addColorStop(0,paper+'00');veil.addColorStop(.31,paper+'07');veil.addColorStop(.48,paper+'21');
   veil.addColorStop(.70,paper+'92');veil.addColorStop(.91,paper+'f7');veil.addColorStop(1,paper);
   c.fillStyle=veil;c.fillRect(0,0,1080,h+1);
   if(book){
     c.fillStyle=dark;c.textAlign='center';c.font=en?'88px Garamond':'72px "Songti SC","STSong","Noto Serif CJK SC",serif';c.letterSpacing=en?'1px':'6px';
     c.fillText(fit(c,name,914),540,sub?480:520);
     c.font=en?'39px Lora':'37px Wen';c.letterSpacing='3px';c.fillStyle=accent;
     if(sub){
     const label=fit(c,sub,730),labelWidth=c.measureText(label).width;
     c.fillText(label,540,571);
     line(c,540-labelWidth/2-95,569,60,accent+'9d');line(c,540+labelWidth/2+35,569,60,accent+'9d');
     }
   }
 }
 c.restore();
}


const glyphs=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const chars=value=>Array.from(glyphs.segment(value),part=>part.segment);
const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export const chineseFonts=[
  '"Songti SC","STSong","Noto Serif CJK SC","Hiragino Mincho ProN",serif',
  '"PingFang SC","Hiragino Sans","Noto Sans CJK SC",sans-serif',
  'Wen,"Kaiti SC",serif','Brush,"Kaiti SC",serif',
];
export const latinFonts=['Garamond','Lora','Inter','Caveat'];
export const isLatin=text=>!cjk.test(text)&&/\p{Script=Latin}/u.test(text);

function caption(title){
  // The reader may supply a source URL as the fallback title.
  if(!title||/(?:[a-z][\w+.-]*:\/\/|(?:^|\s)(?:data:|blob:|file:|www\.|\/))/i.test(title))return null;
  const book=title.trim().replace(/\s+/gu,' ').replace(/^《(.*)》$/u,'$1');
  if(!book)return null;
  const [name,sub='']=book.split(/：|:\s+|\s+[-—]\s+/u,2);
  return {name,sub,latin:!cjk.test(name)};
}
function fit(c,text,width){
  if(c.measureText(text).width<=width)return text;
  let row='';
  for(const {segment} of glyphs.segment(text)){
    if(c.measureText(row+segment+'…').width>width)break;
    row+=segment;
  }
  return row+'…';
}
function columns(text,rows,limit){
  const units=chars(text);
  const count=Math.min(limit,Math.ceil(units.length/rows));
  const result=[];
  for(let i=count;i>0;i--){
    let take=Math.ceil(units.length/i);
    while(take<units.length&&/[，。！？、”》]/.test(units[take]))take++;
    result.push(units.splice(0,take));
  }
  return result;
}

// Keep English words and closing punctuation intact where possible. Fall
// back to graphemes inside over-wide tokens, including unbroken PDF text.
function wrap(c,text,width,balanced){
  const rows=[];
  const words=new Intl.Segmenter(undefined,{granularity:'word'});
  for(const p of text.split('\n')){
    if(!p){rows.push('');continue;}
    const breaks=new Set();
    for(const {index,segment} of words.segment(p))breaks.add(index+segment.length);
    const units=[];
    for(const {segment} of glyphs.segment(p)){
      const prev=units.at(-1);
      if(prev&&prev.length<60&&((/^[a-zA-Z0-9’'-]+$/.test(prev)&&/^[a-zA-Z0-9’'-]$/.test(segment))||
          /^[、，。！？；：’”）》…]$/.test(segment)))units[units.length-1]+=segment;
      else units.push(segment);
    }
    const tokens=units.flatMap(u=>u.length>1&&c.measureText(u).width>width?chars(u):[u]);
    let start=0,offset=0;
    // Balance short lines as in the preview. For paragraphs, prefer a
    // filled line ending on a word boundary and avoid orphan punctuation.
    while(start<tokens.length){
      let line='',best='',end=start,cost=Infinity;
      for(let j=start;j<tokens.length&&j<start+100;j++){
        line+=tokens[j];
        const len=c.measureText(line).width;
        if(len>width&&j>start)break;
        const last=j===tokens.length-1;
        const split=!last&&!breaks.has(offset+line.length);
        const score=last?-1:(1-len/width)**2+(split?(balanced?.11:.009):0)+
          (/[“‘（《]$/.test(line)?1:0)-(balanced&&/[。？！；，]$/.test(line)?.036:0);
        if(score<cost){cost=score;end=j+1;best=line;}
      }
      rows.push(best);
      if(rows.length>100)return null;
      start=end;
      offset+=best.length;
    }
  }
  return rows;
}

export function drawBookmark(canvas,{text,title,hero,theme=0,scene=0,type,size=1,form=0,credit=true,dated=true,qr=true,date}){
  if(!text||text.length>8192)return false;
  text=text.replace(/\r\n?/g,'\n');
  const c=canvas.getContext('2d'),latin=isLatin(text),short=!latin&&chars(text).length<=22;
  const vertical=form===2&&!latin,center=form===1;
  const book=credit?caption(title):null;
  const margin=theme===1?78:94,width=1080-margin*2;
  const sizeScale=latin?[1.22,1.04,1,1.24][type??1]:[1,.98,1.07,1.09][type??2];
  const f=Math.round([48,55,64][size]*(short?1.31:1)*sizeScale);
  const lead=Math.round(f*(latin?1.55:1.88));
  const face=f+'px '+latinFonts[latin?(type??1):1]+','+chineseFonts[latin?2:(type??2)];
  c.font=face;
  c.letterSpacing='0px';
  const limit=Math.floor(width/(1.55*f));
  const paragraphs=text.split('\n');
  const lines=vertical
    ?short&&paragraphs.length<=limit?paragraphs.map(chars):columns(paragraphs.join(''),Math.max(8,Math.floor(630/f)),limit)
    :wrap(c,text,width,latin||center);
  if(!lines?.length)return false;
  const span=vertical?Math.ceil(Math.max(...lines.map(x=>x.length))*f*1.18):(lines.length-1)*lead+f;
  const head=book?[603,638,602][theme]:[469,480,475][theme];
  const pad=theme===0?90:78,foot=qr?272:180;
  const height=foot+Math.max(short?1090:1170,Math.ceil(head+pad+span+pad));
  if(height>8192)return false;
  canvas.width=1080;
  canvas.height=height;
  drawCover(c,hero,theme,scene,book,head,height);
  texture(c,height,theme===1?.14:.06);
  const yTop=head+(height-foot-head-span)/2;
  c.textBaseline='middle';
  c.font=face;
  c.fillStyle=themesInk[scene][0];
  if(vertical){
    const step=Math.min(f*1.88,width/lines.length);
    let x=540+(lines.length-1)*step*.5;
    c.textAlign='center';
    for(const col of lines){
      let y=yTop+f/2;
      for(const ch of col){
        if(/[，。、]/.test(ch))c.fillText(ch,x+f*.55,y-f*.52);
        else if(ch==='—'){c.save();c.translate(x,y);c.rotate(Math.PI*.5);c.fillText(ch,0,0);c.restore();}
        else c.fillText(ch,x,y);
        y+=f*1.18;
      }
      x-=step;
    }
  }else{
    c.textAlign=center?'center':'left';
    lines.forEach((row,idx)=>{
      c.letterSpacing='0px';
      if(!latin&&!center&&row.length>=10&&idx!==lines.length-1){
        const extra=(width-c.measureText(row).width)/row.length;
        if(extra>0&&extra<f*.105)c.letterSpacing=extra+'px';
      }
      c.fillText(row,center?540:margin,yTop+f*.48+idx*lead);
    });
  }
  c.letterSpacing='0px';
  sign(c,height,theme,scene,dated&&date,qr);
  return true;
}
