'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {mountPublic,calendarRecord,PATH}=require('./public-calendar');
const event={_id:'synthetic',year:2027,sessionNumber:1,title:'Synthetic talk',status:'published',startsAt:new Date('2027-01-10T02:00:00Z'),endsAt:new Date('2027-01-10T03:30:00Z'),teamsJoinUrl:'private',mainSpeaker:{name:'Private'},registrationOpen:true,participants:99};
test('public calendar excludes drafts and all private fields, permits explicit public snapshot only',()=>{
 assert.equal(calendarRecord({...event,status:'draft'}),null);
 const record=calendarRecord(event);
 for(const key of ['teamsJoinUrl','mainSpeaker','registrationOpen','participants','speaker'])assert.equal(Object.hasOwn(record,key),false);
 assert.equal(calendarRecord({...event,publicDetails:{speaker:{name:'Private'}}}).speaker,undefined);
 const p=calendarRecord({...event,publicDetails:{approved:true,speaker:{name:'Approved',email:'private'},sponsors:[{slot:1,organization:'Sponsor',email:'private'}],description:'Description'}});
 assert.deepEqual(p.speaker,{name:'Approved',affiliation:'',designation:''});
 assert.deepEqual(p.sponsors,[{slot:1,organization:'Sponsor',talkTitle:''}]);
 assert.equal(p.description,'Description');
});
test('public route is GET only, namespace-scoped, bounded and remains registration closed',async()=>{
 let handler,reads=0,query,options,limit,dbName;
 const app={get:(path,fn)=>{assert.equal(path,PATH);handler=fn;}};
 const cursor={sort:()=>cursor,limit:n=>{limit=n;return cursor;},toArray:async()=>[event,{...event,status:'draft'}]};
 const events={find:(q,o)=>{reads++;query=q;options=o;return cursor;}};
 const client={db:n=>{dbName=n;return {databaseName:n,collection:name=>{assert.equal(name,'events');return events;}};}};
 const response=()=>({code:200,set(){},status(n){this.code=n;return this},json(v){this.body=v;return this}});
 const env={};mountPublic({app,getClient:()=>client,env});assert.equal(reads,0);
 let res=response();await handler({query:{}},res);assert.equal(res.code,503);assert.equal(reads,0);
 env.BIRT_TALKSERIES_ENABLED='true';res=response();await handler({query:{year:'2028'}},res);assert.equal(res.code,400);assert.equal(reads,0);
 res=response();await handler({query:{year:'2027'}},res);assert.equal(dbName,'birtlab_talkseries');assert.equal(limit,12);assert.deepEqual(query.status.$in,['published','live','completed','archived']);assert.equal(options.projection.teamsJoinUrl,undefined);assert.equal(res.body.registrationOpen,false);assert.equal(res.body.events.length,1);
});
