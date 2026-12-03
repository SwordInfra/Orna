import {gateSchemaPage} from './schema-page.mjs';
import { initLocale } from './i18n.mjs';
import { installWelcome } from './welcome.mjs';
if(await gateSchemaPage()){await initLocale();await installWelcome().refresh();}
