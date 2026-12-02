// Distinguish a failed native file operation from a runner/installation failure.
export function verdict(report){
  const required=['nativeBackground','originalPath','tabClosed','readWhileOpen','readAfterClose','readNeverOpened','coverAndPageCount','uploadAfterClose','retryMissingFile','disabledUpload'];
  if(!report?.completed||report.checks?.nativeBackground?.ok!==true)return 'blocked';
  if(report.checks?.originalPath?.ok===true&&report.checks?.tabClosed?.ok===true&&report.checks?.readAfterClose?.error==='local_file_read_failed'&&report.checks?.readNeverOpened?.error==='local_file_read_failed')return 'path-only-failed';
  if(required.every(key=>report.checks?.[key]?.ok===true))return 'pass';
  return 'failed';
}
