'use strict';
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const {dsl6, antibiotic} = require('./activity');
const email = require('./email');

const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const validSecret = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const equal = (a,b) => typeof b==='string' && a.length===b.length && crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
function error(status, message) { return Object.assign(new Error(message), {status}); }
function endpoint(fn) {
  return async (req,res) => {
    try { await fn(req,res); } catch(e) {
      if (!e.status) console.error('[PharmaQuest]', e.name, e.code || 'service error');
      res.status(e.status || 503).json({message:e.status ? e.message : 'Assessment service unavailable. Please try again.'});
    }
  };
}
const credentials = req => (req.get('Authorization') || '').replace(/^Bearer /,'').split('.');

function createRoutes(activity) {
  const router = express.Router();
  const admin = express.Router();
  const db = () => mongoose.connection.db.collection(activity.collection);
  for (const api of [router,admin]) api.use((req,res,next) => {res.set('Cache-Control','no-store');next();});
  function view(a) {
    const common = {state:a.state, startedAt:a.startedAt,deadline:a.deadline,serverTime:new Date(), revision:a.revision};
    if (a.state==='active') return {...common,questions:activity.questions(a),answers:a.answers,flags:a.flags};
    return {...common,result:a.result,reason:a.reason,submittedAt:a.submittedAt,questions:activity.review(a),
      student:{name:a.name,id:a.studentId,email:a.email},
      reflectionPrompts:activity.reflections,reflections:a.reflections};
  }
  function finishFields(a,reason) {
    const now = new Date();
    return {state:'submitted', reason,submittedAt:reason==='timeout' ? a.deadline : now,result:activity.grade(a.answers),
      mail:{state:'pending',tries:0,next:now}};
  }
  async function expire(a) {
    while (a.state==='active' && +a.deadline<=Date.now()) {
      const locked=await db().findOneAndUpdate({_id:a._id,state:'active',revision:a.revision},
        {$set:finishFields(a,'timeout')},{returnDocument:'after',includeResultMetadata:false});
      if (locked) {kick();return locked;}
      a=await db().findOne({_id:a._id});
    }
    return a;
  }
  async function owned(req) {
    const [id,secret] = credentials(req);
    const a=validSecret(id) && validSecret(secret) && await db().findOne({_id:id,owner:digest(secret)});
    if (!a) throw error(401,'This attempt is unavailable in this browser session.');
    return expire(a);
  }
  router.get('/health',endpoint(async(req,res)=>{
    if (!process.env.BIRT_RESEND_API_KEY || !(process.env.BIRT_ADMIN_TOKEN_SECRET || process.env.SESSION_SECRET)) throw error(503,'PharmaQuest is awaiting email configuration.');
    await mongoose.connection.db.command({ping:1});
    res.json({activity:activity.id,durationSeconds:activity.duration/1000,questions:activity.bank.length});
  }));
  router.post('/start',endpoint(async(req,res)=>{
    if (!process.env.BIRT_RESEND_API_KEY || !(process.env.BIRT_ADMIN_TOKEN_SECRET || process.env.SESSION_SECRET)) throw error(503,'PharmaQuest is awaiting email configuration.');
    const {name,studentId,email:address,confirmEmail,secret}=req.body || {};
    if (![name,studentId,address,confirmEmail].every(x=>typeof x==='string') || !validSecret(secret)) throw error(400,'Please check all registration fields.');
    const id=studentId.trim().normalize('NFKC').toUpperCase(), mail=address.trim().toLowerCase();
    if (!name.trim() || name.trim().length>120 || !/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(id) || mail.length>254 ||
      !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(mail) || mail!==confirmEmail.trim().toLowerCase()) throw error(400,'Check your name, student ID and matching email addresses.');
    const key=digest('birt-'+activity.id+':'+id), owner=digest(secret);
    const now=new Date();
    const fresh={_id:key,owner,name:name.trim(),studentId:id,email:mail,state:'active',startedAt:now,deadline:new Date(+now+activity.duration),
      revision:0,order:activity.newOrder(),answers:activity.bank.map(()=>null),flags:activity.bank.map(()=>false),reflections:activity.reflections.map(()=>'')};
    let a=fresh;
    try {await db().insertOne(fresh);} catch(e) {
      if (e.code!==11000) throw e;
      a=await db().findOne({_id:key,owner});
      if (!a) throw error(409,'An attempt already exists for this student ID. Use the original browser to resume or your results email to review it.');
      a=await expire(a);
    }
    res.json({id:key,...view(a)});
  }));
  router.get('/attempt',endpoint(async(req,res)=>res.json(view(await owned(req)))));
  router.put('/attempt',endpoint(async(req,res)=>{
    const a=await owned(req);
    if (a.state==='submitted') return res.json(view(a));
    const {answers,flags,revision,submit}=req.body || {};
    if (!activity.validChoices(answers,flags) || !Number.isSafeInteger(revision) || typeof submit!=='boolean') throw error(400,'Invalid answer sheet.');
    const fields={answers,flags};
    if (submit) Object.assign(fields,finishFields({...a,answers},'confirmed'));
    const changed=await db().findOneAndUpdate({_id:a._id,state:'active',revision,deadline:{$gt:new Date()}},{$set:fields,$inc:{revision:1}},
      {returnDocument:'after',includeResultMetadata:false});
    if (changed) {
      if (submit) kick();
      return res.json(view(changed));
    }
    const current=await expire(await db().findOne({_id:a._id}));
    res.status(current.state==='active' ? 409 : 200).json(view(current));
  }));
  router.put('/reflections',endpoint(async(req,res)=>{
    if (!activity.reflections.length) throw error(404,'This assessment has no reflections.');
    const a=await owned(req), values=req.body?.reflections;
    if (a.state!=='submitted' || !Array.isArray(values) || values.length!==activity.reflections.length || !values.every(v=>typeof v==='string'&&v.length<=2000)) throw error(400,'Invalid reflections.');
    const revision=req.body?.revision;
    if (!Number.isSafeInteger(revision)) throw error(400,'Invalid reflection version.');
    const saved=await db().updateOne({_id:a._id,state:'submitted',revision},{$set:{reflections:values.map(v=>v.trim())},$inc:{revision:1}});
    if (!saved.modifiedCount) throw error(409,'Reflections changed in another tab. Refresh to view the saved version.');
    res.json({revision:revision+1});
  }));
  router.get('/review',endpoint(async(req,res)=>{
    const [id,proof]=credentials(req);
    const a=validSecret(id) && /^[A-Za-z0-9_-]{43}$/.test(proof||'') && await db().findOne({_id:id,state:'submitted'});
    if (!a || !equal(email.reviewKey(a),proof)) throw error(404,'This review link is unavailable. Open the link in your results email.');
    res.json({result:a.result,startedAt:a.startedAt,submittedAt:a.submittedAt,questions:activity.review(a)});
  }));
  let busy=false;
  async function tick() {
    if (busy) return;
    busy=true;
    try {
      const overdue=await db().find({state:'active',deadline:{$lte:new Date()}}).limit(100).toArray();
      for (const a of overdue) await expire(a);
      for (let i=0;i<30;i++) {if (!await email.sendOne(db(),activity)) break;}
    } finally {busy=false;}
  }
  function kick() {setImmediate(()=>tick().catch(e=>console.error('[PharmaQuest worker]',e.name)));}
  function start() {
    const collection=db();
    Promise.all([collection.createIndex({state:1,deadline:1}),collection.createIndex({'mail.state':1,'mail.next':1}),collection.createIndex({startedAt:-1})])
      .catch(e=>console.error('[PharmaQuest indexes]',e.name));
    kick();
    setInterval(kick,10000).unref();
  }
  admin.get('/',endpoint(async(req,res)=>{
    const page=Math.max(1,Math.min(100000,parseInt(req.query.page,10)||1)), size=30;
    const [started,stats,misses,items]=await Promise.all([
      db().countDocuments({}),
      db().aggregate([{$match:{state:'submitted'}},{$group:{_id:null,submitted:{$sum:1},passed:{$sum:{$cond:['$result.passed',1,0]}},average:{$avg:'$result.score'},
        rounds0:{$avg:{$arrayElemAt:['$result.byRound',0]}},rounds1:{$avg:{$arrayElemAt:['$result.byRound',1]}},rounds2:{$avg:{$arrayElemAt:['$result.byRound',2]}}}}]).toArray(),
      db().aggregate([{$match:{state:'submitted'}},{$unwind:'$result.missed'},{$group:{_id:'$result.missed',count:{$sum:1}}},{$sort:{count:-1,_id:1}},{$limit:5}]).toArray(),
      db().find({}).sort({startedAt:-1,_id:1}).skip((page-1)*size).limit(size).project({name:1,studentId:1,email:1,state:1,submittedAt:1,startedAt:1,'result.score':1,'result.passed':1,'mail.state':1}).toArray()
    ]);
    res.json({activity:activity.id,total:activity.bank.length,roundSizes:activity.roundSizes,started,stats:stats[0]||null,misses:misses.map(x=>({round:activity.rounds[activity.bank[x._id].round],drug:activity.bank[x._id].drug,prompt:activity.bank[x._id].prompt,count:x.count})),items,page,size});
  }));
  admin.get('/:id',endpoint(async(req,res)=>{
    const a=validSecret(req.params.id) && await db().findOne({_id:req.params.id});
    if (!a) throw error(404,'Attempt unavailable.');
    const doc=await expire(a);
    if (doc.state==='submitted') await email.delivery(db(),doc);
    res.json({name:doc.name,studentId:doc.studentId,email:doc.email,state:doc.state,startedAt:doc.startedAt,
      submittedAt:doc.submittedAt,reason:doc.reason,mail:doc.mail?.state||null,mailError:doc.mail?.error||null,
      result:doc.result,questions:doc.result ? activity.review(doc) : [],reflections:doc.reflections,reflectionPrompts:activity.reflections});
  }));
  return {router, admin, start};
}
const original = createRoutes(dsl6);
const challenge = createRoutes(antibiotic);
const router = express.Router();
const admin = express.Router();
router.use('/antibiotic-challenge', challenge.router);
router.use('/', original.router);
admin.use('/antibiotic-challenge', challenge.admin);
admin.use('/', original.admin);
function start() { original.start(); challenge.start(); }
module.exports = {router, admin, start};
