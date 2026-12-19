
(function () {
  "use strict";
  var cfg=window.NV_CONFIG||{}, root=document.getElementById("app"), toasts=document.getElementById("toast-root");
  var ready=Boolean(cfg.supabaseUrl&&cfg.supabaseAnonKey&&window.supabase&&window.supabase.createClient);
  // Send only approved read-only RPCs through same-origin Overlord.
  // Auth, personal tables, payment writes and all other operations remain on
  // Supabase with their existing authorization and RLS protections.
  var safeRpc=new Set([]); // Restore direct authenticated Supabase RPC until gateway integration is fixed.
  function sasGatewayFetch(input,options){
    var originalUrl=typeof input==="string"?input:input?.url||"";
    var url;
    try{url=new URL(originalUrl);}catch{return fetch(input,options);}
    if(url.origin===cfg.supabaseUrl &&
       url.pathname.startsWith("/rest/v1/rpc/") &&
       safeRpc.has(url.pathname.split("/").pop()) &&
       String(options?.method||"POST").toUpperCase()==="POST" &&
       (!options?.body||options.body==="{}")){
      return fetch(location.origin+"/api/v1/rpc/"+url.pathname.split("/").pop(),options);
    }
    return fetch(input,options);
  }
  var api=ready?window.supabase.createClient(cfg.supabaseUrl,cfg.supabaseAnonKey,{
    global:{fetch:sasGatewayFetch}
  }):null;
  var state={user:null,profile:null,wallet:null,ledger:[],cash:[],requests:[],users:[],polls:[],pollResults:[],schoolRoles:{operator:false,jobs:[]},page:"home",active:null,invoice:null,scanner:null,scanning:false,busy:false,editing:false,legalStatus:null,deletionStatus:null,deletionRequests:[],showDeletionForm:false,deletionStage:1,deletionReadToEnd:false,recovering:/(?:^|[&#?])type=recovery(?:&|$)/.test(location.hash)};
  var supportAccount=null;
  var deepLink=new URLSearchParams(location.search).get("pay");
  var openPortalAfterLogin=false; // No old V3 demo portal; all live features are integrated.
  if(deepLink)state.page="pay";
  var units=String(cfg.currencyLabel||"Einheiten");
  var navs=[["home","Start"],["wallet","Mein Konto"],["pay","Bezahlen"],["register","Kasse"],["history","Verlauf"],["votes","Abstimmungen"],["settings","Einstellungen"]];
  if(window.SAS_FEATURES)navs.splice(navs.length-1,0,...window.SAS_FEATURES.navigation.map(function(n){return [n[0],n[1]];}));
  if(window.SAS_SCHOOL_ROLES)navs.splice(navs.length-1,0,["roles","Berufe & Rollen"]);
  navs.splice(navs.length-1,0,["myjob","Mein Beruf"],["applications","Meine Anträge"],["updates","Mitteilungen"]);
  if(window.SAS_ADMIN_CREDIT)navs.splice(navs.length-1,0,["admincredit","Geld ausgeben"]);
  if(window.SAS_SHOPS)navs.splice(navs.length-1,0,["shopmanage","Shopverwaltung"]);
  if(window.SAS_CARD_SHOP)navs.splice(navs.length-1,0,["cardshop","3D-Ausweis-Shop"],["cardorders","Druckaufträge"]);
  if(window.SAS_ATTENDANCE)navs.splice(navs.length-1,0,["attendance","Anwesenheitskontrolle"]);
  if(window.SAS_WORK_HOURS)navs.splice(navs.length-1,0,["workhours","Arbeitszeit"]);
  function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
  // Technical Supabase Auth aliases are not deliverable e-mail addresses.
  function accountDisplay(email){
    var value=String(email||"").trim();
    var citizen=/^([a-z0-9]{10})@accounts\.schule-als-staat\.invalid$/i.exec(value);
    return citizen?{label:"Bürgerkennung",value:"SAS-"+citizen[1].toUpperCase()}:{label:"Konto",value:"Verwaltung"};
  }
  function cashFmt(v){return new Intl.NumberFormat("de-DE",{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(v||0)/100)+" "+esc(units);}
  function time(v){return new Intl.DateTimeFormat("de-DE",{dateStyle:"medium",timeStyle:"short"}).format(new Date(v));}
  function adminOrCashier(){return state.profile&&["admin","cashier"].includes(state.profile.role);}
  function roleLabel(){if(state.profile&&state.profile.role==="admin")return "Administration";if(state.schoolRoles?.operator)return "Operator";return {cashier:"Kassenpersonal",member:"Mitglied"}[state.profile&&state.profile.role]||"Mitglied";}
  function showToast(message,isError){
    toasts.querySelectorAll(".toast").forEach(function(t){t.remove();});
    var el=document.createElement("div");
    el.className="toast"+(isError?" err":"");
    el.textContent=String(message);
    toasts.appendChild(el);
    setTimeout(function(){if(el.isConnected)el.remove();},5500);
  }
  function friendlyAuthError(e){
    var code=String(e&&e.code||"").toLowerCase();
    var original=String(e&&e.message||e||"");
    var message=original.toLowerCase();
    if(code==="invalid_credentials"||/invalid login credentials/.test(message))return "Kennung oder Passwort ist falsch. Bitte überprüfe deine Zugangsdaten.";
    if(code==="email_not_confirmed"||/email not confirmed/.test(message))return "Dieses Konto ist noch nicht zur Anmeldung freigeschaltet. Bitte wende dich an die Schulverwaltung.";
    if(code==="over_email_send_rate_limit"||/email rate limit exceeded/.test(message))return "Die Anmeldung ist vorübergehend nicht verfügbar. Bitte informiere die Schulverwaltung.";
    if(code==="over_request_rate_limit"||/for security purposes.*after \d+ seconds|rate limit exceeded/.test(message))return "Zu viele Versuche hintereinander. Bitte warte kurz, bevor du es erneut versuchst.";
    if(code==="user_already_exists"||/user already registered/.test(message))return "Konto bereits vergeben. Bitte melde dich an.";
    return original;
  }
  var reportContext=null,lastReportError=null,disposeBugReports=null;
  function bugReportsEnabled(){return document.documentElement?.dataset?.bugReportsPilot==="true"&&!!window.SAS_BUG_REPORTS;}
  function reportLink(){return bugReportsEnabled()&&state.user&&state.profile?'<section class="card"><h2>Hilfe und Feedback</h2><button class="btn" type="button" data-nav="bugreport">Fehler melden</button></section>':"";}
  function fail(e){if(bugReportsEnabled()&&state.user&&globalThis.crypto?.randomUUID){lastReportError={id:crypto.randomUUID(),page:state.page,user:state.user.id};}showToast(friendlyAuthError(e),true);}
  function signupAccountExists(result){
    // Supabase Auth owns email uniqueness. Never expose auth.users to anonymous clients.
    var err=result&&result.error;
    var code=String(err&&err.code||"").toLowerCase();
    var message=String(err&&err.message||"").toLowerCase();
    if(["user_already_exists","email_exists","user_already_registered"].includes(code))return true;
    if(/user already registered|already registered|email already (exists|in use)|email address already in use|bereits registriert/.test(message))return true;
    var auth=result&&result.data;
    return !!(!err&&auth&&!auth.session&&auth.user&&Array.isArray(auth.user.identities)&&auth.user.identities.length===0);
  }

  function header(section,title,text){return '<div class="page-heading">'+(section?'<div class="eyebrow">'+section+'</div>':'')+'<h1>'+title+'</h1><p class="lead">'+text+'</p></div>';}
  function btn(title,key,alt){return '<button type="button" class="btn '+(alt||"primary")+'" data-action="'+key+'">'+title+'</button>';}
  function info(text,warning){return '<div class="info '+(warning?"warning":"")+'">'+text+'</div>';}
  function amount(x){
    var raw=String(x||"").trim();
    if(!/^\d{1,5}(?:[.,]\d{1,2})?$/.test(raw))throw Error("Bitte einen Betrag mit höchstens zwei Nachkommastellen eingeben.");
    var parts=raw.replace(",",".").split("."),c=Number(parts[0])*100+Number((parts[1]||"").padEnd(2,"0"));
    if(!Number.isSafeInteger(c)||c<1||c>1000000)throw Error("Betrag muss zwischen 0,01 und 10.000,00 liegen.");
    return c;
  }
  async function rpc(name,params){if(!api)throw Error("Backend nicht verbunden");var r=await api.rpc(name,params);if(r.error)throw r.error;return r.data;}
  async function claimDesignatedAdmin(){
    // The database function only reports whether this authenticated user is already an admin.
    // Registration never assigns admin rights based solely on a claimed email address.
    return rpc("claim_initial_admin",{});
  }
  // UX gate only. Database authorization must independently require AAL2.
  var mfaGate="",mfaDispose=null,authEpoch=0;
  // Memory only: distinguish duplicate focus notifications from a replaced session.
  var lastSessionToken=null;
  function clearMfa(){
    var dispose=mfaDispose;mfaDispose=null;
    if(dispose)dispose();
  }
  async function checkAdminMfa(){
    try{
      var assurance=await api.auth.mfa.getAuthenticatorAssuranceLevel();
      var factors=await api.auth.mfa.listFactors();
      var level=assurance.data,all=factors.data?.all;
      if(assurance.error||factors.error||!Array.isArray(all)||
         !["aal1","aal2"].includes(level?.currentLevel)||!["aal1","aal2"].includes(level?.nextLevel))return "error";
      if(level.currentLevel==="aal2")return "";
      if(all.some(function(f){return f.status==="verified"&&f.factor_type==="totp";}))return "challenge";
      if(level.nextLevel==="aal2"||all.some(function(f){return f.status==="verified";}))return "error";
      return ""; // Setup remains optional until the first verified factor.
    }catch(_){return "error";}
  }
  function mountAdminMfa(mode){
    var host=document.getElementById("sas-admin-mfa"),epoch=authEpoch,id=state.user.id;
    function current(){return epoch===authEpoch&&state.user?.id===id&&host.isConnected;}
    function unavailable(){
      host.innerHTML='<h2>Zwei-Faktor-Anmeldung nicht verfügbar</h2><p>Bitte versuche es erneut.</p>'+
        '<button type="button" class="btn" id="sas-mfa-retry">Erneut versuchen</button> '+btn("Abmelden","logout");
      host.querySelector("#sas-mfa-retry").onclick=function(){location.reload();};
    }
    if(mode==="error"||!window.SAS_ADMIN_MFA)return unavailable();
    try{
      mfaDispose=window.SAS_ADMIN_MFA.mount({
        api:api,host:host,mode:mode,isCurrent:current,
        onSignOut:function(){if(current())return action("logout");},
        onVerified:async function(){
          if(!current())return;
          try{
            var result=await api.auth.getSession();
            if(!current())return;
            if(result.error||result.data.session?.user?.id!==id)throw Error();
            var assurance=await api.auth.mfa.getAuthenticatorAssuranceLevel();
            if(!current())return;
            if(assurance.error||assurance.data?.currentLevel!=="aal2")throw Error();
            lastSessionToken=result.data.session.access_token||null;
            state.user=result.data.session.user;
            clearMfa();mfaGate="loading";render();
            await fetchData();
            if(epoch!==authEpoch||state.user?.id!==id)return;
            if(mode==="challenge")restorePage();
            render();
            if(!mfaGate&&mode==="challenge"){
              if(tutorialCanStart())void window.SAS_TUTORIAL.start(api,id,tutorialOptions());
              void openDeepLinkedPayment().catch(fail);
            }
          }catch(_){
            if(epoch===authEpoch&&state.user?.id===id){mfaGate="error";render();}
          }
        }
      });
    }catch(_){unavailable();}
  }
  async function fetchData(){
    if(!state.user)return;
    var id=state.user.id,epoch=authEpoch;
    function current(){return epoch===authEpoch&&state.user?.id===id;}
    var profile=await api.from("profiles").select("id,role,vote_eligible,school_verified_at").eq("id",id).single();
    if(!current())return;
    if(profile.error)throw profile.error;
    if(!profile.data?.role)throw Error("Profil nicht verfügbar.");
    var gate=profile.data.role==="admin"?await checkAdminMfa():"";
    if(!current())return;
    if(gate){var wasOpen=!!state.profile&&!mfaGate;mfaGate=gate;if(wasOpen)render();return;}
    var rows=await Promise.all([
      profile,
      api.from("wallets").select("balance_cents").eq("user_id",id).single(),
      api.from("wallet_ledger").select("*").order("created_at",{ascending:false}).limit(60),
      api.from("cash_sales").select("*").order("created_at",{ascending:false}).limit(50),
      api.from("payment_requests").select("*").order("created_at",{ascending:false}).limit(50)
    ]);
    rows.forEach(function(row){if(row.error)throw row.error;});
    var pending={active:state.active};
    async function read(name,args){
      if(!current())throw Error("Anmeldung geändert.");
      return rpc(name,args);
    }
    // Publish a complete snapshot only if the original session still owns this request.
    await fillAccountSnapshot(pending,rows,read);
    if(!current())return;
    Object.assign(state,pending);
    mfaGate="";
  }
  async function fillAccountSnapshot(state,rows,rpc){
    state.profile=rows[0].data;state.legalStatus=await rpc('school_legal_status',{});state.deletionStatus=await rpc('my_school_deletion_status',{});if(state.profile){
      state.profile.identity_scheme="unavailable";
      state.profile.sas_number=null;
      state.profile.display_name=state.profile.role==="admin"?"Verwaltung":"Kennung nicht verfügbar";
      if(state.profile.role!=="admin"){
        try{
          var identity=await rpc("my_sas_identity",{});
          if(identity?.scheme==="number"&&/^[0-9]{5}$/.test(identity.identifier)){
            state.profile.identity_scheme="number";
            state.profile.sas_number=identity.identifier;
            state.profile.display_name=identity.identifier;
          }else if(identity?.scheme==="legacy"&&/^SAS-(?:[0-9]{6}|[A-Z2-9]{10})$/.test(identity.identifier)){
            state.profile.identity_scheme="legacy";
            state.profile.display_name=identity.identifier;
          }
        }catch(e){ /* Fail closed: never reveal the technical login alias. */ }
      }
    }state.wallet=rows[1].data;state.ledger=rows[2].data||[];state.cash=rows[3].data||[];state.requests=rows[4].data||[];
    if(state.active)state.active=state.requests.find(function(x){return x.id===state.active.id;})||state.active;
    state.schoolRoles=await rpc("my_school_roles",{})||{operator:false,jobs:[]};
    try{state.taxSettings=await rpc("sas_school_tax_settings",{});}catch(_){state.taxSettings=null;}
    state.taxSummary=null;
    if(state.profile.role!=="member"||state.schoolRoles?.operator||state.schoolRoles?.jobs?.length){try{state.taxSummary=await rpc("my_school_tax_summary",{});}catch(_){}}
    state.users=state.profile.role==="admin"?await rpc("admin_list_user_ids",{}):[];
    state.deletionRequests=state.profile.role==="admin"?await rpc("admin_list_school_deletion_requests",{}):[];
    state.polls=state.profile.role==="admin"?await rpc("poll_catalog",{}):[];
    state.pollResults=state.profile.role==="admin"?await rpc("admin_poll_results",{}):[];
  }
  var refreshPending=false;
  async function refresh(silent){
    if(mfaGate||!state.user||state.busy||state.scanning||refreshPending)return;
    refreshPending=true;
    var requestedPage=state.page;
    try{
      await fetchData();
      if(state.page===requestedPage&&(!silent||(!state.editing&&!document.querySelector("dialog[open]")&&["home","wallet","history","votes"].includes(state.page)))){
        if(silent&&window.scrollY>40)return;
        var scroll=window.scrollY;render();
        if(silent&&scroll>0)requestAnimationFrame(function(){window.scrollTo({top:scroll,behavior:"instant"});});
      }
    }catch(e){if(!silent)fail(e);}
    finally{refreshPending=false;}
  }
  var groups=[
    ["Mein Bereich",["idcard","gallery","cardshop","applications","updates","workhours","myjob","wallet","pay","history"]],
    ["Schulleben",["bulletin","blog","events","lost"]],
    ["Organisation",["map","rooms","shops","shopmanage","jobs"]],
    ["Staat & Mitbestimmung",["votes","laws","parties","courts"]],
    ["Verwaltung",["overlord","register","admincredit","attendance","roles","admin","itsupport","settings"]]
  ];
  var descriptions={tax:"Steuern, Barabrechnungen und Rückbuchungen verwalten",bugreport:"Einen Fehler im Portal melden",cardorders:"Druckaufträge für andere Bürgerkonten verwalten",itsupport:"Schülerkonten finden und Startpasswörter ausgeben",cardshop:"Gedruckten Schülerausweis ansehen und vormerken",applications:"Status deiner Shop-, Raum- und Berufsanträge",updates:"Aktuelle Antragsstände und Veranstaltungen",overlord:"API-Schutz und Serverstatus (Admin)",admincredit:"Schulwährung per Ausweis-QR gutschreiben",workhours:"Arbeitszeit 12.–16. Juli 2027 per QR-Code erfassen",roles:"Schulberufe und Operatorrechte vergeben",attendance:"Anwesenheit per Schülerausweis scannen",home:"Ausweis, Kontostand und Mitteilungen",idcard:"Persönlicher Schülerausweis mit QR-Code",gallery:"Ausweisdesign auswählen",wallet:"Guthaben und Kontobewegungen",pay:"QR-Code scannen und Betrag prüfen",history:"Digitale Buchungen und Bargeld",bulletin:"Aktuelle Bekanntmachungen",blog:"Beiträge aus dem Projekt",events:"Termine und Anmeldungen",lost:"Verlorenes suchen, Gefundenes melden",map:"Schulplan: vier Shops pro Klassenzimmer",rooms:"Raumreservierungen anfragen",shops:"Geschäfte und Kassen",jobs:"Aufgaben finden und sich bewerben",votes:"Aktuelle und abgeschlossene Abstimmungen",laws:"Regeln und Verordnungen nachlesen",parties:"Mitteilungen der Parteien",courts:"Öffentliche Gerichtsbekanntmachungen",register:"Zahlungs-QR und Link erstellen, Bargeld erfassen",admin:"Guthaben, Rollen und Stimmrecht verwalten",settings:"Profil, Passwort und Geräte"};
  var iconPaths={applications:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5',updates:'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 20h4',overlord:'M4 4h16v16H4z M8 16l3-4 3 2 3-5',guestvisa:"M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5",admincredit:"M12 2v20 M17 6H9a4 4 0 0 0 0 8h6a4 4 0 0 1 0 8H6",myjob:'M3 7h18v14H3z M8 7V3h8v4 M3 12h18',shopmanage:'M3 7h18 M5 7V4h14v3 M5 7v14h14V7 M9 12h6 M9 16h6',workhours:'M12 3v9l4 2 M21 12a9 9 0 1 1-9-9',roles:'M4 6h16 M4 12h16 M4 18h16 M6 8h3 M6 14h3',attendance:'M3 8V4h5 M16 4h5v4 M21 16v5h-5 M8 21H3v-5 M9 12l2 2 4-4',home:'M3 10l9-7 9 7v11H3z M9 21v-8h6v8',idcard:'M3 5h18v14H3z M7 9h3v4H7z M14 9h4 M14 13h4 M7 16h11',gallery:'M4 4h16v16H4z M8 8h3v3H8z M4 16l5-4 4 3 3-2 4 3',visa:'M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h3',wallet:'M3 6h17v14H3z M3 6V4h14 M15 11h6v5h-6z',pay:'M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M8 10h3v3H8z M14 10h2 M14 14h3 M8 16h3',history:'M3 11a9 9 0 1 1 2 7 M3 4v7h7 M12 7v5l3 2',bulletin:'M4 5h16v14H4z M8 9h8 M8 13h5 M8 19v3 M16 19v3',blog:'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',events:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h2 M14 14h2',lost:'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14 M15 15l6 6 M7 10h6 M10 7v6',map:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16',rooms:'M5 3h14v18H5z M9 3v18 M14 12h1',shops:'M3 9l2-6h14l2 6 M3 9v3h18V9 M5 12v9h14v-9 M9 21v-6h6v6',jobs:'M3 7h18v14H3z M8 7V3h8v4 M3 12h18 M10 12v3h4v-3',votes:'M5 4h14v17H5z M8 8l2 2 5-5 M8 14h8 M8 17h5',laws:'M4 4h7v16H4z M13 4h7v16h-7z M7 8h1 M16 8h1',parties:'M8 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-3a6 6 0 0 1 12 0v3 M16 4a4 4 0 0 1 0 8 M17 15a5 5 0 0 1 5 5',courts:'M12 3v18 M5 21h14 M4 6h16 M5 6l-3 8h6z M19 6l-3 8h6z',register:'M5 3h14v18H5z M8 6h8v4H8z M8 14h2 M14 14h2 M8 17h2 M14 17h2',settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2',admin:'M12 3l8 3v6c0 5-8 9-8 9S4 17 4 12V6z M9 12l2 2 4-4',apps:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',lock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',search:'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14 M15 15l6 6'};
  navs.push(["apps","Bereiche"],["admin","Administration"],["itsupport","Konten & SaS-IT-Support"],["tax","Staatssteuerkonto"]);
  if(bugReportsEnabled())navs.push(["bugreport","Fehler melden"]);
  function icon(id){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(iconPaths[id]||iconPaths.apps)+'"/></svg>';}
  // Launch preview applies to ordinary members only; existing roles keep their permissions.
  var previewOpenPages=new Set(["home","apps","idcard","gallery","settings"]);
  var previewTeaserPages=new Set(["wallet","pay","history","map","rooms","shops","lost",
    "workhours","myjob","applications","updates","bulletin","blog","events","jobs",
    "laws","parties","courts"]);
  function isPreviewMember(){
    return !!(state.user&&state.profile?.role==="member"&&!state.schoolRoles?.operator&&
      !state.schoolRoles?.can_check_attendance&&!(state.schoolRoles?.jobs?.length));
  }
  function isAdminWorkspace(){return state.profile?.role==="admin";}
  var citizenOnlyPages=new Set(["idcard","gallery","cardshop","wallet","pay","history","myjob","workhours","applications"]);
  var administrationGroups=[
    ["Konten und Rollen",["itsupport","roles","cardorders"]],
    ["Finanzen und Geschäfte",["tax","admin","register","admincredit","shopmanage","shops"]],
    ["Schulbetrieb",["attendance","events","rooms","map","bulletin","blog","lost","updates"]],
    ["Staat und Mitbestimmung",["votes","laws","parties","courts","jobs"]],
    ["System",["overlord","settings"]]
  ];
  function navigationGroups(){
    var g=isAdminWorkspace()?administrationGroups:groups;
    if(!isAdminWorkspace()&&state.schoolRoles?.operator){
      var operational=["attendance","shopmanage","roles","cardshop"];
      g=[["Operator-Aufgaben",operational]].concat(groups.map(function(group){
        return [group[0],group[1].filter(function(id){return !operational.includes(id);})];
      }));
    }
    return bugReportsEnabled()?g.concat([["Hilfe",["bugreport"]]]):g;
  }
  function roleAllowed(id){
    if(id==="bugreport")return !!(state.user&&state.profile&&bugReportsEnabled());
    var administrator=isAdminWorkspace();
    if(administrator&&citizenOnlyPages.has(id))return false;
    var operator=Boolean(state.schoolRoles?.operator);
    if(id==="cardshop")return operator&&Boolean(window.SAS_CARD_SHOP);
    var pupilPages=["home","apps","idcard","gallery","wallet","pay","history","map","rooms","shops","lost","settings","workhours","myjob","applications","updates"];
    // ViSA is paused for all roles, including admins. Keep the implementation for later reuse.
    if(id==="visa"||id==="guestvisa")return false;
    if(id==="votes"&&!administrator)return false;
    if(id==="cardorders")return administrator&&Boolean(window.SAS_CARD_SHOP);
    if(id==="overlord"||id==="admincredit"||id==="admin"||id==="itsupport"||id==="tax")return administrator;
    if(id==="register")return adminOrCashier();
    if(id==="roles")return administrator||operator;
    if(id==="attendance")return administrator||operator||Boolean(state.schoolRoles?.can_check_attendance);
    if(id==="shopmanage")return administrator||operator||Boolean(state.schoolRoles?.jobs?.length);
    if(administrator||operator)return true;
    return pupilPages.includes(id);
  }
  // 26 November 2026 00:00 CET: proposed cutoff for the Nikolausmarkt poll preview.
  // The official school-state launch does not automatically unlock other modules.
  function previewVotingClosed(){return Date.now()>=Date.parse("2026-11-25T23:00:00Z");}
  function previewLocked(id){return isPreviewMember()&&(previewTeaserPages.has(id)&&!previewOpenPages.has(id));}
  function visible(id){return roleAllowed(id)||previewLocked(id);}
  function allowed(id){return roleAllowed(id)&&!previewLocked(id);}
  function label(id){return (navs.find(function(n){return n[0]===id;})||[id,id])[1];}
  function navButton(id,mobile){
    var locked=previewLocked(id),direct=state.page===id;
    var active=direct||(mobile&&(id==="pay"&&["wallet","register","history","shopmanage"].includes(state.page)||
      id==="idcard"&&state.page==="gallery"));
    return '<button type="button" class="'+(mobile?'bottom-button':'nav-button')+
      (active?' active':'')+(locked?' sas-preview-locked':'')+
      '" data-nav="'+id+'"'+(active?' aria-current="'+(direct?'page':'location')+'"':'')+
      (locked?' disabled aria-disabled="true" title="Noch nicht freigeschaltet"':'')+'>'+
      (mobile?'<span class="bottom-icon">'+icon(id)+'</span>':icon(id))+
      '<span class="'+(mobile?'bottom-label':'nav-label')+'">'+esc(mobile?({home:"Start",apps:"Bereiche",idcard:"Ausweis",cardshop:"3D-Ausweis",votes:"Abstimmen",admin:"Finanzen",attendance:"Anwesenheit",settings:"Profil"}[id]||label(id)):label(id))+
      '</span>'+(locked?'<span class="sas-preview-lock" aria-hidden="true">'+icon("lock")+'</span>':'')+'</button>';
  }
  function nav(isMobile){
    if(isMobile){
      // Only actionable destinations belong in the dock. Locked areas stay in the directory.
      var tabs=isAdminWorkspace()?["home","apps","admin","attendance","settings"]:isPreviewMember()?["home","apps","idcard","settings"]:
        ["home","apps","pay","idcard","settings"];
      return tabs.filter(allowed).map(function(id){return navButton(id,true);}).join("");
    }
    return navButton("home")+navigationGroups().map(function(g){return '<div class="nav-group"><div class="nav-kicker">'+g[0]+'</div>'+g[1].filter(visible).map(function(id){return navButton(id);}).join("")+'</div>';}).join("");
  }
  function moduleRow(id){
    var locked=previewLocked(id),description=descriptions[id]||"";
    return '<button type="button" class="module-tile'+(locked?' sas-preview-locked':'')+
      '" data-nav="'+id+'" data-module-search="'+esc((label(id)+' '+description).toLowerCase())+'"'+
      (locked?' disabled aria-disabled="true"':'')+'><span class="module-icon">'+icon(id)+
      '</span><span class="module-copy"><strong>'+esc(label(id))+'</strong>'+
      (locked||description?'<span>'+esc(locked?'Noch nicht freigeschaltet':description)+'</span>':'')+
      '</span><span class="module-arrow" aria-hidden="true">'+(locked?icon("lock"):'›')+'</span></button>';
  }
  function moduleGrid(){
    return navigationGroups().map(function(g){
      var pages=g[1].filter(visible);
      return pages.length?'<section class="module-group" data-module-group><div class="section-heading"><h2>'+esc(g[0])+
        '</h2></div><div class="module-grid">'+pages.map(moduleRow).join("")+'</div></section>':"";
    }).join("");
  }
  function appDirectory(){
    return '<div class="page-heading"><h1>Bereiche</h1></div><div class="portal-directory">'+moduleGrid()+'</div>';
  }
  function searchDialog(){return '<dialog id="portal-search" aria-labelledby="portal-search-title"><div class="dialog-head"><h2 id="portal-search-title">Bereich öffnen</h2><button type="button" class="icon-btn" data-action="close-search" aria-label="Suche schließen">×</button></div><label class="search-field">'+icon("search")+'<input id="module-query" type="search" placeholder="Bereich suchen …" autocomplete="off" aria-label="Bereiche durchsuchen"></label><div class="dialog-results portal-directory"><div class="sas-global-results" id="sas-global-results" role="status" hidden></div>'+moduleGrid()+'<p class="empty search-empty" hidden>Kein passender Bereich. Versuche einen anderen Suchbegriff.</p></div></dialog>';}
  function footerReport(visible){
    const button=document.getElementById("sas-footer-report");
    if(!button)return;
    const show=visible&&state.page!=="bugreport"&&allowed("bugreport");
    button.hidden=!show;
    button.style.display=show?"inline-flex":"none";
    button.onclick=show?()=>{if(!button.hidden&&allowed("bugreport"))void navigate("bugreport");}:null;
  }
  // Only the decorative marker moves. Focus, navigation and the new active
  // destination are updated immediately and independently of the animation.
  function dockSnapshot(){
    if(!window.matchMedia?.("(max-width: 780px) and (prefers-reduced-motion: no-preference)").matches)return null;
    var dock=root.querySelector(".bottom-nav"),tab=dock?.querySelector(".bottom-button.active");
    if(!tab)return null;
    var rect=tab.getBoundingClientRect();
    if(!rect.width)return null;
    return {tab:tab,center:rect.left+rect.width/2,keys:Array.from(dock.querySelectorAll(".bottom-button"),b=>b.dataset.nav).join("|")};
  }
  function animateDock(previous){
    if(!previous)return;
    var next=dockSnapshot();
    if(!next||previous.keys!==next.keys||previous.tab.dataset.nav===next.tab.dataset.nav)return;
    var shift=previous.center-next.center;
    if(Number.isFinite(shift)&&Math.abs(shift)>1){
      next.tab.style.setProperty("--sas-nav-shift",shift+"px");
      next.tab.classList.add("sas-dock-slide");
    }
  }
  function mount(content){
    var previousDock=dockSnapshot();
    footerReport(true);
    var first=(state.profile&&state.profile.display_name||"S").slice(0,2).toUpperCase();
    root.innerHTML='<a class="skip-link" href="#main-content">Zum Inhalt</a><div class="app-shell"><aside class="sidebar"><a class="brand" href="#home" data-nav="home" aria-label="Roth Vegas – Übersicht"><div class="brand-mark">S/S</div><div><div class="brand-name">Roth Vegas</div><div class="brand-sub">Schule als Staat</div></div></a><nav class="nav-links" aria-label="Hauptnavigation">'+nav(false)+'</nav><div class="sidebar-foot"><button class="sidebar-profile" data-nav="settings"><span class="avatar">'+esc(first)+'</span><span><strong>'+esc(state.profile.display_name)+'</strong><small>'+roleLabel()+'</small></span></button><a class="project-social" href="https://www.instagram.com/schule.als.staat_rng/" target="_blank" rel="noopener noreferrer">Projekt auf Instagram ↗</a></div></aside><div class="main-area"><header class="topbar"><div class="topbar-left"><strong class="topbar-name">Roth Vegas</strong> <span aria-hidden="true">/</span> <b>'+esc(label(state.page))+'</b></div><div class="topbar-right"><button class="search-trigger" data-action="open-search" aria-label="Räume, Shops, Termine und Bereiche durchsuchen">'+icon("search")+'<span>Alles suchen</span><kbd>⌘ K</kbd></button><button class="profile-trigger" data-nav="settings" aria-label="Profil öffnen: '+esc(first)+'"><span class="avatar" aria-hidden="true">'+esc(first)+'</span></button></div></header><main class="content" id="main-content" tabindex="-1">'+content+'</main><footer class="page-footer">Schule als Staat <span>Projektwoche 2027</span></footer></div><nav class="bottom-nav" aria-label="Mobile Hauptnavigation">'+nav(true)+'</nav></div>'+searchDialog();
    animateDock(previousDock);
    if(state.page==="register"){renderQRCode();updateTaxPreviews();var cashForm=document.getElementById("cash-form");if(cashForm)updateCashRetry(cashForm);}
  }
  function setup(){
    root.innerHTML='<div class="welcome"><section class="welcome-side" style="margin:auto;max-width:600px"><div class="login-box">'+
      header("VERBINDUNG","Portal vorübergehend nicht erreichbar","Die Anmeldung kann derzeit keine Verbindung zum Dienst herstellen. Bitte versuche es erneut oder informiere die Projektverwaltung.")+
      '<a class="btn primary full" href="/">Erneut versuchen</a></div></section></div>';
  }
  function projectFlag(){
    return '<span class="roth-flag" role="img" aria-label="Flagge von Roth Vegas: grün und weiß mit Adler und Lorbeerkranz"></span>';
  }
  function login(){
    root.innerHTML='<div class="welcome"><section class="welcome-left welcome-login-brand"><div class="welcome-project"><div><div class="eyebrow">Schule als Staat</div><div class="welcome-hero">Roth Vegas</div><p class="welcome-sub">12.–16. Juli 2027 · RNG Wangen</p></div>'+projectFlag()+'</div><a href="https://www.instagram.com/schule.als.staat_rng/" class="project-social" target="_blank" rel="noopener noreferrer" aria-label="Schule als Staat auf Instagram öffnen">Instagram · @schule.als.staat_rng ↗</a></section><main class="welcome-side" id="main-content"><div class="login-box">'+header("DEIN ZUGANG","Anmelden","Melde dich mit deiner Bürgerkennung und deinem Passwort an.")+'<form id="password-login-form"><div class="form-group"><label for="account-email">Bürgerkennung oder Verwaltungs-E-Mail</label><input class="field" type="text" autocomplete="username" name="email" id="account-email" enterkeyhint="next" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="01234" aria-describedby="account-id-hint" maxlength="160" required><p class="field-help" id="account-id-hint" aria-live="polite">Gib deine fünfstellige SAS-Nummer ein, einschließlich führender Nullen. Verwaltungskonten können hier ihre E-Mail-Adresse eingeben.</p></div><div class="form-group"><label for="account-password">Passwort</label><span class="sas-password-input"><input class="field" type="password" autocomplete="current-password" name="password" id="account-password" maxlength="200" required><button type="button" class="sas-password-toggle" data-password-toggle="account-password" aria-controls="account-password" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div><button type="submit" class="btn primary full">Mit Passwort anmelden</button><p class="sas-login-status" id="sas-login-status" role="status"></p><p class="sas-login-error" id="sas-login-error" role="alert"></p><label class="sas-connection-sound"><input type="checkbox" name="connection_sound">Verbindungston beim Anmelden</label></form><p class="field-help">Ein Schülerkonto wird ausschließlich anhand der offiziellen Schulliste ausgegeben. Deine Bürgerkennung und dein Startpasswort erhältst du persönlich. Gib als Bürger nur die fünf Ziffern ein, ohne „SAS-“ und mit allen Nullen am Anfang. Bei der ersten Anmeldung legst du ein eigenes Passwort fest.</p><p class="login-footer">Nur für gelistete Bürger und berechtigte Verwaltung. Gib deine Zugangsdaten niemals weiter. Schulwährung kann gegen Euro erworben werden; Guthaben hat damit einen realen finanziellen Bezug.</p></div></main></div>';
  }
  function legalReceiptFields(){
    return '<fieldset class="sas-legal-fieldset" aria-describedby="school-legal-help"><legend>Pflichtbestätigungen vor der Nutzung</legend>'+
      '<label class="sas-legal-check"><input type="checkbox" name="notice_read" required> <span>Ich habe die <a href="/datenschutz.html" target="_blank" rel="noopener noreferrer">Datenschutzhinweise (Version 03.11.2026)</a> gelesen und zur Kenntnis genommen.</span></label>'+
      '<label class="sas-legal-check"><input type="checkbox" name="rules_accepted" required> <span>Ich habe die <a href="/nutzungsregeln.html" target="_blank" rel="noopener noreferrer">Nutzungsregeln (Version 04.12.2026)</a> gelesen und akzeptiere sie.</span></label>'+
      '<p class="field-help" id="school-legal-help">Die Bestätigungen werden mit Konto-ID, Dokumentversionen und Zeitpunkt gespeichert. Das ist keine pauschale Einwilligung in Datenverarbeitung. Freiwillige Datenverarbeitungen werden gesondert geregelt.</p></fieldset>';
  }
  function schoolLegalView(){
    root.innerHTML='<div class="welcome"><section class="welcome-side" style="margin:auto;max-width:650px"><div class="login-box">'+
      header("WICHTIGE HINWEISE","Datenschutz & Nutzungsregeln.","Bitte lies beide Dokumente. Danach kannst du die Schule-als-Staat-Webseite wie gewohnt verwenden.")+
      '<form id="school-legal-form">'+legalReceiptFields()+
      '<button class="btn primary full" type="submit">Bestätigen und fortfahren</button></form>'+
      '<p class="field-help">Du kannst die Dokumente öffnen, ohne die Anmeldung zu verlassen.</p>'+
      '<button type="button" class="btn full" data-action="open-deletion">Datenlöschung beantragen</button><button type="button" class="btn full" data-action="logout">Abmelden</button></div></section></div>';
  }

  function deletionConsequences(){
    return '<div class="sas-deletion-summary" aria-label="Die wichtigsten Folgen der Löschung">'+
      '<h2>Das Wichtigste auf einen Blick</h2>'+
      '<ul><li><strong>Dein Zugang:</strong> Das Bürgerkonto wird nach Prüfung gelöscht; du kannst dich anschließend nicht mehr damit anmelden.</li>'+
      '<li><strong>Abstimmungen:</strong> Schon mit Eingang deines Antrags kannst du keine weitere Stimme abgeben.</li>'+
      '<li><strong>Projektguthaben:</strong> Der Zugriff auf dein Projektguthaben endet mit der Kontolöschung. Da Schulwährung auch gegen Euro erworben werden kann, muss vorher geklärt werden, ob noch Erstattungs- oder Rücktauschansprüche bestehen. Ein Löschantrag lässt solche Ansprüche nicht automatisch entfallen.</li>'+
      '<li><strong>Weitere Funktionen:</strong> Schülerausweis, QR-Codes, Beruf, Räume, Shops und andere persönliche Projektfunktionen stehen nach der Kontolöschung nicht mehr zur Verfügung.</li>'+
      '<li><strong>Nicht sofort:</strong> Der Klick stellt zuerst einen Antrag. Die Löschung erfolgt nach Prüfung; gesetzlich aufzubewahrende Informationen können ausgenommen sein.</li></ul></div>'+
      '<h3 id="deletion-detail-title">Was genau bedeutet das?</h3>'+
      '<p class="field-help">Die folgenden Erläuterungen kannst du durchscrollen. Danach kannst du den Antrag im zweiten Schritt abschicken.</p>'+
      '<div class="sas-deletion-explanation" id="data-deletion-explanation" tabindex="0" role="region" aria-labelledby="deletion-detail-title">'+
        '<h4>1. Bürgerkonto und Anmeldung</h4><p>Dein Bürgerkonto verknüpft deine persönliche Kennung mit den schulischen Berechtigungen. Sobald die zuständige Stelle deinen Antrag geprüft und die Löschung abgeschlossen hat, kannst du diese Kennung nicht mehr für die Anmeldung verwenden. Ein neues Konto wird nicht automatisch angelegt. Dein Passwort wird nicht an andere Nutzer übertragen. Die Schule muss prüfen, ob einzelne für die Projektorganisation notwendige Nachweise vorübergehend aufbewahrt werden müssen.</p>'+
        '<h4>2. Schülerausweis und QR-Code</h4><p>Dein digitaler Schülerausweis zeigt ausschließlich deine Bürgerkennung und ein gewähltes Kartendesign. Der QR-Code ist an das Konto gebunden. Nach einer vollständigen Kontolöschung ist der Ausweis nicht mehr nutzbar. Vorher bereits ausgedruckte oder auf anderen Geräten gespeicherte Kopien werden nicht allein durch einen Datenbankvorgang physisch vernichtet.</p>'+
        '<h4>3. Abstimmungen und Entscheidungen</h4><p>Schon wenn du den Antrag einreichst, wird deine weitere Teilnahme an Abstimmungen gesperrt. Bereits abgegebene Stimmen oder vorhandene Gesamtresultate werden nicht sofort gelöscht oder verändert, weil sonst die Integrität einer laufenden Abstimmung beeinträchtigt werden könnte. Wie persönliche Zuordnungen rechtmäßig gelöscht oder anonymisiert werden, muss bei der Bearbeitung geklärt werden. Derzeit sind abgegebene Stimmen technisch noch nicht vollständig anonym.</p>'+
        '<h4>4. Guthaben und Buchungen</h4><p>Die Schulwährung ist eine projektinterne Kontoeinheit, die gegen echte Euro erworben werden kann. Damit kann das Guthaben einen realen finanziellen Einsatz repräsentieren, auch wenn es kein Euro-Bankguthaben ist. Nach einer abgeschlossenen Kontolöschung kann das Guthaben im Portal nicht mehr verwendet werden. Vor der Löschung müssen mögliche Erstattungs-, Rücktausch- und sonstige Ansprüche nach den geltenden Bedingungen und gesetzlichen Vorgaben geprüft werden; der Löschantrag ist kein Verzicht darauf. Einzelne Buchungsnachweise können für die Prüfung und die Erfüllung von Aufbewahrungspflichten vorübergehend erforderlich bleiben.</p>'+
        '<h4>5. Rollen, Arbeitszeiten, Buchungen und weitere Daten</h4><p>Persönliche Projektrollen, Berufe, Arbeitszeiten, Raumreservierungen, Shopvorgänge und sonstige kontoabhängige Funktionen können bei der Löschung wegfallen. Bereits veröffentlichte Beiträge oder Dateien müssen einzeln geprüft werden. Für fremde Inhalte und gesetzlich erforderliche Schulnachweise gelten möglicherweise andere Regeln. Die Nutzung des Portals für dich wird bei abgeschlossenem Löschvorgang beendet.</p>'+
        '<h4>6. Was passiert mit verschlüsselten Namen?</h4><p>Die offiziellen Schülernamen sind in einem geschützten Datenbankbereich verschlüsselt gespeichert. Auch dieser Eintrag gehört zu den personenbezogenen Projektdaten, die beim Abschluss des Löschverfahrens zu prüfen sind. Eine Verschlüsselung allein bedeutet nicht, dass die Daten bereits anonym sind. Veraltete Sicherungskopien können vorübergehend noch Daten enthalten; ihre gesonderten Speicherfristen werden im Löschkonzept behandelt.</p>'+
        '<h4>7. Wie läuft die Anfrage ab?</h4><p>Im nächsten Schritt kannst du einen Grund auswählen oder ausdrücklich „Will ich nicht angeben“ anklicken. Du musst keinen sachlichen Grund für die Antragstellung nennen. Mit dem Absenden wird deine Anfrage in der geschützten Verwaltungsübersicht registriert und dein Stimmrecht unmittelbar gesperrt. Die zuständige Stelle prüft, welche Daten zu löschen sind und welche ausnahmsweise noch gespeichert bleiben müssen.</p>'+
        '<h4>8. Deine Rechte bleiben bestehen</h4><p>Du darfst jederzeit Auskunft, Berichtigung oder Löschung nach Maßgabe der DSGVO verlangen. Durch einen Antrag verzichtest du nicht auf weitere Rechte. Diese Webseite darf dir die Löschung nicht ohne rechtlichen Grund verweigern. Weitere Informationen findest du in den Datenschutzhinweisen. Die datenschutzrechtlich verantwortliche Stelle für diese Projektwebseite wird derzeit noch verbindlich geklärt.</p>'+
      '</div>'+
      '<p class="field-help" id="data-deletion-progress" role="status" aria-live="polite">Bitte bis zum Ende der Erläuterungen scrollen. Anschließend wird der nächste Schritt freigeschaltet.</p>';
  }
  function dataDeletionReasonsForm(){
    return '<form id="data-deletion-request-form">'+
      '<h2>Warum möchtest du die Löschung beantragen?</h2>'+
      '<p class="field-help">Wähle eine Antwort aus. Eine Begründung ist nicht erforderlich: Die letzte Auswahl ermöglicht einen Antrag ohne Angabe eines Grundes.</p>'+
      '<fieldset class="sas-deletion-reasons"><legend>Deine Auswahl</legend>'+
      '<label><input type="radio" name="reason" value="datenschutz" required> Ich mache mir Sorgen um den Datenschutz.</label>'+
      '<label><input type="radio" name="reason" value="nicht_mehr_nutzen"> Ich möchte das Schulportal nicht mehr verwenden.</label>'+
      '<label><input type="radio" name="reason" value="sonstiges"> Ich habe einen anderen Grund.</label>'+
      '<label><input type="radio" name="reason" value="keine_angabe"> Will ich nicht angeben.</label>'+
      '</fieldset>'+
      '<p class="field-help">Nach dem Absenden wird dein Antrag zur Prüfung gespeichert und deine weitere Abstimmungsteilnahme gesperrt. Das Löschen des Kontos und des Guthabens erfolgt nicht sofort.</p>'+
      '<button class="btn dark full" type="submit">Löschantrag verbindlich absenden</button></form>';
  }
  function dataDeletionRequestView(){
    var secondStep=state.deletionStage===2;
    root.innerHTML='<div class="welcome"><section class="welcome-side" style="margin:auto;max-width:680px"><div class="login-box">'+
      header("DATENSCHUTZ",secondStep?"Schritt 2: Löschantrag.":"Schritt 1: Folgen verstehen.",secondStep?
        "Du kannst deinen Antrag ohne Begründung stellen.":"Hier erfährst du, welche Funktionen nach einer Löschung entfallen und was bereits bei Antragstellung passiert.")+
      (secondStep?
         dataDeletionReasonsForm()+'<button class="btn full" type="button" data-action="deletion-back">Zurück zu den Folgen</button>':
         deletionConsequences()+
         '<button class="btn primary full" type="button" data-action="deletion-proceed" disabled>Ich bin mir zu 100 % sicher und möchte die Löschung beantragen</button>')+
      '<p class="field-help">Fragen zu deinen Rechten: <a href="/datenschutz.html#rechte" target="_blank" rel="noopener noreferrer">Datenschutzhinweise</a>. Die Verantwortlichkeit wird derzeit geprüft.</p>'+
      '<button class="btn full" type="button" data-action="close-deletion">Abbrechen und zurück</button></div></section></div>';
    if(!secondStep){
      var area=root.querySelector("#data-deletion-explanation");
      var proceed=root.querySelector('[data-action="deletion-proceed"]');
      var status=root.querySelector("#data-deletion-progress");
      if(area&&proceed){
        function updateProgress(){
          var reachedEnd=area.scrollTop+area.clientHeight>=area.scrollHeight-12;
          if(reachedEnd)state.deletionReadToEnd=true;
          proceed.disabled=!state.deletionReadToEnd;
          if(status&&state.deletionReadToEnd)status.textContent="Ende der Erläuterungen erreicht. Du kannst jetzt zum Antrag weitergehen.";
        }
        area.addEventListener("scroll",updateProgress,{passive:true});
        updateProgress();
      }
    }
  }
  function dataDeletionPendingView(){
    root.innerHTML='<div class="welcome"><section class="welcome-side" style="margin:auto;max-width:630px"><div class="login-box">'+
      header("DATENSCHUTZ","Dein Löschantrag ist eingegangen.","Die zuständige Stelle prüft und bearbeitet ihn.")+
      '<p>Deine Abstimmungsteilnahme ist ab sofort gesperrt. Guthaben und personenbezogene Daten werden nach Prüfung und entsprechend den geltenden Fristen behandelt, nicht sofort bei Antragstellung gelöscht.</p>'+
      '<p><a href="/datenschutz.html" target="_blank" rel="noopener noreferrer">Deine Rechte und Kontakt</a></p>'+
      '<button class="btn full" data-action="logout">Abmelden</button></div></section></div>';
  }

  function rosterFirstLoginView(){
    root.innerHTML='<div class="welcome"><section class="welcome-side" style="margin:auto"><div class="login-box">'+
      header("KONTO SICHERN","Eigenes Passwort festlegen.","Ersetze das zugeteilte Passwort durch ein eigenes Passwort.")+
      '<form id="roster-first-password-form"><div class="form-group"><label for="roster-password">Neues Passwort (mindestens 12 Zeichen)</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="roster-password" name="password" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="roster-password" aria-controls="roster-password" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div>'+
      '<div class="form-group"><label for="roster-password-repeat">Passwort wiederholen</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="roster-password-repeat" name="repeat" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="roster-password-repeat" aria-controls="roster-password-repeat" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div>'+
      legalReceiptFields()+'<button class="btn primary full" type="submit">Neues Passwort festlegen</button></form><p class="field-help">Verwende ein einzigartiges Passwort, das du nicht für andere Dienste nutzt.</p><button class="btn full" type="button" data-action="open-deletion">Datenlöschung beantragen</button></div></section></div>';
  }
  function empty(label){return '<div class="empty">'+label+'</div>';}
  function ledgerRow(x){
    var plus=x.kind==="credit"||x.payee_id===state.user.id;
    var label=x.kind==="credit"?"Guthaben ausgegeben":x.kind==="tax_transfer"?"Steuer an Staatskonto":x.kind==="tax_return"?"Steuererstattung":x.kind==="sale_refund"?(plus?"Kauf erstattet":"Kauf rückgebucht"):x.kind==="test_reset"?"Testguthaben zurückgesetzt":plus?"Zahlung erhalten":"Digital bezahlt";
    return '<div class="list-item"><div class="circle-icon">'+(plus?"+":"−")+'</div><div class="item-main"><div class="item-title">'+label+'</div><div class="item-meta">'+time(x.created_at)+(x.note?" · "+esc(x.note):"")+'</div></div><div class="item-amount '+(plus?"pos":"neg")+'">'+(plus?"+":"−")+cashFmt(x.amount_cents)+'</div></div>';
  }
  function latest(max){
    var l=state.ledger.slice(0,max||60);
    return l.length?'<div class="list">'+l.map(ledgerRow).join("")+'</div>':empty("Noch keine digitalen Buchungen.");
  }
  function dashboard(){
    if(isAdminWorkspace()){
      return '<div class="dashboard-intro">'+header("","Verwaltungsübersicht","Konten, Finanzen und Schulbetrieb.")+'</div>'+
        '<div class="admin-overview">'+administrationGroups.map(function(group){
          var pages=group[1].filter(allowed);
          if(!pages.length)return "";
          return '<section class="admin-section"><h2>'+esc(group[0])+'</h2><ul class="admin-destinations">'+pages.map(function(id){
            return '<li><button type="button" class="admin-destination" data-nav="'+id+'">'+icon(id)+
              '<span><strong>'+esc(label(id))+'</strong>'+(descriptions[id]?'<small>'+esc(descriptions[id])+'</small>':'')+
              '</span><span class="admin-arrow" aria-hidden="true">→</span></button></li>';
          }).join("")+'</ul></section>';
        }).join("")+'</div>';
    }
    var intro='<div class="dashboard-intro citizen-intro"><div class="page-heading"><h1>Start</h1></div></div>';
    if(isPreviewMember()){
      return intro+'<section class="citizen-actions" aria-label="Wichtige Funktionen"><button type="button" class="citizen-row" data-nav="idcard">'+icon("idcard")+
        '<span>Schülerausweis</span><span aria-hidden="true">›</span></button></section><p class="citizen-preview"><strong>Vorschau:</strong> Andere Funktionen werden später freigeschaltet.</p>';
    }
    var shortcuts=[["pay","Bezahlen"],["idcard","Mein Ausweis"],["map","Raumplan"],["shops","Geschäfte"]];
    var staffShortcut=allowed("register")?"register":allowed("shopmanage")?"shopmanage":null;
    var actions=shortcuts.filter(function(item){return allowed(item[0]);}).map(function(item){
      return '<button type="button" class="citizen-row citizen-shortcut" data-nav="'+item[0]+'">'+icon(item[0])+
        '<span>'+esc(item[1])+'</span></button>';
    }).join("");
    var newsPage=allowed("bulletin")?"bulletin":allowed("updates")?"updates":null;
    return intro+'<section class="citizen-balance" aria-labelledby="citizen-balance-title"><div>'+
      '<h2 id="citizen-balance-title">Verfügbares Guthaben</h2><p class="stat-value">'+cashFmt(state.wallet.balance_cents)+
      '</p><p class="stat-caption">Schulwährung · mit Euro erwerbbar</p></div>'+
      (allowed("wallet")?'<button type="button" class="btn subtle" data-nav="wallet">Kontoumsätze <span aria-hidden="true">›</span></button>':"")+'</section>'+
      (actions?'<section class="citizen-actions citizen-shortcuts" aria-label="Wichtige Funktionen">'+actions+'</section>':"")+
      (staffShortcut?'<section class="citizen-more citizen-staff"><div class="section-heading"><h2>Meine Aufgaben</h2></div><div class="home-modules">'+moduleRow(staffShortcut)+'</div></section>':"")+
      (newsPage?'<section class="citizen-more citizen-news"><div class="section-heading"><h2>Aktuelles</h2><button type="button" class="btn subtle" data-nav="'+newsPage+'">Alle anzeigen <span aria-hidden="true">›</span></button></div><div class="home-modules">'+moduleRow(newsPage)+'</div></section>':"")+
      '<section id="sas-personal-hub" aria-label="Persönliche Schnellzugriffe"></section>'+
      '<section class="citizen-ledger"><div class="section-heading"><h2>Letzte Buchungen</h2>'+
      '<button type="button" class="btn subtle" data-nav="history">Alle Buchungen <span aria-hidden="true">›</span></button></div>'+
      latest(3)+'</section>';
  }
  function paymentShortcuts(includeWallet){
    return '<div class="payment-shortcuts">'+btn(icon("pay")+" Bezahlen","to-pay")+
      (allowed("register")?btn(icon("register")+" QR erstellen","to-register","pay-secondary"):
        allowed("shopmanage")?btn(icon("shops")+" Zur Shopkasse","to-shopmanage","pay-secondary"):"")+
      (includeWallet?btn(icon("history")+" Buchungen","to-history","pay-secondary"):"")+'</div>';
  }
  function wallet(){
    return header("SCHULWÄHRUNG","Mein Guthaben","Kontostand und Buchungsverlauf.")+
      '<section class="card wallet-hero"><div class="wallet-hero-content"><span class="module-icon">'+icon("wallet")+
      '</span><div class="stat-label">Verfügbares Guthaben</div><div class="stat-value">'+cashFmt(state.wallet.balance_cents)+
      '</div><p class="stat-caption">Schulwährung · mit Euro erwerbbar</p>'+paymentShortcuts(true)+'</div></section>'+
      '<h2 class="section-title">Kontobewegungen</h2><section class="card">'+latest()+'</section>';
  }
  function invoiceCard(){
    var r=state.invoice;if(!r)return "";
    return '<section class="card payment-invoice" id="payment-invoice" tabindex="-1" aria-labelledby="invoice-title">'+
      '<div class="card-header"><h2 id="invoice-title">Zahlung prüfen</h2><span class="pill blue">Noch nicht bezahlt</span></div>'+
      '<p class="small muted">Endbetrag</p><div class="fancy-number">'+cashFmt(r.amount_cents)+'</div>'+taxBreakdown(r)+
      '<div class="confirm-line"><span>Empfänger</span><b>'+esc(/^[0-9]{5}$/.test(r.cashier_name||"")?r.cashier_name:"Schulkasse")+'</b></div>'+
      '<div class="confirm-line"><span>Beschreibung</span><b>'+esc(r.note||"Kassenzahlung")+'</b></div>'+
      '<p class="details">Prüfe Betrag und Empfänger. Erst wenn du bestätigst, wird der Betrag von deinem Guthaben abgezogen. Die Schulwährung kann mit Euro erworben worden sein.</p>'+
      '<div class="button-row">'+btn("Zahlung verbindlich bestätigen","confirm")+' '+btn("Abbrechen","cancel","pay-secondary")+'</div></section>';
  }
  function nfcPilotEnabled(){return document.documentElement?.dataset?.nfcPilot==="true";}
  function canUseNfc(){return nfcPilotEnabled()&&Boolean(window.SAS_NFC?.supported());}
  function canWriteNfc(request){return canUseNfc()&&state.page==="register"&&allowed("register")&&
    request?.status==="pending"&&Date.parse(request.expires_at)>Date.now();}
  function nfcControls(mode){
    if(!nfcPilotEnabled())return "";
    if(!canUseNfc())return '<p class="field-help">NFC ist hier nicht verfügbar. Verwende den QR-Code oder Zahlungslink.</p>';
    if(mode==="write"&&!canWriteNfc(state.active))return "";
    return '<div class="button-row">'+btn(mode==="read"?"NFC-Tag lesen":"Auf leeren NFC-Tag schreiben",mode==="read"?"nfc-read":"nfc-write","pay-secondary")+
      '</div><p class="field-help" id="nfc-status" role="status"></p>';
  }
  async function runPaymentNfc(mode){
    if(!canUseNfc()||!state.user)return;
    const reading=mode==="read";
    if(reading&&(!allowed("pay")||state.page!=="pay"||state.invoice))return;
    if(!reading&&!canWriteNfc(state.active))return;
    if(state.scanner){showToast("Beende zuerst den Kamerascan.");return;}
    const status=document.getElementById("nfc-status");
    const who=state.user.id,page=state.page,request=state.active;
    if(status)status.textContent=reading?"Halte das Handy an den NFC-Tag.":"Halte einen leeren, beschreibbaren NFC-Tag an das Handy.";
    try{
      if(reading){
        const link=await window.SAS_NFC.readPaymentLink();
        if(state.user?.id===who&&state.page===page&&!state.invoice)await openInvoice(link);
      }else{
        await window.SAS_NFC.writePaymentLink(paymentURL(request.id),{expiresAt:request.expires_at});
        if(status?.isConnected)status.textContent="Zahlungslink geschrieben. Es wurde nichts abgebucht.";
      }
    }catch(error){
      if(status?.isConnected)status.textContent=error?.name==="AbortError"?"":(error.message||"NFC fehlgeschlagen. Verwende den QR-Code oder Zahlungslink.");
    }
  }
  function pay(){
    var receive=allowed("register")?'<section class="card payment-next"><div><h2>Zahlung anfordern</h2><p class="details">Erstelle einen QR-Code und Zahlungslink für deine Kasse.</p></div>'+btn("QR erstellen","to-register","pay-secondary")+'</section>':
      allowed("shopmanage")?'<section class="card payment-next"><div><h2>Im Shop verkaufen</h2><p class="details">Erstelle den Zahlungs-QR direkt aus dem Warenkorb.</p></div>'+btn("Zur Shopkasse","to-shopmanage","pay-secondary")+'</section>':"";
    return header("SCHULWÄHRUNG","Bezahlen","Nutze den QR-Code oder Zahlungslink der Kasse. Dein Ausweis-QR ist kein Zahlungs-QR.")+
      (state.invoice?invoiceCard():'<div class="grid two payment-grid pay-methods"><section class="card"><div class="card-header"><h2>QR-Code scannen</h2></div>'+
      '<div class="reader reader-idle" id="qr-reader"></div>'+
      '<div class="scan-actions">'+btn("Kamera starten","scan-start")+' '+btn("Stoppen","scan-stop","pay-secondary")+' '+btn("QR-Bild wählen","scan-pick","pay-secondary")+
      '<input id="scan-file" type="file" accept="image/*" hidden></div><p class="field-help">Die Kamera startet erst nach deiner Freigabe. Es werden keine Videos gespeichert.</p>'+nfcControls("read")+'</section>'+
      '<section class="card"><div class="card-header"><h2>Zahlungslink öffnen</h2></div>'+
      '<form id="manual-form"><div class="form-group"><label for="code">Zahlungslink oder QR-Inhalt</label><input class="field" id="code" name="code" required placeholder="Link hier einfügen" autocomplete="off" autocapitalize="off" spellcheck="false"></div>'+
      '<button type="submit" class="btn pay-secondary full">Zahlung öffnen</button></form></section></div>'+receive);
  }
  function activeCard(){
    if(!state.active)return "";
    var r=state.active,paid=r.status==="paid",expired=r.expires_at&&Date.parse(r.expires_at)<=Date.now();
    var available=!paid&&!expired&&(r.status==="pending"||r.status===null);
    var link=paymentURL(r.id),status=paid?"Bezahlt":expired?"Abgelaufen":available?"Wartet auf Bestätigung":"Nicht verfügbar";
    return '<section class="card payment-request-result" id="active-payment" tabindex="-1" aria-labelledby="active-payment-title">'+
      '<div class="card-header"><h2 id="active-payment-title">Dein Zahlungs-QR</h2><span class="pill '+(paid?"green":available?"blue":"")+'">'+status+'</span></div>'+
      '<div class="grid two payment-grid">'+(available?'<div class="code-panel"><div id="qr-output" role="img" aria-label="QR-Code zur Zahlungsanforderung"></div></div>':"")+
      '<div><p class="small muted">Angeforderter Endbetrag</p><div class="fancy-number">'+cashFmt(r.amount_cents)+'</div>'+taxBreakdown(r)+
      '<p class="details">Zweck: '+esc(r.note||"Kassenzahlung")+(r.expires_at?'<br>Gültig bis '+time(r.expires_at):"")+'</p>'+
      info(paid?"Nettobetrag gutgeschrieben; Steuer automatisch abgeführt.":available?"Der Kunde scannt und bestätigt die Zahlung auf seinem Gerät.":"Erstelle einen neuen QR-Code, falls noch bezahlt werden soll.")+
      (available?'<label for="active-pay-link" class="small">Zahlungslink</label><input class="field payment-link" id="active-pay-link" readonly value="'+esc(link)+'"><div class="button-row">'+btn("Link kopieren","copy","pay-secondary")+' '+btn("Zahlungsstatus prüfen","payment-status","pay-secondary")+'</div>'+nfcControls("write"):"")+
      '</div></div></section>';
  }
  function cashRetryState(){
    if(!window.SAS_SALE_RETRY||!state.user)return "blocked";
    try{return window.SAS_SALE_RETRY.has(state.user.id,"cash")?"pending":"ready";}
    catch(_){return "blocked";}
  }
  function cashRetryNotice(status){
    if(status==="pending")return "Buchung unbestätigt. Gib denselben Betrag und dieselbe Beschreibung ein.";
    if(status==="blocked")return "Buchungen sind in diesem Browserfenster gerade nicht verfügbar.";
    return "";
  }
  function cashRetryLabel(status){return status==="pending"?"Erneut versuchen":"Bargeldumsatz buchen";}
  function updateCashRetry(form){
    var status=cashRetryState(), submit=form.querySelector('button[type="submit"]');
    submit.disabled=status==="blocked"||(schoolTaxRate(state.taxSettings)===null&&status!=="pending");
    submit.textContent=cashRetryLabel(status);
    var note=form.querySelector("#cash-retry-note");if(note)note.textContent=cashRetryNotice(status);
  }

  function schoolTaxRate(s){
    if(!s||typeof s.enabled!=="boolean"||!Number.isInteger(s.rate_basis_points)||s.rate_basis_points<0||s.rate_basis_points>10000)return null;
    return s.enabled?s.rate_basis_points:0;
  }
  function schoolTaxOnNet(c,r){return Math.floor((c*r+5000)/10000);}
  function schoolTaxOnGross(c,r){var d=10000+r;return Math.floor((c*r+Math.floor(d/2))/d);}
  function schoolTaxLabel(r){return (r/100).toLocaleString("de-DE")+" %";}
  function taxBreakdown(r){
    return r&&Number.isInteger(r.tax_net_cents)&&Number.isInteger(r.tax_cents)?'<p class="details">Netto '+cashFmt(r.tax_net_cents)+' · Steuer ('+schoolTaxLabel(r.tax_rate_basis_points||0)+') '+cashFmt(r.tax_cents)+'</p>':"";
  }
  function updateTaxPreviews(source){
    var rate=schoolTaxRate(state.taxSettings),q=document.getElementById("req-amount"),qo=document.getElementById("req-tax-preview"),n=document.getElementById("cash-net-input"),g=document.getElementById("cash-amount"),go=document.getElementById("cash-tax-preview");
    if(rate===null){if(qo)qo.textContent="Steuersatz nicht verfügbar. Seite neu laden.";if(go)go.textContent="Steuersatz nicht verfügbar. Seite neu laden.";return;}
    if(q&&qo){try{var v=amount(q.value),t=schoolTaxOnNet(v,rate);qo.textContent="Netto "+cashFmt(v)+" + Steuer "+cashFmt(t)+" = Endpreis "+cashFmt(v+t);}catch(_){qo.textContent="Steueraufschlag: "+schoolTaxLabel(rate)+". Nettobetrag eingeben.";}}
    if(n&&g&&source==="cash-net-input"){try{var v=amount(n.value);g.value=((v+schoolTaxOnNet(v,rate))/100).toFixed(2).replace(".",",");}catch(_){g.value="";}}else if(n&&source==="cash-amount"){n.value="";}
    if(g&&go){try{var v=amount(g.value),t=schoolTaxOnGross(v,rate);go.textContent="Endbetrag "+cashFmt(v)+" · Netto "+cashFmt(v-t)+" · enthaltene Steuer "+cashFmt(t);}catch(_){go.textContent="Tatsächlich erhaltenen Endbetrag eingeben.";}}
  }
  function register(){
    var rate=schoolTaxRate(state.taxSettings),cs=cashRetryState(),s=state.taxSummary;
    return header("KASSE","Zahlung anfordern","Netto + Steuer ergibt den Endpreis. QR-Zahlungen erst nach Kundenfreigabe.")+
      (s?'<section class="card"><h2>Meine Steuerabrechnung</h2><p class="details">Digital abgeführt: '+cashFmt(s.digital_tax_cents)+' · Barsteuer offen: '+cashFmt(s.cash_due_cents)+' · Erstattung offen: '+cashFmt(s.cash_return_due_cents)+'</p></section>':"")+
      activeCard()+'<div class="grid two payment-grid"><section class="card"><div class="card-header"><h2>QR-Code erstellen</h2><span class="module-icon">'+icon("register")+'</span></div><form id="request-form"><div class="form-group"><label for="req-amount">Nettobetrag in '+esc(units)+'</label><input class="field" name="amount" id="req-amount" type="text" inputmode="decimal" maxlength="8" required placeholder="0,00"><p class="field-help" id="req-tax-preview" role="status"></p></div><div class="form-group"><label for="req-note">Beschreibung (optional)</label><input class="field" name="note" id="req-note" maxlength="140"></div><button type="submit" class="btn primary full" '+(rate===null?"disabled":"")+'>Zahlungs-QR erstellen</button></form></section>'+
      '<section class="card"><details class="cash-disclosure"><summary>Bargeld erfassen</summary><p class="details">Barverkäufe verändern kein digitales Guthaben. Die Steuer wird als Verbindlichkeit erfasst.</p><form id="cash-form"><div class="form-group"><label for="cash-net-input">Netto (optional zur Berechnung)</label><input class="field" id="cash-net-input" type="text" inputmode="decimal" maxlength="8" placeholder="0,00"></div><div class="form-group"><label for="cash-amount">Tatsächlich erhaltener Endbetrag (brutto)</label><input class="field" name="amount" id="cash-amount" type="text" inputmode="decimal" maxlength="8" required placeholder="0,00"><p class="field-help" id="cash-tax-preview" role="status"></p></div><div class="form-group"><label for="cash-note">Beschreibung / Papierbelegnummer</label><input class="field" name="note" id="cash-note" maxlength="140"></div><button type="submit" class="btn pay-secondary full" '+(cs==="blocked"||(rate===null&&cs!=="pending")?"disabled":"")+'>'+cashRetryLabel(cs)+'</button><p class="field-help" id="cash-retry-note">'+esc(cashRetryNotice(cs))+'</p></form></details></section></div>';
  }
  function mountTaxAdmin(){
    var target=document.getElementById("school-tax-admin"),actor=state.user?.id,offset=0,limit=100,data,busy=false;
    if(!target||!actor||!isAdminWorkspace())return;
    function current(){return target.isConnected&&state.page==="tax"&&state.user?.id===actor&&isAdminWorkspace();}
    function message(t,error){var el=target.querySelector("#school-tax-message");if(el){el.textContent=String(t);el.className="field-help"+(error?" error":"");}else if(current())target.textContent=String(t);}
    function status(r){return r.method==="qr"?(r.refunded?"Erstattet":"Digital abgeführt"):r.refunded?(r.remitted&&!r.returned?"Barsteuer zurückzuzahlen":"Erstattet"):r.remitted?"Barsteuer abgeführt":r.tax_cents>0?"Barsteuer offen":"Keine Steuer";}
    function draw(){
      if(!current())return;var t=data.totals||{},s=data.settings||{},rs=data.records||[];
      var digital=t.digital_cents,rate=s.rate_basis_points;
      var digitalKnown=Number.isSafeInteger(digital)&&digital>=0;
      var activeRate=s.enabled===true&&Number.isInteger(rate)&&rate>=0&&rate<=10000;
      var rateText=activeRate?"Aktiver Aufschlag: "+new Intl.NumberFormat("de-DE",{style:"percent",maximumFractionDigits:2}).format(rate/10000):s.enabled===false?"Steuer derzeit deaktiviert.":"Aktueller Steuersatz nicht verfügbar.";
      target.innerHTML='<section class="card" aria-labelledby="school-tax-pot-title"><h2 id="school-tax-pot-title">Steuertopf</h2><p class="small muted">Digitaler Steuerbestand</p><div class="stat-value">'+(digitalKnown?esc(cashFmt(digital)):"Nicht verfügbar")+'</div><p class="field-help">Digitale Steuern nach Rückbuchungen. Getrennt vom normalen Guthaben.</p><p class="small muted">'+esc(rateText)+'</p></section>'+
        '<div class="grid two">'+[["Physisch erhaltene Barsteuer",t.cash_received_cents],["Offene Barsteuer",t.cash_due_cents],["Davon zurückzuzahlende Barsteuer",t.cash_return_due_cents]].map(function(c){return '<section class="card"><p class="small muted">'+esc(c[0])+'</p><div class="stat-value">'+(Number.isSafeInteger(c[1])&&c[1]>=0?esc(cashFmt(c[1])):"Nicht verfügbar")+'</div></section>';}).join("")+'</div>'+
        '<section class="card"><h2>Steuerkonfiguration</h2><p class="details">Neue Buchungen: Aufschlag auf den Nettopreis. Vorhandene Belege behalten ihren Satz.</p><div class="form-group"><label for="tax-rate">Steuersatz (%)</label><input class="field" id="tax-rate" type="number" min="0" max="100" step="0.01" value="'+esc(Number(s.rate_basis_points||0)/100)+'"></div><label class="sas-legal-check"><input id="tax-enabled" type="checkbox" '+(s.enabled?"checked":"")+'> Steuer aktiv</label><div class="button-row"><button type="button" class="btn primary" data-tax-action="save">Speichern</button><button type="button" class="btn dark" data-tax-action="reload">Aktualisieren</button></div></section>'+
        '<section class="card"><h2>Steuerjournal und Barabrechnung</h2><p class="details">Barsteuer erst nach tatsächlicher Übergabe abrechnen. Erstattungen werden als Gegenbuchungen erfasst.</p><div class="button-row"><button type="button" class="btn primary" data-tax-action="remit">Ausgewählte Barsteuer erhalten</button><button type="button" class="btn dark" data-tax-action="return">Ausgewählte Barsteuer zurückgezahlt</button></div><div class="table-wrap"><table class="simple-table"><thead><tr><th>Auswahl</th><th>Geschäft / Beleg</th><th>Art</th><th>Endbetrag</th><th>Netto</th><th>Steuer</th><th>Status</th><th>Aktion</th></tr></thead><tbody>'+
        (rs.length?rs.map(function(r){var eligible=r.method==="cash"&&r.tax_cents>0&&(!r.refunded&&!r.remitted||r.refunded&&r.remitted&&!r.returned);return '<tr><td>'+(eligible?'<input type="checkbox" data-tax-select="'+esc(r.id)+'" aria-label="Steuerbeleg auswählen">':"–")+'</td><td><strong>'+esc(r.shop_name)+'</strong><br><span class="small">'+esc(r.cashier)+' · '+esc(time(r.created_at))+'<br>'+esc(r.id)+'</span></td><td>'+(r.method==="cash"?"Bar":"QR")+'</td><td>'+cashFmt(r.gross_cents)+'</td><td>'+cashFmt(r.net_cents)+'</td><td>'+cashFmt(r.tax_cents)+'<br>'+schoolTaxLabel(r.rate_basis_points)+'</td><td>'+esc(status(r))+'</td><td>'+(!r.refunded?'<button type="button" class="btn dark" data-tax-action="refund" data-tax-id="'+esc(r.id)+'">Erstatten</button>':"–")+'</td></tr>';}).join(""):'<tr><td colspan="8">Noch keine Steuerbuchungen.</td></tr>')+
        '</tbody></table></div><div class="button-row"><button type="button" class="btn dark" data-tax-action="prev" '+(offset===0?"disabled":"")+'>Zurück</button><span class="small">'+(rs.length?offset+1:0)+'–'+(offset+rs.length)+' von '+Number(t.count||0)+'</span><button type="button" class="btn dark" data-tax-action="next" '+(offset+rs.length>=Number(t.count||0)?"disabled":"")+'>Weiter</button></div><p id="school-tax-message" class="field-help" role="status"></p></section>';
    }
    async function load(){var r=await rpc("admin_school_tax_overview",{p_limit:limit,p_offset:offset});if(!current())return;if(!r||!r.settings||!Array.isArray(r.records))throw Error("Steuerjournal nicht verfügbar.");data=r;state.taxSettings=r.settings;draw();}
    target.addEventListener("click",async function(e){
      var b=e.target.closest("[data-tax-action]");if(!b||busy||!current())return;e.preventDefault();e.stopPropagation();
      var a=b.dataset.taxAction,fn,args,ok="";
      try{
        if(a==="prev")offset=Math.max(0,offset-limit);else if(a==="next")offset+=limit;
        else if(a==="save"){var raw=target.querySelector("#tax-rate").value,v=Number(raw),enabled=target.querySelector("#tax-enabled").checked;if(!/^\d{1,3}(?:\.\d{1,2})?$/.test(raw)||v>100||(enabled&&v===0))throw Error("Ungültiger Steuersatz.");if(!confirm("Steuer auf "+(enabled?v+" %":"deaktiviert")+" setzen?"))return;fn="admin_set_school_tax";args={p_enabled:enabled,p_rate_basis_points:Math.round(v*100)};ok="Steuereinstellung gespeichert.";}
        else if(a==="refund"){var r=data.records.find(function(x){return x.id===b.dataset.taxId;});if(!r||r.refunded||!confirm("Vollständig erstatten: "+cashFmt(r.gross_cents)+"?"))return;var cash=r.method==="cash"&&confirm("Wurde der volle Bargeldbetrag tatsächlich zurückgegeben?");if(r.method==="cash"&&!cash)return;var reason=prompt("Grund der Rückbuchung (3–200 Zeichen):");if(reason===null)return;if(reason.trim().length<3||reason.trim().length>200)throw Error("Ungültiger Grund.");var restock=!!r.shop_id&&confirm("Zurückgegebene Artikel wieder dem Lager gutschreiben?");fn="admin_school_tax_refund";args={p_record_id:r.id,p_reason:reason,p_cash_returned:cash,p_restock:restock};ok="Erstattung erfasst.";}
        else if(a==="remit"||a==="return"){var ids=Array.from(target.querySelectorAll("[data-tax-select]:checked"),function(el){return el.dataset.taxSelect;});var rs=data.records.filter(function(r){return ids.includes(r.id);});if(!rs.length||rs.some(function(r){return r.method!=="cash"||r.tax_cents<=0||(a==="remit"?(r.refunded||r.remitted):(!r.refunded||!r.remitted||r.returned));}))throw Error("Nur passende offene Belege auswählen.");var sum=rs.reduce(function(n,r){return n+r.tax_cents;},0);if(!confirm((a==="remit"?"Tatsächlich physisch erhalten: ":"Tatsächlich physisch zurückgezahlt: ")+cashFmt(sum)+"?"))return;var note=prompt("Abrechnungsnotiz / Belegnummer:");if(note===null)return;if(note.trim().length<3||note.trim().length>200)throw Error("Ungültige Notiz.");fn="admin_school_tax_cash_settle";args={p_record_ids:ids,p_action:a,p_note:note};ok="Barabrechnung dokumentiert.";}
        else if(a!=="reload")return;
        busy=true;state.busy=true;b.disabled=true;if(fn)await rpc(fn,args);if(current()){await load();if(ok)message(ok,false);}
      }catch(err){if(current())message(err.message||String(err),true);}finally{busy=false;state.busy=false;if(b.isConnected)b.disabled=false;}
    });
    target.innerHTML='<p class="details">Steuerjournal lädt …</p>';load().catch(function(e){if(current())message("Steuerjournal nicht verfügbar: "+(e.message||String(e)),true);});
  }

  function renderQRCode(){
    var node=document.getElementById("qr-output");
    if(!node||!state.active)return;
    node.replaceChildren();
    if(window.QRCode){
      try{new window.QRCode(node,{text:paymentURL(state.active.id),width:196,height:196,colorDark:"#223751",colorLight:"#ffffff"});}
      catch(e){node.textContent="QR-Code nicht verfügbar; Link verwenden.";}
    }else node.textContent="QR-Bibliothek nicht geladen; Link verwenden.";
  }
  function historyPage(){
    var ledger=latest();
    var cashRows=state.cash.map(function(r){return '<tr><td>'+time(r.created_at)+'</td><td>'+esc(r.note||"Bargeld")+'</td><td>'+cashFmt(r.amount_cents)+'</td><td>'+cashFmt(r.tax_cents||0)+'</td></tr>';}).join("");
    var reqRows=state.requests.map(function(r){return '<div class="list-item"><div class="item-main"><div class="item-title">'+cashFmt(r.amount_cents)+' · '+esc(r.note||"Kassenzahlung")+'</div><div class="item-meta">'+time(r.created_at)+'</div></div><span class="pill '+(r.status==="paid"?"green":"")+'">'+(r.status==="paid"?"Bezahlt":new Date(r.expires_at)<new Date()?"Abgelaufen":"Offen")+'</span></div>';}).join("");
    return header("BUCHUNGEN","Verlauf","Digitale Transaktionen und Bargeldumsätze sind separat dokumentiert.")+
      '<section class="card"><div class="card-header"><h2>Digitales Konto</h2></div>'+ledger+'</section>'+
      (adminOrCashier()?'<h2 class="section-title">Bargeldumsätze</h2><section class="card">'+(cashRows?'<div class="table-wrap"><table class="simple-table"><thead><tr><th>Zeit</th><th>Beschreibung</th><th>Endbetrag</th><th>Steuer</th></tr></thead><tbody>'+cashRows+'</tbody></table></div>':empty("Keine Bargeldumsätze."))+'</section><h2 class="section-title">QR-Anforderungen</h2><section class="card">'+(reqRows?'<div class="list">'+reqRows+'</div>':empty("Keine QR-Anforderungen."))+'</section>':"");
  }
  function votesPage(){
    var polls=state.polls||[];
    var enabled=Boolean(state.profile.vote_eligible);
    var admin=state.profile.role==="admin"||Boolean(state.schoolRoles?.operator);
    var notice=enabled?"":info("Dein Konto ist derzeit nicht stimmberechtigt. Wende dich bei Fragen an die Projektverwaltung.",true);
    var blocks=polls.map(function(p){
      var open=p.status==="open", voted=p.has_voted;
      var options=(p.options||[]).map(function(o,i){
        return '<label class="poll-option"><input type="radio" name="choice" value="'+esc(o.id)+'" '+(open&&!voted&&enabled?"required":"disabled")+'><span class="poll-option-text">'+esc(o.label)+'</span></label>';
      }).join("");
      var controls=!open?'<span class="pill">Abgeschlossen</span>':
        voted?'<span class="pill green">Stimme bereits abgegeben</span>':
        !enabled?'<span class="pill">Freigabe erforderlich</span>':
        '<button type="submit" class="btn primary">Stimme abgeben</button>';
      var form='<form id="vote-form" data-poll-id="'+esc(p.id)+'"><fieldset class="poll-fieldset" '+(open&&!voted&&enabled?'':'disabled')+'><legend class="sr-only">Wähle eine Option</legend>'+options+'</fieldset><div class="poll-footer">'+controls+'</div></form>';
      return '<section class="card poll-card"><div class="card-header"><h2>'+esc(p.title)+'</h2><span class="pill '+(open?"blue":"")+'">'+(open?"Läuft":"Beendet")+'</span></div>'+(p.description?'<p class="details">'+esc(p.description)+'</p>':"")+form+'</section>';
    }).join("");
    var adminResults="";
    if(admin){
      var cards=(state.pollResults||[]).map(function(p){
        var total=Number(p.total||0);
        var data=(p.options||[]).map(function(o){
          var c=Number(o.count||0),pct=total?Math.round(100*c/total):0;
          return '<div class="result-row"><div class="result-heading"><span>'+esc(o.label)+'</span><strong>'+c+' · '+pct+' %</strong></div><div class="result-track"><div class="result-bar" style="width:'+pct+'%"></div></div></div>';
        }).join("");
        return '<section class="card"><div class="card-header"><h2>'+esc(p.title)+'</h2><span class="pill '+(p.status==="open"?"blue":"")+'">'+(p.status==="open"?"Offen":"Beendet")+'</span></div><p class="details">'+total+' abgegebene Stimme'+(total===1?"":"n")+'</p>'+data+'<div class="poll-footer">'+(p.status==="open"?'<button type="button" class="btn" data-action="close-poll" data-poll-id="'+esc(p.id)+'">Abstimmung schließen</button>':"")+'</div></section>';
      }).join("");
      adminResults='<h2 class="section-title">Auswertung · Verwaltung</h2><p class="details">Aggregierte Stimmen auf Abruf. Bitte „Aktualisieren“ verwenden; einzelne Stimmzettel werden nicht angezeigt.</p><div class="grid two">'+(cards||empty("Noch keine Abstimmungen vorhanden."))+'</div>'+
        '<h2 class="section-title">Neue Abstimmung erstellen</h2><section class="card"><form id="poll-create"><div class="form-group"><label for="poll-title">Frage oder Abstimmungstitel</label><input class="field" id="poll-title" name="title" maxlength="160" required placeholder="Wie soll unser Schulstaat heißen?"></div><div class="form-group"><label for="poll-description">Beschreibung (optional)</label><input class="field" id="poll-description" name="description" maxlength="500" placeholder="Weitere Informationen zur Abstimmung"></div><div class="form-group"><label for="poll-options">Antwortmöglichkeiten · eine pro Zeile (2–10)</label><textarea class="field poll-textarea" id="poll-options" name="options" rows="5" required placeholder="Vorschlag A&#10;Vorschlag B&#10;Vorschlag C"></textarea><p class="field-help">Die Antwortmöglichkeiten stehen nach Veröffentlichung fest. Bitte vorab prüfen.</p></div><button type="submit" class="btn primary">Abstimmung veröffentlichen</button></form></section>';
    }
    return header("MITBESTIMMUNG","Abstimmungen","Hier findest du aktuelle Abstimmungen. Über Staatsname und Flagge wird gesondert entschieden.")+
      notice+'<h2 class="section-title">Geplante Abstimmungen</h2><div class="grid two"><section class="card poll-card"><div class="card-header"><h2>Staatsname</h2><span class="pill">Vorbereitung</span></div><p class="details">Hier stimmen wir über die eingereichten Namensvorschläge ab. Die Kandidaten werden noch ergänzt.</p><p class="field-help">Noch keine Abstimmung möglich.</p></section><section class="card poll-card"><div class="card-header"><h2>Staatsflagge</h2><span class="pill">Vorbereitung</span></div><p class="details">Hier siehst du alle anonymen Flaggenentwürfe.</p><div id="sas-flag-voting-slot"><p class="details">Die Flaggenentwürfe werden geladen …</p></div></section></div><h2 class="section-title">Weitere Abstimmungen</h2><div class="grid two">'+(blocks||'<section class="card">'+empty("Noch keine weiteren Abstimmungen veröffentlicht.")+'</section>')+'</div>'+adminResults;
  }
  function overlordPage(){
    return header("SYSTEM","Overlord.","Geschützter Systemstatus und API-Gateway. Keine personenbezogenen Daten.")+
      '<section class="card"><h2>Gateway-Status</h2><p id="sas-overlord-result" class="details" role="status">Systemstatus wird geprüft …</p>'+
      '<p class="details">Die Diagnose wird beim Öffnen dieser Seite geladen.</p></section>'+
      '<section class="card"><h2>Reichweite der Kennzahlen</h2><p class="details">Die Zahlen gelten nur pro Cloudflare-Worker-Instanz. Es gibt keine globalen Zähler oder ein globales Rate-Limit. Direkte Supabase-API-Anfragen werden hier nicht erfasst. Die Daten werden nicht persistent gespeichert.</p></section>';
  }
  async function overlordRefresh(){
    if(!state.user||state.profile?.role!=="admin")return;
    var target=document.getElementById("sas-overlord-result");
    if(!target)return;
    try{
      var session=await api.auth.getSession();
      var jwt=session.data?.session?.access_token;
      if(!jwt)throw Error("Keine gültige Sitzung");
      var response=await fetch("/api/v1/overlord/metrics",{headers:{authorization:"Bearer "+jwt},cache:"no-store"});
      if(!response.ok)throw Error("Status nicht verfügbar (HTTP "+response.status+")");
      var data=await response.json();
      if(state.page!=="overlord"||target!==document.getElementById("sas-overlord-result"))return;
      var counters=data.counters||{};
      target.textContent="Instanz-Laufzeit: "+(data.uptimeSeconds||0)+" s · "+
        "Zugriffe: "+(counters.requests||0)+" · Weitergeleitet: "+(counters.forwarded||0)+
        " · Abgewiesen: "+(counters.rejected||0)+" · Gedrosselt: "+(counters.throttled||0)+
        " · Fehler: "+(counters.errors||0)+" · Gleichzeitig: "+(data.active||0);
    }catch(e){target.textContent="Diagnose nicht verfügbar: "+(e?.message||"Unbekannter Fehler");}
  }
  // Use only assigned five-digit citizen numbers in the admin-only directory.
  // The legacy alias remains the transport identifier until the backend cutover.
  var supportLookupSequence=0;
  function supportCitizenNumber(u){
    return u&&u.role!=="admin"&&typeof u.sas_number==="string"&&/^[0-9]{5}$/.test(u.sas_number)?u.sas_number:null;
  }
  function supportIdCandidates(value,users){
    var digits=String(value||"").trim();
    if(!/^[0-9]{2,5}$/.test(digits))return [];
    var exact=new Map(),transport=new Map();
    for(var row of (users||[])){
      if(!row)continue;
      var login=row.login_id,n=supportCitizenNumber(row);
      if(typeof login==="string"&&login.startsWith(digits))transport.set(login,(transport.get(login)||0)+1);
      if(n&&n===login&&n.startsWith(digits))exact.set(n,(exact.get(n)||0)+1);
    }
    return [...exact.keys()].filter(function(n){return exact.get(n)===1&&transport.get(n)===1;}).sort().slice(0,10);
  }
  function resolveSupportLookup(value,users){
    var raw=String(value||"").trim();
    if(!/^[0-9]{5}$/.test(raw))throw Error("Bitte eine fünfstellige Bürgerkennung eingeben.");
    var matches=(users||[]).filter(function(u){return supportCitizenNumber(u)===raw&&u.login_id===raw;});
    if(matches.length!==1||(users||[]).filter(function(row){return row&&row.login_id===raw;}).length!==1)throw Error("Keine eindeutige Bürgerkennung gefunden. Aktualisiere die Kontenliste.");
    return {loginId:raw,number:raw};
  }
  function supportContextMatches(seq,actor){
    return supportLookupSequence===seq&&state.user?.id===actor&&state.profile?.role==="admin"&&state.page==="itsupport";
  }
  function updateSupportSuggestions(){
    var field=document.getElementById("sas-support-id");
    var list=document.getElementById("sas-support-suggestions");
    if(!field||!list)return;
    var matches=state.profile?.role==="admin"&&state.page==="itsupport"?
      supportIdCandidates(field.value,state.users):[];
    list.hidden=!matches.length;
    field.setAttribute("aria-expanded",String(matches.length>0));
    list.innerHTML=matches.map(function(id){
      return '<button type="button" class="sas-support-suggestion" data-support-suggest="'+esc(id)+'" aria-label="Bürgerkennung '+esc(id)+' auswählen und suchen">'+
        esc(id)+'</button>';
    }).join("");
  }
  function supportPage(){
    var statuses={active:"Aktiv",temporary:"Passwortwechsel ausstehend",inactive:"Gesperrt oder inaktiv",deletion:"Löschung beantragt"};
    var account=supportAccount;
    return header("ADMINISTRATION","Konten & SaS-IT-Support","Bürgerkonten anhand der fünfstelligen Nummer finden und bei Bedarf ein vorläufiges Passwort ausgeben.")+
      '<section class="card"><form id="sas-support-lookup"><div class="form-group"><label for="sas-support-id">Bürgerkennung</label><input class="field" id="sas-support-id" name="login_id" placeholder="01234" maxlength="5" pattern="[0-9]{5}" inputmode="numeric" autocapitalize="none" autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-expanded="false" aria-controls="sas-support-suggestions" required><div id="sas-support-suggestions" class="sas-support-suggestions" role="group" aria-label="Passende Bürgerkennungen" hidden></div><p class="field-help">Ab zwei Ziffern erscheinen passende fünfstellige Bürgerkennungen. Verwende ausschließlich die zugewiesene fünfstellige SAS-Nummer.</p></div><button type="submit" class="btn primary">Konto suchen</button></form></section>'+
      (account?'<section class="card" id="sas-support-result"><h2>'+esc(account.display_number||"Bürgerkennung noch nicht zugewiesen")+'</h2><p>'+esc(statuses[account.status])+'</p>'+
      (!["active","temporary"].includes(account.status)?"":'<form id="sas-support-reset"><fieldset class="sas-legal-fieldset"><legend>Persönliche Identitätsprüfung</legend><label class="sas-legal-check"><input type="checkbox" name="identity_checked" required> <span>Ich habe die Identität der Person vor Ort anhand der geschützten Ausgabeliste der Schule geprüft. Kennung und QR-Code allein reichen dafür nicht aus.</span></label></fieldset><p class="field-help">Nach dem Zurücksetzen muss sich die Person erneut anmelden und ein eigenes Passwort festlegen.</p><button type="submit" class="btn primary">Vorläufiges Passwort erzeugen</button></form>')+'</section>':'');
  }

  async function supportRequest(action, login, verified){
    if(state.profile?.role!=="admin"||state.page!=="itsupport")throw Error("Keine Administratorberechtigung.");
    var response=await api.auth.getSession();
    var access=response.data?.session?.access_token;
    if(response.error||!access)throw Error("Bitte melde dich erneut an.");
    var result=await fetch(cfg.supabaseUrl+"/functions/v1/sas-account-support",{
      method:"POST",headers:{"Content-Type":"application/json","apikey":cfg.supabaseAnonKey,"Authorization":"Bearer "+access},
      body:JSON.stringify({action:action,login_id:login,identity_checked:verified}),cache:"no-store"
    });
    var body=await result.json().catch(function(){return {};});
    if(!result.ok||!body.login_id)throw Error(body.error||"Die Kontenhilfe ist gerade nicht verfügbar.");
    return body;
  }

  function showSupportSlip(result,number){
    mount(header("ADMINISTRATION","Passwort zurückgesetzt","Übergib das vorläufige Passwort direkt an die geprüfte Person. Nach dem Schließen kannst du es nicht erneut abrufen.")+
      '<section class="card" id="sas-support-slip"><h2>Roth Vegas · Zugangsdaten</h2><p>Bürgerkennung <strong>'+esc(number||"Noch nicht zugewiesen")+'</strong></p>'+((!number||result.login_id!==number)?'<p>Anmeldekennung <strong>'+esc(result.login_id)+'</strong></p>':'')+'<p>Vorläufiges Passwort <strong id="sas-support-secret">'+esc(result.temporary_password)+'</strong></p><p>Melde dich im Schulportal an und lege anschließend dein eigenes Passwort fest.</p><p>'+esc(location.origin)+'</p></section>'+
      '<div class="button-row">'+btn("Passwort kopieren","support-copy")+btn("Übergabezettel drucken","support-print","dark")+btn("Schließen","support-close","dark")+'</div>');
  }

  function settingsPage(){
    var account={label:state.profile.role==="admin"?"Konto":state.profile.identity_scheme==="number"?"SAS-Nummer":"Bürgerkennung",value:state.profile.display_name};
    var memberOptions=(state.users||[]).map(function(u){return '<option value="'+esc(u.id)+'">'+esc(u.login_id||"Verwaltung")+' ('+esc(u.role)+')</option>';}).join("");
    var adminPanel=state.profile.role!=="admin"?"":'<h2 class="section-title">Administration</h2>'+btn("Konten & SaS-IT-Support","to-itsupport","dark")+'<div class="grid two"><section class="card"><div class="card-header"><h2>Guthaben ausgeben</h2><span class="pill blue">Nur Admin</span></div><form id="credit-form"><div class="form-group"><label for="credit-user">Mitglied</label><select id="credit-user" name="user_id" class="field" required>'+memberOptions+'</select></div><div class="form-group"><label for="credit-amount">Betrag in '+esc(units)+'</label><input id="credit-amount" name="amount" class="field" type="number" min=".01" max="10000" step=".01" required></div><div class="form-group"><label for="credit-note">Grund</label><input class="field" id="credit-note" name="note" maxlength="140" placeholder="z. B. Startguthaben"></div><button class="btn primary full" type="submit">Guthaben zuweisen</button></form><p class="field-help">Jede Ausgabe wird im digitalen Buchungsverlauf dokumentiert.</p></section><section class="card"><div class="card-header"><h2>Kassenberechtigung</h2><span class="pill">Rollen</span></div><form id="permission-form"><div class="form-group"><label for="permission-user">Mitglied</label><select class="field" id="permission-user" name="user_id" required>'+memberOptions+'</select></div><div class="form-group"><label for="permission-role">Berechtigung</label><select class="field" id="permission-role" name="enabled"><option value="true">Kassenpersonal</option><option value="false">Normales Mitglied</option></select></div><button class="btn dark full" type="submit">Berechtigung speichern</button></form><p class="field-help">Administratorrollen können hier nicht vergeben oder entfernt werden.</p></section></div>';
    var approvePanel=state.profile.role==="admin"?'<h2 class="section-title">Stimmberechtigungen</h2><section class="card"><h2>Teilnahme freischalten</h2><p class="details" style="margin-top:12px">Hier verwaltest du die Stimmberechtigung bestehender Bürgerkonten. Änderungen werden serverseitig geprüft.</p><form id="vote-permission-form"><div class="form-group"><label for="vote-user">Nutzer</label><select class="field" id="vote-user" name="user_id" required>'+(state.users||[]).map(function(u){return '<option value="'+esc(u.id)+'">'+esc(u.login_id||"Verwaltung")+(u.vote_eligible?" · freigegeben":" · gesperrt")+'</option>';}).join("")+'</select></div><div class="form-group"><label for="vote-permission">Stimmrecht</label><select class="field" id="vote-permission" name="enabled"><option value="true">Freigeben</option><option value="false">Sperren</option></select></div><button type="submit" class="btn dark">Berechtigung speichern</button></form><p class="field-help">Eine nachträgliche Sperre löscht keine bereits abgegebenen Stimmen.</p></section>':"";
    var deletionPanel=state.profile.role!=="admin"?"":'<section class="card" style="margin-top:20px"><h2>Offene Datenlöschanträge</h2><p class="field-help">Nur Kennungen, keine Klarnamen. Nach Prüfung Daten in allen Projekttabellen und Backups löschen oder rechtlich notwendige Nachweise dokumentieren. Das Markieren als geprüft löscht noch nichts.</p>'+
      ((state.deletionRequests||[]).length?(state.deletionRequests||[]).map(function(q){return '<div class="settings-row"><div><strong>'+esc(q.login_id)+'</strong><p>Beantragt am '+esc(time(q.requested_at))+' · '+esc(q.status)+' · Grund: '+esc(({keine_angabe:"Keine Angabe",datenschutz:"Datenschutzbedenken",nicht_mehr_nutzen:"Nicht mehr nutzen",sonstiges:"Anderer Grund"})[q.reason_code]||"Keine Angabe")+'</p></div>'+(q.status==="beantragt"?'<form data-action="review-data-deletion"><input type="hidden" name="user_id" value="'+esc(q.user_id)+'"><button class="btn dark" type="submit">Prüfung beginnen</button></form>':'')+'</div>';}).join(""):'<p class="field-help">Keine offenen Anträge.</p>')+'</section>';
    if(state.page==="admin")return header("VERWALTUNG","Administration.","Guthaben, Rollen und Stimmrecht für unseren Schulstaat verwalten.")+((state.profile.role==="admin"||state.schoolRoles?.operator)?'<section class="card"><h2>ViSA-Verwaltung</h2><a class="btn dark" href="/visa-vorort.html?view=staff">ViSA-Personal</a></section>':"")+adminPanel+approvePanel+deletionPanel+reportLink();
    return header(state.page==="admin"?"VERWALTUNG":"MEIN BEREICH",state.page==="admin"?"Administration":"Einstellungen",state.page==="admin"?"Berechtigungen und Guthaben für unseren Schulstaat verwalten.":"Dein Profil, dein Passwort und deine Geräte.")+reportLink()+
      (isAdminWorkspace()?'<section class="card" id="sas-admin-mfa"></section>':"")+
      (allowed("idcard")?'<section class="card"><h2>Schülerausweis drucken</h2><p class="details">Aktueller Ausweis mit Rolle und dauerhaftem QR-Code als PDF im Kreditkartenformat (85,60 × 53,98 mm). Beim Drucken tatsächliche Größe (100 %) wählen.</p>'+btn("Schülerausweis als PDF herunterladen","download-student-card-pdf")+'</section>':"")+
      '<section class="card"><div class="card-header"><h2>Einführung in das Portal</h2><span class="pill blue">Interaktiv</span></div><p class="details">Finde die Funktionen, die für dein Konto freigeschaltet sind. Der Rundgang löst keine Zahlung aus.</p><button class="btn" type="button" data-action="restart-tutorial">Kurzen Rundgang öffnen</button></section>'+
      '<div class="grid two"><section class="card"><h2>Benutzerkonto</h2><div class="divider"></div><div class="settings-row"><div><strong>'+account.label+'</strong><p>'+esc(account.value)+'</p></div>'+(["number","legacy"].includes(state.profile.identity_scheme)?btn("Kennung kopieren","copy-citizen","dark"):'')+'</div><div class="settings-row"><div><strong>Rolle</strong><p>'+roleLabel()+'</p></div></div><div class="divider"></div>'+btn("Abmelden","logout","")+'</section><section class="card"><h2>Kameraberechtigung</h2><div class="divider"></div><p class="details">HTTPS-Status: '+(window.isSecureContext?"Sicherer Kontext":"Unsicherer Kontext")+'. Kamera wird nur auf deinen Wunsch aktiviert und niemals aufgezeichnet.</p>'+btn("Kamerazugriff testen","camera-test")+'<div class="divider"></div><p class="details">Kontoeinheit: '+esc(units)+'. Keine Euro-Bankgutschrift; die Schulwährung kann jedoch mit echten Euro erworben werden.</p></section></div>'+'<section class="card" style="margin-top:20px"><h2>Passwort ändern</h2><p class="field-help">Wähle ein individuelles, mindestens 12 Zeichen langes Passwort. Deine aktuelle Anmeldung muss gültig sein.</p><form id="password-change-form"><div class="form-group"><label for="change-pw">Neues Passwort</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="change-pw" name="password" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="change-pw" aria-controls="change-pw" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div><div class="form-group"><label for="change-pw-repeat">Passwort wiederholen</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="change-pw-repeat" name="repeat" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="change-pw-repeat" aria-controls="change-pw-repeat" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div><button type="submit" class="btn dark">Passwort aktualisieren</button></form></section>'+'<section class="card" style="margin-top:20px"><h2>Datenschutz und Datenlöschung</h2><p class="field-help">Du kannst kostenlos und ohne Begründung die Löschung deiner Projektdaten beantragen.</p><p><a href="/datenschutz.html" target="_blank" rel="noopener noreferrer">Datenschutz</a> · <a href="/nutzungsregeln.html" target="_blank" rel="noopener noreferrer">Nutzungsregeln</a></p><button class="btn dark" type="button" data-action="open-deletion">Datenlöschung beantragen</button></section>'+(state.page==="admin"?adminPanel+approvePanel+deletionPanel:"");
  }
  function passwordRecoveryView(){
    return '<section class="welcome-side" style="max-width:560px;margin:48px auto"><div class="login-box">'+header("KONTO SICHERN","Neues Passwort festlegen.","Du hast einen Wiederherstellungslink geöffnet. Wähle jetzt ein eigenes Passwort.")+'<form id="password-recovery-form"><div class="form-group"><label for="recovery-pw">Neues Passwort (mindestens 12 Zeichen)</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="recovery-pw" name="password" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="recovery-pw" aria-controls="recovery-pw" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div><div class="form-group"><label for="recovery-pw-repeat">Passwort wiederholen</label><span class="sas-password-input"><input class="field" type="password" autocomplete="new-password" id="recovery-pw-repeat" name="repeat" minlength="12" required><button type="button" class="sas-password-toggle" data-password-toggle="recovery-pw-repeat" aria-controls="recovery-pw-repeat" aria-label="Passwort anzeigen" title="Passwort anzeigen" aria-pressed="false"><svg class="sas-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="sas-eye-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.58 5.15A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-3.03 3.8M6.7 6.7C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 4.37-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg></button></span></div><button type="submit" class="btn primary full">Neues Passwort speichern</button></form></div></section>';
  }
  function render(){
    footerReport(false);
    clearMfa();
    if(disposeBugReports){disposeBugReports();disposeBugReports=null;}
    state.editing=false;
    if(!api)return setup();
    if(state.user&&mfaGate){
      document.title="Anmeldung · Roth Vegas";
      if(mfaGate==="loading"){root.textContent="Anmeldung wird geprüft …";return;}
      root.innerHTML='<section class="welcome-side" style="max-width:560px;margin:48px auto"><div class="login-box" id="sas-admin-mfa"></div></section>';
      mountAdminMfa(mfaGate);return;
    }
    if(state.user&&state.deletionStatus?.requested){dataDeletionPendingView();return;}
    if(state.user&&state.showDeletionForm){dataDeletionRequestView();return;}
    if(state.user?.app_metadata?.sas_initial_password===true){rosterFirstLoginView();return;}
    if(state.recovering&&state.user){root.innerHTML=passwordRecoveryView();return;}
    if(state.user&&state.legalStatus?.needs_acknowledgement){schoolLegalView();return;}
    if(!state.user){document.title="Anmelden · Roth Vegas";return login();}
    if(!state.profile||!state.wallet){root.textContent="Profil oder Guthaben konnte nicht geladen werden. Bitte Zugang und Datenbankkonfiguration prüfen.";return;}
    var views={home:dashboard,wallet:wallet,pay:pay,register:register,history:historyPage,votes:votesPage,settings:settingsPage,apps:appDirectory,admin:settingsPage,itsupport:supportPage,overlord:overlordPage};
    if(!allowed(state.page)){state.page="home";}
    document.title=label(state.page)+" · Roth Vegas";
    if(state.page==="tax"){mount(header("FINANZEN","Staatssteuerkonto","Digitale Steuer, Bargeld und Rückbuchungen getrennt abrechnen.")+'<div id="school-tax-admin"></div>');mountTaxAdmin();return;}
    if(state.page==="bugreport"){mount('<section class="card" id="sas-bug-reports"></section>');var source=reportContext?.user===state.user.id?reportContext:null;var incident=lastReportError?.user===state.user.id&&lastReportError?.page===source?.page?lastReportError.id:null;disposeBugReports=window.SAS_BUG_REPORTS.mount({host:document.getElementById("sas-bug-reports"),api:api,isAdmin:isAdminWorkspace(),page:source?.page||"home",locationPath:location.pathname,appVersion:document.documentElement.dataset.appVersion,errorId:incident});return;}
    if(state.page==="home"&&(isPreviewMember()||isAdminWorkspace())){mount(dashboard());return;}
    if(state.page==="home"&&window.SAS_PORTAL_EXTRAS){
       mount(dashboard());
       void window.SAS_PORTAL_EXTRAS.enrichHome({api:api,user:state.user,profile:state.profile,schoolRoles:state.schoolRoles,polls:state.polls,target:document.getElementById("sas-personal-hub")}).catch(function(){});
       return;
     }
     if((state.page==="applications"||state.page==="updates")&&window.SAS_PORTAL_EXTRAS){
       mount('<div id="sas-portal-hub"></div>');
       var task=state.page==="applications"?window.SAS_PORTAL_EXTRAS.showApplications:window.SAS_PORTAL_EXTRAS.showUpdates;
       void task({api:api,user:state.user,profile:state.profile,polls:state.polls,target:document.getElementById("sas-portal-hub")}).catch(fail);
       return;
     }
     if(state.page==="overlord"){mount(overlordPage());void overlordRefresh();return;}
    if(state.page==="votes"&&window.SAS_FLAG_VOTING){
      mount(votesPage());
      var flagSlot=document.getElementById("sas-flag-voting-slot");
      if(flagSlot){
        flagSlot.dataset.voteEligible=String(Boolean(state.profile.vote_eligible));
        void window.SAS_FLAG_VOTING.enhance({api:api,polls:state.polls,target:flagSlot}).catch(fail);
      }
      return;
    }
    if(state.page==="map"&&window.SAS_SHOP_PLAN){mount('<div id="sas-school-shop-plan"></div>');window.SAS_SHOP_PLAN.show({api:api,user:state.user,profile:state.profile,focusRoom:window.SAS_MAP_FOCUS_CODE||"",target:document.getElementById("sas-school-shop-plan")}).catch(fail);window.SAS_MAP_FOCUS_CODE="";return;}
    if(state.page==="roles"&&window.SAS_SCHOOL_ROLES){
      if(!allowed("roles")){state.page="home";mount(dashboard());return;}
      mount('<div id="school-roles-root"></div>');
      window.SAS_SCHOOL_ROLES.show({api:api,profile:state.profile,schoolRoles:state.schoolRoles,target:document.getElementById("school-roles-root")}).catch(fail);
      return;
    }
    if(state.page==="workhours"&&window.SAS_WORK_HOURS){
      mount('<div id="school-workhours-root"></div>');
      window.SAS_WORK_HOURS.show({api:api,profile:state.profile,schoolRoles:state.schoolRoles,target:document.getElementById("school-workhours-root")}).catch(fail);
      return;
    }
    if(state.page==="myjob"){
      mount('<section class="card"><div class="card-header"><h2>Mein Beruf</h2></div><p>Wähle deine Berufsbezeichnung. Daraus entstehen keine Sonderrechte. Admin, Operator, Polizei und Parlament sind reserviert.</p><form id="sas-myjob-form"><label for="sas-job-title">Berufsbezeichnung</label><input class="field" id="sas-job-title" name="title" minlength="3" maxlength="65" required placeholder="z. B. Bäcker"><button class="btn primary" type="submit">Beruf speichern</button></form><p id="sas-myjob-status" aria-live="polite"></p></section>');
      rpc("my_school_job_title",{}).then(function(v){var f=document.getElementById("sas-job-title");if(f&&v)f.value=v;}).catch(fail);
      return;
    }
    if(state.page==="admincredit"&&window.SAS_ADMIN_CREDIT){
      if(!allowed("admincredit")){state.page="home";mount(dashboard());return;}
      mount('<div id="sas-admin-credit"></div>');
      window.SAS_ADMIN_CREDIT.show({api:api,profile:state.profile,target:document.getElementById("sas-admin-credit")}).catch(fail);
      return;
    }
    if((state.page==="cardshop"||state.page==="cardorders")&&window.SAS_CARD_SHOP){
      mount('<div id="sas-cardshop-root"></div>');
      window.SAS_CARD_SHOP.show({api:api,user:state.user,profile:state.profile,schoolRoles:state.schoolRoles,page:state.page,target:document.getElementById("sas-cardshop-root")}).catch(fail);
      return;
    }
    if(state.page==="shopmanage"&&window.SAS_SHOPS){
      mount('<div id="sas-shop-root"></div>');
      window.SAS_SHOPS.show({api:api,user:state.user,profile:state.profile,schoolRoles:state.schoolRoles,target:document.getElementById("sas-shop-root")}).catch(fail);
      return;
    }
    if(state.page==="attendance"&&window.SAS_ATTENDANCE){
      if(!allowed("attendance")){state.page="home";mount(dashboard());return;}
      mount('<div id="school-attendance-root"></div>');
      window.SAS_ATTENDANCE.show({api:api,profile:state.profile,schoolRoles:state.schoolRoles,target:document.getElementById("school-attendance-root")}).catch(fail);
      return;
    }
    if(window.SAS_FEATURES&&window.SAS_FEATURES.pages[state.page]){
      mount('<div id="sas-live-module" role="region" aria-label="'+esc(window.SAS_FEATURES.pages[state.page])+'"></div>');
      window.SAS_FEATURES.show({api:api,user:state.user,profile:state.profile,schoolRoles:state.schoolRoles,page:state.page,prefillRoomId:state.page==="rooms"?window.SAS_PREFILL_ROOM||null:null,target:document.getElementById("sas-live-module"),navigate:navigate}).catch(fail);if(state.page==="rooms")window.SAS_PREFILL_ROOM=null;
      return;
    }
    if(!allowed(state.page))state.page="home";
    mount((views[state.page]||dashboard)());
    if(state.page==="settings"&&isAdminWorkspace())mountAdminMfa("enroll");
  }
  function paymentURL(id){
    var u=new URL(location.href);u.search="";u.hash="";u.searchParams.set("pay",id);return u.href;
  }
  function codeToId(input){
    var value=String(input||"").trim();
    if(/^https?:\/\//i.test(value)){
      var u=new URL(value);
      if(u.origin!==location.origin||u.pathname!==location.pathname)throw Error("Zahlungslink stammt nicht von dieser Website.");
      value=u.searchParams.get("pay")||"";
    }else value=value.replace(/^NV-PAY:/i,"");
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))throw Error("Ungültiger QR-Code oder Zahlungslink.");
    return value.toLowerCase();
  }
  var invoiceSequence=0;
  function focusPayment(id){
    var node=document.getElementById(id);
    if(node){node.focus({preventScroll:true});node.scrollIntoView({block:"start"});}
  }
  function clearPaymentLink(){
    var url=new URL(location.href);url.searchParams.delete("pay");
    history.replaceState({},"",url.pathname+url.search+url.hash);deepLink=null;
  }
  async function copyActiveLink(){
    try{await navigator.clipboard.writeText(paymentURL(state.active.id));showToast("Zahlungslink kopiert.");}
    catch(e){var field=document.getElementById("active-pay-link");if(field){field.focus();field.select();}showToast("Kopieren nicht verfügbar. Wähle im markierten Link „Kopieren“.");}
  }
  async function readActivePayment(id){
    var row=await api.from("payment_requests").select("id,status,amount_cents,tax_net_cents,tax_cents,tax_rate_basis_points,note,expires_at").eq("id",id).single();
    if(row.error||!row.data)throw Error("Der Zahlungsstatus ist gerade nicht verfügbar.");
    return row.data;
  }
  async function openInvoice(input){
    if(!state.user||!allowed("pay")||state.recovering||state.user.app_metadata?.sas_initial_password===true||state.legalStatus?.needs_acknowledgement||state.deletionStatus?.requested||state.showDeletionForm)return;
    window.SAS_NFC?.cancel();
    var id=codeToId(input),user=state.user.id,page=state.page,sequence=++invoiceSequence;
    var invoice=await rpc("lookup_payment_request",{p_request_id:id});
    if(sequence!==invoiceSequence||state.user?.id!==user||state.page!==page)return;
    if(!invoice||invoice.id!==id.toLowerCase())throw Error("Die Zahlung konnte nicht geladen werden.");
    state.invoice=invoice;
    state.page="pay";render();focusPayment("payment-invoice");
  }
  async function openDeepLinkedPayment(){
    if(mfaGate||!deepLink||!state.user)return;
    if(!isPreviewMember())await openInvoice(deepLink);
    else showToast("Zahlungen sind in der Projektvorschau noch nicht freigeschaltet.");
  }
  async function releaseScanner(sc){
    if(sc){try{if(sc.isScanning)await sc.stop();}catch(e){}try{sc.clear();}catch(e){}}
  }
  var scannerSequence=0;
  async function stopScanner(){
    scannerSequence++;
    var sc=state.scanner;state.scanner=null;state.scanning=false;
    if(sc)document.getElementById("qr-reader")?.classList.add("reader-idle");
    await releaseScanner(sc);
  }
  async function scanStart(){
    if(state.scanner)return;
    if(!window.isSecureContext||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw Error("Kamerazugriff braucht eine direkte HTTPS-Website.");
    if(!window.Html5Qrcode)throw Error("Scannerbibliothek nicht geladen. QR-Bild oder Link verwenden.");
    var node=document.getElementById("qr-reader");if(!node)return;
    node.classList.remove("reader-idle");
    node.replaceChildren();
    var reader=new window.Html5Qrcode("qr-reader"),token=++scannerSequence;
    state.scanner=reader;
    try{
      await reader.start({facingMode:"environment"},{fps:10,qrbox:{width:200,height:200}},async function(result){
        if(!state.scanning||state.scanner!==reader)return;
        await stopScanner();
        try{await openInvoice(result);}catch(e){fail(e);if(state.page==="pay")render();}
      },function(){});
      if(token!==scannerSequence||state.scanner!==reader||state.page!=="pay"||document.hidden){await releaseScanner(reader);return;}
      state.scanning=true;showToast("Kamera läuft. Zahlungs-QR ausrichten.");
    }catch(e){
      if(state.scanner!==reader){await releaseScanner(reader);return;}
      await stopScanner();render();
      var msg=String(e&&e.message||e);
      if(/NotAllowed|Permission|denied/i.test(msg))throw Error("Kamera verweigert. Erlaube den Zugriff oder verwende ein QR-Bild oder den Link.");
      throw Error("Die Kamera konnte nicht starten. Verwende ein QR-Bild oder den Link.");
    }
  }
  async function scanFile(file){
    if(!window.Html5Qrcode)throw Error("QR-Bibliothek nicht geladen. Link manuell eingeben.");
    await stopScanner();
    var node=document.getElementById("qr-reader");if(!node)return;
    var seq=++scannerSequence;
    node.classList.remove("reader-idle");
    node.replaceChildren();
    var qr=new window.Html5Qrcode("qr-reader");
    try{var value=await qr.scanFile(file,true);if(seq===scannerSequence&&state.page==="pay")await openInvoice(value);}
    catch(e){if(seq===scannerSequence&&state.page==="pay"){render();throw Error("Das Bild konnte nicht als Zahlungs-QR geöffnet werden. Prüfe den Code oder verwende den Link.");}}
    finally{await releaseScanner(qr);}
  }
  async function cameraTest(){
    if(!window.isSecureContext||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw Error("Kamera erfordert HTTPS und direkten Browseraufruf.");
    var stream;
    try{
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
      showToast("Kamera erfolgreich getestet. Stream beendet.");
    }catch(e){
      if(e.name==="NotAllowedError")throw Error("Kameraberechtigung verweigert. Bitte Browser-Websiteberechtigungen prüfen.");
      throw e;
    }finally{if(stream)stream.getTracks().forEach(function(t){t.stop();});}
  }
  // Per-tab navigation context for native browser pull-to-refresh.
  // No credentials or personal data are persisted.
  function rememberPage(id){
    if(!state.user || !allowed(id))return;
    try{window.sessionStorage.setItem("sas-current-section:"+state.user.id,id);}catch(_){}
  }
  function restorePage(){
    if(!state.user || deepLink)return;
    if(location.hash==="#votes"||location.hash==="#itsupport"){
      if(!state.profile)return;
      var requested=location.hash.slice(1);
      if(allowed(requested)){state.page=requested;rememberPage(requested);}
      history.replaceState(null,"",location.pathname+location.search);
      return;
    }
    try{
      var saved=window.sessionStorage.getItem("sas-current-section:"+state.user.id);
      if(saved && allowed(saved))state.page=saved;
    }catch(_){}
  }
  async function navigate(id){if(state.busy||(window.SAS_FEATURES&&window.SAS_FEATURES.isBusy())){showToast("Bitte warte, bis die Änderung gespeichert ist.");return;}if(!allowed(id))return;if(id==="bugreport"&&state.page!==id)reportContext={page:state.page,user:state.user.id};window.SAS_NFC?.cancel();invoiceSequence++;state.invoice=null;await stopScanner();if(window.SAS_ATTENDANCE)await window.SAS_ATTENDANCE.stop();if(window.SAS_WORK_HOURS)await window.SAS_WORK_HOURS.stop();supportAccount=null;state.page=id;rememberPage(id);state.editing=false;render();if(["home","wallet","history","votes"].includes(id))void refresh(true);window.scrollTo(0,0);var main=document.getElementById("main-content");if(main)main.focus({preventScroll:true});}
  function tutorialOptions(){return {previewOnly:isPreviewMember(),pollsOpen:!previewVotingClosed(),canOpen:allowed,auto:!deepLink&&state.page!=="itsupport"&&state.page!=="votes"};}
  function tutorialCanStart(){
    return !mfaGate&&state.user&&state.profile&&!state.recovering&&state.user.app_metadata?.sas_initial_password!==true&&
      !state.legalStatus?.needs_acknowledgement&&!state.deletionStatus?.requested&&!state.showDeletionForm&&window.SAS_TUTORIAL;
  }
  window.SAS_TUTORIAL_NAV=function(page){if(allowed(page))return navigate(page);};
  async function action(id,pollId){
    if(state.busy)return;
    var pendingConfirm=null;
    try{
      if(id==="open-search"){document.getElementById("portal-search").showModal();return;}
      if(id==="close-search"){document.getElementById("portal-search").close();return;}
      if(id.indexOf("to-")===0)return await navigate(id.slice(3));
      if(id==="download-student-card-pdf"){
        if(!allowed("idcard")||!window.SAS_FEATURES?.downloadCardPdf)throw Error("Kein Schülerausweis verfügbar.");
        var uid=state.user.id;
        var printButton=document.querySelector('[data-action="download-student-card-pdf"]');
        if(printButton?.disabled)return;
        if(printButton)printButton.disabled=true;
        try{
          if(await window.SAS_FEATURES.downloadCardPdf({api:api,user:state.user,profile:state.profile,schoolRoles:state.schoolRoles},()=>state.user?.id===uid&&state.page==="settings"))showToast("PDF erstellt. Druckgröße: 100 %.");
        }finally{if(printButton)printButton.disabled=false;}
        return;
      }
      if(id==="copy-citizen"&&["number","legacy"].includes(state.profile?.identity_scheme)){
        await navigator.clipboard.writeText(state.profile.display_name);showToast("Kennung kopiert.");return;
      }
      if(state.page==="itsupport"&&state.profile?.role==="admin"){
        var secret=document.getElementById("sas-support-secret");
        if(id==="support-copy"&&secret){await navigator.clipboard.writeText(secret.textContent);showToast("Vorläufiges Passwort kopiert.");return;}
        if(id==="support-print"&&secret){window.print();return;}
        if(id==="support-close"){supportAccount=null;render();return;}
      }
      if(id==="camera-test")return await cameraTest();
      if(id==="restart-tutorial"&&tutorialCanStart())return await window.SAS_TUTORIAL.reopen(api,state.user.id,tutorialOptions());
      if(id==="close-poll"){
        if(!state.profile||(state.profile.role!=="admin"))throw Error("Keine Verwaltungsberechtigung");
        if(!window.confirm("Diese Abstimmung wirklich schließen? Danach sind keine Stimmen mehr möglich."))return;
        state.busy=true;
        await rpc("admin_close_poll",{p_poll_id:pollId});
        await fetchData();render();showToast("Abstimmung geschlossen.");return;
      }
      if(id==="nfc-read"||id==="nfc-write")return await runPaymentNfc(id==="nfc-read"?"read":"write");
      if(id==="scan-start"){window.SAS_NFC?.cancel();return await scanStart();}
      if(id==="scan-pick"){document.getElementById("scan-file")?.click();return;}
      if(id==="scan-stop"){await stopScanner();render();return;}
      if(id==="cancel"){state.invoice=null;clearPaymentLink();render();document.querySelector('[data-action="scan-start"]')?.focus();return;}
      if(id==="open-deletion"){state.showDeletionForm=true;state.deletionStage=1;state.deletionReadToEnd=false;render();return;}
      if(id==="deletion-proceed"){if(!state.showDeletionForm||!state.deletionReadToEnd)return;state.deletionStage=2;render();return;}
      if(id==="deletion-back"){state.deletionStage=1;render();return;}
      if(id==="close-deletion"){state.showDeletionForm=false;state.deletionStage=1;state.deletionReadToEnd=false;render();return;}
      if(id==="logout"){window.SAS_NFC?.cancel();if(window.SAS_TUTORIAL)window.SAS_TUTORIAL.logout();await stopScanner();if(window.SAS_ATTENDANCE)await window.SAS_ATTENDANCE.stop();var o=await api.auth.signOut();if(o.error)throw o.error;return;}
      if(id==="copy"&&state.active&&document.getElementById("active-pay-link")){await copyActiveLink();return;}
      if(id==="payment-status"&&state.active){
        state.busy=true;
        state.active=await readActivePayment(state.active.id);render();focusPayment("active-payment");return;
      }
      if(id==="confirm"&&state.invoice){
        state.busy=true;
        pendingConfirm=root.querySelector('[data-action="confirm"]');
        if(pendingConfirm){
          pendingConfirm.disabled=true;
          pendingConfirm.setAttribute("aria-busy","true");
        }
        await rpc("settle_payment_request",{p_request_id:state.invoice.id});
        state.invoice=null;
        clearPaymentLink();
        try{await fetchData();state.page="wallet";render();showToast("Zahlung erfolgreich verbucht.");}
        catch(e){render();showToast("Zahlung verbucht. Dein aktuelles Guthaben kann gerade nicht geladen werden.");}
      }
    }catch(e){fail(e);}finally{
      state.busy=false;
      if(pendingConfirm?.isConnected){
        pendingConfirm.removeAttribute("aria-busy");
        pendingConfirm.disabled=false;
      }
    }
  }
  async function handleForm(form){
    if(state.busy)return;
    state.busy=true;
    var data=new FormData(form), submit=form.querySelector('[type="submit"]');
    if(submit){submit.disabled=true;submit.setAttribute?.("aria-busy","true");}
    try{
      if(form.id==="sas-support-lookup"){
        supportAccount=null;
        var lookupSeq=++supportLookupSequence,lookupActor=state.user?.id;
        try{
          var lookup=resolveSupportLookup(data.get("login_id"),state.users);
          var found=await supportRequest("lookup",lookup.loginId,false);
          if(!supportContextMatches(lookupSeq,lookupActor))return;
          if(found.login_id!==lookup.loginId)throw Error("Kontozuordnung konnte nicht bestätigt werden. Bitte aktualisieren.");
          supportAccount={...found,display_number:lookup.number,actor:lookupActor};
        }finally{if(supportContextMatches(lookupSeq,lookupActor))render();}
        return;
      }
      if(form.id==="sas-support-reset"){
        var verified=data.get("identity_checked")==="on";
        if(!supportAccount||!verified||supportAccount.actor!==state.user?.id)throw Error("Bitte prüfe und bestätige zuerst die Identität.");
        var target=supportAccount.login_id,supportNumber=supportAccount.display_number;
        var resetActor=state.user?.id,resetSeq=++supportLookupSequence;
        supportAccount=null;
        var result;
        try{result=await supportRequest("reset",target,verified);}
        catch(error){render();throw error;}
        if(!supportContextMatches(resetSeq,resetActor))return;
        if(!result.temporary_password||result.login_id!==target){render();throw Error("Das vorläufige Passwort konnte nicht sicher angezeigt werden.");}
        showSupportSlip(result,supportNumber);
        return;
      }
      if(form.dataset?.action==="review-data-deletion"){
        await rpc("admin_review_school_deletion_request",{p_user_id:String(data.get("user_id")||"")});
        await fetchData();render();showToast("Löschantrag in Prüfung.");return;
      }
      if(form.id==="data-deletion-request-form"){
        if(!state.showDeletionForm||state.deletionStage!==2||!state.deletionReadToEnd)
          throw Error("Bitte zuerst die Folgen der Datenlöschung ansehen.");
        var requestedReason=String(data.get("reason")||"");
        if(!["datenschutz","nicht_mehr_nutzen","sonstiges","keine_angabe"].includes(requestedReason))
          throw Error("Bitte eine Antwort auswählen. Du kannst „Will ich nicht angeben“ wählen.");
        state.deletionStatus=await rpc("request_my_school_data_deletion",{p_reason:requestedReason});
        state.showDeletionForm=false;render();showToast("Löschantrag eingereicht.");return;
      }
      if(form.id==="school-legal-form"){
        if(data.get("notice_read")!=="on"||data.get("rules_accepted")!=="on")throw Error("Bitte beide Pflichtbestätigungen auswählen.");
        await rpc("acknowledge_school_legal_v2",{p_notice_read:true,p_rules_accepted:true,p_notice_version:"2026-11-03",p_rules_version:"2026-12-04"});
        state.legalStatus=await rpc("school_legal_status",{});
        render();showToast("Bestätigung gespeichert.");return;
      }
      if(form.id==="roster-first-password-form"){
        var pw=String(data.get("password")||"");
        if(pw.length<12||pw.length>128||!/[A-Za-z]/.test(pw)||!/[^A-Za-z]/.test(pw))
          throw Error("Mindestens 12 Zeichen mit Buchstaben und Zahlen oder Sonderzeichen verwenden.");
        if(pw!==String(data.get("repeat")||""))throw Error("Die neuen Passwörter stimmen nicht überein.");
        if(data.get("notice_read")!=="on"||data.get("rules_accepted")!=="on")throw Error("Bitte beide Pflichtbestätigungen auswählen.");
        await rpc("acknowledge_school_legal_v2",{p_notice_read:true,p_rules_accepted:true,p_notice_version:"2026-11-03",p_rules_version:"2026-12-04"});
        var changed=await api.auth.updateUser({password:pw});
        if(changed.error)throw changed.error;
        var refreshed=await api.auth.refreshSession();
        if(refreshed.error)throw refreshed.error;
        state.user=refreshed.data.user;
        if(state.user?.app_metadata?.sas_initial_password===true)
          throw Error("Passwort geändert, aber die Erstaktivierung wurde serverseitig noch nicht bestätigt.");
        await fetchData();state.page="home";render();showToast("Persönliches Passwort gespeichert.");
        return;
      }
      if(form.id==="sas-myjob-form"){
        var chosen=String(data.get("title")||"").trim();
        await rpc("set_my_school_job_title",{p_title:chosen});
        var jobStatus=document.getElementById("sas-myjob-status");if(jobStatus)jobStatus.textContent="Beruf gespeichert – ohne zusätzliche Berechtigungen.";
        showToast("Berufsbezeichnung gespeichert.");
        return;
      }
      if(form.id==="password-recovery-form"||form.id==="password-change-form"){
        var replacement=String(data.get("password")||"");
        if(replacement.length<12)throw Error("Bitte ein Passwort mit mindestens 12 Zeichen verwenden.");
        if(replacement!==String(data.get("repeat")||""))throw Error("Die Passwörter stimmen nicht überein.");
        var changed=await api.auth.updateUser({password:replacement});
        if(changed.error)throw changed.error;
        state.recovering=false;
        if(location.hash)history.replaceState(null,"",location.pathname+location.search);
        if(state.user){await claimDesignatedAdmin();await fetchData();}
        showToast("Dein neues Passwort wurde gespeichert.");
        render();
      }
      if(form.id==="signup-form")throw Error("Eigenständige Registrierung ist deaktiviert. Bürgerkonten vergibt die Schulverwaltung.");
      if(form.id==="password-login-form"){
         showLoginError(form,"");
         connectionStatus("Anmeldung wird geprüft …");
         if(data.get("connection_sound")==="on")connectionTone();
        var stationName=String(data.get("email")||"").trim().toUpperCase().replace(/^VISA-STATION /,"VISA-STATION-");
        if(/^VISA-(?:STATION-0[1-4]|[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12})$/.test(stationName)){
          var stationPassword=String(data.get("password")||"");
          if(!/^[a-f0-9]{64}$/.test(stationPassword))throw Error("Kennung oder Passwort ist falsch.");
          var stationResult=await fetch(cfg.supabaseUrl+"/functions/v1/onsite-visa",{method:"POST",headers:{"Content-Type":"application/json","apikey":cfg.supabaseAnonKey},body:JSON.stringify({action:"station_login",key:stationPassword,input:{username:stationName}}),cache:"no-store"});
          if(!stationResult.ok)throw Error("Kennung oder Passwort ist falsch.");
          var stationSession=await stationResult.json();
          if(stationSession.role!=="visa_station"||!/^[a-f0-9]{64}$/.test(stationSession.session))throw Error("Stationsanmeldung fehlgeschlagen.");
          sessionStorage.setItem("sas.visa.station",stationSession.session);
          form.reset();location.assign("/visa-vorort.html?view=station");return;
        }
         var rawLogin=String(data.get("email")||"").trim().toUpperCase();
         var inputPassword=String(data.get("password")||"");
         if(/^[0-9]{5}$/.test(rawLogin)){
           var loginResult=await fetch(cfg.supabaseUrl+"/functions/v1/sas-login-short",{
             method:"POST",
             headers:{"Content-Type":"application/json","apikey":cfg.supabaseAnonKey},
             body:JSON.stringify({login_id:rawLogin,password:inputPassword}),
             cache:"no-store"
           });
           var loginPayload=await loginResult.json().catch(function(){return {};});
           if(!loginResult.ok){
             if(loginResult.status===429)throw Error("Zu viele Anmeldeversuche. Bitte warte kurz.");
             if(loginResult.status>=500)throw Error("Anmeldung vorübergehend nicht verfügbar.");
             throw Error("Kennung oder Passwort ist falsch.");
           }
           var established=await api.auth.setSession({
             access_token:loginPayload.access_token,refresh_token:loginPayload.refresh_token
           });
           if(established.error)throw established.error;
         }else{
           var longLogin=String(data.get("email")||"").trim();
           if(longLogin.indexOf("@")<0||/@accounts\.schule-als-staat\.invalid$/i.test(longLogin))throw Error("Bitte eine gültige fünfstellige SAS-Nummer eingeben.");
           var response=await api.auth.signInWithPassword({email:longLogin,password:inputPassword});
           if(response.error){
             if(response.error.status===429)throw Error("Zu viele Anmeldeversuche. Bitte warte kurz.");
             if(response.error.status>=500)throw Error("Anmeldung vorübergehend nicht verfügbar.");
             throw Error("Kennung oder Passwort ist falsch.");
           }
         }
       }
       if(form.id==="login-form"){
        var result=await api.auth.signInWithOtp({email:String(data.get("email")||"").trim(),options:{emailRedirectTo:location.origin+location.pathname+location.search,shouldCreateUser:false}});
        if(result.error)throw result.error;
        showToast("Bitte E-Mail prüfen und den Anmeldelink öffnen.");
      }
      if(form.id==="manual-form")await openInvoice(data.get("code"));
      if(form.id==="vote-form"||form.id==="flag-vote-form"){
        if(state.profile?.role!=="admin"||!state.profile.vote_eligible)throw Error("Keine Abstimmungsberechtigung.");
        var pollId=form.dataset.pollId;
        var selected=data.get("choice");
        if(!selected)throw Error("Wähle zuerst eine Antwort aus.");
        await rpc("submit_vote",{p_poll_id:pollId,p_option_id:String(selected)});
        await fetchData();render();showToast("Deine Stimme wurde gezählt.");
      }
      if(form.id==="poll-create"){
        if(state.profile.role!=="admin")throw Error("Keine Verwaltungsberechtigung.");
        var choices=String(data.get("options")||"").split(/\r?\n/).map(function(x){return x.trim();}).filter(Boolean);
        await rpc("admin_create_poll",{p_title:String(data.get("title")||"").trim(),p_description:String(data.get("description")||"").trim(),p_options:choices});
        await fetchData();render();showToast("Abstimmung veröffentlicht.");
      }
      if(form.id==="vote-permission-form"){
        if(state.profile.role!=="admin")throw Error("Keine Administratorberechtigung.");
        await rpc("admin_set_vote_eligibility",{p_user_id:String(data.get("user_id")),p_enabled:data.get("enabled")==="true"});
        await fetchData();render();showToast("Wahlberechtigung aktualisiert.");
      }
      if(form.id==="credit-form"){
        if(state.profile.role!=="admin")throw Error("Keine Administratorrechte.");
        await rpc("issue_credits",{p_user_id:String(data.get("user_id")),p_amount_cents:amount(data.get("amount")),p_note:String(data.get("note")||"").slice(0,140)});
        await fetchData();render();showToast("Guthaben sicher zugeteilt.");
      }
      if(form.id==="permission-form"){
        if(state.profile.role!=="admin")throw Error("Keine Administratorrechte.");
        await rpc("admin_set_cashier",{p_user_id:String(data.get("user_id")),p_enabled:data.get("enabled")==="true"});
        await fetchData();render();showToast("Kassenberechtigung geändert.");
      }
      if(form.id==="request-form"){
        if(!adminOrCashier())throw Error("Keine Kassenberechtigung");
        var cents=amount(data.get("amount")),note=String(data.get("note")||"").trim().slice(0,140);
        var rate=schoolTaxRate(state.taxSettings);if(rate===null)throw Error("Steuersatz nicht verfügbar. Seite neu laden.");
        var receipt=await rpc("create_payment_request_tax",{p_amount_cents:cents,p_note:note,p_expected_rate_basis_points:rate});
        if(!receipt?.id||!Number.isInteger(receipt.amount_cents))throw Error("Zahlungsbeleg konnte nicht bestätigt werden.");
        state.active=receipt;
        render();focusPayment("active-payment");showToast("Zahlungs-QR erstellt.");
      }
      if(form.id==="cash-form"){
        if(!adminOrCashier())throw Error("Keine Kassenberechtigung");
        if(cashRetryState()==="blocked")throw Error(cashRetryNotice("blocked"));
        if(schoolTaxRate(state.taxSettings)===null&&cashRetryState()!=="pending")throw Error("Steuersatz nicht verfügbar. Seite neu laden.");
        await window.SAS_SALE_RETRY.submit(rpc,state.user.id,"cash",{p_amount_cents:amount(data.get("amount")),p_note:String(data.get("note")||"").slice(0,140)});
        form.reset();
        try{await fetchData();render();}catch(e){showToast("Bargeldumsatz gebucht. Verlauf konnte nicht aktualisiert werden.");return;}
        showToast("Bargeldumsatz gebucht.");
      }
    }catch(e){
      if(form.id==="password-login-form"&&form.isConnected){
        connectionStatus("");
        showLoginError(form,loginErrorText(e));
      }else fail(e);
    }finally{
      state.busy=false;
      submit?.removeAttribute?.("aria-busy");
      if(form.id==="cash-form"&&form.isConnected)updateCashRetry(form);
      else if(submit&&submit.isConnected)submit.disabled=false;
    }
  }
  root.addEventListener("click",function(e){
    var visibilityButton=e.target.closest("[data-password-toggle]");
    if(visibilityButton&&visibilityButton.dataset&&visibilityButton.dataset.passwordToggle){
      e.preventDefault();
      var passwordInput=document.getElementById(visibilityButton.dataset.passwordToggle);
      if(!passwordInput||!visibilityButton.parentElement.contains(passwordInput))return;
      var reveal=passwordInput.type==="password";
      passwordInput.type=reveal?"text":"password";
      visibilityButton.setAttribute("aria-pressed",String(reveal));
      visibilityButton.setAttribute("aria-label",reveal?"Passwort verbergen":"Passwort anzeigen");
      visibilityButton.title=reveal?"Passwort verbergen":"Passwort anzeigen";
      return;
    }
    var suggestion=e.target.closest("[data-support-suggest]");
    if(suggestion&&state.page==="itsupport"&&state.profile?.role==="admin"){
      e.preventDefault();
      var supportField=document.getElementById("sas-support-id");
      var supportForm=document.getElementById("sas-support-lookup");
      if(!supportField||!supportForm)return;
      var suggested=suggestion.dataset.supportSuggest;
      if(!supportIdCandidates(suggested,state.users).includes(suggested))return;
      supportField.value=suggested;
      var suggestions=document.getElementById("sas-support-suggestions");
      if(suggestions)suggestions.hidden=true;
      supportField.setAttribute("aria-expanded","false");
      supportForm.requestSubmit();
      return;
    }
    var target=e.target.closest("[data-nav],[data-action]");
    if(!target)return;
    e.preventDefault();
    if(target.dataset.nav){if(target.dataset.roomSearch)window.SAS_MAP_FOCUS_CODE=target.dataset.roomSearch;void navigate(target.dataset.nav);}
    else void action(target.dataset.action,target.dataset.pollId);
  });
  root.addEventListener("submit",function(e){e.preventDefault();void handleForm(e.target);});
  root.addEventListener("change",function(e){
    state.editing=true;
    if(e.target.id==="scan-file"&&e.target.files&&e.target.files[0])void scanFile(e.target.files[0]).catch(fail);
  });
  var portalSearchSeq=0,portalSearchTimer=null;
   root.addEventListener("input",function(e){
    if(["req-amount","cash-net-input","cash-amount"].includes(e.target.id)){state.editing=true;updateTaxPreviews(e.target.id);return;}
    if(e.target.id==="account-email"&&e.target.form?.id==="password-login-form"){
      if(e.target.hasAttribute("aria-invalid"))showLoginError(e.target.form,"");
      updateLoginFormat(e.target);
    }
    if(e.target.id==="sas-support-id"){
      state.editing=true;
      // An earlier selection must no longer offer reset buttons after editing the ID.
      supportLookupSequence++;supportAccount=null;
      var oldResult=document.getElementById("sas-support-result");
      if(oldResult)oldResult.hidden=true;
      updateSupportSuggestions();
      return;
    }
    if(e.target.id!=="module-query"){state.editing=true;return;}
    var q=e.target.value.trim().toLocaleLowerCase("de");
    var dialog=document.getElementById("portal-search"),count=0;
    dialog.querySelector(".dialog-results").scrollTop=0;
    dialog.querySelectorAll("[data-module-search]").forEach(function(el){el.hidden=!el.dataset.moduleSearch.includes(q);if(!el.hidden)count++;});
    dialog.querySelectorAll("[data-module-group]").forEach(function(el){el.hidden=!Array.from(el.querySelectorAll("[data-module-search]")).some(function(t){return !t.hidden;});});
    dialog.querySelector(".search-empty").hidden=count>0;
     var results=dialog.querySelector("#sas-global-results");
      if(isPreviewMember()){if(results){results.hidden=true;results.innerHTML="";}return;}
     if(!results||!window.SAS_PORTAL_EXTRAS||!state.user)return;
     var ticket=++portalSearchSeq;clearTimeout(portalSearchTimer);
     if(q.length<2){results.hidden=true;results.innerHTML="";return;}
     results.hidden=false;results.innerHTML='<h3>Räume, Shops, Veranstaltungen und Beiträge</h3><p class="sas-hub-note">Suche läuft …</p>';
     portalSearchTimer=setTimeout(async function(){
       try{
         var items=await window.SAS_PORTAL_EXTRAS.search({api:api},q);
         if(ticket!==portalSearchSeq||!results.isConnected||!dialog.open)return;
         results.innerHTML='<h3>Direkte Treffer</h3>'+(items.length?items.map(function(x){
           return '<button type="button" class="sas-global-result" data-nav="'+esc(x.page)+'"'+(x.focus?' data-room-search="'+esc(x.focus)+'"':'')+
           '><strong>'+esc(x.title)+'</strong><small>'+esc(x.category+' · '+(x.detail||"Öffnen"))+'</small></button>';
         }).join(""):'<p class="sas-hub-note">Keine passenden Einträge gefunden.</p>');
       }catch(e){if(ticket===portalSearchSeq&&results.isConnected)results.innerHTML='<p class="sas-hub-note">Die direkte Suche ist vorübergehend nicht verfügbar.</p>';}
     },250);
  });
  window.addEventListener("hashchange",function(){
    if(mfaGate)return;
    var hash=location.hash;
    // The former guest ViSA hash routes no longer open a public page.
    if(!state.user)render();
    else if(hash==="#votes"||hash==="#itsupport"){
      var page=hash.slice(1);
      if(allowed(page))void navigate(page);
      else history.replaceState(null,"",location.pathname+location.search);
    }
  });
  document.addEventListener("keydown",function(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"&&state.user){e.preventDefault();var d=document.getElementById("portal-search");if(d){if(d.open)d.close();else d.showModal();}}});
  // No continuously scheduled database reads: Workers Free has a daily
  // request cap. A tab refreshes when it becomes visible after inactivity,
  // while navigation, writes and the explicit Refresh buttons remain active.
  var lastResumeRefresh=Date.now();
  document.addEventListener("visibilitychange",function(){
    if(document.hidden){window.SAS_NFC?.cancel();void stopScanner();return;}
    if(Date.now()-lastResumeRefresh<120000)return;
    var focused=document.activeElement;
    if(focused&&/^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName))return;
    if(state.user&&["home","wallet","history","votes"].includes(state.page)&&!state.editing&&!state.busy&&!state.scanning&&!document.querySelector("dialog[open]")){
      lastResumeRefresh=Date.now();
      void refresh(true);
    }
  });
  window.addEventListener("pagehide",function(){
    window.SAS_NFC?.cancel();void stopScanner();
    if(document.getElementById("sas-support-secret")){supportAccount=null;render();}
  });
  // Reflect actual startup stages. Sound is opt-in and never required for login.
  function connectionStatus(message){
    var status=root.querySelector("#sas-boot-status, #sas-login-status");
    if(status)status.textContent=message;
  }
  function updateLoginFormat(field){
    var hint=field.form.querySelector("#account-id-hint");
    if(!hint)return;
    // A format check is not authentication. Admin and station logins keep
    // their original behavior, and editing never triggers a server request.
    var valid=/^[0-9]{5}$/.test(field.value.trim());
    var nextHint=valid?"Format gültig. Deine Zugangsdaten werden erst bei der Anmeldung geprüft.":"Gib deine fünfstellige SAS-Nummer ein, einschließlich führender Nullen. Verwaltungskonten können hier ihre E-Mail-Adresse eingeben.";
    hint.classList.toggle("sas-format-valid",valid);
    if(hint.textContent!==nextHint)hint.textContent=nextHint;
  }
  function showLoginError(form,message){
    var error=form.querySelector("#sas-login-error");
    const field=form.querySelector("#account-email");
    const formatError=message==="Bitte eine gültige fünfstellige SAS-Nummer eingeben.";
    if(error)error.textContent=formatError?"Prüfe deine fünfstellige SAS-Nummer. Gib auch alle führenden Nullen ein, z. B. 01234.":message;
    if(!field)return;
    if(formatError){
      field.setAttribute("aria-invalid","true");
      field.setAttribute("aria-describedby","sas-login-error account-id-hint");
      field.focus();
    }else{
      field.removeAttribute("aria-invalid");
      field.setAttribute("aria-describedby","account-id-hint");
    }
  }
  function loginErrorText(error){
    var message=String(error?.message||"");
    // Login never exposes raw responses or internal errors.
    var expected=[
      "Kennung oder Passwort ist falsch.",
      "Stationsanmeldung fehlgeschlagen.",
      "Zu viele Anmeldeversuche. Bitte warte kurz.",
      "Anmeldung vorübergehend nicht verfügbar.",
      "Bitte eine gültige fünfstellige SAS-Nummer eingeben."
    ];
    if(expected.includes(message))return message;
    return "Anmeldung gerade nicht möglich. Prüfe deine Verbindung und versuche es erneut.";
  }
  function connectionTone(){
    try{
      var Audio=window.AudioContext||window.webkitAudioContext;
      if(!Audio)return;
      var audio=new Audio();
      function play(){
        var t=audio.currentTime;
        var gain=audio.createGain();
        gain.gain.setValueAtTime(0,t);
        gain.gain.linearRampToValueAtTime(0.035,t+0.025);
        gain.gain.setValueAtTime(0.035,t+0.30);
        gain.gain.linearRampToValueAtTime(0,t+0.48);
        gain.connect(audio.destination);
        var tone=audio.createOscillator();
        tone.type="triangle";
        tone.frequency.setValueAtTime(980,t);
        tone.frequency.setValueAtTime(1450,t+0.11);
        tone.frequency.setValueAtTime(720,t+0.23);
        tone.frequency.setValueAtTime(1120,t+0.34);
        tone.connect(gain);tone.start(t);tone.stop(t+0.5);
        tone.onended=function(){void audio.close().catch(function(){});};
      }
      if(audio.state==="suspended")void audio.resume().then(play).catch(function(){void audio.close().catch(function(){});});
      else play();
    }catch(_){}
  }
  async function loadSessionData(){
    var epoch=authEpoch;
    connectionStatus("Kontodaten werden geladen …");
    try{
      if(state.user.app_metadata?.sas_initial_password===true){
        mfaGate="";
        state.deletionStatus=await rpc("my_school_deletion_status",{});
        return;
      }
      await claimDesignatedAdmin();if(epoch!==authEpoch)return;await fetchData();
    }catch(error){
      if(epoch!==authEpoch)return;
      if(error?.code!=="PT401")throw error;
      await api.auth.signOut({scope:"local"});
      state.user=null;state.profile=null;state.wallet=null;
    }
  }
  async function start(){
    connectionStatus("Anmeldung wird geprüft …");
    if(!api)return render();
    var session=await api.auth.getSession();
    if(session.error)throw session.error;
    lastSessionToken=session.data.session?.access_token||null;
    state.user=session.data.session&&session.data.session.user||null;
    if(state.user){await loadSessionData();if(!mfaGate)restorePage();}

    render();
    if(tutorialCanStart())void window.SAS_TUTORIAL.start(api,state.user.id,tutorialOptions());
    try{await openDeepLinkedPayment();}catch(e){fail(e);}
    api.auth.onAuthStateChange(function(event,session){
      var next=session&&session.user||null;
      var sameToken=!!session?.access_token&&lastSessionToken===session.access_token;
      lastSessionToken=session?.access_token||null;
      if(event==="PASSWORD_RECOVERY"){
        ++authEpoch;clearMfa();mfaGate="";
        state.recovering=true;
        state.user=next;
        render();
        return;
      }
      if(next&&state.user&&next.id===state.user.id){
        // The verification callback owns the AAL2 transition. Never await Auth in this listener.
        if(!isAdminWorkspace()||mfaGate||!["SIGNED_IN","TOKEN_REFRESHED"].includes(event))return;
        if(sameToken)return;
      }
      var epoch=++authEpoch;
      clearMfa();mfaGate=next?"loading":"";
      root.textContent=next?"Anmeldung wird geprüft …":"";
      window.SAS_NFC?.cancel();invoiceSequence++;supportAccount=null;state.user=next;state.profile=null;state.legalStatus=null;state.deletionStatus=null;state.deletionRequests=[];state.showDeletionForm=false;state.deletionStage=1;state.deletionReadToEnd=false;state.wallet=null;state.taxSettings=null;state.taxSummary=null;state.ledger=[];state.cash=[];state.requests=[];state.users=[];state.polls=[];state.pollResults=[];state.schoolRoles={operator:false,jobs:[]};state.active=null;state.invoice=null;
      if(window.SAS_TUTORIAL)window.SAS_TUTORIAL.logout();
      setTimeout(async function(){
        if(epoch!==authEpoch)return;
        await stopScanner();
        if(epoch!==authEpoch)return;
        try{if(state.user){await loadSessionData();if(epoch!==authEpoch)return;if(!mfaGate)restorePage();}render();if(tutorialCanStart())void window.SAS_TUTORIAL.start(api,state.user.id,tutorialOptions());await openDeepLinkedPayment();}
        catch(e){if(epoch!==authEpoch)return;if(mfaGate==="loading")mfaGate="error";fail(e);render();}
      },0);
    });
  }
  void start().catch(function(e){
    // Never print opaque API response objects, JWTs, internal SQL or stack traces
    // into the public interface. Provide a recoverable, usable failure state.
    console.error("School portal startup failed");
    root.innerHTML='<div class="welcome" style="min-height:100dvh"><section class="welcome-side" style="grid-column:1/-1"><div class="login-box">'+
      '<div class="eyebrow">VERBINDUNG</div><h1>Das Schulportal konnte nicht geladen werden.</h1>'+
      '<p class="lead">Die Daten konnten gerade nicht abgerufen werden. Bitte überprüfe die Verbindung und versuche es erneut.</p>'+
      '<button type="button" class="btn primary full" id="sas-start-retry">Erneut versuchen</button>'+
      '<p class="field-help">Dein Konto und dein Guthaben sind davon nicht betroffen.</p></div></section></div>';
    var retry=document.getElementById("sas-start-retry");
    if(retry)retry.addEventListener("click",function(){window.location.reload();});
  });
})();
