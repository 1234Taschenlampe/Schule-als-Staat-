import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

import { actor, staged, prepareSaleDb, localDbConfig } from './support/issue-59-fixture.mjs';

test('isolated SQL keeps cash and checkout atomic and enforces actor permissions on replay', async () => {
  const db = new PGlite();
  try {
    await prepareSaleDb(sql => db.exec(sql));
    const uid = suffix => db.query("select set_config('request.jwt.claim.sub', $1, false)", [actor(suffix)]);
    const checkout = (suffix = '20', quantity = 1, method = 'cash') => db.query(
      'select public.shop_checkout_idempotent($1,$2,$3,$4) receipt',
      [actor('10'), JSON.stringify([{ product_id: actor('11'), quantity }]), method, actor(suffix)],
    );
    const cash = (amount = 250) => db.query('select public.record_cash_sale_idempotent($1,$2,$3) receipt', [amount, 'Synthetic note', actor('21')]);
    await db.exec('set role anon');
    await assert.rejects(checkout(), { code: '42501' });
    await db.exec('set role authenticated');
    await uid('02');
    await assert.rejects(checkout(), { code: '42501' });
    await assert.rejects(cash(), { code: '42501' });
    await uid('01');
    const receipt = (await checkout()).rows;
    assert.deepEqual((await checkout()).rows, receipt);
    await assert.rejects(checkout('20', 2), { code: '22023' });
    await assert.rejects(checkout('22', 9));
    assert.equal((await checkout('22')).rows.length, 1);
    const cashReceipt = (await cash()).rows;
    assert.deepEqual((await cash()).rows, cashReceipt);
    await assert.rejects(cash(251), { code: '22023' });
    await assert.rejects(db.query("select public.record_cash_sale(100, '')"), { code: '42501' });
    await uid('02');
    await assert.rejects(checkout(), { code: '42501' });
    await uid('03');
    const qr = (await checkout('23', 1, 'qr')).rows;
    assert.ok(qr[0].receipt.payment_request_id);
    assert.deepEqual((await checkout('23', 1, 'qr')).rows, qr);
    await uid('04');
    assert.ok((await cash()).rows[0].receipt);
    await db.exec('reset role');
    assert.deepEqual((await db.query(`select stock_quantity,
      (select count(*)::int from public.cash_sales) cash_count,
      (select count(*)::int from public.payment_requests) qr_count
      from public.shop_products`)).rows, [{ stock_quantity: 2, cash_count: 4, qr_count: 1 }]);
  } finally {
    await db.close();
  }
});

test('SQL login quota protects the global and per-alias budgets and exposes no client grant', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(staged('login-quota.sql'));
    const grants = await db.query(`select array(
      select has_function_privilege(role, 'public.sas_consume_login_quota(text)', 'execute')
      from unnest(array['anon', 'authenticated', 'service_role']) role
    ) acl`);
    assert.deepEqual(grants.rows[0].acl, [false, false, true]);
    // Put the shared counter close to the limit and keep the synthetic window
    // fixed across a wall-clock minute boundary.
    await db.exec(`update sas_login_guard.quota
      set window_start = date_trunc('minute', clock_timestamp()) + interval '1 minute', attempts = 1787;
      set role service_role;`);
    const use = async key => (await db.query('select public.sas_consume_login_quota($1) allowed', [key])).rows[0].allowed;
    assert.equal(await use('raw identifier'), false);
    for (let attempt = 0; attempt < 13; attempt++) assert.equal(await use('a'.repeat(64)), attempt < 12);
    assert.equal(await use('b'.repeat(64)), false);
    await db.exec("reset role; update sas_login_guard.quota set window_start = '-infinity'; set role service_role;");
    assert.equal(await use('a'.repeat(64)), true);
    await db.exec('reset role');
    const counters = await db.query('select attempts, alias_throttles, saturated_windows from sas_login_guard.quota');
    const { attempts, alias_throttles, saturated_windows } = counters.rows[0];
    assert.deepEqual([attempts, Number(alias_throttles), Number(saturated_windows)], [1, 1, 1]);
  } finally {
    await db.close();
  }
});

test('two PostgreSQL connections get one committed sale and retain a consistent inventory', {
  skip: process.env.ISSUE59_LOCAL_POSTGRES !== '1' ? 'requires disposable loopback PostgreSQL' : false,
  timeout: 15000,
}, async () => {
  const { Client } = await import('pg');
  // Never read DATABASE_URL or production credentials. This is a throwaway local DB.
  const connect = () => new Client(localDbConfig());
  const a = connect(), b = connect();
  try {
    await Promise.all([a.connect(), b.connect()]);
    assert.notEqual(a.processID, b.processID);
    const fresh = await a.query(`select current_database() as db, current_user as actor,
      to_regclass('public.profiles') is null as fresh`);
    assert.deepEqual(fresh.rows, [{ db: 'issue59_fixture', actor: 'issue59_fixture', fresh: true }]);
    await prepareSaleDb(sql => a.query(sql));

    for (const client of [a, b]) {
      await client.query('set role authenticated');
      await client.query("select set_config('request.jwt.claim.sub', $1, false)", [actor('01')]);
    }
    const checkout = client => client.query('select public.shop_checkout_idempotent($1,$2,$3,$4) receipt',
      [actor('10'), JSON.stringify([{ product_id: actor('11'), quantity: 1 }]), 'cash', actor('20')]);
    await a.query('begin');
    const first = await checkout(a);
    const second = checkout(b).then(result => ({result}), error => ({error}));
    // Observe the second process actually waiting on the in-flight sale, without a timing-only assertion.
    const committed = await (async () => {
      for (let i = 0; i < 80; i++) {
        const waits = await a.query('select pg_blocking_pids($1) as pids', [b.processID]);
        if (waits.rows[0].pids.includes(a.processID)) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    })().finally(() => a.query('commit'));
    const repeat = await second;
    if (repeat.error) throw repeat.error;
    assert.ok(committed, 'second connection must wait for the first transaction');
    assert.deepEqual(repeat.result.rows, first.rows);
    await a.query('reset role');
    const outcome = await a.query(`select stock_quantity,
      (select count(*)::int from public.cash_sales) as cash_count,
      (select count(*)::int from sas_sale_guard.receipts) as receipts from public.shop_products`);
    assert.deepEqual(outcome.rows, [{ stock_quantity: 3, cash_count: 1, receipts: 1 }]);
  } finally {
    await Promise.allSettled([a.end(), b.end()]);
  }
});
