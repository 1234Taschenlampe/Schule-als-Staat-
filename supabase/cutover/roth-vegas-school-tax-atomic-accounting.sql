
-- Roth Vegas internal school-currency tax. Existing historical rows remain unchanged.
-- No activation in this migration; deployment and verification precede activation.
alter table public.cash_sales add column tax_net_cents integer, add column tax_rate_basis_points integer not null default 0, add column tax_cents integer not null default 0;
alter table public.payment_requests add column tax_net_cents integer, add column tax_rate_basis_points integer not null default 0, add column tax_cents integer not null default 0;
alter table public.cash_sales add constraint cash_sales_tax_snapshot_valid check (
 (tax_net_cents is null and tax_rate_basis_points=0 and tax_cents=0) or
 (tax_net_cents is not null and tax_net_cents>0 and tax_rate_basis_points between 0 and 10000 and tax_cents>=0 and amount_cents=tax_net_cents+tax_cents));
alter table public.payment_requests add constraint payment_requests_tax_snapshot_valid check (
 (tax_net_cents is null and tax_rate_basis_points=0 and tax_cents=0) or
 (tax_net_cents is not null and tax_net_cents>0 and tax_rate_basis_points between 0 and 10000 and tax_cents>=0 and amount_cents=tax_net_cents+tax_cents));
create table sas_private.school_tax_records (
 id uuid primary key default gen_random_uuid(),
 cash_sale_id uuid unique references public.cash_sales(id),
 payment_request_id uuid unique references public.payment_requests(id),
 cashier_id uuid not null references public.profiles(id),
 buyer_id uuid references public.profiles(id),
 gross_cents integer not null check(gross_cents>0),
 net_cents integer not null check(net_cents>0),
 tax_cents integer not null check(tax_cents>=0),
 rate_basis_points integer not null check(rate_basis_points between 0 and 10000),
 created_at timestamptz not null default now(),
 check(gross_cents=net_cents+tax_cents),
 check((cash_sale_id is not null and payment_request_id is null and buyer_id is null) or
       (payment_request_id is not null and cash_sale_id is null and buyer_id is not null and buyer_id<>cashier_id))
);
create table sas_private.school_tax_refunds (
 record_id uuid primary key references sas_private.school_tax_records(id),
 actor_id uuid not null references public.profiles(id),
 reason text not null check(char_length(btrim(reason)) between 3 and 200),
 restocked boolean not null default false,
 created_at timestamptz not null default now()
);
create table sas_private.school_tax_cash_movements (
 record_id uuid not null references sas_private.school_tax_records(id),
 kind text not null check(kind in ('remit','return')),
 actor_id uuid not null references public.profiles(id),
 note text not null check(char_length(btrim(note)) between 3 and 200),
 created_at timestamptz not null default now(),
 primary key(record_id,kind)
);
create table sas_private.school_tax_setting_audit (
 id uuid primary key default gen_random_uuid(), actor_id uuid references public.profiles(id),
 enabled boolean not null, rate_basis_points integer not null check(rate_basis_points between 0 and 10000),
 created_at timestamptz not null default now()
);
alter table sas_private.school_tax_records enable row level security;
alter table sas_private.school_tax_refunds enable row level security;
alter table sas_private.school_tax_cash_movements enable row level security;
alter table sas_private.school_tax_setting_audit enable row level security;
revoke all on sas_private.school_tax_records,sas_private.school_tax_refunds,sas_private.school_tax_cash_movements,sas_private.school_tax_setting_audit from public,anon,authenticated;
create index school_tax_records_cashier_idx on sas_private.school_tax_records(cashier_id);
create index school_tax_records_created_idx on sas_private.school_tax_records(created_at desc);
create trigger school_tax_records_immutable before update or delete on sas_private.school_tax_records for each row execute function sas_private.sas_reject_ledger_mutation();
create trigger school_tax_refunds_immutable before update or delete on sas_private.school_tax_refunds for each row execute function sas_private.sas_reject_ledger_mutation();
create trigger school_tax_cash_movements_immutable before update or delete on sas_private.school_tax_cash_movements for each row execute function sas_private.sas_reject_ledger_mutation();
create trigger school_tax_setting_audit_immutable before update or delete on sas_private.school_tax_setting_audit for each row execute function sas_private.sas_reject_ledger_mutation();
alter table public.wallet_ledger add column tax_record_id uuid references sas_private.school_tax_records(id);
alter table public.wallet_ledger drop constraint ledger_kind_valid, drop constraint wallet_ledger_kind_check;
alter table public.wallet_ledger add constraint wallet_ledger_kind_check check(kind in ('credit','payment','test_reset','tax_transfer','tax_return','sale_refund'));
alter table public.wallet_ledger add constraint ledger_kind_valid check(
 (kind='payment' and payer_id is not null and payee_id is not null and request_id is not null and tax_record_id is null) or
 (kind='credit' and payer_id is null and payee_id is not null and request_id is null and tax_record_id is null) or
 (kind='test_reset' and payer_id is not null and payee_id is null and request_id is null and tax_record_id is null) or
 (kind='tax_transfer' and payer_id is not null and payee_id is null and request_id is null and tax_record_id is not null) or
 (kind='tax_return' and payer_id is null and payee_id is not null and request_id is null and tax_record_id is not null) or
 (kind='sale_refund' and payer_id is not null and payee_id is not null and payer_id<>payee_id and request_id is null and tax_record_id is not null)
);
create unique index wallet_ledger_tax_record_kind_unique on public.wallet_ledger(tax_record_id,kind) where tax_record_id is not null;
alter table sas_private.financial_audit_events drop constraint financial_audit_events_event_type_check;
alter table sas_private.financial_audit_events add constraint financial_audit_events_event_type_check check(event_type in ('credit','payment','cash','payment_request','test_reset','tax_transfer','tax_return','sale_refund'));
create function sas_private.school_tax_snapshot() returns trigger language plpgsql security definer set search_path='' as $$
declare rate integer; net integer; levy integer;
begin
 if tg_op='UPDATE' then
   if (new.amount_cents,new.tax_net_cents,new.tax_rate_basis_points,new.tax_cents,new.cashier_id) is distinct from
      (old.amount_cents,old.tax_net_cents,old.tax_rate_basis_points,old.tax_cents,old.cashier_id)
   then raise exception 'Gebuchte Preis- und Steuerdaten sind unveraenderlich.';end if;
   return new;
 end if;
 select case when enabled then rate_basis_points else 0 end into strict rate from public.shop_tax_configuration where singleton=true;
 if new.amount_cents is null or new.amount_cents not between 1 and 1000000 then raise exception 'Ungueltiger Betrag.';end if;
 if tg_table_name='payment_requests' or new.tax_net_cents is not null then
   if new.tax_net_cents is not null and new.tax_net_cents<>new.amount_cents then raise exception 'Nettobetrag stimmt nicht ueberein.';end if;
   net:=new.amount_cents; levy:=round(net::numeric*rate/10000)::integer; new.amount_cents:=net+levy;
 else
   -- Manual cash captures the amount actually received; never add tax to a historical paper receipt.
   levy:=round(new.amount_cents::numeric*rate/(10000+rate))::integer; net:=new.amount_cents-levy;
 end if;
 if new.amount_cents>1000000 or net<1 then raise exception 'Endpreis ausserhalb des zulaessigen Bereichs.';end if;
 new.tax_net_cents:=net; new.tax_rate_basis_points:=rate; new.tax_cents:=levy;
 return new;
end $$;
create trigger school_tax_snapshot_cash before insert or update on public.cash_sales for each row execute function sas_private.school_tax_snapshot();
create trigger school_tax_snapshot_payment before insert or update on public.payment_requests for each row execute function sas_private.school_tax_snapshot();
create function sas_private.post_school_cash_tax() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into sas_private.school_tax_records(cash_sale_id,cashier_id,gross_cents,net_cents,tax_cents,rate_basis_points)
 values(new.id,new.cashier_id,new.amount_cents,new.tax_net_cents,new.tax_cents,new.tax_rate_basis_points);
 return new;
end $$;
create trigger school_tax_cash_record after insert on public.cash_sales for each row execute function sas_private.post_school_cash_tax();
create function sas_private.post_school_digital_tax(p_request uuid) returns void language plpgsql security definer set search_path='' as $$
declare r public.payment_requests%rowtype; entry uuid;
begin
 select * into strict r from public.payment_requests where id=p_request for update;
 if auth.uid() is null or r.status<>'paid' or r.paid_by<>auth.uid() then raise exception 'Ungueltige Steuerbuchung.' using errcode='42501';end if;
 if r.tax_net_cents is null then return;end if;
 if not exists(select 1 from public.wallet_ledger l where l.request_id=r.id and l.kind='payment' and l.payer_id=r.paid_by and l.payee_id=r.cashier_id and l.amount_cents=r.amount_cents) then raise exception 'Zahlungsjournal fehlt.';end if;
 insert into sas_private.school_tax_records(payment_request_id,cashier_id,buyer_id,gross_cents,net_cents,tax_cents,rate_basis_points)
 values(r.id,r.cashier_id,r.paid_by,r.amount_cents,r.tax_net_cents,r.tax_cents,r.tax_rate_basis_points) returning id into entry;
 if r.tax_cents>0 then
   update public.wallets set balance_cents=balance_cents-r.tax_cents,updated_at=now() where user_id=r.cashier_id and balance_cents>=r.tax_cents;
   if not found then raise exception 'Steuerabzug fehlgeschlagen.';end if;
   insert into public.wallet_ledger(kind,payer_id,amount_cents,tax_record_id,note)
     values('tax_transfer',r.cashier_id,r.tax_cents,entry,'Roth Vegas Steuer');
 end if;
end $$;
revoke all on function sas_private.school_tax_snapshot(),sas_private.post_school_cash_tax(),sas_private.post_school_digital_tax(uuid) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.shop_checkout(p_shop_id uuid, p_items jsonb, p_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_item jsonb;v_pid uuid;v_qty int;v_price int;v_stock int;v_total bigint:=0;v_tax_rate int:=0;v_tax int:=0;v_id uuid;v_cash uuid;v_req uuid;v_uid uuid:=auth.uid();v_seen_product_ids uuid[] := array[]::uuid[];
begin
 if v_uid is null or public.shop_can_manage(p_shop_id) is distinct from true then raise exception 'Keine Shopberechtigung.'; end if;
 if p_method is null or p_method not in ('cash','qr') then raise exception 'Ungültige Zahlungsart.'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Warenkorb ist ungültig.'; end if;
 if jsonb_array_length(p_items) not between 1 and 60 then raise exception 'Warenkorb ist ungültig.'; end if;
 -- deterministic locking for concurrent sales, even when different carts overlap
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text,84736));
 for v_item in select value from jsonb_array_elements(p_items) loop
  if jsonb_typeof(v_item)<>'object' or coalesce(v_item->>'product_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' or coalesce(v_item->>'quantity','') !~ '^[0-9]{1,5}$' then raise exception 'Ungültiger Artikel.';end if;
  v_pid:=(v_item->>'product_id')::uuid;v_qty:=(v_item->>'quantity')::integer;
  if v_qty<1 or v_qty>10000 then raise exception 'Ungültige Menge.';end if;
  -- Compare typed UUIDs so distinct textual spellings cannot represent duplicate items.
  if v_pid = any(v_seen_product_ids) then raise exception 'Doppelter Artikel im Warenkorb.';end if;
  v_seen_product_ids := array_append(v_seen_product_ids,v_pid);
  select unit_price_cents,stock_quantity into v_price,v_stock from public.shop_products where id=v_pid and shop_id=p_shop_id and is_active for update;
  if not found or v_stock<v_qty then raise exception 'Artikel nicht vorhanden oder Lagerbestand zu klein.';end if;
  v_total:=v_total+v_qty::bigint*v_price::bigint;
 end loop;
 if v_total<1 or v_total>1000000 then raise exception 'Kassenbetrag außerhalb des zulässigen Bereichs.';end if;
 -- The tax snapshot trigger determines the rate and final gross amount atomically.
 if p_method='cash' then
  insert into public.cash_sales(cashier_id,amount_cents,note,tax_net_cents) values(v_uid,v_total,'Artikelverkauf',v_total) returning id,amount_cents,tax_rate_basis_points,tax_cents into v_cash,v_total,v_tax_rate,v_tax;
 else
  insert into public.payment_requests(cashier_id,amount_cents,note) values(v_uid,v_total,'Artikelverkauf') returning id,amount_cents,tax_rate_basis_points,tax_cents into v_req,v_total,v_tax_rate,v_tax;
 end if;
 insert into public.shop_sales(shop_id,cashier_id,payment_method,status,amount_cents,tax_rate_basis_points,tax_cents,cash_sale_id,payment_request_id,paid_at)
 values(p_shop_id,v_uid,p_method,case when p_method='cash' then 'paid' else 'pending' end,v_total,v_tax_rate,v_tax,v_cash,v_req,case when p_method='cash' then now() else null end) returning id into v_id;
 for v_item in select value from jsonb_array_elements(p_items) loop
  v_pid:=(v_item->>'product_id')::uuid;v_qty:=(v_item->>'quantity')::integer;
  select unit_price_cents into v_price from public.shop_products where id=v_pid;
  insert into public.shop_sale_items(sale_id,product_id,quantity,unit_price_cents) values(v_id,v_pid,v_qty,v_price);
  if p_method='cash' then
   update public.shop_products set stock_quantity=stock_quantity-v_qty where id=v_pid;
   insert into public.shop_stock_movements(product_id,delta,reason,created_by) values(v_pid,-v_qty,'sale',v_uid);
  end if;
 end loop;
 return jsonb_build_object('sale_id',v_id,'amount_cents',v_total,'tax_cents',v_tax,'net_cents',v_total-v_tax,'tax_rate_basis_points',v_tax_rate,'payment_request_id',v_req,'status',case when p_method='cash' then 'paid' else 'pending' end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.settle_payment_request(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid(); v_req public.payment_requests%rowtype; v_balance bigint; v_ledger uuid;
begin
  if v_uid is null then raise exception 'Anmeldung erforderlich.'; end if;
  select * into v_req from public.payment_requests where id=p_request_id for update;
  if not found then raise exception 'Zahlungsanforderung nicht gefunden.'; end if;
  if v_req.status='paid' then
    if v_req.paid_by=v_uid then
      return jsonb_build_object('status','paid','request_id',v_req.id,'already_paid',true);
    end if;
    raise exception 'Zahlungsanforderung bereits bezahlt.';
  end if;
  if v_req.expires_at<=now() then raise exception 'Zahlungsanforderung abgelaufen.'; end if;
  if v_req.cashier_id=v_uid then raise exception 'Eigene Zahlungsanforderungen sind nicht zahlbar.'; end if;

  -- Lock wallets in stable order so simultaneous debits do not overdraw or deadlock.
  perform 1 from public.wallets
    where user_id in (v_uid,v_req.cashier_id) order by user_id for update;
  select balance_cents into v_balance from public.wallets where user_id=v_uid;
  if v_balance is null then raise exception 'Konto nicht gefunden.'; end if;
  if v_balance < v_req.amount_cents then raise exception 'Nicht genügend digitales Guthaben.'; end if;

  update public.wallets set balance_cents=balance_cents-v_req.amount_cents,updated_at=now()
    where user_id=v_uid;
  update public.wallets set balance_cents=balance_cents+v_req.amount_cents,updated_at=now()
    where user_id=v_req.cashier_id;
  if not found then raise exception 'Empfängerkonto nicht gefunden.'; end if;
  update public.payment_requests set status='paid',paid_by=v_uid,paid_at=now()
    where id=v_req.id;
  insert into public.wallet_ledger(kind,payer_id,payee_id,amount_cents,request_id,note)
    values('payment',v_uid,v_req.cashier_id,v_req.amount_cents,v_req.id,v_req.note)
    returning id into v_ledger;
  perform sas_private.post_school_digital_tax(v_req.id);
  return jsonb_build_object('status','paid','request_id',v_req.id,'ledger_id',v_ledger,'already_paid',false);
end;
$function$;

CREATE OR REPLACE FUNCTION public.lookup_payment_request(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid(); v_data jsonb;
begin
  if v_uid is null then raise exception 'Anmeldung erforderlich.'; end if;
  select jsonb_build_object(
    'id',r.id,'amount_cents',r.amount_cents,'note',r.note,'tax_net_cents',r.tax_net_cents,'tax_cents',r.tax_cents,'tax_rate_basis_points',r.tax_rate_basis_points,
    'cashier_name',coalesce(citizen.short_login_id,citizen.login_id,'Kasse'),'expires_at',r.expires_at
  ) into v_data
  from public.payment_requests r join public.profiles p on p.id=r.cashier_id
  left join public.school_roster_members citizen on citizen.user_id=p.id
  where r.id=p_request_id and r.status='pending' and r.expires_at>now() and r.cashier_id<>v_uid;
  if v_data is null then raise exception 'Zahlungsanforderung ungültig, abgelaufen oder bereits bezahlt.'; end if;
  return v_data;
end;
$function$;

CREATE OR REPLACE FUNCTION public.shop_catalog(p_shop_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select case when public.shop_can_manage(p_shop_id)
 then jsonb_build_object(
 'shop', (select jsonb_build_object('id',id,'name',name,'floor_label',floor_label,'owner_id',owner_id) from public.school_places where id=p_shop_id),
 'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'price_cents',unit_price_cents,'stock',stock_quantity,'active',is_active) order by name) from public.shop_products where shop_id=p_shop_id),'[]'::jsonb),
 'sales',coalesce((select jsonb_agg(jsonb_build_object('id',id,'method',payment_method,'status',status,'amount_cents',amount_cents,'tax_cents',tax_cents,'tax_rate_basis_points',tax_rate_basis_points,'net_cents',amount_cents-tax_cents,'refunded',exists(select 1 from sas_private.school_tax_records tr join sas_private.school_tax_refunds rf on rf.record_id=tr.id where (tr.cash_sale_id=x.cash_sale_id and x.cash_sale_id is not null) or (tr.payment_request_id=x.payment_request_id and x.payment_request_id is not null)),'created_at',created_at,'paid_at',paid_at) order by created_at desc) from (select * from public.shop_sales where shop_id=p_shop_id order by created_at desc limit 100) x),'[]'::jsonb),
 'tax',(select jsonb_build_object('enabled',enabled,'rate_basis_points',rate_basis_points) from public.shop_tax_configuration where singleton=true)
 )
 else null end;
$function$;

create function public.sas_school_tax_settings() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception 'Anmeldung erforderlich.' using errcode='42501';end if;
 return (select jsonb_build_object('enabled',enabled,'rate_basis_points',rate_basis_points) from public.shop_tax_configuration where singleton=true);
end $$;
create function public.admin_set_school_tax(p_enabled boolean,p_rate_basis_points integer) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.sas_is_admin() then raise exception 'Keine Administratorberechtigung.' using errcode='42501';end if;
 if p_enabled is null or p_rate_basis_points is null or p_rate_basis_points not between 0 and 10000 or (p_enabled and p_rate_basis_points=0) then raise exception 'Ungueltiger Steuersatz.';end if;
 update public.shop_tax_configuration set enabled=p_enabled,rate_basis_points=p_rate_basis_points,changed_by=auth.uid(),changed_at=now() where singleton=true;
 if not found then raise exception 'Steuerkonfiguration fehlt.';end if;
 insert into sas_private.school_tax_setting_audit(actor_id,enabled,rate_basis_points) values(auth.uid(),p_enabled,p_rate_basis_points);
 return public.sas_school_tax_settings();
end $$;
create function public.admin_school_tax_refund(p_record_id uuid,p_reason text,p_cash_returned boolean default false,p_restock boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare r sas_private.school_tax_records%rowtype; sale public.shop_sales%rowtype; item record; actor uuid:=auth.uid();
begin
 if actor is null or not public.sas_is_admin() then raise exception 'Keine Administratorberechtigung.' using errcode='42501';end if;
 if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 or p_cash_returned is null or p_restock is null then raise exception 'Grund und Bestaetigung erforderlich.';end if;
 select * into strict r from sas_private.school_tax_records where id=p_record_id for update;
 if exists(select 1 from sas_private.school_tax_refunds where record_id=r.id) then return jsonb_build_object('already_refunded',true,'record_id',r.id);end if;
 if r.cash_sale_id is not null and not p_cash_returned then raise exception 'Tatsaechliche Bargelderstattung muss bestaetigt werden.';end if;
 if r.payment_request_id is not null then
   perform 1 from public.wallets where user_id in (r.cashier_id,r.buyer_id) order by user_id for update;
   update public.wallets set balance_cents=balance_cents-r.net_cents,updated_at=now() where user_id=r.cashier_id and balance_cents>=r.net_cents;
   if not found then raise exception 'Verkaeuferguthaben fuer Erstattung zu niedrig.';end if;
   update public.wallets set balance_cents=balance_cents+r.gross_cents,updated_at=now() where user_id=r.buyer_id;
   if not found then raise exception 'Kaeuferkonto fehlt.';end if;
   insert into public.wallet_ledger(kind,payer_id,payee_id,amount_cents,tax_record_id,note)
     values('sale_refund',r.cashier_id,r.buyer_id,r.net_cents,r.id,'Rueckbuchung Roth Vegas');
   if r.tax_cents>0 then
     if not exists(select 1 from public.wallet_ledger where tax_record_id=r.id and kind='tax_transfer' and amount_cents=r.tax_cents and payer_id=r.cashier_id) then raise exception 'Urspruengliche Steuerbuchung fehlt.';end if;
     insert into public.wallet_ledger(kind,payee_id,amount_cents,tax_record_id,note)
       values('tax_return',r.buyer_id,r.tax_cents,r.id,'Steuererstattung Roth Vegas');
   end if;
 end if;
 if p_restock then
   select * into sale from public.shop_sales where (r.cash_sale_id is not null and cash_sale_id=r.cash_sale_id) or (r.payment_request_id is not null and payment_request_id=r.payment_request_id);
   if not found or sale.status<>'paid' then raise exception 'Keine erstattbare Artikelliste.';end if;
   perform pg_advisory_xact_lock(hashtextextended(sale.shop_id::text,84736));
   for item in select product_id,quantity from public.shop_sale_items where sale_id=sale.id order by product_id loop
     update public.shop_products set stock_quantity=stock_quantity+item.quantity where id=item.product_id;
     if not found then raise exception 'Artikel fehlt.';end if;
     insert into public.shop_stock_movements(product_id,delta,reason,created_by) values(item.product_id,item.quantity,'refund',actor);
   end loop;
 end if;
 insert into sas_private.school_tax_refunds(record_id,actor_id,reason,restocked) values(r.id,actor,btrim(p_reason),p_restock);
 return jsonb_build_object('already_refunded',false,'record_id',r.id,'gross_cents',r.gross_cents,'tax_cents',r.tax_cents);
end $$;
create function public.admin_school_tax_cash_settle(p_record_ids uuid[],p_action text,p_note text) returns jsonb language plpgsql security definer set search_path='' as $$
declare r sas_private.school_tax_records%rowtype; actor uuid:=auth.uid(); n integer:=0; cents bigint:=0; affected integer;
begin
 if actor is null or not public.sas_is_admin() then raise exception 'Keine Administratorberechtigung.' using errcode='42501';end if;
 if p_record_ids is null or cardinality(p_record_ids) not between 1 and 200 or array_position(p_record_ids,null) is not null or p_action is null or p_action not in ('remit','return') or p_note is null or char_length(btrim(p_note)) not between 3 and 200 then raise exception 'Ungueltige Abrechnung.';end if;
 if (select count(distinct x) from unnest(p_record_ids) x)<>cardinality(p_record_ids) then raise exception 'Doppelte Belege.';end if;
 for r in select * from sas_private.school_tax_records where id=any(p_record_ids) order by id for update loop
   n:=n+1;
   if r.cash_sale_id is null or r.tax_cents<=0 then raise exception 'Kein abrechenbarer Barsteuerbeleg.';end if;
   if exists(select 1 from sas_private.school_tax_cash_movements where record_id=r.id and kind=p_action) then continue;end if;
   if p_action='remit' and exists(select 1 from sas_private.school_tax_refunds where record_id=r.id) then raise exception 'Stornierter Beleg.';end if;
   if p_action='return' and (not exists(select 1 from sas_private.school_tax_refunds where record_id=r.id) or not exists(select 1 from sas_private.school_tax_cash_movements where record_id=r.id and kind='remit')) then raise exception 'Keine rueckzahlbare Barsteuer.';end if;
   insert into sas_private.school_tax_cash_movements(record_id,kind,actor_id,note) values(r.id,p_action,actor,btrim(p_note));
   cents:=cents+r.tax_cents;
 end loop;
 if n<>cardinality(p_record_ids) then raise exception 'Beleg nicht gefunden.';end if;
 return jsonb_build_object('newly_recorded_cents',cents,'records_checked',n);
end $$;
create function public.admin_school_tax_overview(p_limit integer default 100,p_offset integer default 0) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.sas_is_admin() then raise exception 'Keine Administratorberechtigung.' using errcode='42501';end if;
 if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset<0 then raise exception 'Ungueltiger Seitenbereich.';end if;
 with entries as (
 select r.*,rf.record_id is not null as refunded,
 exists(select 1 from sas_private.school_tax_cash_movements m where m.record_id=r.id and m.kind='remit') as remitted,
 exists(select 1 from sas_private.school_tax_cash_movements m where m.record_id=r.id and m.kind='return') as returned
 from sas_private.school_tax_records r left join sas_private.school_tax_refunds rf on rf.record_id=r.id
 ), totals as (
 select count(*) as count,
 coalesce(sum(tax_cents) filter(where payment_request_id is not null and not refunded),0) as digital_cents,
 coalesce(sum(tax_cents) filter(where cash_sale_id is not null and remitted and not returned),0) as cash_received_cents,
 coalesce(sum(tax_cents) filter(where cash_sale_id is not null and not refunded and not remitted),0) as cash_due_cents,
 coalesce(sum(tax_cents) filter(where cash_sale_id is not null and refunded and remitted and not returned),0) as cash_return_due_cents
 from entries
 ), page as (
 select e.id,e.created_at,e.gross_cents,e.net_cents,e.tax_cents,e.rate_basis_points,e.refunded,e.remitted,e.returned,
 case when e.cash_sale_id is not null then 'cash' else 'qr' end as method,
 coalesce(ro.sas_number,'Verwaltung') as cashier,
 s.shop_id,coalesce(pl.name,'Allgemeine Kasse') as shop_name
 from entries e left join public.school_roster_members ro on ro.user_id=e.cashier_id
 left join public.shop_sales s on (e.cash_sale_id is not null and s.cash_sale_id=e.cash_sale_id) or (e.payment_request_id is not null and s.payment_request_id=e.payment_request_id)
 left join public.school_places pl on pl.id=s.shop_id
 order by e.created_at desc,e.id desc limit p_limit offset p_offset
 )
 select jsonb_build_object('settings',public.sas_school_tax_settings(),'totals',to_jsonb(totals),'records',coalesce((select jsonb_agg(to_jsonb(page) order by page.created_at desc,page.id desc) from page),'[]'::jsonb)) into result from totals;
 return result;
end $$;
create function public.my_school_tax_summary() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception 'Anmeldung erforderlich.' using errcode='42501';end if;
 return (select jsonb_build_object(
 'digital_tax_cents',coalesce(sum(r.tax_cents) filter(where r.payment_request_id is not null and f.record_id is null),0),
 'cash_due_cents',coalesce(sum(r.tax_cents) filter(where r.cash_sale_id is not null and f.record_id is null and m.record_id is null),0),
 'cash_return_due_cents',coalesce(sum(r.tax_cents) filter(where r.cash_sale_id is not null and f.record_id is not null and m.record_id is not null and b.record_id is null),0))
 from sas_private.school_tax_records r left join sas_private.school_tax_refunds f on f.record_id=r.id
 left join sas_private.school_tax_cash_movements m on m.record_id=r.id and m.kind='remit'
 left join sas_private.school_tax_cash_movements b on b.record_id=r.id and b.kind='return' where r.cashier_id=auth.uid());
end $$;
revoke all on function public.sas_school_tax_settings(),public.admin_set_school_tax(boolean,integer),public.admin_school_tax_refund(uuid,text,boolean,boolean),public.admin_school_tax_cash_settle(uuid[],text,text),public.admin_school_tax_overview(integer,integer),public.my_school_tax_summary() from public,anon,authenticated;
grant execute on function public.sas_school_tax_settings(),public.admin_set_school_tax(boolean,integer),public.admin_school_tax_refund(uuid,text,boolean,boolean),public.admin_school_tax_cash_settle(uuid[],text,text),public.admin_school_tax_overview(integer,integer),public.my_school_tax_summary() to authenticated;
