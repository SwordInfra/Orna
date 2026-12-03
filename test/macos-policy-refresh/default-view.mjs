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

// A clean default profile may ignore the requested startup URL and show
// its ordinary first-run new tab instead. Prepare that existing tab before
// authorization; never navigate during the native refresh measurement.
export function shouldPreparePolicyTab(lines){
 if(policyViewSnapshot(lines))return false;
 if(!lines.some(l=>l.y<30&&/\bEdge\b/i.test(l.text)))return false;
 if(lines.some(l=>/Are you sure you want to open it|Verifying.*Microsoft Edge|allow.*control/i.test(l.text)))return false;
 return lines.some(l=>l.y>=30&&l.y<=105&&/^(?:New tab|about:blank)$/i.test(l.text.trim()))&&
  lines.some(l=>/Import favorites|Search the web|about:blank/i.test(l.text));
}

// Prepare the observer with the existing browser's ordinary URL handoff,
// before taking the window/tab baseline or installing any authorization.
export function policyObserverArgs(){
 return ['edge://policy/'];
}
