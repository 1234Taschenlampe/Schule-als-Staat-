CREATE OR REPLACE FUNCTION public.acknowledge_school_legal_v2(p_notice_read boolean, p_rules_accepted boolean, p_notice_version text, p_rules_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid:=(select auth.uid());
begin
 if v_uid is null then raise exception 'Anmeldung erforderlich' using errcode='42501'; end if;
 if p_notice_read is distinct from true or p_rules_accepted is distinct from true
 then raise exception 'Beide Bestätigungen sind erforderlich' using errcode='22023'; end if;
 if p_notice_version is distinct from '2026-11-03' or p_rules_version is distinct from '2026-12-04' then raise exception 'Bitte lade die Seite neu; Dokumentversion veraltet' using errcode='22023'; end if;
 if not exists(select 1 from public.school_roster_members r where r.user_id=v_uid and r.active)
 then raise exception 'Kein aktives Schulkonto' using errcode='42501'; end if;
 insert into sas_private.school_legal_acknowledgements
 (user_id,notice_version,rules_version,notice_read_ack,rules_accepted,acknowledged_at)
 values(v_uid,'2026-11-03','2026-12-04',true,true,now())
 on conflict(user_id) do update set
  notice_version=excluded.notice_version,
  rules_version=excluded.rules_version,
  notice_read_ack=true,
  rules_accepted=true,
  acknowledged_at=case when
    sas_private.school_legal_acknowledgements.notice_version=excluded.notice_version
    and sas_private.school_legal_acknowledgements.rules_version=excluded.rules_version
    then sas_private.school_legal_acknowledgements.acknowledged_at
    else excluded.acknowledged_at end;
 return jsonb_build_object('acknowledged',true,
    'notice_version','2026-11-03','rules_version','2026-12-04');
end $function$;
REVOKE ALL ON FUNCTION public.acknowledge_school_legal_v2(boolean,boolean,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_school_legal_v2(boolean,boolean,text,text) TO authenticated,service_role;
CREATE OR REPLACE FUNCTION public.school_legal_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid:= (select auth.uid());
  v_required boolean;
  v_ack boolean;
begin
 if v_uid is null then raise exception 'Anmeldung erforderlich' using errcode='42501'; end if;
 select exists(select 1 from public.school_roster_members r where r.user_id=v_uid and r.active)
 into v_required;
 select exists(select 1 from sas_private.school_legal_acknowledgements a
    where a.user_id=v_uid and a.notice_version='2026-11-03'
      and a.rules_version='2026-12-04' and a.notice_read_ack and a.rules_accepted)
 into v_ack;
 return jsonb_build_object(
  'required',v_required,
  'acknowledged',v_ack,
  'needs_acknowledgement',(v_required and not v_ack),
  'notice_version','2026-11-03',
  'rules_version','2026-12-04');
end $function$;
CREATE OR REPLACE FUNCTION public.acknowledge_school_legal(p_notice_read boolean,p_rules_accepted boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$ BEGIN RAISE EXCEPTION 'Bitte lade die Seite neu; Dokumentversion veraltet' USING ERRCODE='22023'; END $function$;
