import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const js=read("physical-card-shop.js"),css=read("physical-card-shop.css");
const migration=read("supabase/migrations/20261104_card_print_shop_three_layers.sql");
test("three flat 0.2mm layers, exactly two filament colors and scannable QR",()=>{
 assert.match(js,/W=214,H=135,P=\.4/);
 assert.match(js,/Two light-blue base layers plus the two flush colours in the top layer/);
 assert.match(js,/box\(meshes\[0\],[\s\S]*?,0,[\s\S]*?,\.4\)/);
 assert.match(js,/box\(meshes\[color\],[\s\S]*?,\.4,[\s\S]*?,\.6\)/);
 assert.match(js,/3D\/3dmodel\.model/);
 assert.match(js,/application\/vnd\.ms-package\.3dmanufacturing-3dmodel\+xml/);
 assert.match(js,/objec[t].+pid="1"/);
 assert.match(js,/const colors=\["#e3eeff","#152941"\]/);
 assert.match(js,/Array\.from\(\{length:2\}/);
 assert.doesNotMatch(js,/base name="Weiss"/);
 assert.match(css,/perspective:900px/);
 assert.match(css,/touch-action:none/);
 assert.match(css,/backface-visibility:hidden/);
 assert.match(js,/stage\.onpointerdown/);
 assert.match(js,/stage\.onpointermove/);
 assert.match(js,/stage\.setPointerCapture/);
 assert.match(js,/cardshop-turn/);
});
test("QR is a genuine generated payload with quiet zone and independent digital scan gate",()=>{
 assert.match(js,/my_printed_card_data/);
 assert.match(js,/admin_printed_card_data/);
 assert.match(js,/^.*SAS-ID:\[a-f0-9\]\{16\}.*$/m);
 assert.match(js,/new QRCode/);
 assert.match(js,/q\._oQRCode\.modules/);
 assert.match(js,/getMatrix\(info\.qr_code\)/);
 assert.ok(js.includes('if(typeof number!=="string"||!/^[0-9]{5}$/.test(number)||record.login_id!==number)throw Error('));
 assert.match(js,/info=\{\.\.\.record,sas_number:number,qr_code:number\};qr=getMatrix\(info\.qr_code\)/);
 assert.doesNotMatch(js,/qr_code:number\|\|record\.qr_code/);
 assert.match(js,/text\(info\.sas_number\|\|info\.login_id/);
 assert.match(js,/x\+\(i\+4\)\*2/);
 assert.match(js,/reader\.scanFile/);
 assert.match(js,/g\.drawImage\(source,x,y,q,q,0,0,q\*8,q\*8\)/);
 assert.match(js,/const colors=\["#e3eeff","#152941"\]/);

 assert.match(js,/value!==info\.qr_code/);
 assert.match(js,/profile\.role!=="admin"\|\|!verified/);
 assert.doesNotMatch(js,/Math\.random\(\).*SAS-ID:/);
});
test("existing static and print QR codes are both recognized by secure school RPCs",()=>{
 assert.match(migration,/short_code text/);
 assert.match(migration,/gen_random_bytes\(8\)/);
 assert.match(migration,/where sc\.code=v_code or sc\.short_code=v_code/);
 assert.match(migration,/where code=v_code or short_code=v_code/);
 assert.match(migration,/sas_private\.decrypt_school_name/);
 assert.match(migration,/revoke all on public\.printed_card_orders from public,anon,authenticated/);
 assert.match(migration,/p_identity_checked is distinct from true/);
 assert.doesNotMatch(migration,/GRANT SELECT ON public\.printed_card_orders TO/);
});
test("admin without student roster membership sees private production order management",async()=>{
 const actions={};
 const host={innerHTML:"",textContent:"",isConnected:true,dataset:{},querySelector:()=>null,
  addEventListener:(k,f)=>{actions[k]=f}};
 const calls=[]; const api={rpc:async(name)=>{calls.push(name);return {data:name==="admin_printed_card_orders_ids"?[]:null,error:null}}};
 const sandbox={window:{},document:{},console};
 vm.runInNewContext(js,sandbox,{filename:"physical-card-shop.js"});
 await sandbox.window.SAS_CARD_SHOP.show({target:host,api,user:{id:"admin-example"},profile:{role:"admin"},page:"cardorders"});
 assert.match(host.innerHTML,/Druckaufträge · Administration/);
 assert.match(host.innerHTML,/Bürgerkennung/);
 assert.match(host.innerHTML,/placeholder="01234" maxlength="5" inputmode="numeric" pattern="\[0-9\]\{5\}"/);
 assert.deepEqual(calls,["admin_printed_card_orders_ids"]);
 assert.match(host.innerHTML,/Noch keine Vormerkungen/);
 assert.doesNotMatch(host.innerHTML,/undefined|SAS-ID:[a-f0-9]/);
 assert.equal(typeof actions.click,"function");
 assert.equal(typeof actions.submit,"function");
});
test("portal limits physical card shop to operators and administration to its own route",()=>{
 const app=read("app.js"),features=read("features.js"),index=read("index.html");
 assert.match(app,/var previewOpenPages=new Set\(\["home","apps","idcard","gallery","settings"\]\)/);
 assert.match(app,/if\(id==="cardshop"\)return operator&&Boolean\(window\.SAS_CARD_SHOP\)/);
 assert.match(app,/state\.page==="cardshop"\|\|state\.page==="cardorders"/);
 assert.match(app,/if\(id==="cardorders"\)return administrator/);
 assert.match(features,/ctx\.schoolRoles\?\.operator&&ctx\.profile\?\.role!=="admin"\?linkPage\("3D-Ausweis bestellen","cardshop"\)/);
 assert.match(features,/current==="shops"&&ctx\.schoolRoles\?\.operator&&ctx\.profile\?\.role!=="admin"/);
 assert.match(index,/physical-card-shop\.js/);
 assert.match(index,/physical-card-shop\.css/);
 assert.match(index,/jszip@3\.10\.1/);
 assert.match(read("scripts/build-worker.mjs"),/physical-card-shop\.js/);
 assert.match(read("scripts/deploy-worker-safe.mjs"),/physical-card-shop\.css/);
 assert.match(read("scripts/build-static.sh"),/physical-card-shop\.js/);
});


test("ordinary members and administrators cannot enter the operator-only card shop directly",async()=>{
 for(const role of ["member","admin"]){
  const host={textContent:"",innerHTML:""};
  const sandbox={window:{},document:{},console};
  vm.runInNewContext(js,sandbox,{filename:"physical-card-shop.js"});
  await sandbox.window.SAS_CARD_SHOP.show({target:host,api:{rpc:async()=>assert.fail("unauthorized RPC")},user:{id:"synthetic"},profile:{role},page:"cardshop",schoolRoles:{operator:role==="admin"}});
  assert.match(host.textContent,/nicht freigegeben/);
 }
});
