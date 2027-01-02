'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createCommunityRateLimiter}=require('./community-rate-limiter');
function harness(options={}){
 let now=1000,tick,unref=false,closed=false;
 const limiter=createCommunityRateLimiter({clock:()=>now,timerFactory:(fn,ms)=>{
  assert.equal(ms,10000);tick=fn;return {unref(){unref=true;}};
 },clearTimer:()=>{closed=true;},...options});
 return {limiter,advance:ms=>{now+=ms;},tick:()=>tick(),unref:()=>unref,closed:()=>closed};
}
test('original per-scope limits preserved; read and ETA share one allowance',()=>{
 const h=harness(),ip='198.51.100.1';
 try{
  for(let i=0;i<1200;i++)assert.equal(h.limiter.allow('/flow/observe',ip),true);
  assert.equal(h.limiter.allow('/flow/observe',ip),false);
  for(let i=0;i<240;i++)assert.equal(h.limiter.allow(i%2?'/flow/read':'/flow/eta',ip),true);
  assert.equal(h.limiter.allow('/flow/read',ip),false);
  assert.equal(h.limiter.allow('/flow/eta',ip),false);
  for(let i=0;i<60;i++)assert.equal(h.limiter.allow(i%2?'/submit':'/nearby',ip),true);
  assert.equal(h.limiter.allow('/respond',ip),false);
  assert.equal(h.limiter.allow('/submit','198.51.100.2'),true);
  assert.equal(h.limiter.size(),4);
 }finally{h.limiter.close();}
});
test('global cap fails closed for new buckets, not existing scopes',()=>{
 const h=harness({maxBuckets:2});
 try{
  assert.equal(h.limiter.allow('/flow/read','198.51.100.1'),true);
  assert.equal(h.limiter.allow('/submit','198.51.100.1'),true);
  assert.equal(h.limiter.allow('/flow/observe','198.51.100.1'),false);
  assert.equal(h.limiter.allow('/flow/read','198.51.100.2'),false);
  assert.equal(h.limiter.allow('/flow/eta','198.51.100.1'),true);
  assert.equal(h.limiter.size(),2);
  h.advance(60000);
  assert.equal(h.limiter.allow('/flow/observe','198.51.100.2'),true);
  assert.equal(h.limiter.size(),1);
 }finally{h.limiter.close();}
});
test('idle timer expires counters without HTTP activity; cleanup unref and close',()=>{
 const h=harness();
 try{
  assert.equal(h.unref(),true);
  h.limiter.allow('/flow/read','2001:db8::1');
  h.advance(10000);
  h.limiter.allow('/submit','198.51.100.1');
  h.advance(49999);h.tick();assert.equal(h.limiter.size(),2);
  h.advance(1);h.tick();assert.equal(h.limiter.size(),1);
  h.advance(10000);h.tick();assert.equal(h.limiter.size(),0);
  h.limiter.allow('/submit','198.51.100.1');
 }finally{h.limiter.close();}
 assert.equal(h.closed(),true);assert.equal(h.limiter.size(),0);
});
test('quota rolls over at 60 seconds, denied calls do not extend it',()=>{
 const h=harness(),ip='198.51.100.1';
 try{
  for(let i=0;i<60;i++)assert.equal(h.limiter.allow('/submit',ip),true);
  h.advance(59999);assert.equal(h.limiter.allow('/respond',ip),false);
  h.advance(1);assert.equal(h.limiter.allow('/respond',ip),true);
 }finally{h.limiter.close();}
});
test('missing IP stays in one conservative shared bucket per scope',()=>{
 const h=harness();
 try{
  for(let i=0;i<60;i++)assert.equal(h.limiter.allow('/submit',i%2?undefined:''),true);
  assert.equal(h.limiter.allow('/nearby',null),false);
  assert.equal(h.limiter.allow('/flow/read',undefined),true);
 }finally{h.limiter.close();}
});
test('production default cap and invalid capacity policy',()=>{
 assert.throws(()=>createCommunityRateLimiter({maxBuckets:0}),/Invalid bucket capacity/);
 const h=harness();
 try{
  for(let i=0;i<10000;i++)assert.equal(h.limiter.allow('/flow/read','2001:db8::'+i.toString(16)),true);
  assert.equal(h.limiter.size(),10000);
  assert.equal(h.limiter.allow('/flow/read','2001:db8::ffff'),false);
 }finally{h.limiter.close();}
});
