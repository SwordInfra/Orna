import {readFile} from 'node:fs/promises';
import {openProductionSession,assertScenarioSettings,scenarioSettings} from './production-cloud-auth.mjs';

const scenario=process.env.ORNA_ACCEPTANCE_SCENARIO;
scenarioSettings(scenario);
const clientId=(await readFile(new URL('../test/fixtures/upgrade/extension-id.txt',import.meta.url),'utf8')).trim();
const session=await openProductionSession({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,clientId,expectedMode:'any'});
try{
  const settings=assertScenarioSettings(scenario,await session.configureScenario(scenario));
  console.log('PASS production scenario settings',JSON.stringify({scenario,...settings}));
}finally{await session.close();}
