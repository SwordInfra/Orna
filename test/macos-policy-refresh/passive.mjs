import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';

// Product budget: a short settling interval, never a periodic 15-minute poll.
export const PASSIVE_BUDGET_MS=10000;
export function passiveQualified(result,meta){
 return result.profileInstalled===true&&result.invocation===undefined&&
  Number.isFinite(result.readyAtMs)&&result.readyAtMs>=0&&result.readyAtMs<=PASSIVE_BUDGET_MS&&
  result.sameProcessAndTabs===true&&Array.isArray(result.newTargets)&&result.newTargets.length===0&&
  Array.isArray(result.newPages)&&result.newPages.length===0&&policyConfirmed(result.rows||[],meta);
}
