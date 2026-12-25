import MarkdownIt from '../../vendor/chat/markdown.mjs';
import hljs from '../../vendor/chat/highlight.mjs';
import {chatMath} from './chat-math.mjs';
import {t} from '../i18n.mjs';

// The model supplies Markdown, never markup. Do not auto-fetch any remote resource.
const md=new MarkdownIt({html:false,breaks:true,linkify:false,maxNesting:20}).use(chatMath);
const escape=md.utils.escapeHtml;
md.validateLink=href=>{
  if(!/^https?:\/\//i.test(href))return false;
  try{const url=new URL(href);return !url.username&&!url.password;}catch{return false;}
};
md.renderer.rules.link_open=(tokens,i,options,env,renderer)=>{
  tokens[i].attrSet('target','_blank');
  tokens[i].attrSet('rel','noopener noreferrer');
  return renderer.renderToken(tokens,i,options);
};
md.renderer.rules.image=(tokens,i)=>escape(tokens[i].content);
md.renderer.rules.table_open=()=>'<div class="chat-table"><table>';
md.renderer.rules.table_close=()=>'</table></div>';

function codeBlock(tokens,i){
  const {info,content}=tokens[i];
  const lang=info.trim().split(/\s+/,1)[0].toLowerCase();
  const label=/^[a-z0-9_+#.-]{1,32}$/.test(lang)?lang:'';
  let code=escape(content);
  if(label&&content.length<=16000&&hljs.getLanguage(label)){
    try{code=hljs.highlight(content,{language:label,ignoreIllegals:true}).value;}catch{ /* keep plain code */ }
  }
  return '<div class="chat-code"><div class="chat-code-header"><span>'+escape(label)+'</span>'+
    '<button type="button" class="chat-copy-code">'+escape(t('复制代码'))+'</button></div>'+
    '<pre><code>'+code+'</code></pre></div>';
}
md.renderer.rules.fence=md.renderer.rules.code_block=codeBlock;

async function copyCode(event){
  const button=event.currentTarget,win=button.ownerDocument.defaultView;
  try{
    await win.navigator.clipboard.writeText(button.closest('.chat-code').querySelector('code').textContent);
    button.textContent=t('已复制');
  }catch{button.textContent=t('复制失败');}
  win.setTimeout(()=>{button.textContent=t('复制代码');},1400);
}

export function renderAnswer(node,source){
  const template=node.ownerDocument.createElement('template');
  // Only the output of the HTML-disabled parser and local renderers is inserted.
  template.innerHTML=md.render(source);
  const fragment=template.content;
  // Retain unchanged blocks while a later paragraph streams. This also preserves
  // scroll offsets within wide tables, focus on code controls and text selection.
  let previous=node.firstChild;
  while(previous&&fragment.firstChild?.isEqualNode(previous)){
    previous=previous.nextSibling;
    fragment.firstChild.remove();
  }
  while(previous){
    const next=previous.nextSibling;
    previous.remove();previous=next;
  }
  for(const button of fragment.querySelectorAll('.chat-copy-code'))button.addEventListener('click',copyCode);
  node.append(fragment);
}
