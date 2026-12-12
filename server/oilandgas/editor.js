'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const mongoose = require('mongoose');
const mail = require('nodemailer');
const receiptAddress = require('./receipt-address');
const router = express.Router();
const database = () => mongoose.connection.useDb('oilandgas', {useCache:true}).db;
const industryNews = require('./industry-news');
const manuscriptText = require('./manuscript-text');
const kinds = ['articles','publications'];
const site = 'https://oilandgas.eu.com';
const highlightSlots = require('./highlight-slots');
const weeklyPicks = require('./weekly-picks');
const lifetime = 2 * 60 * 60 * 1000;
const cookieName = '__Secure-oilDesk';
const cookieOptions = {httpOnly:true, secure:true, sameSite:'strict', path:'/api/oilandgas/editor'};
const digest = value => crypto.createHash('sha256').update(value).digest();
const secret = () => process.env.OIL_EDITOR_PASSWORD || '';
const wrap = handler => (req,res,next) => Promise.resolve(handler(req,res,next)).catch(next);
const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
const safeLink = link => {
  try { const u = new URL(link); return ['http:','https:'].includes(u.protocol) && !u.username && !u.password ? u.href : ''; }
  catch { return ''; }
};
function fields(record) {
  return {
    title:record.title, summary:record.summary ?? record.note, topic:record.topic,
    byline:record.byline ?? (record.authors||[]).map(a=>a.name).join(', ')
  };
}
function publicEntry(record,kind) {
  return {kind,reference:record.reference, ...record.publication,
    source:kind==='publications' ? safeLink(record.source) : '',
    sharedBy:kind==='publications' ? record.name : '',publishedAt:record.publishedAt};
}
async function readingEntry(record,kind) {
  const entry=publicEntry(record,kind);
  if (kind==='articles') {
    try { entry.body=await manuscriptText(record.manuscript); }
    catch { console.warn('Could not extract article body',record.reference); entry.body=''; }
  }
  return entry;
}
router.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
  next();
});
router.get('/',(req,res)=>res.redirect(302,req.baseUrl+'/desk.html'));
for (const file of ['desk.html','desk.css','desk.js','story-picker.js','reader.js','read.html','bulk.js','bulk.css','authors.js','authors.css','membership-admin.js','membership-admin.css','membership-history.js','membership-history.css','recognition.html','recognition.css','recognition.js','recognition-email-preview.html']) {
  router.get('/'+file,(req,res)=>res.sendFile(path.join(__dirname,'desk',file)));
}

router.get('/browse',wrap(async(req,res)=>{
  const origin=req.get('Origin');
  if ([site,'https://www.oilandgas.eu.com'].includes(origin)) res.set('Access-Control-Allow-Origin',origin).vary('Origin');
  const kind=req.query.kind || 'articles';
  const page=Number(req.query.page || 0);
  const limit=Number(req.query.limit || 12);
  if (!kinds.includes(kind) || !Number.isSafeInteger(page) || page<0 || page>100000 ||
      !Number.isSafeInteger(limit) || limit<1 || limit>24) fail(400,'Invalid selection.');
  const topic=typeof req.query.topic==='string' ? req.query.topic.trim() : '';
  const query=typeof req.query.q==='string' ? req.query.q.trim() : '';
  if (topic.length>100 || query.length>120) fail(400,'Search is too long.');
  const match={status:'published',publication:{$exists:true}};
  if (topic === 'Technology Across Industries') match['publication.crossIndustry'] = true;
  else if (topic && topic!=='All') match['publication.topic']=topic;
  if (query) {
    const literal=query.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&');
    match.$or=['title','summary','byline'].map(field=>({['publication.'+field]:{$regex:literal,$options:'i'}}));
  }
  const collection=database().collection(kind);
  const projection={reference:1,publication:1,source:1,name:1,publishedAt:1};
  const order={publishedAt:-1,_id:-1};
  if (req.query.includeTotal==='true') {
    // Count the same filtered records that supply this page.
    const {rows,count}=await collection.aggregate([
      {$match:match}, {$sort:order},
      {$facet:{rows:[{$skip:page*limit},{$limit:limit},{$project:projection}],count:[{$count:'total'}]}}
    ]).next();
    const total=count[0]?.total ?? 0;
    return res.json({items:rows.map(r=>publicEntry(r,kind)),more:(page+1)*limit<total,total});
  }
  const rows=await collection.find(match,{projection})
    .sort(order).skip(page*limit).limit(limit+1).toArray();
  res.json({items:rows.slice(0,limit).map(r=>publicEntry(r,kind)),more:rows.length>limit});
}));
router.get('/weekly-picks',wrap(async(req,res)=>{
  const origin=req.get('Origin');
  if ([site,'https://www.oilandgas.eu.com'].includes(origin)) res.set('Access-Control-Allow-Origin',origin).vary('Origin');
  res.json(await weeklyPicks.resolve(database(),publicEntry));
}));

router.get('/highlights',wrap(async(req,res)=>{
  const origin=req.get('Origin');
  if ([site,'https://www.oilandgas.eu.com'].includes(origin)) res.set('Access-Control-Allow-Origin',origin).vary('Origin');
  const saved = await database().collection('homepage').findOne({_id:'highlights'});
  const selection = highlightSlots.uniqueSlots(saved || {});
  const items=await Promise.all(['lead','story1','story2'].map(async slot=>{
    const chosen=selection[slot];
    if (!chosen || !kinds.includes(chosen.kind)) return null;
    const record=await database().collection(chosen.kind).findOne({
      reference:chosen.reference, status:'published', publication:{$exists:true},
      // Existing picks and publications both predate this field.
      publicationId:chosen.publicationId ?? null
    },
      {projection:{reference:1,publication:1,source:1,name:1,publishedAt:1}});
    return record ? {slot,image:safeLink(chosen.image),entry:publicEntry(record,chosen.kind)} : null;
  }));
  const result=items.filter(Boolean);
  const usedTitles=new Set(result.map(row=>row.entry.title.trim().toLowerCase()));
  const usedLinks=new Set(result.map(row=>row.entry.source));
  if(result.length<3){
    const stories=await industryNews.latest();
    for(const slot of ['lead','story1','story2']){
      if(result.some(row=>row.slot===slot)) continue;
      const entry=stories.find(s=>!usedTitles.has(s.title.toLowerCase()) && !usedLinks.has(s.source));
      if(!entry) break;
      usedTitles.add(entry.title.toLowerCase());
      usedLinks.add(entry.source);
      result.push({slot,entry});
    }
  }
  res.json(result);
}));

router.get('/published',wrap(async(req,res)=>{
  const origin=req.get('Origin');
  if ([site,'https://www.oilandgas.eu.com'].includes(origin)) res.set('Access-Control-Allow-Origin',origin).vary('Origin');
  const lists=await Promise.all(kinds.map(async kind=>{
    const rows=await database().collection(kind).find({status:'published',publication:{$exists:true}},
      {projection:{reference:1,publication:1,source:1,name:1,publishedAt:1}}).sort({publishedAt:-1}).limit(100).toArray();
    return rows.map(r=>publicEntry(r,kind));
  }));
  res.json(lists.flat().sort((a,b)=>b.publishedAt-a.publishedAt));
}));
router.get('/published/:kind/:ref',wrap(async(req,res)=>{
  const {kind,ref}=req.params;
  if (!kinds.includes(kind)) return res.sendStatus(404);
  const projection={reference:1,publication:1,source:1,name:1,publishedAt:1};
  if (kind==='articles') projection.manuscript=1;
  const r=await database().collection(kind).findOne({reference:ref,status:'published',publication:{$exists:true}},{projection});
  if (!r) return res.sendStatus(404);
  res.json(await readingEntry(r,kind));
}));
router.use(express.json({limit:'32kb'}));
router.use((req,res,next)=>{
  if(req.method==='POST' && (req.get('Origin')!=='https://'+req.get('host') || !req.is('application/json'))) return res.sendStatus(403);
  next();
});
function sessionId(req) {
  const token=(req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.split('=')[1];
  return /^[a-f0-9]{64}$/.test(token||'') ? crypto.createHmac('sha256',secret()).update(token).digest('hex') : '';
}
router.post('/login',wrap(async(req,res)=>{
  const password=secret();
  if(password.length<10) fail(503,'Set the editor password in Heroku (at least 10 characters).');
  const db=database(), attempts=db.collection('editor_login_attempts');
  const bucket=Math.floor(Date.now()/900000);
  const key=bucket+':'+digest(req.ip||'unknown').toString('hex');
  await attempts.createIndex({expiresAt:1},{expireAfterSeconds:0});
  await attempts.updateOne({_id:key},{$inc:{tries:1},$setOnInsert:{expiresAt:new Date(Date.now()+1800000)}},{upsert:true});
  if ((await attempts.findOne({_id:key})).tries>8) fail(429,'Please try again after 15 minutes.');
  if(typeof req.body?.password!=='string' || !crypto.timingSafeEqual(digest(req.body.password),digest(password))) fail(401,'Incorrect password.');
  const token=crypto.randomBytes(32).toString('hex');
  const sessions=db.collection('editor_sessions');
  await sessions.createIndex({expiresAt:1},{expireAfterSeconds:0});
  await sessions.insertOne({_id:crypto.createHmac('sha256',password).update(token).digest('hex'),expiresAt:new Date(Date.now()+lifetime)});
  res.cookie(cookieName,token,{...cookieOptions,maxAge:lifetime}).json({ok:true});
}));
router.use(wrap(async(req,res,next)=>{
  const id=sessionId(req);
  if(!id || !secret() || !(await database().collection('editor_sessions').findOne({_id:id,expiresAt:{$gt:new Date()}}))) fail(401,'Please sign in.');
  next();
}));
// Keep author email and affiliation records behind the Editor's Desk login.
router.use('/authors', require('./authors-admin')(database));
// Approval and SMTP welcome notices are restricted to authenticated editors.
router.use('/members', require('./membership-admin'));
// Recognition controls inherit the existing authenticated Editor's Desk session.
router.use('/recognition', require('./recognition').adminRouter);

router.post('/weekly-pick/automatic',wrap(async(req,res)=>{
  const {slot}=req.body || {};
  if (!weeklyPicks.positions.some(([key])=>key===slot)) fail(400,'Invalid weekly position.');
  await database().collection('homepage').updateOne({_id:'weekly-picks'},{$unset:{[slot]:''}});
  res.json({ok:true});
}));

router.post('/weekly-pick',wrap(async(req,res)=>{
  const {slot,kind,reference}=req.body || {};
  if (!weeklyPicks.positions.some(([key])=>key===slot) || !kinds.includes(kind) ||
      typeof reference!=='string') fail(400,'Invalid weekly selection.');
  const record=await database().collection(kind).findOne({reference,status:'published',publication:{$exists:true}});
  if (!record) fail(404,'Choose a published entry.');
  await database().collection('homepage').updateOne({_id:'weekly-picks'},
    {$set:{[slot]:{kind,reference,publicationId:record.publicationId??null}}},{upsert:true});
  res.json({ok:true});
}));

router.post('/highlight/automatic',wrap(async(req,res)=>{
  const {slot}=req.body || {};
  if (!['lead','story1','story2'].includes(slot)) fail(400,'Invalid feature slot.');
  await highlightSlots.automatic(database().collection('homepage'), slot);
  res.json({ok:true});
}));

router.post('/highlight',wrap(async(req,res)=>{
  const {slot,kind,reference}=req.body || {};
  if (!['lead','story1','story2'].includes(slot) || !kinds.includes(kind)) fail(400,'Invalid feature slot.');
  const record=await database().collection(kind).findOne({reference,status:'published',publication:{$exists:true}});
  if (!record) fail(404,'Choose a published entry.');
  const image=safeLink(req.body.image || '');
  if (req.body.image && !image.startsWith('https://')) fail(400,'Use an HTTPS image URL.');
  await highlightSlots.move(database().collection('homepage'), slot, {
    kind, reference, image, publicationId: record.publicationId ?? null
  });
  res.json({ok:true});
}));

router.post('/logout',wrap(async(req,res)=>{
  await database().collection('editor_sessions').deleteOne({_id:sessionId(req)});
  res.clearCookie(cookieName,cookieOptions).json({ok:true});
}));
// Dashboard totals are authenticated and include both content collections.
router.get('/stats',wrap(async(req,res)=>{
  const statuses=['pending_review','approved','published','archived','declined'];
  const counts=Object.fromEntries(statuses.map(s=>[s,0]));
  const lists=await Promise.all(kinds.map(kind=>database().collection(kind).aggregate([
    {$match:{status:{$in:statuses}}},{$group:{_id:'$status',count:{$sum:1}}}
  ]).toArray()));
  for(const row of lists.flat()) counts[row._id]+=row.count;
  res.json({counts});
}));
router.get('/queue',wrap(async(req,res)=>{
  const status=req.query.status || 'pending_review';
  if(!['pending_review','approved','declined','published','archived'].includes(status)) fail(400,'Unknown status.');
  const page=Number(req.query.page||0);
  if(!Number.isSafeInteger(page)||page<0||page>10000) fail(400,'Invalid page.');
  const kind=req.query.kind||'';
  if(kind && !kinds.includes(kind)) fail(400,'Unknown content type.');
  const query=typeof req.query.q==='string'?req.query.q.trim():'';
  if(query.length>120) fail(400,'Search is too long.');
  const match={status};
  if(query){
    const literal=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    match.$or=['title','topic','byline','authors.name','draft.title','draft.topic','draft.byline','publication.title','publication.topic','publication.byline'].map(field=>({[field]:{$regex:literal,$options:'i'}}));
  }
  const rows=await Promise.all((kind?[kind]:kinds).map(async kind=>(await database().collection(kind).find(match,
    {projection:{reference:1,title:1,topic:1,draft:1,publication:1,submittedAt:1}})
    .sort({submittedAt:-1,reference:1}).limit((page+1)*25+1).toArray()).map(r=>({kind,reference:r.reference,
      title:(status==='published'?r.publication?.title:r.draft?.title)||r.title,
      topic:(status==='published'?r.publication?.topic:r.draft?.topic)||r.topic,submittedAt:r.submittedAt}))));
  const sorted=rows.flat().sort((a,b)=>(new Date(b.submittedAt).getTime()||0)-(new Date(a.submittedAt).getTime()||0)||a.reference.localeCompare(b.reference));
  res.json({items:sorted.slice(page*25,(page+1)*25),more:sorted.length>(page+1)*25});
}));
router.use('/item/:kind/:ref',(req,res,next)=>{
  if(!kinds.includes(req.params.kind) || !/^OG-[AP]-[A-F0-9]{16}$/.test(req.params.ref)) return res.sendStatus(404);
  req.items=database().collection(req.params.kind);
  req.ref=req.params.ref;
  next();
});
router.get('/item/:kind/:ref',wrap(async(req,res)=>{
  const r=await req.items.findOne({reference:req.ref},{projection:{'manuscript.bytes':0}});
  if(!r) return res.sendStatus(404);
  res.json({crossIndustry:r.crossIndustry === true,original:fields(r),draft:r.draft||fields(r),reference:r.reference,status:r.status,version:r.editorVersion||0,
    contacts:r.authors||[{name:r.name,email:r.email}],source:safeLink(r.source),sharedBy:r.name,reason:r.declineReason,
    manuscript:!!r.manuscript,mailState:r.declineMail?.state});
}));
router.get('/item/:kind/:ref/manuscript',wrap(async(req,res)=>{
  const r=await req.items.findOne({reference:req.ref},{projection:{manuscript:1}});
  if(!r?.manuscript) return res.sendStatus(404);
  const bytes=r.manuscript.bytes;
  const data=bytes ? (Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes.value(true))) : Buffer.from(r.manuscript.text,'utf8');
  res.attachment(req.ref+(bytes?'.docx':'.txt')).send(data);
}));
const limits={title:350,summary:4000,topic:100,byline:18000};
function draftFields(input) {
  const draft={};
  for (const [key,max] of Object.entries(limits)) {
    if(typeof input?.[key]!=='string'||!input[key].trim()||input[key].length>max) fail(400,'Check the '+key+' field.');
    draft[key]=input[key].trim();
  }
  return draft;
}
router.post('/item/:kind/:ref/:action',wrap(async(req,res)=>{
  const {action}=req.params;
  const allowed={collection:['pending_review','approved','published'],archive:['published'],restore:['archived'],save:['pending_review','approved'],approve:['pending_review'],decline:['pending_review'],preview:['approved'],publish:['approved']};
  if(!Object.hasOwn(allowed,action)) return res.sendStatus(404);
  const version=req.body?.version;
  if(!Number.isSafeInteger(version)||version<0) fail(400,'Invalid version.');
  const filter={reference:req.ref,status:{$in:allowed[action]},editorVersion:version||{$in:[null,0]}};
  const r=await req.items.findOne(filter,action==='preview' && req.params.kind==='articles' ? {} : {projection:{manuscript:0}});
  if(!r) fail(409,'This entry changed. Reopen it before continuing.');
  const draft={...(r.draft||fields(r)),crossIndustry:r.crossIndustry === true};
  if(action==='preview') {
    const token=crypto.randomBytes(24).toString('hex');
    const ok=await req.items.updateOne(filter,{$set:{previewHash:digest(token).toString('hex')}});
    if(!ok.matchedCount) fail(409,'Reopen the updated entry.');
    return res.json({token,entry:await readingEntry({...r,publication:draft},req.params.kind)});
  }
  const set={};
  if (action === 'collection') {
    if (typeof req.body.checked !== 'boolean') fail(400,'Choose a collection setting.');
    set.crossIndustry = req.body.checked;
    if (r.status === 'published') set['publication.crossIndustry'] = req.body.checked;
  }
  if(action==='save'||action==='approve') set.draft=draftFields(req.body.draft);
  if(action==='approve') set.status='approved';
  if(action==='archive') set.status='archived';
  if(action==='restore') set.status='approved';
  if(action==='decline') {
    const reason=req.body.reason;
    if(typeof reason!=='string'||!reason.trim()||reason.length>2000) fail(400,'Enter a short reason for the contributor.');
    Object.assign(set,{status:'declined',declineReason:reason.trim(),declineMail:{state:'queued',due:new Date()}});
  }
  if(action==='publish') {
    if(typeof req.body.token!=='string'|| !r.previewHash || digest(req.body.token).toString('hex')!==r.previewHash) fail(409,'Preview this draft first.');
    filter.previewHash=r.previewHash;
    Object.assign(set,{status:'published',publication:draft,publishedAt:new Date(),publicationId:crypto.randomUUID()});
  }
  const changed=await req.items.updateOne(filter,{$set:set,$inc:{editorVersion:1},$unset:{previewHash:''}});
  if(!changed.matchedCount) fail(409,'Another edit was saved. Reopen this entry.');
  res.json({ok:true});
  if(action==='decline') sendDecisions().catch(report);
}));
// Reserved for future revision and correction links.
function report(err){console.error('Oil editorial desk',err.code||err.name);}
let busy=false;
async function sendDecisions(){
  if(busy||mongoose.connection.readyState!==1) return;
  busy=true;
  try{
    for(const kind of kinds){
      const c=database().collection(kind);
      const filter={status:'declined','declineMail.state':'queued','declineMail.due':{$lte:new Date()}};
      const r=await c.findOne(filter,{projection:{manuscript:0}});
      if(!r)continue;
      const lock=crypto.randomUUID();
      if(!(await c.updateOne({...filter,_id:r._id},{$set:{'declineMail.lock':lock,'declineMail.due':new Date(Date.now()+300000)}})).modifiedCount)continue;
      const claim={_id:r._id,'declineMail.lock':lock};
      try{
        const smtp=mail.createTransport({host:'smtp.resend.com',port:465,secure:true,auth:{user:'resend',pass:process.env.OIL_ARTICLE_RESEND_KEY},connectionTimeout:10000,socketTimeout:20000});
        const result=await smtp.sendMail({from:{name:'Oil & Gas Editorial',address:receiptAddress},to:{address:r.authors?.[0]?.email||r.email},
          headers:{'Resend-Idempotency-Key':'decision-'+r.reference},subject:'Editorial decision Â· '+r.reference,
          text:['Thank you for your submission. The editorial team has decided to decline it.',r.title,r.reference,r.declineReason,'Oil & Gas Editorial Team'].join('\n\n')});
        if(!result.accepted.length)throw Error('Delivery declined');
        await c.updateOne(claim,{$set:{'declineMail.state':'sent'}});
      }catch(err){report(err);await c.updateOne(claim,{$set:{'declineMail.due':new Date(Date.now()+900000)}});}
    }
  }finally{busy=false;}
}
setInterval(()=>sendDecisions().catch(report),60000).unref();
router.use((err,req,res,next)=>{report(err);res.status(err.status||503).json({error:err.status?err.message:'The desk is temporarily unavailable.'});});
module.exports=router;
