import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const audit = readFileSync(new URL("../staging/issue73-name-dependencies.sql", import.meta.url), "utf8");
const purge = readFileSync(new URL("../staging/issue73-purge-school-name-records.sql", import.meta.url), "utf8");

test("school name audit and purge gates on fictional records", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA sas_private;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id integer PRIMARY KEY, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
      CREATE TABLE public.school_roster_members (user_id integer PRIMARY KEY, active boolean);
      CREATE TABLE sas_private.school_names_encrypted (user_id integer PRIMARY KEY, name_cipher bytea);
      CREATE TABLE public.wallets (user_id integer PRIMARY KEY, balance integer);
      INSERT INTO auth.users SELECT id, '{}', '{}' FROM generate_series(1, 991) id;
      INSERT INTO public.school_roster_members SELECT id, true FROM auth.users;
      INSERT INTO sas_private.school_names_encrypted SELECT id, decode('abcd', 'hex') FROM auth.users;
      INSERT INTO public.wallets SELECT id, 100 FROM auth.users;
    `);
    const count = async (table) => Number((await db.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count);
    const storage = "sas_private.school_names_encrypted";
    await db.exec(audit);
    assert.equal(await count(storage), 991);
    async function blocked(reason) {
      await assert.rejects(db.exec(purge), reason);
      await db.exec("ROLLBACK");
      assert.equal(await count(storage), 991);
    }
    await blocked(/local import evidence and separate deletion approval/);
    await db.exec("SET issue73.local_import_verified = 'yes'");
    await blocked(/local import evidence and separate deletion approval/);
    await db.exec("SET issue73.purge_approved = 'yes'");
    await db.exec(`CREATE FUNCTION public.unmigrated() RETURNS bigint LANGUAGE sql
      AS 'SELECT count(*) FROM sas_private.school_names_encrypted'`);
    await blocked(/remaining name-storage dependencies/);
    await db.exec("DROP FUNCTION public.unmigrated()");
    await db.exec("UPDATE public.school_roster_members SET active = false WHERE user_id = 1");
    await blocked(/unexpected data shape/);
    await db.exec("UPDATE public.school_roster_members SET active = true WHERE user_id = 1");
    await db.exec(purge);
    assert.equal(await count(storage), 0);
    assert.equal(await count("public.school_roster_members"), 991);
    assert.equal(await count("auth.users"), 991);
    assert.equal(await count("public.wallets"), 991);
  } finally {
    await db.close();
  }
});
