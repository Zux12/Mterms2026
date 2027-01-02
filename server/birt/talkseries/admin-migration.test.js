'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {migrationPlan}=require('./schema-plan');
const {applyEmptyMigration,verifySchema}=require('./schema-migration');
const {cleanDraft,verifyPassword,createAdminService,bearer}=require('./admin-api');
const {DB_NAME,publicEvent}=require('./foundation');

function fakeMigrationDb(){
 const info=migrationPlan().collections.map(c=>({name:c.name,options:{}}));
 const indexes=Object.fromEntries(info.map(x=>[x.name,[{name:'_id_',key:{_id:1}}]]));
 let writes=0,nonempty=false;
 const db={databaseName:DB_NAME,listCollections:()=>({toArray:async()=>info}),
  command:async c=>{writes++;info.find(x=>x.name===c.collMod).options={validator:c.validator,validationLevel:c.validationLevel,validationAction:c.validationAction};},
  collection:n=>({countDocuments:async()=>nonempty?1:0,createIndexes:async list=>{writes++;indexes[n].push(...list);},listIndexes:()=>({toArray:async()=>indexes[n]})})};
 return {db,get writes(){return writes;},set nonempty(v){nonempty=v;}};
}
test('migration refuses wrong or unapproved database and aborts before writes on nonempty',async()=>{
 const f=fakeMigrationDb(),approved={approval:'APPLY_TALKSERIES_SCHEMA_V1',closed:true};
 await assert.rejects(applyEmptyMigration({...f.db,databaseName:'mterm2026'},approved));
 await assert.rejects(applyEmptyMigration(f.db,{}));
 f.nonempty=true;await assert.rejects(applyEmptyMigration(f.db,approved));assert.equal(f.writes,0);
});
test('exact validators, uniqueness, TTL required before readiness',async()=>{
 const f=fakeMigrationDb();
 assert.equal((await verifySchema(f.db)).ready,false);
 const out=await applyEmptyMigration(f.db,{approval:'APPLY_TALKSERIES_SCHEMA_V1',closed:true});
 assert.equal(out.ready,true);assert.ok(f.writes>0);
});
const draft={year:2027,sessionNumber:1,title:'Research',startsAt:'2027-01-15T10:00:00+08:00'};
test('draft validation and 90-minute invariant',()=>{
 const d=cleanDraft(draft);assert.equal(+d.endsAt-+d.startsAt,90*60000);
 assert.throws(()=>cleanDraft({...draft,status:'published'}));
 assert.throws(()=>cleanDraft({...draft,startsAt:'2027-01-15T10:00:00'}));
 assert.throws(()=>cleanDraft({...draft,sessionNumber:13}));
 assert.throws(()=>cleanDraft({...draft,year:2028}));
 assert.throws(()=>cleanDraft({...draft,registrationOpensAt:null}));
});
test('password hashes only; malformed secret and bearer rejected',async()=>{
 const salt=crypto.randomBytes(16), hash=crypto.scryptSync('synthetic-local-password',salt,64);
 const value='scrypt$'+salt.toString('hex')+'$'+hash.toString('hex');
 assert.equal(await verifyPassword('synthetic-local-password',value),true);
 assert.equal(await verifyPassword('wrong',value),false);
 assert.equal(await verifyPassword('synthetic-local-password','synthetic-local-password'),false);
 assert.equal(bearer('Bearer invalid'),null);
});
test('admin factory fails closed when disabled or schema not verified',async()=>{
 const db={databaseName:DB_NAME,collection:()=>({})};
 await assert.rejects(createAdminService({db,env:{}}));
 await assert.rejects(createAdminService({db,env:{BIRT_TALKSERIES_ENABLED:'true',BIRT_TALKSERIES_ADMIN_ENABLED:'true',BIRT_TALKSERIES_ADMIN_PASSWORD_HASH:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128)},schemaCheck:async()=>({ready:false})}));
});
test('admin session, origin, durable throttle and nonpublic event states',async()=>{
 const docs=[],rows=[],settings={count:0,findOneAndUpdate:async()=>({attempts:++settings.count})};
 const sessions={insertOne:async d=>docs.push(d),findOne:async q=>docs.find(d=>d.tokenHash===q.tokenHash&&d.expiresAt>q.expiresAt.$gt),deleteOne:async q=>{const i=docs.findIndex(d=>d.tokenHash===q.tokenHash);if(i>=0)docs.splice(i,1);}};
 const events={insertOne:async d=>{if(rows.some(x=>x.year===d.year&&x.sessionNumber===d.sessionNumber))throw Object.assign(Error(),{code:11000});rows.push(d);return{insertedId:'synthetic'};},findOneAndUpdate:async(q,u)=>{const row=rows.find(x=>x.year===q.year&&x.sessionNumber===q.sessionNumber&&x.status===q.status);if(!row)return null;Object.assign(row,u.$set);return row;}};
 const db={databaseName:DB_NAME,collection:n=>({settings,admin_sessions:sessions,events}[n])};
 const env={BIRT_TALKSERIES_ENABLED:'true',BIRT_TALKSERIES_ADMIN_ENABLED:'true',BIRT_TALKSERIES_ADMIN_PASSWORD_HASH:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128)};
 const service=await createAdminService({db,env,schemaCheck:async()=>({ready:true}),passwordCheck:async p=>p==='synthetic'});
 const origin='https://birtlab.com';
 await assert.rejects(service.login('synthetic','https://wrong.invalid'),{status:403});
 await assert.rejects(service.login('wrong',origin),{status:401});
 const s=await service.login('synthetic',origin),header='Bearer '+s.token;
 assert.notEqual(docs[0].tokenHash,s.token);assert.equal(s.token.length,64);
 await assert.rejects(service.create('',origin,draft),{status:401});
 const event=await service.create(header,origin,draft);assert.equal(event.status,'draft');assert.equal(event.registrationOpen,false);
 await assert.rejects(service.create(header,origin,draft),{status:409});
 const updated=await service.edit(header,origin,2027,1,{...draft,title:'Edited',mainSpeaker:{name:'Synthetic'},teamsJoinUrl:'https://teams.microsoft.com/meet/example',sponsorSlots:[{slot:1,organization:'Example',videoType:'product'}]});assert.equal(updated.mainSpeaker.name,'Synthetic');assert.equal(updated.sponsorSlots[0].videoSeconds,30);assert.equal(updated.registrationOpen,false);
 const approved=await service.change(header,origin,2027,1,'approve');assert.equal(approved.status,'approved');assert.equal(approved.registrationOpen,false);
 await assert.rejects(service.change(header,origin,2027,1,'publish'),{status:400});
 await service.logout(header,origin);await assert.rejects(service.auth(header,origin),{status:401});
 for(let i=0;i<6;i++)await assert.rejects(service.login('wrong',origin),{status:401});
 await assert.rejects(service.login('synthetic',origin),{status:429});
});

test('event details: two ordered sponsor slots, Teams host allowlist and private output',()=>{
 const speaker={name:' Synthetic Speaker ',affiliation:'Example University',designation:'Researcher',bio:'Example bio'};
 const slots=[{slot:2,organization:'Example Two',speakerName:'Presenter B',talkTitle:'Topic B',videoType:'product'},{slot:1,organization:'Example One',speakerName:'Presenter A',talkTitle:'Topic A',videoType:'corporate'}];
 const details={...draft,mainSpeaker:speaker,teamsJoinUrl:'https://teams.microsoft.com/l/meetup-join/synthetic?context=example',sponsorSlots:slots};
 const d=cleanDraft(details);
 assert.equal(d.mainSpeaker.name,'Synthetic Speaker');
 assert.deepEqual(d.sponsorSlots.map(s=>[s.slot,s.videoSeconds]),[[1,30],[2,30]]);
 assert.equal(d.teamsJoinUrl,details.teamsJoinUrl);
 assert.equal(cleanDraft({...draft,teamsJoinUrl:''}).teamsJoinUrl,'');
 for(const url of ['http://teams.microsoft.com/meet/x','https://teams.microsoft.com.evil.invalid/meet/x','https://user@teams.microsoft.com/meet/x','https://teams.microsoft.com:444/meet/x','https://teams.microsoft.com/','javascript:alert(1)'])assert.throws(()=>cleanDraft({...draft,teamsJoinUrl:url}));
 assert.throws(()=>cleanDraft({...draft,mainSpeaker:{name:'A',admin:true}}));
 assert.throws(()=>cleanDraft({...draft,sponsorSlots:[slots[0],slots[0]]}));
 assert.throws(()=>cleanDraft({...draft,sponsorSlots:[...slots,{slot:3}]}));
 assert.throws(()=>cleanDraft({...draft,sponsorSlots:[{slot:1,videoType:'corporate'}]}));
 assert.throws(()=>cleanDraft({...draft,sponsorSlots:[{...slots[0],videoSeconds:300}]}));
 assert.equal(cleanDraft({...draft,sponsorSlots:[{slot:1,organization:'Example',videoType:'none'}]}).sponsorSlots[0].videoSeconds,0);
 const pub=publicEvent({...d,_id:'synthetic',status:'published'});
 for(const field of ['teamsJoinUrl','mainSpeaker','sponsorSlots'])assert.equal(Object.hasOwn(pub,field),false);
});
