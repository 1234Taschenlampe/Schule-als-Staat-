-- Preserve existing contracts. Stop on concurrent changes to the report functions.
do $preflight$
begin
 if (select md5(prosrc) from pg_proc where proname='admin_list_bug_reports' and pronamespace='public'::regnamespace) is distinct from '5d811a919f13f3b22969cb6df47d1380' then raise exception 'Report API changed'; end if;
 if (select md5(prosrc) from pg_proc where proname='admin_update_bug_report_status' and pronamespace='public'::regnamespace) is distinct from '4db2f6e01f62b68e89016c02419a090f' then raise exception 'Report API changed'; end if;
end
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_list_bug_reports(p_limit integer DEFAULT 30, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, title text, description text, area text, steps text, page_path text, app_version text, error_id uuid, status text, github_issue integer, created_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin')
    or (coalesce(auth.jwt()->>'aal','') <> 'aal2' and exists(
        select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified'
    )) then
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_bug_report_status(p_report_id uuid, p_status text, p_github_issue integer DEFAULT NULL::integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor uuid := auth.uid();
 old_status text; old_issue integer; next_issue integer;
begin
 if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin')
    or (coalesce(auth.jwt()->>'aal','') <> 'aal2' and exists(
        select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified'
    )) then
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
$function$;

create function public.admin_bug_report_history(p_report_id uuid)
returns table(changed_at timestamptz, old_status text, new_status text, new_github_issue integer)
language plpgsql stable security definer set search_path = ''
as $history$
begin
 if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin')
    or (coalesce(auth.jwt()->>'aal','') <> 'aal2' and exists(
        select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified'
    )) then
  raise exception 'Keine Verwaltungsberechtigung.' using errcode='42501';
 end if;
 return query select h.changed_at,h.old_status,h.new_status,h.new_github_issue
 from rv_bug.history h where h.report_id=p_report_id order by h.changed_at desc,h.id desc limit 101;
end
$history$;
revoke all on function public.admin_bug_report_history(uuid) from public,anon,authenticated;
grant execute on function public.admin_bug_report_history(uuid) to authenticated;
notify pgrst,'reload schema';
do $verify$
declare fn regprocedure;
begin
 foreach fn in array array['public.admin_list_bug_reports(integer,timestamptz,uuid)'::regprocedure,'public.admin_update_bug_report_status(uuid,text,integer)'::regprocedure,'public.admin_bug_report_history(uuid)'::regprocedure] loop
   if has_function_privilege('anon',fn,'EXECUTE') or not has_function_privilege('authenticated',fn,'EXECUTE') then raise exception 'Unexpected report privileges'; end if;
 end loop;
 if auth.uid() is not null then raise exception 'Unexpected user context'; end if;
 begin
   perform 1 from public.admin_bug_report_history(null);
   raise exception 'Expected history denial';
 exception when insufficient_privilege then
   if sqlerrm <> 'Keine Verwaltungsberechtigung.' then raise; end if;
 end;
 begin
   perform 1 from public.admin_list_bug_reports(1,null,null);
   raise exception 'Expected list denial';
 exception when insufficient_privilege then
   if sqlerrm <> 'Keine Verwaltungsberechtigung.' then raise; end if;
 end;
 begin
   perform public.admin_update_bug_report_status(null,null,null);
   raise exception 'Expected status denial';
 exception when insufficient_privilege then
   if sqlerrm <> 'Keine Verwaltungsberechtigung.' then raise; end if;
 end;
end
$verify$;
