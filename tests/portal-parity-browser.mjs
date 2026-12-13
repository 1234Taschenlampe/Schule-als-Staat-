// Local, synthetic only. Optional development dependencies: playwright and qrcodejs.
import {test,before,after} from 'node:test';
import {strict as assert} from 'node:assert';
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--host-resolver-rules=MAP * ~NOTFOUND']});});
after(async()=>browser?.close());
async function setup(t,width){
 const page=await browser.newPage({viewport:{width,height:820},isMobile:width<780,hasTouch:width<780,serviceWorkers:'block'});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
 page.setDefaultTimeout(3500);
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.host==='cdn.jsdelivr.net')return route.fulfill({contentType:'text/javascript',body:u.pathname.endsWith('/qrcode.min.js')?readFileSync(new URL(import.meta.resolve('qrcodejs/qrcode.min.js'))):''});
  if(u.origin!=='https://test.invalid')return route.abort();
  if(u.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',body:'window.NV_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:"fixture"}'});
  if(u.pathname==='/'||/^\/[a-z0-9-]+\.(js|css)$/.test(u.pathname)){
   const file=u.pathname==='/'?'index.html':u.pathname.slice(1);
   return route.fulfill({contentType:file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(new URL('../'+file,import.meta.url))});
  }
  return route.fulfill({status:404,body:''});
 });
 await page.addInitScript(()=>{
  window.sent=[];
  window.supabase={createClient:()=>({auth:{
   getSession:async()=>({data:{session:null}}),onAuthStateChange(){},
   async signInWithPassword({email}){window.sent.push(email);return {error:{code:'invalid_credentials'}};}
  }})};
 });
 await page.goto('https://test.invalid/');
 return page;
}

for(const width of [320,390,1280]){
 test('main: original login grammar, format feedback, QR purposes at '+width,async t=>{
  const page=await setup(t,width);
  const input=page.locator('#account-email');
  await page.locator('#account-password').fill('synthetic');
  for(const value of ['01234','SAS-012345']){
   await input.fill(value);await input.press('Enter');
   await page.locator('#account-email[aria-invalid=true]:focus').waitFor();
   assert.match(await page.locator('#sas-login-error').innerText(),/zehn Zeichen/);
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await input.fill('SAS-012345ABCD');
  assert.equal(await input.getAttribute('aria-invalid'),null);
  await input.press('Enter');
  await page.waitForFunction(()=>window.sent.length===1);
  await input.fill('test@example.invalid');await input.press('Enter');
  await page.waitForFunction(()=>window.sent.length===2);
  assert.deepEqual(await page.evaluate(()=>window.sent),['012345abcd@accounts.schule-als-staat.invalid','test@example.invalid']);
  await page.evaluate(async()=>{
   const q={select:()=>q,eq:()=>q,limit:()=>({data:[]})};
   const target=document.createElement('main');document.body.replaceChildren(target);
   await SAS_FEATURES.show({target,user:{id:'demo'},profile:{role:'member'},page:'idcard',api:{
    from:()=>q,rpc:async method=>({data:{create_attendance_pass:'SAS-ATTEND:'+'a'.repeat(64),my_student_card_code:'SAS-ID:0123456789abcdef'}[method]})
   }});
  });
  const status=page.locator('#student-id-qr-code[role=status]');
  for(const name of ['Anwesenheit','Guthabenausgabe']){
   await page.getByRole('button',{name:'QR für '+name}).press('Enter');
   await status.getByRole('img',{name:'QR-Code für '+name}).waitFor();
   assert.equal(await status.locator('[title]').count(),0);
   assert.match(await status.innerText(),name==='Anwesenheit'?/2 Minuten/:/keine Zahlung/);
  }
 });
}
test('main: stale printer list, registration, and lookup ignored after session changes',async t=>{
 const page=await setup(t,390);
 const result=await page.evaluate(async()=>{
  const target=document.createElement('main');document.body.replaceChildren(target);
  const row={login_id:'SAS-ABCDEABCDE',name:'Synthetic',class_label:'Fixture',qr_code:'SAS-ID:0123456789abcdef'};
  const show=(role,fn)=>SAS_CARD_SHOP.show({target,profile:{role},api:{rpc:fn}});
  const later=()=>new Promise(resolve=>window.release=data=>resolve({data}));
  const admin=()=>show('admin',async name=>name==='admin_printed_card_orders'?{data:[]}:later());
  const user=()=>show('member',async name=>name==='my_printed_card_data'?{data:{...row}}:later());
  const delayed=show('admin',later);
  await user();
  window.release([row]);await delayed;
  target.querySelector('#cardshop-request').click();
  await admin();window.release({status:'vorgemerkt'});
  await new Promise(resolve=>requestAnimationFrame(resolve));
  const ok=target.textContent.includes('Administration')&&!target.textContent.includes('gespeichert');
  const f=target.querySelector('#cardshop-find');f.elements.login.value=row.login_id;f.requestSubmit();
  await user();window.release({...row,name:'STALE'});
  await new Promise(resolve=>requestAnimationFrame(resolve));
  return ok&&!target.textContent.includes('STALE')&&!target.textContent.includes('Ausweis geladen')&&!!target.querySelector('#cardshop-request');
 });
 assert.equal(result,true);
});
