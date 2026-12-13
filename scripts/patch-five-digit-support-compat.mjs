// Strict asset-only compatibility patch for a reviewed live Worker snapshot.
// Does not deploy, modify credentials, or write database data.
export function patchSupport(app, html) {
  const start = app.indexOf('  // Suggest only genuine six-digit IDs');
  const end = app.indexOf('  function updateSupportSuggestions()', start);
  if(start<0||end<=start||!app.slice(start,end).includes('u.login_id.slice(4).startsWith(digits)'))throw Error('Unexpected support baseline');
  const helper = String.raw`  // Use only assigned five-digit citizen numbers in the admin-only directory.
  // The legacy alias remains the transport identifier until the backend cutover.
  var supportLookupSequence=0;
  function supportCitizenNumber(u){
    return u&&u.role!=="admin"&&typeof u.sas_number==="string"&&/^[0-9]{5}$/.test(u.sas_number)?u.sas_number:null;
  }
  function supportIdCandidates(value,users){
    var digits=String(value||"").trim();
    if(!/^[0-9]{2,5}$/.test(digits))return [];
    var numbers=(users||[]).map(supportCitizenNumber).filter(function(n){return n&&n.startsWith(digits);});
    return numbers.filter(function(n){return numbers.indexOf(n)===numbers.lastIndexOf(n);}).sort().slice(0,10);
  }
  function resolveSupportLookup(value,users){
    var raw=String(value||"").trim().toUpperCase(),matches;
    if(/^[0-9]{5}$/.test(raw)){
      matches=(users||[]).filter(function(u){return supportCitizenNumber(u)===raw;});
    }else{
      if(/^[0-9]{6}$/.test(raw))raw="SAS-"+raw;
      if(!/^SAS-(?:[0-9]{6}|[A-Z2-9]{10})$/.test(raw))throw Error("Bitte eine fünfstellige Bürgerkennung eingeben.");
      matches=(users||[]).filter(function(u){return u&&u.role!=="admin"&&u.login_id===raw;});
    }
    if(matches.length!==1)throw Error("Keine eindeutige Bürgerkennung gefunden. Aktualisiere die Kontenliste.");
    var u=matches[0],number=supportCitizenNumber(u),alias=u.login_id;
    if(typeof alias!=="string"||!(alias===number||/^SAS-(?:[0-9]{6}|[A-Z2-9]{10})$/.test(alias)))throw Error("Kontozuordnung konnte nicht bestätigt werden.");
    if((users||[]).filter(function(row){return row&&row.login_id===alias;}).length!==1)throw Error("Kontozuordnung ist nicht eindeutig.");
    return {loginId:alias,number:number};
  }
  function supportContextMatches(seq,actor){
    return supportLookupSequence===seq&&state.user?.id===actor&&state.profile?.role==="admin"&&state.page==="itsupport";
  }
`;
  app=app.slice(0,start)+helper+app.slice(end);
  function replace(a,b){if(app.split(a).length!==2)throw Error('Unexpected source: '+a.slice(0,100));app=app.replace(a,b);}
  replace('Schülerkonten anhand der Bürgerkennung finden und bei Bedarf ein vorläufiges Passwort ausgeben.','Bürgerkonten anhand der fünfstelligen Nummer finden und bei Bedarf ein vorläufiges Passwort ausgeben.');
  replace('placeholder="123456" maxlength="14" inputmode="numeric"','placeholder="01234" maxlength="14" inputmode="numeric"');
  replace('Ab zwei Ziffern erscheinen bis zu zehn tatsächlich vorhandene Bürgerkennungen. Ein Tipp auf eine Kennung startet die Kontosuche.','Ab zwei Ziffern erscheinen passende fünfstellige Bürgerkennungen. Für Personal ohne zugewiesene Nummer ist die bisherige Anmeldekennung vorübergehend zulässig.');
  replace("'<section class=\"card\" id=\"sas-support-result\"><h2>'+esc(account.login_id)+'</h2><p>'","'<section class=\"card\" id=\"sas-support-result\"><h2>'+esc(account.display_number||\"Bürgerkennung noch nicht zugewiesen\")+'</h2><p>'");
  replace('function showSupportSlip(result){','function showSupportSlip(result,number){');
  replace("<p>Bürgerkennung <strong>'+esc(result.login_id)+'</strong></p><p>Vorläufiges Passwort","<p>Bürgerkennung <strong>'+esc(number||\"Noch nicht zugewiesen\")+'</strong></p>'+((!number||result.login_id!==number)?'<p>Anmeldekennung <strong>'+esc(result.login_id)+'</strong></p>':'')+'<p>Vorläufiges Passwort");
  replace('try{var lookup=String(data.get("login_id")||"").trim().toUpperCase();if(/^[0-9]{6}$/.test(lookup))lookup="SAS-"+lookup;supportAccount=await supportRequest("lookup",lookup,false);}\n        finally{render();}',String.raw`var lookupSeq=++supportLookupSequence,lookupActor=state.user?.id;
        try{
          var lookup=resolveSupportLookup(data.get("login_id"),state.users);
          var found=await supportRequest("lookup",lookup.loginId,false);
          if(!supportContextMatches(lookupSeq,lookupActor))return;
          if(found.login_id!==lookup.loginId)throw Error("Kontozuordnung konnte nicht bestätigt werden. Bitte aktualisieren.");
          supportAccount={...found,display_number:lookup.number,actor:lookupActor};
        }finally{if(supportContextMatches(lookupSeq,lookupActor))render();}`);
  replace('if(!supportAccount||!verified)throw Error("Bitte prüfe und bestätige zuerst die Identität.");\n        var target=supportAccount.login_id;\n        supportAccount=null;',String.raw`if(!supportAccount||!verified||supportAccount.actor!==state.user?.id)throw Error("Bitte prüfe und bestätige zuerst die Identität.");
        var target=supportAccount.login_id,supportNumber=supportAccount.display_number;
        var resetActor=state.user?.id,resetSeq=++supportLookupSequence;
        supportAccount=null;`);
  replace('if(!result.temporary_password){render();throw Error("Das vorläufige Passwort konnte nicht angezeigt werden.");}\n        if(state.profile?.role==="admin"&&state.page==="itsupport")showSupportSlip(result);',String.raw`if(!supportContextMatches(resetSeq,resetActor))return;
        if(!result.temporary_password||result.login_id!==target){render();throw Error("Das vorläufige Passwort konnte nicht sicher angezeigt werden.");}
        showSupportSlip(result,supportNumber);`);
  replace('var oldResult=document.getElementById("sas-support-result");','supportLookupSequence++;supportAccount=null;\n      var oldResult=document.getElementById("sas-support-result");');
  const tags=html.match(/\.\/app\.js\?v=(?:20261212-mfa1|20261213-accessibility)(?=")/g)||[];
  if(tags.length!==1)throw Error('Unexpected app cache version');
  html=html.replace(tags[0],'./app.js?v=20261213-support5-1');
  return {app,html};
}
