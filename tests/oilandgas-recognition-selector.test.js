'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {choose,authorCooldown,paperCooldown,eligibleReview}=require('../server/oilandgas/recognition-selector');
const base={kind:'publications',assessment:{mode:'rule-based-directory',eligibleForEditorialReview:true,total:92,
 breakdown:{relevance:24,technical:18,practical:19,evidence:14,originality:8,timeliness:9},
 evidence:{abstractSourceVerified:true},readyForRecognition:false},
 reviewStatus:'approved',reviewRevisionMatches:true,bibliographyVerified:true,integrityCleared:true};
const p=(reference,byline,opts={})=>({...base,reference,byline,...opts});
test('shortlist requires verified approved integrity reviews',()=>{
 const drafts=[p('a','A. Researcher',{reviewStatus:'pending-editorial-and-integrity-review'}),
 p('b','B. Researcher',{integrityCleared:false}),
 p('c','C. Researcher',{reviewRevisionMatches:false})];
 assert.equal(choose(drafts,[],new Date('2026-11-16')).every(x=>!x.candidate),true);
 assert.equal(eligibleReview(drafts[0]),false);
});
test('only one of three eligible papers is picked',()=>{
 const records=[p('a','A. Researcher'),p('b','B. Researcher'),p('c','C. Researcher')];
 const results=choose(records,[],new Date('2026-11-16'));
 assert.equal(results.filter(x=>x.candidate).length,1);
 assert.equal(new Set(results.map(x=>x.candidate.reference)).size,1);
});
test('Lifetime paper repeat excluded and 12-week author repeat avoided',()=>{
 const now=new Date('2026-11-16T01:00:00Z');
 const history=[{kind:'publications',reference:'old',byline:'A. Researcher',start:new Date('2026-10-10')}];
 assert.equal(paperCooldown(p('old','A. Researcher'),history,now.getTime()),true);
 assert.equal(authorCooldown(p('new','A. Researcher'),history,now.getTime()),true);
 const sel=choose([p('old','A. Researcher'),p('new','A. Researcher'),p('fresh','B. Researcher')],history,now);
 assert.equal(sel[0].candidate.reference,'fresh');
});
test('Malaysian preference is narrow, not a large quality override',()=>{
 const good=p('global','G. Researcher',{assessment:{...base.assessment,total:96}});
 const mal=p('malaysia','M. Researcher',{malaysianAffiliationVerified:true,assessment:{...base.assessment,total:92}});
 const r=choose([good,mal],[],new Date('2026-11-16'));
 assert.equal(r[0].candidate.reference,'malaysia');
 const r2=choose([p('higher','G. Researcher',{assessment:{...base.assessment,total:100}}),mal],[],new Date('2026-11-16'));
 assert.equal(r2[0].candidate.reference,'higher');
});
test('an approved paper qualifies at 60 points and falls short at 59',()=>{
 const date=new Date('2026-11-16');
 const low=p('low','A. Researcher',{assessment:{...base.assessment,total:59}});
 const passing=p('passing','B. Researcher',{assessment:{...base.assessment,total:60}});
 assert.equal(choose([low],[],date)[0].candidate,null);
 assert.equal(choose([passing],[],date)[0].candidate.reference,'passing');
});

test('a paper remains permanently excluded after multiple years and across categories',()=>{
 const now=new Date('2035-11-16T01:00:00Z');
 const old={kind:'publications',reference:'OG-P-OLD',publicationId:'paper-123',byline:'A. Researcher',
   category:'editors-pick',start:new Date('2026-11-16'),status:'archived'};
 assert.equal(paperCooldown(p('OG-P-OLD','A. Researcher'),[old],now.getTime()),true);
 assert.equal(paperCooldown(p('OG-P-RENAMED','A. Researcher',{publicationId:'paper-123'}),[old],now.getTime()),true);
 const results=choose([p('OG-P-OLD','A. Researcher'),p('new','B. Researcher')],[old],now);
 assert.equal(results[0].candidate.reference,'new');
 assert.equal(results.some(x=>x.candidate?.reference==='OG-P-OLD'),false);
});
test('all exhausted categories remain empty instead of recycling old papers',()=>{
 const old={kind:'publications',reference:'exhausted',byline:'A. Researcher',start:new Date('2020-01-01'),status:'archived'};
 const results=choose([p('exhausted','A. Researcher')],[old],new Date('2036-01-01'));
 assert.ok(results.every(x=>x.candidate===null));
});

test('same DOI under a different publication record cannot receive recognition twice',()=>{
 const history=[{kind:'publications',reference:'old-reference',publicationId:'old-id',
  source:'https://doi.org/10.1000/SAME-PAPER',byline:'A. Researcher',start:new Date('2020-01-01')}];
 const duplicate=p('new-reference','Different Listed Author',{publicationId:'new-id',source:'https://doi.org/10.1000/same-paper'});
 assert.equal(paperCooldown(duplicate,history),true);
 assert.ok(choose([duplicate],history,new Date('2037-01-01')).every(x=>!x.candidate));
});

test('two records of the same DOI cannot occupy different recognition categories in the same week',()=>{
 const same='https://doi.org/10.1000/same';
 const first=p('OG-P-AAAAAAAAAAAAAAAA','A Researcher',{source:same,publicationId:'id-a'});
 const duplicate=p('OG-P-BBBBBBBBBBBBBBBB','B Researcher',{source:same,publicationId:'id-b'});
 const other=p('OG-P-CCCCCCCCCCCCCCCC','C Researcher',{source:'https://doi.org/10.1000/other',publicationId:'id-c'});
 const selected=choose([first,duplicate,other],[],new Date('2026-11-16'));
 const actual=selected.map(x=>x.candidate).filter(Boolean);
 assert.equal(actual.length,1);
 assert.equal(actual.filter(x=>x.source===same).length,1);
});

test('admin override can pin a valid paper without bypassing score or DOI uniqueness',()=>{
 const pinned=p('PINNED','P Researcher',{source:'https://doi.org/10.1000/pinned'});
 const other=p('OTHER','O Researcher',{source:'https://doi.org/10.1000/other'});
 const alternative=p('ALT','A Researcher',{source:'https://doi.org/10.1000/alt'});
 const rows=choose([pinned,other,alternative],[],new Date('2026-11-16'),{
  forced:{'editors-pick':'PINNED'}});
 assert.equal(rows[0].candidate.reference,'PINNED');
 assert.equal(rows[0].adminOverrideApplied,true);
 assert.equal(rows.filter(x=>x.candidate?.reference==='PINNED').length,1);
 const rejected=choose([pinned,other,alternative],[],new Date('2026-11-16'),{
  forced:{'editors-pick':'LOW'}});
 assert.equal(rejected[0].adminOverrideApplied,false);
 const low=p('LOW','L Researcher',{source:'https://doi.org/10.1000/low',
  assessment:{...base.assessment,total:59}});
 const guarded=choose([pinned,low,other],[],new Date('2026-11-16'),{
  forced:{'editors-pick':'LOW'}});
 assert.equal(guarded[0].adminOverrideApplied,false);
});
