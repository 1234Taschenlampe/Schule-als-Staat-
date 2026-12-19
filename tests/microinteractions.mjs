import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const read=n=>readFileSync(new URL("../"+n,import.meta.url),"utf8");
const app=read("app.js"), css=read("mobile-ui.css"), featureCss=read("features.css");
function functions(from,to){
  const start=app.indexOf("  function "+from+"("),end=app.indexOf("  function "+to+"(",start+1);
  assert.ok(start>=0&&end>start);
  return app.slice(start,end);
}
test("mobile indicator moves only between different tabs in the same role's dock",()=>{
  let motion=true, current=null;
  const tab=(nav,left,width=80)=>({
    dataset:{nav},getBoundingClientRect:()=>({left,width}),
    shifts:[],classes:[],style:{setProperty(k,v){this.owner.shifts.push([k,v]);}},
    classList:{add(v){this.owner.classes.push(v);}}
  });
  function dock(nav,left,keys=["home","apps","pay","idcard","settings"],width=80){
    const t=tab(nav,left,width);t.style.owner=t;t.classList.owner=t;
    current={querySelector:()=>t,querySelectorAll:()=>keys.map(nav=>({dataset:{nav}}))};return t;
  }
  const sandbox={window:{matchMedia:()=>({matches:motion})},root:{querySelector:()=>current}};
  vm.runInNewContext(functions("dockSnapshot","mount"),sandbox);
  dock("home",0);const old=sandbox.dockSnapshot();
  const active=dock("pay",160);sandbox.animateDock(old);
  assert.deepEqual(active.shifts,[["--sas-nav-shift","-160px"]]);
  assert.deepEqual(active.classes,["sas-dock-slide"]);
  const same=dock("pay",160);const before=sandbox.dockSnapshot();sandbox.animateDock(before);
  assert.deepEqual(same.classes,[]);
  const otherRole=dock("idcard",160,["home","apps","idcard","settings"]);sandbox.animateDock(old);
  assert.deepEqual(otherRole.classes,[]);
  motion=false;assert.equal(sandbox.dockSnapshot(),null);
  const reduced=dock("apps",80);sandbox.animateDock(old);
  assert.deepEqual(reduced.classes,[]);
  motion=true;dock("home",0,undefined,0);assert.equal(sandbox.dockSnapshot(),null);
});
test("citizen format check keeps leading zeros, states its limits and preserves alternate login",()=>{
  const sandbox={};vm.runInNewContext(functions("updateLoginFormat","showLoginError"),sandbox);
  const hint={textContent:"",valid:false,classList:{toggle(name,value){assert.equal(name,"sas-format-valid");hint.valid=value;}}};
  function check(value,valid){sandbox.updateLoginFormat({value,form:{querySelector:()=>hint}});assert.equal(hint.valid,valid);}
  check("01234",true);assert.match(hint.textContent,/Zugangsdaten werden erst bei der Anmeldung geprüft/);
  for(const value of ["0123","012345","SAS-01234","admin@example.test","VISA-STATION-01",""]){
    check(value,false);assert.match(hint.textContent,/Verwaltungskonten/);
  }
  assert.doesNotMatch(functions("updateLoginFormat","showLoginError"),/fetch\(|rpc\(|signIn/);
});
test("feedback reflects actual request lifecycles and payment settlement remains guarded",()=>{
  assert.match(app,/if\(state\.busy\)return;\s*var pendingConfirm=null/);
  assert.match(app,/pendingConfirm\.disabled=true;\s*pendingConfirm\.setAttribute\("aria-busy","true"\);[^]*?await rpc\("settle_payment_request"/);
  assert.match(app,/await rpc\("settle_payment_request"[^]*?showToast\("Zahlung erfolgreich verbucht\."\)/);
  assert.match(app,/pendingConfirm\.removeAttribute\("aria-busy"\);\s*pendingConfirm\.disabled=false/);
  assert.match(app,/submit\?\.removeAttribute\?\.\("aria-busy"\)/);
  const reports=read("bug-reports.js");
  assert.ok(reports.indexOf('if (!uuid.test(text(id))) throw Error();')<reports.indexOf('receipt.setAttribute("data-sas-accepted", "true")'));
  assert.match(reports,/node\.removeAttribute\("data-sas-accepted"\)/);
  assert.match(reports,/send\.removeAttribute\("aria-busy"\)/);
});
test("motion is optional, finite and versioned without adding runtime dependencies",()=>{
  assert.match(css,/@media \(prefers-reduced-motion:no-preference\)/);
  assert.match(css,/@media \(max-width:780px\) and \(prefers-reduced-motion:no-preference\)/);
  assert.match(featureCss,/@media \(prefers-reduced-motion:no-preference\)/);
  assert.match(featureCss,/sas-loading-shimmer 1\.1s ease-in-out 4/);
  assert.match(css,/button\[aria-busy="true"\]::after/);
  assert.doesNotMatch(css.slice(css.indexOf("/* Small, purposeful feedback")),/infinite/);
  const html=read("index.html");
  for(const file of ["app.js","features.js","features.css","mobile-ui.css","bug-reports.js"])
    assert.ok(html.includes("./"+file+"?v=20261219-microinteractions"),file);
});
