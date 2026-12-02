/* Guided help for the real portal; never starts the camera or runs a booking. */
(function () {
  "use strict";

  const topics = {
    home: {
      page: "home", label: "Start", title: "Willkommen in Rot(h) Vegas",
      text: "Dieser kurze Rundgang zeigt dir die Bereiche, die für dein Konto freigeschaltet sind.",
      how: ["Auf „Start“ findest du die Übersicht.", "Unter „Bereiche“ findest du die weiteren Funktionen."],
      note: "In diesem Rundgang wird nichts bezahlt, beantragt oder abgestimmt."
    },
    idcard: {
      page: "idcard", label: "Ausweis", title: "Deinen Ausweis zeigen",
      text: "Der Ausweis-QR zeigt, wer du im Projekt bist. Er ist kein Zahlungs-QR.",
      how: ["Tippe auf „Ausweis“.", "Zeige deinen Ausweis-QR an der vorgesehenen Stelle direkt auf dem Handy."],
      note: "Dein Ausweis-QR ist persönlich. Veröffentliche ihn nicht."
    },
    preview: {
      page: "apps", label: "Bereiche", title: "Was ist in der Vorschau offen?",
      text: "Dein Konto ist im Vorschau-Modus. Zahlen, Guthaben und Kassencodes sind für dieses Konto noch nicht freigeschaltet.",
      how: ["Öffne „Bereiche“, um zu sehen, was schon verfügbar ist.", "Ein Schloss kennzeichnet eine Funktion, die du mit diesem Konto noch nicht öffnen kannst."]
    },
    pay: {
      page: "pay", label: "Bezahlen", title: "QR-Code scannen oder Zahlungslink öffnen",
      text: "Zum Bezahlen brauchst du den Zahlungs-QR oder den Link der Kasse. Ein Ausweis-QR funktioniert hier nicht.",
      how: ["Öffne „Bezahlen“ und tippe bei einem QR-Code auf „Kamera starten“. Alternativ kannst du ein QR-Bild wählen.", "Hast du einen Link? Füge ihn unter „Mit einem Link bezahlen“ ein und tippe auf „Zahlung öffnen“.", "Prüfe Betrag und Empfänger. Erst „Zahlung verbindlich bestätigen“ bucht Guthaben ab."],
      note: "Direkte Überweisungen an andere Konten sind hier nicht vorgesehen."
    },
    register: {
      page: "register", label: "Kasse", title: "Zahlungs-QR und Link erstellen",
      text: "Mit Kassenzugang kannst du einen Betrag anfordern. Die Zahlung ist erst nach der Bestätigung durch den Käufer gebucht.",
      how: ["Öffne „Bezahlen“ → „QR erstellen“ oder direkt „Kasse“.", "Gib den Betrag ein und tippe auf „Zahlungs-QR erstellen“.", "Zeige den QR-Code oder nutze „Link kopieren“. Warte auf die Zahlungsbestätigung."]
    },
    shopmanage: {
      page: "shopmanage", label: "Shopverwaltung", title: "Zahlung für einen Shop anfordern",
      text: "Wenn du ein Geschäft verwalten darfst, beginnt die Zahlung in seinem Warenkorb. Ohne zugewiesenes Geschäft ist die Liste leer.",
      how: ["Öffne „Shopverwaltung“ und wähle das passende Geschäft.", "Lege die Artikel in den Warenkorb und wähle „QR-Zahlung erstellen“.", "Zeige den QR-Code oder kopiere den Link. Bezahlt ist erst nach der Bestätigung durch den Käufer."]
    },
    wallet: {
      page: "wallet", label: "Mein Konto", title: "Guthaben und Buchungen prüfen",
      text: "Dein Konto zeigt dein verfügbares Guthaben in der Schulwährung und die letzten Buchungen.",
      how: ["Öffne „Mein Konto“ in der Übersicht oder unter „Bereiche“.", "Prüfe bei einer Zahlung den Betrag unter „Kontobewegungen“."]
    },
    votes: {
      page: "votes", label: "Abstimmungen", title: "Abstimmungen finden",
      text: "Unter „Abstimmungen“ siehst du die Umfragen, die für dein Konto sichtbar sind.",
      how: ["Öffne „Abstimmungen“.", "Angezeigt wird, ob eine Abstimmung offen oder bereits beendet ist."]
    }
  };

  let current = null;
  let tour = null;
  let index = 0;
  let returnFocus = null;

  function selectSteps(options) {
    const keys = options.previewOnly
      ? ["home", "idcard", "preview", ...(options.pollsOpen !== false ? ["votes"] : [])]
      : ["home", "idcard", "pay",
        ...(options.canOpen?.("register") ? ["register"] : options.canOpen?.("shopmanage") ? ["shopmanage"] : []),
        "wallet", "votes"];
    return keys.map(key => topics[key]).filter(item => !options.canOpen || options.canOpen(item.page));
  }

  function close(restoreFocus = true) {
    const active = tour;
    const trigger = returnFocus;
    tour = null;
    returnFocus = null;
    if (!active) return;
    if (active.open) active.close();
    active.remove();
    if (restoreFocus) {
      const target = trigger?.isConnected && trigger !== document.body
        ? trigger : document.getElementById("main-content");
      target?.focus({ preventScroll: true });
    }
  }

  function newSession(api, user, options) {
    close(false);
    index = 0;
    const session = { api, uid: user, steps: selectSteps(options), writes: Promise.resolve() };
    current = session;
    return session;
  }

  async function readProgress(session) {
    try {
      const result = await session.api.from("student_onboarding").select("current_step,completed_at")
        .eq("user_id", session.uid).maybeSingle();
      if (result.error) throw result.error;
      return result.data;
    } catch (error) {
      console.warn("Rundgang-Fortschritt nicht verfügbar:", error?.message || error);
      return undefined;
    }
  }

  function saveProgress(session, next) {
    const completed = next >= session.steps.length;
    session.writes = session.writes.then(async () => {
      const record = await session.record;
      if (session !== current || record === undefined || record?.completed_at || session.completed) return;
      const highest = session.highest ?? Number(record?.current_step ?? 0);
      if (!completed && next <= highest) return;
      const timestamp = new Date().toISOString();
      const result = await session.api.from("student_onboarding").upsert({
        user_id: session.uid,
        current_step: next,
        updated_at: timestamp,
        completed_at: completed ? timestamp : null
      }, { onConflict: "user_id" });
      if (result.error) throw result.error;
      session.highest = next;
      session.completed = completed;
    }).catch(error => {
      console.warn("Rundgang-Fortschritt konnte nicht gespeichert werden:", error?.message || error);
    });
  }

  function draw(session) {
    const steps = session.steps;
    const lesson = steps[index];
    if (!lesson) {
      tour.innerHTML = '<header class="sas-tour-head"><p class="sas-tour-kicker">ROT(H) VEGAS</p></header>'+
        '<div class="sas-tour-content"><h2 id="sas-tour-title" tabindex="-1">Rundgang abgeschlossen</h2>'+
        '<p id="sas-tour-desc">Du kannst ihn jederzeit unter „Profil“ (am Computer „Einstellungen“) erneut starten.</p></div>'+
        '<footer class="sas-tour-actions"><button type="button" class="btn primary" data-tour="done">Zum Portal</button></footer>';
    } else {
      tour.innerHTML = '<header class="sas-tour-head"><div class="sas-tour-meta"><p class="sas-tour-kicker">ROT(H) VEGAS · RUNDGANG</p>'+
        '<p class="sas-tour-counter">'+(index+1)+' von '+steps.length+'</p></div>'+
        '<progress class="sas-tour-progress" aria-label="Rundgang-Fortschritt" value="'+(index+1)+'" max="'+steps.length+'"></progress></header>'+
        '<div class="sas-tour-content"><h2 id="sas-tour-title" tabindex="-1">'+lesson.title+'</h2>'+
        '<p id="sas-tour-desc">'+lesson.text+'</p>'+
        '<div class="sas-tour-how"><h3>So geht’s</h3><ol>'+lesson.how.map(item=>'<li>'+item+'</li>').join("")+'</ol></div>'+
        (lesson.note?'<p class="sas-tour-note">'+lesson.note+'</p>':"")+
        '<button type="button" class="btn subtle sas-tour-open" data-tour="open">'+lesson.label+' öffnen <span aria-hidden="true">↗</span></button></div>'+
        '<footer class="sas-tour-actions"><button type="button" class="btn sas-tour-later" data-tour="later">Später</button>'+
        (index?'<button type="button" class="btn" data-tour="back">Zurück</button>':"")+
        '<button type="button" class="btn primary" data-tour="next">'+(index===steps.length-1?'Abschließen':'Weiter')+'</button></footer>';
    }
    tour.scrollTop = 0;
    if (tour.open) tour.querySelector("#sas-tour-title")?.focus({ preventScroll: true });
  }

  function show(session) {
    if (!session.steps.length) return;
    returnFocus = document.activeElement;
    tour = document.createElement("dialog");
    tour.id = "sas-guided-tour";
    tour.className = "sas-guided-tour";
    tour.setAttribute("aria-labelledby", "sas-tour-title");
    tour.setAttribute("aria-describedby", "sas-tour-desc");
    tour.addEventListener("cancel", event => {
      event.preventDefault();
      close();
    });
    tour.addEventListener("click", event => {
      const action = event.target.closest("button[data-tour]")?.dataset.tour;
      if (action === "later" || action === "done") {
        close();
      } else if (action === "open" && session.steps[index]) {
        const page = session.steps[index].page;
        close();
        window.SAS_TUTORIAL_NAV?.(page);
      } else if (action === "back" && index > 0) {
        index--;
        draw(session);
      } else if (action === "next" && index < session.steps.length) {
        index++;
        draw(session);
        saveProgress(session, index);
      }
    });
    document.body.append(tour);
    draw(session);
    tour.showModal();
    tour.querySelector("#sas-tour-title")?.focus({ preventScroll: true });
  }

  async function start(api, user, options = {}) {
    const session = newSession(api, user, options);
    if (!api || !user || !session.steps.length || options.auto === false) return;
    session.record = readProgress(session);
    const record = await session.record;
    if (current !== session || record === undefined || record?.completed_at || document.querySelector("dialog[open]")) return;
    const saved = Number(record?.current_step) || 0;
    index = Math.max(0, Math.min(session.steps.length-1, Math.trunc(saved)));
    show(session);
  }

  function reopen(api, user, options = {}) {
    if (!api || !user) throw Error("Bitte anmelden.");
    const session = newSession(api, user, options);
    session.record = readProgress(session);
    show(session);
  }

  function logout() {
    current = null;
    close(false);
  }

  window.SAS_TUTORIAL = { start, reopen, logout, lessonsCount: selectSteps({ canOpen: () => true }).length };
})();
