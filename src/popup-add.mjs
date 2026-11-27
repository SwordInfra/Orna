import { describeRecordUrl } from './core.mjs';

// The sentinel is not a persisted category ID.
export const NEW_CATEGORY = '__new_category__';

export function resolveAddTarget({mode,tab,url,currentKind,linkKind}) {
  if (mode === 'link') {
    const target = describeRecordUrl(url, linkKind || undefined);
    return target && /^https?:/.test(target.url) ? target : null;
  }
  return describeRecordUrl(tab?.url, currentKind || undefined);
}

export function buildAddAction({target,mode,tabId,category,name}) {
  if (!target) throw new Error('请选择有效的网页或 PDF。');
  const params = mode === 'link' ? {...target} : {tabId,kind:target.kind};
  if (category === NEW_CATEGORY) {
    const trimmed = (name || '').trim();
    if (!trimmed || trimmed.length > 40) throw new Error('请输入 1–40 个字符的类别名称。');
    return {type:'create-category-and-enroll',params:{...params,name:trimmed}};
  }
  return {type:mode === 'link' ? 'enroll-link' : 'enroll-current',params:{...params,shelfId:category}};
}
