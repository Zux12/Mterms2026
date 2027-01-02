'use strict';
const {collection,attendanceMinutes,eligibleForCertificate}=require('./foundation');
const fail=(status,message)=>Object.assign(Error(message),{status});
const LIMIT=5000,PAGE=100,MAX_INTERVALS=250;
function fields(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw fail(400,'Invalid fields');}
function str(v,max,label,required=false){if(v===undefined)v='';if(typeof v!=='string'||v.length>max||required&&!v.trim())throw fail(400,'Invalid '+label);return v.trim();}
function session(n){if(!Number.isInteger(n)||n<1||n>12)throw fail(400,'Invalid session');return n;}
function bounds(e,now){
 const start=+new Date(e?.startsAt),end=+new Date(e?.endsAt);
 if(!e||!['approved','published','live','completed','archived'].includes(e.status)||!Number.isFinite(start)||!Number.isFinite(end)||end-start!==90*60000||now<start)throw fail(409,'Choose a started, non-cancelled 90-minute session');
 return {start,end,cutoff:Math.min(end,now)};
}
// Strict dates; no implicit browser/server locale or time zone. The chosen offset applies only to naive timestamps.
function dateValue(value,order='ymd',offset=''){
 const t=str(value,100,'timestamp',true);let m=/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(t);
 let y,mo,d,h,mi,s,ms=0,zone;
 if(m){[,y,mo,d,h,mi,s,ms,zone]=m;ms=Number(String(ms||'0').padEnd(3,'0'));}
 else {m=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})[,]?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(t);if(!m||!['dmy','mdy'].includes(order))throw fail(400,'Unsupported or ambiguous timestamp format');const [,a,b,year,hh,mm,ss,ampm]=m;y=year;mo=order==='mdy'?a:b;d=order==='mdy'?b:a;h=Number(hh);mi=mm;s=ss;if(ampm){if(h<1||h>12)throw fail(400,'Invalid 12-hour timestamp');h=h%12+(ampm.toUpperCase()==='PM'?12:0);}}
 y=Number(y);mo=Number(mo);d=Number(d);h=Number(h);mi=Number(mi);s=Number(s||0);zone=zone||offset;
 if(!/^(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(zone)||y<2000||y>2100||h>23||mi>59||s>59)throw fail(400,'Invalid timestamp or missing explicit time zone');
 const utc=Date.UTC(y,mo-1,d,h,mi,s,ms),check=new Date(utc);if(check.getUTCFullYear()!==y||check.getUTCMonth()+1!==mo||check.getUTCDate()!==d)throw fail(400,'Invalid calendar date');
 const z=zone==='Z'?0:(Number(zone.slice(1,3))*60+Number(zone.slice(4,6)))*(zone[0]==='-'?-1:1);if(Math.abs(z)>840)throw fail(400,'Invalid timezone offset');
 return new Date(utc-z*60000);
}
function parseCsv(text,delimiter){
 if(typeof text!=='string'||Buffer.byteLength(text)>400000)throw fail(400,'Report exceeds 400 KB; split detailed rows into smaller files');
 if(![',','\t',';'].includes(delimiter))throw fail(400,'Invalid delimiter');
 const rows=[];let row=[],cell='',quoted=false,closed=false;
 function finishCell(){row.push(cell);cell='';closed=false;if(row.length>80)throw fail(400,'Too many columns');}
 function finishRow(){finishCell();rows.push(row);row=[];if(rows.length>LIMIT+100)throw fail(400,'Too many report rows');}
 const raw=text.replace(/^\uFEFF/,'');
 for(let i=0;i<raw.length;i++){const c=raw[i];if(quoted){if(c==='"'){if(raw[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
 else if(c===delimiter)finishCell();else if(c==='\r'||c==='\n'){if(c==='\r'&&raw[i+1]==='\n')i++;finishRow();}
 else if(c==='"'&&!cell&&!closed)quoted=true;else if(closed&&c===' ')continue;else if(closed||c==='"')throw fail(400,'Malformed quoted CSV field');else cell+=c;
 if(cell.length>12000)throw fail(400,'Oversized CSV field');}
 if(quoted)throw fail(400,'Unclosed CSV quote');if(cell||row.length||closed)finishRow();return rows;
}
const normalized=s=>String(s||'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
const aliases={email:['email','emailaddress','userprincipalname','upn','attendeeemail'],join:['jointime','join','joined','joinat'],leave:['leavetime','leave','left','leaveat'],name:['name','fullname','participantname','displayname']};
function reportRows(input){
 const {text,delimiter,order,offset}=input; if(!['ymd','dmy','mdy'].includes(order))throw fail(400,'Select date order');
 const rows=parseCsv(text,delimiter);let header=null,found=false;const out=[];
 for(const cells of rows){
  const norm=cells.map(normalized);const h=Object.fromEntries(Object.entries(aliases).map(([k,a])=>[k,norm.findIndex(n=>a.includes(n))]));
  // Ignore first-join/last-leave summary tables; use detailed join/leave rows only.
  if(h.join!==-1&&h.leave!==-1&&(h.email!==-1||h.name!==-1)){header=h;found=true;continue;}
  if(cells.every(v=>!v.trim())){header=null;continue;}
  if(!header)continue;
  const name=String(cells[header.name]||'').trim().slice(0,200),email=String(cells[header.email]||'').trim().toLowerCase().slice(0,254);
  try{const join=dateValue(cells[header.join],order,offset),leave=dateValue(cells[header.leave],order,offset);if(leave<=join)throw Error('order');out.push({name,email,join:join.toISOString(),leave:leave.toISOString()});}
  catch{out.push({name,email,error:'Invalid or incomplete join/leave timestamp'});}
 }
 if(!found)throw fail(400,'No detailed Join Time / Leave Time header found. Export detailed activity rows or supply Email, Join Time, Leave Time (not first/last summary).');
 if(!out.length)throw fail(400,'No detailed attendance rows found');return out;
}
function intervalsInput(values){
 if(!Array.isArray(values)||values.length>MAX_INTERVALS)throw fail(400,'Maximum 250 intervals per participant');
 return values.map(x=>{fields(x,['join','leave']);const join=dateValue(x.join),leave=dateValue(x.leave);if(leave<=join)throw fail(400,'Leave must follow join');return {join,leave};});
}
function assessment(row,e,now){
 const a=row.attendance,registered=row.registrationStatus==='active',finished=now>=+new Date(e.endsAt),validStatus=['completed','archived'].includes(e.status)||(e.status==='approved'&&e.privateCompletedAt instanceof Date&&+e.privateCompletedAt>=+new Date(e.endsAt)&&+e.privateCompletedAt<=now),reasons=[];
 if(!registered)reasons.push('Registration not active');if(!validStatus||!finished)reasons.push('Session not completed by time/status');if(!row.emailVerified)reasons.push('Email unverified');
 if(!a)reasons.push('Attendance not recorded');if(!a?.identityVerified)reasons.push('Identity not verified');if((a?.attendanceMinutes??0)<60)reasons.push('Below 60 minutes');if(!a?.checkIn)reasons.push('Check-in not recorded');if(!row.feedbackCompleted)reasons.push('Feedback not submitted');
 const eligible=finished&&validStatus&&row.emailVerified&&eligibleForCertificate({registered,identityVerified:a?.identityVerified,attendanceMinutes:a?.attendanceMinutes,checkIn:a?.checkIn,feedbackCompleted:row.feedbackCompleted});
 return {eligible:!!eligible,reasons};
}
function csvCell(v){let s=String(v??'');if(/^[\s\uFEFF]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function asCsv(rows,e){return '\uFEFF'+[['Session','Name','Email','Registration','Email verified','Attendance minutes','Identity checked','Check-in evidence','Feedback','Eligible (assessment only)','Outstanding requirements'],...rows.map(r=>[e.sessionNumber,r.fullName,r.email,r.registrationStatus,r.emailVerified?'Yes':'No',r.attendance?.attendanceMinutes??'',r.attendance?.identityVerified?'Yes':'No',r.attendance?.checkIn?'Yes':'No',r.feedbackCompleted?'Yes':'No',r.eligible?'Yes':'No',r.reasons.join('; ')])].map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';}
function createAttendanceService({db,auth,clock=()=>Date.now(),objectId}){
 const events=()=>collection(db,'events'),people=()=>collection(db,'participants'),regs=()=>collection(db,'registrations'),att=()=>collection(db,'attendance'),feedback=()=>collection(db,'feedback');
 const oid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{24}$/.test(v))throw fail(400,'Invalid participant ID');return objectId?objectId(v):new (require('mongodb').ObjectId)(v);};
 async function getEvent(n){const e=await events().findOne({year:2027,sessionNumber:session(n)});if(!e)throw fail(409,'Session not found');return e;}
 async function roster(e){
  const registrations=await regs().find({eventId:e._id},{projection:{participantId:1,status:1}}).limit(LIMIT+1).toArray();
  if(registrations.length>LIMIT)throw fail(409,'Session exceeds 5,000 registrations; larger-session support required');
  const ids=registrations.map(r=>r.participantId),q={eventId:e._id,participantId:{$in:ids}};
  const [p,a,f]=await Promise.all([people().find({_id:{$in:ids}},{projection:{fullName:1,emailNormalized:1,emailVerified:1}}).limit(LIMIT).toArray(),att().find(q,{projection:{participantId:1,attendanceMinutes:1,identityVerified:1,checkIn:1,source:1,revision:1,updatedAt:1}}).limit(LIMIT).toArray(),feedback().find(q,{projection:{participantId:1,submittedAt:1}}).limit(LIMIT).toArray()]);
  const map=(list,key)=>new Map(list.map(x=>[String(x[key]),x])),pm=map(p,'_id'),am=map(a,'participantId'),fm=map(f,'participantId');
  return registrations.flatMap(r=>{const key=String(r.participantId),person=pm.get(key),doc=am.get(key),fb=fm.get(key);if(!person)return [];const row={participantId:key,fullName:person.fullName,email:person.emailNormalized,emailVerified:person.emailVerified===true,registrationStatus:r.status,feedbackCompleted:!!(fb?.submittedAt&&Number.isFinite(+new Date(fb.submittedAt))),attendance:doc?{attendanceMinutes:doc.attendanceMinutes,identityVerified:doc.identityVerified===true,checkIn:doc.checkIn===true,source:doc.source||'manual',note:doc.note||'',revision:doc.revision||0,intervals:doc.intervals||[],updatedAt:doc.updatedAt}:null};return [{...row,...assessment(row,e,clock())}];});
 }
 async function list(h,o,query){
  await auth(h,o);const e=await getEvent(Number(query.session)),all=await roster(e),q=str(query.q,100,'search').toLowerCase(),page=Number(query.page??1);if(!Number.isSafeInteger(page)||page<1||page>10000)throw fail(400,'Invalid page');
  const rows=all.filter(r=>!q||r.fullName.toLowerCase().includes(q)||r.email.toLowerCase().includes(q)).sort((a,b)=>a.fullName.localeCompare(b.fullName)||a.participantId.localeCompare(b.participantId));
  const stats={registered:all.filter(r=>r.registrationStatus==='active').length,recorded:all.filter(r=>r.attendance!==null).length,sixtyMinutes:all.filter(r=>r.registrationStatus==='active'&&(r.attendance?.attendanceMinutes??0)>=60).length,eligible:all.filter(r=>r.eligible).length};
  let editable=true;try{bounds(e,clock());}catch{editable=false;}
  const chunk=rows.slice((page-1)*PAGE,page*PAGE),ids=chunk.filter(r=>r.attendance).map(r=>oid(r.participantId));
  const details=ids.length?await att().find({eventId:e._id,participantId:{$in:ids}},{projection:{participantId:1,revision:1,note:1,intervals:1}}).limit(PAGE).toArray():[];
  const byId=new Map(details.map(d=>[String(d.participantId),d]));for(const row of chunk){const detail=byId.get(row.participantId);if(row.attendance&&detail&&(detail.revision||0)===row.attendance.revision){row.attendance.note=detail.note||'';row.attendance.intervals=detail.intervals||[];}}
  return {event:{sessionNumber:e.sessionNumber,title:e.title,startsAt:e.startsAt,endsAt:e.endsAt,status:e.status},editable,stats,total:rows.length,page,pageSize:PAGE,rows:chunk};
 }
 async function preview(h,o,input){
  await auth(h,o);fields(input,['sessionNumber','text','delimiter','order','offset']);const e=await getEvent(input.sessionNumber),b=bounds(e,clock()),rows=reportRows(input),all=await roster(e);
  const map=new Map(all.filter(r=>r.registrationStatus==='active').map(r=>[r.email,r])),groups=new Map(),unmatched=[];
  for(const r of rows){const p=map.get(r.email);if(r.error||!p||+new Date(r.leave)<=b.start||+new Date(r.join)>=b.cutoff){unmatched.push({name:r.name,email:r.email,reason:r.error||(!p?'No active registration matching email':'Outside session window')});continue;}const group=groups.get(p.participantId)||{participantId:p.participantId,fullName:p.fullName,email:p.email,emailVerified:p.emailVerified,revision:p.attendance?.revision||0,intervals:[]};group.intervals.push({join:r.join,leave:r.leave});groups.set(p.participantId,group);}
  const matched=[...groups.values()].map(g=>({...g,minutes:attendanceMinutes(g.intervals,b.start,b.cutoff),reviewable:g.intervals.length<=MAX_INTERVALS}));
  return {matched,unmatched,reportRows:rows.length}; // Preview only, no storage of imported report or unmatched people.
 }
 async function save(h,o,input){
  await auth(h,o);fields(input,['sessionNumber','participantId','source','intervals','manualMinutes','identityVerified','checkIn','note','expectedRevision']);
  const e=await getEvent(input.sessionNumber),b=bounds(e,clock()),participantId=oid(input.participantId),key={eventId:e._id,participantId};
  if(!await regs().findOne({...key,status:'active'}))throw fail(409,'Active registration required');
  if(typeof input.identityVerified!=='boolean'||typeof input.checkIn!=='boolean'||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)throw fail(400,'Invalid review fields');
  const note=str(input.note,2000,'evidence / correction note',true);
  let intervals=[],minutes;if(input.source==='intervals'){intervals=intervalsInput(input.intervals);if(!intervals.length)throw fail(400,'Provide at least one interval');minutes=attendanceMinutes(intervals,b.start,b.cutoff);}
  else if(input.source==='manual'){if(typeof input.manualMinutes!=='number'||!Number.isFinite(input.manualMinutes)||input.manualMinutes<0||input.manualMinutes>(b.cutoff-b.start)/60000)throw fail(400,'Manual minutes exceed elapsed session time');minutes=input.manualMinutes;}
  else throw fail(400,'Invalid attendance source');
  const old=await att().findOne(key),rev=old?.revision||0;if(rev!==input.expectedRevision)throw fail(409,'Attendance changed; refresh before saving');
  const now=new Date(clock()),record={...key,attendanceMinutes:minutes,identityVerified:input.identityVerified,checkIn:input.checkIn,source:input.source,intervals,note,updatedAt:now};
  const history={action:old?'correct':'record',at:now,previous:old?{minutes:old.attendanceMinutes,identityVerified:old.identityVerified,checkIn:old.checkIn,source:old.source,note:old.note||''}:null};
  const filter={...key,revision:rev===0?{$exists:false}:rev};
  try{const doc=await att().findOneAndUpdate(filter,{$set:record,$setOnInsert:{createdAt:now},$inc:{revision:1},$push:{history:{$each:[history],$slice:-100}}},{upsert:!old,returnDocument:'after'});if(!doc)throw fail(409,'Attendance changed; refresh before saving');return {revision:doc.revision,attendanceMinutes:doc.attendanceMinutes};}
  catch(e){if(e.code===11000)throw fail(409,'Attendance changed; refresh before saving');throw e;}
 }
 async function exportRows(h,o,query){await auth(h,o);const e=await getEvent(Number(query.session)),rows=await roster(e);return {csv:asCsv(rows,e),count:rows.length};}
 return {list,preview,save,exportRows};
}
module.exports={createAttendanceService,dateValue,parseCsv,reportRows,intervalsInput,bounds,assessment,asCsv};

