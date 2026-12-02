import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { boundedText } from '../staging/issue-59/functions/_shared/body.js';

const source = readFileSync(new URL('../staging/issue-59/functions/sas-login-short/index.ts', import.meta.url), 'utf8');
const endpoint = stripTypeScriptTypes(source.replace(/^import .*;$/gm, ''));

async function login({ alias = 'SAS-123456', allowed = true, roster = null, secret = 'x'.repeat(32), quotaError = null, raw, authStatus = 400 } = {}) {
  const calls = [];
  let handler;
  runInNewContext(endpoint, {
    Deno: {
      env: { get: (key) => key === 'SAS_LOGIN_QUOTA_HMAC_KEY' ? secret : 'https://example.invalid' },
      serve: (callback) => { handler = callback; },
    },
    createClient: () => ({
      rpc: async (name, args) => {
        calls.push(name);
        assert.match(args.p_alias_key, /^[a-f0-9]{64}$/);
        return { data: allowed, error: quotaError };
      },
      from: (name) => {
        calls.push(name);
        const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: roster }) };
        return query;
      },
    }),
    fetch: async () => {
      calls.push('auth');
      return new Response(authStatus === 200 ? JSON.stringify({access_token: 'synthetic-access', refresh_token: 'synthetic-refresh'}) : null, { status: authStatus });
    },
    Headers, Request, Response, TextDecoder, TextEncoder, crypto, boundedText,
  });
  const response = await handler(new Request('https://example.invalid/functions/v1/sas-login-short', {
    method: 'POST',
    body: raw ?? JSON.stringify({ login_id: alias, password: 'synthetic password' }),
  }));
  return { status: response.status, body: await response.json(), calls };
}

test('direct Edge requests consume a quota before roster lookup', async () => {
  assert.deepEqual((await login()).calls, ['sas_consume_login_quota', 'school_roster_members', 'auth']);
  for (const [options, status] of [[{ allowed: false }, 429], [{ quotaError: {} }, 503], [{ allowed: null }, 503]]) {
    const response = await login(options);
    assert.equal(response.status, status);
    assert.deepEqual(response.calls, ['sas_consume_login_quota']);
  }
  const missingSecret = await login({ secret: '' });
  assert.equal(missingSecret.status, 503);
  assert.deepEqual(missingSecret.calls, []);
});

test('known and unknown aliases have equal invalid-password responses', async () => {
  const known = await login({ roster: { login_id: 'SAS-ABCDEFGHJK' } });
  const unknown = await login({ alias: 'SAS-234567' });
  assert.deepEqual(known, unknown);
  assert.equal(known.status, 401);
});

test('oversized bodies are rejected before any database access', async () => {
  const response = await login({ alias: 'X'.repeat(2200) });
  assert.equal(response.status, 400);
  assert.deepEqual(response.calls, []);
});

test('valid short and long aliases keep the existing sign-in contract', async () => {
  for (const alias of ['SAS-123456', 'SAS-ABCDEFGHJK']) {
    const response = await login({ alias, authStatus: 200, roster: { login_id: 'SAS-ABCDEFGHJK' } });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' });
  }
  assert.equal((await login({ authStatus: 200 })).status, 401, 'no session for an inactive or missing roster row');
});

test('bad input does not consume quota or trigger Auth', async () => {
  for (const options of [{raw: '{'}, {alias: 'SAS-ABCD0FGHJK'}]) {
    const response = await login(options);
    assert.ok([400, 401].includes(response.status));
    assert.deepEqual(response.calls, []);
  }
});
