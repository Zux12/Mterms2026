'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const template = fs.readFileSync(path.join(__dirname, 'result-email.html'), 'utf8');
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
function reviewKey(a) {
  return crypto.createHmac('sha256', process.env.BIRT_ADMIN_TOKEN_SECRET || process.env.SESSION_SECRET)
    .update('birt-pharmaquest-review-v1:' + a._id + ':' + a.owner).digest('base64url');
}
function message(a, activity) {
  const link = 'https://birtlab.com/' + activity.file + '#review=' + a._id + '.' + reviewKey(a);
  const {score, percent, passed, byRound} = a.result;
  const total = activity.bank.length, minimum = Math.ceil(total/2);
  const fields = {title:activity.title, heading:activity.title.toUpperCase(), total, minimum,
    size0:activity.roundSizes[0], size1:activity.roundSizes[1], size2:activity.roundSizes[2], name:a.name, score, percent, grade:passed ? 'PASS' : 'FAIL', color:passed ? '#0b6863' : '#80394e', link,
    r0:byRound[0], r1:byRound[1], r2:byRound[2]};
  const text = ['Dear ' + a.name + ',', 'Your PharmaQuest submission is final.',
    score + '/' + total + ' (' + percent + '%) · ' + fields.grade, 'Pass mark: 50% (' + minimum + ' of ' + total + ' correct answers)',
    ...activity.rounds.map((label,i) => label + ': ' + byRound[i] + '/' + activity.roundSizes[i]),
    'View my submitted answers: ' + link, 'Brought to you by BIRTLAB'].join('\n\n');
  return {from:'BIRTLAB Student Learning <insights@birtlab.com>', to:[a.email], subject:'Your PharmaQuest results | ' + activity.title,
    html:template.replace(/\{\{(\w+)\}\}/g, (_, k) => esc(fields[k])), text};
}
async function resend(path, options = {}) {
  if (!process.env.BIRT_RESEND_API_KEY) throw Error('Email sender unavailable');
  const resp = await fetch('https://api.resend.com' + path, {...options, headers:{
    Authorization:'Bearer ' + process.env.BIRT_RESEND_API_KEY, 'Content-Type':'application/json', ...options.headers
  }, signal:AbortSignal.timeout(12000)});
  if (!resp.ok) throw Error('Email service HTTP ' + resp.status);
  return resp.json();
}
async function sendOne(db, activity) {
  const now = new Date();
  const a = await db.findOneAndUpdate({'mail.state':'pending','mail.next':{$lte:now}},
    {$set:{'mail.next':new Date(+now + 60000)},$inc:{'mail.tries':1}}, {sort:{'mail.next':1},returnDocument:'after',includeResultMetadata:false});
  if (!a) return false;
  const mine = {_id:a._id, 'mail.state':'pending', 'mail.tries':a.mail.tries};
  try {
    const sent = await resend('/emails', {method:'POST', headers:{'Idempotency-Key':'pharmaquest-' + activity.id + '-' + a._id}, body:JSON.stringify(message(a,activity))});
    if (!sent.id) throw Error('Missing delivery reference');
    await db.updateOne(mine, {$set:{'mail.state':'sent','mail.id':sent.id},$unset:{'mail.next':'','mail.error':''}});
  } catch (e) {
    const fields = {'mail.error':e.message,'mail.next':new Date(Date.now() + Math.min(900000, 15000 * 2 ** a.mail.tries))};
    if (a.mail.tries >= 12) fields['mail.state']='failed';
    await db.updateOne(mine, {$set:fields});
  }
  return true;
}
async function delivery(db, a) {
  if (!a.mail?.id || !['sent','queued','scheduled','delivery_delayed'].includes(a.mail.state)) return;
  try {
    const data = await resend('/emails/' + encodeURIComponent(a.mail.id));
    if (typeof data.last_event === 'string') {
      a.mail.state=data.last_event;
      await db.updateOne({_id:a._id,'mail.id':a.mail.id},{$set:{'mail.state':a.mail.state}});
    }
  } catch { /* The accepted send status remains visible if receipt lookup is unavailable. */ }
}
module.exports = {reviewKey, message, sendOne, delivery};
