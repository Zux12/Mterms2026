'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const {createParticipantService,registrationInput,eligibleEvent,filters,asCsv}=require('./participant-admin');
const E='111111111111111111111111',E2='222222222222222222222222',E3='333333333333333333333333',start=Date.parse('2027-02-01T10:00:00+08:00'),end=start+90*60000;
const base={sessionNumber:1,fullName:'Example Person',email:'Example@EXAMPLE.INVALID',country:'Malaysia',privacyConsent:true,recordingConsent:'pending',announcementsOptIn:false};
function harness(){
 let now=start-3600000;const records={participants:[],registrations:[],events:[{_id:E,year:2027,sessionNumber:1,status:'approved',title:'Example',startsAt:new Date(start),endsAt:new Date(end)},{_id:E2,year:2027,sessionNumber:2,status:'draft',title:'Draft',endsAt:new Date(end)},{_id:E3,year:2027,sessionNumber:3,status:'approved',title:'Third',endsAt:new Date(end)}]};
 const matches=(d,q)=>Object.entries(q).every(([k,v])=>k==='$or'?v.some(x=>matches(d,x)):v instanceof RegExp?v.test(d[k]||''):v&&typeof v==='object'&&'$in' in v?v.$in.includes(d[k]):isDeepStrictEqual(d[k],v));
 const captured=[];const db={databaseName:'birtlab_talkseries',collection:n=>{const rows=records[n];return {
  findOne:async q=>rows.find(d=>matches(d,q)),
  find:q=>{let selected=rows.filter(d=>matches(d,q));const cursor={sort:()=>cursor,skip:n=>{selected=selected.slice(n);return cursor;},limit:n=>{selected=selected.slice(0,n);return cursor;},toArray:async()=>selected};return cursor;},
  countDocuments:async q=>rows.filter(d=>matches(d,q)).length,
  findOneAndUpdate:async(q,u,opts)=>{let d=rows.find(d=>matches(d,q));if(!d&&opts.upsert){d={_id:randomBytes(12).toString('hex'),...u.$setOnInsert};rows.push(d);}if(!d)return null;Object.assign(d,u.$set);for(const k of Object.keys(u.$unset||{}))delete d[k];return d;},
  insertOne:async d=>{if(rows.some(x=>x.eventId===d.eventId&&x.participantId===d.participantId))throw Object.assign(Error(),{code:11000});d._id=randomBytes(12).toString('hex');rows.push(d);return {insertedId:d._id};},
  aggregate:(p)=>{captured.push(p);return {toArray:async()=>[]};}
 };}};
 return {records,captured,setNow:n=>now=n,s:createParticipantService({db,auth:async(h,o)=>{if(o!=='allowed')throw Object.assign(Error(),{status:403});if(h!=='token')throw Object.assign(Error(),{status:401});},clock:()=>now,objectId:v=>v})};
}
test('participant validation requires real consent; literal search and formula-safe CSV',()=>{
 assert.equal(registrationInput(base).profile.emailNormalized,'example@example.invalid');assert.equal(registrationInput(base).profile.organization,'Not applicable');
 for(const x of [{privacyConsent:false},{email:'bad'},{sessionNumber:13},{recordingConsent:true},{emailVerified:true},{announcementsOptIn:'true'}])assert.throws(()=>registrationInput({...base,...x}));
 assert.equal(filters({q:'[x].*'}).search.test('[x].*'),true);assert.equal(filters({q:'[x].*'}).search.test('xabc'),false);assert.throws(()=>filters({page:0}));assert.throws(()=>filters({status:'paid'}));
 const csv=asCsv([{sessionNumber:1,eventTitle:'=1+1',participant:{fullName:'  @FORMULA',emailNormalized:'x@example.invalid',country:'"Malaysia"',organization:'line\nnext',designation:'-test'},status:'active',registeredAt:new Date(start),privacyConsentAt:new Date(start),recordingConsent:'pending',announcementsOptIn:false}]);
 assert.ok(csv.includes("\"'=1+1\""));assert.ok(csv.includes("\"'  @FORMULA\""));assert.ok(csv.includes('""Malaysia""'));assert.ok(csv.includes("\"'-test\""));
});
test('day-of and live registration permitted before session end; drafts and completed events refused',()=>{
 const event={status:'approved',endsAt:new Date(end)};
 assert.equal(eligibleEvent(event,start-1),true);assert.equal(eligibleEvent(event,start+30*60000),true);assert.equal(eligibleEvent(event,end),false);
 assert.equal(eligibleEvent({...event,status:'draft'},start),false);assert.equal(eligibleEvent({...event,status:'completed'},start),false);
});
test('all participant operations enforce admin authentication',async()=>{const {s}=harness();for(const [method,args] of [['register',[base]],['cancel',[E]],['listPeople',[{}]],['listRegistrations',[{}]],['exportRegistrations',[{}]],['stats',[]]]){await assert.rejects(s[method]('','allowed',...args),{status:401});await assert.rejects(s[method]('token','bad',...args),{status:403});}});
test('returning participant deduplication, live registration, cancellation and renewed consent',async()=>{
 const {records,s,setNow}=harness(),h='token',o='allowed';
 await assert.rejects(s.register(h,o,{...base,sessionNumber:2}),{status:409});assert.equal(records.participants.length,0);
 const a=await s.register(h,o,base);assert.equal(a.emailVerified,false);assert.equal(records.registrations.length,1);
 await assert.rejects(s.register(h,o,base),{status:409});assert.equal(records.participants.length,1);
 await assert.rejects(s.register(h,o,{...base,fullName:'Different Name',sessionNumber:3}),{status:409});
 setNow(start+45*60000);const b=await s.register(h,o,{...base,sessionNumber:3});assert.equal(a.participantId,b.participantId);
 await s.cancel(h,o,a.registrationId);assert.equal(records.registrations[0].status,'cancelled');await assert.rejects(s.cancel(h,o,a.registrationId),{status:409});
 const c=await s.register(h,o,{...base,recordingConsent:'declined',announcementsOptIn:true});assert.equal(c.registrationId,a.registrationId);assert.equal(c.reused,true);assert.equal(records.registrations[0].recordingConsent,'declined');assert.equal(+records.registrations[0].privacyConsentAt,start+45*60000);
 setNow(end);await assert.rejects(s.register(h,o,base),{status:409});assert.equal(records.registrations.length,2);
});
test('bounded directory and filtered registration queries; no public data or non-2027 event IDs',async()=>{
 const {s,captured}=harness(),h='token',o='allowed';const person=await s.register(h,o,base);assert.equal(person.emailVerified,false);
 const people=await s.listPeople(h,o,{q:'example',page:1});assert.equal(people.total,1);
 await s.listRegistrations(h,o,{session:'1',status:'active',q:'[x].*',page:2});
 assert.deepEqual(captured[0][0],{$match:{eventId:{$in:[E]},status:'active'}});assert.equal(captured[0].at(-1).$limit,100);assert.equal(captured[0].at(-2).$skip,100);
 await s.exportRegistrations(h,o,{session:'1'});assert.equal(captured.at(-1).at(-1).$limit,5001);
 const stats=await s.stats(h,o);assert.equal(stats.participants,1);assert.equal(stats.sessions.length,3);
});
