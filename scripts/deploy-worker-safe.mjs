/**
 * Safe Cloudflare asset synchronization: preserves the live Worker runtime,
 * PDF proxy, API gateway, settings and bindings. Requires existing Worker.
 */
import {readFileSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {planAssetSync,workerDigest} from "./worker-asset-plan.mjs";
const script="schule-als-staat";
const accountId=process.env.CLOUDFLARE_ACCOUNT_ID||"";
const token=process.env.CLOUDFLARE_API_TOKEN||"";
const expectedSha=process.env.CLOUDFLARE_EXPECTED_WORKER_SHA256;
const approved=(process.env.CLOUDFLARE_DEPLOY_PATHS||"").split(",").map(x=>x.trim()).filter(Boolean);
const backupPath=process.env.CLOUDFLARE_LOCAL_BACKUP_PATH;
if(!/^[0-9a-f]{32}$/.test(accountId)||!token||!expectedSha||!approved.length||!backupPath)
 throw Error("Missing credentials, expected Worker hash, approved paths or local backup path.");
const names=[
 "index.html","datenschutz.html","nutzungsregeln.html","styles.css","features.css","tutorial.css","brand-emblem.css",
 "public-visa.css","shop-plan.css","portal-extras.css","flag-voting.css","flag-voting.js","app.js","sale-retry.js","bug-reports.js","nfc-payment.js","visa-vorort.html","visa-vorort.js","visa-vorort.css","features.js",
 "physical-card-shop.css","physical-card-shop.js",
 "roles.js","attendance.js","tutorial.js","config.js","admin-mfa.js","sas-recovery.html","sas-recovery.js","sas-recovery.css","work-hours.js",
 "shop-management.js","admin-credit.js","public-visa.js","shop-plan.js",
 "mobile-ui.css","portal-extras.js"
];
const bundle=Object.fromEntries(names.map(n=>["/"+n,readFileSync(resolve(process.cwd(),n),"utf8")]));
const endpoint="https://api.cloudflare.com/client/v4/accounts/"+accountId+"/workers/scripts/"+script+"/content";
async function cloudflare(path,method="GET",body){
 const res=await fetch(endpoint+path,{method,headers:{Authorization:"Bearer "+token},body,signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error("Cloudflare "+method+" returned HTTP "+res.status);
 if(method==="GET")return res.text();
 const data=await res.json();if(!data.success)throw Error("Cloudflare rejected deployment");
 return data;
}
const before=await cloudflare("/v2");
const next=planAssetSync(before,{expectedSha,bundle,paths:approved});
if(!next.changed.length){console.log("Selected assets already match.");process.exit(0);}
writeFileSync(backupPath,before,{mode:0o600,flag:"wx"});
if(await cloudflare("/v2")!==before)throw Error("Another change was deployed after preflight. Run the review again.");
const body=new FormData();
body.append("metadata",new Blob([JSON.stringify({body_part:"worker.js"})],{type:"application/json"}));
body.append("worker.js",new Blob([next.source],{type:"application/javascript"}),"worker.js");
await cloudflare("","PUT",body);
const remote=await cloudflare("/v2");
if(remote!==next.source)throw Error("Worker read-back differs; check for a concurrent release before rollback.");
console.log("Worker",workerDigest(remote),"verified",next.changed.join(", "));
