'use strict';
const crypto=require('node:crypto');
const {collection}=require('./foundation');
const fail=(status,message)=>Object.assign(Error(message),{status});
const fields=(input,allowed)=>{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw fail(400,'Invalid fields');};
function str(v,max,label,required=false){
 if(v===undefined)v='';
 if(typeof v!=='string'||v.length>max||required&&!v.trim())throw fail(400,'Invalid '+label);
 return v.trim();
}
function choice(v,choices,label){if(!choices.includes(v))throw fail(400,'Invalid '+label);return v;}
function link(v,label){const raw=str(v,2048,label);if(!raw)return '';let u;try{u=new URL(raw);}catch{throw fail(400,'Invalid '+label);}if(u.protocol!=='https:'||u.username||u.password)throw fail(400,'Use an HTTPS link for '+label);return u.href;}
function speakerInput(input){
 fields(input,['name','email','institution','designation','country','bio','photoUrl','cvUrl','orcidUrl','scopusUrl','scholarUrl','linkedinUrl']);
 const email=str(input.email,254,'email',true).toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail(400,'Invalid email');
 return {name:str(input.name,200,'name',true),email,institution:str(input.institution,200,'institution',true),designation:str(input.designation,200,'designation'),country:str(input.country,100,'country',true),bio:str(input.bio,4000,'biography'),...Object.fromEntries(['photoUrl','cvUrl','orcidUrl','scopusUrl','scholarUrl','linkedinUrl'].map(k=>[k,link(input[k],k)]))};
}
function applicationInput(input){
 fields(input,['speakerId','source','preferredMonth','title','abstract','recordingConsent','publicationConsent','conflictDisclosure']);
 return {source:choice(input.source,['invited','self_nominated'],'source'),preferredMonth:choice(input.preferredMonth,['','01','02','03','04','05','06','07','08','09','10','11','12'],'preferred month'),title:str(input.title,300,'talk title',true),abstract:str(input.abstract,8000,'abstract',true),recordingConsent:choice(input.recordingConsent,['pending','granted','declined'],'recording consent'),publicationConsent:choice(input.publicationConsent,['pending','granted','declined'],'publication consent'),conflictDisclosure:str(input.conflictDisclosure,4000,'conflict disclosure',true)};
}
function createSpeakerService({db,auth,clock=()=>Date.now(),objectId}){
 const oid=value=>{if(value!==undefined&&(typeof value!=='string'||!/^[a-f0-9]{24}$/.test(value)))throw fail(400,'Invalid record ID');return objectId?objectId(value):new (require('mongodb').ObjectId)(value);};
 const speakers=()=>collection(db,'speakers'),applications=()=>collection(db,'speaker_applications'),events=()=>collection(db,'events');
 const time=()=>new Date(clock());
 async function listSpeakers(h,o){await auth(h,o);return speakers().find({}).sort({name:1,_id:1}).limit(500).toArray();}
 async function listApplications(h,o){await auth(h,o);return applications().find({}).sort({createdAt:-1,_id:1}).limit(500).toArray();}
 async function createSpeaker(h,o,input){
  await auth(h,o);const data=speakerInput(input),now=time();
  // Stable ObjectId enforces one normalized email through the existing _id index.
  const _id=oid(crypto.createHash('sha256').update('birt-speaker:'+data.email).digest('hex').slice(0,24));
  const doc={_id,...data,createdAt:now,updatedAt:now};
  try{await speakers().insertOne(doc);}catch(e){if(e.code===11000)throw fail(409,'Speaker email is already in the directory');throw e;}return doc;
 }
 async function createApplication(h,o,input){
  await auth(h,o);const data=applicationInput(input),speakerId=oid(input.speakerId);
  const speaker=await speakers().findOne({_id:speakerId});if(!speaker)throw fail(409,'Speaker not found');
  const now=time(),doc={_id:oid(),speakerId,speakerName:speaker.name,year:2027,...data,status:'pending',invitationState:data.source==='invited'?'draft_prepared':'not_applicable',createdAt:now,updatedAt:now,history:[{action:'create',at:now}]};
  await applications().insertOne(doc);return doc;
 }
 async function review(h,o,id,input){
  await auth(h,o);fields(input,['decision','note']);const decision=choice(input.decision,['approved','rejected'],'decision'),note=str(input.note,2000,'review note'),now=time();
  const doc=await applications().findOneAndUpdate({_id:oid(id),status:'pending'},{$set:{status:decision,reviewNote:note,reviewedAt:now,updatedAt:now},$push:{history:{action:decision,at:now}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Application not found or already reviewed');return doc;
 }
 async function invitation(h,o,id,input){
  await auth(h,o);fields(input,['response','note']);const reply=choice(input.response,['accepted','declined'],'response'),note=str(input.note,2000,'invitation note'),now=time();
  const doc=await applications().findOneAndUpdate({_id:oid(id),source:'invited',invitationState:'draft_prepared'},{$set:{invitationState:reply,invitationNote:note,updatedAt:now},$push:{history:{action:'manual_response_'+reply,at:now}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Invitation response already recorded or not applicable');return doc;
 }
 async function assign(h,o,id,input){
  await auth(h,o);fields(input,['sessionNumber']);const n=input.sessionNumber;if(!Number.isInteger(n)||n<1||n>12)throw fail(400,'Invalid session');
  const application=await applications().findOne({_id:oid(id),status:'approved'});
  if(!application||application.source==='invited'&&application.invitationState!=='accepted')throw fail(409,'Approved application and accepted invitation required');
  const speaker=await speakers().findOne({_id:application.speakerId});if(!speaker)throw fail(409,'Speaker not found');
  const now=time(),mainSpeaker={name:speaker.name,affiliation:speaker.institution,designation:speaker.designation,bio:speaker.bio};
  const doc=await events().findOneAndUpdate({year:2027,sessionNumber:n,status:'draft',speakerApplicationId:{$exists:false}},{$set:{mainSpeaker,speakerApplicationId:application._id,registrationOpen:false,updatedAt:now},$push:{history:{$each:[{action:'assign_speaker',at:now}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Session must be a draft without an assigned application');return doc;
 }
 async function detach(h,o,input){
  await auth(h,o);fields(input,['sessionNumber']);const n=input.sessionNumber;if(!Number.isInteger(n)||n<1||n>12)throw fail(400,'Invalid session');
  const now=time(),doc=await events().findOneAndUpdate({year:2027,sessionNumber:n,status:'draft',speakerApplicationId:{$exists:true}},{$unset:{speakerApplicationId:'',mainSpeaker:''},$set:{registrationOpen:false,updatedAt:now},$push:{history:{$each:[{action:'detach_speaker',at:now}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'No linked speaker on this draft');return doc;
 }
 return {listSpeakers,listApplications,createSpeaker,createApplication,review,invitation,assign,detach};
}
module.exports={createSpeakerService,speakerInput,applicationInput};
