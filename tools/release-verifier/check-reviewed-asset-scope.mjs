// Offline release review, not authority to deploy. Supply the manifest from
// trusted independent approval, never from unreviewed candidate code.
// Canonical UTF8 JSON: [baseSHA256,candidateSHA256,[[path,oldSHA256,newSHA256],...]]
// Existing text only; additions/removals, MIME changes and all runtime changes
// are intentionally denied even with a manifest. Requires digest gate separately.
import {createHash} from 'node:crypto';
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
function check(x){if(!x)throw Error('Release outside reviewed asset scope');}
export function checkAssetScope(base,candidate,manifestJSON){
  for(const s of [base,candidate,manifestJSON])check(typeof s==='string' && s.isWellFormed());
  const m=JSON.parse(manifestJSON);
  check(JSON.stringify(m)===manifestJSON && Array.isArray(m) && m.length===3);
  const [before,after,entries]=m;
  check(before===sha(base) && after===sha(candidate) && before!==after);
  check(Array.isArray(entries) && entries.length>0);
  function split(src){
    const marker='const ASSETS=', end=';\nconst TYPES=';
    const a=src.indexOf(marker), b=src.indexOf(end);
    check(a>=0 && a===src.lastIndexOf(marker) && b>a && b===src.lastIndexOf(end));
    const i=a+marker.length, raw=src.slice(i,b), assets=JSON.parse(raw);
    check(assets && Object.getPrototypeOf(assets)===Object.prototype && JSON.stringify(assets)===raw);
    return {assets,prefix:src.slice(0,i),suffix:src.slice(b)};
  }
  const old=split(base), next=split(candidate), replacements=new Map();
  for(const entry of entries){
    check(Array.isArray(entry) && entry.length===3);
    const [name,from,to]=entry;
    check(typeof name==='string' && /^\/[a-z0-9][a-z0-9_-]*\.(?:css|html|js)$/.test(name));
    check(name!=='/config.js' && !name.includes('visa') && !replacements.has(name));
    check(Object.hasOwn(old.assets,name) && Object.hasOwn(next.assets,name));
    const a=old.assets[name],b=next.assets[name];
    check(typeof a==='string' && typeof b==='string' && a.isWellFormed() && b.isWellFormed());
    check(a!==b && from===sha(a) && to===sha(b));
    replacements.set(name,b);
  }
  const rebuilt=old.prefix+JSON.stringify({...old.assets,...Object.fromEntries(replacements)})+old.suffix;
  check(rebuilt===candidate);
  return true;
}

