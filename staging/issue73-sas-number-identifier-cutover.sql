-- Production identifier cutover; requires private mapping already loaded. No personal records included.
CREATE OR REPLACE FUNCTION sas_private.school_public_identifier(p_user_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $function$
 SELECT coalesce((SELECT coalesce(r.sas_number,r.login_id) FROM public.school_roster_members r WHERE r.user_id=p_user_id),'Verwaltung')
 $function$;
 REVOKE ALL ON FUNCTION sas_private.school_public_identifier(uuid) FROM PUBLIC, anon, authenticated;
 CREATE OR REPLACE FUNCTION public.my_sas_number() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$ SELECT r.sas_number FROM public.school_roster_members r WHERE r.user_id=auth.uid() AND r.active $function$;
 REVOKE ALL ON FUNCTION public.my_sas_number() FROM PUBLIC, anon;
 GRANT EXECUTE ON FUNCTION public.my_sas_number() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_users()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid(); v_data jsonb;
begin
  if v_uid is null or not exists(select 1 from public.profiles where id=v_uid and role='admin') then
    raise exception 'Keine Administratorberechtigung.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'name',sas_private.school_public_identifier(p.id),'role',p.role,'vote_eligible',p.vote_eligible,
    'email',u.email
  ) order by sas_private.school_public_identifier(p.id)),'[]'::jsonb) into v_data
  from public.profiles p left join auth.users u on u.id=p.id;
  return v_data;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_user_ids()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or not exists(
  select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'
 ) then raise exception 'Keine Administratorberechtigung.'; end if;
 return (
  select coalesce(jsonb_agg(jsonb_build_object(
   'id',p.id,'login_id',coalesce(r.short_login_id,r.login_id,'Verwaltung'),'sas_number',r.sas_number,
   'role',p.role,'vote_eligible',p.vote_eligible
  ) order by r.short_login_id nulls last),'[]'::jsonb)
  from public.profiles p left join public.school_roster_members r on r.user_id=p.id
 );
end
$function$;

CREATE OR REPLACE FUNCTION public.attendance_session_roster(p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_data jsonb;
begin
 if not public.sas_can_check_attendance() then
   raise exception 'Nur berechtigte Anwesenheitskontrolleure dürfen Teilnehmerlisten sehen.';
 end if;
 if not exists(select 1 from public.attendance_sessions where id=p_session_id) then
   raise exception 'Anwesenheitsliste nicht gefunden.';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'display_name',sas_private.school_public_identifier(s.user_id),
   'login_id',sas_private.school_public_identifier(s.user_id),
   'class_label',s.class_label,
   'scanned_at',a.scanned_at
 ) order by a.scanned_at desc),'[]'::jsonb)
 into v_data from public.attendance_scans a
 join public.student_cards s on s.user_id=a.user_id
 where a.session_id=p_session_id;
 return v_data;
end;
$function$;

CREATE OR REPLACE FUNCTION public.attendance_session_roster_ids(p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or not public.sas_can_check_attendance() then
  raise exception 'Keine Berechtigung zur Anwesenheitskontrolle.';end if;
 if not exists(select 1 from public.attendance_sessions where id=p_session_id) then
  raise exception 'Anwesenheitsliste nicht gefunden.';end if;
 return (
  select coalesce(jsonb_agg(jsonb_build_object(
   'login_id',coalesce(r.sas_number,r.login_id),'scanned_at',a.scanned_at
  ) order by a.scanned_at desc),'[]'::jsonb)
  from public.attendance_scans a join public.school_roster_members r on r.user_id=a.user_id
  where a.session_id=p_session_id
 );
end $function$;

CREATE OR REPLACE FUNCTION public.scan_attendance_pass(p_code text, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_token text:=lower(btrim(coalesce(p_code,'')));v_uid uuid;v_login text;v_inserted boolean:=false;
begin
 if not public.sas_can_check_attendance() then raise exception 'Keine Berechtigung zur Anwesenheitskontrolle.'; end if;
 if not exists(select 1 from public.attendance_sessions s where s.id=p_session_id and s.closed_at is null and s.ends_at>now()) then
  raise exception 'Bitte eine geöffnete Anwesenheitsliste auswählen.';
 end if;
 if left(v_token,11)='sas-attend:' then v_token:=substr(v_token,12); end if;
 if v_token !~ '^[0-9a-f]{64}$' then raise exception 'Ungültiger Anwesenheits-QR-Code.'; end if;
 select c.user_id into v_uid from public.attendance_passes c
 where c.token_hash=extensions.digest(v_token,'sha256') and c.expires_at>now()
 for update;
 if v_uid is null then raise exception 'QR-Code ist abgelaufen oder bereits verwendet.'; end if;
 select coalesce(r.sas_number,r.login_id,'Bürgerkonto') into v_login from public.student_cards s
 join public.profiles p on p.id=s.user_id
 left join public.school_roster_members r on r.user_id=s.user_id
 where s.user_id=v_uid and (coalesce((select (not s.roster_enforced) from public.school_access_settings s where s.singleton),false) or p.school_verified_at is not null);
 if v_login is null then raise exception 'Das Mitglied hat keine gültige Teilnahmeberechtigung.'; end if;
 insert into public.attendance_scans(session_id,user_id,scanned_by)
 values(p_session_id,v_uid,auth.uid())
 on conflict(session_id,user_id) do nothing;
 v_inserted:=found;
 delete from public.attendance_passes where user_id=v_uid;
 return jsonb_build_object('ok',true,'already_present',not v_inserted,
  'login_id',v_login,'display_name',v_login);
end;
$function$;

CREATE OR REPLACE FUNCTION public.scan_printed_card_attendance(p_code text, p_session_id uuid, p_identity_checked boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_code text:=lower(btrim(coalesce(p_code,'')));v_uid uuid;v_present boolean;
begin
 if not public.sas_can_check_attendance() then raise exception 'Nicht zur Anwesenheitskontrolle berechtigt.';end if;
 if p_identity_checked is distinct from true then raise exception 'Bitte die Person vor Ort anhand der Karte prüfen.';end if;
 if not exists(select 1 from public.attendance_sessions s
  where s.id=p_session_id and s.closed_at is null and s.ends_at>now())
 then raise exception 'Keine geöffnete Anwesenheitsliste.';end if;
 if left(v_code,7)='sas-id:' then v_code:=substr(v_code,8);end if;
 select sc.user_id into v_uid from public.student_card_codes sc
 join public.school_roster_members r on r.user_id=sc.user_id and r.active
 where sc.code=v_code or sc.short_code=v_code;
 if v_uid is null then raise exception 'Ausweis nicht gefunden.';end if;
 insert into public.attendance_scans(session_id,user_id,scanned_by)
 values(p_session_id,v_uid,auth.uid()) on conflict(session_id,user_id) do nothing;
 v_present:=found;
 return jsonb_build_object('ok',true,'already_present',not v_present,
 'login_id',sas_private.school_public_identifier(v_uid),'display_name',sas_private.school_public_identifier(v_uid));
end;
$function$;

CREATE OR REPLACE FUNCTION public.scan_attendance_pass_ids(p_code text,p_session_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$ BEGIN RETURN public.scan_attendance_pass(p_code,p_session_id) - 'display_name' - 'class_label'; END; $function$;

CREATE OR REPLACE FUNCTION public.scan_printed_card_attendance_ids(p_code text,p_session_id uuid,p_identity_checked boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$ BEGIN RETURN public.scan_printed_card_attendance(p_code,p_session_id,p_identity_checked) - 'display_name' - 'class_label'; END; $function$;

CREATE OR REPLACE FUNCTION public.school_role_find_by_login_id(p_query text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid:=auth.uid();
  phrase text:=upper(btrim(coalesce(p_query,'')));
  is_admin boolean;
  current_time timestamptz:=clock_timestamp();
  current_burst integer;
  current_daily integer;
begin
  if uid is null or not public.sas_can_manage_school() then
    raise exception 'Keine Rollenverwaltungsberechtigung.';end if;
  if phrase !~ '^([0-9]{5}|SAS-[0-9]{6}|SAS-[A-Z2-9]{10})$' then
    raise exception 'Bitte die fünfstellige SAS-Nummer oder vollständige Bürgerkennung eingeben.';end if;
  select exists(select 1 from public.profiles p where p.id=uid and p.role='admin') into is_admin;
  if not is_admin then
    insert into sas_private.directory_search_budget as budget
      (user_id,burst_started_at,burst_count,day_started_at,day_count)
    values(uid,current_time,1,current_time,1)
    on conflict (user_id) do update set
      burst_started_at=case when budget.burst_started_at<=current_time-interval '10 minutes'
        then current_time else budget.burst_started_at end,
      burst_count=case when budget.burst_started_at<=current_time-interval '10 minutes'
        then 1 else budget.burst_count+1 end,
      day_started_at=case when budget.day_started_at<=current_time-interval '24 hours'
        then current_time else budget.day_started_at end,
      day_count=case when budget.day_started_at<=current_time-interval '24 hours'
        then 1 else budget.day_count+1 end
    returning burst_count,day_count into current_burst,current_daily;
    if current_burst>20 or current_daily>60 then
      raise exception 'Suchlimit erreicht. Bitte später erneut versuchen.';end if;
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'login_id',coalesce(r.sas_number,r.login_id),
      'system_role',p.role,'verified',p.school_verified_at is not null,
      'jobs',coalesce((select jsonb_agg(a.role_slug order by a.role_slug)
        from public.school_role_assignments a where a.user_id=p.id),'[]'::jsonb)
    )),'[]'::jsonb)
    from public.school_roster_members r join public.profiles p on p.id=r.user_id
    where r.active and (r.sas_number=phrase or r.login_id=phrase or r.short_login_id=phrase)
  );
end
$function$;

CREATE OR REPLACE FUNCTION public.my_secure_school_name()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=auth.uid();
begin
 if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
 return sas_private.school_public_identifier(v_uid);
end $function$;

CREATE OR REPLACE FUNCTION public.confirm_school_verification_qr(p_code text, p_identity_checked boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_token text := lower(btrim(coalesce(p_code,'')));
 v_hash bytea;
 v_uid uuid;
 v_name text;
begin
 if not public.sas_can_manage_school() then
   raise exception 'Keine Schulverifizierungsberechtigung.';
 end if;
 if p_identity_checked is distinct from true then
   raise exception 'Bitte die Identität vor Ort mit den Schulunterlagen abgleichen.';
 end if;
 if left(v_token,11)='sas-verify:' then v_token:=substr(v_token,12); end if;
 if v_token !~ '^[0-9a-f]{64}$' then raise exception 'Ungültiger QR-Code.'; end if;
 v_hash:=extensions.digest(v_token,'sha256');
 select c.user_id into v_uid from public.school_verification_challenges c
 where c.token_hash=v_hash and c.expires_at>now() for update;
 if v_uid is null then raise exception 'QR-Code ist abgelaufen, ersetzt oder bereits verbraucht.'; end if;
 update public.profiles p set school_verified_at=now(),school_verified_by=(select auth.uid())
 where p.id=v_uid and p.school_verified_at is null
 returning sas_private.school_public_identifier(p.id) into v_name;
 if v_name is null then raise exception 'Dieses Konto ist bereits verifiziert.'; end if;
 delete from public.school_verification_challenges where user_id=v_uid;
 -- Do NOT modify admin/cashier roles, wallet money, or voting rights.
 return jsonb_build_object('verified',true,'display_name',v_name,'user_id',v_uid);
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_school_verification_qr(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_token text := lower(btrim(coalesce(p_code,'')));
 v_hash bytea;
 v_name text;
 v_email text;
 v_class text;
 v_id uuid;
 v_time timestamptz;
begin
 if not public.sas_can_manage_school() then
   raise exception 'Nur autorisierte Schuladministratoren dürfen Codes prüfen.';
 end if;
 if left(v_token,11)='sas-verify:' then v_token:=substr(v_token,12); end if;
 if v_token !~ '^[0-9a-f]{64}$' then raise exception 'Kein gültiger Schul-QR-Code.'; end if;
 v_hash:=extensions.digest(v_token,'sha256');
 select p.id,sas_private.school_public_identifier(p.id),u.email,coalesce(s.class_label,''),p.school_verified_at
 into v_id,v_name,v_email,v_class,v_time
 from public.school_verification_challenges c
 join public.profiles p on p.id=c.user_id
 join auth.users u on u.id=p.id
 left join public.student_cards s on s.user_id=p.id
 where c.token_hash=v_hash and c.expires_at>now();
 if v_id is null then raise exception 'QR-Code ist abgelaufen, ersetzt oder ungültig.'; end if;
 if v_time is not null then raise exception 'Konto wurde bereits schulisch verifiziert.'; end if;
 return jsonb_build_object('user_id',v_id,'display_name',v_name,'email',v_email,'class_label',v_class);
end;
$function$;

CREATE OR REPLACE FUNCTION sas_private.protect_roster_names() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$ BEGIN
 IF coalesce(btrim(new.family_name),'') NOT IN ('','-') THEN RAISE EXCEPTION 'Keine Klarnamen im Schulportal zulässig.'; END IF;
 IF coalesce(btrim(new.given_name),'')<>'' AND new.given_name IS DISTINCT FROM new.login_id THEN
  IF TG_OP='UPDATE' THEN
   IF new.given_name IS DISTINCT FROM old.login_id THEN RAISE EXCEPTION 'Keine Klarnamen im Schulportal zulässig.'; END IF;
  ELSE RAISE EXCEPTION 'Keine Klarnamen im Schulportal zulässig.'; END IF;
 END IF;
 new.given_name:=new.login_id;new.family_name:='-';RETURN new;
 END; $function$;

CREATE OR REPLACE FUNCTION public.lookup_student_card(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_code text:=lower(btrim(coalesce(p_code,'')));v_result jsonb;
begin
 if not public.work_is_checker() then raise exception 'Keine Berechtigung zur Ausweisprüfung.';end if;
 if left(v_code,7)='sas-id:' then v_code:=substr(v_code,8);end if;
 select jsonb_build_object('login_id',coalesce(r.short_login_id,r.login_id,'Bürgerkonto'),
 'sas_number',r.sas_number,'school_verified',p.school_verified_at is not null,'user_id',p.id)
 into v_result from public.student_card_codes sc
 join public.profiles p on p.id=sc.user_id
 left join public.school_roster_members r on r.user_id=p.id
 where sc.code=v_code or sc.short_code=v_code;
 if v_result is null then raise exception 'Ausweis nicht gefunden.';end if;
 return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_lookup_credit_card_ids(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb; v_login text;
begin
 v:=public.admin_lookup_credit_card(p_code);
 select coalesce(r.short_login_id,r.login_id) into v_login
  from public.school_roster_members r
  where r.user_id=(v->>'user_id')::uuid and r.active;
 if v_login is null then raise exception 'Bürgerkennung nicht gefunden.';end if;
 return (v - 'display_name' - 'class_label')||jsonb_build_object('login_id',v_login,'sas_number',(select r.sas_number from public.school_roster_members r where r.user_id=(v->>'user_id')::uuid));
end $function$;

CREATE OR REPLACE FUNCTION public.admin_printed_card_data_ids(p_login_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb; real_id text; short_id text;
begin
 if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then
  raise exception 'Keine Administratorberechtigung.';end if;
 select r.login_id, coalesce(r.short_login_id,r.login_id) into real_id,short_id
 from public.school_roster_members r where r.active
 and (r.login_id=upper(btrim(p_login_id)) or r.short_login_id=upper(btrim(p_login_id)) or r.sas_number=btrim(p_login_id))
 limit 1;
 if real_id is null then raise exception 'Kennung nicht gefunden.';end if;
 v:=public.admin_printed_card_data(real_id);
 return (v - 'name' - 'class_label')||jsonb_build_object('login_id',short_id,'sas_number',(select r.sas_number from public.school_roster_members r where r.login_id=real_id));
end $function$;

CREATE OR REPLACE FUNCTION public.admin_printed_card_orders_ids()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then
  raise exception 'Keine Administratorberechtigung.';end if;
 return (
   select coalesce(jsonb_agg(jsonb_build_object(
      'login_id',coalesce(r.short_login_id,r.login_id),'sas_number',r.sas_number,
      'status',o.status,'created_at',o.created_at,'updated_at',o.updated_at
   ) order by o.created_at desc),'[]'::jsonb)
   from (select * from public.printed_card_orders order by created_at desc limit 100) o
   join public.school_roster_members r on r.user_id=o.user_id
 );
end $function$;

CREATE OR REPLACE FUNCTION public.my_printed_card_data_ids()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb; alias_id text;
begin
 v:=public.my_printed_card_data();
 alias_id:=public.my_short_login_id();
 return (v - 'name' - 'class_label')||jsonb_build_object('login_id',alias_id,'sas_number',(select r.sas_number from public.school_roster_members r where r.user_id=auth.uid() and r.active));
end $function$;

CREATE OR REPLACE FUNCTION public.school_role_find_students(p_query text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$ DECLARE v jsonb; BEGIN v:=public.school_role_find_by_login_id(p_query); RETURN (SELECT coalesce(jsonb_agg(x || jsonb_build_object('name',x->>'login_id','email',null::text)),'[]'::jsonb) FROM jsonb_array_elements(v) x); END; $function$;

DO $test$
DECLARE a uuid; t uuid; expected text; actual jsonb; sid uuid:=gen_random_uuid(); staff_id uuid; staff_expected text;
BEGIN
 IF (SELECT count(*) FROM public.school_roster_members)<>991 OR (SELECT count(sas_number) FROM public.school_roster_members)<>905 THEN RAISE EXCEPTION 'SAS import incomplete'; END IF;
 IF EXISTS (SELECT 1 FROM public.school_roster_members r WHERE r.given_name IS DISTINCT FROM r.login_id OR r.family_name IS DISTINCT FROM '-') THEN RAISE EXCEPTION 'Unexpected roster alias'; END IF;
 IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosrc ILIKE '%decrypt_school_name%') THEN RAISE EXCEPTION 'Legacy decrypt caller remains'; END IF;
 SELECT id INTO a FROM public.profiles WHERE role='admin' LIMIT 1;
 SELECT user_id,sas_number INTO t,expected FROM public.school_roster_members WHERE active AND sas_number LIKE '0%' ORDER BY sas_number LIMIT 1;
 SELECT user_id,login_id INTO staff_id,staff_expected FROM public.school_roster_members WHERE active AND sas_number IS NULL LIMIT 1;
 IF a IS NULL OR t IS NULL OR staff_id IS NULL THEN RAISE EXCEPTION 'Regression test identity unavailable'; END IF;
 IF sas_private.school_public_identifier(t) IS DISTINCT FROM expected OR sas_private.school_public_identifier(staff_id) IS DISTINCT FROM staff_expected THEN RAISE EXCEPTION 'Identifier mismatch'; END IF;
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated')::text,true);
 actual:=public.school_role_find_by_login_id(expected);
 IF jsonb_array_length(actual)<>1 OR actual->0->>'id' IS DISTINCT FROM t::text OR actual->0->>'login_id' IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Role search regression'; END IF;
 actual:=public.school_role_find_students(expected);
 IF jsonb_array_length(actual)<>1 OR actual->0->>'name' IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Legacy role search regression'; END IF;
 actual:=public.admin_list_user_ids();
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(actual) x WHERE x->>'id'=t::text AND x->>'sas_number'=expected) THEN RAISE EXCEPTION 'Admin list regression'; END IF;
 BEGIN
  INSERT INTO public.attendance_sessions(id,title,opened_by,ends_at) VALUES(sid,'SAS migration rollback test',a,now()+interval '10 minutes');
  INSERT INTO public.attendance_scans(session_id,user_id,scanned_by) VALUES(sid,t,a);
  actual:=public.attendance_session_roster_ids(sid);
  IF jsonb_array_length(actual)<>1 OR actual->0->>'login_id' IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Attendance roster regression'; END IF;
  actual:=public.attendance_session_roster(sid);
  IF jsonb_array_length(actual)<>1 OR actual->0->>'display_name' IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Legacy attendance regression'; END IF;
  RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='Rollback synthetic attendance test';
 EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
 END;
 IF EXISTS(SELECT 1 FROM public.attendance_sessions WHERE id=sid) THEN RAISE EXCEPTION 'Test rollback failed'; END IF;
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM set_config('request.jwt.claims','{}',true);
 BEGIN
  PERFORM public.school_role_find_by_login_id(expected);
  RAISE EXCEPTION 'Unauthorized role lookup was allowed';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Keine Rollenverwaltungsberechtigung.%' THEN RAISE; END IF;
 END;
END $test$;
