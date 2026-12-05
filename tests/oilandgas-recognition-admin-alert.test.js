'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {previewAt,plannedStart,mailContents,escapeHtml,publicationDue,periodEnd,firstAvailable}=require('../server/oilandgas/recognition-admin-alert');
test('Friday 9 AM MYT is exactly 72 hours before Monday 9 AM MYT',()=>{
 const now=new Date('2026-11-18T04:00:00Z'); // Wednesday 12:00 MYT
 const monday=plannedStart(now);
 assert.equal(monday.toISOString(),'2026-11-23T01:00:00.000Z');
 assert.equal(previewAt(monday).toISOString(),'2026-11-20T01:00:00.000Z');
 assert.equal(monday-previewAt(monday),72*3600000);
});
test('the first publication allows for its Friday preview; the first Monday anchors future cycles',()=>{
 const at=s=>new Date(s+'Z');
 assert.equal(firstAvailable(at('2026-12-11T01:00:00')).toISOString(),'2026-12-14T01:00:00.000Z');
 assert.equal(firstAvailable(at('2026-12-11T01:01:00')).toISOString(),'2026-12-21T01:00:00.000Z');
 const first=at('2026-12-14T01:00:00');
 for(const now of ['2026-12-11T01:00:00','2026-12-14T00:59:59']){
  assert.equal(plannedStart(at(now),first).getTime(),first.getTime());
  assert.equal(publicationDue(at(now),first),null);
 }
 assert.equal(publicationDue(first,first).getTime(),first.getTime());
 assert.equal(publicationDue(at('2026-12-14T16:00:00'),first),null);
 for(const now of ['2026-12-18T01:00:00','2026-12-21T01:00:00','2026-12-25T01:00:00']){
  assert.equal(publicationDue(at(now),first),null);
  assert.equal(plannedStart(at(now),first).getTime(),periodEnd(first).getTime());
 }
 assert.equal(previewAt(periodEnd(first)).toISOString(),'2026-12-25T01:00:00.000Z');
 assert.equal(publicationDue(periodEnd(first),first).toISOString(),'2026-12-28T01:00:00.000Z');
 assert.equal(plannedStart(periodEnd(first),first).toISOString(),'2027-01-11T01:00:00.000Z');
 assert.equal(publicationDue(first,null),null);
});
test('Preview shows exactly one category for fourteen days',()=>{
 const monday=new Date('2026-11-23T01:00:00Z');
 const m=mailContents({start:monday,items:[{
  category:'editors-pick',candidate:{title:'Example refinery study',byline:'Dr Example',
  reference:'OG-P-1234567890ABCDEF',assessment:{total:91}}}]});
 assert.equal(m.missing,0);
 assert.equal(m.end-m.start,14*86400000);
 assert.doesNotMatch(m.html,/Industry Impact|Emerging Research/);
 assert.match(m.subject,/0 unfilled/);
 assert.match(mailContents({start:monday,items:[]}).html,/No qualified paper/);
 assert.match(m.html,/Editor&#39;s Pick/);
 assert.match(m.html,/9:00 AM MYT/);
 assert.match(m.text,/No author emails sent/);
});
test('Candidate metadata is HTML escaped, not executable in email',()=>{
 const m=mailContents({start:new Date('2026-11-23T01:00:00Z'),items:[{
  category:'editors-pick',candidate:{title:'<script>alert("bad")</script>',
   byline:'Researcher & colleagues',reference:'x',assessment:{total:90}}}]});
 assert.doesNotMatch(m.html,/<script>/);
 assert.match(m.html,/&lt;script&gt;/);
 assert.match(m.html,/Researcher &amp; colleagues/);
 assert.equal(escapeHtml('<>&'), '&lt;&gt;&amp;');
});
