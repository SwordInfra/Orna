// Reader is a base feature. Chrome always uses it for enrolled PDF records;
// Edge follows the last account-scoped preference, including offline use.
export function readerPolicyFromSettings(remote){
  return typeof remote?.reader_enabled==='boolean'?{enabled:remote.reader_enabled}:null;
}
export function readerEnabled(policy,kind){
  return kind==='chrome'||kind==='edge'&&policy?.enabled===true;
}
