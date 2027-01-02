'use strict';
const { getDatabase, policy } = require('./foundation');
const { createAdminService, createRouter, originAllowed } = require('./admin-api');
const PATH = '/api/birt/talkseries/admin';
function privateGates(env) {
  const f=policy(env);
  return f.enabled && env.BIRT_TALKSERIES_ADMIN_ENABLED==='true' && !f.registration && !f.email && !f.payments && !f.automation;
}
// Local middleware only. Importing/mounting it never connects, writes, migrates,
// starts a scheduler, or blocks the other applications' startup.
function mountAdmin({app,express,getClient,env=process.env,buildService=createAdminService,buildRouter=createRouter}){
  let router=null, pending=null;
  async function getRouter(){
    if(router)return router;
    if(!pending)pending=(async()=>{
      const client=getClient();
      if(!client)throw Error('Database unavailable');
      const db=getDatabase({client,verified:true,env});
      const service=await buildService({db,env});
      router=buildRouter(express,service);
      return router;
    })().finally(()=>{pending=null;});
    return pending;
  }
  app.use(PATH,async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!originAllowed(req.get('Origin')))return res.status(403).json({error:'Origin not permitted'});
    if(!privateGates(env))return res.status(503).json({error:'Talk Series admin unavailable'});
    // The actual admin API checks the exact schema before constructing any service.
    try{
      const handler=await getRouter();
      return handler(req,res,()=>res.status(404).json({error:'Unknown Talk Series admin action'}));
    }catch{
      return res.status(503).json({error:'Talk Series admin unavailable'});
    }
  });
}
module.exports={PATH,privateGates,mountAdmin};
