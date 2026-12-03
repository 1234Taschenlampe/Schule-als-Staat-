import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { testBundle } from './support/issue-59-browser-fixture.mjs';
import { actor, localDbConfig, prepareSaleDb } from './support/issue-59-fixture.mjs';

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
const json = x => Buffer.from(JSON.stringify(x)).toString('base64url');
function fixtureJwt(secret,id) {
  const clear = json({alg:'HS256',typ:'JWT'}) + '.' + json({
    role:'authenticated',sub:id,exp:Math.floor(Date.now()/1000)+120,
  });
  return clear+'.'+createHmac('sha256',secret).update(clear).digest('base64url');
}
const permitted = new Set(['record_cash_sale_idempotent','shop_checkout_idempotent']);
const financeState = (db)=>db.query(`select
  (select count(*)::int from public.cash_sales) cash_count,
  (select count(*)::int from public.shop_sales) shop_count,
  (select count(*)::int from public.payment_requests) qr_count,
  (select count(*)::int from sas_sale_guard.receipts) receipts,
  (select stock_quantity from public.shop_products limit 1) stock`).then(r=>r.rows[0]);

test('Chromium and PostgREST recover genuine PostgreSQL receipts after reply loss', {
  skip: process.env.ISSUE59_LOCAL_POSTGRES!=='1'||!process.env.ISSUE59_POSTGREST_BIN ?
    'requires disposable loopback PostgreSQL and a verified PostgREST binary' : false, timeout:40000,
},async()=>{
  const root = new URL('../',import.meta.url);
  const tmp = testBundle();
  const {Client}=await import('pg');
  const db = new Client(localDbConfig());
  const shop={id:actor('10'),name:'Testkasse',floor_label:'Haus A',owner_id:actor('01'),kind:'shop'};
  let rest, stopped, server, browser;
  try {
    await db.connect();
    const fresh=await db.query(`select current_database() db, current_user "user",
      to_regclass('public.profiles') is null fresh`);
    assert.deepEqual(fresh.rows,[{db:'issue59_fixture',user:'issue59_fixture',fresh:true}]);
    await prepareSaleDb(sql=>db.query(sql));
    const pass=randomBytes(24).toString('hex');
    await db.query(`create role issue59_http noinherit login password '${pass}';
      grant anon, authenticated to issue59_http;`);
    const portProbe=createServer();
    const restPort=await listen(portProbe);
    await new Promise(resolve=>portProbe.close(resolve));
    const secret = randomBytes(32).toString('hex');
    rest=spawn(process.env.ISSUE59_POSTGREST_BIN,[],{
      env:{PATH:process.env.PATH, PGRST_SERVER_HOST:'127.0.0.1', PGRST_SERVER_PORT:String(restPort),
      PGRST_DB_URI:'postgresql://issue59_http:'+pass+'@127.0.0.1:'+localDbConfig().port+'/issue59_fixture',
      PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_CONFIG:'false',PGRST_JWT_SECRET:secret,
      PGRST_LOG_LEVEL:'error',GHCRTS:'-N2'},
      stdio:['ignore','ignore','pipe'],
    });
    let restError='';
    stopped=Promise.race([once(rest,'exit'),once(rest,'error').catch(error=>[error.message])]).catch(()=>[]);
    rest.stderr.on('data',chunk=>{if(restError.length<4096)restError+=chunk;});
    const restOrigin='http://127.0.0.1:'+restPort;
    let ready=false;
    for(let i=0;i<60;i++){
      if(rest.exitCode!==null)break;
      const health=await fetch(restOrigin+'/',{signal:AbortSignal.timeout(500)}).catch(()=>null);
      if(health?.ok){ready=true;break;}
      await delay(100);
    }
    assert.ok(ready,'PostgREST not ready: '+restError);
    const token = fixtureJwt(secret,actor('01'));
    async function backend(name,payload,credential) {
      const headers={'content-type':'application/json'};
      if(credential)headers.authorization='Bearer '+credential;
      const response=await fetch(restOrigin+'/rpc/'+name,{method:'POST',headers,
        body:JSON.stringify(payload),signal:AbortSignal.timeout(4000)});
      return {status:response.status,body:await response.json()};
    }
    const cashArgs={p_amount_cents:125,p_note:'Nur Testdaten',p_request_id:actor('30')};
    assert.equal((await backend('record_cash_sale_idempotent',cashArgs)).status,401);
    assert.equal((await backend('record_cash_sale_idempotent',cashArgs,fixtureJwt(secret,actor('02')))).status,403);
    assert.equal((await backend('record_cash_sale', {p_amount_cents:125,p_note:'Nur Testdaten'},token)).status,403);
    assert.deepEqual(await financeState(db),{cash_count:0,shop_count:0,qr_count:0,receipts:0,stock:4});

    const files=new Map([
      ['/sale-retry.js',readFileSync(new URL('staging/issue-59/client/sale-retry.js',root))],
      ['/app.js',readFileSync(join(tmp,'app.js'))],
      ['/shop-management.js',readFileSync(join(tmp,'shop-management.js'))],
    ]);
    const trials=new Map(), proxyErrors=[], received=[];
    server=createServer(async (req,res)=>{
      try{
        if(files.has(req.url)){
          res.setHeader('content-type','application/javascript');return res.end(files.get(req.url));
        }
        if(req.method==='POST'&&req.url.startsWith('/rpc/')){
          const name=req.url.slice(5);
          if(!permitted.has(name)){res.writeHead(404);return res.end();}
          const chunks=[];
          for await(const chunk of req)chunks.push(chunk);
          const args=JSON.parse(Buffer.concat(chunks));
          const credential=req.headers.authorization?.replace(/^Bearer /,'');
          const attempt=await backend(name,args,credential);
          received.push({name,args,attempt});
          if(attempt.status===200 && !trials.has(name)){
            trials.set(name,attempt.body);
            // The DB already committed. Drop only the reply to the browser.
            res.writeHead(200,{'content-type':'application/json','content-length':'30'});
            res.write('{',()=>res.destroy());
            return;
          }
          res.writeHead(attempt.status,{'content-type':'application/json'});
          return res.end(JSON.stringify(attempt.body));
        }
        res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
        res.end('<!doctype html><html lang="de"><div id="app"></div><div id="toast-root"></div><div id="host"></div>'+
          '<script src="/sale-retry.js"></script><script src="/shop-management.js"></script>'+
          (req.url==='/cash'?'<script src="/app.js"></script>':'')+'</html>');
      }catch(error){proxyErrors.push(error);if(!res.headersSent)res.writeHead(500);res.end();}
    });
    const origin='http://127.0.0.1:'+(await listen(server));
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:1100,height:860}});
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    // Fixture for session and nonfinancial reads only. Finance RPCs travel from
    // browser fetch through the proxy, actual PostgREST JWT check and actual SQL.
    await page.addInitScript(({credential,shop,product})=>{
      window.NV_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:'test-fixture'};
      const identity={id:shop.owner_id,email:'fixture@example.test',app_metadata:{}};
      function query(table){
        const q={select(){return q},eq(){return q},order(){return q},limit(){return q},
          single(){return Promise.resolve({data:table==='profiles'?{id:identity.id,display_name:'Testkasse',role:'cashier'}:{balance_cents:0}})},
          then(resolve,reject){return Promise.resolve({data:table==='school_places'?[shop]:[],error:null}).then(resolve,reject)}};
        return q;
      }
      const auth={getSession:async()=>({data:{session:{user:identity,access_token:credential}}}),
        onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}}};
      const api={auth,from:query,rpc:async(name,args)=>{
        if(name.includes('record_cash_sale')||name.includes('shop_checkout')){
          const reply=await fetch('/rpc/'+name,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+credential},body:JSON.stringify(args)});
          const value=await reply.json();
          return reply.ok?{data:value,error:null}:{data:null,error:value};
        }
        if(name==='shop_catalog')return {data:{shop,products:[{id:product,name:'Brezel',price_cents:125,stock:4}],sales:[]},error:null};
        return {data:name==='my_school_roles'?{operator:false,jobs:[]}:[],error:null};
      }};
      window.supabase={createClient:()=>api};
      window.openFixtureShop=()=>window.SAS_SHOPS.show({api,user:identity,profile:{role:'cashier'},
        target:document.getElementById('host')});
    },{credential:token,shop,product:actor('11')});
    async function cashForm(){
      const summary=page.getByText('Bargeld erfassen',{exact:true});
      if(!(await summary.isVisible()))await page.locator('.nav-links [data-nav="register"]').click();
      await summary.click();
      await page.locator('#cash-amount').fill('1,25');
      await page.locator('#cash-note').fill('Nur Testdaten');
    }
    const retry=page.getByRole('button',{name:'Erneut versuchen'});
    await page.goto(origin+'/cash');
    await cashForm();
    await page.getByRole('button',{name:'Bargeldumsatz buchen'}).click();
    await retry.waitFor({timeout:6000}).catch(async error=>{
      throw Error('Expected retry state; local replies: '+JSON.stringify(received.map(x=>x.attempt))
        +'; proxy failures: '+String(proxyErrors)+'; page: '+(await page.locator('body').innerText()).slice(-600),{cause:error});
    });
    const cashUrlReceipt=(await db.query('select id from public.cash_sales')).rows[0].id;
    await page.reload();
    await cashForm(); await retry.click();
    await page.getByText('Bargeldumsatz gebucht.',{exact:true}).waitFor();
    assert.equal(trials.get('record_cash_sale_idempotent'),cashUrlReceipt);

    async function shopForm(){
      await page.evaluate(()=>window.openFixtureShop());
      await page.getByRole('button',{name:'Testkasse · Haus A'}).click();
      await page.getByRole('heading',{name:'Testkasse'}).waitFor();
    }
    await page.goto(origin+'/shop'); await shopForm();
    await page.getByRole('button',{name:'In Warenkorb'}).click();
    await page.getByRole('button',{name:'QR-Zahlung erstellen'}).click();
    await retry.waitFor({timeout:6000}).catch(async error=>{
      throw Error('Expected retry state; local replies: '+JSON.stringify(received.map(x=>x.attempt))
        +'; proxy failures: '+String(proxyErrors)+'; page: '+(await page.locator('body').innerText()).slice(-600),{cause:error});
    });
    const payId=(await db.query('select id from public.payment_requests')).rows[0].id;
    await page.reload();await shopForm();await retry.click();
    const link=new URL(await page.getByRole('textbox',{name:'Zahlungslink'}).inputValue());
    assert.equal(link.searchParams.get('pay'),payId);
    assert.equal(received.length,4);
    for(let i=0;i<received.length;i+=2){
      assert.equal(received[i].name,received[i+1].name);
      assert.deepEqual(received[i].args,received[i+1].args);
      assert.deepEqual(received[i].attempt,received[i+1].attempt);
    }
    assert.deepEqual(proxyErrors,[]);
    assert.deepEqual(await financeState(db),{cash_count:1,shop_count:1,qr_count:1,receipts:2,stock:4});
  } finally {
    if(browser)await browser.close();
    if(server)await new Promise(resolve=>server.close(resolve));
    if(rest&&rest.exitCode===null){rest.kill();await stopped;}
    await db.end();
    rmSync(tmp,{recursive:true,force:true});
  }
});
