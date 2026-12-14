'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const express = require('express');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const ORIGIN = 'https://mterm2026-559f9bf571b5.herokuapp.com';
const BASE = '/connect-admin';
const COOKIE = '__Secure-ogConnectOwner';
const ROW_FIELDS = Object.freeze(['id', 'name', 'company', 'role', 'discipline', 'classification', 'email', 'status', 'lastChecked', 'roleSourceDate']);
const META_FIELDS = Object.freeze(['repoId', 'repoName', 'private', 'sourceRevision', 'sourceCommittedAt', 'generatedAt', 'recordCount', 'contentSHA256']);
const LIMITS = Object.freeze({ id: 320, name: 500, company: 500, role: 1600, discipline: 500, classification: 200, email: 320, status: 200, lastChecked: 64, roleSourceDate: 64 });
const MAX_BYTES = 5000000;
const SESSION_MS = 8 * 60 * 60 * 1000;
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const RATE_MS = 15 * 60 * 1000;

function sha(value) { return crypto.createHash('sha256').update(value).digest(); }
function hmac(key, value) { return crypto.createHmac('sha256', key).update(value).digest(); }
function sameText(a, b) { return crypto.timingSafeEqual(sha(String(a)), sha(String(b))); }
function canonicalJSON(value) {
  function sorted(item) {
    if (Array.isArray(item)) return item.map(sorted);
    if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])]));
    return item;
  }
  return JSON.stringify(sorted(value)).replace(/[\u007f-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}
function payloadHash(payload) {
  const metadata = { ...payload.metadata };
  delete metadata.contentSHA256;
  return sha(canonicalJSON({ metadata, rows: payload.rows })).toString('hex');
}
async function hashPassword(password) {
  if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024) throw new Error('Invalid password input');
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return 'scrypt-v1:' + salt.toString('base64url') + ':' + key.toString('base64url');
}
function decodeCanonical(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === bytes && decoded.toString('base64url') === value ? decoded : null;
}
function plainObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype; }
function exactKeys(value, keys) { return plainObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function utcTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z') ? time : NaN;
}
function validatePayload(payload, now = Date.now()) {
  if (!exactKeys(payload, ['metadata', 'rows']) || !exactKeys(payload.metadata, META_FIELDS)) throw new Error('Invalid snapshot schema');
  const meta = payload.metadata;
  if (meta.repoId !== 1440490795 || meta.repoName !== 'Zux12/oilandgas-connect-private' || meta.private !== true) throw new Error('Invalid private source');
  if (typeof meta.sourceRevision !== 'string' || typeof meta.contentSHA256 !== 'string' || !/^[a-f0-9]{40}$/.test(meta.sourceRevision) || !/^[a-f0-9]{64}$/.test(meta.contentSHA256)) throw new Error('Invalid revision or hash');
  const sourceTime = utcTime(meta.sourceCommittedAt), generatedTime = utcTime(meta.generatedAt);
  if (!Number.isFinite(sourceTime) || !Number.isFinite(generatedTime) || sourceTime > now + 300000 || generatedTime > now + 300000 || generatedTime < sourceTime) throw new Error('Invalid snapshot dates');
  if (!Array.isArray(payload.rows) || payload.rows.length < 1 || payload.rows.length > 25000 || !Number.isInteger(meta.recordCount) || meta.recordCount !== payload.rows.length) throw new Error('Invalid snapshot count');
  const emails = new Set();
  for (const row of payload.rows) {
    if (!exactKeys(row, ROW_FIELDS)) throw new Error('Invalid row schema');
    for (const field of ROW_FIELDS) if (typeof row[field] !== 'string' || row[field].length > LIMITS[field] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(row[field])) throw new Error('Invalid row field');
    const email = row.email;
    if (!email || email !== email.trim().toLowerCase() || !/^[^\s@]+@[^\s@]+$/.test(email) || row.id !== email || emails.has(email)) throw new Error('Invalid or duplicate email-linked ID');
    emails.add(email);
  }
  if (Buffer.byteLength(canonicalJSON(payload), 'ascii') > MAX_BYTES || !sameText(payloadHash(payload), meta.contentSHA256)) throw new Error('Snapshot hash mismatch or size limit');
  return payload;
}
function safeCookie(req) {
  const candidates = String(req.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(COOKIE + '='));
  return candidates.length === 1 ? candidates[0].slice(COOKIE.length + 1) : '';
}
function loginHTML(message = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Names directory — Sign in</title><style>html{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f3f6f7;color:#163344;font:16px system-ui,sans-serif;min-height:100vh;display:grid;place-items:center;padding:24px}.card{width:min(100%,440px);background:white;border:1px solid #dce5e8;border-radius:18px;padding:34px;box-shadow:0 15px 45px #17364a10}.brand{font-size:11px;letter-spacing:.15em;color:#347468;font-weight:700}h1{font-size:28px;margin:14px 0 9px}p{color:#5b6f7b;font-size:14px;line-height:1.6}label{display:block;font-size:13px;font-weight:600;margin:18px 0 7px}input[type=text],input[type=password]{width:100%;font:inherit;border:1px solid #bdccd2;border-radius:8px;padding:12px}input:focus{outline:2px solid #1b796c;outline-offset:2px}.remember{display:flex;gap:9px;align-items:center;font-weight:400;margin:19px 0 22px}.remember input{width:18px;height:18px;accent-color:#1c6a5d}button{width:100%;border:0;border-radius:8px;background:#155e53;color:white;padding:13px;font:600 15px system-ui;cursor:pointer}.error{color:#8d2f30;background:#fff0f0;border-radius:8px;padding:12px}.note{font-size:12px;margin-bottom:0}</style></head><body><main class="card"><div class="brand">OIL &amp; GAS CONNECT</div><h1>Names directory</h1><p>Sign in to view your private directory snapshot.</p>${message ? '<p class="error" role="alert">' + message + '</p>' : ''}<form method="post" action="${BASE}/login"><label for="username">Username</label><input id="username" name="username" type="text" autocomplete="username" maxlength="64" required autofocus><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required><label class="remember"><input name="remember" type="checkbox" value="yes" checked>Remember this browser for 30 days</label><button type="submit">Sign in</button></form><p class="note">Sign out when you finish on a shared device.</p></main></body></html>`;
}

function createConnectOwnerRouter(options = {}) {
  if (typeof options.database !== 'function') throw new Error('Connect owner requires a database provider');
  const database = options.database;
  const env = options.env || process.env;
  const clock = options.clock || Date.now;
  const origin = options.publicOrigin || ORIGIN;
  if (new URL(origin).origin !== origin || !origin.startsWith('https://')) throw new Error('A fixed HTTPS public origin is required');
  const viewerPath = options.viewerPath || path.join(__dirname, 'connect-owner-viewer.html');
  const router = express.Router();
  let indexes;
  function config() {
    const username = env.OIL_CONNECT_OWNER_USERNAME || 'admin';
    const hash = env.OIL_CONNECT_OWNER_PASSWORD_HASH || '';
    const secret = env.OIL_CONNECT_OWNER_SESSION_SECRET || '';
    const parts = hash.split(':');
    const salt = parts.length === 3 && parts[0] === 'scrypt-v1' ? decodeCanonical(parts[1], 16) : null;
    const expected = parts.length === 3 ? decodeCanonical(parts[2], 32) : null;
    if (!salt || !expected || !/^[A-Za-z0-9_-]{43,128}$/.test(secret) || typeof username !== 'string' || !username || username.length > 64) throw new Error('Owner configuration unavailable');
    const key = hmac(secret, 'connect-owner-v1\0' + username + '\0' + hash);
    return { username, salt, expected, key, version: hmac(key, 'auth-version').toString('hex') };
  }
  function db() { const value = database(); if (!value || typeof value.collection !== 'function') throw new Error('Database unavailable'); return value; }
  async function authCollections() {
    const value = db();
    if (!indexes) indexes = Promise.all([
      value.collection('connect_owner_sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      value.collection('connect_owner_login_attempts').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ]).catch(error => { indexes = null; throw error; });
    await indexes;
    return value;
  }
  const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
  const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: BASE };
  function clearCookie(res) { res.clearCookie(COOKIE, cookieOptions); }
  function originAllowed(req, res, next) {
    if (req.get('origin') !== origin) return res.status(403).type('text').send('Request origin not permitted.');
    next();
  }
  async function session(req, cfg) {
    const token = safeCookie(req);
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !decodeCanonical(parts[1], 32) || !decodeCanonical(parts[2], 32)) return null;
    const signature = hmac(cfg.key, 'session\0' + parts[1]).toString('base64url');
    if (!sameText(signature, parts[2])) return null;
    const value = await authCollections();
    return value.collection('connect_owner_sessions').findOne({ _id: sha(parts[1]).toString('hex'), authVersion: cfg.version, expiresAt: { $gt: new Date(clock()) } });
  }
  async function rateLimit(req, cfg) {
    const value = await authCollections();
    const bucket = Math.floor(clock() / RATE_MS);
    const collection = value.collection('connect_owner_login_attempts');
    const scopes = [['ip:' + hmac(cfg.key, String(req.ip || '')).toString('hex'), 10], ['account', 100]];
    for (const [scope, limit] of scopes) {
      const result = await collection.findOneAndUpdate({ _id: cfg.version + ':' + bucket + ':' + scope }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 2) * RATE_MS) } }, { upsert: true, returnDocument: 'after', includeResultMetadata: false });
      if (!result || result.count > limit) return Math.max(1, Math.ceil(((bucket + 1) * RATE_MS - clock()) / 1000));
    }
    return 0;
  }
  const requireOwner = wrap(async (req, res, next) => {
    const cfg = config();
    const found = await session(req, cfg);
    if (!found) {
      clearCookie(res);
      return req.path.startsWith('/api/') ? res.status(401).json({ error: 'Sign in required.' }) : res.redirect(303, BASE + '/login');
    }
    req.connectOwnerSession = found;
    next();
  });
  router.use((req, res, next) => {
    // no-referrer turns navigation form POST Origin into null (Fetch §3.2).
    // same-origin retains the exact Origin required by login/logout CSRF checks.
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    res.vary('Cookie');
    if (!req.secure) return req.method === 'GET' || req.method === 'HEAD' ? res.redirect(308, origin + req.originalUrl) : res.status(400).type('text').send('HTTPS required.');
    next();
  });

  // This machine-only route deliberately precedes every request-body parser.
  router.post('/sync', (req, res, next) => {
    const configured = env.OIL_CONNECT_SYNC_TOKEN || '';
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(configured)) return res.status(503).json({ error: 'Snapshot sync unavailable.' });
    const authorization = req.get('authorization') || '';
    const provided = authorization.startsWith('Bearer ') && authorization.length <= 520 ? authorization.slice(7) : '';
    if (!sameText(configured, provided)) return res.status(401).json({ error: 'Sync authentication required.' });
    next();
  }, express.json({ limit: MAX_BYTES, strict: true, inflate: false }), wrap(async (req, res) => {
    let payload;
    try { payload = validatePayload(req.body, clock()); } catch { return res.status(400).json({ error: 'Invalid directory snapshot.' }); }
    const snapshots = db().collection('connect_owner_snapshots');
    const current = await snapshots.findOne({ _id: 'latest' });
    const meta = payload.metadata;
    if (current) {
      const before = current.metadata;
      try { validatePayload({ metadata: before, rows: current.rows }, clock()); } catch { throw new Error('Stored snapshot invalid'); }
      if (sameText(before.contentSHA256, meta.contentSHA256)) return res.json({ ok: true, unchanged: true, recordCount: before.recordCount, sourceRevision: before.sourceRevision, contentSHA256: before.contentSHA256 });
      if (meta.recordCount < before.recordCount || utcTime(meta.sourceCommittedAt) < utcTime(before.sourceCommittedAt) || utcTime(meta.generatedAt) < utcTime(before.generatedAt) || (utcTime(meta.sourceCommittedAt) === utcTime(before.sourceCommittedAt) && meta.sourceRevision !== before.sourceRevision)) return res.status(409).json({ error: 'Snapshot would regress the stored directory.' });
      const changed = await snapshots.replaceOne({ _id: 'latest', 'metadata.contentSHA256': before.contentSHA256 }, { _id: 'latest', ...payload });
      if (changed.matchedCount !== 1) return res.status(409).json({ error: 'Snapshot changed during sync; retry the same payload.' });
    } else {
      try { await snapshots.insertOne({ _id: 'latest', ...payload }); }
      catch (error) { if (error.code === 11000) return res.status(409).json({ error: 'Snapshot changed during sync; retry the same payload.' }); throw error; }
    }
    return res.json({ ok: true, unchanged: false, recordCount: meta.recordCount, sourceRevision: meta.sourceRevision, contentSHA256: meta.contentSHA256 });
  }));

  router.get('/login', wrap(async (req, res) => {
    const cfg = config();
    if (await session(req, cfg)) return res.redirect(303, BASE + '/');
    return res.type('html').send(loginHTML());
  }));
  router.post('/login', originAllowed, express.urlencoded({ extended: false, limit: 4096, parameterLimit: 4, inflate: false }), wrap(async (req, res) => {
    const cfg = config();
    const wait = await rateLimit(req, cfg);
    if (wait) { res.set('Retry-After', String(wait)); return res.status(429).type('html').send(loginHTML('Too many sign-in attempts. Please try again later.')); }
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' && Buffer.byteLength(req.body.password) <= 1024 ? req.body.password : '';
    const derived = await scrypt(password, cfg.salt, 32, SCRYPT);
    const usernameMatches = sameText(username, cfg.username);
    const passwordMatches = crypto.timingSafeEqual(derived, cfg.expected);
    if (!usernameMatches || !passwordMatches) return res.status(401).type('html').send(loginHTML('The username or password was not accepted.'));
    const remembered = req.body.remember === 'yes';
    const lifetime = remembered ? REMEMBER_MS : SESSION_MS;
    const sid = crypto.randomBytes(32).toString('base64url');
    const value = await authCollections();
    const old = await session(req, cfg);
    if (old) await value.collection('connect_owner_sessions').deleteOne({ _id: old._id });
    await value.collection('connect_owner_sessions').insertOne({ _id: sha(sid).toString('hex'), authVersion: cfg.version, createdAt: new Date(clock()), expiresAt: new Date(clock() + lifetime), remembered });
    res.cookie(COOKIE, 'v1.' + sid + '.' + hmac(cfg.key, 'session\0' + sid).toString('base64url'), { ...cookieOptions, ...(remembered ? { maxAge: lifetime } : {}) });
    return res.redirect(303, BASE + '/');
  }));
  router.post('/logout', originAllowed, requireOwner, wrap(async (req, res) => {
    await db().collection('connect_owner_sessions').deleteOne({ _id: req.connectOwnerSession._id });
    clearCookie(res);
    return res.redirect(303, BASE + '/login');
  }));
  router.get('/api/directory', requireOwner, wrap(async (req, res) => {
    const snapshot = await db().collection('connect_owner_snapshots').findOne({ _id: 'latest' });
    if (!snapshot) return res.status(503).json({ error: 'The private directory is awaiting its first refresh.' });
    // Revalidate the stored allowlist and provenance before exposing any records.
    let payload;
    try { payload = validatePayload({ metadata: snapshot.metadata, rows: snapshot.rows }, clock()); }
    catch { return res.status(503).json({ error: 'The private directory is temporarily unavailable.' }); }
    return res.json(payload);
  }));
  router.get(['/', ''], requireOwner, wrap(async (req, res) => {
    const nonce = crypto.randomBytes(18).toString('base64');
    const viewer = await fs.promises.readFile(viewerPath, 'utf8');
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    return res.type('html').send(viewer.replace(/<script>/g, '<script nonce="' + nonce + '">'));
  }));
  router.use((req, res) => res.status(404).type('text').send('Not found.'));
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.type === 'entity.too.large' ? 413 : error.type === 'entity.parse.failed' || error.type === 'encoding.unsupported' || error.type === 'charset.unsupported' ? 400 : 503;
    return res.status(status).type('text').send(status === 413 ? 'Request is too large.' : status === 400 ? 'Invalid request.' : 'The private directory is temporarily unavailable.');
  });
  return router;
}

module.exports = { createConnectOwnerRouter, hashPassword, canonicalJSON, payloadHash, validatePayload };
