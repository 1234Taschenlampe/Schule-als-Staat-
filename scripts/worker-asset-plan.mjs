import {createHash} from "node:crypto";

export const workerDigest=source=>createHash("sha256").update(source).digest("hex");

function objectSegment(source,name){
 const prefix="const "+name+"=",start=source.indexOf(prefix);
 const lineEnd=source.indexOf("\n",start);
 if(start<0||lineEnd<0||source.indexOf(prefix,start+1)>=0||source[lineEnd-1]!==";")throw Error("Unsupported Worker layout: "+name);
 const from=start+prefix.length,to=lineEnd-1,raw=JSON.parse(source.slice(from,to));
 if(!raw||Array.isArray(raw)||typeof raw!=="object")throw Error("Invalid Worker manifest: "+name);
 return {from,to,raw};
}

// Explicitly approved files only. In particular, never infer authority to overwrite
// assets maintained outside this repository or change endpoint configuration.
export function planAssetSync(source,{expectedSha,bundle,paths}){
 if(!/^[a-f0-9]{64}$/.test(expectedSha||"")||workerDigest(source)!==expectedSha)
  throw Error("The live Worker no longer matches the approved version.");
 if(!source.includes("path==='/rng-floorplan.pdf'")||!source.includes("overlordHandle("))
  throw Error("Required Worker routing is missing.");
 const assets=objectSegment(source,"ASSETS"),types=objectSegment(source,"TYPES");
 if(assets.raw["/config.js"]!==bundle["/config.js"])throw Error("Public configuration is out of sync.");
 if(!Array.isArray(paths)||!paths.length||new Set(paths).size!==paths.length)throw Error("Specify a nonempty, deduplicated path list.");
 const output={...assets.raw},media={...types.raw};
 const changed=[];
 for(const path of paths){
  if(path==="/config.js"||!/^\/[A-Za-z0-9_-]+\.(?:html|css|js)$/.test(path)||
     !Object.hasOwn(bundle,path)||typeof bundle[path]!=="string")throw Error("Asset is outside the release allowlist: "+path);
  if(output[path]===bundle[path])continue;
  output[path]=bundle[path];
  media[path]={"html":"text/html","css":"text/css","js":"application/javascript"}[path.split(".").at(-1)]+"; charset=utf-8";
  changed.push(path);
 }
 if(!changed.length)return {source,changed};
 let next=source.slice(0,types.from)+JSON.stringify(media)+source.slice(types.to);
 next=next.slice(0,assets.from)+JSON.stringify(output)+next.slice(assets.to);
 return {source:next,changed};
}
