import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const command=(bin,args)=>execFileSync(bin,args,{encoding:'utf8',timeout:15000}).trim();

// CI-only normal GUI interaction. Only click text on the real screen when
// the disposable test profile/extension title is also visible.
export function chooseAction(lines,title,mode){
 const normal=s=>s.trim().replace(/…/g,'...').toLowerCase();
 const allText=normal(lines.map(l=>l.text).join(' '));
 const has=s=>allText.includes(normal(s));
 if(!has(title))return null;
 const titleLine=lines.find(l=>normal(l.text)===normal(title))||
  lines.find(l=>normal(l.text).includes(normal(title)));
 const button=names=>lines.find(l=>names.includes(normal(l.text)));
 if(mode==='profile'){
  const install=button(['install','install...']);
  // A modal leaves the downloaded profile row visible underneath.
  // Match the confirmation itself and prioritize the foreground action.
  const confirmation=allText.match(/are you sure you want to install\s+profile\s+[“"']?([^”"'?]+)[”"']?\?/);
  if(confirmation){
   if(!normal(confirmation[1]).includes(normal(title)))return null;
   return install?{type:'c',...install}:null;
  }
  if(install)return {type:'c',...install};
  if(titleLine&&has('Profile not installed')&&has('Double-click to review'))
   return {type:'dc',...titleLine};
 }
 if(mode==='browser'){
  const add=button(['add extension','add']);
  if(add)return {type:'c',...add};
 }
 return null;
}
export function screenAction({app,mode,title,evidence,recognizer}){
 command('osascript',['-e',`tell application "${app}" to activate`]);
 const screen=join(evidence,mode+'-latest.png');
 command('screencapture',['-x',screen]);
 const lines=JSON.parse(command(recognizer,[screen]));
 const action=chooseAction(lines,title,mode);
 console.log(mode+' screen:',JSON.stringify(lines.map(l=>l.text)));
 if(!action)return 'no matching screen action';
 command('cliclick',[`${action.type}:${action.x},${action.y}`]);
 return 'clicked '+action.type+' '+action.text;
}
