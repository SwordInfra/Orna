// Distinguish a failed native file operation from a runner/installation failure.
export function verdict(report){
  const required=['nativeBackground','originalPath','tabClosed','readWhileOpen','readAfterClose','readNeverOpened','coverAndPageCount','uploadAfterClose','retryMissingFile','disabledUpload'];
  if(!report?.completed||report.checks?.nativeBackground?.ok!==true)return 'blocked';
  if(report.checks?.tabClosed?.ok===true&&report.checks?.readAfterClose?.ok===false&&report.checks?.readNeverOpened?.ok===false)return 'path-only-failed';
  if(required.every(key=>report.checks?.[key]?.ok===true))return 'pass';
  return 'failed';
}
