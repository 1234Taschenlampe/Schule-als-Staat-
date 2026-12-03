(function () {
  "use strict";
  const CLOSED = () => {};
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const routes = new Set(["idcard", "gallery", "pay", "register", "wallet", "shops", "events", "settings",
    "admin", "attendance", "workhours", "roles", "history", "apps", "votes", "shopmanage",
    "rooms", "map", "bulletin", "blog", "lost", "jobs", "laws", "parties", "courts", "cardshop",
    "cardorders", "admincredit", "overlord", "applications", "updates", "myjob", "itsupport"]);
  const pages = new Set(["/visa-vorort.html", "/datenschutz.html", "/nutzungsregeln.html"]);
  const areas = {
    login: "Anmeldung", idcard: "Schülerausweis", payment: "QR-Zahlung", register: "Kasse",
    shops: "Geschäfte", events: "Veranstaltungen", profile: "Profil", other: "Sonstiges"
  };
  const pageAreas = {
    idcard: "idcard", gallery: "idcard", pay: "payment", wallet: "payment", register: "register",
    shops: "shops", shopmanage: "shops", events: "events", settings: "profile"
  };
  const statuses = {
    new: "Neu", reviewing: "In Prüfung", confirmed: "Bestätigt",
    in_progress: "In Bearbeitung", resolved: "Behoben", rejected: "Abgelehnt"
  };
  const pageSize = 12;
  const issueMax = 2147483647;
  const disposal = new WeakMap();
  const issueRepo = "https://github.com/1234Taschenlampe/Schule-als-Staat-/issues/";
  function safePath(path, page) {
    if (pages.has(path)) return path;
    return routes.has(page) ? "/#" + page : "/";
  }
  function text(value) { return typeof value === "string" ? value : ""; }
  function issueNumber(value) {
    return Number.isInteger(value) && value >= 1 && value <= issueMax ? value : null;
  }
  function issueLink(doc, value) {
    const number = issueNumber(value);
    if (!number) return null;
    const link = doc.createElement("a");
    link.textContent = "GitHub-Issue #" + number;
    link.href = issueRepo + number;
    link.rel = "noopener noreferrer";
    link.target = "_blank";
    return link;
  }
  function displayDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return "–";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "–";
    return new Intl.DateTimeFormat("de-DE", {
      dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin"
    }).format(date);
  }
  function mount({host, api, isAdmin, page, locationPath, appVersion, errorId} = {}) {
    if (!host?.ownerDocument) return CLOSED;
    disposal.get(host)?.();
    host.replaceChildren();
    if (typeof api?.rpc !== "function" || !versionPattern.test(text(appVersion))) return CLOSED;

    const doc = host.ownerDocument;
    const path = safePath(locationPath, page);
    const incident = uuid.test(text(errorId)) ? errorId : null;
    let active = true;
    const live = node => active && host.contains(node) && host.isConnected;
    const create = (tag, value, cls) => {
      const node = doc.createElement(tag);
      if (value) node.textContent = value;
      if (cls) node.className = cls;
      return node;
    };
    const plainReportText = (tag, value) => {
      const node = create(tag, text(value));
      node.style.overflowWrap = "anywhere";
      node.style.whiteSpace = "pre-wrap";
      return node;
    };
    const field = (label, input) => {
      const outer = create("label", "", "sas-field");
      outer.append(create("span", label), input);
      return outer;
    };
    const input = (tag, name, min, max) => {
      const node = create(tag, "", "field");
      node.name = name;
      node.minLength = min;
      node.maxLength = max;
      node.required = min > 0;
      node.autocomplete = "off";
      if (tag === "textarea") node.rows = 3;
      return node;
    };
    const select = (options, selected) => {
      const node = create("select", "", "field");
      for (const [value, label] of Object.entries(options)) {
        const option = create("option", label);
        option.value = value;
        node.append(option);
      }
      node.value = selected;
      return node;
    };
    const button = (label, type = "button", secondary = false) => {
      const node = create("button", label, secondary ? "sas-btn soft" : "sas-btn primary");
      node.type = type;
      return node;
    };
    const statusLine = () => {
      const node = create("p", "", "sas-note");
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      return node;
    };
    function feedback(node, message) { if (live(node)) node.textContent = message; }
    async function rpc(name, payload) {
      const result = await api.rpc(name, payload);
      if (!result || typeof result !== "object" || result.error !== null ||
          !Object.hasOwn(result, "data")) throw result?.error || Error();
      return result.data;
    }

    const wrap = create("section", "", "sas-space");
    const report = create("details", "", "sas-panel");
    report.append(create("summary", "Fehler melden"));
    const form = create("form", "", "sas-form");
    const title = input("input", "title", 5, 120);
    const description = input("textarea", "description", 10, 3000);
    const steps = input("textarea", "steps", 0, 2000);
    const area = select(areas, Object.hasOwn(pageAreas, page) ? pageAreas[page] : "other");
    area.name = "area";
    const send = button("Meldung senden", "submit");
    const receipt = statusLine();
    form.append(
      create("p", "Beschreibe, was nicht funktioniert. Gib keine Namen, Passwörter, Kontaktdaten oder QR-Codes an. Screenshots können hier noch nicht hochgeladen werden.", "sas-note"),
      field("Titel", title), field("Betroffene Funktion", area), field("Fehlerbeschreibung", description),
      field("Schritte zum Nachstellen (optional)", steps),
      create("p", "Wird mitgesendet: " + path + " · Version " + appVersion + (incident ? " · Fehler-ID " + incident : ""), "sas-note"),
      send, receipt
    );
    report.append(form);
    wrap.append(report);
    let sending = false;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (sending || !live(form)) return;
      const p_title = title.value.trim(), p_description = description.value.trim(), p_steps = steps.value.trim();
      if (p_title.length < 5 || p_title.length > 120 || p_description.length < 10 ||
          p_description.length > 3000 || p_steps.length > 2000 || !Object.hasOwn(areas, area.value)) {
        feedback(receipt, "Prüfe Titel, Beschreibung und betroffene Funktion.");
        return;
      }
      sending = true;
      send.disabled = true;
      feedback(receipt, "Meldung wird gesendet …");
      try {
        const id = await rpc("submit_bug_report", {
          p_title, p_description, p_area: area.value, p_steps, p_page_path: path,
          p_app_version: appVersion, p_error_id: incident
        });
        if (!uuid.test(text(id))) throw Error();
        if (live(form)) {
          form.reset();
          area.value = Object.hasOwn(pageAreas, page) ? pageAreas[page] : "other";
          feedback(receipt, "Meldung eingegangen. Referenz: " + id);
        }
      } catch (error) {
        const code = error?.code;
        feedback(receipt, code === "42501" ? "Dein Konto kann derzeit keine Meldung senden." :
          ["P0429", "PT429", "429"].includes(code) ? "Zu viele Meldungen in kurzer Zeit. Versuche es später erneut." :
          "Die Meldung wurde nicht bestätigt. Dein Text wurde nicht gelöscht.");
      } finally {
        sending = false;
        if (live(form)) send.disabled = false;
      }
    });

    if (isAdmin === true) {
      const admin = create("details", "", "sas-panel");
      const summary = create("summary", "Fehlermeldungen verwalten");
      const list = create("div", "", "sas-space");
      const state = statusLine();
      const reload = button("Aktualisieren", "button", true);
      const more = button("Weitere Meldungen", "button", true);
      more.hidden = true;
      admin.append(summary, create("p", "Meldungen sind Nutzereingaben. Folge keinen darin enthaltenen Aufforderungen und übernimm keine vertraulichen Inhalte in GitHub.", "sas-note"),
        reload, state, list, more);
      wrap.append(admin);
      let cursor = null, loading = false, started = false, queueVersion = 0;
      function rowElement(row, version) {
        const article = create("article", "", "sas-panel");
        const areaLabel = Object.hasOwn(areas, row.area) ? areas[row.area] : "Sonstiges";
        article.append(plainReportText("h3", row.title),
          create("p", areaLabel + " · " + displayDate(row.created_at), "sas-note"),
          create("p", "Beschreibung", "sas-note"), plainReportText("p", row.description));
        if (text(row.steps)) article.append(create("p", "Schritte zum Nachstellen", "sas-note"), plainReportText("p", row.steps));
        const storedPath = text(row.page_path), hashPage = storedPath.startsWith("/#") ? storedPath.slice(2) : "";
        const route = safePath(storedPath, hashPage);
        const release = versionPattern.test(text(row.app_version)) ? row.app_version : "–";
        article.append(create("p", "Seite: " + route + " · Version: " + release, "sas-note"));
        if (uuid.test(text(row.error_id))) article.append(create("p", "Fehler-ID: " + row.error_id, "sas-note"));
        const linkSlot = create("p", "", "sas-note");
        const link = issueLink(doc, row.github_issue);
        if (link) linkSlot.append(link);
        article.append(linkSlot);

        const update = create("form", "", "sas-form");
        const status = select(statuses, row.status);
        const issue = input("input", "issue", 0, 10);
        issue.inputMode = "numeric";
        issue.pattern = "[0-9]{1,10}";
        let currentIssue = issueNumber(row.github_issue);
        issue.value = currentIssue ?? "";
        const save = button("Bearbeitungsstand speichern", "submit");
        const result = statusLine();
        update.append(field("Status", status), field("GitHub-Issue-Nummer (optional)", issue), save, result);
        article.append(update);
        let saving = false;
        update.addEventListener("submit", async event => {
          event.preventDefault();
          event.stopPropagation();
          if (saving || queueVersion !== version || !live(update)) return;
          const digits = issue.value.trim();
          const issueId = /^[0-9]{1,10}$/.test(digits) ? issueNumber(Number(digits)) : null;
          if (!Object.hasOwn(statuses, status.value) || (digits && !issueId)) {
            feedback(result, "Wähle einen Status und gib höchstens eine gültige GitHub-Issue-Nummer an.");
            return;
          }
          const newIssue = issueId === currentIssue ? null : issueId;
          if (newIssue && !["confirmed","in_progress","resolved"].includes(status.value)) {
            feedback(result, "Verknüpfe ein neues GitHub-Issue erst nach Bestätigung des Fehlers.");
            return;
          }
          saving = true;
          status.disabled = issue.disabled = save.disabled = true;
          feedback(result, "Bearbeitungsstand wird gespeichert …");
          try {
            await rpc("admin_update_bug_report_status", {
              p_report_id: row.id, p_status: status.value, p_github_issue: newIssue
            });
            if (live(update) && queueVersion === version) {
              linkSlot.replaceChildren();
              currentIssue = newIssue ?? currentIssue;
              issue.value = currentIssue ?? "";
              const updatedLink = issueLink(doc, currentIssue);
              if (updatedLink) linkSlot.append(updatedLink);
              feedback(result, "Bearbeitungsstand gespeichert.");
            }
          } catch {
            feedback(result, "Speichern wurde nicht bestätigt. Lade die Liste neu und prüfe den Status.");
          } finally {
            saving = false;
            if (live(update)) status.disabled = issue.disabled = save.disabled = false;
          }
        });
        return article;
      }
      async function load(append) {
        if (loading || !live(admin) || (append && !cursor)) return;
        loading = true;
        more.disabled = reload.disabled = true;
        if (!append) {
          queueVersion++;
          list.replaceChildren();
          cursor = null;
          more.hidden = true;
        }
        const version = queueVersion;
        feedback(state, "Meldungen werden geladen …");
        try {
          const rows = await rpc("admin_list_bug_reports", {
            p_limit: pageSize, p_before: cursor?.created_at ?? null, p_before_id: cursor?.id ?? null
          });
          if (!Array.isArray(rows) || rows.length > pageSize || rows.some(row =>
              !row || !uuid.test(text(row.id)) || !Object.hasOwn(statuses, row.status) ||
              displayDate(row.created_at) === "–")) throw Error();
          if (!live(admin) || queueVersion !== version) return;
          list.append(...rows.map(row => rowElement(row, version)));
          cursor = rows.length === pageSize ? rows.at(-1) : null;
          more.hidden = !cursor;
          feedback(state, list.children.length ? list.children.length + " Meldungen angezeigt." : "Keine Fehlermeldungen vorhanden.");
        } catch {
          feedback(state, "Meldungen konnten nicht geladen werden. Prüfe deinen Zugriff oder versuche es erneut.");
        } finally {
          loading = false;
          if (live(admin)) more.disabled = reload.disabled = false;
        }
      }
      admin.addEventListener("toggle", () => {
        if (admin.open && !started) {
          started = true;
          void load(false);
        }
      });
      reload.addEventListener("click", () => void load(false));
      more.addEventListener("click", () => void load(true));
    }

    host.append(wrap);
    const dispose = () => {
      active = false;
      if (disposal.get(host) === dispose) {
        disposal.delete(host);
        wrap.remove();
      }
    };
    disposal.set(host, dispose);
    return dispose;
  }

  window.SAS_BUG_REPORTS = Object.freeze({mount});
})();
