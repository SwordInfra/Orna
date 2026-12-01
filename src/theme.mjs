// Device-local presentation preference shared by every extension document.
export const THEME_KEY = 'uiTheme';
const MODES = ['system','light','dark'];
const controllers = new WeakMap();
const normalize = value => MODES.includes(value) ? value : 'system';
export function resolveTheme(value, systemDark = false) {
  const mode = normalize(value);
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}
export function initTheme(doc = document, api = chrome) {
  if (controllers.has(doc)) return controllers.get(doc);
  const promise = (async () => {
    const media = doc.defaultView.matchMedia?.('(prefers-color-scheme: dark)');
    let preference = 'system', revision = 0;
    const listeners = new Set();
    const apply = () => {
      doc.documentElement.dataset.theme = resolveTheme(preference, media?.matches);
    };
    const update = value => {
      const next = normalize(value);
      const changed = next !== preference;
      preference = next;
      apply();
      if (changed) for (const listener of listeners) listener(preference);
    };
    apply();
    media?.addEventListener('change',apply);
    api.storage.onChanged.addListener((changes,area) => {
      if (area !== 'local' || !Object.hasOwn(changes,THEME_KEY)) return;
      revision++;
      update(changes[THEME_KEY].newValue);
    });
    const before = revision;
    const data = await api.storage.local.get(THEME_KEY).catch(()=>({}));
    if (revision === before) update(data[THEME_KEY]);
    return {
      get preference(){return preference;},
      subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);},
      async select(value){
        if (!MODES.includes(value)) throw new Error('Invalid UI theme');
        await api.storage.local.set({[THEME_KEY]:value});
      }
    };
  })();
  controllers.set(doc,promise);
  return promise;
}
