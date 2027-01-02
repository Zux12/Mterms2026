'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PATH,privateGates,mountAdmin}=require('./production-mount');
const ok={BIRT_TALKSERIES_ENABLED:'true',BIRT_TALKSERIES_ADMIN_ENABLED:'true'};
function harness(env,ready=true){
 let calls=0,clientCalls=0,registered,usedDB;
 const app={use:(path,handler)=>{assert.equal(path,PATH);registered=handler;}};
 mountAdmin({app,express:{},env,getClient:()=>{clientCalls++;return ready?{db:name=>({databaseName:name})}:null;},
  buildService:async({db})=>{calls++;usedDB=db.databaseName;return {};},
  buildRouter:()=> (req,res,next)=>req.path==='/events'?res.status(200).json({ok:true}):next()});
 async function request(origin='https://birtlab.com',path='/events'){let status=200,body;
  const res={set:()=>{},status:s=>{status=s;return res;},json:b=>{body=b;return res;}};
  await registered({get:k=>k==='Origin'?origin:null,path},res,()=>{throw Error('Unexpected next')});
  return {status,body};}
 return {request,calls:()=>calls,clientCalls:()=>clientCalls,usedDB:()=>usedDB};
}
test('all public and automation gates stay closed for private admin',()=>{
 assert.equal(privateGates({}),false);assert.equal(privateGates(ok),true);
 for(const name of ['REGISTRATION_OPEN','EMAIL_ENABLED','PAYMENTS_ENABLED','AUTOMATION_ENABLED'])
  assert.equal(privateGates({...ok,['BIRT_TALKSERIES_'+name]:'true'}),false);
});
test('mount is inert and denied/default-off requests cannot initialize DB',async()=>{
 const h=harness({});assert.equal(h.clientCalls(),0);
 assert.equal((await h.request()).status,503);assert.equal(h.clientCalls(),0);
 const a=harness(ok);assert.equal((await a.request('https://example.invalid')).status,403);assert.equal(a.clientCalls(),0);
});
test('isolated lazy mount caches only verified service; unknown actions do not fall through',async()=>{
 const h=harness(ok);assert.equal(h.calls(),0);
 const r=await Promise.all([h.request(),h.request()]);assert.ok(r.every(x=>x.status===200));
 assert.equal(h.calls(),1);assert.equal(h.usedDB(),'birtlab_talkseries');
 assert.equal((await h.request('https://birtlab.com','/publish')).status,404);
 const k=harness(ok,false);assert.equal((await k.request()).status,503);assert.equal(k.calls(),0);
});
