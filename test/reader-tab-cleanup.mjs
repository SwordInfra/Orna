// This function is also evaluated inside the actual extension control tab.
// Use only the tabs API to close outer PDF tabs; CDP MIME targets may close
// the same tab asynchronously. Ignore a rejected removal only if re-query
// proves that the exact target no longer exists.
export async function closeFixtureTabs(api,source){
  const matches=tab=>typeof tab.url==='string'&&tab.url.split('#')[0]===source;
  const tabs=(await api.query({})).filter(matches);
  for(const tab of tabs){
    try{await api.remove(tab.id);}
    catch(error){
      if((await api.query({})).some(current=>current.id===tab.id))throw error;
    }
  }
  if((await api.query({})).some(matches))throw Error('Fixture PDF tab remained open');
  return true;
}
