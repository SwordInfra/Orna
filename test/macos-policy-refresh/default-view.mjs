// Sample the real visible browser tab strip without AppleEvents permissions.
// CDP in the separate native fixture verifies every transient target.
export function policyControls(lines){
 const normalize=s=>s.trim().replace(/\s+/g,' ');
 const reload=lines.find(l=>/^Reload Policies$/i.test(normalize(l.text)));
 const exportButton=lines.find(l=>/^Export to JSON$/i.test(normalize(l.text)));
 if(!reload||!exportButton||reload.y<130||Math.abs(reload.y-exportButton.y)>12||reload.x>=exportButton.x)return null;
 return {reload,exportButton};
}
const tabText=text=>text.trim().replace(/^[^\p{L}\p{N}]+/u,'').trim().replace(/\s+/g,' ');
export function policyViewSnapshot(lines){
 if(!policyControls(lines))return null;
 // The policy tab title is separate from the larger page heading. A
 // missing or icon-prefixed omnibox OCR result cannot invalidate it.
 const title=lines.find(l=>l.y>=30&&l.y<=105&&/^Policies$/i.test(tabText(l.text)));
 if(!title)return null;
 const tabs=lines.filter(l=>Math.abs(l.y-title.y)<=12&&l.x>=140).sort((a,b)=>a.x-b.x).map(l=>tabText(l.text)).filter(t=>t&&!/^x$/i.test(t));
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

// The current New Tab screenshot has the Chat button on the same
// horizontal row as the empty omnibox, 40 points below its tab title.
// Use those two observed anchors instead of keyboard modifiers.
export function newTabAddressPoint(lines){
 if(!shouldPreparePolicyTab(lines))return null;
 if(lines.some(l=>/^Cancel$/i.test(l.text.trim()))&&lines.some(l=>/^(?:Open|Save|Print)$/i.test(l.text.trim())))return null;
 const tab=lines.find(l=>l.y>=30&&l.y<=105&&/^New tab$/i.test(l.text.trim()));
 const chat=tab&&lines.find(l=>/^Chat$/i.test(l.text.trim())&&l.y-tab.y>=32&&l.y-tab.y<=48&&l.x-tab.x>=400);
 if(!chat)return null;
 return {x:tab.x+160,y:chat.y};
}
// The fixed URL is typed only into the confirmed foreground fixture. OCR
// before Return is diagnostic evidence, not a second source of truth. The
// actual policy page must still be observed after submitting the URL.
export async function preparePolicyObserver({address,assertForeground,click,type,capture,submit}){
 await assertForeground();
 await click(address);
 await type('edge://policy/');
 await capture();
 await assertForeground();
 await submit();
}
