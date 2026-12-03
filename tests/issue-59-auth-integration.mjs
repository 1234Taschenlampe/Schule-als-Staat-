import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { boundedText } from '../staging/issue-59/functions/_shared/body.js';
import { bootDenoLogin } from './support/issue-59-deno-fixture.mjs';
import { localDbConfig, staged } from './support/issue-59-fixture.mjs';

const source = readFileSync(new URL('../staging/issue-59/functions/sas-login-short/index.ts',import.meta.url),'utf8');
const endpoint = stripTypeScriptTypes(source.replace(/^import .*;$/gm,''));
const realEdge = process.env.ISSUE59_REAL_EDGE === '1';
const short = 'SAS-123456';
const long = 'SAS-ABCDEFGHJK';
const email = 'abcdefghjk@accounts.schule-als-staat.invalid';

async function freePort(){
  const socket=createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  return port;
}

function createEndpoint({base,secret,db,trace}){
  let handler;
  async function service(sql,params){
    await db.query('begin');
    try{
      await db.query('set local role service_role');
      const result=await db.query(sql,params);
      await db.query('commit');
      return result.rows;
    }catch(error){await db.query('rollback');throw error;}
  }
  runInNewContext(endpoint,{
    Deno:{
      env:{get:key=>({SUPABASE_URL:base,SUPABASE_ANON_KEY:'local-fixture-anon',
        SUPABASE_SERVICE_ROLE_KEY:'local-fixture-adapter',SAS_LOGIN_QUOTA_HMAC_KEY:secret})[key]},
      serve:callback=>{handler=callback;},
    },
    createClient:()=>({
      rpc:async(name,args)=>{
        assert.equal(name,'sas_consume_login_quota');
        trace.push('quota');
        try{return {data:(await service('select public.sas_consume_login_quota($1) ok',[args.p_alias_key]))[0].ok};}
        catch(error){return {data:null,error};}
      },
      from:(table)=>{
        assert.equal(table,'school_roster_members');
        const filters=new Map();
        const query={
          select:(fields)=>{assert.equal(fields,'login_id');return query;},
          eq:(column,value)=>{filters.set(column,value);return query;},
          maybeSingle:async()=>{
            trace.push('roster');
            const field=filters.has('short_login_id')?'short_login_id':'login_id';
            assert.equal(filters.get('active'),true);
            try{return {data:(await service('select login_id from public.school_roster_members where '+field+'=$1 and active',[filters.get(field)]))[0]??null};}
            catch(error){return {data:null,error};}
          },
        };
        return query;
      },
    }),
    fetch:(url,options)=>{
      trace.push('auth');
      assert.equal(url,base+'/auth/v1/token?grant_type=password');
      return fetch(base+'/token?grant_type=password',{...options,signal:AbortSignal.timeout(4000)});
    },
    Request,Response,Headers,TextDecoder,TextEncoder,crypto,boundedText,
  });
  return async (alias,password)=>{
    trace.length=0;
    const response=await handler(new Request(base+'/functions/v1/sas-login-short',{
      method:'POST',body:JSON.stringify({login_id:alias,password}),
    }));
    return {status:response.status,retry:response.headers.get('Retry-After'),body:await response.json(),trace:[...trace]};
  };
}

test('Roth Vegas short login uses PostgreSQL quota and real Supabase Auth sessions'+(realEdge?' over Deno and PostgREST':''), {
  skip: process.env.ISSUE59_LOCAL_POSTGRES!=='1'||!process.env.ISSUE59_AUTH_BIN?
    'requires a disposable loopback DB and verified Supabase Auth binary':false,
  timeout:35000,
}, async()=>{
  const {Client}=await import('pg');
  const settings=localDbConfig();
  const db=new Client(settings);
  let server, exited, edge;
  try{
    await db.connect();
    assert.deepEqual((await db.query(`select current_database() db, current_user "user",
      to_regclass('auth.users') is null and to_regclass('public.school_roster_members') is null fresh`)).rows,
    [{db:'issue59_fixture',user:'issue59_fixture',fresh:true}]);
    await db.query(`
      create role anon; create role authenticated; create role service_role; create role postgres;
      create schema auth;
      create table public.school_roster_members(short_login_id text unique,login_id text unique,active boolean not null);
      insert into public.school_roster_members values ('SAS-123456','SAS-ABCDEFGHJK',true);
      revoke all on public.school_roster_members from public, anon, authenticated;
      grant select on public.school_roster_members to service_role;`);
    await db.query(staged('login-quota.sql'));
    const secret=randomBytes(32).toString('hex');
    const quotaSecret=randomBytes(32).toString('hex');
    const port=await freePort();
    const origin='http://127.0.0.1:'+port;
    const dbUrl='postgresql://'+settings.user+':'+settings.password+'@127.0.0.1:'+settings.port+'/'+settings.database+'?sslmode=disable&search_path=auth%2Cpublic';
    const bin=resolve(process.env.ISSUE59_AUTH_BIN);
    const env={
      PATH:process.env.PATH,API_EXTERNAL_URL:origin,PORT:String(port),GOTRUE_API_HOST:'127.0.0.1',
      GOTRUE_SITE_URL:origin,GOTRUE_DB_DRIVER:'postgres',DATABASE_URL:dbUrl,DB_NAMESPACE:'auth',
      GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:'authenticated',
      GOTRUE_JWT_ADMIN_ROLES:'service_role',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',
      GOTRUE_DISABLE_SIGNUP:'true',GOTRUE_MAILER_AUTOCONFIRM:'true',GOTRUE_LOG_LEVEL:'error',
    };
    execFileSync(bin,['migrate'],{cwd:dirname(bin),env,timeout:12000,stdio:['ignore','pipe','pipe']});
    server=spawn(bin,['serve'],{cwd:dirname(bin),stdio:['ignore','pipe','pipe'],env});
    exited=new Promise(resolve=>{server.once('error',resolve);server.once('close',resolve);});
    let errors='';
    server.stderr.on('data',s=>{if(errors.length<4000)errors+=s;});
    server.stdout.on('data',s=>{if(errors.length<9000)errors+=s;});
    let ready=false;
    for(let i=0;i<60;i++){
      if(server.exitCode!==null)break;
      const response=await fetch(origin+'/health',{signal:AbortSignal.timeout(300)}).catch(()=>null);
      if(response?.ok){ready=true;break;}
      await sleep(100);
    }
    assert.ok(ready,'Local Auth not ready: '+errors);
    const enc=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const tokenPart=enc({alg:'HS256',typ:'JWT'})+'.'+enc({role:'service_role',exp:Math.floor(Date.now()/1000)+60});
    const seedToken=tokenPart+'.'+createHmac('sha256',secret).update(tokenPart).digest('base64url');
    const password='Fixture-'+randomBytes(16).toString('hex');
    const seeded=await fetch(origin+'/admin/users',{method:'POST',headers:{
      'content-type':'application/json',authorization:'Bearer '+seedToken,
    },body:JSON.stringify({email,password,email_confirm:true}),signal:AbortSignal.timeout(4000)});
    assert.equal(seeded.status,200,'synthetic user could not be provisioned: '+JSON.stringify(await seeded.clone().json())+' '+errors);
    const id=(await seeded.json()).id;
    assert.ok(id);

    if(realEdge){
      assert.ok(process.env.ISSUE59_DENO_BIN && process.env.ISSUE59_POSTGREST_BIN && process.env.DENO_DIR);
      edge=await bootDenoLogin({db,settings,authOrigin:origin,jwtSecret:secret,serviceToken:seedToken,quotaSecret,trace:[]});
    }
    const login=edge?.login??createEndpoint({base:origin,secret:quotaSecret,db,trace:[]});
    let refresh;
    for(const alias of [short,long]){
      const valid=await login(alias,password);
      assert.equal(valid.status,200);
      assert.deepEqual(valid.trace,['quota','roster','auth']);
      assert.equal(typeof valid.body.refresh_token,'string');
      refresh=valid.body.refresh_token;
      const identity=await fetch(origin+'/user',{headers:{authorization:'Bearer '+valid.body.access_token},
        signal:AbortSignal.timeout(4000)});
      assert.equal(identity.status,200);
      assert.equal((await identity.json()).id,id);
    }
    const renewed=await fetch(origin+'/token?grant_type=refresh_token',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({refresh_token:refresh}),signal:AbortSignal.timeout(4000),
    });
    assert.equal(renewed.status,200);
    assert.equal((await renewed.json()).user.id,id);
    const denied=await login(short,'Fixture-incorrect');
    const unknown=await login('SAS-234567','Fixture-incorrect');
    assert.deepEqual(denied,unknown);
    assert.equal(denied.status,401);
    assert.deepEqual(denied.trace,['quota','roster','auth']);
    // Seed the rollover threshold rather than sending a stream of login attempts.
    const digest=createHmac('sha256',quotaSecret).update(short).digest('hex');
    await db.query("update sas_login_guard.quota set window_start=date_trunc('minute', clock_timestamp())+interval '1 minute'");
    await db.query('update sas_login_guard.alias_attempts set attempts=12 where alias_key=$1',[digest]);
    const blocked=await login(short,password);
    assert.equal(blocked.status,429);
    assert.equal(blocked.retry,'60');
    assert.deepEqual(blocked.trace,['quota']);
    const counts=await db.query('select alias_throttles::int hits from sas_login_guard.quota');
    assert.equal(counts.rows[0].hits,1);
    await db.query('revoke execute on function public.sas_consume_login_quota(text) from service_role');
    const unavailable=await login(short,password);
    assert.equal(unavailable.status,503);
    assert.deepEqual(unavailable.trace,['quota']);
  }finally{
    if(edge)await edge.close();
    if(server){if(server.exitCode===null)server.kill('SIGTERM');await exited;}
    await db.end();
  }
});
