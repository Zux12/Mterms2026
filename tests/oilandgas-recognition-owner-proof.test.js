'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const proof=require('../server/oilandgas/recognition-owner-proof');

test('each author gets individual content using the sole owner-only envelope',async()=>{
  const links=new Set();
  for(const [index,[,author]] of proof.AUTHORS.entries()){
    const mail=await proof.makeMail(index,String(index+1).repeat(64),new Date('2026-12-12T00:00:00Z'));
    proof.assertOwnerOnly(mail);
    assert.deepEqual(mail.to,['m.zurix@oilandgas.eu.com']);
    assert.equal(mail.subject,proof.CATEGORY+' | '+author);
    assert.ok(mail.html.includes('Dear '+author+','));
    const link=mail.html.match(/<a href="([^"]+)">Read the paper<\/a>/)[1];
    assert.match(new URL(link).pathname,/\/read-paper\/[a-f0-9]{64}$/);
    assert.ok(mail.text.includes('Read the paper: '+link));
    assert.ok(!links.has(link));
    links.add(link);
    assert.equal(mail.attachments.length,1);
    assert.equal(Buffer.from(mail.attachments[0].content,'base64').subarray(0,4).toString(),'%PDF');
    assert.ok(proof.verificationPage(index).includes('<h2>'+author+'</h2>'));
    for(const overrides of [{to:['author@example.org']},{to:[proof.OWNER,'author@example.org']},
      {cc:['author@example.org']},{bcc:['author@example.org']},{headers:{Bcc:'author@example.org'}}])
      assert.throws(()=>proof.assertOwnerOnly({...mail,...overrides}));
  }
});
