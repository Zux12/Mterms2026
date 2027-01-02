'use strict';
const crypto=require('node:crypto');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);
const {DB_NAME,collection,policy}=require('./foundation');
const {verifySchema}=require('./schema-migration');
const {createSpeakerService}=require('./speaker-admin');
const {createSponsorService}=require('./sponsor-admin');
const {createParticipantService}=require('./participant-admin');
const {createAttendanceService}=require('./attendance-admin');
const {createFeedbackService}=require('./feedback-admin');
const {createCertificateService}=require('./certificate-admin');
const {createFinanceService}=require('./finance-admin');
const SESSION_MS=8*60*60*1000;
const WINDOW_MS=15*60*1000;
const MAX_ATTEMPTS=8;
const TOKEN=/^[a-f0-9]{64}$/;
const HASH=/^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const originAllowed=o=>o==='https://birtlab.com'||o==='https://www.birtlab.com';
function fail(status,message){return Object.assign(Error(message),{status});}
async function verifyPassword(password,encoded){
  if(typeof password!=='string'||!password||Buffer.byteLength(password)>256||typeof encoded!=='string')return false;
  const match=HASH.exec(encoded); if(!match)return false;
  const key=await scrypt(password,Buffer.from(match[1],'hex'),64);
  return crypto.timingSafeEqual(key,Buffer.from(match[2],'hex'));
}
function plainObject(value,fields,label){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!fields.includes(k)))throw fail(400,'Invalid '+label);
}
function optionalText(value,max,label){
  if(value===undefined)return '';
  if(typeof value!=='string'||value.length>max)throw fail(400,'Invalid '+label);
  return value.trim();
}
function cleanSpeaker(value){
  plainObject(value,['name','affiliation','designation','bio'],'main speaker');
  return {name:optionalText(value.name,200,'speaker name'),affiliation:optionalText(value.affiliation,200,'speaker affiliation'),designation:optionalText(value.designation,200,'speaker designation'),bio:optionalText(value.bio,4000,'speaker bio')};
}
function cleanTeamsUrl(value){
  const raw=optionalText(value,4096,'Teams meeting link');
  if(!raw)return '';
  let url;try{url=new URL(raw);}catch{throw fail(400,'Invalid Teams meeting link');}
  if(url.protocol!=='https:'||url.username||url.password||url.port||
     !['teams.microsoft.com','teams.live.com','teams.cloud.microsoft'].includes(url.hostname)||
     !/^\/(?:l\/meetup-join|meet)\/[^/]/.test(url.pathname))throw fail(400,'Use a direct HTTPS Microsoft Teams meeting link');
  return url.href;
}
function cleanSponsorSlots(value){
  if(!Array.isArray(value)||value.length>2)throw fail(400,'At most two sponsor slots');
  const seen=new Set();
  return value.map(slot=>{
    plainObject(slot,['slot','organization','speakerName','talkTitle','videoType'],'sponsor slot');
    if(![1,2].includes(slot.slot)||seen.has(slot.slot))throw fail(400,'Invalid or duplicate sponsor slot');
    seen.add(slot.slot);
    const videoType=slot.videoType===undefined?'none':slot.videoType;
    if(!['none','corporate','product'].includes(videoType))throw fail(400,'Invalid sponsor video type');
    const organization=optionalText(slot.organization,200,'sponsor organization');
    const speakerName=optionalText(slot.speakerName,200,'sponsor speaker');
    const talkTitle=optionalText(slot.talkTitle,300,'sponsor talk title');
    if(!organization&&(speakerName||talkTitle||videoType!=='none'))throw fail(400,'Sponsor organization required for occupied slot');
    return {slot:slot.slot,organization,speakerName,talkTitle,videoType,videoSeconds:videoType==='none'?0:30};
  }).sort((a,b)=>a.slot-b.slot);
}
function cleanDraft(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw fail(400,'Invalid event');
  const allowed=new Set(['year','sessionNumber','title','description','startsAt','registrationOpensAt','mainSpeaker','teamsJoinUrl','sponsorSlots']);
  if(Object.keys(input).some(k=>!allowed.has(k)))throw fail(400,'Unexpected event field');
  const {year,sessionNumber,title,description,startsAt,registrationOpensAt}=input;
  if(!Number.isInteger(year)||year<2027||year>2100||!Number.isInteger(sessionNumber)||sessionNumber<1||sessionNumber>12)throw fail(400,'Invalid session');
  if(typeof title!=='string'||!title.trim()||title.trim().length>300|| (description!==undefined&&(typeof description!=='string'|| description.length>8000)))throw fail(400,'Invalid event text');
  const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
  if(typeof startsAt!=='string'||!iso.test(startsAt))throw fail(400,'Start needs explicit timezone');
  if(registrationOpensAt!==undefined&&(typeof registrationOpensAt!=='string'||!iso.test(registrationOpensAt)))throw fail(400,'Registration needs explicit timezone');
  const starts=new Date(startsAt), opens=registrationOpensAt===undefined?null:new Date(registrationOpensAt);
  if(!Number.isFinite(+starts)||(opens&&(!Number.isFinite(+opens)||opens>starts)))throw fail(400,'Invalid date');
  const localYear=Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Kuala_Lumpur',year:'numeric'}).format(starts));
  if(localYear!==year)throw fail(400,'Session year conflicts with Malaysian event date');
  return {year,sessionNumber,title:title.trim(),description:(description||'').trim(),startsAt:starts,endsAt:new Date(+starts+90*60000),...(opens?{registrationOpensAt:opens}:{}),...(input.mainSpeaker!==undefined?{mainSpeaker:cleanSpeaker(input.mainSpeaker)}:{}),...(input.teamsJoinUrl!==undefined?{teamsJoinUrl:cleanTeamsUrl(input.teamsJoinUrl)}:{}),...(input.sponsorSlots!==undefined?{sponsorSlots:cleanSponsorSlots(input.sponsorSlots)}:{})};
}
function bearer(header){const m=/^Bearer ([a-f0-9]{64})$/.exec(header||'');return m?.[1]||null;}
async function createAdminService({db,env=process.env,clock=()=>Date.now(),passwordCheck=verifyPassword,schemaCheck=verifySchema}={}){
  if(!db||db.databaseName!==DB_NAME||!policy(env).enabled||env.BIRT_TALKSERIES_ADMIN_ENABLED!=='true'||!HASH.test(env.BIRT_TALKSERIES_ADMIN_PASSWORD_HASH||''))throw Error('Admin unavailable');
  const schema=await schemaCheck(db);if(!schema.ready)throw Error('Database schema not verified');
  const sessions=collection(db,'admin_sessions'),settings=collection(db,'settings'),events=collection(db,'events');
  async function login(password,origin){
    if(!originAllowed(origin))throw fail(403,'Origin not permitted');
    if(typeof password!=='string'||!password||Buffer.byteLength(password)>256)throw fail(400,'Invalid password');
    const now=clock(),bucket=Math.floor(now/WINDOW_MS);
    // One durable, atomic fixed-window counter; no IP collection and no per-request rows.
    const rate=await settings.findOneAndUpdate({_id:'admin-login-rate'},[{$set:{
      attempts:{$cond:[{$eq:['$bucket',bucket]},{$add:[{$ifNull:['$attempts',0]},1]},1]},bucket
    }}],{upsert:true,returnDocument:'after'});
    if(!rate||rate.attempts>MAX_ATTEMPTS)throw fail(429,'Too many attempts; try again later');
    if(!await passwordCheck(password,env.BIRT_TALKSERIES_ADMIN_PASSWORD_HASH))throw fail(401,'Invalid password');
    const token=crypto.randomBytes(32).toString('hex'),expiresAt=new Date(now+SESSION_MS);
    await sessions.insertOne({tokenHash:sha(token),expiresAt,createdAt:new Date(now)});
    return {token,expiresAt}; // token transported only via HTTPS and never logged or persisted raw
  }
  async function auth(header,origin){
    if(!originAllowed(origin))throw fail(403,'Origin not permitted');
    const token=bearer(header);if(!token||!TOKEN.test(token))throw fail(401,'Sign in required');
    const tokenHash=sha(token),doc=await sessions.findOne({tokenHash,expiresAt:{$gt:new Date(clock())}});
    if(!doc)throw fail(401,'Sign in required');
    return tokenHash;
  }
  async function logout(header,origin){const tokenHash=await auth(header,origin);await sessions.deleteOne({tokenHash});}
  async function list(header,origin,year){
    await auth(header,origin);
    if(!Number.isInteger(year)||year<2027||year>2100)throw fail(400,'Invalid year');
    return events.find({year}).sort({sessionNumber:1}).limit(12).toArray();
  }
  async function create(header,origin,input){
    await auth(header,origin);
    const draft=cleanDraft(input),now=new Date(clock());
    const record={...draft,status:'draft',registrationOpen:false,createdAt:now,updatedAt:now,history:[{action:'create',at:now}]};
    try{const result=await events.insertOne(record);return {...record,_id:result.insertedId};}
    catch(e){if(e.code===11000)throw fail(409,'Session already exists');throw e;}
  }
  async function edit(header,origin,year,sessionNumber,input){
    await auth(header,origin);
    const draft=cleanDraft(input);
    if(draft.year!==year||draft.sessionNumber!==sessionNumber)throw fail(400,'Session identity cannot change');
    const now=new Date(clock());
    const update={$set:{...draft,registrationOpen:false,updatedAt:now},$push:{history:{$each:[{action:'edit',at:now}],$slice:-100}}};
    if(!draft.registrationOpensAt)update.$unset={registrationOpensAt:''};
    const filter={year,sessionNumber,status:'draft'};
    // A linked speaker snapshot cannot be changed through free-text event editing.
    if(draft.sponsorSlots)filter.sponsorLinks={$exists:false};
    if(draft.mainSpeaker)filter.$or=[{speakerApplicationId:{$exists:false}},{mainSpeaker:draft.mainSpeaker}];
    const doc=await events.findOneAndUpdate(filter,update,{returnDocument:'after'});
    if(!doc)throw fail(409,'Only draft events can be edited');
    return doc;
  }
  async function change(header,origin,year,sessionNumber,action){
    await auth(header,origin);
    if(!Number.isInteger(year)||year<2027||year>2100||!Number.isInteger(sessionNumber)||sessionNumber<1||sessionNumber>12)throw fail(400,'Invalid session');
    // Only non-public review states are implemented. No publication or registrations.
    const transition={approve:['draft','approved'],reopen:['approved','draft']}[action];
    if(!transition)throw fail(400,'Unsupported action');
    const now=new Date(clock());
    const doc=await events.findOneAndUpdate({year,sessionNumber,status:transition[0],privateCompletedAt:{$exists:false}},
      {$set:{status:transition[1],registrationOpen:false,updatedAt:now},$push:{history:{$each:[{action,at:now}],$slice:-100}}},{returnDocument:'after'});
    if(!doc)throw fail(409,'Session not found or state conflict');
    return doc;
  }
  const feedback=createFeedbackService({db,auth,clock});
  return {login,auth,logout,list,create,edit,change,speaker:createSpeakerService({db,auth,clock}),sponsor:createSponsorService({db,auth,clock}),participant:createParticipantService({db,auth,clock}),attendance:createAttendanceService({db,auth,clock}),feedback,certificate:createCertificateService({db,auth,feedback,clock}),finance:createFinanceService({db,auth,clock})};
}
function createRouter(express,service){
 const r=express.Router();r.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
 const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){const status=[400,401,403,409,429].includes(e.status)?e.status:503;res.status(status).json({error:status===503?'Talk Series admin unavailable':e.message});}};
 r.post('/login',wrap(async(req,res)=>res.json(await service.login(req.body?.password,req.get('Origin')))));
 r.post('/logout',wrap(async(req,res)=>{await service.logout(req.get('Authorization'),req.get('Origin'));res.status(204).end();}));
 r.get('/events',wrap(async(req,res)=>res.json(await service.list(req.get('Authorization'),req.get('Origin'),Number(req.query.year)))));
 r.post('/events',wrap(async(req,res)=>res.status(201).json(await service.create(req.get('Authorization'),req.get('Origin'),req.body))));
 r.put('/events/:year/:session',wrap(async(req,res)=>res.json(await service.edit(req.get('Authorization'),req.get('Origin'),Number(req.params.year),Number(req.params.session),req.body))));
 r.post('/events/:year/:session/:action',wrap(async(req,res)=>res.json(await service.change(req.get('Authorization'),req.get('Origin'),Number(req.params.year),Number(req.params.session),req.params.action))));
 const h=req=>req.get('Authorization'),o=req=>req.get('Origin');
 r.get('/speakers',wrap(async(req,res)=>res.json(await service.speaker.listSpeakers(h(req),o(req)))));
 r.post('/speakers',wrap(async(req,res)=>res.status(201).json(await service.speaker.createSpeaker(h(req),o(req),req.body))));
 r.get('/speaker-applications',wrap(async(req,res)=>res.json(await service.speaker.listApplications(h(req),o(req)))));
 r.post('/speaker-applications',wrap(async(req,res)=>res.status(201).json(await service.speaker.createApplication(h(req),o(req),req.body))));
 r.post('/speaker-applications/:id/review',wrap(async(req,res)=>res.json(await service.speaker.review(h(req),o(req),req.params.id,req.body))));
 r.post('/speaker-applications/:id/invitation',wrap(async(req,res)=>res.json(await service.speaker.invitation(h(req),o(req),req.params.id,req.body))));
 r.post('/speaker-applications/:id/assign',wrap(async(req,res)=>res.json(await service.speaker.assign(h(req),o(req),req.params.id,req.body))));
 r.post('/speaker-detach',wrap(async(req,res)=>res.json(await service.speaker.detach(h(req),o(req),req.body))));
 r.get('/sponsors',wrap(async(req,res)=>res.json(await service.sponsor.listSponsors(h(req),o(req)))));
 r.post('/sponsors',wrap(async(req,res)=>res.status(201).json(await service.sponsor.createSponsor(h(req),o(req),req.body))));
 r.get('/sponsorships',wrap(async(req,res)=>res.json(await service.sponsor.listApplications(h(req),o(req)))));
 r.post('/sponsorships',wrap(async(req,res)=>res.status(201).json(await service.sponsor.createApplication(h(req),o(req),req.body))));
 r.post('/sponsorships/:id/review',wrap(async(req,res)=>res.json(await service.sponsor.review(h(req),o(req),req.params.id,req.body))));
 r.post('/sponsorships/:id/quote',wrap(async(req,res)=>res.json(await service.sponsor.updateQuote(h(req),o(req),req.params.id,req.body))));
 r.post('/sponsorships/:id/benefits',wrap(async(req,res)=>res.json(await service.sponsor.updateBenefits(h(req),o(req),req.params.id,req.body))));
 r.post('/sponsorships/:id/invoice',wrap(async(req,res)=>res.status(201).json(await service.sponsor.draftInvoice(h(req),o(req),req.params.id))));
 r.post('/sponsorships/:id/assign',wrap(async(req,res)=>res.json(await service.sponsor.assign(h(req),o(req),req.params.id,req.body))));
 r.post('/sponsor-detach',wrap(async(req,res)=>res.json(await service.sponsor.detach(h(req),o(req),req.body))));
 r.get('/sponsor-invoices',wrap(async(req,res)=>res.json(await service.sponsor.listInvoices(h(req),o(req)))));
 r.get('/participants',wrap(async(req,res)=>res.json(await service.participant.listPeople(h(req),o(req),req.query))));
 r.get('/registrations',wrap(async(req,res)=>res.json(await service.participant.listRegistrations(h(req),o(req),req.query))));
 r.post('/registrations',wrap(async(req,res)=>res.status(201).json(await service.participant.register(h(req),o(req),req.body))));
 r.post('/registrations/:id/cancel',wrap(async(req,res)=>res.json(await service.participant.cancel(h(req),o(req),req.params.id))));
 r.get('/registration-stats',wrap(async(req,res)=>res.json(await service.participant.stats(h(req),o(req)))));
 r.get('/registration-export',wrap(async(req,res)=>res.json(await service.participant.exportRegistrations(h(req),o(req),req.query))));
 r.get('/attendance',wrap(async(req,res)=>res.json(await service.attendance.list(h(req),o(req),req.query))));
 r.post('/attendance/preview',wrap(async(req,res)=>res.json(await service.attendance.preview(h(req),o(req),req.body))));
 r.post('/attendance',wrap(async(req,res)=>res.json(await service.attendance.save(h(req),o(req),req.body))));
 r.get('/attendance-export',wrap(async(req,res)=>res.json(await service.attendance.exportRows(h(req),o(req),req.query))));
 r.get('/feedback',wrap(async(req,res)=>res.json(await service.feedback.list(h(req),o(req),req.query))));
 r.post('/feedback/private-complete',wrap(async(req,res)=>res.json(await service.feedback.complete(h(req),o(req),req.body))));
 r.post('/feedback',wrap(async(req,res)=>res.json(await service.feedback.save(h(req),o(req),req.body))));
 r.post('/feedback/readiness',wrap(async(req,res)=>res.json(await service.feedback.decide(h(req),o(req),req.body))));
 r.get('/feedback-report',wrap(async(req,res)=>res.json(await service.feedback.exportSummary(h(req),o(req),req.query))));
 r.get('/certificates',wrap(async(req,res)=>res.json(await service.certificate.list(h(req),o(req),req.query))));
 r.get('/certificate-candidates',wrap(async(req,res)=>res.json(await service.certificate.candidates(h(req),o(req),req.query))));
 r.post('/certificate-preview',wrap(async(req,res)=>res.json(await service.certificate.preview(h(req),o(req),req.body))));
 r.post('/certificate-verify',wrap(async(req,res)=>res.json(await service.certificate.verify(h(req),o(req),req.body))));
 r.post('/certificates/:id/review',wrap(async(req,res)=>res.json(await service.certificate.change(h(req),o(req),req.params.id,req.body))));
 r.get('/finance',wrap(async(req,res)=>res.json(await service.finance.list(h(req),o(req),req.query))));
 r.post('/finance/invoices/:id/record',wrap(async(req,res)=>res.json(await service.finance.recordInvoice(h(req),o(req),req.params.id,req.body))));
 r.post('/finance/invoices/:id/payment',wrap(async(req,res)=>res.json(await service.finance.recordPayment(h(req),o(req),req.params.id,req.body))));
 r.post('/finance/invoices/:id/payment-review',wrap(async(req,res)=>res.json(await service.finance.reviewPayment(h(req),o(req),req.params.id,req.body))));
 r.post('/finance/invoices/:id/void',wrap(async(req,res)=>res.json(await service.finance.voidInvoice(h(req),o(req),req.params.id,req.body))));
 r.post('/finance/expenses',wrap(async(req,res)=>res.status(201).json(await service.finance.recordExpense(h(req),o(req),req.body))));
 r.post('/finance/expenses/:id/void',wrap(async(req,res)=>res.json(await service.finance.voidExpense(h(req),o(req),req.params.id,req.body))));
 r.get('/finance-report',wrap(async(req,res)=>res.json(await service.finance.report(h(req),o(req)))));
 return r;
}
module.exports={verifyPassword,cleanDraft,createAdminService,createRouter,bearer,originAllowed};







