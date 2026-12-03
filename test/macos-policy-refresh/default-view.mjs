// Sample the real visible browser tab strip without AppleEvents permissions.
// CDP in the separate native fixture verifies every transient target.
export function policyViewSnapshot(lines){
 const norm=s=>s.trim().replace(/\s+/g,' ');
 const address=lines.find(l=>/^edge:\/\/policy\/?$/i.test(l.text.replace(/\s+/g,'')));
 if(!address)return null;
 if(!lines.some(l=>/^Reload Policies$/i.test(norm(l.text)))||
    !lines.some(l=>/^Export to JSON$/i.test(norm(l.text))))return null;
 const tabs=lines.filter(l=>l.y>=address.y-64&&l.y<=address.y-14).sort((a,b)=>a.x-b.x).map(l=>norm(l.text));
 if(!tabs.some(t=>/^Policies$/i.test(t)))return null;
 return {tabs};
}
export function samePolicyView(before,after){
 return !!before?.view&&!!after?.view&&JSON.stringify(before.view.tabs)===JSON.stringify(after.view.tabs)&&
  Array.isArray(before.windows)&&before.windows.length>0&&JSON.stringify(before.windows)===JSON.stringify(after.windows);
}
