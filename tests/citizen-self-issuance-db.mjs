import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Uses the same pinned local test engine as shop-checkout-db.mjs.
const migration = readFileSync(new URL('../supabase/migrations/20261202202838_restrict_citizen_self_issuance.sql', import.meta.url), 'utf8');
const definitions = migration.match(/CREATE OR REPLACE FUNCTION public\.[\s\S]+?\$function\$;/g);
const oldGuard = / if exists\(select 1 from public\.profiles p where p\.id=(v_uid|auth\.uid\(\)) and p\.role='admin'\) then\n  raise exception 'Diese Funktion ist nur für Bürgerkonten\.' using errcode = '42501';\n end if;\n/g;
const actor = id => '00000000-0000-4000-8000-00000000000' + id;

test('citizen self-service denies profile admins without removing existing user checks or staff paths', async () => {
  const db = new PGlite();
  try {
    assert.equal(definitions.length, 5);
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema extensions;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create function extensions.gen_random_bytes(integer) returns bytea language sql as
        $$ select decode(repeat('ab',$1),'hex') $$;
      create function extensions.digest(text,text) returns bytea language sql as
        $$ select sha256(convert_to($1,'UTF8')) $$;
      create table auth.users(id uuid primary key, raw_app_meta_data jsonb);
      create table public.profiles(id uuid primary key, role text, school_verified_at timestamptz);
      create table public.school_access_settings(singleton bool, roster_enforced bool);
      create table public.school_roster_members(user_id uuid, active bool, login_id text, short_login_id text);
      create table public.student_cards(user_id uuid, design text);
      create table public.student_card_codes(user_id uuid primary key, short_code text default 'test-card');
      create table public.printed_card_orders(user_id uuid primary key, status text default 'vorgemerkt', updated_at timestamptz);
      create table public.attendance_passes(user_id uuid primary key, token_hash bytea, issued_at timestamptz, expires_at timestamptz);
      create function public.lookup_student_card(text) returns jsonb language sql as $$ select '{"staff_path":"unchanged"}'::jsonb $$;
      insert into public.profiles values ('${actor(1)}','admin',now()), ('${actor(2)}','member',now()), ('${actor(3)}','member',null);
      insert into public.school_access_settings values (true,true);
      insert into public.school_roster_members values
        ('${actor(1)}',true,'ADMIN-TEST',null), ('${actor(2)}',true,'TEST-MEMBER','M-2'), ('${actor(3)}',true,'TEST-NEW',null);
      insert into auth.users values ('${actor(1)}','{}'), ('${actor(2)}','{}'), ('${actor(3)}','{"sas_initial_password":"true"}');
    `);
    const signatures = definitions.map(d => d.match(/public\.[a-z_]+\(\)/)[0]);
    for (const [i, definition] of definitions.entries()) {
      // Removing exactly the new role check reconstructs the reviewed baseline.
      const baseline = definition.replace(oldGuard, '');
      assert.notEqual(baseline, definition);
      await db.exec(baseline);
      await db.exec(`revoke execute on function ${signatures[i]} from public, anon; grant execute on function ${signatures[i]} to authenticated`);
    }
    await db.exec(migration);
    await db.exec(migration); // Already-restricted definitions also pass preflight.
    const actorAs = id => db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor(id)]);
    await db.exec('set role anon');
    for (const signature of signatures) await assert.rejects(db.exec('select ' + signature), { code: '42501' });
    await db.exec('set role authenticated');
    await actorAs(1);
    // Even an admin that is verified and active in the roster uses staff tools.
    for (const signature of signatures) await assert.rejects(db.exec('select ' + signature), { code: '42501' });
    assert.deepEqual((await db.query("select public.lookup_student_card('test-card') as result")).rows,
      [{ result: { staff_path: 'unchanged' } }]);
    await actorAs(2);
    assert.deepEqual((await db.query('select public.my_student_card_code() as result')).rows, [{ result: 'SAS-ID:test-card' }]);
    assert.match((await db.query('select public.create_attendance_pass() as result')).rows[0].result, /^SAS-ATTEND:/);
    assert.deepEqual((await db.query("select public.my_printed_card_data()->>'login_id' as result")).rows, [{ result: 'M-2' }]);
    assert.deepEqual((await db.query("select public.request_printed_card()->>'status' as result")).rows, [{ result: 'vorgemerkt' }]);
    assert.deepEqual((await db.query("select public.cancel_printed_card() as result")).rows, [{ result: true }]);
    await actorAs(3);
    await assert.rejects(db.exec('select public.create_attendance_pass()'), /noch keine Berechtigung/);
    await assert.rejects(db.exec('select public.request_printed_card()'), /Startpasswort/);
    await assert.rejects(db.exec('select public.my_printed_card_data()'), /Startpasswort/);
  } finally {
    await db.close();
  }
});
