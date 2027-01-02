'use strict';
const {DB_NAME,COLLECTIONS,STATES}=require('./foundation');

// Version 1 query contracts; only the empty new namespace is eligible.
// Unbounded participant/event relations are separate documents. Two sponsor slots
// are bounded at the event level; file bytes are kept outside regular documents.
const indexes = Object.freeze({
  events:[{key:{year:1,sessionNumber:1},name:'event_year_session_unique',unique:true},{key:{status:1,startsAt:1},name:'event_public_calendar'}],
  participants:[{key:{emailNormalized:1},name:'participant_email_unique',unique:true}],
  registrations:[{key:{eventId:1,participantId:1},name:'registration_event_person_unique',unique:true}],
  attendance:[{key:{eventId:1,participantId:1},name:'attendance_event_person_unique',unique:true}],
  feedback:[{key:{eventId:1,participantId:1},name:'feedback_event_person_unique',unique:true}],
  certificates:[{key:{eventId:1,recipientType:1,recipientId:1,category:1},name:'certificate_recipient_event_category_unique',unique:true},{key:{reference:1},name:'certificate_reference_unique',unique:true},{key:{verificationTokenHash:1},name:'certificate_token_unique',unique:true}],
  subscribers:[{key:{emailNormalized:1},name:'subscriber_email_unique',unique:true}],
  email_logs:[{key:{idempotencyKey:1},name:'email_idempotency_unique',unique:true}],
  admin_sessions:[{key:{tokenHash:1},name:'admin_session_token_unique',unique:true},{key:{expiresAt:1},name:'admin_session_expiry',expireAfterSeconds:0}],
  audit_logs:[{key:{createdAt:-1},name:'audit_recent'}],
});
const id={bsonType:'objectId'};
const date={bsonType:'date'};
const text=(maxLength)=>({bsonType:'string',minLength:1,maxLength});
const schema=(required,properties)=>({$jsonSchema:{bsonType:'object',required,properties}});
const validators={
  events:schema(['year','sessionNumber','status','title','startsAt','endsAt','registrationOpen'],{
    year:{bsonType:'int',minimum:2027,maximum:2100},sessionNumber:{bsonType:'int',minimum:1,maximum:12},
    status:{enum:[...STATES]},title:text(300),startsAt:date,endsAt:date,registrationOpensAt:date,
    registrationOpen:{bsonType:'bool'},sponsorSlots:{bsonType:'array',maxItems:2,items:{bsonType:'object'}}
  }),
  participants:schema(['emailNormalized','fullName','emailVerified'],{emailNormalized:text(254),fullName:text(200),emailVerified:{bsonType:'bool'}}),
  registrations:schema(['eventId','participantId','registeredAt','privacyConsentAt'],{eventId:id,participantId:id,registeredAt:date,privacyConsentAt:date}),
  attendance:schema(['eventId','participantId','attendanceMinutes','identityVerified'],{eventId:id,participantId:id,attendanceMinutes:{bsonType:['int','long','double','decimal'],minimum:0,maximum:90},identityVerified:{bsonType:'bool'}}),
  feedback:schema(['eventId','participantId','submittedAt'],{eventId:id,participantId:id,submittedAt:date}),
  certificates:schema(['eventId','recipientId','recipientType','category','reference','verificationTokenHash','status'],{eventId:id,recipientId:id,recipientType:{enum:['participant','speaker','sponsor','committee']},category:text(80),reference:text(100),verificationTokenHash:{bsonType:'string',pattern:'^[a-f0-9]{64}$'},status:{enum:['valid','revoked','superseded']}}),
  subscribers:schema(['emailNormalized','consentAt'],{emailNormalized:text(254),consentAt:date}),
  email_logs:schema(['idempotencyKey','createdAt'],{idempotencyKey:text(200),createdAt:date}),
  admin_sessions:schema(['tokenHash','expiresAt'],{tokenHash:{bsonType:'string',pattern:'^[a-f0-9]{64}$'},expiresAt:date}),
  audit_logs:schema(['createdAt','action'],{createdAt:date,action:text(120)})
};
function migrationPlan() {
  return {database:DB_NAME,collections:COLLECTIONS.map(name=>({name,indexes:indexes[name]||[],validator:validators[name]||null})),existingDocumentsAffected:0};
}
// Reviewable definition only. Deliberately no executable DB mutation.
// Production execution requires an approved migration, a verified target, an empty
// collection check, and scoped credentials. Validate date ordering, email syntax,
// unique slot assignment and consent semantics in service-level validation too.
module.exports={migrationPlan};
