'use strict';
const {migrationPlan}=require('./schema-plan');
const {DB_NAME}=require('./foundation');
const {isDeepStrictEqual}=require('node:util');

function checkDatabase(db) {
  if (!db || db.databaseName!==DB_NAME) throw Error('Incorrect database namespace');
}
async function verifySchema(db) {
  checkDatabase(db);
  const plan=migrationPlan();
  const info=await db.listCollections({},{nameOnly:false}).toArray();
  const byName=new Map(info.map(c=>[c.name,c]));
  const errors=[];
  for(const spec of plan.collections) {
    const found=byName.get(spec.name);
    if(!found) {errors.push(spec.name+':missing');continue;}
    if(spec.validator && (!isDeepStrictEqual(found.options?.validator,spec.validator)
      || (found.options?.validationAction??'error')!=='error'
      || (found.options?.validationLevel??'strict')!=='strict')) errors.push(spec.name+':validator');
    if(spec.indexes.length){
      const actual=await db.collection(spec.name).listIndexes().toArray();
      for(const desired of spec.indexes){
        const match=actual.find(i=>i.name===desired.name);
        if(!match || !isDeepStrictEqual(match.key,desired.key)
         || !!match.unique!==!!desired.unique || match.expireAfterSeconds!==desired.expireAfterSeconds
         || !!match.sparse || match.partialFilterExpression) errors.push(spec.name+':'+desired.name);
      }
    }
  }
  return {ready:errors.length===0,errors};
}
// Explicit, reviewed initialization only; not callable from public routes.
// No automatic startup migration, no deletes, no inserts, no other databases.
async function applyEmptyMigration(db,{approval,closed}={}){
  checkDatabase(db);
  if(approval!=='APPLY_TALKSERIES_SCHEMA_V1' || closed!==true) throw Error('Explicit approval and closed gates required');
  const plan=migrationPlan();
  const existing=await db.listCollections({},{nameOnly:true}).toArray();
  const names=existing.map(x=>x.name).sort();
  if(!isDeepStrictEqual(names,plan.collections.map(x=>x.name).sort())) throw Error('Unexpected collection inventory; abort');
  for(const x of plan.collections) if(await db.collection(x.name).countDocuments({},{limit:1})) throw Error('Nonempty collection; abort');
  // Only this namespace, all collections empty. Rerun after interruption is safe
  // while still empty; verify every final setting before enabling API.
  for(const x of plan.collections){
    if(x.validator) await db.command({collMod:x.name,validator:x.validator,validationAction:'error',validationLevel:'strict'});
    if(x.indexes.length) await db.collection(x.name).createIndexes(x.indexes);
  }
  const result=await verifySchema(db);
  if(!result.ready) throw Error('Schema verification incomplete: '+result.errors.join(','));
  return result;
}
module.exports={verifySchema,applyEmptyMigration};
