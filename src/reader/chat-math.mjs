import temml from '../../vendor/chat/math.mjs';

const maxLength=4096;

function inline(state,silent){
  const {src,pos,posMax}=state;
  const dollar=src[pos]==='$';
  if(!dollar&&!src.startsWith('\\(',pos)&&!src.startsWith('\\[',pos))return false;
  if(dollar&&(src[pos-1]==='$'||src[pos+1]==='$'||/\s/.test(src[pos+1])))return false;
  const start=pos+(dollar?1:2);
  const close=dollar?'$':src[pos+1]==='('? '\\)':'\\]';
  for(let i=start;i<posMax&&i-start<=maxLength;i++){
    if(src[i]==='\n'||src[i]==='`'||dollar&&src.startsWith('\\$',i))break;
    if(src.startsWith(close,i)){
      // A dollar sign introducing a price must never close another price.
      if(i===start||dollar&&(/\s/.test(src[i-1])||/\d|\$/.test(src[i+1])))break;
      if(!silent){
        const token=state.push('chat_math_inline','span',0);
        token.content=src.slice(start,i);
        token.markup=src.slice(pos,i+close.length);
      }
      state.pos=i+close.length;
      return true;
    }
    if(src[i]==='\\')i++;
  }
  if(dollar)return false;
  // Keep the backslash visible while streaming an incomplete delimiter.
  if(!silent)state.pending+=src.slice(pos,start);
  state.pos=start;
  return true;
}

function block(state,line,end,silent){
  const start=state.bMarks[line]+state.tShift[line];
  if(state.sCount[line]-state.blkIndent>=4)return false;
  const open=state.src.slice(start,start+2);
  if(open!=='$$'&&open!=='\\[')return false;
  const close=open==='$$'?'$$':'\\]';
  for(let i=line;i<end&&state.eMarks[i]-start<=maxLength+4;i++){
    if(state.isEmpty(i)||state.sCount[i]<state.blkIndent)return false;
    const content=state.src.slice(state.bMarks[i]+state.tShift[i],state.eMarks[i]).trimEnd();
    if(content.startsWith('`')||content.startsWith('~~~'))return false;
    if(!content.endsWith(close)||i===line&&content.length===2)continue;
    const raw=state.getLines(line,i+1,state.blkIndent,false).trim();
    const math=raw.slice(2,-2).trim();
    if(!math)return false;
    if(silent)return true;
    const token=state.push('chat_math_block','div',0);
    token.map=[line,i+1];token.content=math;token.markup=raw;
    state.line=i+1;
    return true;
  }
  return false;
}

export function chatMath(md){
  md.inline.ruler.before('escape','chat_math_inline',inline);
  md.block.ruler.before('fence','chat_math_block',block,{alt:['paragraph']});
  function render(tokens,index){
    const token=tokens[index],displayMode=token.block;
    const tag=displayMode?'div':'span';
    let html;
    try{
      html=temml.renderToString(token.content,{displayMode,trust:false,throwOnError:true,maxExpand:200,maxSize:[20,20]});
      // TeX labels and cross-references have no target in a chat message.
      if(/\s(?:id|href)=/.test(html))html=null;
    }catch{ /* Invalid or incomplete TeX stays readable. */ }
    return '<'+tag+' class="chat-math-'+(displayMode?'block':'inline')+'">'+
      (html||md.utils.escapeHtml(token.markup))+'</'+tag+'>';
  }
  md.renderer.rules.chat_math_inline=md.renderer.rules.chat_math_block=render;
}
