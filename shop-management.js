(function(){"use strict";
let host,api,actor,selected=null,cart=new Map(),shops=[],activePayment=null,checkoutBusy=false;
function pendingShop(){try{return window.SAS_SALE_RETRY.shop(actor);}catch(_){return null;}}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money=n=>new Intl.NumberFormat("de-DE",{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(n||0)/100);
const cents=x=>{const n=Number(String(x).replace(",","."));if(!Number.isFinite(n)||n<0||n>10000)throw Error("Ungültiger Betrag.");return Math.round(n*100);};
async function rpc(name,params={}){const r=await api.rpc(name,params);if(r.error)throw r.error;return r.data;}
function info(s,error=false){const el=host.querySelector("#shop-message");if(el){el.textContent=s;el.className="sas-feedback"+(error?" error":"");}}
function renderList(){host.innerHTML='<div class="sas-space"><div class="sas-heading"><h1>Shopverwaltung & Inventur</h1><p>Artikel, Lagerbestand, Bar- und QR-Verkäufe. Nur für berechtigte Shopbetreiber.</p></div><section class="sas-panel"><h2>Mein Geschäft auswählen</h2><div class="sas-list">'+(shops.length?shops.map(s=>'<button class="sas-btn soft" type="button" data-shop="'+esc(s.id)+'">'+esc(s.name)+' · '+esc(s.floor_label||"Kein Raum")+'</button>').join(""):'<p class="sas-note">Dir ist noch kein Geschäft zugewiesen.</p>')+'</div></section><p id="shop-message" class="sas-feedback" role="status"></p></div>';
host.querySelectorAll("[data-shop]").forEach(el=>el.addEventListener("click",()=>open(el.dataset.shop).catch(e=>info(e.message,true))));}
async function open(id){const detail=await rpc("shop_catalog",{p_shop_id:id});if(!detail||!detail.shop)throw Error("Kein Zugriff auf diesen Shop.");selected=detail;cart.clear();activePayment=null;const pending=pendingShop();if(pending?.p_shop_id===id)cart=new Map(pending.p_items.map(x=>[x.product_id,x.quantity]));draw();}
function drawPayment(target,requestId,receipt){
  const panel=target.querySelector("#shop-pay-link");panel.replaceChildren();panel.className="shop-payment-result";panel.tabIndex=-1;
  const url=new URL(location.href);url.search="";url.hash="";url.searchParams.set("pay",requestId);
  const title=document.createElement("h3");title.textContent="Dein Zahlungs-QR"+(receipt?.amount_cents?" · Endpreis "+money(receipt.amount_cents)+" (Steuer "+money(receipt.tax_cents||0)+")":"");
  const qr=document.createElement("div");qr.className="code-panel";
  if(window.QRCode){try{new window.QRCode(qr,{text:url.href,width:196,height:196});}catch(_){qr.textContent="QR-Code nicht verfügbar. Verwende den Zahlungslink.";}}
  else qr.textContent="QR-Code nicht verfügbar. Verwende den Zahlungslink.";
  const label=document.createElement("label");label.textContent="Zahlungslink";label.htmlFor="shop-payment-url";
  const field=document.createElement("input");field.id=label.htmlFor;field.className="field";field.readOnly=true;field.value=url.href;
  const copy=document.createElement("button");copy.type="button";copy.className="sas-btn soft";copy.textContent="Link kopieren";
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(url.href);info("Zahlungslink kopiert.");}catch(_){field.focus();field.select();info("Wähle im markierten Link „Kopieren“.");}};
  panel.append(title,qr,label,field,copy);
  return panel;
}
function draw(){const d=selected,p=d.products||[],sales=d.sales||[],unresolved=pendingShop();const netTotal=[...cart].reduce((sum,[id,q])=>sum+q*(p.find(x=>x.id===id)?.price_cents||0),0);const rate=d.tax&&typeof d.tax.enabled==="boolean"&&Number.isInteger(d.tax.rate_basis_points)&&d.tax.rate_basis_points>=0&&d.tax.rate_basis_points<=10000?(d.tax.enabled?d.tax.rate_basis_points:0):null;const levy=rate===null?0:Math.floor((netTotal*rate+5000)/10000);const total=rate===null?0:netTotal+levy;const grossUnit=n=>n+Math.floor((n*(rate||0)+5000)/10000);
const totalUnits=p.reduce((sum,x)=>sum+Number(x.stock||0),0);
const warningItems=p.filter(x=>Number(x.stock||0)<=5);
const summary='<section class="sas-panel sas-stock-summary" aria-label="Inventurübersicht"><h2>Inventur auf einen Blick</h2><div class="sas-stock-stats"><div><strong>'+p.length+'</strong><span>Artikel</span></div><div><strong>'+totalUnits+'</strong><span>Stück auf Lager</span></div><div><strong>'+warningItems.length+'</strong><span>Bestand ≤ 5</span></div></div><button type="button" class="sas-btn soft" id="shop-export">Inventurliste als CSV speichern</button><p class="sas-note">Die Liste enthält nur die Artikel dieses Geschäfts. Lagerbestände werden serverseitig gespeichert.</p></section>';
host.innerHTML='<div class="sas-space"><div class="sas-heading"><h1>'+esc(d.shop.name)+'</h1><p>Raum: '+esc(d.shop.floor_label||"Nicht angegeben")+'</p></div>'+summary+'<section class="sas-panel"><button type="button" class="sas-btn soft" id="shop-back">Andere Geschäfte</button><h2>Artikelbestand</h2><div class="sas-list">'+p.map(x=>'<div class="sas-item"><strong>'+esc(x.name)+'</strong> · '+(rate===null?"Endpreis nicht verfügbar":rate===0?money(x.price_cents)+" Endpreis":money(grossUnit(x.price_cents))+" bei Einzelkauf ("+money(x.price_cents)+" netto)")+' · Lager: '+x.stock+(x.stock<=5?' <span class="sas-stock-low">Bestand prüfen</span>':'')+'<div><button type="button" class="sas-btn soft" data-edit="'+esc(x.id)+'">Bestand / Preis bearbeiten</button> <button type="button" class="sas-btn primary" data-add="'+esc(x.id)+'" '+(x.stock<1?"disabled":"")+'>In Warenkorb</button></div></div>').join("")+'</div><form id="shop-product" class="sas-form"><h3>Artikel hinzufügen / bearbeiten</h3><input type="hidden" name="id"><label class="sas-field"><span>Artikelname</span><input name="name" maxlength="100" required minlength="2"></label><label class="sas-field"><span>Nettopreis</span><input name="price" type="number" min="0" max="10000" step="0.01" required></label><label class="sas-field"><span>Bestand (Inventur)</span><input name="stock" type="number" min="0" max="1000000" step="1" required></label><button type="submit" class="sas-btn primary">Artikel speichern</button></form></section><section class="sas-panel"><h2>Warenkorb · '+(rate===null?"Endpreis nicht verfügbar":money(total)+" Endpreis")+'</h2><p class="sas-note">'+(rate===null?"Steuersatz nicht verfügbar. Geschäft erneut öffnen.":rate===0?"Kein Steueraufschlag.":"Netto "+money(netTotal)+" + "+(rate/100).toLocaleString("de-DE")+" % Steuer "+money(levy)+" = "+money(total)+" Endpreis. Die Steuer wird einmal für den gesamten Warenkorb gerundet.")+'</p><div class="sas-list">'+[...cart].map(([id,q])=>{const item=p.find(x=>x.id===id);return '<div class="sas-item">'+esc(item?.name||id)+' · '+q+' × '+money(item?.price_cents||0)+' netto <button type="button" class="sas-btn soft" data-remove="'+esc(id)+'">Entfernen</button></div>';}).join("")+'</div><button type="button" id="shop-cash" class="sas-btn primary" '+(total<1||total>1000000||rate===null||unresolved?"disabled":"")+'>Barverkauf erfassen</button> <button type="button" id="shop-qr" class="sas-btn primary" '+(total<1||total>1000000||rate===null||unresolved?"disabled":"")+'>QR-Zahlung erstellen</button>'+(unresolved?.p_shop_id===d.shop.id?'<p class="sas-note" role="status">Eine frühere Buchung ist ungeklärt. Nur mit dem ursprünglichen Warenkorb erneut versuchen.</p><button type="button" class="sas-btn primary" id="shop-retry">Ursprüngliche Buchung erneut versuchen</button>':unresolved?'<p class="sas-note">Eine Buchung eines anderen Geschäfts ist ungeklärt. Öffne dieses Geschäft erneut.</p>':'')+'<div id="shop-pay-link"></div><p class="sas-note">Bei Barzahlung wird der Verkauf sofort mit Artikeln gebucht. Bei QR-Zahlung erst nach Freigabe durch den Käufer.</p></section><section class="sas-panel"><h2>Verkäufe & Steuern</h2><p class="sas-note">Steuer: '+(rate===null?"Nicht verfügbar":rate===0?"Deaktiviert":(rate/100).toLocaleString("de-DE")+" % Aufschlag auf den Nettopreis")+'</p><div class="sas-list">'+sales.map(s=>'<div class="sas-item">'+esc(new Date(s.created_at).toLocaleString("de-DE"))+' · '+esc(s.method==="cash"?"Bar":"QR")+' · '+money(s.amount_cents)+' · '+esc(s.refunded?"Erstattet":s.status)+(s.tax_cents?' · Steueranteil '+money(s.tax_cents):'')+'</div>').join("")+'</div></section><p id="shop-message" class="sas-feedback" role="status"></p></div>';
if(activePayment)drawPayment(host,activePayment.payment_request_id,activePayment);
host.querySelector("#shop-back").onclick=renderList;
host.querySelector("#shop-export").onclick=()=>{
 const csvCell=value=>{let v=String(value??"");if(/^\s*[=+@-]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';};
 const rows=[["Artikel","Preis in Cent","Bestand","Aktiv"],...p.map(x=>[x.name,x.price_cents,x.stock,x.active?"Ja":"Nein"])];
 const csv="\uFEFF"+rows.map(cols=>cols.map(csvCell).join(";")).join("\r\n");
 const file=new Blob([csv],{type:"text/csv;charset=utf-8"});
 const address=URL.createObjectURL(file);const link=document.createElement("a");
 link.href=address;link.download="sas-shop-inventur.csv";document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(address),1000);
};
host.querySelectorAll("[data-add]").forEach(e=>e.onclick=()=>{const x=p.find(x=>x.id===e.dataset.add),q=cart.get(x.id)||0;if(q>=x.stock){info("Kein weiterer Bestand.",true);return;}cart.set(x.id,q+1);draw();});
host.querySelectorAll("[data-remove]").forEach(e=>e.onclick=()=>{cart.delete(e.dataset.remove);draw();});
host.querySelectorAll("[data-edit]").forEach(e=>e.onclick=()=>{const x=p.find(x=>x.id===e.dataset.edit),f=host.querySelector("#shop-product");f.elements.id.value=x.id;f.elements.name.value=x.name;f.elements.price.value=(x.price_cents/100).toFixed(2);f.elements.stock.value=x.stock;f.scrollIntoView({behavior:"smooth"});});
host.querySelector("#shop-product").onsubmit=async e=>{e.preventDefault();const f=e.currentTarget;try{await rpc("shop_save_product",{p_shop_id:d.shop.id,p_name:f.elements.name.value,p_price_cents:cents(f.elements.price.value),p_stock:Number(f.elements.stock.value),p_product_id:f.elements.id.value||null});await open(d.shop.id);info("Artikel gespeichert.");}catch(err){info(err.message,true);}};
const checkout=async (method,recovery=null)=>{
 if(checkoutBusy||(!recovery&&(total<1||total>1000000||rate===null)))return;
 if(!recovery&&method==="cash"&&!window.confirm("Tatsächlich erhaltenen Endbetrag "+money(total)+" bestätigen?"))return;
 checkoutBusy=true;
 const target=host, controls=[...target.querySelectorAll("button,input")], lock=controls.filter(el=>!el.disabled);
 lock.forEach(el=>{el.disabled=true;});
 let r;
 try{
  const items=[...cart].map(([product_id,quantity])=>({product_id,quantity}));
  r=await window.SAS_SALE_RETRY.submit(rpc,actor,"shop",recovery||{p_shop_id:d.shop.id,p_items:items,p_method:method,p_expected_gross_cents:total,p_expected_rate_basis_points:rate});
 }catch(err){
  if(target===host&&target.isConnected){if(pendingShop())draw();info(err.message,true);}
  return;
 }finally{checkoutBusy=false;lock.forEach(el=>{if(el.isConnected)el.disabled=false;});}
 if(target!==host||!target.isConnected)return;
 cart.clear();draw();
 const message=(method==="cash"?"Barverkauf gespeichert.":"Zahlungsanforderung erstellt. Erst nach Kundenfreigabe bezahlt.")+" Endbetrag "+money(r.amount_cents)+", Steuer "+money(r.tax_cents||0)+".";
 info(message);
 if(r?.payment_request_id){
  activePayment=r;
  const panel=drawPayment(target,r.payment_request_id,r);
  panel.focus({preventScroll:true});panel.scrollIntoView({block:"start"});
 }
 // A successful write must remain visible even if the follow-up refresh fails.
 // Do not redraw over a just-created QR, a new cart, or a new navigation.
 try{
  const detail=await rpc("shop_catalog",{p_shop_id:d.shop.id});
  if(detail?.shop&&target===host&&target.isConnected&&selected===d&&cart.size===0){
   if(method==="cash"){selected=detail;draw();info(message);}

  }
 }catch(_){}
};
host.querySelector("#shop-cash").onclick=()=>checkout("cash");host.querySelector("#shop-qr").onclick=()=>checkout("qr");
const retry=host.querySelector("#shop-retry");if(retry)retry.onclick=()=>checkout(unresolved.p_method,unresolved);
}
async function show(ctx){host=ctx.target;api=ctx.api;actor=ctx.user.id;host.innerHTML='<p class="sas-note">Geschäfte laden …</p>';const r=await api.from("school_places").select("id,name,floor_label,owner_id,kind").eq("kind","shop").eq("active",true);if(r.error)throw r.error;shops=(r.data||[]).filter(s=>s.owner_id===ctx.user.id||ctx.profile?.role==="admin"||ctx.schoolRoles?.operator);renderList();const pending=pendingShop();if(pending&&shops.some(s=>s.id===pending.p_shop_id))await open(pending.p_shop_id); }
window.SAS_SHOPS={show};
})();