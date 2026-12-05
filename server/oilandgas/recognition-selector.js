'use strict';
// Pure, deterministic shortlist construction. No DB, network, email or activation.
const {categories,normalizedName,thresholdFor}=require('./recognition-policy');
const MS_DAY=86400000;
function names(byline){
 return String(byline||'').split(/[,;]+/).map(normalizedName).filter(Boolean);
}
function authorCooldown(candidate,history,now,days=84){
 const a=new Set(names(candidate.byline));
 return history.some(h=>{
  const dt=new Date(h.start).getTime();
  return Number.isFinite(dt)&&dt<=now&&dt>now-days*MS_DAY &&
   names(h.byline).some(n=>a.has(n));
 });
}
// Lifetime exclusion: once recognized in ANY category, a paper never qualifies again.
// Stable publicationId takes priority; reference remains a fallback for older records.
function sourceIdentity(source){
 try{const u=new URL(String(source||''));if(u.protocol!=='https:')return '';
  const host=u.hostname.toLowerCase().replace(/^www\./,'');
  const path=decodeURIComponent(u.pathname).replace(/\/$/,'').toLowerCase();
  if(host==='doi.org'||host==='dx.doi.org')return 'doi:'+path;
  return host+path;
 }catch{return ''}
}
function paperCooldown(candidate,history){
 const source=sourceIdentity(candidate.source);
 return history.some(h=>h.kind===candidate.kind &&
  (h.reference===candidate.reference ||
   (candidate.publicationId && h.publicationId && candidate.publicationId===h.publicationId) ||
   (source && source===sourceIdentity(h.source))));
}
function eligibleReview(p){
 const a=p.assessment||{};
 return a.mode==='rule-based-directory'&&a.eligibleForEditorialReview===true&&
  p.bibliographyVerified===true&&p.integrityCleared===true&&
  p.reviewStatus==='approved'&&p.reviewRevisionMatches===true;
}
function choose(candidates,history=[],at=new Date(),options={}){
 const now=new Date(at).getTime();
 const verifiedOnly=options.verifiedOnly!==false;
 const [category]=categories;
 const threshold=thresholdFor(category);
 const pool=candidates.filter(p=>!paperCooldown(p,history) &&
  (!verifiedOnly||eligibleReview(p)) && (p.assessment?.total||0)>=threshold);
 const ranked=pool.map(p=>({paper:p,score:p.assessment.total,cooling:authorCooldown(p,history,now)}));
 ranked.sort((a,b)=>{
  if(a.cooling!==b.cooling)return Number(a.cooling)-Number(b.cooling);
  if(Math.abs(a.score-b.score)>5)return b.score-a.score;
  const preference=Number(!!b.paper.malaysianAffiliationVerified)-Number(!!a.paper.malaysianAffiliationVerified);
  return preference||b.score-a.score||String(a.paper.reference).localeCompare(String(b.paper.reference));
 });
 const forcedRef=options.forced?.[category];
 const pinned=forcedRef && pool.find(p=>p.reference===forcedRef);
 const candidate=pinned||ranked[0]?.paper||null;
 return [{category,candidate,minimumScore:threshold,adminOverrideApplied:!!pinned,
  status:candidate?'proposed':'no-qualified-reviewed-candidate'}];
}
module.exports={choose,names,authorCooldown,paperCooldown,sourceIdentity,eligibleReview};
