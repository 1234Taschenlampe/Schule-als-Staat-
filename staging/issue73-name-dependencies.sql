-- Run in an authorized database console. Output is schema metadata and counts only.
BEGIN READ ONLY;

SELECT n.nspname AS schema_name, p.proname AS routine_name,
       pg_get_function_identity_arguments(p.oid) AS arguments
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'sas_private', 'auth')
  AND p.prokind IN ('f', 'p')
  AND (
    p.proname IN ('decrypt_school_name', 'protect_roster_names', 'my_secure_school_name',
                  'admin_list_users', 'attendance_session_roster',
                  'confirm_school_verification_qr', 'review_school_verification_qr',
                  'school_role_find_students')
    OR p.prosrc ~* 'school_names_encrypted|decrypt_school_name|protect_roster_names|my_secure_school_name'
  )
ORDER BY 1, 2, 3;

SELECT d.deptype, pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_object
FROM pg_depend d
WHERE (d.refclassid = 'pg_class'::regclass
       AND d.refobjid = to_regclass('sas_private.school_names_encrypted'))
   OR (d.refclassid = 'pg_proc'::regclass AND d.refobjid IN (
      SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('sas_private', 'public')
        AND p.proname IN ('decrypt_school_name', 'protect_roster_names', 'my_secure_school_name')
   ))
ORDER BY 1, 2;

SELECT table_schema, table_name, column_name
FROM information_schema.columns
WHERE table_schema IN ('public', 'auth', 'sas_private', 'storage')
  AND column_name ~* '(name|metadata|payload|body|message|description|context|address)'
ORDER BY 1, 2, 3;

SELECT count(*) AS active_roster_count,
       count(*) FILTER (
           WHERE u.raw_user_meta_data ?| ARRAY['name', 'full_name', 'first_name', 'last_name',
                                                  'given_name', 'family_name', 'display_name']
       ) AS roster_accounts_with_name_metadata_keys,
       count(*) FILTER (
           WHERE u.raw_app_meta_data ?| ARRAY['name', 'full_name', 'first_name', 'last_name',
                                                 'given_name', 'family_name', 'display_name']
       ) AS roster_accounts_with_name_app_metadata_keys
FROM public.school_roster_members r
JOIN auth.users u ON u.id = r.user_id
WHERE r.active;

ROLLBACK;
