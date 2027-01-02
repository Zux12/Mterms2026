'use strict';
const crypto=require('node:crypto');
const {collection}=require('./foundation');
const fail=(status,message)=>Object.assign(Error(message),{status});
const packages={single:1,quarterly:3,annual:12};
const benefits=['poster','website','recognition','materials','report','certificate','digest','partnerRecognition'];
function fields(input,keys){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw fail(400,'Invalid fields');}
function str(v,max,label,required=false){if(v===undefined)v='';if(typeof v!=='string'||v.length>max||required&&!v.trim())throw fail(400,'Invalid '+label);return v.trim();}
function choose(v,allowed,label){if(!allowed.includes(v))throw fail(400,'Invalid '+label);return v;}
function url(v,label){const t=str(v,2048,label);if(!t)return '';let u;try{u=new URL(t);}catch{throw fail(400,'Invalid '+label);}if(u.protocol!=='https:'||u.username||u.password)throw fail(400,'HTTPS link required for '+label);return t;}
function sponsorInput(input){
 fields(input,['organization','contactName','email','country','category','website','logoUrl','description']);
 const email=str(input.email,254,'contact email',true).toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail(400,'Invalid email');
 return {organization:str(input.organization,200,'organization',true),contactName:str(input.contactName,200,'contact name',true),email,country:str(input.country,100,'country',true),category:str(input.category,100,'industry category',true),website:url(input.website,'website'),logoUrl:url(input.logoUrl,'logo'),description:str(input.description,4000,'description')};
}
function applicationInput(input){
 fields(input,['sponsorId','packageType','sessionNumbers','presenter','talkTitle','videoType','videoUrl','slidesUrl','quoteSen','notes']);
 const packageType=choose(input.packageType,Object.keys(packages),'package'),n=input.sessionNumbers;
 if(!Array.isArray(n)||n.length!==packages[packageType]||new Set(n).size!==n.length||n.some(x=>!Number.isInteger(x)||x<1||x>12))throw fail(400,'Choose exactly '+packages[packageType]+' distinct planned sessions');
 const videoType=choose(input.videoType,['none','corporate','product'],'video type'),videoUrl=url(input.videoUrl,'video');
 if((videoType==='none')!==(!videoUrl))throw fail(400,'Video type and link must agree');
 const quoteSen=input.quoteSen??null;
 if(quoteSen!==null&&(!Number.isSafeInteger(quoteSen)||quoteSen<0||quoteSen>100000000))throw fail(400,'Invalid manually agreed fee');
 return {packageType,sessionNumbers:[...n].sort((a,b)=>a-b),presenter:str(input.presenter,200,'presenter',true),talkTitle:str(input.talkTitle,300,'talk title',true),videoType,videoUrl,videoSeconds:videoType==='none'?0:30,slidesUrl:url(input.slidesUrl,'slides'),quoteSen,currency:'MYR',notes:str(input.notes,4000,'notes')};
}
function createSponsorService({db,auth,clock=()=>Date.now(),objectId}){
 const oid=v=>{if(v!==undefined&&(typeof v!=='string'||!/^[a-f0-9]{24}$/.test(v)))throw fail(400,'Invalid ID');return objectId?objectId(v):new (require('mongodb').ObjectId)(v);};
 const requiredId=v=>{if(typeof v!=='string')throw fail(400,'Record ID required');return oid(v);};
 const sponsors=()=>collection(db,'sponsors'),apps=()=>collection(db,'sponsorships'),events=()=>collection(db,'events'),invoices=()=>collection(db,'invoices');
 const now=()=>new Date(clock());
 async function listSponsors(h,o){await auth(h,o);return sponsors().find({}).sort({organization:1,_id:1}).limit(500).toArray();}
 async function listApplications(h,o){await auth(h,o);return apps().find({year:2027}).sort({createdAt:-1,_id:1}).limit(500).toArray();}
 async function listInvoices(h,o){await auth(h,o);return invoices().find({kind:'talkseries_sponsorship',year:2027}).sort({createdAt:-1,_id:1}).limit(500).toArray();}
 async function createSponsor(h,o,input){
  await auth(h,o);const data=sponsorInput(input),key=data.organization.toLowerCase().replace(/\s+/g,' ')+'|'+data.country.toLowerCase();
  const doc={_id:oid(crypto.createHash('sha256').update('birt-sponsor:'+key).digest('hex').slice(0,24)),...data,createdAt:now(),updatedAt:now()};
  try{await sponsors().insertOne(doc);}catch(e){if(e.code===11000)throw fail(409,'Organization already recorded in this country');throw e;}return doc;
 }
 async function createApplication(h,o,input){
  await auth(h,o);const data=applicationInput(input),sponsorId=requiredId(input.sponsorId),sponsor=await sponsors().findOne({_id:sponsorId});if(!sponsor)throw fail(409,'Sponsor not found');
  const doc={_id:oid(),sponsorId,organization:sponsor.organization,year:2027,...data,status:'pending',benefits:{},createdAt:now(),updatedAt:now(),history:[{action:'create',at:now()}]};
  await apps().insertOne(doc);return doc;
 }
 async function review(h,o,id,input){
  await auth(h,o);fields(input,['decision','note','videoReviewed','slidesReviewed']);const status=choose(input.decision,['approved','rejected'],'decision'),note=str(input.note,2000,'review note'),_id=requiredId(id),app=await apps().findOne({_id,status:'pending'});
  if(!app)throw fail(409,'Application not pending');
  if(typeof input.videoReviewed!=='boolean'||typeof input.slidesReviewed!=='boolean')throw fail(400,'Media review confirmation required');
  if(status==='approved'&&(app.videoUrl&&!input.videoReviewed||app.slidesUrl&&!input.slidesReviewed))throw fail(409,'Review supplied media before approval');
  const doc=await apps().findOneAndUpdate({_id,status:'pending'},{$set:{status,reviewNote:note,videoReviewed:input.videoReviewed,slidesReviewed:input.slidesReviewed,updatedAt:now()},$push:{history:{action:status,at:now()}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Application state changed');return doc;
 }
 async function updateQuote(h,o,id,input){
  await auth(h,o);fields(input,['quoteSen']);
  if(!Number.isSafeInteger(input.quoteSen)||input.quoteSen<0||input.quoteSen>100000000)throw fail(400,'Invalid manually agreed fee');
  const doc=await apps().findOneAndUpdate({_id:requiredId(id),status:'pending'},{$set:{quoteSen:input.quoteSen,updatedAt:now()},$push:{history:{$each:[{action:'quote_updated',at:now()}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Only pending applications may change their fee');return doc;
 }
 async function updateBenefits(h,o,id,input){
  await auth(h,o);fields(input,['benefits']);fields(input.benefits,benefits);
  if(Object.keys(input.benefits).length!==benefits.length||benefits.some(k=>typeof input.benefits[k]!=='boolean'))throw fail(400,'Invalid benefit checklist');
  const doc=await apps().findOneAndUpdate({_id:requiredId(id),status:'approved'},{$set:{benefits:input.benefits,updatedAt:now()},$push:{history:{$each:[{action:'benefits_updated',at:now()}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Approved application required');return doc;
 }
 async function draftInvoice(h,o,id){
  await auth(h,o);const _id=requiredId(id),app=await apps().findOne({_id,status:'approved'});
  if(!app||!Number.isSafeInteger(app.quoteSen))throw fail(409,'Approved application with manually recorded fee required');
  const doc={_id,kind:'talkseries_sponsorship',year:2027,sponsorshipId:app._id,sponsorId:app.sponsorId,organization:app.organization,currency:'MYR',amountSen:app.quoteSen,status:'draft',reference:'BIRT-2027-DRAFT-'+String(_id).toUpperCase(),createdAt:now(),updatedAt:now()};
  try{await invoices().insertOne(doc);}catch(e){if(e.code===11000)throw fail(409,'Draft invoice already exists');throw e;}return doc;
 }
 function target(input,assign){fields(input,assign?['sessionNumber','slot','competitionChecked']:['sessionNumber','slot']);if(!Number.isInteger(input.sessionNumber)||input.sessionNumber<1||input.sessionNumber>12||![1,2].includes(input.slot)||assign&&typeof input.competitionChecked!=='boolean')throw fail(400,'Invalid slot');return {year:2027,sessionNumber:input.sessionNumber,status:'draft'};}
 // Compare both arrays/maps atomically, so concurrent reservations and stale event edits cannot overwrite slots.
 function snapshotFilter(q,event){return {...q,sponsorSlots:Object.hasOwn(event,'sponsorSlots')?event.sponsorSlots:{$exists:false},sponsorLinks:Object.hasOwn(event,'sponsorLinks')?event.sponsorLinks:{$exists:false}};}
 async function assign(h,o,id,input){
  await auth(h,o);const q=target(input,true),app=await apps().findOne({_id:requiredId(id),status:'approved'});
  if(!app||!app.sessionNumbers.includes(input.sessionNumber))throw fail(409,'Approved application must cover the session');
  if(app.videoUrl&&!app.videoReviewed||app.slidesUrl&&!app.slidesReviewed)throw fail(409,'Media review required');
  const sponsor=await sponsors().findOne({_id:app.sponsorId}),event=await events().findOne(q);if(!sponsor||!event)throw fail(409,'Sponsor and draft session required');
  const slots=event.sponsorSlots||[],links=event.sponsorLinks||{},slot=input.slot;
  if(links[String(slot)]||slots.some(s=>s.slot===slot&&s.organization))throw fail(409,'Slot already occupied; clear unlinked text or remove reservation first');
  if(Object.values(links).some(x=>String(x.sponsorId)===String(sponsor._id))||slots.some(s=>s.organization?.trim().toLowerCase()===sponsor.organization.toLowerCase()))throw fail(409,'Same sponsor cannot occupy both slots');
  const other=Object.values(links).find(x=>x.category?.toLowerCase()===sponsor.category.toLowerCase());
  if(other)throw fail(409,'Same industry category already reserved; competing sponsors not permitted');
  if(slots.some(s=>s.organization)&&!input.competitionChecked)throw fail(409,'Confirm competitor check before booking second slot');
  const newSlots=[...slots.filter(s=>s.slot!==slot),{slot,organization:sponsor.organization,speakerName:app.presenter,talkTitle:app.talkTitle,videoType:app.videoType,videoSeconds:app.videoSeconds}].sort((a,b)=>a.slot-b.slot);
  const newLinks={...links,[String(slot)]:{sponsorshipId:app._id,sponsorId:sponsor._id,category:sponsor.category}};
  const doc=await events().findOneAndUpdate(snapshotFilter(q,event),{$set:{sponsorSlots:newSlots,sponsorLinks:newLinks,registrationOpen:false,updatedAt:now()},$push:{history:{$each:[{action:'reserve_sponsor_slot',slot,at:now()}],$slice:-100}}},{returnDocument:'after'});
  if(!doc)throw fail(409,'Slot changed; refresh and retry');return doc;
 }
 async function detach(h,o,input){
  await auth(h,o);const q=target(input,false),event=await events().findOne(q),slot=input.slot;if(!event?.sponsorLinks?.[String(slot)])throw fail(409,'Linked draft slot required');
  const links={...event.sponsorLinks};delete links[String(slot)];const slots=(event.sponsorSlots||[]).filter(s=>s.slot!==slot);
  const update={$set:{sponsorSlots:slots,registrationOpen:false,updatedAt:now()},$push:{history:{$each:[{action:'remove_sponsor_reservation',slot,at:now()}],$slice:-100}}};if(Object.keys(links).length)update.$set.sponsorLinks=links;else update.$unset={sponsorLinks:''};
  const doc=await events().findOneAndUpdate(snapshotFilter(q,event),update,{returnDocument:'after'});if(!doc)throw fail(409,'Slot changed; refresh and retry');return doc;
 }
 return {listSponsors,listApplications,listInvoices,createSponsor,createApplication,review,updateQuote,updateBenefits,draftInvoice,assign,detach};
}
module.exports={createSponsorService,sponsorInput,applicationInput,benefits};
