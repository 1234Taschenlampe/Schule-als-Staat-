import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
const sql=readFileSync(new URL('../staging/bug-reports/sql/001_bug_reports.sql',import.meta.url),'utf8');
const alice='00000000-0000-4000-8000-000000000001';
const bob='00000000-0000-4000-8000-000000000002';
const admin='00000000-0000-4000-8000-000000000003';
const valid=['Karte lädt nicht','Beschreibung mit ausreichend Zeichen','idcard','Ausweis öffnen','/#idcard','20261203-id-design-fallback',null];

test('bug reports isolate users, validate metadata, cap submissions and audit admin status',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema auth;
   create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create table public.profiles(id uuid primary key, role text not null);
   insert into public.profiles values ('${alice}','member'),('${bob}','cashier'),('${admin}','admin');`);
  await db.exec(sql);
  const as=async (role,uid='')=>{
   assert.ok(['anon','authenticated','service_role'].includes(role));
   await db.exec('reset role; set role '+role);
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
  };
  const submit=(data=valid)=>db.query('select public.submit_bug_report($1,$2,$3,$4,$5,$6,$7) id',data).then(r=>r.rows[0].id);
  const list=(limit=30)=>db.query('select * from public.admin_list_bug_reports($1)',[limit]).then(r=>r.rows);
  const change=(id,status,issue=null)=>db.query('select public.admin_update_bug_report_status($1,$2,$3)',[id,status,issue]);
  await as('anon');
  await assert.rejects(submit(),{code:'42501'});
  await as('service_role',admin);
  await assert.rejects(list(),{code:'42501'});
  await as('authenticated',alice);
  await assert.rejects(db.query('select * from rv_bug.report'),{code:'42501'});
  await assert.rejects(list(),{code:'42501'});
  for(const [index,value] of [[0,'x'],[1,'x'.repeat(3001)],[2,'Ausweis'],[3,'x'.repeat(2001)],[4,'/?pay=private-id'],[5,'x/y']]){
   const bad=[...valid];bad[index]=value;
   await assert.rejects(submit(bad),{code:'22023'});
  }
  const first=await submit();
  await submit();await submit();
  await assert.rejects(submit(),{code:'PT429'});
  await assert.rejects(change(first,'confirmed'),{code:'42501'});
  await as('authenticated',bob);
  await submit();
  await assert.rejects(list(),{code:'42501'});
  await as('authenticated',admin);
  await assert.rejects(list(101),{code:'22023'});
  const rows=await list();
  assert.equal(rows.length,4);
  assert.ok(rows.every(r=>r.status==='new'&&!Object.hasOwn(r,'reporter_id')));
  const head=(await db.query('select id,created_at::text from public.admin_list_bug_reports(1)')).rows[0];
  const after=(await db.query('select id from public.admin_list_bug_reports(100,$1,$2)',[head.created_at,head.id])).rows;
  assert.equal(after.length,3);assert.ok(after.every(r=>r.id!==head.id));
  await assert.rejects(change(first,'new',42),{code:'22023'});
  await change(first,'reviewing');
  await change(first,'confirmed',42);
  await change(first,'in_progress');
  await change(first,'in_progress');
  const updated=(await list()).find(r=>r.id===first);
  assert.equal(updated.status,'in_progress');assert.equal(updated.github_issue,42);
  await assert.rejects(db.query('select * from rv_bug.history'),{code:'42501'});
  await db.exec('reset role');
  const history=await db.query('select new_status,changed_by from rv_bug.history where report_id=$1 order by changed_at',[first]);
  assert.deepEqual(history.rows,[{new_status:'reviewing',changed_by:admin},{new_status:'confirmed',changed_by:admin},{new_status:'in_progress',changed_by:admin}]);
  await db.query('delete from public.profiles where id=$1',[alice]);
  assert.equal((await db.query('select reporter_id from rv_bug.report where id=$1',[first])).rows[0].reporter_id,null);
 }finally{await db.close();}
});

test('screenshot pixels are bounded, atomic, private and expire independently of reports',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema auth;
   create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create table public.profiles(id uuid primary key, role text not null);
   insert into public.profiles values ('${alice}','member'),('${bob}','cashier'),('${admin}','admin');`);
  await db.exec(sql);
  await db.exec(readFileSync(new URL('../staging/bug-reports/sql/002_report_pixels.sql',import.meta.url),'utf8'));
  const act=async (role,uid='')=>{
   await db.exec('reset role; set role '+role);
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
  };
  const submit=(w,h,data)=>db.query('select public.submit_bug_report_with_pixels($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) id',[...valid,w,h,data]).then(r=>r.rows[0].id);
  const read=id=>db.query('select * from public.admin_get_bug_report_pixels($1)',[id]).then(r=>r.rows);
  await act('anon');
  await assert.rejects(submit(1,1,'/wAA'),{code:'42501'});
  await act('authenticated',alice);
  await assert.rejects(submit(481,1,'/wAA'),{code:'22023'});
  await assert.rejects(submit(1,1,'/wAAAAAA'),{code:'22023'});
  await assert.rejects(submit(1,1,'/w=='),{code:'22023'});
  const id=await submit(1,1,'/wAA');
  await assert.rejects(read(id),{code:'42501'});
  await assert.rejects(db.query('select * from rv_bug.report_pixels'),{code:'42501'});
  await act('authenticated',bob);
  await assert.rejects(read(id),{code:'42501'});
  await act('service_role',admin);
  await assert.rejects(read(id),{code:'42501'});
  await act('authenticated',admin);
  assert.deepEqual(await read(id),[{width:1,height:1,rgb:'/wAA'}]);
  const list=(await db.query('select * from public.admin_list_bug_reports()')).rows;
  assert.equal(list.length,1,'invalid images roll back their reports');
  assert.equal(Object.hasOwn(list[0],'rgb'),false);
  await assert.rejects(db.query('select rv_bug.purge_report_pixels()'),{code:'42501'});
  await db.exec("reset role; update rv_bug.report_pixels set expires_at=now()-interval '1 minute'");
  await act('authenticated',admin);
  assert.deepEqual(await read(id),[]);
  await db.exec('reset role');
  assert.equal(Number((await db.query('select rv_bug.purge_report_pixels() removed')).rows[0].removed),1);
  assert.equal(Number((await db.query('select count(*) n from rv_bug.report')).rows[0].n),1);
 }finally{await db.close();}
});
