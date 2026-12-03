import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {nativeRefreshQualified} from './native-refresh.mjs';

export function managedPreferenceHandles(output){
 return [...new Set(output.split('\n').filter(line=>line.startsWith('n')).map(line=>line.slice(1)).filter(path=>/^(?:\/System\/Volumes\/Data)?\/Library\/Managed Preferences(?:\/|$)/.test(path)))];
}
export function diagnosticControlQualified(control,meta){
 return Array.isArray(control.before)&&!policyConfirmed(control.before,meta)&&nativeRefreshQualified(control,meta);
}
