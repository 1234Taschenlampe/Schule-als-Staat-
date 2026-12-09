-- Additive compatibility for five-digit printed/local SAS identifiers.
-- Five-digit numbers are public identifiers, never proof of identity or authorization.
-- Do not apply to dynamic SAS-VERIFY / SAS-ATTEND challenges.
begin;

create function sas_private.resolve_static_sas_card_code(p_code text)
returns text language plpgsql stable security invoker set search_path=''
as $$
declare normalized text := lower(btrim(coalesce(p_code,''))); resolved text; matches bigint;
begin
  if normalized !~ '^[0-9]{5}$' then return normalized; end if;
  select count(*),min(sc.short_code) into matches,resolved
    from public.school_roster_members r join public.student_card_codes sc on sc.user_id=r.user_id
    where r.active and r.sas_number=normalized;
  if matches<>1 or resolved is null or resolved !~ '^[a-f0-9]{16}$' then
    raise exception 'Ausweis nicht gefunden.';
  end if;
  return 'sas-id:'||resolved;
end;
$$;
revoke all on function sas_private.resolve_static_sas_card_code(text) from public,anon,authenticated;

create or replace function public.scan_printed_card_attendance_ids(p_code text,p_session_id uuid,p_identity_checked boolean)
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not public.sas_can_check_attendance() then
    raise exception 'Keine Berechtigung zur Anwesenheitskontrolle.' using errcode='42501';
  end if;
  if p_identity_checked is distinct from true then
    raise exception 'Bitte die Person vor Ort anhand der Karte prüfen.';
  end if;
  return public.scan_printed_card_attendance(sas_private.resolve_static_sas_card_code(p_code),p_session_id,p_identity_checked)
    - 'display_name' - 'class_label';
end;
$$;

create or replace function public.admin_lookup_credit_card_ids(p_code text)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v jsonb; v_login text;
begin
  if auth.uid() is null or not public.sas_is_admin() then
    raise exception 'Nur die Administration darf Guthaben ausgeben.' using errcode='42501';
  end if;
  v:=public.admin_lookup_credit_card(sas_private.resolve_static_sas_card_code(p_code));
  select coalesce(r.short_login_id,r.login_id) into v_login
    from public.school_roster_members r where r.user_id=(v->>'user_id')::uuid and r.active;
  if v_login is null then raise exception 'Bürgerkennung nicht gefunden.';end if;
  return (v - 'display_name' - 'class_label')||jsonb_build_object('login_id',v_login,
    'sas_number',(select r.sas_number from public.school_roster_members r where r.user_id=(v->>'user_id')::uuid));
end;
$$;

create or replace function public.admin_credit_scanned_card_ids(p_code text,p_amount_cents integer,p_operation_id uuid,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or not public.sas_is_admin() then
    raise exception 'Keine Administratorberechtigung.' using errcode='42501';
  end if;
  return public.admin_credit_scanned_card(sas_private.resolve_static_sas_card_code(p_code),p_amount_cents,p_operation_id,p_note) - 'recipient';
end;
$$;

-- Explicit identity scheme; classification is server-side, not inferred from a missing number.
create function public.my_sas_identity()
returns jsonb language plpgsql stable security definer set search_path=''
as $
declare v_uid uuid := auth.uid(); v_group text; v_num text; v_legacy text;
begin
  if v_uid is null then raise exception 'Anmeldung erforderlich.' using errcode='42501'; end if;
  if public.sas_is_admin() then return jsonb_build_object('scheme','admin'); end if;
  select r.class_label,r.sas_number,coalesce(r.short_login_id,r.login_id)
    into v_group,v_num,v_legacy
    from public.school_roster_members r where r.user_id=v_uid and r.active;
  if not found then return jsonb_build_object('scheme','unavailable'); end if;
  if v_group in ('Lehrkraft','Personal') then
    if v_legacy ~ '^SAS-([0-9]{6}|[A-Z2-9]{10})
commit;
 then
      return jsonb_build_object('scheme','legacy','identifier',v_legacy);
    end if;
  elsif v_num ~ '^[0-9]{5}
commit;
 then
    return jsonb_build_object('scheme','number','identifier',v_num);
  end if;
  return jsonb_build_object('scheme','unavailable');
end;
$;
revoke all on function public.my_sas_identity() from public,anon,authenticated;
grant execute on function public.my_sas_identity() to authenticated;

-- Preserve existing function ownership and ACL; only the self-identity RPC gains an authenticated grant.
commit;
