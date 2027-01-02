'use strict';
// Public calendar only: one bounded read of the isolated database. No side effects.
const {getDatabase,collection,policy,publicEvent}=require('./foundation');
const PATH='/api/birt/talkseries/calendar';
const PUBLIC_STATES=['published','live','completed','archived'];
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
function calendarRecord(row){
 const base=publicEvent(row);
 if(!base||!base.startsAt||!base.endsAt||base.year!==2027)return null;
 // Only an explicitly prepared public snapshot can supply speaker/sponsor copy.
 // Do not transfer private speaker, sponsor, link, consent, history or registration fields.
 const p=row.publicDetails;
 if(!p||p.approved!==true)return base;
 const speaker=p.speaker&&clean(p.speaker.name,200)?{name:clean(p.speaker.name,200),affiliation:clean(p.speaker.affiliation,200),designation:clean(p.speaker.designation,200)}:null;
 const sponsors=Array.isArray(p.sponsors)?p.sponsors.filter(s=>s&&[1,2].includes(s.slot)&&clean(s.organization,200)).slice(0,2).map(s=>({slot:s.slot,organization:clean(s.organization,200),talkTitle:clean(s.talkTitle,300)})):[]; 
 return {...base,description:clean(p.description,2000),speaker,sponsors};
}
function mountPublic({app,getClient,env=process.env}){
 app.get(PATH,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!policy(env).enabled)return res.status(503).json({error:'Calendar unavailable'});
  if(req.query.year!==undefined&&req.query.year!=='2027')return res.status(400).json({error:'Unsupported year'});
  try{
   const db=getDatabase({client:getClient(),verified:true,env});
   const docs=await collection(db,'events').find({year:2027,status:{$in:PUBLIC_STATES}},{projection:{_id:1,year:1,sessionNumber:1,title:1,startsAt:1,endsAt:1,status:1,'publicDetails.approved':1,'publicDetails.description':1,'publicDetails.speaker.name':1,'publicDetails.speaker.affiliation':1,'publicDetails.speaker.designation':1,'publicDetails.sponsors.slot':1,'publicDetails.sponsors.organization':1,'publicDetails.sponsors.talkTitle':1}}).sort({startsAt:1}).limit(12).toArray();
   const events=docs.map(calendarRecord).filter(Boolean);
   return res.json({year:2027,registrationOpen:false,events});
  }catch{return res.status(503).json({error:'Calendar unavailable'});}
 });
}
module.exports={PATH,mountPublic,calendarRecord};
