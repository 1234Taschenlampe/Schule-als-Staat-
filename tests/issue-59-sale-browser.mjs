import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
function testBundle() {
  const tmp = mkdtempSync(join(tmpdir(), 'sas-sale-client-'));
  try {
    mkdirSync(join(tmp,'scripts'));
    for (const path of ['app.js','index.html','shop-management.js','scripts/build-static.sh','scripts/build-worker.mjs']) {
      cpSync(new URL(path,root), join(tmp,path));
    }
    const patch = new URL('staging/issue-59/client/portal.patch',root).pathname;
    execFileSync('git',['apply','--check',patch],{cwd:tmp});
    execFileSync('git',['apply',patch],{cwd:tmp});
    return tmp;
  } catch (error) {
    rmSync(tmp,{recursive:true,force:true});
    throw error;
  }
}
const owner = '00000000-0000-4000-8000-000000000001';
const shop = '00000000-0000-4000-8000-000000000002';
const product = '00000000-0000-4000-8000-000000000003';
const sale = '00000000-0000-4000-8000-000000000004';
const pay = '00000000-0000-4000-8000-000000000005';

test('shop cashier can retrieve one receipt and the existing QR after losing the response', async () => {
  const tmp=testBundle();
  let browser, server;
  try {
    const pages = new Map([
      ['/shop-management.js', readFileSync(join(tmp,'shop-management.js'))],
      ['/sale-retry.js', readFileSync(new URL('staging/issue-59/client/sale-retry.js',root))],
    ]);
    server = createServer((request,response) => {
      if (pages.has(request.url)) {
        response.setHeader('Content-Type','application/javascript'); response.end(pages.get(request.url)); return;
      }
      response.setHeader('Content-Type','text/html; charset=utf-8');
      response.end('<!doctype html><html lang="de"><div id="host"></div><script src="/sale-retry.js"></script><script src="/shop-management.js"></script></html>');
    });
    await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:'+server.address().port;
    browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
    const page = await browser.newPage({ viewport:{ width:390,height:860 } });
    await page.route('**/*', route => new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const calls = [], receipts = new Map();
    let stock=1;
    const store={id:shop,name:'Testkasse',floor_label:'Haus A',owner_id:owner,kind:'shop'};
    await page.exposeFunction('fixtureRpc', async (name,args) => {
      if(name==='shop_catalog')return {data:{shop:store,products:[{id:product,name:'Brezel',price_cents:100,stock}],sales:[]}};
      assert.equal(name,'shop_checkout_idempotent');
      assert.equal(args.p_method,'qr');
      assert.deepEqual(args.p_items,[{product_id:product,quantity:1}]);
      calls.push(args.p_request_id);
      if (receipts.has(args.p_request_id)) return {data:receipts.get(args.p_request_id)};
      receipts.set(args.p_request_id,{sale_id:sale,payment_request_id:pay,status:'pending'});
      stock = 0; // The product cannot be re-added to a rebuilt cart.
      throw Error('The synthetic receipt was committed; the response was lost');
    });
    async function openShop(){
      await page.evaluate(async ({store,owner})=>{
        const q={select(){return q},eq(){return q},then(ok){return Promise.resolve({data:[store]}).then(ok)}};
        await window.SAS_SHOPS.show({target:document.getElementById('host'),
          api:{from(){return q},rpc:window.fixtureRpc},user:{id:owner},profile:{role:'member'}});
      },{store,owner});
      await page.getByRole('button',{name:/Testkasse/}).click();
      await page.getByRole('heading',{name:'Testkasse'}).waitFor();
    }
    await page.goto(origin);
    await openShop();
    await page.getByRole('button',{name:'In Warenkorb'}).click();
    await page.getByRole('button',{name:'QR-Zahlung erstellen'}).click();
    const retry=page.getByRole('button',{name:'Erneut versuchen'});
    await retry.waitFor();
    assert.ok(await page.getByRole('button',{name:'Barverkauf erfassen'}).isDisabled());
    assert.equal(calls.length,1);
    await page.reload();
    await openShop();
    assert.ok(await page.getByRole('button',{name:'In Warenkorb'}).isDisabled());
    await retry.click();
    await page.getByRole('heading',{name:'Dein Zahlungs-QR'}).waitFor();
    const link=new URL(await page.getByRole('textbox',{name:'Zahlungslink'}).inputValue());
    assert.equal(link.searchParams.get('pay'),pay);
    assert.equal(receipts.size,1);
    assert.deepEqual(calls,[calls[0],calls[0]]);
    assert.equal(await retry.count(),0);
  } finally {
    if(browser) await browser.close();
    if(server) await new Promise(resolve=>server.close(resolve));
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('cash form previews retry after a reload and sends only the original booking', async () => {
  const tmp=testBundle();
  let browser, server;
  try {
    const pages=new Map([
      ['/sale-retry.js',readFileSync(new URL('staging/issue-59/client/sale-retry.js',root))],
      ['/app.js',readFileSync(join(tmp,'app.js'))],
    ]);
    server=createServer((request,response)=>{
      if(pages.has(request.url)){
        response.setHeader('Content-Type','application/javascript');return response.end(pages.get(request.url));
      }
      response.setHeader('Content-Type','text/html; charset=utf-8');
      response.end('<!doctype html><html lang="de"><div id="app"></div><div id="toast-root"></div><script src="/sale-retry.js"></script><script src="/app.js"></script></html>');
    });
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:1100,height:860}});
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const calls=[];
    await page.exposeFunction('fixtureCash',async (name,args)=>{
      assert.equal(name,'record_cash_sale_idempotent');
      assert.equal(args.p_amount_cents,125);
      assert.equal(args.p_note,'Nur Testdaten');
      calls.push(args.p_request_id);
      if(calls.length===1)throw Error('Lost reply after commit');
      return {data:sale,error:null};
    });
    await page.addInitScript(actor=>{
      window.NV_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:'test-fixture'};
      const identity={id:actor,email:'fixture@example.test',app_metadata:{}};
      function query(table){
        const q={select(){return q},eq(){return q},order(){return q},limit(){return q},
          single(){return Promise.resolve({data:table==='profiles'?{id:actor,display_name:'Testkasse',role:'cashier'}:{balance_cents:0}})},
          then(resolve,reject){return Promise.resolve({data:[],error:null}).then(resolve,reject)}};
        return q;
      }
      const auth={getSession:async()=>({data:{session:{user:identity,access_token:'synthetic-not-real'}}}),
        onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}}};
      const api={auth,from:query,rpc:async(name,args)=>{
        if(name.includes('record_cash_sale'))return window.fixtureCash(name,args);
        return {data:name==='my_school_roles'?{operator:false,jobs:[]}:[],error:null};
      }};
      window.supabase={createClient:()=>api};
    },owner);
    async function openCash(){
      const summary=page.getByText('Bargeld erfassen',{exact:true});
      if(!(await summary.isVisible()))await page.locator('.nav-links [data-nav="register"]').click();
      await summary.click();
      await page.locator('#cash-amount').waitFor();
    }
    await page.goto(origin);
    await openCash();
    await page.locator('#cash-amount').fill('1,25');
    await page.locator('#cash-note').fill('Nur Testdaten');
    await page.getByRole('button',{name:'Bargeldumsatz buchen'}).click();
    await page.getByRole('button',{name:'Erneut versuchen'}).waitFor();
    await page.reload();
    await openCash();
    await page.locator('#cash-amount').fill('1,50');
    await page.locator('#cash-note').fill('Nur Testdaten');
    await page.getByRole('button',{name:'Erneut versuchen'}).click();
    await page.getByText(/ursprünglichen Angaben/).waitFor();
    assert.equal(calls.length,1);
    await page.locator('#cash-amount').fill('1,25');
    await page.getByRole('button',{name:'Erneut versuchen'}).click();
    await page.getByText('Bargeldumsatz gebucht.',{exact:true}).waitFor();
    assert.deepEqual(calls,[calls[0],calls[0]]);
  } finally {
    if(browser)await browser.close();
    if(server)await new Promise(resolve=>server.close(resolve));
    rmSync(tmp,{recursive:true,force:true});
  }
});
