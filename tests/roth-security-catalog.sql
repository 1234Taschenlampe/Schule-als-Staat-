-- Read-only PostgreSQL catalog regression. No application rows, account claims
-- or credentials are selected; no application RPC is invoked. Run in an
-- authorized private SQL session. Live/staging app tests remain separate.
begin read only;

with app_tables as (
  select c.oid, c.relname, c.relrowsecurity
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p')
), required_triggers(relation_name, trigger_name, needs_deferral) as (
  values
    ('wallets','sas_student_preview_write_guard',false),
    ('payment_requests','sas_student_preview_write_guard',false),
    ('wallet_ledger','sas_student_preview_write_guard',false),
    ('cash_sales','sas_student_preview_write_guard',false),
    ('wallets','sas_verify_wallet_update',true),
    ('wallet_ledger','sas_verify_ledger_insert',true),
    ('wallet_ledger','sas_wallet_ledger_append_only',false),
    ('payment_requests','sas_audit_payment_requests',false),
    ('wallet_ledger','sas_audit_wallet_ledger',false),
    ('cash_sales','sas_audit_cash_sales',false),
    ('student_cards','guard_verified_school_card_identity',false)
), payment_rpcs(signature) as (
  values ('public.create_payment_request(integer,text)'),
    ('public.lookup_payment_request(uuid)'),
    ('public.settle_payment_request(uuid)'),
    ('public.shop_checkout(uuid,jsonb,text)'),
    ('public.record_cash_sale(integer,text)')
), result(check_name, passed) as (
  select 'public tables have RLS', count(*)>0 and bool_and(relrowsecurity) from app_tables
  union all
  select 'browser roles lack TRUNCATE', count(*)>0 and bool_and(
    not has_table_privilege('anon', oid, 'truncate') and
    not has_table_privilege('authenticated', oid, 'truncate')) from app_tables
  union all
  select 'payment RPCs exist with fixed search paths and no anonymous execution',
    count(*)=(select count(*) from payment_rpcs) and coalesce(bool_and(
      exists(select 1 from unnest(p.proconfig) as cfg(value) where cfg.value like 'search_path=%')
      and not has_function_privilege('anon',p.oid,'execute')),false)
    from payment_rpcs r join pg_catalog.pg_proc p on p.oid=to_regprocedure(r.signature)
  union all
  select 'payment and identity guards installed',
    not exists (
      select 1 from required_triggers r
      where not exists (
        select 1 from pg_catalog.pg_trigger t
        where t.tgrelid=to_regclass('public.' || r.relation_name)
          and t.tgname=r.trigger_name and not t.tgisinternal
          and t.tgenabled in ('O','A')
          and (not r.needs_deferral or t.tgdeferrable and t.tginitdeferred)
      )
    )
  union all
  select 'card design readable without exposing identity columns',
    has_column_privilege('authenticated','public.student_cards','design','select')
    and has_column_privilege('authenticated','public.student_cards','user_id','select')
    and not has_column_privilege('authenticated','public.student_cards','display_name','select')
    and not has_column_privilege('authenticated','public.student_cards','class_label','select')
    and not has_column_privilege('anon','public.student_cards','design','select')
)
select check_name, passed from result order by check_name;

rollback;
