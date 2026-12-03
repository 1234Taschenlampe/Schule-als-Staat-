import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {PGlite} from "@electric-sql/pglite";

function read(name) {
  return readFileSync(new URL("../staging/bug-reports/" + name, import.meta.url), "utf8");
}

test("screenshot maintenance registers one narrow schedule and purges only expired pixels", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
      create table public.profiles(id uuid primary key, role text not null);`);
    await db.exec(read("sql/001_bug_reports.sql"));
    await db.exec(read("sql/002_report_pixels.sql"));
    const schedule=read("maintenance/schedule-pixel-purge.sql");
    await assert.rejects(db.exec(schedule), /pg_cron fehlt/);
    await db.exec("rollback");
    // Simulate pg_cron catalog and registration only; the captured job command is executed by PostgreSQL below.
    await db.exec(`create schema cron;
      create table cron.job(jobname text, schedule text, command text, username text, database text,
        unique(jobname, username));
      create function cron.schedule(a text,b text,c text) returns bigint language sql as
        $$insert into cron.job values(a,b,c,current_user,current_database())
        on conflict(jobname,username) do update set schedule=excluded.schedule,command=excluded.command
        returning 1::bigint$$;`);
    const testOnlySchedule=schedule.replace("if not exists (select 1 from pg_catalog.pg_extension where extname='pg_cron')\n    or pg_catalog.to_regprocedure",
      "if pg_catalog.to_regprocedure");
    assert.notEqual(testOnlySchedule,schedule);
    await db.exec(testOnlySchedule);
    await db.exec(testOnlySchedule);
    const jobs=await db.query("select jobname,schedule,command from cron.job");
    assert.deepEqual(jobs.rows,[{jobname:"roth-vegas-bug-pixels-expiry-v1",schedule:"23 * * * *",
      command:"select rv_bug.purge_report_pixels()"}]);
    await db.exec(`insert into rv_bug.report(title,description,area,steps,page_path,app_version)
      values('fresh','','idcard','','/','fixture'),('expired','','idcard','','/','fixture');
      insert into rv_bug.report_pixels(report_id,width,height,rgb,expires_at)
      select id,1,1,decode('/wAA','base64'),now() +
       case title when 'fresh' then interval '1 minute' else interval '-1 minute' end from rv_bug.report;`);
    const purged=await db.query(jobs.rows[0].command);
    assert.equal(Number(purged.rows[0].purge_report_pixels),1);
    const contents=await db.query("select title from rv_bug.report join rv_bug.report_pixels on report_id=id");
    assert.deepEqual(contents.rows,[{title:"fresh"}]);
    assert.equal((await db.query("select count(*)::int count from rv_bug.report")).rows[0].count,2);
    await db.exec("update cron.job set command='select 1'");
    await assert.rejects(db.exec(testOnlySchedule), /Jobname bereits anders belegt/);
    await db.exec("rollback");
    assert.equal((await db.query("select command from cron.job")).rows[0].command,"select 1");
  } finally { await db.close(); }
});
