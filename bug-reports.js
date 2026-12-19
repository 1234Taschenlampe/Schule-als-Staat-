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
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
  const crcTable = Uint32Array.from({length: 256}, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
  });
  function screenPng(buffer) {
    // Preserve only data needed to render a static PNG. Never give the original File to the decoder.
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const limit = 4 * 1024 * 1024;
    if (bytes.length < 45 || bytes.length > limit || !pngSignature.every((v,i) => bytes[i] === v)) throw Error();
    const parts = [bytes.subarray(0,8)];
    let offset = 8, count = 0, width = 0, height = 0, depth, color, colors = 0, hasTransparency = false;
    let idatBytes = 0, seenData = false, pastData = false;
    while (offset + 12 <= bytes.length && ++count <= 512) {
      const length = view.getUint32(offset);
      const data = offset + 8;
      if (length > bytes.length - data - 4) throw Error();
      const crcOffset = data + length, end = crcOffset + 4;
      const type = String.fromCharCode(...bytes.subarray(offset + 4, data));
      if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) throw Error();
      if (offset === 8 && type !== "IHDR") throw Error();
      if (seenData && type !== "IDAT") pastData = true;
      if (type === "IHDR") {
        if (offset !== 8 || length !== 13) throw Error();
        width = view.getUint32(data);
        height = view.getUint32(data + 4);
        depth = bytes[data + 8];
        color = bytes[data + 9];
        const depths = {0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16]};
        if (!width || !height || width > 8192 || height > 8192 || width * height > 12000000 ||
            !depths[color]?.includes(depth) || bytes[data + 10] !== 0 ||
            bytes[data + 11] !== 0 || bytes[data + 12] !== 0) throw Error();
      } else if (type === "PLTE") {
        if (seenData || colors || hasTransparency || [0,4].includes(color) ||
            !length || length > 768 || length % 3 || (color === 3 && length / 3 > 2 ** depth)) throw Error();
        colors = length / 3;
      } else if (type === "tRNS") {
        if (seenData || hasTransparency || !(
            (color === 0 && length === 2) || (color === 2 && length === 6) ||
            (color === 3 && length > 0 && length <= colors))) throw Error();
        hasTransparency = true;
      } else if (type === "IDAT") {
        if (pastData || (color === 3 && !colors)) throw Error();
        seenData = true;
        idatBytes += length;
      } else if (type === "IEND") {
        if (length || !idatBytes || end !== bytes.length) throw Error();
      } else {
        // Reject unrecognized critical chunks and animation. Drop every other optional chunk.
        if (type[0] === type[0].toUpperCase() || ["acTL","fcTL","fdAT"].includes(type)) throw Error();
        offset = end;
        continue;
      }
      let crc = 0xffffffff;
      for (let i = offset + 4; i < crcOffset; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
      if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(crcOffset)) throw Error();
      parts.push(bytes.subarray(offset,end));
      if (type === "IEND") return {parts,width,height};
      offset = end;
    }
    throw Error();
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
    function feedback(node, message) {
      if (live(node)) {
        node.removeAttribute("data-sas-accepted");
        node.textContent = message;
      }
    }
    async function rpc(name, payload) {
      const result = await api.rpc(name, payload);
      if (!result || typeof result !== "object" || result.error !== null ||
          !Object.hasOwn(result, "data")) throw result?.error || Error();
      return result.data;
    }

    const wrap = create("section", "", "sas-space");
    const report = create("details", "", "sas-panel");
    report.open = !isAdmin;
    report.append(create("summary", "Fehler melden"));
    const form = create("form", "", "sas-form");
    const title = input("input", "title", 5, 120);
    const description = input("textarea", "description", 10, 3000);
    const steps = input("textarea", "steps", 0, 2000);
    const area = select(areas, Object.hasOwn(pageAreas, page) ? pageAreas[page] : "other");
    area.name = "area";
    const screenshot = input("input", "screenshot", 0, 0);
    screenshot.type = "file";
    screenshot.accept = "image/png,.png";
    const screenshotNote = statusLine();
    const preview = create("canvas");
    preview.hidden = true;
    preview.style.maxWidth = "100%";
    preview.setAttribute("role", "img");
    preview.setAttribute("aria-label", "Vorschau des ausgewählten Screenshots");
    const consent = create("input");
    consent.type = "checkbox";
    const approval = field("Ich habe Namen, Zugangsdaten und QR-Codes aus dem Bild entfernt.", consent);
    approval.hidden = true;
    let photo = null, readingPhoto = false, photoVersion = 0, photoFailed = false;
    function clearPhoto() {
      photo = null;
      photoFailed = false;
      approval.hidden = true;
      consent.checked = false;
      preview.hidden = true;
      preview.width = preview.height = 0;
      feedback(screenshotNote, "");
    }
    screenshot.addEventListener("change", async () => {
      const current = ++photoVersion;
      clearPhoto();
      const file = screenshot.files[0];
      readingPhoto = Boolean(file);
      if (!file) return;
      feedback(screenshotNote, "Vorschau wird vorbereitet …");
      let bitmap;
      try {
        if (file.size < 45 || file.size > 4 * 1024 * 1024 || (file.type && file.type !== "image/png")) throw Error();
        const png = screenPng(await file.arrayBuffer());
        if (!live(screenshot) || current !== photoVersion) return;
        const safeImage = new doc.defaultView.Blob(png.parts, {type:"image/png"});
        bitmap = await doc.defaultView.createImageBitmap(safeImage);
        if (!live(screenshot) || current !== photoVersion) return;
        if (bitmap.width !== png.width || bitmap.height !== png.height) throw Error();
        const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
        preview.width = Math.max(1, Math.round(bitmap.width * scale));
        preview.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = preview.getContext("2d", {alpha:false});
        context.fillStyle = "#fff";
        context.fillRect(0, 0, preview.width, preview.height);
        context.drawImage(bitmap, 0, 0, preview.width, preview.height);
        const rgba = context.getImageData(0, 0, preview.width, preview.height).data;
        const rgb = new Uint8Array(preview.width * preview.height * 3);
        for (let i=0, j=0; i<rgba.length; i+=4) { rgb[j++]=rgba[i]; rgb[j++]=rgba[i+1]; rgb[j++]=rgba[i+2]; }
        let bytes = "";
        for (let i=0; i<rgb.length; i+=8192) bytes += String.fromCharCode(...rgb.subarray(i,i+8192));
        photo = {p_width:preview.width,p_height:preview.height,p_rgb:doc.defaultView.btoa(bytes)};
        preview.hidden = approval.hidden = false;
        feedback(screenshotNote, "Prüfe die Vorschau. Nur die sichtbaren Bildpunkte werden mitgesendet.");
      } catch {
        if (live(screenshot) && current === photoVersion) {
          photoFailed = true;
          feedback(screenshotNote, "Das Bild konnte nicht verwendet werden. Wähle einen normalen PNG-Screenshot (max. 4 MB) oder entferne ihn.");
        }
      } finally {
        bitmap?.close();
        if (current === photoVersion) readingPhoto = false;
      }
    });
    const removePhoto = button("Bild entfernen", "button", true);
    removePhoto.addEventListener("click", () => {
      ++photoVersion;
      readingPhoto = false;
      screenshot.value = "";
      clearPhoto();
    });
    const send = button("Meldung senden", "submit");
    const receipt = statusLine();
    form.append(
      create("p", "Beschreibe, was nicht funktioniert. Gib keine Namen, Passwörter, Kontaktdaten oder QR-Codes an.", "sas-note"),
      field("Titel", title), field("Betroffene Funktion", area), field("Fehlerbeschreibung", description),
      field("Schritte zum Nachstellen (optional)", steps),
      create("p", "Screenshot-Upload noch nicht freigeschaltet.", "sas-note"),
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
      if (readingPhoto || photoFailed || (photo && !consent.checked)) {
        feedback(receipt, "Prüfe den Screenshot und bestätige ihn oder entferne das Bild.");
        return;
      }
      sending = true;
      send.setAttribute("aria-busy", "true");
      receipt.removeAttribute("data-sas-accepted");
      send.disabled = screenshot.disabled = removePhoto.disabled = true;
      feedback(receipt, "Meldung wird gesendet …");
      try {
        const id = await rpc(photo ? "submit_bug_report_with_pixels" : "submit_bug_report", {
          p_title, p_description, p_area: area.value, p_steps, p_page_path: path,
          p_app_version: appVersion, p_error_id: incident, ...photo
        });
        if (!uuid.test(text(id))) throw Error();
        if (live(form)) {
          form.reset();
          clearPhoto();
          area.value = Object.hasOwn(pageAreas, page) ? pageAreas[page] : "other";
          feedback(receipt, "Meldung eingegangen. Referenz: " + id);
          receipt.setAttribute("data-sas-accepted", "true");
        }
      } catch (error) {
        const code = error?.code;
        feedback(receipt, code === "42501" ? "Dein Konto kann derzeit keine Meldung senden." :
          ["P0429", "PT429", "429"].includes(code) ? "Zu viele Meldungen in kurzer Zeit. Versuche es später erneut." :
          code === "PT503" && photo ? "Speicher vorübergehend voll. Versuche es später oder sende ohne Screenshot." :
          "Die Meldung wurde nicht bestätigt. Dein Text wurde nicht gelöscht.");
      } finally {
        sending = false;
        if (live(form)) {
          send.removeAttribute("aria-busy");
          send.disabled = screenshot.disabled = removePhoto.disabled = false;
        }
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
        const history = create("details");
        const entries = create("ol", "", "sas-note");
        const note = statusLine();
        history.append(create("summary", "Statusverlauf"), note, entries);
        article.append(history);
        let historyVersion = 0;
        async function showHistory() {
          const request = ++historyVersion;
          entries.replaceChildren();
          if (!history.open) { feedback(note, ""); return; }
          const valid = () => request === historyVersion && queueVersion === version &&
            live(history) && admin.open && history.open;
          feedback(note, "Verlauf wird geladen …");
          try {
            const changes = await rpc("admin_bug_report_history", {p_report_id:row.id});
            if (!valid()) return;
            if (!Array.isArray(changes) || changes.length > 101) throw Error();
            const items = changes.slice(0,100).map(change => {
              if (!Object.hasOwn(statuses, change.new_status) || displayDate(change.changed_at) === "–") throw Error();
              const from = Object.hasOwn(statuses,change.old_status) ? statuses[change.old_status]+" → " : "";
              const issue = issueNumber(change.new_github_issue);
              return create("li", displayDate(change.changed_at)+" · "+from+statuses[change.new_status]+(issue?" · #"+issue:""));
            });
            entries.append(...items);
            feedback(note, changes.length > 100 ? "Die letzten 100 Änderungen" : items.length ? "" : "Bisher keine Änderungen.");
          } catch {
            if (valid()) feedback(note, "Verlauf nicht verfügbar. Schließe und öffne ihn erneut.");
          }
        }
        history.addEventListener("toggle", showHistory);

        const imageButton = button("Screenshot prüfen", "button", true);
        const imageStatus = statusLine();
        const imageSlot = create("div");
        // Screenshot controls intentionally not mounted.
        imageButton.addEventListener("click", async () => {
          if (!live(article) || queueVersion !== version || !admin.open) return;
          if (imageSlot.firstChild) {
            imageSlot.replaceChildren();
            imageButton.textContent = "Screenshot prüfen";
            return;
          }
          imageButton.disabled = true;
          feedback(imageStatus, "Screenshot wird geladen …");
          try {
            const rows = await rpc("admin_get_bug_report_pixels", {p_report_id:row.id});
            if (!live(article) || queueVersion !== version || !admin.open) return;
            if (Array.isArray(rows) && rows.length === 0) {
              feedback(imageStatus, "Kein Screenshot verfügbar oder bereits abgelaufen.");
              return;
            }
            const pixels = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
            const w = pixels?.width, h = pixels?.height, encoded = pixels?.rgb;
            if (![w,h].every(n => Number.isInteger(n) && n > 0 && n <= 480) ||
                typeof encoded !== "string" || encoded.length !== w*h*4 || /[^A-Za-z0-9+/]/.test(encoded)) throw Error();
            const decoded = doc.defaultView.atob(encoded);
            const canvas = create("canvas");
            canvas.width = w;
            canvas.height = h;
            canvas.style.maxWidth = "100%";
            canvas.setAttribute("role", "img");
            canvas.setAttribute("aria-label", "Screenshot zur Fehlermeldung");
            const ctx = canvas.getContext("2d");
            const buffer = ctx.createImageData(w,h);
            for (let i=0,j=0; i<decoded.length; i+=3) {
              buffer.data[j++] = decoded.charCodeAt(i);
              buffer.data[j++] = decoded.charCodeAt(i+1);
              buffer.data[j++] = decoded.charCodeAt(i+2);
              buffer.data[j++] = 255;
            }
            ctx.putImageData(buffer,0,0);
            imageSlot.append(canvas);
            imageButton.textContent = "Screenshot schließen";
            feedback(imageStatus, "");
          } catch {
            feedback(imageStatus, "Screenshot konnte nicht geladen werden.");
          } finally {
            if (live(imageButton)) imageButton.disabled = false;
          }
        });
        const update = create("form", "", "sas-form");
        const status = select(statuses, row.status);
        status.setAttribute("aria-label", "Status");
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
              if (history.open) void showHistory();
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
          if (queueVersion === version) {
            loading = false;
            if (live(admin)) more.disabled = reload.disabled = false;
          }
        }
      }
      admin.addEventListener("toggle", () => {
        if (!admin.open) {
          ++queueVersion;
          list.replaceChildren();
          cursor = null;
          more.hidden = true;
          loading = false;
          started = false;
        } else if (!started) {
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
