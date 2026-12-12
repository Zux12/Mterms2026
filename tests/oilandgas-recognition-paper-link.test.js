'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const {paperLink, redirectToPaper} = require('../server/oilandgas/recognition-paper-link');

test('every copy has its own paper link and a delivery retry uses the original', () => {
  const source = 'https://doi.org/10.1109/CCSII.2012.6470467';
  const secret = crypto.randomBytes(32).toString('hex');
  const a = paperLink(secret, source);
  assert.deepEqual(a, paperLink(secret, source));
  assert.notEqual(a.url, paperLink(crypto.randomBytes(32).toString('hex'), source).url);
  assert.ok(!a.url.includes(secret));
  assert.throws(() => paperLink(secret, 'http://localhost/admin'));
});

test('publication redirects count GETs independently and exclude HEAD and declared prefetch', async t => {
  const a = paperLink('1'.repeat(64), 'https://doi.org/10.1109/CCSII.2012.6470467');
  const b = paperLink('2'.repeat(64), a.fields.paperSource);
  const disabled = paperLink('3'.repeat(64), a.fields.paperSource);
  const rows = [a, b, disabled].map(link => ({...link.fields, status: link === disabled ? 'disabled' : 'enabled'}));
  const find = filter => rows.find(row => row.paperTokenHash === filter.paperTokenHash && row.status === filter.status);
  const links = {
    findOne: async filter => find(filter),
    updateOne: async (filter, change) => {
      const row = find(filter);
      assert.ok(row);
      row.paperRequests += change.$inc.paperRequests;
      assert.ok(change.$min.firstPaperRequestAt instanceof Date);
      assert.ok(change.$max.lastPaperRequestAt instanceof Date);
    }
  };
  const app = express();
  app.get('/read-paper/:token', (req, res, next) => redirectToPaper(links, req, res).catch(next));
  const server = await new Promise(resolve => { const http = app.listen(0, '127.0.0.1', () => resolve(http)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  async function visit(link, options = {}) {
    const path = '/read-paper/' + link.url.split('/').pop();
    return fetch('http://127.0.0.1:' + server.address().port + path + '?url=https://example.org/', {redirect:'manual', ...options});
  }
  for (const options of [{method:'HEAD'}, {headers:{'Sec-Purpose':'prefetch'}}, {headers:{Purpose:'preview'}}]) {
    const res = await visit(a, options);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), a.fields.paperSource);
  }
  assert.equal(rows[0].paperRequests, 0);
  await Promise.all([visit(a), visit(a), visit(b)]);
  assert.deepEqual(rows.map(row => row.paperRequests), [2, 1, 0]);
  assert.equal((await visit(disabled)).status, 404);
  assert.equal((await visit({url:'invalid'})).status, 404);
  assert.equal((await visit(paperLink('4'.repeat(64), a.fields.paperSource))).status, 404);
});
