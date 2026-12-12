'use strict';

const crypto = require('node:crypto');
const {validHttpsUrl} = require('./recognition-policy');
const base = 'https://mterm2026-559f9bf571b5.herokuapp.com/api/oilandgas/recognition/read-paper/';
const tokenPattern = /^[0-9a-f]{64}$/;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');

function paperLink(messageSecret, source) {
  if (!tokenPattern.test(messageSecret) || !validHttpsUrl(source)) throw Error('Invalid recognition paper link');
  // A delivery retry reuses its message link. The link cannot reveal the private letter token.
  const token = crypto.createHmac('sha256', Buffer.from(messageSecret, 'hex'))
    .update('recognition-read-paper-v1').digest('hex');
  return {url: base + token, fields: {paperTokenHash: digest(token), paperSource: source, paperRequests: 0}};
}

function indexPaperLinks(links) {
  return links.createIndex({paperTokenHash: 1}, {unique: true, sparse: true});
}

async function redirectToPaper(links, req, res) {
  const token = req.params.token;
  if (!tokenPattern.test(token)) return res.sendStatus(404);
  const filter = {paperTokenHash: digest(token), status: 'enabled'};
  const record = await links.findOne(filter, {projection: {paperSource: 1}});
  if (!record || !validHttpsUrl(record.paperSource)) return res.sendStatus(404);

  const purpose = ['purpose', 'sec-purpose', 'x-purpose', 'x-moz'].map(name => req.get(name) || '').join(' ');
  if (req.method === 'GET' && !/prefetch|preview|prerender/i.test(purpose)) {
    const now = new Date();
    await links.updateOne(filter, {$inc: {paperRequests: 1}, $min: {firstPaperRequestAt: now}, $max: {lastPaperRequestAt: now}});
  }
  return res.redirect(302, record.paperSource);
}

module.exports = {paperLink, indexPaperLinks, redirectToPaper};
