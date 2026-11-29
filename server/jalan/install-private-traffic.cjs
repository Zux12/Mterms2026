'use strict';
const {createHash} = require('node:crypto');
const {mkdtemp, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');

// Only the three pinned runtime files enter the Heroku slug. GitHub Pages,
// source checkouts and the public directory do not contain these files.
const revision = 'f9f93f341c6abf17224dbbfa4e8599efd5df7f8b';
const hashes = {
  "flow.js": "acde25cc701044d156f4a06e89a65b881f09d7d4a2ee06a255e79432805b647c",
  "eta.js": "1d00ec155dc3c949be0b76bf69b24a19fdba02f6a9647d33cdaa286dd6f9e8f5",
  "index.js": "5b2fe3829b672385828d4d40ecf1563ef149c0ed1df78aacf68a18aaf8ebb4ae"
};
const destination = path.join(__dirname, 'private-traffic');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function ready() {
 try {
  for (const [name, expected] of Object.entries(hashes)) {
   if (digest(await readFile(path.join(destination,name))) !== expected) return false;
  }
  return true;
 } catch { return false; }
}
async function install() {
 if (await ready()) return;
 const token = process.env.JALAN_PRIVATE_SOURCE_TOKEN;
 if (!token) throw Error('JALAN private traffic source access is required for this build.');
 const temp = await mkdtemp(path.join(__dirname,'.traffic-build-'));
 try {
  for (const [name, expected] of Object.entries(hashes)) {
   const url = 'https://api.github.com/repos/Zux12/jalan-private-services/contents/traffic/' + name + '?ref=' + revision;
   const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000),headers:{
    Authorization:'Bearer '+token,Accept:'application/vnd.github.raw+json','X-GitHub-Api-Version':'2022-11-28'
   }});
   if (!response.ok) throw Error('Private traffic download failed (HTTP '+response.status+').');
   const bytes = Buffer.from(await response.arrayBuffer());
   if (digest(bytes) !== expected) throw Error('Private traffic source integrity check failed.');
   await writeFile(path.join(temp,name),bytes);
  }
  // Heroku builds use an isolated source tree. Only replace the package
  // after verifying every file. A failed build never creates a release.
  await rm(destination,{recursive:true,force:true});
  await rename(temp,destination);
 } finally { await rm(temp,{recursive:true,force:true}); }
}
install().catch(error=>{console.error(error.message);process.exitCode=1;});
