'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{isDeepStrictEqual}=require('node:util');
const {createAttendanceService,dateValue,parseCsv,reportRows,assessment,asCsv}=require('./attendance-admin');
const E='111111111111111111111111',P='222222222222222222222222',P2='333333333333333333333333',start=Date.parse('2027-02-01T10:00:00+08:00'),end=start+90*60000;
const e={_id:E,year:2027,sessionNumber:1,status:'completed',title:'Talk',startsAt:new Date(start),endsAt:new Date(end)};
const report='Name,Email,Join Time,Leave Time\r\n"Example, Person",p@example.invalid,2027-02-01T09:55:00+08:00,2027-02-01T10:45:00+08:00\r\nExample,p@example.invalid,2027-02-01T10:30:00+08:00,2027-02-01T11:10:00+08:00\r\nUnknown,unknown@example.invalid,2027-02-01T10:00:00+08:00,2027-02-01T11:30:00+08:00\r\nAnonymous,,bad,missing';
function harness(){
 let now=end+1000;const records={events:[{...e}],participants:[{_id:P,fullName:'Example',emailNormalized:'p@example.invalid',emailVerified:false},{_id:P2,fullName:'Cancelled',emailNormalized:'c@example.invalid',emailVerified:true}],registrations:[{eventId:E,participantId:P,status:'active'},{eventId:E,participantId:P2,status:'cancelled'}],attendance:[],feedback:[]};
 const matches=(d,q)=>Object.entries(q).every(([k,v])=>v&&typeof v==='object'&&'$in' in v?v.$in.includes(d[k]):v&&typeof v==='object'&&'$exists' in v?Object.hasOwn(d,k)===v.$exists:isDeepStrictEqual(d[k],v));
 const db={databaseName:'birtlab_talkseries',collection:n=>{const rows=records[n];return {findOne:async q=>rows.find(d=>matches(d,q)),find:q=>{let selected=rows.filter(d=>matches(d,q));const c={limit:n=>{selected=selected.slice(0,n);return c;},toArray:async()=>selected};return c;},findOneAndUpdate:async(q,u,opts)=>{let row=rows.find(d=>matches(d,q));if(!row&&opts.upsert){if(rows.some(d=>d.eventId===q.eventId&&d.participantId===q.participantId))throw Object.assign(Error(),{code:11000});row={...u.$setOnInsert};rows.push(row);}if(!row)return null;Object.assign(row,u.$set);row.revision=(row.revision||0)+u.$inc.revision;row.history=[...(row.history||[]),...u.$push.history.$each];return row;}};}};
 return {records,setNow:v=>now=v,s:createAttendanceService({db,auth:async(h,o)=>{if(o!=='allowed')throw Object.assign(Error(),{status:403});if(h!=='token')throw Object.assign(Error(),{status:401});},clock:()=>now,objectId:v=>v})};
}
test('strict timestamps, explicit offset, date order and CSV escaping',()=>{
 assert.equal(+dateValue('2027-02-01T10:00:00+08:00'),start);assert.equal(+dateValue('1/2/2027, 10:00:00 AM','dmy','+08:00'),start);assert.equal(+dateValue('2/1/2027 10:00 AM','mdy','+08:00'),start);
 for(const x of ['2027-02-30T10:00:00Z','2027-02-01T10:00:00','2027-02-01T26:00:00Z'])assert.throws(()=>dateValue(x));
 assert.throws(()=>dateValue('2/1/2027 10:00 AM','ymd','+08:00'));
 assert.equal(parseCsv('a,"b,c"\r\n1,"two ""quotes"""',',')[1][1],'two "quotes"');
 assert.throws(()=>parseCsv('a,"unterminated',','));
 assert.throws(()=>reportRows({text:'Name,Email,First Join,Last Leave\nA,x,1,2',delimiter:',',order:'ymd',offset:'Z'}));
 const rows=reportRows({text:report,delimiter:',',order:'ymd',offset:''});assert.equal(rows.length,4);assert.equal(rows[0].name,'Example, Person');assert.ok(rows[3].error);
});
test('all attendance operations require private authentication',async()=>{const {s}=harness();for(const [method,args] of [['list',[{}]],['preview',[{}]],['save',[{}]],['exportRows',[{}]]]){await assert.rejects(s[method]('','allowed',...args),{status:401});await assert.rejects(s[method]('token','bad',...args),{status:403});}});
test('preview reconciles exact active email and merges overlapping clipped intervals without writes',async()=>{
 const {s,records}=harness();const x=await s.preview('token','allowed',{sessionNumber:1,text:report,delimiter:',',order:'ymd',offset:''});
 assert.equal(x.matched.length,1);assert.equal(x.matched[0].minutes,70);assert.equal(x.matched[0].emailVerified,false);assert.equal(x.unmatched.length,2);assert.equal(records.attendance.length,0);
});
test('manual save, correction revision, elapsed time and eligibility gates',async()=>{
 const {s,records,setNow}=harness(),h='token',o='allowed',base={sessionNumber:1,participantId:P,source:'manual',manualMinutes:65,identityVerified:true,checkIn:true,note:'Actual checked evidence',expectedRevision:0};
 await assert.rejects(s.save(h,o,{...base,note:''}),{status:400});await assert.rejects(s.save(h,o,{...base,participantId:P2}),{status:409});
 setNow(start+30*60000);await assert.rejects(s.save(h,o,base),{status:400});setNow(end+1000);
 const a=await s.save(h,o,base);assert.equal(a.revision,1);await assert.rejects(s.save(h,o,base),{status:409});
 const next=await s.save(h,o,{...base,source:'intervals',intervals:[{join:'2027-02-01T09:55:00+08:00',leave:'2027-02-01T10:45:00+08:00'},{join:'2027-02-01T10:30:00+08:00',leave:'2027-02-01T11:10:00+08:00'}],expectedRevision:1});assert.equal(next.attendanceMinutes,70);assert.equal(records.attendance[0].history.length,2);
 let result=await s.list(h,o,{session:1});assert.equal(result.stats.sixtyMinutes,1);assert.equal(result.stats.eligible,0);assert.equal(result.rows.find(r=>r.participantId===P).feedbackCompleted,false);
 records.participants[0].emailVerified=true;records.feedback.push({eventId:E,participantId:P,submittedAt:new Date(end)});result=await s.list(h,o,{session:1});assert.equal(result.stats.eligible,1);
 records.registrations[0].status='cancelled';result=await s.list(h,o,{session:1});assert.equal(result.stats.eligible,0);
});
test('assessment requires explicit completed status and CSV formula safety',()=>{const row={registrationStatus:'active',emailVerified:true,feedbackCompleted:true,attendance:{attendanceMinutes:60,identityVerified:true,checkIn:true}};assert.equal(assessment(row,e,end).eligible,true);assert.equal(assessment(row,{...e,status:'approved'},end).eligible,false);assert.equal(assessment(row,e,start).eligible,false);assert.ok(asCsv([{...row,fullName:'=1+1',email:'x',eligible:true,reasons:[]}],e).includes("\"'=1+1\""));});
