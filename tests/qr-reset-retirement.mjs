import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,existsSync} from 'node:fs';
const path=name=>new URL('../'+name,import.meta.url);
const read=name=>readFileSync(path(name),'utf8');

test('retired password-reset recipient is absent, with one early inert shim',()=>{
 for(const gone of ['sas-recovery.html','sas-recovery.css']) assert.equal(existsSync(path(gone)),false);
 const html=read('index.html');
 const shim='/sas-recovery.js?v=qr-reset-retired-20261222';
 assert.equal(html.split(shim).length,2);
 assert.ok(html.indexOf(shim)<html.indexOf('./app.js?v='));
 assert.doesNotMatch(html,/<(?:script|link)[^>]*(?:sas-recovery\.html|sas-recovery\.css)/i);
 const staticBuilder=read('scripts/build-static.sh'),deploy=read('scripts/deploy-worker-safe.mjs');
 for(const source of [staticBuilder,deploy]){
   assert.match(source,/sas-recovery\.js/);
   assert.doesNotMatch(source,/sas-recovery\.(html|css)/);
 }
});
test('retired fragment shim discards recovery material and never acts on normal routes',()=>{
 const source=read('sas-recovery.js');
 for(const hash of ['','#settings','#idcard','#sas-reset=synthetic-only']){
  const calls=[];
  vm.runInNewContext(source,{
   location:{hash,pathname:'/',search:'?fixture=1',replace:v=>calls.push(['replace',v])},
   history:{replaceState:(state,title,url)=>calls.push(['clear',state,title,url])},
   fetch:()=>assert.fail('recovery shim attempted network'),
   supabase:{auth:{verifyOtp:()=>assert.fail('recovery shim attempted verification')}}});
  assert.deepEqual(calls,hash.startsWith('#sas-reset=')?[
   ['clear',null,'','/?fixture=1'],['replace','/sas-recovery.html']
  ]:[]);
 }
});
test('generated worker retains fixed no-store 410 for GET and HEAD',async()=>{
 const source=read('scripts/build-worker.mjs');
 const lines=source.split('\n').filter(line=>line.includes("if(['/sas-recovery.html','/sas-recovery.css'].includes(path))"));
 assert.equal(lines.length,1);
 const route=JSON.parse(lines[0].trim().replace(/,$/,''));
 assert.ok(source.indexOf(lines[0])<source.indexOf('if(!(path in ASSETS))'));
 const handler=new Function('path','event',route+'return null;');
 for(const target of ['/sas-recovery.html','/sas-recovery.css'])for(const method of ['GET','HEAD']){
   const response=handler(target,{request:new Request('https://fixture.invalid'+target,{method})});
   assert.equal(response.status,410);
   assert.equal(response.headers.get('cache-control'),'no-store');
   assert.equal(response.headers.get('referrer-policy'),'no-referrer');
   assert.equal(response.headers.get('content-security-policy'),"default-src 'none'; frame-ancestors 'none'");
   assert.equal(await response.text(),method==='HEAD'?'':'Not Found');
 }
 assert.equal(handler('/features.js',{request:new Request('https://fixture.invalid/features.js')}),null);
});
