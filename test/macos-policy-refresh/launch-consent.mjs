// Only for the first launch of genuine, signature-checked Edge on a disposable
// macOS runner. Never approve malware warnings or a different application.
export function chooseEdgeLaunchConsent(lines){
 const normalized=lines.map(l=>l.text.toLowerCase().replace(/[“”"]/g,'')).join(' ').replace(/\s+/g,' ');
 if(!normalized.includes('microsoft edge is an app downloaded from the internet')||
    !normalized.includes('are you sure you want to open it?')||
    !normalized.includes('apple checked it for malicious software and none was detected'))return null;
 const open=lines.filter(l=>l.text.trim()==='Open');
 const cancel=lines.filter(l=>l.text.trim()==='Cancel');
 if(open.length!==1||cancel.length!==1)return null;
 const a=open[0],b=cancel[0];
 if(![a.x,a.y,b.x,b.y].every(Number.isFinite)||a.x<=b.x||a.x-b.x>200||Math.abs(a.y-b.y)>12)return null;
 const message=lines.find(l=>l.text.includes('Are you sure you want to open it?'));
 if(!message||a.y<=message.y||a.y-message.y>250||Math.abs((a.x+b.x)/2-message.x)>100)return null;
 return {x:a.x,y:a.y};
}

// codesign interprets a requirement without the leading "=" as a filename.
// Keep signature, sealed-resource, pinned identity and symlink validation.
// The optional all-strict sideband check rejects the hosted runner's genuine
// Edge Widgets bundle for Finder metadata (run 47070714078, attempt 2).
// Do not change the installed app, xattrs, quarantine, or Gatekeeper policy.
// LaunchServices still performs the OS's normal first-open assessment.
export function edgeSignatureVerificationArgs(){
 return [
  '--verify','--strict=symlinks','-R',
  '=anchor apple generic and identifier "com.microsoft.edgemac" and certificate leaf[subject.OU] = "UBF8T346G9"',
  '/Applications/Microsoft Edge.app'
 ];
}
