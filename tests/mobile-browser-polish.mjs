import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createServer} from "node:http";
import {resolve,extname} from "node:path";
import {chromium} from "playwright";

const root=resolve(import.meta.dirname,"..");
const app=readFileSync(resolve(root,"app.js"),"utf8");
const html=readFileSync(resolve(root,"index.html"),"utf8");
const css=readFileSync(resolve(root,"mobile-ui.css"),"utf8");
const build=readFileSync(resolve(root,"scripts/build-worker.mjs"),"utf8");
const mockSdk="(()=>{\n  const identity={id:\"72a34a2a-33bc-473a-8322-c827401f51e1\",email:\"beispiel@example.test\",app_metadata:{}};\n  function query(table){\n    const q={select(){return q},eq(){return q},order(){return q},limit(){return q},\n      single(){return Promise.resolve({data:table===\"profiles\"?{id:identity.id,display_name:\"Beispiel Bürger\",role:\"member\",vote_eligible:true,school_verified_at:null}:{balance_cents:0},error:null})},\n      then(resolve,reject){return Promise.resolve({data:[],error:null}).then(resolve,reject)}\n    };return q;\n  }\n  const auth={\n    getSession:async()=>({data:{session:window.__mockLoggedIn?{user:identity,access_token:\"fake-not-real\"}:null},error:null}),\n    onAuthStateChange(){return{data:{subscription:{unsubscribe(){}}}}},\n    getUser:async()=>({data:{user:identity},error:null})\n  };\n  const api={auth,from:query,rpc:async(name)=>({data:name===\"my_school_roles\"?{operator:false,jobs:[]}:[],error:null})};\n  window.supabase={createClient:()=>api};\n})();";

test("UI source has no manual refresh buttons or fake live status",()=>{
 assert.doesNotMatch(app,/btn\("Aktualisieren","reload"/);
 assert.doesNotMatch(app,/data-action="overlord-refresh"/);
 assert.doesNotMatch(app,/Daten auf Abruf|Live-Auswertung|Live-Daten/);
 assert.doesNotMatch(app,/id==="reload"/);
 assert.match(app,/lastResumeRefresh/);
 assert.match(app,/overlordRefresh/);
 assert.match(app,/Mit Passwort anmelden/);
});
test("mobile stylesheet comes after feature CSS and is bundled",()=>{
 assert.match(html,/viewport-fit=cover/);
 assert.ok(html.lastIndexOf('href="./mobile-ui.css')>html.lastIndexOf('href="./tutorial.css'));
 assert.match(build,/"mobile-ui\.css"/);
 assert.match(css,/@media \(max-width: 780px\)/);
 assert.match(css,/env\(safe-area-inset-bottom\)/);
 assert.match(css,/font-size: 16px/);
 assert.doesNotMatch(css,/linear-gradient|animation:.*infinite/i);
});
async function withBrowser(callback){
 const server=createServer((req,res)=>{
   const path=decodeURIComponent(new URL(req.url,"http://localhost").pathname);
   const name=path==="/"?"/index.html":path;
   if(!/^\/[A-Za-z0-9._-]+$/.test(name)){res.writeHead(404);res.end();return;}
   try{
     const data=readFileSync(resolve(root,name.slice(1)));
     const type=({".html":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"application/javascript; charset=utf-8"})[extname(name)]||"text/plain";
     res.writeHead(200,{"content-type":type,"cache-control":"no-store"});res.end(data);
   }catch{res.writeHead(404);res.end();}
 });
 await new Promise(done=>server.listen(0,"127.0.0.1",done));
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox"]});
 try{return await callback(browser,"http://127.0.0.1:"+server.address().port);}
 finally{await browser.close();await new Promise(done=>server.close(done));}
}
async function openPage(browser,origin,width,loggedIn,options={}){
 const context=await browser.newContext({viewport:{width,height:812},deviceScaleFactor:1,isMobile:true,hasTouch:true,colorScheme:"light"});
 const page=await context.newPage();
 const errors=[];
 page.on("pageerror",error=>errors.push(String(error)));
 await page.addInitScript(value=>{window.__mockLoggedIn=value;},loggedIn);
 await page.route("https://cdn.jsdelivr.net/**",route=>{
   if(route.request().url().includes("supabase.min.js"))
     return route.fulfill({status:200,contentType:"application/javascript",body:options.sdk||mockSdk});
   if(route.request().url().includes("qrcodejs")&&options.qr)
     return route.fulfill({status:200,contentType:"application/javascript",body:options.qr});
   return route.fulfill({status:200,contentType:"application/javascript",body:""});
 });
 await page.goto(origin+(options.path||""),{waitUntil:"domcontentloaded",timeout:20000});
 if(loggedIn){
   await page.locator(".bottom-nav").waitFor({state:"visible",timeout:15000});
   if(!options.path)await page.locator(".dashboard-intro h1").waitFor({state:"visible",timeout:15000});
 }else await page.locator("#password-login-form").waitFor({state:"visible",timeout:15000});
 return {context,page,errors};
}
test("phone layouts fit without horizontal scroll or inaccessible navigation",async()=>{
 await withBrowser(async(browser,origin)=>{
  for(const width of [320,375,390,430,768]){
   for(const loggedIn of [false,true]){
    const {context,page,errors}=await openPage(browser,origin,width,loggedIn);
    const size=await page.evaluate(()=>({
      documentWidth:document.documentElement.scrollWidth,
      viewportWidth:document.documentElement.clientWidth,
      bodyWidth:document.body.scrollWidth,
      hasRefresh:[...document.querySelectorAll("button")].some(b=>/^\s*(Aktualisieren|Refresh)\s*$/i.test(b.textContent)),
      bottomVisible:!!document.querySelector(".bottom-nav") && getComputedStyle(document.querySelector(".bottom-nav")).display!=="none"
    }));
    assert.ok(size.documentWidth<=size.viewportWidth+1,"horizontal overflow at "+width+": "+JSON.stringify(size));
    assert.ok(size.bodyWidth<=size.viewportWidth+1,"body overflow at "+width+": "+JSON.stringify(size));
    assert.equal(size.hasRefresh,false,"Redundant refresh button at "+width);
    if(loggedIn){
      assert.equal(size.bottomVisible,true);
      const tabs=page.locator(".bottom-nav .bottom-button");
      assert.equal(await tabs.count(),5);
      for(let i=0;i<5;i++){
        const rect=await tabs.nth(i).boundingBox();
        assert.ok(rect&&rect.width>=39&&rect.height>=44,"small touch target at "+width);
        assert.ok(rect.y+rect.height<=812,"bottom navigation out of viewport");
      }
      await page.locator('.bottom-nav [data-nav="apps"]').click();
      await page.locator(".module-grid .module-tile").first().waitFor({state:"visible",timeout:9000});
      assert.match(await page.title(),/Bereiche/);
      if(width===390){
        await page.reload({waitUntil:"domcontentloaded",timeout:15000});
        await page.locator(".module-grid .module-tile").first().waitFor({state:"visible",timeout:9000});
        assert.match(await page.title(),/Bereiche/,"native pull-to-refresh should restore the current module");
        await page.locator('.bottom-nav [data-nav="home"]').click();
        await page.locator(".dashboard-intro h1").waitFor({state:"visible",timeout:9000});
      }
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
      assert.ok(overflow<=1,"overflow after app navigation at "+width);
    }else{
      const rect=await page.locator("#password-login-form").boundingBox();
      assert.ok(rect&&rect.width<=width-20,"login wider than viewport at "+width);
    }
    assert.deepEqual(errors,[],"Browser errors at "+width+" loggedIn="+loggedIn);
    await context.close();
   }
  }
 });
});


test("WCAG automated accessibility checks on login, dashboard and module navigation",async()=>{
 await withBrowser(async(browser,origin)=>{
  for(const loggedIn of [false,true]){
   const {context,page,errors}=await openPage(browser,origin,390,loggedIn);
   await page.addScriptTag({path:resolve(root,"node_modules/axe-core/axe.min.js")});
   async function audit(view){
     const result=await page.evaluate(async()=>{
       const outcome=await window.axe.run(document,{
         runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wc22aa"]}
       });
       return outcome.violations.map(x=>({id:x.id,impact:x.impact,description:x.description,
         nodes:x.nodes.slice(0,3).map(n=>({target:n.target,summary:n.failureSummary}))}));
     });
     assert.deepEqual(result,[],"Accessibility violations on "+view+": "+JSON.stringify(result));
   }
   await audit(loggedIn?"dashboard":"login");
   if(loggedIn){
     await page.locator('.bottom-nav [data-nav="apps"]').click();
     await page.locator(".module-grid .module-tile").first().waitFor({state:"visible",timeout:9000});
     await audit("module directory");
     await page.locator('.bottom-nav [data-nav="settings"]').click();
     await page.locator(".page-heading h1").waitFor({state:"visible",timeout:9000});
     await audit("account settings");
   }
   assert.deepEqual(errors,[]);
   await context.close();
  }
 });
});

test("cashier finds payment from mobile nav, enters comma amount and shares a confirmed QR request",async()=>{
 const id="b69c1b4e-2d60-4c96-a952-ca3fa643f101";
 const sdk='('+function(requestId){
  const user={id:"72a34a2a-33bc-473a-8322-c827401f51e1",app_metadata:{}};
  const calls=window.__paymentCalls=[];
  let created;
  const ok=data=>({data,error:null});
  const auth={getSession:async()=>ok({session:{user}}),onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}};}};
  function from(table){
   let filter;
   const q={select(){return q;},eq(key,value){filter=[key,value];return q;},order(){return q;},limit(){return q;},
    single(){return Promise.resolve(table==="profiles"?ok({id:user.id,display_name:"Test Kasse",role:"cashier"}):
     table==="wallets"?ok({balance_cents:12345}):
     table==="payment_requests"&&filter?.[1]===requestId?ok(created):ok(null));},
    then(resolve,reject){return Promise.resolve(ok([])).then(resolve,reject);}};
   return q;
  }
  async function rpc(name,params){
   calls.push({name,params});
   if(name==="my_school_roles")return ok({operator:false,jobs:[]});
   if(name==="create_payment_request"){
    created={id:requestId,status:"pending",amount_cents:params.p_amount_cents,note:params.p_note,expires_at:"2099-12-03T11:00:00Z"};
    return ok(requestId);
   }
   if(name==="lookup_payment_request")return ok({id:requestId,amount_cents:325,note:"Schulbuffet",cashier_name:"SAS-902002"});
   if(name==="settle_payment_request")return ok({status:"paid"});
   return ok(null);
  }
  window.supabase={createClient:()=>({auth,from,rpc})};
 }.toString()+')('+JSON.stringify(id)+');';
 const qr="window.QRCode=function(node, options){const mark=document.createElement('span');mark.dataset.encoded=options.text;node.append(mark);};";
 await withBrowser(async(browser,origin)=>{
  const {context,page,errors}=await openPage(browser,origin,390,true,{sdk,qr});
  try{
   await page.locator('.bottom-nav [data-nav="pay"]').click();
   await page.getByRole("button",{name:"QR erstellen"}).click();
   assert.equal(await page.locator('.bottom-nav [data-nav="pay"]').getAttribute("aria-current"),"location");
   await page.locator("#req-amount").fill("3,255");
   await page.getByRole("button",{name:"Zahlungs-QR erstellen"}).click();
   assert.match(await page.locator("#toast-root").innerText(),/höchstens zwei Nachkommastellen/);
   await page.locator("#req-amount").fill("3,25");
   await page.locator("#req-note").fill(" Schulbuffet ");
   await page.getByRole("button",{name:"Zahlungs-QR erstellen"}).click();
   await page.locator("#active-payment").waitFor();
   const shared=await page.locator("#active-pay-link").inputValue();
   assert.equal(shared,origin+"/?pay="+id);
   assert.equal(await page.locator("#qr-output [data-encoded]").getAttribute("data-encoded"),shared);
   assert.match(await page.locator("#active-payment").innerText(),/Wartet auf Bestätigung[\s\S]*3,25/);
   const writes=await page.evaluate(()=>window.__paymentCalls.filter(c=>c.name==="create_payment_request"));
   assert.deepEqual(writes,[{name:"create_payment_request",params:{p_amount_cents:325,p_note:"Schulbuffet"}}]);
   await page.locator('.bottom-nav [data-nav="pay"]').click();
   await page.locator("#code").fill(shared);
   await page.getByRole("button",{name:"Zahlung öffnen"}).click();
   await page.locator("#payment-invoice").waitFor();
   assert.match(await page.locator("#payment-invoice").innerText(),/3,25[\s\S]*SAS-902002/);
   assert.equal(await page.evaluate(()=>window.__paymentCalls.some(c=>c.name==="settle_payment_request")),false);
   await page.getByRole("button",{name:"Zahlung verbindlich bestätigen"}).click();
   await page.getByRole("heading",{name:"Mein Guthaben",exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.__paymentCalls.filter(c=>c.name==="settle_payment_request").length),1);
   assert.deepEqual(errors,[]);
  }finally{await context.close();}
  const preview=await openPage(browser,origin,375,true,{path:"/?pay="+id});
  try{
   await preview.page.getByText("Zahlungen sind in der Projektvorschau noch nicht freigeschaltet.").waitFor();
   assert.equal(await preview.page.locator("#payment-invoice").count(),0);
   assert.equal(await preview.page.getByRole("button",{name:"QR erstellen"}).count(),0);
  }finally{await preview.context.close();}
 });
});

test("operator dock fills the available width with five visible, evenly sized tabs",async()=>{
 const sdk=mockSdk.replace("operator:false","operator:true");
 await withBrowser(async(browser,origin)=>{
  const {context,page}=await openPage(browser,origin,390,true,{sdk});
  try{
   const dock=page.locator(".bottom-nav");
   const tabs=dock.getByRole("button");
   assert.deepEqual(await tabs.allTextContents(),["Start","Bereiche","Bezahlen","Ausweis","Profil"]);
   const rects=await tabs.evaluateAll(items=>items.map(b=>b.getBoundingClientRect().toJSON()));
   assert.equal(rects.length,5);
   for(const rect of rects)assert.ok(rect.width>=60&&rect.height>=44);
   assert.ok(Math.max(...rects.map(r=>r.width))-Math.min(...rects.map(r=>r.width))<1);
   const whole=await dock.boundingBox();
   assert.ok(rects[0].x-whole.x<=10&&whole.x+whole.width-rects[4].right<=10);
   await dock.getByRole("button",{name:"Bezahlen"}).click();
   await page.getByRole("heading",{name:"Bezahlen",exact:true}).waitFor();
   assert.equal(await dock.getByRole("button",{name:"Bezahlen"}).getAttribute("aria-current"),"page");
  }finally{await context.close();}
 });
});

test("Roth Vegas card preserves the existing QR payload and fits phone and desktop layouts",async()=>{
 const code="SAS-DEMO-00000000";
 const sdk=mockSdk
  .replace('function query(table){','let cardDesign;function query(table){let columns,owner,operation,payload;')
  .replace('select(){return q},eq(){return q}',`select(value){columns=value;return q},eq(column,value){if(column==="user_id")owner=value;return q},
   update(value){operation="update";payload=value;return q},insert(value){operation="insert";payload=value;return q}`)
  .replace('role:"member"','role:window.__cardTestRole')
  .replace('then(resolve,reject){return',`then(resolve,reject){
   if(table==="student_cards"){
    if(operation){
      if((operation==="update"&&(!cardDesign||owner!==identity.id||"display_name" in payload||"class_label" in payload))
        ||(operation==="insert"&&(cardDesign||payload.user_id!==identity.id||payload.display_name!=="SAS-123456"||"class_label" in payload)))
       return Promise.resolve({error:{message:"Invalid card write"}}).then(resolve,reject);
      cardDesign=payload.design;
      return Promise.resolve({data:null,error:null}).then(resolve,reject);
    }
    if(columns!=="design"||owner!==identity.id)
     return Promise.resolve({error:{code:"42501",message:"permission denied for table student_cards"}}).then(resolve,reject);
    if(window.__denyCardDesign)
     return Promise.resolve({error:{code:"42501",message:"private backend detail"}}).then(resolve,reject);
    if(cardDesign===undefined&&window.__cardExisting)cardDesign="classic";
    return Promise.resolve({data:cardDesign?[{design:cardDesign}]:[],error:null}).then(resolve,reject);
   }
   return`)
  .replace('beispiel@example.test','0000000000@accounts.schule-als-staat.invalid')
  .replace('jobs:[]}:[],error:null','jobs:[]}:name==="my_short_login_id"?"SAS-123456":name==="create_attendance_pass"?"SAS-ATT-TEST":name==="my_student_card_code"?'+JSON.stringify(code)+':[],error:name==="my_student_card_code"&&window.__rejectPersonalQr?{message:"backend detail"}:null');
 // The browser test needs only the generator boundary; screenshots may use the real library.
 const qr=process.env.ROTVEGAS_CARD_SNAPSHOT
  ? readFileSync(resolve(root,"node_modules/qrcodejs/qrcode.js"),"utf8")+
    ';const originalQRCode=window.QRCode;window.QRCode=function(el,opts){window.__cardPayload=opts.text;return new originalQRCode(el,opts);};window.QRCode.CorrectLevel=originalQRCode.CorrectLevel;'
  : 'window.QRCode=function(el,opts){window.__cardPayload=opts.text;const canvas=document.createElement("canvas");canvas.width=opts.width;canvas.height=opts.height;el.append(canvas);};';
 await withBrowser(async(browser,origin)=>{
  for(const width of [320,390,780,1280]){
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<781,hasTouch:width<781});
   const page=await context.newPage();
   const errors=[];
   page.on("pageerror",error=>errors.push(String(error)));
   await page.addInitScript(existing=>{window.__mockLoggedIn=true;window.__cardTestRole="member";window.__cardExisting=existing;},width===390||width===1280);
   await page.route("https://cdn.jsdelivr.net/**",route=>{
    const url=route.request().url();
    return route.fulfill({status:200,contentType:"application/javascript",body:url.includes("supabase.min.js")?sdk:url.includes("qrcodejs")?qr:""});
   });
   await page.goto(origin);
   await page.locator('[data-nav="idcard"]:visible').first().click();
   const card=page.locator(".rot-id");
   await card.locator("canvas").waitFor({state:"attached"});
   assert.match(await page.title(),/Schülerausweis · Roth Vegas/);
   assert.equal(await page.evaluate(()=>window.__cardPayload),code);
   assert.match(await card.innerText(),/Roth Vegas[\s\S]*SAS-123456[\s\S]*12.–16.07.2027/);
   assert.equal(await page.locator('input[name="display_name"],input[name="class_label"]').count(),0);
   await page.locator('select[name="design"]').selectOption("blue");
   await page.getByRole("button",{name:"Design speichern"}).click();
   await page.locator(".rot-id.sas-id-blue canvas").waitFor({state:"attached"});
   await page.getByRole("status").filter({hasText:"Änderung erfolgreich gespeichert."}).waitFor();
   const metrics=await card.evaluate(el=>{
    const bounds=el.getBoundingClientRect();
    const ident=el.querySelector(".rot-id-identity").getBoundingClientRect();
    const qr=el.querySelector(".sas-id-inline-qr"),qrBounds=qr.getBoundingClientRect();
    return {cardWidth:bounds.width, identRight:ident.right, qrLeft:qrBounds.left, qrRight:qrBounds.right,
     cardRight:bounds.right,padding:parseFloat(getComputedStyle(qr).paddingLeft),
     overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};
   });
   assert.ok(metrics.identRight<metrics.qrLeft&&metrics.qrRight<metrics.cardRight&&metrics.padding>=9&&metrics.overflow<=1,JSON.stringify(metrics));
   if(width===390&&process.env.ROTVEGAS_CARD_SNAPSHOT)
    await card.screenshot({path:process.env.ROTVEGAS_CARD_SNAPSHOT,animations:"disabled",scale:"css"});
   await page.getByRole("button",{name:"QR für Guthabenausgabe"}).click();
   await page.locator("#student-id-qr-code canvas").waitFor();
   assert.match(await page.locator("#student-id-qr-code").innerText(),/löst selbst keine Zahlung aus/);
   assert.doesNotMatch(await page.locator(".sas-feedback").innerText(),/gespeichert/);
   await page.getByRole("button",{name:"QR für Anwesenheit"}).click();
   await page.getByText("Anwesenheitskontrolle: 2 Minuten gültig.").waitFor();
   assert.equal(await page.evaluate(()=>window.__cardPayload),"SAS-ATT-TEST");
   await page.evaluate(()=>{window.__rejectPersonalQr=true;});
   await page.locator('select[name="design"]').selectOption("forest");
   await page.getByRole("button",{name:"Design speichern"}).click();
   await page.getByText("QR-Code nicht verfügbar.",{exact:true}).waitFor();
   assert.match(await card.innerText(),/SAS-123456/);
   assert.doesNotMatch(await page.locator("#main-content").innerText(),/backend detail/);
   await page.evaluate(()=>{window.__rejectPersonalQr=false;});
   await page.getByRole("button",{name:"Ausweis neu laden"}).click();
   await card.locator("canvas").waitFor({state:"attached"});
   await page.evaluate(()=>{window.__denyCardDesign=true;});
   await page.locator('[data-nav="idcard"]:visible').first().click();
   await page.locator(".rot-id.sas-id-classic canvas").waitFor();
   await page.getByText("Dein Design konnte nicht geladen werden.",{exact:false}).waitFor();
   assert.equal(await page.locator('select[name="design"]').count(),0);
   assert.doesNotMatch(await page.locator("#main-content").innerText(),/private backend detail|permission denied/i);
   assert.equal(await page.evaluate(()=>window.__cardPayload),code);
   await page.evaluate(()=>{window.__denyCardDesign=false;});
   await page.getByRole("button",{name:"Design erneut laden"}).click();
   await page.locator(".rot-id.sas-id-forest canvas").waitFor();
   await page.getByRole("button",{name:"Design-Galerie"}).click();
   await page.locator(".sas-design-tile .rot-id").first().waitFor();
   assert.equal(await page.locator(".sas-design-tile .rot-id").count(),5);
   assert.equal(await page.locator("#sas-permanent-card-qr").count(),0);
   assert.deepEqual(errors,[]);
   await context.close();
  }
 });
});

test("the original flag is on sign-in; signed-in Start uses a white canvas and no duplicate flag",async()=>{
 await withBrowser(async(browser,origin)=>{
  for (const width of [320,390,1280]){
   for (const loggedIn of [false,true]){
    const context=await browser.newContext({viewport:{width,height:800},isMobile:width<781,hasTouch:width<781});
    const page=await context.newPage();
    await page.addInitScript(active=>{window.__mockLoggedIn=active;},loggedIn);
    await page.route("https://cdn.jsdelivr.net/**",route=>route.fulfill({
     status:200,contentType:"application/javascript",body:route.request().url().includes("supabase.min.js")?mockSdk:""
    }));
    await page.goto(origin);
    const flag=page.getByRole("img",{name:/Flagge von Roth Vegas/});
    if(loggedIn){
     await page.locator("main h1").waitFor({state:"visible"});
     assert.equal(await flag.count(),0);
     assert.equal(await page.locator(".app-shell").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(255, 255, 255)");
     assert.equal(await page.locator(".topbar-name").textContent(),"Roth Vegas");
     if(width<781){
      assert.equal(await page.locator(".topbar-left").evaluate(el=>getComputedStyle(el,"::before").backgroundImage.startsWith("url(")),true);
      assert.equal(await page.locator(".topbar .profile-trigger").isVisible(),false);
      assert.equal(await page.locator(".bottom-nav [data-nav=settings]").isVisible(),true);
     }
    }else{
     await flag.waitFor({state:"visible"});
     const {size,width:flagWidth,height:flagHeight}=await flag.evaluate(async node=>{
     const image=new Image();
     image.src=getComputedStyle(node).backgroundImage.match(/^url\("(.*)"\)$/)?.[1];
     await image.decode();
     const bounds=node.getBoundingClientRect();
     return {size:image.naturalWidth,width:bounds.width,height:bounds.height};
    });
    assert.equal(size,550);
    assert.ok(flagWidth>=60&&flagHeight>=35);
    }
    if(loggedIn&&width<781){
     const active=page.locator(".bottom-button.active");
     assert.equal(await active.getAttribute("aria-current"),"page");
     assert.equal(await active.evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(231, 242, 233)");
     assert.equal(await active.locator(".bottom-icon").evaluate(el=>getComputedStyle(el).color),"rgb(25, 100, 65)");
     assert.equal(await page.locator(".bottom-button:not(.active) .bottom-icon").first().evaluate(el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)");
    }
    if(width===390&&process.env.ROTH_FLAG_PREVIEW){
     await page.screenshot({path:process.env.ROTH_FLAG_PREVIEW+(loggedIn?"-start.png":"-login.png"),animations:"disabled",scale:"css"});
    }
    await context.close();
   }
  }
 });
});

test("admin navigation keeps staff tools but not a personal citizen card",async()=>{
 const sdk=mockSdk.replace('role:"member"','role:"admin"');
 await withBrowser(async(browser,origin)=>{
  for(const width of [320,390,1280]){
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<781,hasTouch:width<781});
   const page=await context.newPage();
   await page.addInitScript(()=>{window.__mockLoggedIn=true;});
   await page.route("https://cdn.jsdelivr.net/**",route=>route.fulfill({
    status:200,contentType:"application/javascript",body:route.request().url().includes("supabase.min.js")?sdk:""
   }));
   await page.goto(origin);
   await page.getByRole("heading",{name:"Verwaltungsübersicht"}).waitFor();
   assert.equal(await page.locator('[data-nav="idcard"],[data-nav="gallery"],[data-nav="cardshop"]').count(),0);
   assert.ok(await page.locator('.admin-overview [data-nav="attendance"]').isVisible());
   if(width<781){
    assert.equal(await page.locator(".bottom-nav [data-nav]").count(),5);
    assert.ok(await page.locator('.bottom-nav [data-nav="admin"]').isVisible());
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),0);
   if(width===390&&process.env.ROTH_ADMIN_PREVIEW)await page.screenshot({path:process.env.ROTH_ADMIN_PREVIEW,scale:"css"});
   await context.close();
  }
 });
});

test("NFC pilot is off by default, never submits a payment when reading a tag",async()=>{
 const requestId="72a34a2a-33bc-473a-8322-c827401f51e1";
 const sdk=mockSdk.replace('role:"member"','role:"cashier"').replace(
  'rpc:async(name)=>({data:name==="my_school_roles"?{operator:false,jobs:[]}:[],error:null})',
  `rpc:async(name,params)=>{
    window.calls=(window.calls||[]).concat(name);
    if(name==="lookup_payment_request")return {data:{id:params.p_request_id,amount_cents:500,note:"Testbestellung",cashier_name:"SAS-123456"},error:null};
    return {data:name==="my_school_roles"?{operator:false,jobs:[]}:[],error:null};
  }`
 );
 await withBrowser(async(browser,origin)=>{
  for(const mode of ["disabled","unsupported","pilot"]){
   const context=await browser.newContext({viewport:{width:390,height:900},isMobile:true,hasTouch:true});
   const page=await context.newPage();
   await page.addInitScript(()=>{window.__mockLoggedIn=true;});
   await page.route("https://cdn.jsdelivr.net/**",route=>route.fulfill({
    status:200,contentType:"application/javascript",body:route.request().url().includes("supabase.min.js")?sdk:""
   }));
   await page.goto(origin);
   await page.locator(".dashboard-intro h1").waitFor();
   await page.evaluate(({mode,requestId})=>{
    if(mode!=="disabled")document.documentElement.dataset.nfcPilot="true";
    window.SAS_NFC={supported:()=>mode!=="unsupported",cancel(){},
     readPaymentLink:async()=>location.origin+"/?pay="+requestId};
   },{mode,requestId});
   await page.locator('.bottom-nav [data-nav="pay"]').click();
   await page.locator("#manual-form").waitFor();
   assert.ok(await page.getByRole("button",{name:"QR-Bild wählen"}).isVisible());
   if(mode==="pilot"){
    await page.getByRole("button",{name:"NFC-Tag lesen"}).click();
    await page.getByRole("heading",{name:"Zahlung prüfen"}).waitFor();
    assert.match(await page.locator("#payment-invoice").innerText(),/SAS-123456/);
    const calls=await page.evaluate(()=>window.calls);
    assert.equal(calls.filter(n=>n==="lookup_payment_request").length,1);
    assert.ok(!calls.includes("settle_payment_request"));
   }else{
    assert.equal(await page.getByRole("button",{name:"NFC-Tag lesen"}).count(),0);
    if(mode==="unsupported")assert.ok(await page.getByText(/NFC ist hier nicht verfügbar/).isVisible());
   }
   await context.close();
  }
 });
});

test("Start puts the student ID first and keeps preview locks out of the action list",async()=>{
 await withBrowser(async(browser,origin)=>{
  const {context,page}=await openPage(browser,origin,320,true);
  try{
   assert.equal(await page.locator("main h1").textContent(),"Start");
   const links=page.locator(".citizen-actions button");
   assert.deepEqual(await links.allTextContents(),["Schülerausweis›"]);
   assert.equal(await page.locator("main .module-tile").count(),0);
   const id=links.first();
   await id.focus();
   assert.ok(await id.evaluate(button=>button.matches(":focus-visible")));
   await page.keyboard.press("Enter");
   await page.getByRole("heading",{name:"Schülerausweis",exact:true}).waitFor();
   await page.getByRole("navigation",{name:"Mobile Hauptnavigation"}).getByRole("button",{name:"Bereiche"}).click();
   await page.getByRole("heading",{name:"Bereiche",exact:true}).waitFor();
   assert.equal(await page.locator("main .portal-directory [data-nav=pay]").isDisabled(),true);
   assert.equal(await page.locator("main .portal-directory [data-nav=idcard]").isEnabled(),true);
   await page.locator(".search-trigger").click();
   const search=page.locator("#portal-search");
   await search.getByRole("searchbox",{name:"Bereiche durchsuchen"}).fill("Schülerausweis");
   assert.equal(await search.locator("[data-nav=idcard]").isVisible(),true);
   assert.equal(await search.locator("[data-nav=pay]").isVisible(),false);

  }finally{await context.close();}
 });
});

test("Bezahlen keeps both fallbacks visible and shows the camera area only on request",async()=>{
 const sdk=mockSdk.replace('role:"member"','role:"cashier"');
 await withBrowser(async(browser,origin)=>{
  const {context,page}=await openPage(browser,origin,390,true,{sdk});
  try{
   await page.locator('main .citizen-actions [data-nav="pay"]').click();
   await page.getByRole("heading",{name:"Bezahlen",exact:true}).waitFor();
   assert.equal(await page.locator("#qr-reader").isVisible(),false);
   assert.equal(await page.getByRole("button",{name:"Stoppen"}).isVisible(),false);
   assert.equal(await page.getByRole("button",{name:"QR-Bild wählen"}).isVisible(),true);
   assert.equal(await page.getByLabel("Zahlungslink oder QR-Inhalt").isVisible(),true);
   assert.equal(await page.getByRole("button",{name:"QR erstellen"}).isVisible(),true);
   await page.evaluate(()=>{
     window.Html5Qrcode=class{
       constructor(id){window.readerWidth=document.getElementById(id).getBoundingClientRect().width;}
       async start(){this.isScanning=true;}
       async stop(){this.isScanning=false;}
       clear(){}
     };
   });
   await page.getByRole("button",{name:"Kamera starten"}).click();
   await page.getByRole("button",{name:"Stoppen"}).waitFor();
   assert.ok(await page.evaluate(()=>window.readerWidth>0));
   await page.getByRole("button",{name:"Stoppen"}).click();
   await page.locator("#qr-reader").waitFor({state:"hidden"});
  }finally{await context.close();}
 });
});
