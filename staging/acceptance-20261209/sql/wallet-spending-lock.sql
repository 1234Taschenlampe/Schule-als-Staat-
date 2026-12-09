-- Staged migration. Do not apply before integration and concurrency acceptance.
begin;
create table sas_private.wallet_spending_locks (
  user_id uuid primary key references public.wallets(user_id) on delete cascade,
  locked boolean not null default false,
  changed_at timestamptz not null default clock_timestamp()
);
create table sas_private.wallet_spending_lock_events (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  actor_id uuid not null,
  locked boolean not null,
  occurred_at timestamptz not null default clock_timestamp()
);
alter table sas_private.wallet_spending_locks enable row level security;
alter table sas_private.wallet_spending_lock_events enable row level security;
revoke all on sas_private.wallet_spending_locks, sas_private.wallet_spending_lock_events from public, anon, authenticated, service_role;

-- Lock wallet first, then state; the debit trigger follows the same order.
create function sas_private.set_wallet_spending_lock(p_target uuid,p_locked boolean,p_actor uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_locked boolean;
begin
  if p_target is null or p_locked is null or p_actor is null then
    raise exception 'Ungültiger Sperrvorgang.' using errcode='22023';
  end if;
  perform 1 from public.wallets where user_id=p_target for update;
  if not found then raise exception 'Wallet nicht verfügbar.' using errcode='P0002'; end if;
  insert into sas_private.wallet_spending_locks(user_id) values(p_target) on conflict do nothing;
  select locked into strict v_locked from sas_private.wallet_spending_locks where user_id=p_target for update;
  if v_locked is distinct from p_locked then
    update sas_private.wallet_spending_locks set locked=p_locked,changed_at=clock_timestamp() where user_id=p_target;
    insert into sas_private.wallet_spending_lock_events(user_id,actor_id,locked) values(p_target,p_actor,p_locked);
  end if;
  return p_locked;
end $$;
revoke all on function sas_private.set_wallet_spending_lock(uuid,boolean,uuid) from public, anon, authenticated, service_role;

create function public.sas_lock_my_wallet() returns boolean language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  if v_actor is null then raise exception 'Anmeldung erforderlich.' using errcode='42501'; end if;
  return sas_private.set_wallet_spending_lock(v_actor,true,v_actor);
end $$;
create function public.sas_my_wallet_locked() returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  if v_actor is null then raise exception 'Anmeldung erforderlich.' using errcode='42501'; end if;
  if not exists(select 1 from public.wallets where user_id=v_actor) then raise exception 'Wallet nicht verfügbar.'; end if;
  return coalesce((select locked from sas_private.wallet_spending_locks where user_id=v_actor),false);
end $$;
create function public.sas_admin_set_wallet_lock(p_target uuid,p_locked boolean) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  if v_actor is null or not exists(select 1 from public.profiles where id=v_actor and role='admin') then
    raise exception 'Nicht berechtigt.' using errcode='42501';
  end if;
  if p_locked is false and coalesce(auth.jwt()->>'aal','') <> 'aal2' then
    raise exception 'Zweiter Faktor erforderlich.' using errcode='42501';
  end if;
  return sas_private.set_wallet_spending_lock(p_target,p_locked,v_actor);
end $$;
revoke all on function public.sas_lock_my_wallet(),public.sas_my_wallet_locked(),public.sas_admin_set_wallet_lock(uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.sas_lock_my_wallet(),public.sas_my_wallet_locked(),public.sas_admin_set_wallet_lock(uuid,boolean) to authenticated;

create function sas_private.guard_locked_wallet_debit() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_locked boolean;
begin
  if new.balance_cents < old.balance_cents then
    insert into sas_private.wallet_spending_locks(user_id) values(old.user_id) on conflict do nothing;
    select locked into strict v_locked from sas_private.wallet_spending_locks where user_id=old.user_id for update;
    if v_locked then raise exception 'Wallet für ausgehende Zahlungen gesperrt.' using errcode='42501'; end if;
  end if;
  return new;
end $$;
revoke all on function sas_private.guard_locked_wallet_debit() from public, anon, authenticated, service_role;
create trigger sas_guard_locked_wallet_debit before update of balance_cents on public.wallets
  for each row execute function sas_private.guard_locked_wallet_debit();
commit;
