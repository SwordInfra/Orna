import {ensureCover,getCoverBlob,putCover,removeCover} from './covers.mjs';
import {generateWebCover} from './web-covers.mjs';
import {createCoverJob} from './cover-job.mjs';
export const renderCoverJob=createCoverJob({ensureCover,getCoverBlob,putCover,removeCover,generateWebCover});
export {removeCover};
