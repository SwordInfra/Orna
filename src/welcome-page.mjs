import { initLocale } from './i18n.mjs';
import { installWelcome } from './welcome.mjs';
await initLocale();
await installWelcome().refresh();
