// Additive settings contract. Never infer limits from a plan name or use
// this cached information to authorize a cloud request.
const nonnegative=value=>Number.isSafeInteger(value)&&value>=0;
export function entitlementLimits(remote){
  const limits=remote?.entitlement_limits;
  return limits&&nonnegative(limits.storage_bytes)&&
    (limits.synced_records===null||nonnegative(limits.synced_records))
    ?{synced_records:limits.synced_records,storage_bytes:limits.storage_bytes}:undefined;
}
export function limitsExpanded(before,after){
  if(!after)return false;
  if(!before)return after.storage_bytes>0||after.synced_records===null||after.synced_records>0;
  return after.storage_bytes>before.storage_bytes||
    (before.synced_records!==null&&(after.synced_records===null||after.synced_records>before.synced_records));
}
