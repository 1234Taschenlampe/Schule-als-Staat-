import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Run with @electric-sql/pglite@0.3.15 available in node_modules.
// Fixture is in memory; no production URL, Auth account or data is used.
const sql = name => readFileSync(new URL('../supabase/' + name, import.meta.url), 'utf8');
const source = sql('v16_shop_inventory_tax_jobs.sql');
const migration = sql('migrations/20261202175234_harden_shop_checkout_inputs.sql');
function definition(name) {
  const start = source.indexOf('create or replace function public.' + name + '(');
  assert.notEqual(start, -1);
  const end = source.indexOf('\n$$;', start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 4);
}

const owner = '00000000-0000-4000-8000-000000000001';
const member = '00000000-0000-4000-8000-000000000002';
const shop = '00000000-0000-4000-8000-000000000003';
const product = '00000000-0000-4000-8000-000000000004';
const item = { product_id: product, quantity: 1 };

const fixture = `
  create role anon;
  create role authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table public.profiles(id uuid primary key, role text);
  create table public.school_places(id uuid, owner_id uuid, kind text, active boolean);
  create table public.shop_products(id uuid primary key, shop_id uuid, is_active boolean, unit_price_cents int, stock_quantity int, name text);
  create table public.shop_tax_configuration(singleton boolean, enabled boolean, rate_basis_points int);
  create table public.cash_sales(id uuid default gen_random_uuid(), cashier_id uuid, amount_cents int, note text);
  create table public.payment_requests(id uuid default gen_random_uuid(), cashier_id uuid, amount_cents int, note text);
  create table public.shop_sales(id uuid default gen_random_uuid(), shop_id uuid, cashier_id uuid, payment_method text, status text,
    amount_cents int, tax_rate_basis_points int, tax_cents int, cash_sale_id uuid, payment_request_id uuid, paid_at timestamptz);
  create table public.shop_sale_items(sale_id uuid, product_id uuid, quantity int, unit_price_cents int);
  create table public.shop_stock_movements(product_id uuid, delta int, reason text, created_by uuid);
  create function public.sas_is_operator() returns boolean language sql stable as $$ select false $$;
  insert into public.profiles values ('${owner}', 'cashier'), ('${member}', 'member');
  insert into public.school_places values ('${shop}', '${owner}', 'shop', true);
  insert into public.shop_products values ('${product}', '${shop}', true, 125, 4, 'Testprodukt');
  insert into public.shop_tax_configuration values (true, false, 0);
`;

test('checkout migration keeps RPC signature, roles and transactional inventory rules', async () => {
  const db = new PGlite();
  try {
    assert.ok(migration.includes(definition('shop_checkout')), 'bootstrap and migration must agree');
    await db.exec(fixture);
    await db.exec(definition('shop_can_manage'));
    await db.exec(definition('shop_checkout'));
    const fn = 'public.shop_checkout(uuid,jsonb,text)';
    await db.exec(`revoke all on function ${fn} from public, anon, authenticated;`);
    const changedDefinition = definition('shop_checkout').replace('Doppelter Artikel im Warenkorb.', 'Abweichender Bestandstest.');
    await db.exec(changedDefinition);
    await assert.rejects(db.exec(migration), /Unexpected shop_checkout definition/);
    await db.exec('rollback');
    await db.exec(definition('shop_checkout'));
    await db.exec(migration);
    const acl = actor => db.query('select has_function_privilege($1,$2,\'execute\') enabled', [actor, fn]);
    assert.equal((await acl('anon')).rows[0].enabled, false);
    assert.equal((await acl('authenticated')).rows[0].enabled, false, 'migration must not undo existing revocations');
    await db.exec(`grant execute on function ${fn} to authenticated;`);
    const user = id => db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    const checkout = (items, method) => db.query('select public.shop_checkout($1,$2,$3) receipt',
      [shop, items === null ? null : JSON.stringify(items), method]);
    await db.exec('set role authenticated');
    await user(member);
    await assert.rejects(checkout([item], 'cash'), /Keine Shopberechtigung/);
    await user(owner);
    await assert.rejects(checkout([item], null), /Ungültige Zahlungsart/);
    await assert.rejects(checkout({ item }, 'cash'), /Warenkorb ist ungültig/);
    await assert.rejects(checkout([item, item], 'cash'), /Doppelter Artikel/);
    await assert.rejects(checkout([{ ...item, quantity: 5 }], 'cash'), /Lagerbestand zu klein/);
    const cash = (await checkout([item], 'cash')).rows[0].receipt;
    assert.equal(cash.amount_cents, 125);
    assert.equal(cash.status, 'paid');
    assert.equal(cash.payment_request_id, null);
    const qr = (await checkout([item], 'qr')).rows[0].receipt;
    assert.equal(qr.status, 'pending');
    assert.match(qr.payment_request_id, /^[0-9a-f-]{36}$/);
    await db.exec('reset role');
    assert.equal((await db.query('select stock_quantity from public.shop_products')).rows[0].stock_quantity, 3);
    assert.equal((await db.query('select count(*)::int as total from public.cash_sales')).rows[0].total, 1);
    assert.equal((await db.query('select count(*)::int as total from public.payment_requests')).rows[0].total, 1);
  } finally {
    await db.close();
  }
});
