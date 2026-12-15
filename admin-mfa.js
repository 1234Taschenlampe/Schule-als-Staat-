(() => {
  'use strict';
  function mount({host, api, isCurrent, mode, onVerified, onSignOut}) {
    const mfa = api.auth.mfa;
    const node = (tag, text) => {
      const el = document.createElement(tag);
      if (text) el.textContent = text;
      return el;
    };
    const root = node('section');
    root.className = 'admin-mfa';
    const title = node('h2', 'Admin-Zugang bestätigen');
    title.tabIndex = -1;
    const body = node('div');
    const status = node('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    let disposed = false, busy = false, deadline;
    for (const type of ['click', 'submit']) root.addEventListener(type, event => event.stopPropagation());
    window.addEventListener('pagehide', dispose);

    function clear() {
      clearTimeout(deadline);
      const input = body.querySelector('input');
      if (input) input.value = '';
      body.replaceChildren();
    }
    function dispose() {
      disposed = true;
      window.removeEventListener('pagehide', dispose);
      clear();
      root.remove();
    }
    function current() {
      if (!disposed && root.parentNode === host && isCurrent()) return true;
      dispose();
      return false;
    }
    function button(text, fn) {
      const el = node('button', text);
      el.type = 'button';
      el.onclick = () => { if (current() && !busy) fn(); };
      return el;
    }
    const exit = button('Abbrechen und abmelden', () => run(async () => {
      clear();
      await onSignOut();
      if (current()) status.textContent = 'Abmeldung noch nicht bestätigt. Bitte erneut abmelden.';
    }, 'Abmeldung fehlgeschlagen. Bitte erneut abmelden.'));
    root.append(title, body, status, exit);
    host.replaceChildren(root);
    title.focus();

    function lock(value) {
      busy = value;
      root.setAttribute('aria-busy', String(value));
      root.querySelectorAll('button, input, select').forEach(el => { el.disabled = value; });
    }
    async function run(fn, message, retry) {
      if (!current() || busy) return;
      lock(true);
      status.textContent = 'Bitte warten …';
      try {
        await fn();
      } catch {
        if (!current()) return;
        status.textContent = message;
        if (retry) {
          clear();
          body.append(button('Erneut versuchen', retry));
        }
      } finally {
        if (current()) {
          lock(false);
          body.querySelector('input, button')?.focus();
        }
      }
    }
    async function request(method, args) {
      if (!current()) throw Error();
      const {data, error} = await mfa[method](args);
      if (!current() || error || !data) throw Error();
      return data;
    }
    function setup(secret) {
      if (typeof secret !== 'string' || !/^[A-Z2-7]{16,128}=*$/i.test(secret)) throw Error();
      title.textContent = 'Google Authenticator einrichten';
      const qr = node('div');
      qr.setAttribute('role', 'img');
      qr.setAttribute('aria-label', 'QR-Code für Google Authenticator');
      const details = node('details');
      const key = node('code', secret);
      key.style.overflowWrap = 'anywhere';
      details.append(node('summary', 'Schlüssel manuell eingeben'), node('p', 'Konto: Roth Vegas Admin · Typ: zeitbasiert'), key);
      const hint = node('p', 'In Google Authenticator auf „+“ tippen und den QR-Code scannen.');
      try {
        // Construct only the known TOTP schema. Never inject server SVG or encode account details.
        const text = 'otpauth://totp/Roth%20Vegas:Admin?issuer=Roth%20Vegas&secret=' + encodeURIComponent(secret);
        new window.QRCode(qr, {text, width: 196, height: 196, correctLevel: window.QRCode.CorrectLevel.M});
        qr.removeAttribute('title');
        if (!qr.querySelector('canvas, img, table, svg')) throw Error();
      } catch {
        qr.replaceChildren();
        qr.removeAttribute('title');
        qr.hidden = true;
        hint.textContent = 'In Google Authenticator auf „+“ und dann auf „Einrichtungsschlüssel eingeben“ tippen.';
        details.open = true;
      }
      body.append(hint, qr, details, node('p', 'Schlüssel und QR-Code geheim halten. Nicht weitergeben oder fotografieren.'));
    }
    function promptCode(factors, secret) {
      clear();
      if (secret !== undefined) {
        setup(secret);
        deadline = setTimeout(() => {
          if (!current()) return;
          clear();
          status.textContent = 'Einrichtung abgelaufen. Bitte erneut starten.';
          body.append(button('Einrichtung fortsetzen', () => load()));
        }, 5 * 60 * 1000);
      }
      else {
        title.textContent = 'Admin-Zugang bestätigen';
        body.append(node('p', 'Öffne Google Authenticator und gib den aktuellen Code für Roth Vegas ein.'));
      }
      if (factors[0].status !== 'verified') {
        body.append(node('p', 'Die Bestätigung kann dich auf anderen Geräten abmelden.'));
      }
      const form = node('form');
      const devices = node('select');
      if (factors.length > 1) {
        devices.setAttribute('aria-label', 'Authenticator auswählen');
        factors.forEach((f, index) => devices.append(node('option', f.friendly_name || 'Authenticator ' + (index + 1))));
        form.append(devices);
      }
      const label = node('label', 'Sechsstelliger Code');
      const input = node('input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.autocomplete = 'one-time-code';
      input.pattern = '[0-9]{6}';
      input.required = true;
      label.append(input);
      const submit = node('button', 'Code bestätigen');
      submit.type = 'submit';
      form.append(label, submit);
      form.noValidate = true;
      form.onsubmit = event => {
        event.preventDefault();
        if (!current() || busy || !body.contains(form)) return;
        if (!/^[0-9]{6}$/.test(input.value)) {
          status.textContent = 'Bitte genau sechs Ziffern eingeben.';
          input.focus();
          return;
        }
        run(async () => {
          const factorId = factors[factors.length > 1 ? devices.selectedIndex : 0].id;
          const code = input.value;
          input.value = '';
          const challenge = await request('challenge', {factorId});
          if (!challenge.id || !current()) throw Error();
          await request('verify', {factorId, challengeId: challenge.id, code});
          if (!current()) return;
          clear();
          try {
            const level = await request('getAuthenticatorAssuranceLevel');
            if (level.currentLevel !== 'aal2' || !current()) throw Error();
            status.textContent = 'Sitzung bestätigt.';
            await onVerified();
          } catch {
            if (current()) status.textContent = 'Sitzung nicht bestätigt. Bitte abmelden und erneut anmelden.';
          }
        }, 'Code nicht bestätigt. Warte auf den nächsten Code und versuche es erneut.');
      };
      body.append(form);
      status.textContent = '';
    }
    function load(start = false) {
      run(async () => {
        const {all} = await request('listFactors');
        if (!current() || !Array.isArray(all) || !['enroll','challenge'].includes(mode)) throw Error();
        const verified = all.filter(f => f.status === 'verified');
        const totp = verified.filter(f => f.factor_type === 'totp' && f.id);
        if (totp.length) {
          if (mode === 'enroll') {
            const level = await request('getAuthenticatorAssuranceLevel');
            if (!current()) return;
            if (level.currentLevel === 'aal2') {
              clear();
              title.textContent = 'Zwei-Faktor-Anmeldung aktiv';
              status.textContent = 'Deine aktuelle Sitzung ist bestätigt.';
              exit.textContent = 'Abmelden';
              return;
            }
          }
          return promptCode(totp);
        }
        if (mode !== 'enroll' || verified.length) throw Error();
        const pending = all.filter(f => f.status === 'unverified' && f.factor_type === 'totp' && f.id);
        if (!start) {
          clear();
          if (pending.length) promptCode(pending);
          else title.textContent = 'Admin-Zugang absichern';
          body.append(node('p', pending.length
            ? 'Noch nicht gescannt? Starte die Einrichtung neu und verwende nur den neuen Schlüssel.'
            : 'Du brauchst Google Authenticator oder eine andere TOTP-App.'),
            button(pending.length ? 'Einrichtung neu starten' : 'Einrichtung starten', () => load(true)));
          status.textContent = '';
          return;
        }
        // Never unenroll a factor: another tab could already have verified it.
        const result = await request('enroll', {factorType: 'totp', issuer: 'Roth Vegas'});
        if (!current() || !result.id || !result.totp?.secret) throw Error();
        promptCode([result], result.totp.secret);
      }, 'Authenticator nicht verfügbar. Versuche es erneut oder melde dich ab.', () => load());
    }
    load();
    return dispose;
  }
  window.SAS_ADMIN_MFA = Object.freeze({mount});
})();
