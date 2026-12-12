'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const proof=require('../server/oilandgas/recognition-owner-proof');

test('each author gets individual content using the sole owner-only envelope',async()=>{
  for(const [index,[,author]] of proof.AUTHORS.entries()){
    const mail=await proof.makeMail(index,'1'.repeat(64),new Date('2026-12-12T00:00:00Z'));
    proof.assertOwnerOnly(mail);
    assert.deepEqual(mail.to,['m.zurix@oilandgas.eu.com']);
    assert.equal(mail.subject,proof.CATEGORY+' | '+author);
    assert.ok(mail.html.includes('Dear '+author+','));
    assert.equal(mail.attachments.length,1);
    assert.equal(Buffer.from(mail.attachments[0].content,'base64').subarray(0,4).toString(),'%PDF');
    assert.ok(proof.verificationPage(index).includes('<h2>'+author+'</h2>'));
    for(const overrides of [{to:['author@example.org']},{to:[proof.OWNER,'author@example.org']},
      {cc:['author@example.org']},{bcc:['author@example.org']},{headers:{Bcc:'author@example.org'}}])
      assert.throws(()=>proof.assertOwnerOnly({...mail,...overrides}));
  }
});
