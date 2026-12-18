import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const read=file=>readFileSync(new URL('../'+file,import.meta.url));
for(const width of [320,390,1280])test('Synthetic portal, width '+width,async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width,height:860},serviceWorkers:'block'});
 p.setDefaultTimeout(3500);
 const errors=[],logins=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.pathname==='/functions/v1/sas-login-short'){
    logins.push(route.request().postDataJSON().login_id);
    return route.fulfill({status:401,json:{error:'synthetic'},headers:{'Access-Control-Allow-Origin':'*'}});
  }
  if(u.origin!=='https://test.invalid')return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:read('index.html')});
  if(u.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',body:'window.NV_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:"fixture"}'});
  if(/^\/[a-z0-9-]+\.(js|css)$/.test(u.pathname))return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':'text/css',body:read(u.pathname.slice(1))});
  return route.abort();
 });
 await p.addInitScript(()=>{
  window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}}})};
  window.QRCode=class {static CorrectLevel={M:0};constructor(el,opts){el.title=opts.text;this._oQRCode={modules:Array.from({length:21},()=>Array(21).fill(false))}}};
 });
 await p.goto('https://test.invalid/');
 assert.equal(await p.locator('#sas-footer-report').isVisible(),false);
 await p.fill('#account-password','fixture12345');
 await p.fill('#account-email','SAS-012345ABCD');
 await p.press('#account-email','Enter');
 await p.waitForSelector('#account-email[aria-invalid=true]');
 assert.match(await p.innerText('#sas-login-error'),/fünfstellige/);
 await p.fill('#account-email','01234');
 await Promise.all([p.waitForRequest('**/sas-login-short'),p.press('#account-email','Enter')]);
 assert.deepEqual(logins,['01234']);
 await p.evaluate(async()=>{
  const target=document.createElement('main');document.body.replaceChildren(target);
  const q={select:()=>q,eq:()=>q,limit:()=>({data:[]})};
  await SAS_FEATURES.show({target,user:{id:'fixture'},profile:{role:'member',sas_number:'01234',identity_scheme:'number'},page:'idcard',api:{from:()=>q,rpc:async method=>({data:{my_sas_identity:{scheme:'number',identifier:'01234'},create_attendance_pass:'fixture-attendance',my_student_card_code:'fixture-credit'}[method]})}});
 });
 for(const action of ['id-attendance-qr','id-credit-qr','id-local-qr']){
  await p.click('[data-feature-action="'+action+'"]');
  await p.waitForSelector('#student-id-qr-code [role=img]',{state:'attached'});
  assert.equal(await p.locator('#student-id-qr-code [title], #sas-permanent-card-qr[title]').count(),0);
 }
 await p.evaluate(async()=>{
  const target=document.createElement('main');document.body.replaceChildren(target);
  window.pending={};
  await SAS_CARD_SHOP.show({target,page:'cardorders',profile:{role:'admin'},api:{rpc:async (name,args)=>name==='admin_printed_card_orders_ids'?{data:[]}:new Promise(resolve=>pending[args.p_login_id]=resolve)}});
 });
 const find=async id=>{await p.fill('#cardshop-find input',id);await p.click('#cardshop-find button')};
 const resolve=(id,value)=>p.evaluate(([id,value])=>pending[id]({data:{sas_number:value,login_id:value}}),[id,value]);
 await find('01234');await resolve('01234','01234');await p.waitForSelector('#cardshop-check');
 await find('12345');assert.equal(await p.locator('#cardshop-check').count(),0);
 await find('23456');await resolve('23456','23456');await resolve('12345','12345');
 assert.match(await p.innerText('main'),/23456/);
 assert.doesNotMatch(await p.innerText('main'),/12345/);
 await find('34567');await resolve('34567','45678');
 assert.equal(await p.locator('#cardshop-export').count(),0);
 assert.match(await p.innerText('#cardshop-message'),/Keine passenden/);
 await p.evaluate(()=>{
  const host=document.createElement('main');document.body.replaceChildren(host);
  const id='00000000-0000-4000-8000-000000000001',date='2026-12-01T10:00:00Z';
  window.calls=[];
  window.mountTest=isAdmin=>SAS_BUG_REPORTS.mount({host,isAdmin,page:'pay',locationPath:'/',appVersion:'fixture',api:{rpc:async(name,args)=>{
   calls.push(name);
   if(name==='submit_bug_report'&&calls.length===1)return {error:{code:'PT429'}};
   const results={submit_bug_report:id,admin_list_bug_reports:[{id,created_at:date,status:'new',title:'<b>fixture</b>',description:'Testmeldung'}],admin_bug_report_history:[{new_status:'new',changed_at:date}],admin_update_bug_report_status:null};
   return {data:results[name],error:null};
  }}});
  mountTest(false);
 });
 assert.equal(await p.locator('main details').count(),1);
 await p.fill('[name=title]','Testmeldung');
 await p.fill('[name=description]','Beschreibung des Fehlers');
 await p.click('main button[type=submit]');
 await p.getByText(/Zu viele Meldungen/).waitFor();
 assert.equal(await p.inputValue('[name=title]'),'Testmeldung');
 await p.click('main button[type=submit]');
 await p.getByText(/Meldung eingegangen/).waitFor();
 await p.evaluate(()=>mountTest(true));
 await p.getByText('Fehlermeldungen verwalten').click();
 await p.getByText('Statusverlauf').click();
 await p.waitForSelector('article ol li');
 assert.equal(await p.locator('article h3 b').count(),0);
 assert.equal(await p.locator('article select option').count(),6);
 await p.selectOption('article select','reviewing');
 await p.getByText('Bearbeitungsstand speichern').click();
 await p.getByText('Bearbeitungsstand gespeichert.').waitFor();
 assert.equal(await p.evaluate(()=>calls.filter(x=>x==='admin_bug_report_history').length),2);
 assert.deepEqual(errors,[]);
});
