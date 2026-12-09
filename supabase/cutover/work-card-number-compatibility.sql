begin;
-- Static identifiers are public; only an authorized checker who has verified the person may write a shift.
create function public.scan_work_card_ids(p_code text,p_identity_checked boolean)
returns jsonb language plpgsql security definer set search_path=''
as $work$
begin
  if auth.uid() is null or not public.work_is_checker() then
    raise exception 'Keine Berechtigung zur Arbeitszeiterfassung.' using errcode='42501';
  end if;
  if p_identity_checked is distinct from true then
    raise exception 'Bitte die Person vor Ort prüfen.';
  end if;
  return public.scan_work_token(sas_private.resolve_static_sas_card_code(p_code));
end;
$work$;
revoke all on function public.scan_work_card_ids(text,boolean) from public,anon,authenticated;
grant execute on function public.scan_work_card_ids(text,boolean) to authenticated;
commit;
