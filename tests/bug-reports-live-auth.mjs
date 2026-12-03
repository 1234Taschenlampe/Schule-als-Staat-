import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {createHmac, randomBytes} from "node:crypto";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import {createServer} from "node:http";
import {dirname, resolve} from "node:path";
import {test} from "node:test";
import {setTimeout as sleep} from "node:timers/promises";
import {chromium} from "playwright";
import {Client} from "pg";

const directory = new URL("../staging/bug-reports/", import.meta.url);
const file = name => readFileSync(new URL(name, directory), "utf8");
const fixture = "rv_bug_auth_fixture";
const fixturePassword = "local-fixture-only";

async function open(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
async function freePort() {
  const server = createServer();
  const url = await open(server);
  await new Promise(done => server.close(done));
  return new URL(url).port;
}
async function ready(base, path) {
  for (let i = 0; i < 80; i++) {
    if ((await fetch(base + path, {signal: AbortSignal.timeout(300)}).catch(() => null))?.ok) return;
    await sleep(100);
  }
  assert.fail("Loopback fixture did not become ready: " + path);
}

const html = `<!doctype html><meta charset="utf-8"><title>Isolierter Kontentest</title>
<form id="login"><label>E-Mail <input type="email" name="email"></label>
<label>Passwort <input type="password" name="password"></label><button>Anmelden</button></form>
<p id="login-status" role="status"></p><main id="host"></main>
<script src="/bug-reports.js"></script><script>
document.querySelector("#login").addEventListener("submit", async event => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const post = (url, body, token) => fetch(url, {method:"POST",
    headers:{"content-type":"application/json", ...(token ? {authorization:"Bearer "+token}: {})},
    body:JSON.stringify(body)});
  const signedIn = await post("/auth/token",{email:values.get("email"),password:values.get("password")});
  if (!signedIn.ok) {document.querySelector("#login-status").textContent="Anmeldung fehlgeschlagen";return;}
  event.target.reset();
  const session = await signedIn.json();
  const auth = {authorization:"Bearer "+session.access_token};
  const profile = await fetch("/rest/profile",{headers:auth});
  const rows = await profile.json();
  if (!profile.ok || !Array.isArray(rows) || rows.length!==1) {
    document.querySelector("#login-status").textContent="Profil fehlt";
    return;
  }
  document.querySelector("#login-status").textContent="Angemeldet";
  window.SAS_BUG_REPORTS.mount({
    host:document.querySelector("#host"), page:"apps", appVersion:"fixture",
    isAdmin:rows[0].role==="admin",
    api:{rpc:async (name,args)=>{
      const response=await post("/rest/rpc/"+name,args,session.access_token);
      const data=response.status===204?null:await response.json();
      return response.ok?{data,error:null}:{data:null,error:data};
    }}
  });
});
</script>`;

test("isolated Chromium uses real Supabase Auth sessions and PostgREST for two role-specific accounts", {
  skip: process.env.RV_BUG_REAL_AUTH !== "1" ? "requires the disposable loopback fixtures" : false,
  timeout: 60000,
}, async () => {
  const dbPort = Number(process.env.RV_BUG_DB_PORT);
  assert.ok(Number.isInteger(dbPort) && dbPort > 0 && dbPort <= 65535);
  const db = new Client({host:"127.0.0.1",port:dbPort,user:fixture,database:fixture,password:fixturePassword,ssl:false});
  const authPort = await freePort(), restPort = await freePort();
  const authOrigin = "http://127.0.0.1:" + authPort;
  const restOrigin = "http://127.0.0.1:" + restPort;
  const secret = randomBytes(32).toString("hex");
  let browser, gateway;
  const children = [];
  function start(bin,args,env) {
    const child=spawn(bin,args,{cwd:dirname(bin),env:{PATH:process.env.PATH,...env},stdio:"ignore"});
    const finished=new Promise(done=>child.once("close",done));
    child.on("error",()=>{});
    children.push({child,finished});
  }
  try {
    await db.connect();
    assert.deepEqual((await db.query("select current_database() db, current_user usr, to_regnamespace('auth') is null fresh")).rows,
      [{db:fixture,usr:fixture,fresh:true}]);
    const uri = (user,pass) => `postgresql://${user}:${pass}@127.0.0.1:${dbPort}/${fixture}`;
    await db.query(`create role anon; create role authenticated; create role service_role; create role postgres;
      create schema auth;
      create function auth.uid() returns uuid language sql stable set search_path = '' as
      $$select nullif(nullif(pg_catalog.current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid$$;
      create table public.profiles(id uuid primary key, role text not null);
      alter table public.profiles enable row level security;
      create policy fixture_own_profile on public.profiles for select to authenticated using (id=auth.uid());
      grant usage on schema auth to authenticated;
      grant select on public.profiles to authenticated;`);
    const authBin = resolve(process.env.RV_BUG_AUTH_BIN);
    const authEnv = {PATH:process.env.PATH,PORT:authPort,API_EXTERNAL_URL:authOrigin,
      GOTRUE_API_HOST:"127.0.0.1",GOTRUE_SITE_URL:authOrigin,GOTRUE_DB_DRIVER:"postgres",
      DATABASE_URL:uri(fixture,fixturePassword)+"?sslmode=disable&search_path=auth%2Cpublic",DB_NAMESPACE:"auth",
      GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:"authenticated",GOTRUE_JWT_DEFAULT_GROUP_NAME:"authenticated",
      GOTRUE_JWT_ADMIN_ROLES:"service_role",
      GOTRUE_EXTERNAL_EMAIL_ENABLED:"true",GOTRUE_DISABLE_SIGNUP:"true",GOTRUE_MAILER_AUTOCONFIRM:"true",GOTRUE_LOG_LEVEL:"error"};
    execFileSync(authBin,["migrate"],{cwd:dirname(authBin),env:authEnv,timeout:12000});
    start(authBin,["serve"],authEnv);
    await ready(authOrigin,"/health");

    const encode = v => Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = encode({alg:"HS256",typ:"JWT"})+"."+encode({role:"service_role",exp:Math.floor(Date.now()/1000)+60});
    const seedToken = unsigned+"."+createHmac("sha256",secret).update(unsigned).digest("base64url");
    const accounts = {};
    for (const role of ["member","admin"]) {
      const account = {email:role+"@fixture.example.test",password:"Fixture-"+randomBytes(20).toString("hex")};
      const response = await fetch(authOrigin+"/admin/users",{method:"POST",
        headers:{"content-type":"application/json",authorization:"Bearer "+seedToken},
        body:JSON.stringify({...account,email_confirm:true}),signal:AbortSignal.timeout(4000)});
      assert.equal(response.status,200,"could not seed isolated "+role);
      const {id} = await response.json();
      assert.match(id,/^[a-f0-9-]{36}$/);
      await db.query("insert into public.profiles values ($1,$2)",[id,role]);
      accounts[role] = account;
    }
    await db.query(file("sql/001_bug_reports.sql"));
    await db.query(file("sql/002_report_pixels.sql"));
    const restPassword = randomBytes(20).toString("hex");
    await db.query(`create role rv_bug_rest noinherit login password '${restPassword}'; grant anon, authenticated to rv_bug_rest;`);
    start(resolve(process.env.RV_BUG_POSTGREST_BIN),[],{
      PGRST_SERVER_HOST:"127.0.0.1",PGRST_SERVER_PORT:restPort,
      PGRST_DB_URI:uri("rv_bug_rest",restPassword),PGRST_DB_SCHEMAS:"public",
      PGRST_DB_ANON_ROLE:"anon",PGRST_DB_CONFIG:"false",PGRST_JWT_SECRET:secret,GHCRTS:"-N2",
    });
    await ready(restOrigin,"/");
    const rpcs=new Set(["submit_bug_report","submit_bug_report_with_pixels","admin_list_bug_reports",
      "admin_get_bug_report_pixels","admin_update_bug_report_status"]);
    const outcome = [];
    gateway = createServer(async (req,res) => {
      try {
        const path = req.url;
        const method = req.method;
        if (method === "GET" && (path === "/" || path === "/bug-reports.js")) {
          res.writeHead(200,{"content-type":path === "/" ? "text/html;charset=utf-8":"text/javascript","cache-control":"no-store"});
          return res.end(path === "/" ? html : file("client/bug-reports.js"));
        }
        let target;
        if (method === "POST" && path === "/auth/token") target = authOrigin+"/token?grant_type=password";
        else if (method === "GET" && path === "/rest/profile") target = restOrigin+"/profiles?select=role";
        else if (method === "POST" && path.startsWith("/rest/rpc/") && rpcs.has(path.slice(10))) target = restOrigin+path.slice(5);
        else {res.writeHead(404);return res.end();}
        const chunks = [];
        let size = 0;
        if (method === "POST") for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024*1024) {res.writeHead(413);return res.end();}
          chunks.push(chunk);
        }
        const headers = {"content-type":"application/json"};
        if (typeof req.headers.authorization === "string") headers.authorization=req.headers.authorization;
        const response=await fetch(target,{method,headers,body:method === "POST"?Buffer.concat(chunks):undefined,
          redirect:"error",signal:AbortSignal.timeout(5000)});
        const bytes=Buffer.from(await response.arrayBuffer());
        let reason = null;
        if (!response.ok) {
          try {
            const cause=JSON.parse(bytes.toString("utf8"));
            const code=cause.code ?? cause.error_code;
            if (typeof code==="string" && /^[a-zA-Z_0-9]{1,50}$/.test(code)) reason=code;
          } catch {}
        }
        outcome.push({path,status:response.status,reason});
        res.writeHead(response.status,{"content-type":"application/json","cache-control":"no-store"});
        res.end(bytes);
      } catch {
        outcome.push({path:String(req.url).slice(0,80),status:500});
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    const origin=await open(gateway);
    browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
    async function login(role) {
      const context=await browser.newContext({viewport:{width:390,height:850}});
      const page=await context.newPage();
      await page.route("**/*",route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      await page.goto(origin);
      await page.getByLabel("E-Mail").fill(accounts[role].email);
      await page.getByLabel("Passwort").fill(accounts[role].password);
      await page.getByRole("button",{name:"Anmelden"}).click();
      await page.getByText("Angemeldet",{exact:true}).waitFor({timeout:8000}).catch(error=>{
        throw new Error(role+" login fixture: "+JSON.stringify(outcome),{cause:error});
      });
      return page;
    }
    const citizen=await login("member");
    assert.equal(await citizen.getByText("Fehlermeldungen verwalten",{exact:true}).count(),0);
    await citizen.getByText("Fehler melden",{exact:true}).click();
    await citizen.getByLabel("Titel").fill("Testmeldung aus dem Browser");
    await citizen.getByLabel("Fehlerbeschreibung").fill("Isolierter Browser-Test mit einem echten Testkonto.");
    const screenshot=await citizen.evaluate(()=>{
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=2;
      const ctx=canvas.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,2,2);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await citizen.locator("input[name=screenshot]").setInputFiles({
      name:"isoliert.png",mimeType:"image/png",buffer:Buffer.from(screenshot,"base64"),
    });
    await citizen.getByRole("img",{name:"Vorschau des ausgewählten Screenshots"}).waitFor();
    await citizen.getByRole("checkbox",{name:/Ich habe Namen/}).check();
    await citizen.getByRole("button",{name:"Meldung senden"}).click();
    await citizen.getByText("Meldung eingegangen.",{exact:false}).waitFor();

    const admin=await login("admin");
    await admin.getByText("Fehlermeldungen verwalten",{exact:true}).click();
    await admin.getByText("Testmeldung aus dem Browser",{exact:true}).waitFor();
    await admin.getByRole("button",{name:"Screenshot prüfen"}).click();
    const view=admin.getByRole("img",{name:"Screenshot zur Fehlermeldung"});
    await view.waitFor();
    assert.deepEqual(await view.evaluate(canvas=>Array.from(canvas.getContext("2d").getImageData(0,0,1,1).data)),[255,0,0,255]);
    await admin.getByLabel("Status",{exact:true}).selectOption("reviewing");
    await admin.getByRole("button",{name:"Bearbeitungsstand speichern"}).click();
    await admin.getByText("Bearbeitungsstand gespeichert.",{exact:true}).waitFor();
    assert.equal((await db.query("select new_status from rv_bug.history")).rows[0].new_status,"reviewing");
  } finally {
    await browser?.close();
    if (gateway?.listening) await new Promise(done=>gateway.close(done));
    await Promise.all(children.map(async ({child,finished})=>{
      if (child.exitCode===null) child.kill("SIGTERM");
      await finished;
    }));
    await db.end();
  }
});
