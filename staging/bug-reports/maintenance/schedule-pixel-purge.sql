-- Opt-in candidate, never in the normal migration or Worker build.
-- Run only after separately approved database release, as the owner of the narrow purge routine.
begin;
do $setup$
declare job_label constant text := 'roth-vegas-bug-pixels-expiry-v1';
  cadence constant text := '23 * * * *';
  job_sql constant text := 'select rv_bug.purge_report_pixels()';
  purge_owner name;
begin
  if not exists (select 1 from pg_catalog.pg_extension where extname='pg_cron')
    or pg_catalog.to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'Bildbereinigung nicht eingeplant: pg_cron fehlt.';
  end if;
  select pg_catalog.pg_get_userbyid(p.proowner) into purge_owner
    from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure('rv_bug.purge_report_pixels()');
  if purge_owner is null or purge_owner<>current_user then
    raise exception 'Bildbereinigung nur durch den Eigentümer der Wartungsfunktion einrichten.' using errcode='42501';
  end if;
  if exists (select 1 from cron.job where jobname=job_label and username=current_user
       and (command is distinct from job_sql or schedule is distinct from cadence or database is distinct from current_database())) then
    raise exception 'Jobname bereits anders belegt. Bestehenden Job nicht überschrieben.';
  end if;
  perform cron.schedule(job_label,cadence,job_sql);
end
$setup$;
commit;
