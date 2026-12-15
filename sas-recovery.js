(() => {
  'use strict';
  const reset = location.pathname === '/sas-recovery.html';
  let token = '';
  if (location.hash.startsWith('#sas-reset=')) {
    token = location.hash.slice('#sas-reset='.length);
    // This parser-blocking script runs before any other portal script.
    try { history.replaceState(null, '', location.pathname); }
    catch { location.replace('/sas-recovery.html'); return; }
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) token = '';
    if (!reset) {
      location.replace('/sas-recovery.html' + (token ? '#sas-reset=' + token : ''));
      token = '';
      return;
    }
  }
  if (!reset) return;
  addEventListener('DOMContentLoaded', () => {
    const form = document.querySelector('form');
    const status = document.getElementById('status');
    const button = form.querySelector('button');
    const password = document.getElementById('password');
    const repeat = document.getElementById('repeat');
    const config = window.NV_CONFIG;
    const finish = message => {
      token = '';
      form.reset();
      form.hidden = true;
      button.disabled = true;
      status.textContent = message;
    };
    addEventListener('pagehide', () => finish('Bitte scanne den QR-Code erneut.'), {once:true});
    if (!token) return finish('Der Link ist unvollständig. Bitte scanne deinen Reset-QR erneut.');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(config?.supabaseUrl) ||
        typeof config.supabaseAnonKey !== 'string' || !config.supabaseAnonKey) {
      return finish('Die Anmeldung ist gerade nicht erreichbar. Bitte scanne deinen QR-Code später erneut.');
    }
    const base = config.supabaseUrl.replace(/\/$/, '') + '/auth/v1/';
    const request = async (path, method, data, bearer) => {
      const headers = { apikey: config.supabaseAnonKey, 'content-type': 'application/json' };
      if (bearer) headers.authorization = 'Bearer ' + bearer;
      const response = await fetch(base + path, {
        method, headers, body: JSON.stringify(data), cache: 'no-store', credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('Nicht bestätigt');
      return response;
    };
    status.textContent = 'Der QR-Code gilt nur einmal. Erst mit „Passwort speichern“ wird er eingelöst.';
    form.hidden = false;
    button.disabled = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled || !token) return;
      if (password.value.length < 12 || password.value !== repeat.value) {
        status.textContent = 'Bitte gib zweimal dasselbe Passwort mit mindestens 12 Zeichen ein.';
        repeat.focus();
        return;
      }
      button.disabled = true;
      status.textContent = 'Passwort wird gespeichert …';
      let access;
      let saved = false;
      try {
        const response = request('verify','POST',{type:'recovery',token_hash:token});
        token = '';
        const session = await (await response).json();
        if (typeof session.access_token !== 'string' || !session.access_token || !session.user?.id) throw new Error();
        access = session.access_token;
        if (form.hidden) return;
        const change = request('user','PUT',{password: password.value},access);
        form.reset();
        const account = await (await change).json();
        saved = account?.id === session.user.id;
      } catch {
        // Never echo service payloads, identifiers, passwords or token details.
      } finally {
        if (access) {
          try { await request('logout?scope=local','POST',undefined,access); }
          catch { /* No refresh token was persisted; never clear another session. */ }
          access = undefined;
        }
        finish(saved ? 'Passwort gespeichert. Melde dich jetzt mit deinem neuen Passwort an.' :
          'Die Änderung konnte nicht bestätigt werden. Bitte wende dich für einen neuen QR-Code an den IT-Support.');
      }
    });
  }, {once:true});
})();
