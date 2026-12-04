-- Separate, irreversible migration for explicit review. Never place in automatic migrations.
-- Requires a successful local import, a verified cutover and separate written approval.
-- The approved operator sets issue73.local_import_verified and issue73.purge_approved
-- to 'yes' for that session, after documenting the evidence outside this repository.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $gate$
BEGIN
    IF current_setting('issue73.local_import_verified', true) IS DISTINCT FROM 'yes'
       OR current_setting('issue73.purge_approved', true) IS DISTINCT FROM 'yes' THEN
        RAISE EXCEPTION 'Issue 73: local import evidence and separate deletion approval required';
    END IF;
END
$gate$;

LOCK TABLE public.school_roster_members IN SHARE MODE;
LOCK TABLE sas_private.school_names_encrypted IN ACCESS EXCLUSIVE MODE;

DO $purge$
DECLARE
    removed bigint;
BEGIN
    -- SQL and PL/pgSQL bodies may refer to a table without a catalog dependency.
    -- Fail closed until prior reviewed changes have removed all known readers/writers.
    IF EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND p.prokind IN ('f', 'p')
          AND p.prosrc ~* 'school_names_encrypted|decrypt_school_name|protect_roster_names'
    ) OR EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.refclassid = 'pg_class'::regclass
          AND d.refobjid = 'sas_private.school_names_encrypted'::regclass
          AND d.deptype = 'n'
    ) THEN
        RAISE EXCEPTION 'Issue 73: remaining name-storage dependencies';
    END IF;

    IF (SELECT count(*) FROM public.school_roster_members WHERE active) <> 991
       OR (SELECT count(*) FROM sas_private.school_names_encrypted) <> 991
       OR (SELECT count(DISTINCT n.user_id)
           FROM sas_private.school_names_encrypted n
           JOIN public.school_roster_members r USING (user_id)
           WHERE r.active) <> 991
       OR EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'sas_private.school_names_encrypted'::regclass AND NOT tgisinternal
       )
       OR EXISTS (
           SELECT 1 FROM pg_rewrite
           WHERE ev_class = 'sas_private.school_names_encrypted'::regclass
       )
       OR EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE confrelid = 'sas_private.school_names_encrypted'::regclass AND contype = 'f'
       ) THEN
        RAISE EXCEPTION 'Issue 73: unexpected data shape or delete side effects';
    END IF;

    DELETE FROM ONLY sas_private.school_names_encrypted;
    GET DIAGNOSTICS removed = ROW_COUNT;
    IF removed <> 991 THEN
        RAISE EXCEPTION 'Issue 73: unexpected row count; transaction rolled back';
    END IF;
END
$purge$;

COMMIT;
