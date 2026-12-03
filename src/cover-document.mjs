import {ensureCover,getCoverBlob,putCover,removeCover} from './covers.mjs';
import {generateWebCover} from './web-covers.mjs';
import {createCoverJob} from './cover-job.mjs';
export const renderCoverJob=createCoverJob({ensureCover,getCoverBlob,putCover,removeCover,generateWebCover});
export {removeCover};

// The offscreen worker receives a lease, not a raw owner supplied by the
// message. Concurrent renders with the same record ID never share a job.
export function scopedCoverRenderer(lease,cache){
  return createCoverJob({
    ...cache,generateWebCover,
    ensureCover:(book,options)=>ensureCover(book,{...options,cache,cacheIdentity:lease.accessId+':'+book.id})
  });
}
