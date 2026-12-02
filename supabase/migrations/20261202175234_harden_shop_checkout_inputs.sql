-- Keep existing function ownership and EXECUTE grants, including any later checkout cutover.
-- No changes to student-preview policy, role assignments, or payment behavior.
begin;

-- Refuse to replace an unexpected deployed implementation. Compare only the
-- normalized SQL body; the migration must not undo newer live changes.
do $preflight$
declare
  v_body_hash text;
begin
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', '', 'g'))
    into v_body_hash
    from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.shop_checkout(uuid,jsonb,text)');

  if v_body_hash is null or v_body_hash not in (
    '469f443b6a6446b170b631ea484ad013', -- existing V16 baseline
    '9620495b1d6713f2a52b31e3eb6a89b9'  -- already hardened
  ) then
    raise exception 'Unexpected shop_checkout definition; review schema drift before this migration.';
  end if;
end
$preflight$;

create or replace function public.shop_checkout(p_shop_id uuid,p_items jsonb,p_method text)
returns jsonb language plpgsql security definer set search_path=''
as $$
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
 select case when enabled then rate_basis_points else 0 end into v_tax_rate from public.shop_tax_configuration where singleton=true;
 -- Prices are gross amounts: tax is informational and included, never charged twice.
 v_tax:=round(v_total::numeric*v_tax_rate/(10000+v_tax_rate))::integer;
 if p_method='cash' then
  insert into public.cash_sales(cashier_id,amount_cents,note) values(v_uid,v_total,'Artikelverkauf') returning id into v_cash;
 else
  insert into public.payment_requests(cashier_id,amount_cents,note) values(v_uid,v_total,'Artikelverkauf') returning id into v_req;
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
 return jsonb_build_object('sale_id',v_id,'amount_cents',v_total,'tax_cents',v_tax,'payment_request_id',v_req,'status',case when p_method='cash' then 'paid' else 'pending' end);
end;
$$;

commit;
