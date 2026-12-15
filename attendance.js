/* SaS ONE – student ID attendance scan. No real money; private, unique Supabase attendance records. */
(function(){
"use strict";
const escape=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let ctx=null,host=null,scanner=null,sessions=[],selected="",status="",pendingCode=null,scanGeneration=0;
async function rpc(name,args={}){const r=await ctx.api.rpc(name,args);if(r.error)throw r.error;return r.data;}
async function stop(){
 scanGeneration++;const c=scanner;scanner=null;if(!c)return;
 try{if(c.isScanning)await c.stop();}catch(e){}
 try{c.clear();}catch(e){}
}
function feedback(message,err=false){
 const n=host?.querySelector("#attendance-feedback");
 if(n){n.className="sas-feedback"+(err?" error":"");n.textContent=message;}
}
function drawCode(node,token){
 if(!node)throw Error("QR-Bereich fehlt.");
 node.replaceChildren();
 if(!window.QRCode)throw Error("QR-Darstellung ist nicht geladen. Bitte die Webseite neu laden.");
 new window.QRCode(node,{text:token,width:220,height:220,colorDark:"#20364f",colorLight:"#ffffff"});
 const meta=document.createElement("p");meta.className="sas-note";meta.textContent="Nur 2 Minuten gültig · Nur einmal nutzbar";
 node.append(meta);
}
async function createStudentPass(api,node){
 const result=await api.rpc("create_attendance_pass");
 if(result.error)throw result.error;
 drawCode(node,result.data);
 return true;
}
async function refreshSessions(){sessions=await rpc("list_attendance_sessions");if(!Array.isArray(sessions))sessions=[];if(!sessions.some(x=>x.id===selected&&x.is_open))selected=sessions.find(x=>x.is_open)?.id||"";}
function paint(){
 const active=sessions.find(x=>x.id===selected&&x.is_open&&Date.parse(x.ends_at)>Date.now());
 host.innerHTML='<div class="sas-space"><div class="sas-heading"><div><span class="sas-kicker">SCHULSTAAT / ANWESENHEIT</span><h1>Anwesenheit kontrollieren</h1><p>Digitaler Zwei-Minuten-QR oder physischer Ausweis mit persönlicher Sichtprüfung.</p></div></div>'+
 '<div class="sas-columns"><section class="sas-panel"><h2>Anwesenheitsliste auswählen</h2><form class="sas-form" id="attendance-new"><label class="sas-field"><span>Bezeichnung, z. B. „Klasse 5a – 1. Stunde“</span><input name="title" minlength="3" maxlength="100" required></label><label class="sas-field"><span>Wie lange bleibt die Liste offen?</span><select name="minutes"><option value="30">30 Minuten</option><option value="60" selected>60 Minuten</option><option value="120">120 Minuten</option><option value="240">4 Stunden</option></select></label><button type="submit" class="sas-btn primary">Neue Liste öffnen</button></form>'+
 '<div class="sas-list attendance-list">'+sessions.map(s=>'<div class="sas-item"><h3>'+escape(s.title)+'</h3><p>'+Number(s.scans||0)+' anwesend · '+(s.is_open?"Offen":"Geschlossen")+'</p><div>'+ (s.is_open?'<button class="sas-btn '+(s.id===selected?"muted":"soft")+'" type="button" data-att-action="select" data-id="'+escape(s.id)+'">Auswählen</button>':'')+
 '<button class="sas-btn soft" type="button" data-att-action="details" data-id="'+escape(s.id)+'">Einträge: '+Number(s.scans||0)+'</button>'+(s.is_open?'<button class="sas-btn soft" type="button" data-att-action="close" data-id="'+escape(s.id)+'">Schließen</button>':'')+'</div></div>').join("")+'</div></section>'+
 '<section class="sas-panel"><h2>Schülerausweis scannen</h2>'+(active?'<p class="sas-note">Aktive Liste: <strong>'+escape(active.title)+'</strong></p>':'<p class="sas-note">Noch keine offene Liste. Du kannst die Kamera testen; es wird dabei keine Anwesenheit gespeichert.</p>')+
 '<div class="verify-camera-area" id="attendance-camera" style="min-height:180px;width:100%"></div><div class="verify-qr-actions"><button type="button" class="sas-btn primary" data-att-action="scan">'+(active?'Kamera starten':'Kamera testen')+'</button><button type="button" class="sas-btn soft" data-att-action="stop">Kamera stoppen</button><button type="button" class="sas-btn soft" data-att-action="file">QR-Bild öffnen</button><input id="attendance-file" type="file" accept="image/*" hidden></div>'+
 '<label class="sas-field"><span><input type="checkbox" id="attendance-physical-confirm"> Karte persönlich geprüft (QR-Code allein genügt nicht)</span></label><p class="sas-note" id="attendance-code-help">Prüfe die Person vor Ort, wenn du eine fünfstellige SAS-Nummer oder einen gedruckten Ausweis verwendest. Gib auch Nullen am Anfang ein.</p><form id="attendance-manual" class="sas-form"><label class="sas-field"><span>SAS-Nummer oder QR-Inhalt eingeben</span><input name="code" aria-describedby="attendance-code-help" enterkeyhint="go" placeholder="SAS-Nummer oder QR-Code" autocapitalize="off" autocomplete="off" spellcheck="false" required></label><button class="sas-btn soft" '+(active?'':'disabled')+'>Code prüfen und Anwesenheit speichern</button></form>'+
 '<div id="attendance-result" class="attendance-result"></div><button type="button" id="attendance-accept" class="sas-btn primary" data-att-action="accept" hidden>Geprüfte Anwesenheit speichern</button><p class="sas-note">Es wird nur eine Anwesenheit pro Schüler und Termin gespeichert. Ein erneuter Scan führt zu keiner zweiten Anwesenheit.</p></section></div><p class="sas-feedback" role="status" aria-live="polite" id="attendance-feedback">'+escape(status)+'</p></div>';
}
function activeSession(id=selected){return sessions.some(s=>s.id===id&&s.is_open&&Date.parse(s.ends_at)>Date.now());}
function normalizeCode(raw){const code=String(raw||"").trim();if(/^[0-9]{5}$/.test(code)||/^SAS-ID:[a-f0-9]{16}(?:[a-f0-9]{32})?$/i.test(code)||/^SAS-ATTEND:[a-f0-9]{64}$/i.test(code)||/^[a-f0-9]{64}$/i.test(code))return code;throw Error("Dieser QR-Code ist kein gültiger Anwesenheits- oder Ausweiscode.");}
function isStatic(code){return /^(?:[0-9]{5}$|SAS-ID:)/i.test(code);}
function resetPending(){pendingCode=null;const b=host?.querySelector("#attendance-accept");if(b)b.hidden=true;const c=host?.querySelector("#attendance-physical-confirm");if(c)c.checked=false;}
async function receiveCode(raw,sessionAtStart,testOnly=false){
 if(testOnly){normalizeCode(raw);feedback("QR-Code erkannt. Kameratest erfolgreich. Es wurde keine Anwesenheit gespeichert.");return;}
 if(selected!==sessionAtStart||!activeSession(sessionAtStart))throw Error("Liste wurde gewechselt oder geschlossen. Bitte erneut scannen.");
 const code=normalizeCode(raw);
 if(isStatic(code)){
  resetPending();pendingCode={code,session:sessionAtStart};const b=host.querySelector("#attendance-accept");if(b)b.hidden=false;
  const area=host.querySelector("#attendance-result");if(area)area.textContent="Ausweis erkannt. Bitte Person vor Ort prüfen und anschließend bestätigen.";
  feedback("Identitätsprüfung erforderlich. Setze das Häkchen und speichere die Anwesenheit.");return;
 }
 await scanCode(code);
}
async function scanCode(code){
 if(!activeSession())throw Error("Bitte zuerst eine offene Liste auswählen.");
 code=normalizeCode(code);
 const physical=isStatic(code);
 const confirm=host?.querySelector("#attendance-physical-confirm");
 if(physical&&!confirm?.checked)throw Error("Für gedruckte Karten muss die Identität vor Ort bestätigt werden.");
 const res=physical?await rpc("scan_printed_card_attendance_ids",{p_code:code,p_session_id:selected,p_identity_checked:true}):await rpc("scan_attendance_pass_ids",{p_code:code,p_session_id:selected});
 if(physical)resetPending();
 const area=host?.querySelector("#attendance-result");
 if(area)area.innerHTML='<div class="verify-success"><div class="verify-checkmark">✓</div><h2>'+escape(res.already_present?"Bereits eingetragen":"Anwesenheit gespeichert")+'</h2><p>'+escape(res.login_id||"Bürgerkonto")+'</p></div>';
 await refreshSessions();
 const count=sessions.find(x=>x.id===selected)?.scans??0;
 status=(res.already_present?"Kein doppelter Eintrag.":"Erfolgreich eingetragen.")+" Jetzt "+count+" anwesend.";
 feedback(status);
}
function cameraError(e){
 const detail=String(e?.name||"")+" "+String(e?.message||e||"");
 if(/NotAllowed|Permission|denied/i.test(detail))return "Kamerazugriff wurde verweigert. Erlaube die Kamera für diese Webseite in den Browser-Einstellungen.";
 if(/NotFound|DevicesNotFound/i.test(detail))return "Keine Kamera gefunden. Verwende alternativ QR-Bild öffnen.";
 if(/NotReadable|TrackStart|in use/i.test(detail))return "Kamera ist belegt. Schließe andere Kamera-Apps und versuche es erneut.";
 return "Kamera konnte nicht gestartet werden. Öffne das Portal direkt im Browser über HTTPS oder verwende QR-Bild öffnen.";
}
async function scanCamera(){
 if(!window.Html5Qrcode)throw Error("Die Kamerabibliothek ist nicht verfügbar. Bitte lade die Seite neu.");
 if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error("Dieser Browser unterstützt hier keinen Kamerazugriff. Öffne das Portal direkt über HTTPS oder importiere ein QR-Bild.");
 if(scanner)await stop();
 resetPending();
 const currentHost=host,sessionAtStart=selected,testOnly=!activeSession(sessionAtStart),generation=++scanGeneration;
 const el=currentHost?.querySelector("#attendance-camera");
 if(!el?.isConnected)throw Error("Kamerabereich ist nicht verfügbar. Öffne Anwesenheit erneut.");
 let processing=false;
 const config={fps:10};
 const stillCurrent=()=>generation===scanGeneration&&host===currentHost&&currentHost.isConnected;
 const onResult=async result=>{
  if(processing||!stillCurrent())return;processing=true;
  await stop();
  if(host!==currentHost||!currentHost.isConnected)return;
  try{await receiveCode(result,sessionAtStart,testOnly);}catch(e){feedback(e.message||String(e),true);}
 };
 const choices=[{facingMode:{ideal:"environment"}},{facingMode:"user"}];let last;
 for(const choice of choices){
  if(!stillCurrent())return;
  const c=new window.Html5Qrcode(el.id);scanner=c;
  try{
   await c.start(choice,config,onResult,()=>{});
   if(!stillCurrent()){try{if(c.isScanning)await c.stop();c.clear();}catch(_){}return;}
   if(!processing)feedback(testOnly?"Kamera aktiv (Testmodus). Es wird keine Anwesenheit gespeichert.":"Kamera aktiv. Scanne einen Ausweis.");
   return;
  }catch(e){
   last=e;if(scanner===c)scanner=null;
   try{if(c.isScanning)await c.stop();c.clear();}catch(_){}
   if(/NotAllowed|Permission|denied/i.test(String(e?.name||"")+" "+String(e?.message||e)))break;
  }
 }
 if(stillCurrent())throw Error(cameraError(last));
}
async function scanImage(file){
 if(!file)return;
 if(!window.Html5Qrcode)throw Error("QR-Bibliothek nicht verfügbar.");
 if(file.size>15*1024*1024)throw Error("QR-Bild ist größer als 15 MB.");
 await stop();resetPending();
 const currentHost=host,sessionAtStart=selected,testOnly=!activeSession(sessionAtStart),generation=++scanGeneration;
 const c=new window.Html5Qrcode("attendance-camera");scanner=c;
 let decoded;
 try{decoded=await c.scanFile(file,true);}finally{if(scanner===c)scanner=null;try{c.clear();}catch(_){}}
 if(generation!==scanGeneration||host!==currentHost||!currentHost.isConnected)return;
 await receiveCode(decoded,sessionAtStart,testOnly);
}
async function show(context){
 await stop();
 ctx=context;host=context.target;pendingCode=null;
 if(!host)throw Error("Anwesenheitsbereich fehlt.");
 if(context.profile?.role!=="admin"&&!context.schoolRoles?.can_check_attendance){
   host.innerHTML='<div class="sas-space"><section class="sas-panel"><h2>Kein Zugriff</h2><p>Nur berechtigte Anwesenheitskontrolleure dürfen die Listen führen.</p></section></div>';return;
 }
 host.textContent="Anwesenheitslisten werden geladen …";
 await refreshSessions();paint();
 if(host.dataset.attBound)return;
 host.dataset.attBound="1";
 host.addEventListener("change",async e=>{if(e.target.id!=="attendance-file")return;const file=e.target.files?.[0];e.target.value="";try{await scanImage(file);}catch(err){feedback(err.message||String(err),true);}});
 host.addEventListener("submit",async e=>{
  const form=e.target.closest("#attendance-new,#attendance-manual");if(!form)return;
  e.preventDefault();e.stopPropagation();
  const b=form.querySelector('button[type="submit"],button:not([type])');if(b)b.disabled=true;
  try{
    const d=new FormData(form);
    if(form.id==="attendance-new"){
      await stop();
      selected=await rpc("open_attendance_session",{p_title:String(d.get("title")||"").trim(),p_minutes:Number(d.get("minutes")||60)});
      await refreshSessions();paint();feedback("Anwesenheitsliste geöffnet. Du kannst jetzt die Kamera starten und Anwesenheiten erfassen.");
    }else {await stop();await receiveCode(String(d.get("code")||"").trim(),selected,false);}
  }catch(err){feedback(err.message||String(err),true);}
  finally{if(b)b.disabled=false;}
 });
 host.addEventListener("click",async e=>{
   const b=e.target.closest("[data-att-action]");if(!b)return;
   e.preventDefault();e.stopPropagation();if(b.disabled)return;
   const action=b.dataset.attAction,id=b.dataset.id;
   b.disabled=true;
   try{
     if(action==="stop"){await stop();feedback("Kamera gestoppt.");}
     else if(action==="scan")await scanCamera();
     else if(action==="file"){host.querySelector("#attendance-file")?.click();}
     else if(action==="accept"){if(!pendingCode||pendingCode.session!==selected)throw Error("Bitte zuerst einen Ausweis scannen.");await scanCode(pendingCode.code);}
     else if(action==="select"){await stop();resetPending();selected=id;paint();}
     else if(action==="details"){
       const students=await rpc("attendance_session_roster_ids",{p_session_id:id});
       const area=host?.querySelector("#attendance-result");
       if(area){
         const list=Array.isArray(students)?students:[];
         area.innerHTML='<div class="sas-item"><h3>Anwesenheitsliste · '+list.length+' Personen</h3>'+
           (list.length?'<div class="sas-list">'+list.map((p,i)=>'<div class="sas-item"><strong>'+(i+1)+'. '+escape(p.login_id||"Bürgerkonto")+'</strong>'+'<p>'+escape(new Date(p.scanned_at).toLocaleString("de-DE",{dateStyle:"short",timeStyle:"short"}))+'</p></div>').join("")+'</div>':'<p>Es sind noch keine Schüler eingetragen.</p>')+'</div>';
         area.scrollIntoView({behavior:"smooth",block:"nearest"});
       }
       feedback("Teilnehmerliste geladen. Nur berechtigtes Schulpersonal kann sie einsehen.");
     }
     else if(action==="close"){
       if(!confirm("Diese Anwesenheitsliste schließen? Danach sind keine neuen Scans mehr möglich."))return;
       await rpc("close_attendance_session",{p_session_id:id});
       await stop();resetPending();await refreshSessions();paint();feedback("Liste geschlossen.");
     }
   }catch(err){feedback(err.message||String(err),true);}finally{b.disabled=false;}
 });
}
window.SAS_ATTENDANCE={show,stop,createStudentPass};
})();