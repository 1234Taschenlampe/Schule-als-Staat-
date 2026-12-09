import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {localDbConfig} from './support/issue-59-fixture.mjs';

const A='00000000-0000-4000-8000-000000000001';
const B='00000000-0000-4000-8000-000000000002';
const ADMIN='00000000-0000-4000-8000-000000000003';
const R='00000000-0000-4000-8000-000000000004';
const schema=readFileSync(new URL('../supabase/schema.sql',import.meta.url),'utf8');
const migration=readFileSync(new URL('../staging/acceptance-20261209/sql/wallet-spending-lock.sql',import.meta.url),'utf8');
function source(name){
  const start=schema.indexOf('create or replace function public.'+name+'(');
  const end=schema.indexOf('\n$$;',start);
  assert.ok(start>=0&&end>start,'missing original function '+name);
  return schema.slice(start,end+4);
}
async function setup(db){
  await db.query("create role anon; create role authenticated; create role service_role; create schema auth; create schema sas_private;");
  await db.query(`create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$
    select jsonb_build_object('aal',current_setting('request.jwt.claim.aal',true)) $$;
    create table public.profiles(id uuid primary key,role text not null);
    create table public.wallets(user_id uuid primary key,balance_cents bigint not null check(balance_cents>=0),updated_at timestamptz not null default now());
    create table public.payment_requests(id uuid primary key,cashier_id uuid not null,amount_cents integer not null check(amount_cents>0),note text,status text not null default 'pending',paid_by uuid,expires_at timestamptz,paid_at timestamptz);
    create table public.wallet_ledger(id uuid primary key default gen_random_uuid(),kind text,payer_id uuid,payee_id uuid,amount_cents bigint,request_id uuid unique,note text);
    revoke all on public.wallets from public,anon,authenticated;
    insert into public.profiles values ('${A}','member'),('${B}','member'),('${ADMIN}','admin');
    insert into public.wallets(user_id,balance_cents) values ('${A}',100),('${B}',100),('${ADMIN}',0);
    insert into public.payment_requests(id,cashier_id,amount_cents,note,expires_at) values ('${R}','${B}',80,'Synthetic invoice',now()+interval '1 hour');`);
  await db.query(source('settle_payment_request'));
  await db.query(source('issue_credits'));
  await db.query('revoke all on function public.settle_payment_request(uuid),public.issue_credits(uuid,integer,text) from public,anon; grant execute on function public.settle_payment_request(uuid),public.issue_credits(uuid,integer,text) to authenticated;');
  await db.query(migration);
}
async function as(db,id,aal='aal1'){
  await db.query('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false)",[id,aal]);
  await db.query('set role authenticated');
}
const call=(db,q,args=[])=>db.query(q,args);
const pay=db=>call(db,'select public.settle_payment_request($1) receipt',[R]);
const lock=db=>call(db,'select public.sas_lock_my_wallet() locked');
const status=db=>call(db,'select public.sas_my_wallet_locked() locked');
const adminLock=(db,id,locked)=>call(db,'select public.sas_admin_set_wallet_lock($1,$2) locked',[id,locked]);
test('wallet cannot go negative; self-lock blocks existing payment; recovery requires admin MFA; audit and parameter binding',async()=>{
  const db=new PGlite();
  // PGlite exec is required for multi-statement setup; query for bound parameters.
  const runner={query:(sql,args)=>args===undefined&&/;\s*\S/.test(sql)?db.exec(sql):db.query(sql,args??[])};
  try{
    await setup(runner);
    await db.query('set role anon');
    await assert.rejects(lock(db),{code:'42501'});
    await as(db,A);
    assert.equal((await status(db)).rows[0].locked,false);
    await assert.rejects(db.query('update public.wallets set balance_cents=0 where user_id=$1',[B]),{code:'42501'});
    await assert.rejects(adminLock(db,B,true),{code:'42501'});
    assert.equal((await lock(db)).rows[0].locked,true);
    assert.equal((await lock(db)).rows[0].locked,true);
    await assert.rejects(pay(db),{code:'42501'});
    await assert.rejects(adminLock(db,A,false),{code:'42501'});
    await as(db,B);
    assert.equal((await status(db)).rows[0].locked,false);
    await as(db,ADMIN);
    await assert.rejects(adminLock(db,A,false),{code:'42501'});
    const note="O'Connor ; -- synthetic note";
    await call(db,'select public.issue_credits($1,$2,$3)',[A,10,note]);
    await as(db,ADMIN,'aal2');
    assert.equal((await adminLock(db,A,false)).rows[0].locked,false);
    await as(db,A);
    assert.equal((await status(db)).rows[0].locked,false);
    assert.equal((await pay(db)).rows[0].receipt.status,'paid');
    await assert.rejects(call(db,'select public.settle_payment_request($1)',["not-a-uuid' ; --"]),{code:'22P02'});
    await db.query('reset role');
    await assert.rejects(db.query('update public.wallets set balance_cents=-1 where user_id=$1',[A]),{code:'23514'});
    const rows=(await db.query('select user_id,balance_cents from public.wallets order by user_id')).rows;
    assert.deepEqual(rows.map(x=>Number(x.balance_cents)),[30,180,0]);
    const events=(await db.query('select user_id,actor_id,locked from sas_private.wallet_spending_lock_events order by id')).rows;
    assert.deepEqual(events,[{user_id:A,actor_id:A,locked:true},{user_id:A,actor_id:ADMIN,locked:false}]);
    assert.equal((await db.query("select note from public.wallet_ledger where kind='credit'")).rows[0].note,note);
    assert.equal((await db.query('select count(*)::int as n from public.wallet_ledger')).rows[0].n,2);
  }finally{await db.close();}
});

test('two PostgreSQL connections: a committed loss lock rejects a waiting payment', {
  skip: process.env.ISSUE59_LOCAL_POSTGRES!=='1'?'requires disposable loopback PostgreSQL':false, timeout:15000
},async()=>{
  const {Client}=await import('pg');
  const a=new Client(localDbConfig()),b=new Client(localDbConfig());
  try{
    await Promise.all([a.connect(),b.connect()]);
    const fresh=await a.query("select current_database() db,to_regclass('public.wallets') is null fresh");
    assert.deepEqual(fresh.rows,[{db:'issue59_fixture',fresh:true}]);
    await setup(a);
    await as(a,A);await as(b,A);
    await a.query('begin');
    await lock(a);
    const pending=pay(b).then(result=>({result}),error=>({error}));
    let waited=false;
    try{
      for(let i=0;i<80;i++){
        const blockers=await a.query('select pg_blocking_pids($1) as pids',[b.processID]);
        if(blockers.rows[0].pids.includes(a.processID)){waited=true;break;}
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    }finally{await a.query('commit');}
    const outcome=await pending;
    assert.ok(waited,'payment must wait for the in-flight wallet lock');
    assert.equal(outcome.error?.code,'42501');
    await a.query('reset role');
    assert.equal(Number((await a.query('select balance_cents from public.wallets where user_id=$1',[A])).rows[0].balance_cents),100);
    assert.equal((await a.query('select count(*)::int n from public.wallet_ledger')).rows[0].n,0);
  }finally{await Promise.allSettled([a.end(),b.end()]);}
});
