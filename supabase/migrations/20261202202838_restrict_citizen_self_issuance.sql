-- Only citizen self-service changes. Staff lookup/verification and previously
-- issued credentials are unaffected. Preserve function ownership and grants.
begin;

do $preflight$
declare
  expected record;
  body_hash text;
begin
  for expected in
    select * from (values
      ('public.cancel_printed_card()', '8cf0ae14856f4177a9e5d0d5f2210087', '6a739672de3db8fcb8dc0f1c6e47ebf6'),
      ('public.create_attendance_pass()', '5382cbdd322738d083446bf6eb538d75', '45d8026614268b07bc1bb77557da13dd'),
      ('public.my_printed_card_data()', '01d3f7c09514e2cd1a9ae899aacfd7d9', '9a38f640165ed5c391d40b2be46abfa9'),
      ('public.my_student_card_code()', 'b67f7d81f6e623ca30b8effbaba871d0', 'ed90ebbdaf52ff4a731f2b5a6948a8d0'),
      ('public.request_printed_card()', '9b9df922b31a8636caf0f5de934295a5', '5c5cd162230fc8099f66e5cb500e65fb')
    ) as v(signature, old_hash, restricted_hash)
  loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', '', 'g'))
      into body_hash from pg_catalog.pg_proc p
      where p.oid = to_regprocedure(expected.signature);
    if body_hash is null or body_hash not in (expected.old_hash, expected.restricted_hash) then
      raise exception 'Unexpected definition for %; review schema drift before this migration.', expected.signature;
    end if;
  end loop;
end
$preflight$;

CREATE OR REPLACE FUNCTION public.my_student_card_code()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=auth.uid();v_code text;
begin
 if v_uid is null then raise exception 'Anmeldung erforderlich.';end if;
 if exists(select 1 from public.profiles p where p.id=v_uid and p.role='admin') then
  raise exception 'Diese Funktion ist nur für Bürgerkonten.' using errcode = '42501';
 end if;
 insert into public.student_card_codes(user_id) values(v_uid) on conflict(user_id) do nothing;
 select short_code into v_code from public.student_card_codes where user_id=v_uid;
 return 'SAS-ID:'||v_code;
end;
$function$;

CREATE OR REPLACE FUNCTION public.request_printed_card()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=auth.uid();v_status text;
begin
 if v_uid is null then raise exception 'Bitte anmelden.';end if;
 if exists(select 1 from public.profiles p where p.id=v_uid and p.role='admin') then
  raise exception 'Diese Funktion ist nur für Bürgerkonten.' using errcode = '42501';
 end if;
 if not exists(select 1 from public.school_roster_members r where r.user_id=v_uid and r.active)
 then raise exception 'Ein aktives Bürgerkonto ist erforderlich.';end if;
 if exists(select 1 from auth.users u where u.id=v_uid and u.raw_app_meta_data->>'sas_initial_password'='true')
 then raise exception 'Bitte zuerst das Startpasswort ändern.';end if;
 insert into public.printed_card_orders(user_id) values(v_uid) on conflict(user_id) do nothing;
 select status into v_status from public.printed_card_orders where user_id=v_uid for update;
 if v_status='storniert' then
  update public.printed_card_orders set status='vorgemerkt',updated_at=now() where user_id=v_uid;
  v_status:='vorgemerkt';
 end if;
 return jsonb_build_object('status',v_status,'payment_required',false,'binding',false);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_printed_card()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin') then
  raise exception 'Diese Funktion ist nur für Bürgerkonten.' using errcode = '42501';
 end if;
 update public.printed_card_orders set status='storniert',updated_at=now()
 where user_id=auth.uid() and status='vorgemerkt';
 if not found then raise exception 'Nur eine noch nicht produzierte Vormerkung kann storniert werden.';end if;
 return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_attendance_pass()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=auth.uid();v_token text;v_previous timestamptz;
begin
 if v_uid is null then raise exception 'Bitte zuerst anmelden.'; end if;
 if exists(select 1 from public.profiles p where p.id=v_uid and p.role='admin') then
  raise exception 'Diese Funktion ist nur für Bürgerkonten.' using errcode = '42501';
 end if;
 if not exists (select 1 from public.profiles p where p.id=v_uid and (coalesce((select (not s.roster_enforced) from public.school_access_settings s where s.singleton),false) or p.school_verified_at is not null)) then
  raise exception 'Dieses Konto hat noch keine Berechtigung zur Anwesenheit.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(v_uid::text,9043));
 select issued_at into v_previous from public.attendance_passes where user_id=v_uid;
 if v_previous is not null and v_previous>now()-interval '6 seconds' then
   raise exception 'Bitte warte einige Sekunden, bevor du den Code erneuerst.';
 end if;
 v_token:=encode(extensions.gen_random_bytes(32),'hex');
 insert into public.attendance_passes(user_id,token_hash,issued_at,expires_at)
 values(v_uid,extensions.digest(v_token,'sha256'),now(),now()+interval '2 minutes')
 on conflict(user_id) do update set token_hash=excluded.token_hash,issued_at=excluded.issued_at,expires_at=excluded.expires_at;
 return 'SAS-ATTEND:'||v_token;
end;
$function$;

CREATE OR REPLACE FUNCTION public.my_printed_card_data()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=auth.uid();v_result jsonb;
begin
 if v_uid is null then raise exception 'Bitte anmelden.';end if;
 if exists(select 1 from public.profiles p where p.id=v_uid and p.role='admin') then
  raise exception 'Diese Funktion ist nur für Bürgerkonten.' using errcode = '42501';
 end if;
 if not exists(select 1 from public.school_roster_members r where r.user_id=v_uid and r.active)
 then raise exception 'Ein aktives Bürgerkonto ist erforderlich.';end if;
 if exists(select 1 from auth.users u where u.id=v_uid
   and u.raw_app_meta_data->>'sas_initial_password'='true') then
   raise exception 'Bitte zuerst das Startpasswort ändern.';end if;
 insert into public.student_card_codes(user_id) values(v_uid)
 on conflict(user_id) do nothing;
 select jsonb_build_object(
  'login_id',coalesce(r.short_login_id,r.login_id),
  'qr_code','SAS-ID:'||sc.short_code,
  'design',coalesce(c.design,'classic'),
  'status',(select status from public.printed_card_orders where user_id=v_uid))
 into v_result from public.school_roster_members r
 join public.student_card_codes sc on sc.user_id=r.user_id
 left join public.student_cards c on c.user_id=r.user_id
 where r.user_id=v_uid and r.active;
 return v_result;
end;
$function$;

commit;
