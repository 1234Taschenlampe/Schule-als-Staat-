-- Isolated candidate only. Do not copy to production migrations before approval.
begin;
create schema rv_bug;
revoke all on schema rv_bug from public, anon, authenticated, service_role;
create table rv_bug.report (
 id uuid primary key default pg_catalog.gen_random_uuid(),
 reporter_id uuid references public.profiles(id) on delete set null,
 title text not null, description text not null, area text not null, steps text not null,
 page_path text not null, app_version text not null, error_id uuid,
 status text not null default 'new' check (status in ('new','reviewing','confirmed','in_progress','resolved','rejected')),
 github_issue integer check (github_issue > 0),
 created_at timestamptz not null default pg_catalog.clock_timestamp(),
 updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index rv_bug_reporter_created_idx on rv_bug.report (reporter_id, created_at desc);
create index rv_bug_report_queue_idx on rv_bug.report (created_at desc, id desc);
create table rv_bug.history (
 id uuid primary key default pg_catalog.gen_random_uuid(),
 report_id uuid not null references rv_bug.report(id) on delete cascade,
 changed_by uuid references public.profiles(id) on delete set null,
 old_status text not null, new_status text not null,
 old_github_issue integer, new_github_issue integer,
 changed_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index rv_bug_history_report_idx on rv_bug.history(report_id, changed_at desc);
revoke all on all tables in schema rv_bug from public, anon, authenticated, service_role;
alter table rv_bug.report enable row level security;
alter table rv_bug.history enable row level security;

create function public.submit_bug_report(
 p_title text, p_description text, p_area text, p_steps text, p_page_path text, p_app_version text, p_error_id uuid default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
 actor uuid := auth.uid();
 t text; d text; s text; now_at timestamptz;
 quarter_count integer; day_count integer; added_id uuid;
begin
 if actor is null or not exists(select 1 from public.profiles p where p.id=actor) then
  raise exception 'Anmeldung erforderlich.' using errcode='42501';
 end if;
 if p_title is null or pg_catalog.octet_length(p_title)>480 or p_description is null or pg_catalog.octet_length(p_description)>12000
    or pg_catalog.octet_length(coalesce(p_steps,''))>8000 then
  raise exception 'Bitte prüfe Titel, Beschreibung und Schritte.' using errcode='22023';
 end if;
 t:=pg_catalog.btrim(p_title); d:=pg_catalog.btrim(p_description); s:=pg_catalog.btrim(coalesce(p_steps,''));
 if pg_catalog.char_length(t) not between 5 and 120 or pg_catalog.char_length(d) not between 10 and 3000
    or pg_catalog.char_length(s)>2000 or t !~ '[^[:space:]]' or t ~ '[[:cntrl:]]' or d !~ '[^[:space:]]'
    or p_area is null or p_area !~ '^[a-z][a-z0-9-]{0,39}$'
    or p_app_version is null or p_app_version !~ '^[A-Za-z0-9._+-]{1,64}$'
    or p_page_path is null or p_page_path not in ('/','/visa-vorort.html','/datenschutz.html','/nutzungsregeln.html',
       '/#home','/#start','/#apps','/#login','/#idcard','/#gallery','/#wallet','/#pay','/#payment','/#history',
       '/#register','/#shopmanage','/#shopmanagement','/#shops','/#events','/#profile','/#settings','/#roles','/#attendance',
       '/#admin','/#visa','/#bugreport','/#bugreports','/#rooms','/#map','/#votes','/#bulletin','/#blog','/#lost','/#jobs',
       '/#laws','/#parties','/#courts','/#workhours','/#cardshop','/#cardorders','/#admincredit','/#overlord',
       '/#applications','/#updates','/#myjob','/#itsupport') then
  raise exception 'Bitte prüfe die Eingaben.' using errcode='22023';
 end if;
 -- Shared limit also bounds free-tier storage when many accounts submit at once.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rv-bug-report-capacity',0));
 now_at:=pg_catalog.clock_timestamp();
 select count(*) filter (where r.created_at>now_at-interval '15 minutes'),count(*)
 into quarter_count,day_count from rv_bug.report r
 where r.reporter_id=actor and r.created_at>now_at-interval '24 hours';
 if quarter_count>=3 or day_count>=12 then
  raise exception 'Zu viele Meldungen. Bitte versuche es später erneut.' using errcode='PT429';
 end if;
 if exists (select 1 from rv_bug.report offset 2499 limit 1) then
  raise exception 'Das Meldeformular ist vorübergehend voll.' using errcode='PT503';
 end if;
 insert into rv_bug.report(reporter_id,title,description,area,steps,page_path,app_version,error_id,created_at,updated_at)
 values(actor,t,d,p_area,s,p_page_path,p_app_version,p_error_id,now_at,now_at) returning id into added_id;
 return added_id;
end
$$;

create function public.admin_list_bug_reports(
 p_limit integer default 30, p_before timestamptz default null, p_before_id uuid default null
) returns table (
 id uuid, title text, description text, area text, steps text, page_path text, app_version text,
 error_id uuid, status text, github_issue integer, created_at timestamptz, updated_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
 if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin') then
  raise exception 'Keine Verwaltungsberechtigung.' using errcode='42501';
 end if;
 if p_limit is null or p_limit not between 1 and 100 or (p_before is null)<>(p_before_id is null) then
  raise exception 'Ungültige Seitenauswahl.' using errcode='22023';
 end if;
 return query select r.id,r.title,r.description,r.area,r.steps,r.page_path,r.app_version,
  r.error_id,r.status,r.github_issue,r.created_at,r.updated_at from rv_bug.report r
  where p_before is null or (r.created_at,r.id)<(p_before,p_before_id)
  order by r.created_at desc,r.id desc limit p_limit;
end
$$;

create function public.admin_update_bug_report_status(
 p_report_id uuid, p_status text, p_github_issue integer default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
 actor uuid := auth.uid();
 old_status text; old_issue integer; next_issue integer;
begin
 if actor is null or not exists(select 1 from public.profiles p where p.id=actor and p.role='admin') then
  raise exception 'Keine Verwaltungsberechtigung.' using errcode='42501';
 end if;
 if p_report_id is null or p_status is null or p_status not in ('new','reviewing','confirmed','in_progress','resolved','rejected')
   or (p_github_issue is not null and (p_github_issue<1 or p_status not in ('confirmed','in_progress','resolved'))) then
  raise exception 'Ungültiger Status oder Ticketverweis.' using errcode='22023';
 end if;
 select r.status,r.github_issue into old_status,old_issue from rv_bug.report r where r.id=p_report_id for update;
 if not found then raise exception 'Meldung nicht gefunden.' using errcode='P0002'; end if;
 next_issue:=coalesce(p_github_issue,old_issue);
 if old_status=p_status and old_issue is not distinct from next_issue then return; end if;
 update rv_bug.report set status=p_status,github_issue=next_issue,updated_at=pg_catalog.clock_timestamp() where id=p_report_id;
 insert into rv_bug.history(report_id,changed_by,old_status,new_status,old_github_issue,new_github_issue)
 values(p_report_id,actor,old_status,p_status,old_issue,next_issue);
end
$$;

revoke all on function public.submit_bug_report(text,text,text,text,text,text,uuid),
 public.admin_list_bug_reports(integer,timestamptz,uuid), public.admin_update_bug_report_status(uuid,text,integer)
 from public, anon, authenticated, service_role;
grant execute on function public.submit_bug_report(text,text,text,text,text,text,uuid),
 public.admin_list_bug_reports(integer,timestamptz,uuid), public.admin_update_bug_report_status(uuid,text,integer)
 to authenticated;
commit;
