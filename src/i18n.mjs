import { ZH_CN } from './i18n-zh-cn.mjs';
import { EN } from './i18n-en.mjs';
import { ZH_TW } from './i18n-zh-tw.mjs';
import { JA } from './i18n-ja.mjs';

// UI preference is deliberately separate from records, categories and backups.
export const LANGUAGE_KEY = 'uiLanguage';
export const LANGUAGES = Object.freeze(['en', 'zh-CN', 'zh-TW', 'ja']);
const SUPPORTED = ['auto', ...LANGUAGES];
const CATALOGS = { en: EN, 'zh-CN': ZH_CN, 'zh-TW': ZH_TW, ja: JA };
let locale = 'zh-CN';
let preference = 'auto';

export function resolveLanguage(choice, browserLanguage = 'en') {
  if (LANGUAGES.includes(choice)) return choice;
  const parts = String(browserLanguage || '').toLowerCase().replaceAll('_', '-').split('-');
  if (parts[0] === 'ja') return 'ja';
  if (parts[0] === 'zh') {
    if (parts.includes('hans')) return 'zh-CN';
    if (parts.includes('hant') || ['tw', 'hk', 'mo'].some(region => parts.includes(region))) return 'zh-TW';
    return 'zh-CN';
  }
  return 'en';
}
export function setLocale(language) { locale = resolveLanguage(language); }
export function getLocale() { return locale; }
export function getLanguagePreference() { return preference; }
export function t(message, ...args) {
  const catalog = CATALOGS[locale];
  const template = catalog && Object.hasOwn(catalog, message) ? catalog[message] : message;
  return template.replace(/\{(\d+)\}/g, (match, i) => i < args.length ? String(args[i]) : match);
}
export function categoryDisplayName(category) {
  return category?.id === 'reading' ? t('未分类') : category?.name;
}
export function translateError(error) {
  const message = typeof error === 'string' ? error : error?.message || '';
  const status = /^文件读取失败 \((\d+)\)$/.exec(message);
  if (status) return t('文件读取失败 ({0})', status[1]);
  return t(message);
}

// Translate only initial bundled markup, never user content in rendered lists.
export function localizeStatic(root) {
  const doc = root.ownerDocument || root;
  if (root === doc) doc.documentElement.lang = locale;
  const catalog = CATALOGS[locale];
  if (!catalog) return;
  const walker = doc.createTreeWalker(root, 4); // NodeFilter.SHOW_TEXT
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script,style,[lang="zh-CN"][data-bilingual]')) continue;
    const raw = node.nodeValue;
    const key = raw.trim();
    if (key && Object.hasOwn(catalog, key)) node.nodeValue = raw.replace(key, () => catalog[key]);
  }
  for (const node of root.querySelectorAll('[aria-label],[title],[placeholder],[alt]')) {
    for (const name of ['aria-label','title','placeholder','alt']) {
      const key = node.getAttribute(name);
      if (key && Object.hasOwn(catalog,key)) node.setAttribute(name, catalog[key]);
    }
  }
}

// Load before any dynamic rendering. Changes re-render the extension page by
// reloading it, so no stale locale remains in event handlers or dialogs.
export async function initLocale(doc = document, api = chrome, reload = () => doc.defaultView.location.reload()) {
  const browser = api.i18n?.getUILanguage?.() || 'en';
  const data = await api.storage.local.get(LANGUAGE_KEY).catch(() => ({}));
  preference = SUPPORTED.includes(data[LANGUAGE_KEY]) ? data[LANGUAGE_KEY] : 'auto';
  setLocale(resolveLanguage(preference, browser));
  localizeStatic(doc);
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, LANGUAGE_KEY)) return;
    const value = changes[LANGUAGE_KEY].newValue;
    preference = SUPPORTED.includes(value) ? value : 'auto';
    const next = resolveLanguage(preference, browser);
    if (next !== locale) reload();
    else doc.dispatchEvent(new doc.defaultView.CustomEvent('ui-language-preference-change',{detail:preference}));
  });
  return {
    async select(value) {
      if (!SUPPORTED.includes(value)) throw new Error('Invalid UI language');
      await api.storage.local.set({[LANGUAGE_KEY]:value});
    }
  };
}
