import {createLibraryController} from '../src/library-controller.mjs';
import {createAccountClient} from '../src/account-client.mjs';

export function startDomainController(browser=chrome){
  return createLibraryController(browser,createAccountClient(browser));
}
