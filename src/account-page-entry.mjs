import {gateSchemaPage} from './schema-page.mjs';
if(await gateSchemaPage())await import('./account-page.mjs');
