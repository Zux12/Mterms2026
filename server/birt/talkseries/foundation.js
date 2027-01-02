'use strict';

// Inert on import: no connection, collection creation, scheduler or external side effects.
const DB_NAME = 'birtlab_talkseries';
const COLLECTIONS = Object.freeze(['events','speakers','speaker_applications','participants','registrations','attendance','sponsors','sponsorships','payments','invoices','expenses','certificates','feedback','subscribers','email_logs','media','ai_tasks','audit_logs','settings','admin_sessions']);
const AGENDA = Object.freeze([
  ['Opening and introduction',5],['Main presentation',30],['Main speaker Q&A',15],
  ['Sponsor 1',15],['Sponsor 2',15],['Feedback and certificate instructions',5],['Closing',5]
].map(([title,minutes])=>Object.freeze({title,minutes})));
const STATES = Object.freeze(['draft','approved','published','live','completed','archived','postponed','cancelled']);

function policy(env = process.env) {
  const enabled = env.BIRT_TALKSERIES_ENABLED === 'true';
  return Object.freeze({
    enabled,
    registration: enabled && env.BIRT_TALKSERIES_REGISTRATION_OPEN === 'true',
    email: enabled && env.BIRT_TALKSERIES_EMAIL_ENABLED === 'true',
    payments: enabled && env.BIRT_TALKSERIES_PAYMENTS_ENABLED === 'true',
    automation: enabled && env.BIRT_TALKSERIES_AUTOMATION_ENABLED === 'true'
  });
}

// Reuse only the verified existing connected MongoDB client. Explicit confirmation
// is required from the operator; no URI selection or new cluster is inferred.
function getDatabase({client, verified = false, env = process.env} = {}) {
  if (!policy(env).enabled || verified !== true) throw new Error('Talk Series database unavailable');
  if (!client || typeof client.db !== 'function') throw new Error('Verified MongoDB client required');
  return client.db(DB_NAME);
}

function collection(db, name) {
  if (!db || db.databaseName !== DB_NAME || !COLLECTIONS.includes(name)) {
    throw new Error('Talk Series collection outside approved namespace');
  }
  return db.collection(name);
}

function timestamp(value) {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') return NaN;
  if (typeof value === 'string' && !value.trim()) return NaN;
  return new Date(value).getTime();
}

function registrationAllowed(event, now, flags) {
  if (!flags?.enabled || !flags.registration || !event?.registrationOpen ||
      !['published','live'].includes(event.status)) return false;
  const current = timestamp(now);
  const opens = timestamp(event.registrationOpensAt);
  const closes = timestamp(event.endsAt);
  return Number.isFinite(current) && Number.isFinite(opens) && Number.isFinite(closes)
    && current >= opens && current < closes;
}

// Construct public output from explicit fields only; never serialize private records.
// Valid meeting links are released by a separate, future access endpoint.
function publicEvent(event) {
  if (!event || !['published','live','completed','archived'].includes(event.status)) return null;
  return {
    id: String(event._id), year: Number.isInteger(event.year) ? event.year : null, sessionNumber: Number.isInteger(event.sessionNumber) ? event.sessionNumber : null,
    title: typeof event.title === 'string' ? event.title : '',
    startsAt: Number.isFinite(timestamp(event.startsAt)) ? new Date(event.startsAt).toISOString() : null,
    endsAt: Number.isFinite(timestamp(event.endsAt)) ? new Date(event.endsAt).toISOString() : null,
    status: event.status, durationMinutes: 90, platform: 'Microsoft Teams'
  };
}

// Deduplicate participant presence intervals and clip to event bounds.
function attendanceMinutes(intervals, start, end) {
  const lo = timestamp(start), hi = timestamp(end);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo || !Array.isArray(intervals)) return 0;
  const sorted = intervals.map(i => [Math.max(lo,timestamp(i?.join)),Math.min(hi,timestamp(i?.leave))])
    .filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)&&b>a)
    .sort((a,b)=>a[0]-b[0]);
  let total=0, current=null;
  for (const [a,b] of sorted) {
    if (!current) current=[a,b];
    else if (a<=current[1]) current[1]=Math.max(current[1],b);
    else { total+=current[1]-current[0]; current=[a,b]; }
  }
  if (current) total+=current[1]-current[0];
  return total/60000;
}

function eligibleForCertificate(record) {
  return !!record && record.registered === true && record.identityVerified === true
    && record.checkIn === true && record.feedbackCompleted === true
    && Number.isFinite(record.attendanceMinutes) && record.attendanceMinutes >= 60
    && record.attendanceMinutes <= 90;
}

module.exports = {DB_NAME,COLLECTIONS,AGENDA,STATES,policy,getDatabase,collection,registrationAllowed,publicEvent,attendanceMinutes,eligibleForCertificate};
