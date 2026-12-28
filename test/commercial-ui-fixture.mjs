// HTTP fixture for the real packaged UI. No payment provider or production data.
export function commercialFixture(userId){
 const end=Date.now()+7*86400000;
 let enabled=true,offline=false,blocked=false,mode='off',revision=1,quota='records',sequence=0;
 let plan='free',source='free',trial='not_started',posts=0,recordRejects=0,storageRejects=0;
 const rows=new Map(),progress=new Map(),stored=new Set(),requests=[];
 const billing=()=>({schema_version:1,effective_plan:plan,source,eligible:false,trial:{status:trial,ends_at:trial==='active'?end:null},admin_grant:{ends_at:end},subscription:{period_end_at:end}});
 return {
  set flags(value){if('enabled' in value)enabled=value.enabled;if('offline' in value)offline=value.offline;if('blocked' in value)blocked=value.blocked;if('mode' in value){mode=value.mode;revision++;}if('quota' in value)quota=value.quota;},
  setPlan(p,s,t){plan=p;source=s;trial=t;},
  get counts(){return {posts,recordRejects,storageRejects};},
  get recentRequests(){return requests.slice(-30);},
  async handle(req,json,user){
   if(req.url==='/api/products/orna/billing/v1/config'){json(enabled&&!offline?{enabled:true}:{error:'not_found'},enabled&&!offline?200:404);return true;}
   if(user!==userId)return false;
   requests.push({path:req.url,method:req.method,mode,quota});
   if(offline){json({error:'offline'},503);return true;}
   const path=req.url;
   if(path==='/api/orna/v1/account/me'){json(blocked?{error:'device_limit_reached'}:{user:{id:user,name:user,email:user+'@test.invalid'}},blocked?409:200);return true;}
   if(path==='/api/orna/v1/account/heartbeat'){json(blocked?{error:'device_limit_reached'}:{enabled:true},blocked?409:200);return true;}
   if(path==='/api/orna/v1/settings'){json({user_id:user,sync_mode:mode,updated_at:revision,store_online_pdfs:true,sync_local_pdfs:false,online_pdf_preference:'source'});return true;}
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=raw?JSON.parse(raw):{};
   if(path==='/api/orna/v1/billing/trial'){
    if(!enabled){json({error:'not_found'},404);return true;}
    if(req.method==='POST'){
     posts++;json({error:'automatic_trial_only'},409);return true;
    }
    json(billing());return true;
   }
   if(path==='/api/orna/v1/library/list'){
    const records=[...rows.values()].filter(r=>r.sequence>body.after).sort((a,b)=>a.sequence-b.sequence);
    json({records:records.slice(0,20),next_cursor:records.slice(0,20).at(-1)?.sequence??body.after,has_more:records.length>20});return true;
   }
   if(path==='/api/orna/v1/library/push'){
    json({results:body.changes.map(c=>{
     const old=rows.get(c.key);
     if(quota==='records'&&!old&&c.payload?.kind==='record'){recordRejects++;return {key:c.key,status:'quota',record:null};}
     if(old?.mutation_id===c.mutation_id)return {key:c.key,status:'applied',record:old};
     const row={key:c.key,payload:c.payload,revision:c.base_revision+1,sequence:++sequence,mutation_id:c.mutation_id,updated_at:Date.now(),field_times:c.field_times??null,...(c.deleted_at!==undefined?{deleted_at:c.deleted_at}:{})};
     if(c.payload?.kind==='record'){
       const prior=old?.payload?.created_at===c.payload.created_at?old.last_read_at:undefined;
       const latest=Math.max(prior??0,c.last_read_at??0);
       if(latest)row.last_read_at=latest;
     }
     rows.set(c.key,row);return {key:c.key,status:'applied',record:row};
    })});return true;
   }
   if(path==='/api/orna/v1/progress/pull'){json({records:body.keys.map(key=>progress.get(key)).filter(Boolean)});return true;}
   if(path==='/api/orna/v1/progress/push'){
    json({results:body.changes.map(c=>{
     let row=progress.get(c.key);
     if((row?.revision||0)===c.base_revision&&row?.mutation_id!==c.mutation_id){
      row={key:c.key,page:c.page,revision:c.base_revision+1,device_id:c.device_id,mutation_id:c.mutation_id,updated_at:Date.now(),operation_at:c.operation_at};
      progress.set(c.key,row);
     }
     return {key:c.key,status:row?.mutation_id===c.mutation_id?'applied':'conflict',record:row};
    })});return true;
   }
   if(path.startsWith('/api/orna/v1/pdf/')){
    const key=path.split('/')[5];
    if(stored.has(key)||quota==='none'){stored.add(key);json({status:'stored'});}
    else if(path.endsWith('/upload-start')){storageRejects++;json({error:'storage_quota_exceeded'},409);}
    else json({status:'missing'});
    return true;
   }
   json({error:'unavailable'},503);return true;
  }
 };
}
