'use strict';
const {collection}=require('./foundation');
const fail=(status,message)=>Object.assign(Error(message),{status});
const PAGE=100,EXPORT_LIMIT=5000;
const fields=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw fail(400,'Invalid fields');};
function str(v,max,label,required=false){if(v===undefined)v='';if(typeof v!=='string'||v.length>max||required&&!v.trim())throw fail(400,'Invalid '+label);return v.trim();}
function session(v){if(!Number.isInteger(v)||v<1||v>12)throw fail(400,'Invalid session');return v;}
function profile(input){
 const emailNormalized=str(input.email,254,'email',true).toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNormalized))throw fail(400,'Invalid email');
 return {fullName:str(input.fullName,200,'name',true),emailNormalized,country:str(input.country,100,'country',true),organization:str(input.organization,200,'organization')||'Not applicable',designation:str(input.designation,200,'designation')||'General public',interests:str(input.interests,500,'interests')};
}
function registrationInput(input){
 fields(input,['sessionNumber','fullName','email','country','organization','designation','interests','privacyConsent','recordingConsent','announcementsOptIn']);
 if(input.privacyConsent!==true)throw fail(400,'Participant privacy consent must be recorded');
 if(!['granted','declined','pending'].includes(input.recordingConsent)||typeof input.announcementsOptIn!=='boolean')throw fail(400,'Invalid consent preferences');
 return {sessionNumber:session(input.sessionNumber),profile:profile(input),recordingConsent:input.recordingConsent,announcementsOptIn:input.announcementsOptIn};
}
function eligibleEvent(event,now){
 return !!event&&['approved','published','live'].includes(event.status)&&Number.isFinite(+new Date(event.endsAt))&&now<+new Date(event.endsAt);
}
function filters(query,registration=true){
 const q=str(query.q,100,'search'),page=Number(query.page??1);
 if(!Number.isSafeInteger(page)||page<1||page>10000)throw fail(400,'Invalid page');
 const search=q?new RegExp(q.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&'),'i'):null;
 let sessionNumber=null,status='';
 if(registration){if(query.session!==undefined&&query.session!=='')sessionNumber=session(Number(query.session));status=query.status??'';if(!['','active','cancelled'].includes(status))throw fail(400,'Invalid registration status');}
 return {search,page,sessionNumber,status};
}
function searchFilter(search,prefix=''){return search?{$or:['fullName','emailNormalized','country','organization','designation'].map(k=>({[prefix+k]:search}))}:{};}
const profileProjection={_id:1,fullName:1,emailNormalized:1,country:1,organization:1,designation:1,interests:1,emailVerified:1};
const csvCell=v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
function asCsv(rows){
 const head=['Session','Talk','Full name','Email','Country','Organization','Designation','Email verified','Status','Registered at (UTC)','Privacy consent recorded at (UTC)','Recording consent','Announcements requested'];
 const date=x=>x&&Number.isFinite(+new Date(x))?new Date(x).toISOString():'';
 const values=rows.map(r=>[r.sessionNumber,r.eventTitle,r.participant.fullName,r.participant.emailNormalized,r.participant.country,r.participant.organization,r.participant.designation,r.participant.emailVerified===true?'Yes':'No',r.status,r.registeredAt?date(r.registeredAt):'',date(r.privacyConsentAt),r.recordingConsent,r.announcementsOptIn===true?'Yes':'No']);
 return '\uFEFF'+[head,...values].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
function createParticipantService({db,auth,clock=()=>Date.now(),objectId}){
 const people=()=>collection(db,'participants'),regs=()=>collection(db,'registrations'),events=()=>collection(db,'events');
 const oid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{24}$/.test(v))throw fail(400,'Invalid record ID');return objectId?objectId(v):new (require('mongodb').ObjectId)(v);};
 async function eventRows(){return events().find({year:2027},{projection:{_id:1,sessionNumber:1,title:1,status:1,startsAt:1,endsAt:1}}).sort({sessionNumber:1}).limit(12).toArray();}
 async function register(h,o,input){
  await auth(h,o);const data=registrationInput(input),now=new Date(clock()),event=await events().findOne({year:2027,sessionNumber:data.sessionNumber});
  if(!eligibleEvent(event,+now))throw fail(409,'Choose an approved session that has not ended');
  const p=data.profile;
  // The migrated email index protects concurrent returning registrations; never mark an email verified manually.
  let participant=await people().findOne({emailNormalized:p.emailNormalized});
  if(!participant){
   try{participant=await people().findOneAndUpdate({emailNormalized:p.emailNormalized},{$setOnInsert:{...p,emailVerified:false,createdAt:now,updatedAt:now}},{upsert:true,returnDocument:'after'});}
   catch(e){if(e.code!==11000)throw e;participant=await people().findOne({emailNormalized:p.emailNormalized});}
  }
  if(!participant)throw fail(409,'Participant record not available; retry');
  if(participant.fullName.toLowerCase()!==p.fullName.toLowerCase())throw fail(409,'Email already belongs to a different name; review existing directory record');
  const key={eventId:event._id,participantId:participant._id};
  const consent={status:'active',registeredAt:now,privacyConsentAt:now,recordingConsent:data.recordingConsent,announcementsOptIn:data.announcementsOptIn,consentSource:'manual_admin_record',updatedAt:now};
  const reopened=await regs().findOneAndUpdate({...key,status:'cancelled'},{$set:consent,$unset:{cancelledAt:''},$push:{history:{$each:[{action:'reregister',at:now}],$slice:-100}}},{returnDocument:'after'});
  if(reopened)return {registrationId:String(reopened._id),participantId:String(participant._id),status:'active',emailVerified:participant.emailVerified===true,reused:true};
  const doc={...key,...consent,firstRegisteredAt:now,history:[{action:'register',at:now}]};
  try{const ins=await regs().insertOne(doc);return {registrationId:String(ins.insertedId),participantId:String(participant._id),status:'active',emailVerified:participant.emailVerified===true,reused:false};}
  catch(e){if(e.code===11000)throw fail(409,'Participant already registered for this session');throw e;}
 }
 async function cancel(h,o,id){
  await auth(h,o);const ids=(await eventRows()).map(e=>e._id),now=new Date(clock());
  const doc=await regs().findOneAndUpdate({_id:oid(id),eventId:{$in:ids},status:'active'},{$set:{status:'cancelled',cancelledAt:now,updatedAt:now},$push:{history:{$each:[{action:'cancel',at:now}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Active 2027 registration not found');return {status:doc.status};
 }
 async function listPeople(h,o,query={}){
  await auth(h,o);const f=filters(query,false),q=searchFilter(f.search);
  const [rows,total]=await Promise.all([people().find(q,{projection:profileProjection}).sort({_id:1}).skip((f.page-1)*PAGE).limit(PAGE).toArray(),people().countDocuments(q)]);
  return {rows,total,page:f.page,pageSize:PAGE};
 }
 function pipeline(ev,f){
  const ids=ev.filter(e=>!f.sessionNumber||e.sessionNumber===f.sessionNumber).map(e=>e._id);
  const match={eventId:{$in:ids},...(f.status?{status:f.status}:{})};
  return [{$match:match},{$lookup:{from:'participants',localField:'participantId',foreignField:'_id',as:'participant'}},{$unwind:'$participant'},{$match:searchFilter(f.search,'participant.')},{$project:{_id:1,eventId:1,registeredAt:1,privacyConsentAt:1,status:1,recordingConsent:1,announcementsOptIn:1,participant:{fullName:'$participant.fullName',emailNormalized:'$participant.emailNormalized',country:'$participant.country',organization:'$participant.organization',designation:'$participant.designation',emailVerified:'$participant.emailVerified'}}}];
 }
 function decorate(rows,ev){const map=new Map(ev.map(x=>[String(x._id),x]));return rows.map(r=>({...r,sessionNumber:map.get(String(r.eventId))?.sessionNumber,eventTitle:map.get(String(r.eventId))?.title||''}));}
 async function listRegistrations(h,o,query={}){
  await auth(h,o);const f=filters(query),ev=await eventRows(),p=pipeline(ev,f);
  const [rows,count]=await Promise.all([regs().aggregate([...p,{$sort:{_id:1}},{$skip:(f.page-1)*PAGE},{$limit:PAGE}],{maxTimeMS:10000}).toArray(),regs().aggregate([...p,{$count:'total'}],{maxTimeMS:10000}).toArray()]);
  return {rows:decorate(rows,ev),total:count[0]?.total||0,page:f.page,pageSize:PAGE};
 }
 async function exportRegistrations(h,o,query={}){
  await auth(h,o);const f=filters(query),ev=await eventRows(),rows=await regs().aggregate([...pipeline(ev,f),{$sort:{_id:1}},{$limit:EXPORT_LIMIT+1}],{maxTimeMS:10000}).toArray();
  if(rows.length>EXPORT_LIMIT)throw fail(409,'Over 5,000 matching registrations; filter by session or search before exporting');
  return {csv:asCsv(decorate(rows,ev)),count:rows.length};
 }
 async function stats(h,o){
  await auth(h,o);const ev=await eventRows(),ids=ev.map(e=>e._id);
  const [groups,participants]=await Promise.all([regs().aggregate([{$match:{eventId:{$in:ids}}},{$group:{_id:{eventId:'$eventId',status:'$status'},count:{$sum:1}}}],{maxTimeMS:10000}).toArray(),people().countDocuments({})]);
  const sessions=ev.map(e=>({sessionNumber:e.sessionNumber,title:e.title,active:groups.find(g=>String(g._id.eventId)===String(e._id)&&g._id.status==='active')?.count||0,cancelled:groups.find(g=>String(g._id.eventId)===String(e._id)&&g._id.status==='cancelled')?.count||0}));
  return {participants,active:sessions.reduce((n,e)=>n+e.active,0),cancelled:sessions.reduce((n,e)=>n+e.cancelled,0),sessions};
 }
 return {register,cancel,listPeople,listRegistrations,exportRegistrations,stats};
}
module.exports={createParticipantService,registrationInput,eligibleEvent,filters,asCsv};
