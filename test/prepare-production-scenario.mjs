import {openProductionSession,assertScenarioSettings,scenarioSettings,productionAcceptanceIdentity} from './production-cloud-auth.mjs';

const scenario=process.env.ORNA_ACCEPTANCE_SCENARIO;
scenarioSettings(scenario);
const {id:clientId}=productionAcceptanceIdentity();
const session=await openProductionSession({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,clientId,expectedMode:'any'});
try{
  const settings=assertScenarioSettings(scenario,await session.configureScenario(scenario));
  console.log('PASS production scenario settings',JSON.stringify({scenario,...settings}));
}finally{await session.close();}
