import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {PGlite} from "@electric-sql/pglite";

const member = "00000000-0000-4000-8000-000000000001";
const admin = "00000000-0000-4000-8000-000000000002";
const ddl = name => readFileSync(new URL("../staging/bug-reports/sql/" + name, import.meta.url), "utf8");

async function role(db, name, actor = "") {
  assert.ok(["anon", "authenticated", "service_role"].includes(name));
  await db.exec("reset role; set role " + name);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
}

const read = (db, id) => db.query("select * from public.admin_get_bug_report_pixels($1)", [id]).then(r => r.rows);
const list = db => db.query("select id, status, github_issue from public.admin_list_bug_reports()").then(r => r.rows);
const sha256 = value => createHash("sha256").update(value).digest("hex");

test("an isolated snapshot restores records, audit history, access rules and image expiry", async () => {
  const primary = await PGlite.create();
  let restored;
  try {
    await primary.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table public.profiles(id uuid primary key, role text not null);
      insert into public.profiles values ('${member}','member'),('${admin}','admin');`);
    await primary.exec(ddl("001_bug_reports.sql"));
    await primary.exec(ddl("002_report_pixels.sql"));

    const submit = async title => (await primary.query(
      "select public.submit_bug_report_with_pixels($1,$2,'idcard','','/#idcard','fixture',null,1,1,'/wAA') id",
      [title, "Eine synthetische Fehlermeldung."])).rows[0].id;

    await role(primary, "authenticated", member);
    const fresh = await submit("Aktueller Screenshot");
    const expired = await submit("Abgelaufener Screenshot");
    await role(primary, "authenticated", admin);
    await primary.query("select public.admin_update_bug_report_status($1,'confirmed',42)", [fresh]);
    await primary.exec("reset role");
    await primary.query("update rv_bug.report_pixels set expires_at=now()-interval '1 minute' where report_id=$1", [expired]);
    const archive = await primary.dumpDataDir("gzip");
    const savedBytes = Buffer.from(await archive.arrayBuffer());
    const checksum = sha256(savedBytes);
    assert.ok(savedBytes.length > 1024);

    await role(primary, "authenticated", admin);
    await primary.query("select public.admin_update_bug_report_status($1,'resolved')", [fresh]);
    assert.equal((await list(primary)).find(r => r.id === fresh).status, "resolved");
    assert.equal(sha256(savedBytes), checksum);

    restored = await PGlite.create({loadDataDir: new Blob([savedBytes], {type: "application/gzip"})});
    for (const [name, actor] of [["anon", ""], ["authenticated", member], ["service_role", admin]]) {
      await role(restored, name, actor);
      await assert.rejects(read(restored, fresh), {code: "42501"});
      await assert.rejects(list(restored), {code: "42501"});
    }
    await role(restored, "authenticated", admin);
    await assert.rejects(restored.query("select * from rv_bug.report_pixels"), {code: "42501"});
    const rows = await list(restored);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.find(r => r.id === fresh), {id: fresh, status: "confirmed", github_issue: 42});
    assert.deepEqual(await read(restored, fresh), [{width: 1, height: 1, rgb: "/wAA"}]);
    assert.deepEqual(await read(restored, expired), []);

    await restored.exec("reset role");
    const history = await restored.query("select new_status, changed_by from rv_bug.history where report_id=$1", [fresh]);
    assert.deepEqual(history.rows, [{new_status: "confirmed", changed_by: admin}]);
    const purge = await restored.query("select rv_bug.purge_report_pixels()::int removed");
    assert.equal(purge.rows[0].removed, 1);
    assert.equal((await restored.query("select count(*)::int n from rv_bug.report")).rows[0].n, 2);
  } finally {
    await restored?.close();
    await primary.close();
  }
});
