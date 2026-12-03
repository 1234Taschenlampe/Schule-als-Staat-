/**
 * Exercise the built Worker with normal public requests. Runs on loopback only;
 * never calls Supabase, Cloudflare or external services.
 * node scripts/build-worker.mjs && node scripts/smoke-worker-local.mjs
 */
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";

const publicPaths=[
 ["/","text/html"],
 ["/styles.css","text/css"],
 ["/app.js","application/javascript"],
 ["/features.js","application/javascript"],
 ["/mobile-ui.css","text/css"],
 ["/brand-emblem.css","text/css"],
 ["/assets/flags/entwurf-06.webp","image/webp"],
 ["/nutzungsregeln.html","text/html"],
];
const total=3000,parallel=24;
let listener;
runInNewContext(readFileSync(new URL("../dist/schule-als-staat-worker.js",import.meta.url),"utf8"),{
 Request,Response,Headers,URL,Uint8Array,atob,console,
 fetch(){throw new Error("Network egress is disabled in this smoke check.");},
 addEventListener(type,fn){assert.equal(type,"fetch");listener=fn;},
});
assert.equal(typeof listener,"function");
let port;
const server=createServer(async (req,res)=>{
 try{
  let result;
  listener({request:new Request("http://127.0.0.1:"+port+req.url,{method:req.method}),respondWith(value){result=value;}});
  const outgoing=await result;
  res.writeHead(outgoing.status,Object.fromEntries(outgoing.headers));
  res.end(Buffer.from(await outgoing.arrayBuffer()));
 }catch{res.writeHead(500).end();}
});
await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
port=server.address().port;
let next=0;
const times=[],begin=performance.now();
try{
 const results=await Promise.allSettled(Array.from({length:parallel},async()=>{
  for(let i=next++;i<total;i=next++){
   const [path,type]=publicPaths[i%publicPaths.length];
   const method=i%9===0?"HEAD":"GET";
   const start=performance.now();
   const response=await fetch("http://127.0.0.1:"+port+path,{method,signal:AbortSignal.timeout(6000)});
   assert.equal(response.status,200,path);
   assert.ok(response.headers.get("content-type")?.startsWith(type),path);
   assert.equal(response.headers.get("x-content-type-options"),"nosniff");
   if(path==="/"){
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.match(response.headers.get("content-security-policy"),/frame-ancestors 'none'/);
   }
   const data=await response.arrayBuffer();
   assert.equal(data.byteLength>0,method==="GET",path);
   times.push(performance.now()-start);
  }
 }));
 for(const r of results)if(r.status==="rejected")throw r.reason;
 assert.equal(times.length,total);
 times.sort((a,b)=>a-b);
 console.log(JSON.stringify({profile:"local public GET/HEAD; no egress or database",requests:total,parallel,elapsedMs:Math.round(performance.now()-begin),p95Ms:+times[Math.ceil(total*.95)-1].toFixed(1),errors:0}));
}finally{
 await new Promise(resolve=>server.close(resolve));
}
