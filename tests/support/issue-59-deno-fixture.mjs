import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

async function listen(server){
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 return server.address().port;
}
async function freePort(){
 const bind=createServer();
 const port=await listen(bind);
 await new Promise(done=>bind.close(done));
 return port;
}
async function waitHttp(url,child,predicate,tag,diagnostics){
 for(let attempt=0;attempt<60;attempt++){
  if(child.exitCode!==null)break;
  const result=await fetch(url,{signal:AbortSignal.timeout(400)}).catch(()=>null);
  if(result&&predicate(result.status))return;
  await sleep(100);
 }
 assert.fail(tag+' did not start: '+diagnostics());
}
const functionUrl=new URL('../../staging/issue-59/functions/sas-login-short/index.ts',import.meta.url);
export async function bootDenoLogin({db,settings,authOrigin,jwtSecret,serviceToken,quotaSecret,trace}){
 const processes=[];
 let gateway,work;
 function start(path,args,env){
  const child=spawn(resolve(path),args,{env,stdio:['ignore','ignore','pipe']});
  let stderr='',failed='';
  child.on('error',error=>{failed=error.message;});
  child.stderr.on('data',bytes=>{if(stderr.length<2500)stderr+=bytes;});
  const done=new Promise(r=>child.once('close',r));
  processes.push({child,done});
  return {child,diagnostics:()=>failed||stderr};
 }
 async function close(){
  if(gateway)await new Promise(done=>gateway.close(done));
  await Promise.all(processes.map(async ({child,done})=>{
   if(child.exitCode===null)child.kill('SIGTERM');
   await done;
  }));
  if(work)rmSync(work,{recursive:true,force:true});
 }
 try{
  const dbPassword=randomBytes(18).toString('hex');
  await db.query(`create role issue59_auth_rest noinherit login password '${dbPassword}';
    grant anon, service_role to issue59_auth_rest;`);
  const rest='http://127.0.0.1:'+(await freePort());
  const {child:postgrest,diagnostics:pgErrors}=start(process.env.ISSUE59_POSTGREST_BIN,[],{
   PATH:process.env.PATH, PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:new URL(rest).port,
   PGRST_DB_URI:'postgresql://issue59_auth_rest:'+dbPassword+'@127.0.0.1:'+settings.port+'/'+settings.database,
   PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_CONFIG:'false',PGRST_JWT_SECRET:jwtSecret,
   GHCRTS:'-N2',
  });
  await waitHttp(rest+'/',postgrest,code=>code===200,'PostgREST',pgErrors);
  gateway=createServer(async (req,res)=>{
   try{
    const url=new URL(req.url,'http://127.0.0.1');
    const path=url.pathname;
    const method=req.method;
    let target,label;
    if(method==='POST'&&path==='/rest/v1/rpc/sas_consume_login_quota'){
     target=rest+'/rpc/sas_consume_login_quota';label='quota';
    }else if(method==='GET'&&path==='/rest/v1/school_roster_members'){
     if([...url.searchParams.keys()].some(key=>!['select','short_login_id','login_id','active'].includes(key))){
      res.writeHead(400);res.end();return;
     }
     target=rest+'/school_roster_members'+url.search;label='roster';
    }else if(method==='POST'&&path==='/auth/v1/token'&&url.search==='?grant_type=password'){
     target=authOrigin+'/token'+url.search;label='auth';
    }else{
     res.writeHead(404);res.end();return;
    }
    trace.push(label);
    const headers={};
    for(const name of ['content-type','accept','authorization']){
     if(typeof req.headers[name]==='string')headers[name]=req.headers[name];
    }
    const chunks=[];
    if(method==='POST')for await(const chunk of req)chunks.push(chunk);
    const body=method==='POST'?Buffer.concat(chunks):undefined;
    if(body?.byteLength>4096){res.writeHead(413);res.end();return;}
    const response=await fetch(target,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(4000)});
    const type=response.headers.get('content-type')||'application/json';
    res.writeHead(response.status,{'content-type':type});
    res.end(await response.text());
   }catch{
    if(!res.headersSent)res.writeHead(503);
    res.end();
   }
  });
  const gatewayUrl='http://127.0.0.1:'+(await listen(gateway));
  const denoPort=await freePort();
  const denoUrl='http://127.0.0.1:'+denoPort;
  work=mkdtempSync(join(tmpdir(),'rv-auth-edge-'));
  const entry=join(work,'entry.ts');
  // Only replace hostname/port selection, not the handler or the Supabase SDK.
  writeFileSync(entry,`const bind = Deno.serve.bind(Deno);
Deno.serve = ((handler) => bind({hostname:"127.0.0.1",port:${denoPort}},handler)) as typeof Deno.serve;
await import(${JSON.stringify(functionUrl.href)});
`);
  const {child:deno,diagnostics:denoErrors}=start(process.env.ISSUE59_DENO_BIN,[
   'run','--no-config','--no-lock','--cached-only','--node-modules-dir=manual','--no-prompt',
   '--allow-net=127.0.0.1:'+denoPort+',127.0.0.1:'+new URL(gatewayUrl).port,
   '--allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,SAS_LOGIN_QUOTA_HMAC_KEY,NODE_ENV',
   entry,
  ],{PATH:process.env.PATH,DENO_DIR:process.env.DENO_DIR,SUPABASE_URL:gatewayUrl,
     SUPABASE_ANON_KEY:'local-fixture-anon',SUPABASE_SERVICE_ROLE_KEY:serviceToken,SAS_LOGIN_QUOTA_HMAC_KEY:quotaSecret});
  await waitHttp(denoUrl+'/',deno,code=>code===405,'Deno',denoErrors);
  return {close, mode:'Deno + Supabase SDK + PostgREST',login:async(alias,password)=>{
   trace.length=0;
   const response=await fetch(denoUrl+'/functions/v1/sas-login-short',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({login_id:alias,password}),
    signal:AbortSignal.timeout(6000),
   });
   return {status:response.status,retry:response.headers.get('Retry-After'),body:await response.json(),trace:[...trace]};
  }};
 }catch(error){await close();throw error;}
}
