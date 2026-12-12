'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const recipient = 'applicant@example.test';
const mailbox = 'editor@example.test';
const job = {
  _id: 'ref01', email: recipient, name: 'Applicant', authorName: 'Applicant',
  reference: 'ref01', title: 'Test paper', topic: 'Measurement', source: 'https://example.test/',
  note: '', byline: 'Applicant', relationship: 'author', status: 'pending_review',
  authors: [{ name: 'Applicant', email: recipient }], submittedAt: new Date(),
  manuscript: {text: 'Sample'}, declineReason: 'Test decision'
};

// Run a single queue tick with a fake database and a capture-only mail transport.
async function capture(worker, collection, kind) {
  const src = path.resolve(__dirname, '../server/oilandgas', worker + '.js');
  const queued = [{...job, kind}];
  const db = {collection(name) {
    const next = async () => {
      if (worker === 'articles' && name === 'articles') return job;
      if (name === collection) return queued.shift();
    };
    return { findOne: next, findOneAndUpdate: next, updateOne: async () => ({modifiedCount: 1}), deleteOne: async () => {} };
  }};
  const messages = [];
  const fake = {
    express: { Router: () => ({ use() {}, get() {}, post() {} }), json() {} },
    mongoose: {connection: {readyState: 1, useDb: () => ({...db, db})}},
    nodemailer: {createTransport: options => ({sendMail: async mail => {
      const to = mail.to.address || mail.to;
      messages.push({options, mail, to});
      return {accepted: [to], messageId: 'sample'};
    }})},
    crypto: require('node:crypto'), path, './authors-admin': () => ({}),
    './receipt-address': require('../server/oilandgas/receipt-address')
  };
  let tick;
  vm.runInNewContext(fs.readFileSync(src,'utf8'), {
    require: id => fake[id] || {}, module: {}, Buffer, URL, __dirname: path.dirname(src),
    process: {env: {OIL_CONTACT_MAILBOX: mailbox, OIL_CONTACT_SMTP_HOST: 'smtp.example.test',
      OIL_CONTACT_PASSWORD: 'editor-test', OIL_ARTICLE_RESEND_KEY: 'receipt-test'}},
    setInterval(fn) { tick = fn; return {unref() {}}; }
  }, {filename: src});
  await tick();
  assert.equal(messages.length, 1);
  return messages[0];
}

for (const [worker, collection, kind, label, subject] of [
  ['membership-receipts', 'members', 'pending', 'Community', /Application Received/],
  ['membership-admin', 'members', 'approved', 'Community', /Membership Approved/],
  ['articles', 'article_mail', 'author', 'Editorial', /Article received/],
  ['publications', 'publication_mail', 'contributor', 'Editorial', /Publication received/],
  ['editor', 'articles', 'declined', 'Editorial', /Editorial decision/],
  ['editor', 'publications', 'declined', 'Editorial', /Editorial decision/]
]) {
  test(worker + ' ' + collection + ' sends to the submitter using the main domain', async () => {
    const {mail, options, to} = await capture(worker, collection, kind);
    assert.equal(mail.from.address, 'receipts@oilandgas.eu.com');
    assert.equal(mail.from.name, 'Oil & Gas ' + label);
    assert.equal(options.host, 'smtp.resend.com');
    assert.equal(options.auth.pass, 'receipt-test');
    assert.match(mail.subject, subject);
    assert.equal(to, recipient);
    assert.ok(mail.headers['Resend-Idempotency-Key']);
    assert.ok(!mail.cc && !mail.bcc);
  });
}
for (const [worker, collection] of [['articles', 'article_mail'], ['publications', 'publication_mail']]) {
  test(worker + ' private editor notice keeps its own mailbox', async () => {
    const {mail, options, to} = await capture(worker, collection, 'editor');
    assert.equal(mail.from.address, mailbox);
    assert.equal(to, mailbox);
    assert.equal(options.host, 'smtp.example.test');
    assert.equal(options.auth.pass, 'editor-test');
  });
}
