'use strict';
// Original community router only: process-local pseudonymous rate counters.
// Never reuse the long-lived reporting/actor hashing secret.
const {createHmac,randomBytes}=require('node:crypto');
const LIMITS=Object.freeze({observe:1200,read:240,reports:60});
function scopeFor(path){
 return path==='/flow/observe'?'observe':(path==='/flow/read'||path==='/flow/eta')?'read':'reports';
}
function createCommunityRateLimiter({clock=Date.now,timerFactory=setInterval,clearTimer=clearInterval,maxBuckets=10000}={}){
 if(!Number.isSafeInteger(maxBuckets)||maxBuckets<1)throw Error('Invalid bucket capacity');
 const salt=randomBytes(32),buckets=new Map();
 function sweep(at=clock()){
  for(const [key,b] of buckets)if(b.until<=at)buckets.delete(key);
 }
 function allow(path,ip){
  const at=clock(),scope=scopeFor(path);
  const key=createHmac('sha256',salt).update(scope+'|'+(typeof ip==='string'&&ip?ip:'unknown')).digest('hex');
  sweep(at);
  let bucket=buckets.get(key);
  if(!bucket){
   if(buckets.size>=maxBuckets)return false;
   bucket={n:0,until:at+60000};
   buckets.set(key,bucket);
  }
  if(bucket.n>=LIMITS[scope])return false;
  bucket.n++;
  return true;
 }
 // Idle expiry does not depend on new requests. Timer delays remain possible.
 const timer=timerFactory(()=>sweep(),10000);
 timer?.unref?.();
 return {allow,size:()=>buckets.size,close(){clearTimer(timer);buckets.clear();salt.fill(0);}};
}
module.exports={createCommunityRateLimiter};
