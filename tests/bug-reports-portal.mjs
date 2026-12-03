import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {PGlite} from '@electric-sql/pglite';
const root=new URL('../',import.meta.url);
const fixtureSource=readFileSync(new URL('staging/bug-reports/sql/001_bug_reports.sql',root),'utf8');

test('staged portal exposes reporting only when enabled and database restricts triage',async()=>{
 const scratch=mkdtempSync(join(tmpdir(),'rv-bug-overlay-'));
 const db=new PGlite();
 let browser,server;
 try{
  for(const name of ['app.js','index.html'])cpSync(new URL(name,root),join(scratch,name));
  const patch=new URL('staging/bug-reports/client/portal.patch',root).pathname;
  const applied=spawnSync('git',['apply',patch],{cwd:scratch,encoding:'utf8'});
  assert.equal(applied.status,0,applied.stderr);
  const inactive=readFileSync(join(scratch,'index.html'),'utf8');
  assert.match(inactive,/data-bug-reports-pilot="false"/);
  const active=inactive.replace('data-bug-reports-pilot="false"','data-bug-reports-pilot="true"')
   .replace('data-app-version="0a5f3af-bug-report-preview"','data-app-version="synthetic-build"');
  writeFileSync(join(scratch,'active.html'),active);
  const user='00000000-0000-4000-8000-000000000001',admin='00000000-0000-4000-8000-000000000002';
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table public.profiles(id uuid primary key, role text);
    insert into public.profiles values ('${user}','member'),('${admin}','admin');`);
  await db.exec(fixtureSource);
  await db.exec(readFileSync(new URL("staging/bug-reports/sql/002_report_pixels.sql",root),"utf8"));
  const module=readFileSync(new URL('staging/bug-reports/client/bug-reports.js',root),'utf8');
  server=createServer((request,response)=>{
   const path=new URL(request.url,'http://127.0.0.1').pathname;
   if(path==='/active'||path==='/inactive'){
    response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    return response.end(path==='/active'?active:inactive);
   }
   if(path==='/bug-reports.js'){response.writeHead(200,{'content-type':'text/javascript'});return response.end(module);}
   if(path==='/app.js'){response.writeHead(200,{'content-type':'text/javascript'});return response.end(readFileSync(join(scratch,'app.js')));}
   if(/^\/[a-z][a-z.-]+\.css$/.test(path)){
    try{const css=readFileSync(new URL(path.slice(1),root));response.writeHead(200,{'content-type':'text/css'});return response.end(css);}catch{}
   }
   if(path.endsWith('.js')){response.writeHead(200,{'content-type':'text/javascript'});return response.end('');}
   response.writeHead(404);response.end();
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined,args:['--no-sandbox']});
  async function session(id,role){
   const context=await browser.newContext({viewport:{width:390,height:860},isMobile:true,hasTouch:true});
   const page=await context.newPage();
   page.setDefaultTimeout(6000);
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   const calls=[];
   await page.exposeFunction('bugFixtureRpc',async(name,args)=>{
    const queries={
     submit_bug_report:['select public.submit_bug_report($1,$2,$3,$4,$5,$6,$7) id',['p_title','p_description','p_area','p_steps','p_page_path','p_app_version','p_error_id']],
     submit_bug_report_with_pixels:['select public.submit_bug_report_with_pixels($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) id',['p_title','p_description','p_area','p_steps','p_page_path','p_app_version','p_error_id','p_width','p_height','p_rgb']],
     admin_get_bug_report_pixels:['select * from public.admin_get_bug_report_pixels($1)',['p_report_id']],
     admin_list_bug_reports:['select * from public.admin_list_bug_reports($1,$2,$3)',['p_limit','p_before','p_before_id']],
    };
    assert.ok(Object.hasOwn(queries,name));calls.push({name,args});
    await db.exec('begin; set local role authenticated;');
    try{
     await db.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);
     const [sql,argspec]=queries[name];
     const result=await db.query(sql,argspec.map(key=>args[key]??null));
     await db.exec('commit');
     return {data:name.startsWith('submit_bug_report')?result.rows[0].id:JSON.parse(JSON.stringify(result.rows)),error:null};
    }catch(error){await db.exec('rollback');return {error:{code:error.code},data:null};}
   });
   await page.addInitScript(({id,role})=>{
    window.NV_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:'test-fixture'};
    const identity={id,email:'fixture@example.test',app_metadata:{}};
    function query(table){
     const q={select(){return q},eq(){return q},order(){return q},limit(){return q},
      single(){return Promise.resolve({data:table==='profiles'?{id,display_name:'Testkonto',role}:{balance_cents:0}})},
      then(resolve,reject){return Promise.resolve({data:[],error:null}).then(resolve,reject)}};
     return q;
    }
    const auth={getSession:async()=>({data:{session:{user:identity,access_token:'test'}}}),
      onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}}};
    const api={auth,from:query,rpc:async(name,args)=>{
     if(['submit_bug_report','submit_bug_report_with_pixels','admin_list_bug_reports','admin_get_bug_report_pixels'].includes(name))return window.bugFixtureRpc(name,args);
     return {data:name==='my_school_roles'?{operator:false,jobs:[]}:[],error:null};
    }};
    window.supabase={createClient:()=>api};
   },{id,role});
   return {page,context,calls};
  }
  const member=await session(user,'member');
  await member.page.goto(origin+'/inactive');
  await member.page.locator('.bottom-nav').waitFor();
  assert.equal(await member.page.locator('[data-nav="bugreport"]').count(),0);
  await member.page.goto(origin+'/active?untrusted=must-not-be-saved');
  await member.page.locator('.bottom-nav [data-nav="apps"]').click();
  await member.page.locator('#main-content [data-nav="bugreport"]').click();
  await member.page.locator('#sas-bug-reports details').nth(0).locator('summary').click();
  await member.page.locator('#sas-bug-reports [name=title]').fill('Karte bleibt leer');
  await member.page.locator('#sas-bug-reports [name=description]').fill('Das ist eine synthetische Fehlermeldung.');
  const imageBase64=await member.page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=c.height=2;
   const ctx=c.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,2,2);
   return c.toDataURL('image/png').split(',')[1];
  });
  await member.page.locator('[name=screenshot]').setInputFiles({
   name:'fixture.png', mimeType:'image/png', buffer:Buffer.from(imageBase64,'base64')
  });
  await member.page.getByRole('img',{name:'Vorschau des ausgewählten Screenshots'}).waitFor();
  await member.page.getByRole('checkbox',{name:/Ich habe Namen/}).check();
  await member.page.getByRole('button',{name:'Meldung senden'}).click();
  await member.page.getByText('Meldung eingegangen.',{exact:false}).waitFor();
  assert.equal(member.calls.length,1);
  assert.doesNotMatch(JSON.stringify(member.calls[0]),/must-not-be-saved/);
  assert.equal(member.calls[0].name,'submit_bug_report_with_pixels');
  assert.equal(member.calls[0].args.p_app_version,'synthetic-build');
  assert.doesNotMatch(JSON.stringify(member.calls[0]),/fixture[.]png/);
  assert.equal(await member.page.locator('#sas-bug-reports details').count(),1);
  await member.context.close();
  const staff=await session(admin,'admin');
  await staff.page.goto(origin+'/active');
  await staff.page.locator('.bottom-nav [data-nav="apps"]').click();
  await staff.page.locator('#main-content [data-nav="bugreport"]').click();
  await staff.page.locator('#sas-bug-reports details').nth(1).locator('summary').click();
  await staff.page.getByText('Karte bleibt leer',{exact:true}).waitFor().catch(async error=>{throw Error(JSON.stringify(staff.calls)+' '+(await staff.page.locator('#sas-bug-reports').innerText()).slice(-800),{cause:error})});
  assert.equal(staff.calls[0].name,'admin_list_bug_reports');
  assert.equal(staff.calls.length,1);
  await staff.page.getByRole('button',{name:'Screenshot prüfen'}).click();
  const screenshot=staff.page.getByRole('img',{name:'Screenshot zur Fehlermeldung'});
  await screenshot.waitFor();
  assert.equal(staff.calls[1].name,'admin_get_bug_report_pixels');
  assert.deepEqual(await screenshot.evaluate(canvas=>Array.from(canvas.getContext('2d').getImageData(0,0,1,1).data)),[255,0,0,255]);
  assert.equal((await db.query('select count(*)::int total from rv_bug.report')).rows[0].total,1);
  await staff.context.close();
 }finally{
  if(browser)await browser.close();
  if(server)await new Promise(resolve=>server.close(resolve));
  await db.close();
  rmSync(scratch,{recursive:true,force:true});
 }
});
