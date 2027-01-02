'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createSpeakerService,speakerInput,applicationInput}=require('./speaker-admin');
const {publicEvent}=require('./foundation');
function harness(){
 const records={speakers:[],speaker_applications:[],events:[{year:2027,sessionNumber:1,status:'draft',registrationOpen:false,title:'Original talk',history:[]},{year:2027,sessionNumber:2,status:'approved',registrationOpen:false,title:'Approved'}]};
 function matches(d,q){return Object.entries(q).every(([k,v])=>v&&typeof v==='object'&&'$exists' in v?Object.hasOwn(d,k)===v.$exists:d[k]===v);}
 const db={databaseName:'birtlab_talkseries',collection:n=>{const rows=records[n];return {
 find:()=>({sort:()=>({limit:()=>({toArray:async()=>rows})})}),
 findOne:async q=>rows.find(d=>matches(d,q)),
 insertOne:async d=>{if(rows.some(x=>x._id===d._id))throw Object.assign(Error(),{code:11000});rows.push(d);},
 findOneAndUpdate:async(q,u)=>{const d=rows.find(d=>matches(d,q));if(!d)return null;Object.assign(d,u.$set);for(const k of Object.keys(u.$unset||{}))delete d[k];for(const [k,v] of Object.entries(u.$push||{})){d[k]||=[];d[k].push(...(v.$each||[v]));}return d;}
 };}};
 const service=createSpeakerService({db,auth:async(h,o)=>{if(o!=='allowed')throw Object.assign(Error(),{status:403});if(h!=='token')throw Object.assign(Error(),{status:401});},objectId:v=>v??randomBytes(12).toString('hex')});
 return {records,service};
}
const profile={name:'Example Researcher',email:'researcher@example.invalid',institution:'Example University',country:'Malaysia',bio:'Synthetic'};
const app={source:'invited',preferredMonth:'02',title:'Example',abstract:'Synthetic abstract',recordingConsent:'pending',publicationConsent:'declined',conflictDisclosure:'None'};
test('speaker inputs allowlisted, validated and normalized',()=>{
 assert.equal(speakerInput({...profile,email:' Researcher@EXAMPLE.INVALID '}).email,profile.email);
 assert.throws(()=>speakerInput({...profile,email:'bad'}));assert.throws(()=>speakerInput({...profile,photoUrl:'javascript:alert(1)'}));assert.throws(()=>speakerInput({...profile,public:true}));
 assert.throws(()=>applicationInput({...app,preferredMonth:'13'}));assert.throws(()=>applicationInput({...app,publicationConsent:true}));assert.throws(()=>applicationInput({...app,status:'approved'}));
});
test('all speaker actions authenticate before access',async()=>{
 const {service,records}=harness();
 for(const [method,args] of [['listSpeakers',[]],['listApplications',[]],['createSpeaker',[profile]],['createApplication',[app]],['review',['a',{}]],['invitation',['a',{}]],['assign',['a',{}]],['detach',[{}]]]){
  await assert.rejects(service[method]('','allowed',...args),{status:401});
  await assert.rejects(service[method]('token','wrong',...args),{status:403});
 }assert.equal(records.speakers.length,0);
});
test('private directory, manual review and response, draft-only assignment and removal',async()=>{
 const {service:s,records}=harness(),h='token',o='allowed';
 const p=await s.createSpeaker(h,o,profile);
 await assert.rejects(s.createSpeaker(h,o,{...profile,email:profile.email.toUpperCase()}),{status:409});
 assert.equal((await s.listSpeakers(h,o)).length,1);
 const a=await s.createApplication(h,o,{...app,speakerId:p._id});assert.equal(a.status,'pending');assert.equal(a.invitationState,'draft_prepared');
 await assert.rejects(s.assign(h,o,a._id,{sessionNumber:1}),{status:409});
 await s.review(h,o,a._id,{decision:'approved',note:'Reviewed'});
 await assert.rejects(s.review(h,o,a._id,{decision:'rejected'}),{status:409});
 await assert.rejects(s.assign(h,o,a._id,{sessionNumber:1}),{status:409});
 await s.invitation(h,o,a._id,{response:'accepted'});
 await assert.rejects(s.invitation(h,o,a._id,{response:'declined'}),{status:409});
 await assert.rejects(s.assign(h,o,a._id,{sessionNumber:2}),{status:409});
 const e=await s.assign(h,o,a._id,{sessionNumber:1});assert.equal(e.title,'Original talk');assert.equal(e.mainSpeaker.name,p.name);assert.equal(e.registrationOpen,false);assert.equal(publicEvent(e),null);assert.equal(e.mainSpeaker.email,undefined);
 await assert.rejects(s.assign(h,o,a._id,{sessionNumber:1}),{status:409});
 await s.detach(h,o,{sessionNumber:1});assert.equal(records.events[0].speakerApplicationId,undefined);
 const rejected=await s.createApplication(h,o,{...app,source:'self_nominated',speakerId:p._id});await s.review(h,o,rejected._id,{decision:'rejected'});await assert.rejects(s.assign(h,o,rejected._id,{sessionNumber:1}),{status:409});
});
