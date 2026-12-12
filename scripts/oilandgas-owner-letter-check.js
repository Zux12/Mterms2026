'use strict';

// Manual one-off command. Never imported by the application scheduler.
const crypto=require('node:crypto');
const {MongoClient}=require('mongodb');
const proof=require('../server/oilandgas/recognition-owner-proof');
const policy=require('../server/oilandgas/recognition-policy');
const {paperLink,indexPaperLinks}=require('../server/oilandgas/recognition-paper-link');
const mode=process.argv[2];
const expires=Date.parse('2026-12-13T07:59:59Z');
async function main() {
  if(!['send','status'].includes(mode))throw Error('Choose send or status');
  const key=process.env.OIL_RECOGNITION_RESEND_API_KEY;
  if(!key)throw Error('Recognition sender is not configured');
  const client=new MongoClient(process.env.MTERM2026_DB_URI);
  try {
    await client.connect();
    const db=client.db('oilandgas'), jobs=db.collection(proof.COLLECTION);
    if(mode==='status') {
      for(const job of await jobs.find({}).sort({authorIndex:1}).toArray()) {
        let event=job.state;
        if(job.providerId){
          const resp=await fetch('https://api.resend.com/emails/'+encodeURIComponent(job.providerId),{
            headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(12000)});
          if(resp.ok){
            const r=await resp.json();
            if(!Array.isArray(r.to)||r.to.length!==1||r.to[0]!==proof.OWNER||r.cc?.length||r.bcc?.length)throw Error('Provider envelope mismatch');
            event=r.last_event+' (provider envelope checked)';
          }
        }
        console.log(job.authorIndex+1,proof.AUTHORS[job.authorIndex][1],job.to,event);
        await new Promise(resolve=>setTimeout(resolve,800));
      }
      return;
    }
    if(Date.now()>expires)throw Error('This owner-only test window has ended');
    const paper=await db.collection('publications').findOne({source:proof.SOURCE,status:'published'});
    const byline=paper?.publication?.byline||paper?.byline;
    if(paper?.publication?.title!==proof.PAPER||!byline||!proof.AUTHORS.every(([alias])=>policy.verifiedBylineAuthor({byline},alias)))
      throw Error('Publication or author mismatch');
    const batch=[];
    const links=db.collection('recognition_letter_links');
    for(const [i,author] of proof.AUTHORS.entries()) {
      const id=proof.BATCH+'-'+(i+1);
      await jobs.updateOne({_id:id},{$setOnInsert:{authorIndex:i,to:proof.OWNER,
        token:crypto.randomBytes(32).toString('hex'),createdAt:new Date(),state:'prepared'}},{upsert:true});
      const job=await jobs.findOne({_id:id});
      if(job.to!==proof.OWNER||job.authorIndex!==i)throw Error('Invalid proof record');
      if(job.providerId){
        // Older deliveries used direct DOI links. Only update existing tracking records.
        await links.updateOne({_id:'owner-paper:'+id},{$set:{emailStatus:'Accepted for owner'}});
        console.log(id,'already accepted');
        continue;
      }
      if(job.state!=='prepared')throw Error(id+' needs reconciliation before retrying');
      const url=proof.verificationUrl(job.token);
      const check=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
      const page=await check.text();
      if(!check.ok||!page.includes('<h2>'+author[1]+'</h2>')||!page.includes(proof.PAPER))throw Error('QR verification did not match '+author[1]);
      const payload=await proof.makeMail(i,job.token,job.createdAt);
      proof.assertOwnerOnly(payload);
      const paper=paperLink(job.token,proof.SOURCE);
      await indexPaperLinks(links);
      await links.updateOne({_id:'owner-paper:'+id},{$setOnInsert:{
        ...paper.fields,authorName:author[1],createdAt:job.createdAt,status:'enabled',
        messageRef:id,mode:'owner-only-proof',emailStatus:'Prepared for owner'
      }},{upsert:true});
      batch.push({id,payload});
    }
    // All four letters and envelopes must pass before the first network send.
    for(const {id,payload} of batch){
      proof.assertOwnerOnly(payload);
      const existing=await jobs.findOne({_id:id});
      if(existing.providerId) {console.log(id,'already accepted');continue;}
      const claim=await jobs.findOneAndUpdate({_id:id,state:'prepared'},
        {$set:{state:'submitting',submittedAt:new Date()}},{returnDocument:'after'});
      if(!claim)throw Error(id+' needs reconciliation before retrying');
      const resp=await fetch('https://api.resend.com/emails',{method:'POST',
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':id},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
      const r=await resp.json();
      if(!resp.ok||!r.id){
        if(resp.status>=400&&resp.status<500&&resp.status!==409) {
          await jobs.updateOne({_id:id},{$set:{state:'prepared',providerStatus:resp.status}});
        }
        throw Error(id+' was not confirmed by Resend ('+resp.status+')');
      }
      await jobs.updateOne({_id:id},{$set:{providerId:r.id,state:'accepted',acceptedAt:new Date()}});
      await links.updateOne({_id:'owner-paper:'+id},{$set:{emailStatus:'Accepted for owner'}});
      console.log(id,'accepted by Resend, to',proof.OWNER);
      await new Promise(resolve=>setTimeout(resolve,850));
    }
  } finally {await client.close();}
}
main().catch(error=>{console.error(error.name==='MongoServerError'?'Database operation failed':error.message);process.exitCode=1;});
