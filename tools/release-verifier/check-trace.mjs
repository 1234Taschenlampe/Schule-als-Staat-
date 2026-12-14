import {createHash} from "node:crypto";
function verifyDigest(value, expected) {
 if(!/^[a-f0-9]{64}$/.test(expected ?? "") || createHash("sha256").update(value).digest("hex") !== expected)
  throw Error("Worker differs from approved release; abort");
}
import {checkAssetScope} from './check-reviewed-asset-scope.mjs';
// Offline evidence consistency only; never authorizes or performs a deployment.
// Independent review must authenticate all inputs and bind the exact commit.
// Trace is JSON [initial, finalBefore, normalizedReceipt, after]. No I/O callbacks.
export function checkTrace(approval,candidate,traceJSON) {
 if(typeof traceJSON!=='string') throw Error('Expected recorded evidence');
 const trace=JSON.parse(traceJSON);
 if(!Array.isArray(trace)||trace.length!==4) throw Error('Incomplete evidence');
 const [initial,before,receipt,afterState]=trace;
 const {commit,version,baseSha,candidateSha,scope}=approval;
 if(typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit)||
    typeof version!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version))
    throw Error('Missing reviewed release provenance');
 const check=(snap,expected,after=false,activated=null)=>{

   if(snap.main!==commit || snap.tested!==commit || snap.checkout!==commit ||
     !Array.isArray(snap.active)||snap.active.length!==1||typeof snap.active[0]?.version_id!=="string"||(after&&snap.active[0].version_id!==activated)||snap.active[0].percentage!==100||
     (!after && snap.active[0].version_id!==version) ||
     (after && (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(snap.active[0].version_id)||snap.active[0].version_id===version)))
      throw Error('Release provenance or active version drift');
   if(typeof snap.source!=='string') throw Error('Missing source');
   verifyDigest(snap.source,expected);
   return snap.source;
 };
 if(typeof candidate!=='string'||typeof scope!=='string')throw Error('Missing reviewed source or scope');
 verifyDigest(candidate,candidateSha);
 const current=check(initial,baseSha);
 checkAssetScope(current,candidate,scope);
 const final=check(before,baseSha);
 if(final!==current) throw Error('Live source changed');
 if(receipt?.success!==true || typeof receipt.version_id!=='string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(receipt.version_id) ||
    receipt.version_id===version)throw Error('Unconfirmed activation; reconcile before intervening');
 check(afterState,candidateSha,true,receipt.version_id);
 return true;
}

