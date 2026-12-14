
-- Price confirmation gates for new taxable requests. Legacy idempotency receipts remain replayable.
create function public.create_payment_request_tax(p_amount_cents integer,p_note text,p_expected_rate_basis_points integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); rate integer; r public.payment_requests%rowtype;
begin
 if actor is null or not exists(select 1 from public.profiles where id=actor and role in ('cashier','admin')) then raise exception 'Keine Kassenberechtigung.' using errcode='42501';end if;
 if p_amount_cents is null or p_amount_cents not between 1 and 1000000 then raise exception 'Ungueltiger Betrag.';end if;
 select case when enabled then rate_basis_points else 0 end into strict rate from public.shop_tax_configuration where singleton=true for share;
 if p_expected_rate_basis_points is distinct from rate then raise exception 'Steuersatz geaendert. Bitte Kasse neu laden.';end if;
 insert into public.payment_requests(cashier_id,amount_cents,note) values(actor,p_amount_cents,left(coalesce(p_note,''),140)) returning * into r;
 return jsonb_build_object('id',r.id,'amount_cents',r.amount_cents,'tax_net_cents',r.tax_net_cents,'tax_cents',r.tax_cents,'tax_rate_basis_points',r.tax_rate_basis_points,'note',r.note,'status',r.status,'expires_at',r.expires_at);
end $$;
create or replace function public.create_payment_request(p_amount_cents integer,p_note text default ''::text) returns uuid language plpgsql security definer set search_path='' as $$
declare receipt jsonb;
begin
 receipt:=public.create_payment_request_tax(p_amount_cents,p_note,0);
 return (receipt->>'id')::uuid;
end $$;
create function public.shop_checkout_tax_idempotent(p_shop_id uuid,p_items jsonb,p_method text,p_request_id uuid,p_expected_gross_cents integer,p_expected_rate_basis_points integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); request_hash bytea; result jsonb; rate integer;
begin
 if actor is null or public.shop_can_manage(p_shop_id) is distinct from true then raise exception 'Keine Shopberechtigung.' using errcode='42501';end if;
 if p_expected_gross_cents is null or p_expected_gross_cents not between 1 and 1000000 or p_expected_rate_basis_points is null or p_expected_rate_basis_points not between 0 and 10000 then raise exception 'Ungueltiger Endpreis.';end if;
 request_hash:=sha256(convert_to(jsonb_build_array(p_shop_id,p_items,p_method,p_expected_gross_cents,p_expected_rate_basis_points)::text,'UTF8'));
 result:=sas_sale_guard.replay(actor,'shop_checkout',p_request_id,request_hash);
 if result is not null then return result;end if;
 select case when enabled then rate_basis_points else 0 end into strict rate from public.shop_tax_configuration where singleton=true for share;
 if p_expected_rate_basis_points is distinct from rate then raise exception 'Steuersatz geaendert. Bitte Kasse neu laden.';end if;
 result:=public.shop_checkout(p_shop_id,p_items,p_method);
 if (result->>'amount_cents')::integer is distinct from p_expected_gross_cents or (result->>'tax_rate_basis_points')::integer is distinct from rate then raise exception 'Preis geaendert. Bitte Warenkorb aktualisieren.';end if;
 insert into sas_sale_guard.receipts values(actor,'shop_checkout',p_request_id,request_hash,result);
 return result;
end $$;
create or replace function public.shop_checkout_idempotent(p_shop_id uuid,p_items jsonb,p_method text,p_request_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); request_hash bytea; result jsonb; rate integer;
begin
 if actor is null or public.shop_can_manage(p_shop_id) is distinct from true then raise exception 'Keine Shopberechtigung.' using errcode='42501';end if;
 request_hash:=sha256(convert_to(jsonb_build_array(p_shop_id,p_items,p_method)::text,'UTF8'));
 result:=sas_sale_guard.replay(actor,'shop_checkout',p_request_id,request_hash);
 if result is not null then return result;end if;
 select case when enabled then rate_basis_points else 0 end into strict rate from public.shop_tax_configuration where singleton=true for share;
 if rate<>0 then raise exception 'Kasse aktualisieren: Steuer-Endpreis muss bestaetigt werden.';end if;
 result:=public.shop_checkout(p_shop_id,p_items,p_method);
 insert into sas_sale_guard.receipts values(actor,'shop_checkout',p_request_id,request_hash,result);
 return result;
end $$;
revoke all on function public.create_payment_request_tax(integer,text,integer),public.shop_checkout_tax_idempotent(uuid,jsonb,text,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.create_payment_request_tax(integer,text,integer),public.shop_checkout_tax_idempotent(uuid,jsonb,text,uuid,integer,integer) to authenticated;
revoke execute on function public.shop_checkout(uuid,jsonb,text) from public,anon,authenticated;
