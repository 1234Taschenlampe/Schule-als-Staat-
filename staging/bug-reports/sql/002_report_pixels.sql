-- Private screenshot candidate only. No production migration.
begin;
create table rv_bug.report_pixels (
 report_id uuid primary key references rv_bug.report(id) on delete cascade,
 width integer not null check (width between 1 and 480),
 height integer not null check (height between 1 and 480),
 rgb bytea not null check (pg_catalog.octet_length(rgb)=width*height*3),
 expires_at timestamptz not null default (pg_catalog.clock_timestamp()+interval '7 days')
);
revoke all on rv_bug.report_pixels from public, anon, authenticated, service_role;
alter table rv_bug.report_pixels enable row level security;

create function rv_bug.purge_report_pixels() returns bigint
language sql set search_path = '' as $$
 with removed as (
  delete from rv_bug.report_pixels where expires_at <= pg_catalog.clock_timestamp()
  returning 1
 )
 select pg_catalog.count(*) from removed;
$$;
revoke all on function rv_bug.purge_report_pixels() from public, anon, authenticated, service_role;

create function public.submit_bug_report_with_pixels(
 p_title text, p_description text, p_area text, p_steps text, p_page_path text, p_app_version text,
 p_error_id uuid, p_width integer, p_height integer, p_rgb text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare report uuid; pixels bytea;
begin
 -- Reuses the existing account check, validation, per-account quota and shared lock.
 -- If any subsequent check fails, the whole submission is rolled back.
 report:=public.submit_bug_report(p_title,p_description,p_area,p_steps,p_page_path,p_app_version,p_error_id);
 if p_width is null or p_width not between 1 and 480 or p_height is null or p_height not between 1 and 480
   or p_rgb is null then
  raise exception 'Ungültiger Screenshot.' using errcode='22023';
 end if;
 -- RGB is 3 bytes per pixel, so its base64 representation needs no padding.
 if pg_catalog.octet_length(p_rgb)<>p_width*p_height*4 or p_rgb ~ '[^A-Za-z0-9+/]' then
  raise exception 'Ungültiger Screenshot.' using errcode='22023';
 end if;
 perform rv_bug.purge_report_pixels();
 if exists(select 1 from rv_bug.report_pixels offset 39 limit 1) then
  raise exception 'Screenshots sind vorübergehend voll.' using errcode='PT503';
 end if;
 pixels:=pg_catalog.decode(p_rgb,'base64');
 insert into rv_bug.report_pixels(report_id,width,height,rgb) values(report,p_width,p_height,pixels);
 return report;
end
$$;

create function public.admin_get_bug_report_pixels(p_report_id uuid)
returns table (width integer,height integer,rgb text)
language plpgsql stable security definer set search_path = '' as $$
begin
 if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin') then
  raise exception 'Keine Verwaltungsberechtigung.' using errcode='42501';
 end if;
 return query select a.width,a.height,pg_catalog.replace(pg_catalog.encode(a.rgb,'base64'),pg_catalog.chr(10),'')
 from rv_bug.report_pixels a where a.report_id=p_report_id and a.expires_at>pg_catalog.statement_timestamp();
end
$$;

revoke all on function public.submit_bug_report_with_pixels(text,text,text,text,text,text,uuid,integer,integer,text),
 public.admin_get_bug_report_pixels(uuid) from public, anon, authenticated, service_role;
grant execute on function public.submit_bug_report_with_pixels(text,text,text,text,text,text,uuid,integer,integer,text),
 public.admin_get_bug_report_pixels(uuid) to authenticated;
commit;
