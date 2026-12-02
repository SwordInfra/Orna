// Shared document-side cover operation. Dependencies are injected so the
// background worker can import this contract without loading PDF.js or DOM code.
export function createCoverJob({ensureCover,getCoverBlob,putCover,generateWebCover,removeCover}){
  return async function renderCoverJob(message,{report=()=>{},signal}={}){
    signal?.throwIfAborted();
    if(message.book.kind!=='web'){
      let pageCount,lastReport=0;
      try{
        await ensureCover(message.book,{
          permissionChecked:true,needPageCount:message.needPageCount,sourceUrl:message.sourceUrl,
          cloudSource:Boolean(message.sourceUrl),signal,
          onProgress:bytes=>{const now=Date.now();if(!signal?.aborted&&now-lastReport>=1000){lastReport=now;report({bytes});}},
          onPageCount:count=>{pageCount=count;if(!signal?.aborted)report({pageCount:count});}
        });
        signal?.throwIfAborted();
        return {ok:true,pageCount};
      }catch(error){
        signal?.throwIfAborted();
        return {ok:false,pageCount,error:error?.message||String(error)};
      }
    }
    if(await getCoverBlob(message.book.id)){signal?.throwIfAborted();return {ok:true,rich:true};}
    signal?.throwIfAborted();
    const blob=await generateWebCover(message.book,{signal});
    signal?.throwIfAborted();
    if(blob){
      await putCover(message.book.id,blob);
      if(signal?.aborted){await removeCover?.(message.book.id);signal.throwIfAborted();}
    }
    return {ok:true,rich:Boolean(blob)};
  };
}
