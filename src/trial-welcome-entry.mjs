import {gateSchemaPage} from './schema-page.mjs';
import {initLocale} from './i18n.mjs';
import {installTrialWelcome} from './trial-welcome.mjs';
if(await gateSchemaPage()){await initLocale();await installTrialWelcome();}
