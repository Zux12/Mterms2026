'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const f=require('./foundation');
test('required agenda order and 90 minutes',()=>{
  assert.equal(f.AGENDA.reduce((a,v)=>a+v.minutes,0),90);
  assert.deepEqual(f.AGENDA.slice(1,5).map(v=>v.title),['Main presentation','Main speaker Q&A','Sponsor 1','Sponsor 2']);
});
test('all production gates fail closed',()=>{
  assert.deepEqual(f.policy({}),{enabled:false,registration:false,email:false,payments:false,automation:false});
  assert.equal(f.policy({BIRT_TALKSERIES_REGISTRATION_OPEN:'true'}).registration,false);
  assert.equal(f.policy({BIRT_TALKSERIES_ENABLED:'true',BIRT_TALKSERIES_EMAIL_ENABLED:'1'}).email,false);
});
test('database access needs explicit verified client, exact namespace and approved collection',()=>{
  const env={BIRT_TALKSERIES_ENABLED:'true'};
  const client={db:name=>({databaseName:name,collection:n=>n})};
  assert.throws(()=>f.getDatabase({client,env}),/unavailable/);
  assert.throws(()=>f.getDatabase({client,verified:true,env:{}}),/unavailable/);
  const db=f.getDatabase({client,env,verified:true});
  assert.equal(db.databaseName,'birtlab_talkseries');
  assert.equal(f.collection(db,'events'),'events');
  assert.throws(()=>f.collection(db,'unknown'));
  assert.throws(()=>f.collection({...db,databaseName:'mterms'},'events'));
});
test('registration open during talk only if explicitly approved, closes at end',()=>{
  const flags=f.policy({BIRT_TALKSERIES_ENABLED:'true',BIRT_TALKSERIES_REGISTRATION_OPEN:'true'});
  const event={status:'live',registrationOpen:true,registrationOpensAt:'2027-01-02T01:00Z',endsAt:'2027-01-02T03:30Z'};
  assert.equal(f.registrationAllowed(event,'2027-01-02T03:00Z',flags),true);
  assert.equal(f.registrationAllowed(event,'2027-01-02T03:30Z',flags),false);
  assert.equal(f.registrationAllowed(event,'2027-01-02T03:00Z',f.policy({})),false);
  assert.equal(f.registrationAllowed({...event,status:'draft'},'2027-01-02T03:00Z',flags),false);
  assert.equal(f.registrationAllowed({...event,registrationOpensAt:null},'2027-01-02T03:00Z',flags),false);
});
test('only approved public fields leave API; no participant counts or Teams URL',()=>{
  const privateEvent={_id:'example',year:2027,sessionNumber:1,title:'Example',status:'published',registrationCount:100,participants:['private'],teamsUrl:'private',internalNotes:'private'};
  const out=f.publicEvent(privateEvent);
  for(const key of ['registrationCount','participants','teamsUrl','internalNotes']) assert.equal(Object.hasOwn(out,key),false);
  assert.equal(f.publicEvent({...privateEvent,status:'draft'}),null);
});
test('attendance windows clipped, overlapping intervals not double-counted',()=>{
  const intervals=[{join:'2027-01-02T00:50Z',leave:'2027-01-02T01:30Z'},{join:'2027-01-02T01:20Z',leave:'2027-01-02T02:00Z'},{join:'2027-01-02T02:20Z',leave:'2027-01-02T03:00Z'}];
  assert.equal(f.attendanceMinutes(intervals,'2027-01-02T01:00Z','2027-01-02T02:30Z'),70);
});
test('certificate requires all verified conditions and minimum attendance',()=>{
  const record={registered:true,identityVerified:true,checkIn:true,feedbackCompleted:true,attendanceMinutes:60};
  assert.equal(f.eligibleForCertificate(record),true);
  assert.equal(f.eligibleForCertificate({...record,attendanceMinutes:59.99}),false);
  assert.equal(f.eligibleForCertificate({...record,identityVerified:false}),false);
  assert.equal(f.eligibleForCertificate({...record,attendanceMinutes:91}),false);
  assert.equal(f.eligibleForCertificate({...record,feedbackCompleted:false}),false);
});
