import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const staged = name => readFileSync(new URL('../../staging/issue-59/sql/' + name, import.meta.url), 'utf8');
const file = name => readFileSync(new URL('../../supabase/' + name, import.meta.url), 'utf8');
function legacy(fileName, functionName) {
  const source = file(fileName);
  const start = source.indexOf('create or replace function public.' + functionName + '(');
  const end = source.indexOf('\n$$;', start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end + 4);
}
export const actor = suffix => '00000000-0000-4000-8000-0000000000' + suffix;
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
  create function public.sas_is_operator() returns boolean language sql stable as $$ select auth.uid() = '${actor('03')}'::uuid $$;
  insert into public.profiles values ('${actor('01')}', 'cashier'), ('${actor('04')}', 'admin');
  insert into public.school_places values ('${actor('10')}', '${actor('01')}', 'shop', true);
  insert into public.shop_products values ('${actor('11')}', '${actor('10')}', true, 125, 4, 'Synthetic item');
  insert into public.shop_tax_configuration values (true, false, 0);
`;

export async function prepareSaleDb(run) {
  // Accept both synthetic test harnesses and PostgREST's signed JWT claims.
  await run(fixture);
  await run(`create or replace function auth.uid() returns uuid language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;`);
  await run(legacy('schema.sql', 'record_cash_sale'));
  for (const name of ['shop_can_manage', 'shop_checkout']) await run(legacy('v16_shop_inventory_tax_jobs.sql', name));
  await run(file('migrations/20261202175234_harden_shop_checkout_inputs.sql'));
  await run(staged('sale-idempotency.sql'));
  await run(staged('sale-client-cutover.sql'));
}

export function localDbConfig() {
  const port = Number(process.env.ISSUE59_LOCAL_POSTGRES_PORT ?? 5432);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  return { host:'127.0.0.1', port, user:'issue59_fixture', password:'local-fixture-only',
    database:'issue59_fixture', ssl:false, statement_timeout:6000, connectionTimeoutMillis:2500 };
}
