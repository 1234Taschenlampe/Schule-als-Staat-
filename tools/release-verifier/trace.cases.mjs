import {checkTrace} from './check-trace.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const h=s=>createHash('sha256').update(s).digest('hex');
const render=(text,css='style')=>'const ASSETS='+JSON.stringify({'/index.html':text,'/other.css':css})+';\nconst TYPES={};\nserve();';
const base=render('old'),next=render('new');
const entry=['/index.html','cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4','11507a0e2f5e69d5dfa40a62a1bd7b6ee57e6bcd85c67c9b8431b36fff21c437'];
const commit='a'.repeat(40),version='11111111-2222-3333-4444-555555555555', deployed='99999999-2222-3333-4444-555555555555';
const baseSha='a486356f5d78b40e55c97601572d194f4002aecb282bf227189348cdef647c40',candidateSha='949f76a00f27e7eb659cf4d259f9eaecdd79df7a270e9e689056ff4eaf1f8ad0';
const scope=JSON.stringify([baseSha,candidateSha,[entry]]);
const approval={commit,version,baseSha,candidateSha,scope};
let n=0;
async function scenario(opts={}) {
 let reads=0;
 const io={
  async read(){reads++;return {main:commit,tested:commit,checkout:commit,source:base,
   active:[{version_id:version,percentage:100}],...(reads===opts.at?opts.drift:{})}},
 };
 const run=async()=>{
   const initial=await io.read(), before=await io.read();
   const trace=[initial,before,opts.transportError?null:{success:true,version_id:deployed},
      {...before,source:next,active:[{version_id:deployed,percentage:100}],...(opts.at===3?opts.drift:{})}];
   return checkTrace({...approval,...opts.override},opts.candidate??next,JSON.stringify(trace));
 };
 if(opts.ok)assert.equal(await run(),true);else await assert.rejects(run);
 n++;
}
await scenario({ok:true});
for(const override of [{scope:undefined},{scope:'[]'},{scope:'bad'},{scope:scope+' '},{baseSha:'0'.repeat(64)},{candidateSha:undefined},{version:''},{commit:''}])await scenario({override});
for(const candidate of [render('new','wrong'),next+'\n',next.replace('TYPES={}','TYPES={"x":1}')]){
 const x=h(candidate);
 await scenario({candidate,override:{candidateSha:x,scope:JSON.stringify([baseSha,x,[entry]])}});
}
for(const at of [1,2])for(const drift of [{main:'b'.repeat(40)},{tested:''},{checkout:''},{source:base+' '},{active:[]},{active:[{version_id:deployed,percentage:100}]},{active:[{version_id:version,percentage:90}]},{active:[{version_id:version,percentage:100},{version_id:deployed,percentage:0}]}])await scenario({at,drift});
await scenario({transportError:true});
for(const drift of [{source:base},{active:[]},{active:[{version_id:version,percentage:100}]}])await scenario({at:3,drift});
assert.equal(n,32);
console.log(n,'trace cases passed offline');
let extra=0;
for(const k of ['incomplete','split','upload-only','transport','false-receipt','array-id','no-postread','foreign-id','missing-receipt','no-id','reused-version']){
 const initial={main:commit,tested:commit,checkout:commit,source:base,active:[{version_id:version,percentage:100}]};
 const before={...initial};
 if(k==='incomplete') delete before.active;
 if(k==='split') before.active=[{},{}];
 const receipt={success:k!=='false-receipt',version_id:deployed};
 if(k==='no-id')delete receipt.version_id;
 if(k==='reused-version')receipt.version_id=version;
 if(k==='foreign-id')receipt.version_id='12345678-2222-3333-4444-555555555555';
 const after={...initial,source:next,active:[{percentage:100,version_id:k==='array-id'?[deployed]:k==='upload-only'?version:deployed}]};
 const trace=[initial,before,k==='transport'?{error:true}:k==='missing-receipt'?null:receipt,k==='no-postread'?null:after];
 assert.throws(()=>checkTrace(approval,next,JSON.stringify(trace)),undefined,k);
 extra++;
}
assert.equal(extra,11);
console.log(extra,'additional offline receipt cases passed');
