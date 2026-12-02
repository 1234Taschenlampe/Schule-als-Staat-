import test from "node:test";
import assert from "node:assert/strict";
import {planAssetSync,workerDigest} from "../scripts/worker-asset-plan.mjs";
const untouched="function overlordHandle(){}\nif(path==='/rng-floorplan.pdf'){}\n";
const source='const ASSETS={"/index.html":"old","/config.js":"cfg","/visa-vorort.js":"live"};\nconst TYPES={"/index.html":"text/html","/visa-vorort.js":"application/javascript"};\n'+untouched;
const expectedSha=workerDigest(source);
const bundle={"/index.html":"Roth Vegas","/config.js":"cfg","/app.js":"new","/visa-vorort.js":"unreviewed"};
test("release changes only approved assets, preserving production-only assets and handler",()=>{
 const next=planAssetSync(source,{expectedSha,bundle,paths:["/index.html","/app.js"]});
 assert.deepEqual(next.changed,["/index.html","/app.js"]);
 assert.ok(next.source.endsWith(untouched));
 assert.match(next.source,/"\/visa-vorort\.js":"live"/);
 assert.doesNotMatch(next.source,/unreviewed/);
 assert.match(next.source,/"\/app\.js":"application\/javascript; charset=utf-8"/);
});
test("release refuses stale version, altered configuration and out of scope assets",()=>{
 assert.throws(()=>planAssetSync(source,{expectedSha:"0".repeat(64),bundle,paths:["/index.html"]}),/approved version/);
 assert.throws(()=>planAssetSync(source,{expectedSha,bundle:{...bundle,"/config.js":"other"},paths:["/index.html"]}),/out of sync/);
 assert.throws(()=>planAssetSync(source,{expectedSha,bundle,paths:["/config.js"]}),/outside/);
 assert.throws(()=>planAssetSync(source,{expectedSha,bundle,paths:["/app.js","/app.js"]}),/deduplicated/);
});
