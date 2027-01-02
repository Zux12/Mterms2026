'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {migrationPlan}=require('./schema-plan');
test('migration targets only dedicated database and creates no records',()=>{
 const p=migrationPlan();assert.equal(p.database,'birtlab_talkseries');
 assert.equal(p.collections.length,20);assert.equal(p.existingDocumentsAffected,0);
 assert.equal(new Set(p.collections.map(c=>c.name)).size,20);
});
test('identity, registration, attendance and certificate uniqueness',()=>{
 const byName=Object.fromEntries(migrationPlan().collections.map(c=>[c.name,c]));
 for(const [name,index] of [['participants','participant_email_unique'],['registrations','registration_event_person_unique'],['attendance','attendance_event_person_unique'],['certificates','certificate_reference_unique'],['email_logs','email_idempotency_unique']]){
  assert.ok(byName[name].indexes.some(i=>i.name===index&&i.unique===true));
 }
 assert.equal(byName.admin_sessions.indexes.find(i=>i.name==='admin_session_expiry').expireAfterSeconds,0);
 assert.equal(byName.events.validator.$jsonSchema.properties.sponsorSlots.maxItems,2);
});
