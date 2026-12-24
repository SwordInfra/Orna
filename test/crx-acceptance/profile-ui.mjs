import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const command=(bin,args)=>execFileSync(bin,args,{encoding:'utf8',timeout:15000}).trim();

// Vision sometimes drops dots from the Install… review button. Use the
// same label for matching and for tracking the separate consent step.
const normal=s=>s.trim().toLowerCase().replace(/^install\s*(?:…|\.{1,3})$/,'install...');

// CI-only normal GUI interaction. Only click text on the real screen when
// the disposable test profile/extension title is also visible.
export function chooseAction(lines,title,mode,state={}){
 const allText=normal(lines.map(l=>l.text).join(' '));
 const has=s=>allText.includes(normal(s));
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
  // Vision can omit the entire bold heading of the small unsigned-profile
  // warning. Accept this exact transition only after reviewing this test
  // profile in the same disposable runner session.
  if(!has(title)){
   if(state.reviewedTitle===title&&has('System Settings')&&has('Device Management')&&
      has('The author of this profile is unknown.')&&has('Make sure you trust the sender before installing.')&&
      button(['show details'])&&button(['cancel'])&&install&&normal(install.text)==='install')
    return {type:'c',...install};
   return null;
  }
  if(install)return {type:'c',...install};
  // On a 1080p desktop Vision can omit the small gray review hint.
  // Only open the exact test row in Device Management. This cannot consent.
  const downloaded=titleLine&&normal(titleLine.text)===normal(title)&&
   has('System Settings')&&has('Device Management')&&has('Downloaded')&&
   !button(['cancel','show details']);
  if(titleLine&&(downloaded||(has('Profile not installed')&&has('Double-click to review'))))
   return {type:'dc',...titleLine};
 }
 const expectedHost=state.expectedHost||'swordlab.dev';
 if(mode==='install-link'&&lines.some(l=>{
  const text=normal(l.text).replace(/^https?:\/\//,'');
  return text===expectedHost||text===expectedHost+(state.expectedPath||'/products/orna/download/ci/');
 })){
  const link=button(['install test extension']);
  if(link)return {type:'c',...link};
 }
 if(mode==='browser'&&has(title)){
  const add=button(['add extension','add']);
  if(add)return {type:'c',...add};
 }
 return null;
}
export function chooseProfileAction(lines,title,state,readDialog){
 const action=chooseAction(lines,title,'profile',state);
 const text=lines.map(l=>l.text).join(' ');
 // An explicit named confirmation on the desktop must never be overruled.
 if(/are you sure you want to install\s+profile\s+/i.test(text))return action;
 const warning=/the author of this profile is unknown/i.test(text);
 if(!warning&&(action||!/are you sure you want to install this profile/i.test(text)))return action;
 const detail=readDialog();
 const named=/are you sure you want to install\s+profile\s+/i.test(detail.map(l=>l.text).join(' '));
 if(warning&&!named)return action;
 // Match the title and button together in the same crop, never across views.
 return chooseAction(detail,title,'profile',state);
}
export function chooseBrowserAction(lines,title,readDialog){
 const action=chooseAction(lines,title,'browser');
 if(action)return action;
 // Browser dialogs follow their window, not the center of the desktop.
 // The heading only locates the crop. Recheck both title and button in it.
 const heading=lines.find(l=>l.text.toLowerCase().includes(title.toLowerCase()))||
  lines.find(l=>/^add\s+["“]/i.test(l.text.trim()));
 if(heading)return chooseAction(readDialog(heading),title,'browser');
 // Chrome 159: Vision clipped the leading A and confused CI-C with C-e.
 // Use this hint only to position the existing magnified screenshot crop.
 if(title!=='OrnaCI-C')return null;
 const clipped=lines.find(l=>/^dd\s+["“]OrnaCI?-[ce]["”]\?$/i.test(l.text.trim()));
 if(!clipped)return null;
 const detail=readDialog(clipped);
 const prompts=detail.filter(l=>/^add\s+["“]/i.test(l.text.trim()));
 const buttons=detail.filter(l=>normal(l.text)==='add extension');
 if(prompts.length!==1||!/^Add ["“]OrnaCI-C["”]\?$/.test(prompts[0].text.trim())||
    !detail.some(l=>normal(l.text)==='cancel')||buttons.length!==1)return null;
 return {type:'c',...buttons[0]};
}
export function screenAction({app,mode,title,evidence,recognizer,state={}}){
 command('osascript',['-e',`tell application "${app}" to activate`]);
 const screen=join(evidence,mode+'-latest.png');
 command('screencapture',['-x',screen]);
 const lines=JSON.parse(command(recognizer,[screen]));
 const readDialog=anchor=>{
  const args=anchor?['browser',String(anchor.x),String(anchor.y)]:['modal'];
  const detail=JSON.parse(command(recognizer,[screen,...args]));
  console.log(mode+' modal:',JSON.stringify(detail.map(l=>l.text)));
  return detail;
 };
 const action=mode==='profile'?chooseProfileAction(lines,title,state,readDialog):
  mode==='browser'?chooseBrowserAction(lines,title,readDialog):chooseAction(lines,title,mode,state);
 console.log(mode+' screen:',JSON.stringify(lines.map(l=>l.text)));
 if(!action)return 'no matching screen action';
 command('cliclick',[`${action.type}:${action.x},${action.y}`]);
 if(mode==='profile'&&normal(action.text)==='install...')
  state.reviewedTitle=title;
 if(mode==='profile'&&normal(action.text)==='install')delete state.reviewedTitle;
 return 'clicked '+action.type+' '+action.text;
}
