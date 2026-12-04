-- ==============================================================================
-- Taskly - Read-Only Migration 003 Live State & Parity Diagnostic
-- File: scripts/migration_003_live_state_diagnostic.sql
-- Reference: scripts/003_habit_streaks_schema.sql
-- ==============================================================================
-- Target Staging Project: dhuxdiqtxdogsmdbgpzd (verify connection target manually)
-- Strict Read-Only Guarantees:
--   1. Contains SELECT / CTE catalog queries ONLY (zero DDL, DML, or mutations).
--   2. Safe to run regardless of how many Migration 003 columns already exist
--      (existing data checks use to_jsonb() so absent columns never error).
--   3. Verifies exact object definitions (types, lengths, defaults, nullability,
--      validated CHECK expressions, index columns/order, function signature,
--      prosecdef, search_path, normalized PL/pgSQL body, function ACLs, trigger
--      timing/events/enabled state, RLS, all 16 policies, and table ACLs).
--   4. Outputs PASS, FAIL, or WARNING for every check plus classification:
--      FULLY APPLIED | PARTIALLY APPLIED | CONFLICTING | NOT APPLIED.
-- ==============================================================================

WITH
pub_nsp AS (
  SELECT oid AS nsp_oid
  FROM pg_catalog.pg_namespace
  WHERE nspname = 'public'
),

-- ----------------------------------------------------------------------------
-- 1. Expected Migration 003 Columns (11 columns across 3 tables)
-- ----------------------------------------------------------------------------
expected_cols(table_name, column_name, exp_type, exp_max_len, exp_nullable, exp_default_norm) AS (
  VALUES
    ('smart_routine_completions', 'status',              'character varying', 20,            'NO',  '''pending'''),
    ('smart_routine_completions', 'postponed_to',        'date',              NULL::integer, 'YES', NULL),
    ('smart_routine_completions', 'cancellation_reason', 'character varying', 100,           'YES', NULL),
    ('smart_routine_completions', 'updated_at',          'timestamptz',       NULL::integer, 'YES', NULL),
    ('smart_routine_reports',     'eligible_count',      'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'postponed_count',     'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'cancelled_count',     'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'postponed_routines',  'jsonb',             NULL::integer, 'NO',  '''[]'''),
    ('smart_routine_reports',     'cancelled_routines',  'jsonb',             NULL::integer, 'NO',  '''[]'''),
    ('smart_routine_reports',     'is_streak_qualified', 'boolean',           NULL::integer, 'NO',  'false'),
    ('smart_routine_settings',    'streak_threshold',    'integer',           NULL::integer, 'NO',  '80')
),
col_raw AS (
  SELECT
    ec.*,
    c.data_type,
    c.udt_name,
    c.character_maximum_length,
    c.is_nullable,
    c.column_default,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text|jsonb|date|timestamp with time zone)', '', 'g'),
      '\s+', '', 'g'
    ) AS actual_default_norm
  FROM expected_cols ec
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = ec.table_name
   AND c.column_name = ec.column_name
),
col_checks AS (
  SELECT
    '1_COLUMN'::text AS section,
    'public.' || table_name || '.' || column_name AS object_name,
    format(
      'type=%s%s nullable=%s default=%s',
      exp_type,
      COALESCE('(' || exp_max_len || ')', ''),
      exp_nullable,
      COALESCE(exp_default_norm, 'NULL')
    ) AS expected_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      ELSE format(
        'type=%s(udt=%s)%s nullable=%s default=%s',
        data_type,
        udt_name,
        COALESCE('(' || character_maximum_length || ')', ''),
        is_nullable,
        COALESCE(actual_default_norm, 'NULL')
      )
    END AS actual_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      WHEN (exp_type = 'timestamptz' AND udt_name IS DISTINCT FROM 'timestamptz')
        OR (exp_type <> 'timestamptz' AND data_type IS DISTINCT FROM exp_type)
        OR (exp_max_len IS NOT NULL AND character_maximum_length IS DISTINCT FROM exp_max_len)
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (exp_default_norm IS NOT NULL AND actual_default_norm IS DISTINCT FROM exp_default_norm)
        OR (exp_default_norm IS NULL AND actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN data_type IS NULL THEN 'WARNING'
      WHEN (exp_type = 'timestamptz' AND udt_name IS DISTINCT FROM 'timestamptz')
        OR (exp_type <> 'timestamptz' AND data_type IS DISTINCT FROM exp_type)
        OR (exp_max_len IS NOT NULL AND character_maximum_length IS DISTINCT FROM exp_max_len)
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (exp_default_norm IS NOT NULL AND actual_default_norm IS DISTINCT FROM exp_default_norm)
        OR (exp_default_norm IS NULL AND actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM col_raw
),

-- ----------------------------------------------------------------------------
-- 2. Expected Migration 003 CHECK Constraints (validated + exact clause check)
-- ----------------------------------------------------------------------------
expected_checks(table_name, constraint_name, def_regex, expected_desc) AS (
  VALUES
    (
      'smart_routine_completions',
      'chk_smart_completions_status',
      'status.*(ANY.*ARRAY.*completed.*pending.*postponed.*cancelled|IN.*completed.*pending.*postponed.*cancelled)',
      'VALIDATED CHECK (status IN (completed, pending, postponed, cancelled))'
    ),
    (
      'smart_routine_settings',
      'chk_smart_settings_streak_threshold',
      'streak_threshold.*>=.*1.*streak_threshold.*<=.*100',
      'VALIDATED CHECK (streak_threshold >= 1 AND streak_threshold <= 100)'
    )
),
constraint_checks AS (
  SELECT
    '2_CONSTRAINT'::text AS section,
    'public.' || ek.table_name || '.' || ek.constraint_name AS object_name,
    ek.expected_desc AS expected_state,
    CASE
      WHEN con.oid IS NULL THEN 'MISSING'
      ELSE format('validated=%s def=%s', con.convalidated, pg_catalog.pg_get_constraintdef(con.oid, true))
    END AS actual_state,
    CASE
      WHEN con.oid IS NULL THEN 'MISSING'
      WHEN con.convalidated IS DISTINCT FROM true
        OR pg_catalog.pg_get_constraintdef(con.oid, true) !~* ek.def_regex
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN con.oid IS NULL THEN 'WARNING'
      WHEN con.convalidated IS DISTINCT FROM true
        OR pg_catalog.pg_get_constraintdef(con.oid, true) !~* ek.def_regex
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM expected_checks ek
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class t
    ON t.relnamespace = pn.nsp_oid
   AND t.relname = ek.table_name
   AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint con
    ON con.conrelid = t.oid
   AND con.conname = ek.constraint_name
   AND con.contype = 'c'
),

-- ----------------------------------------------------------------------------
-- 3. Expected Migration 003 Indexes (table, validity, readiness, keys, ASC/DESC)
-- ----------------------------------------------------------------------------
expected_indexes(table_name, index_name, exp_cols, exp_desc, expected_desc) AS (
  VALUES
    (
      'smart_routine_completions',
      'idx_smart_completions_user_date_status',
      ARRAY['user_id', 'date', 'status']::name[],
      ARRAY[false, false, false]::boolean[],
      '(user_id ASC, date ASC, status ASC) valid+ready non-expr non-partial'
    ),
    (
      'smart_routine_reports',
      'idx_smart_reports_user_streak',
      ARRAY['user_id', 'is_streak_qualified', 'date']::name[],
      ARRAY[false, false, true]::boolean[],
      '(user_id ASC, is_streak_qualified ASC, date DESC) valid+ready non-expr non-partial'
    )
),
idx_raw AS (
  SELECT
    ei.*,
    c.oid AS idx_oid,
    t.relname AS actual_table,
    i.indisvalid,
    i.indisready,
    (i.indexprs IS NOT NULL) AS has_expr,
    (i.indpred IS NOT NULL) AS has_pred,
    i.indnkeyatts::int AS nkeyatts,
    i.indnatts::int AS natts,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS actual_cols,
    ARRAY(
      SELECT ((k.opt & 1) = 1)
      FROM pg_catalog.unnest(i.indoption) WITH ORDINALITY AS k(opt, ord)
      ORDER BY k.ord
    ) AS actual_desc
  FROM expected_indexes ei
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid
   AND c.relname = ei.index_name
   AND c.relkind = 'i'
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid
  LEFT JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
),
index_checks AS (
  SELECT
    '3_INDEX'::text AS section,
    'public.' || index_name AS object_name,
    'table=' || table_name || ' ' || expected_desc AS expected_state,
    CASE
      WHEN idx_oid IS NULL THEN 'MISSING'
      ELSE format(
        'table=%s valid=%s ready=%s expr=%s pred=%s nkey=%s natts=%s cols=%s desc=%s',
        actual_table, indisvalid, indisready, has_expr, has_pred, nkeyatts, natts, actual_cols, actual_desc
      )
    END AS actual_state,
    CASE
      WHEN idx_oid IS NULL THEN 'MISSING'
      WHEN actual_table IS DISTINCT FROM table_name
        OR indisvalid IS DISTINCT FROM true
        OR indisready IS DISTINCT FROM true
        OR has_expr IS DISTINCT FROM false
        OR has_pred IS DISTINCT FROM false
        OR nkeyatts IS DISTINCT FROM 3
        OR natts IS DISTINCT FROM 3
        OR actual_cols IS DISTINCT FROM exp_cols
        OR actual_desc IS DISTINCT FROM exp_desc
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN idx_oid IS NULL THEN 'WARNING'
      WHEN actual_table IS DISTINCT FROM table_name
        OR indisvalid IS DISTINCT FROM true
        OR indisready IS DISTINCT FROM true
        OR has_expr IS DISTINCT FROM false
        OR has_pred IS DISTINCT FROM false
        OR nkeyatts IS DISTINCT FROM 3
        OR natts IS DISTINCT FROM 3
        OR actual_cols IS DISTINCT FROM exp_cols
        OR actual_desc IS DISTINCT FROM exp_desc
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM idx_raw
),

-- ----------------------------------------------------------------------------
-- 4. Expected Trigger Function public.fn_sync_smart_completion_status()
-- ----------------------------------------------------------------------------
fn_candidates AS (
  SELECT
    p.oid,
    p.pronargs,
    p.prorettype,
    p.prosecdef,
    p.proconfig,
    p.proowner,
    p.proacl,
    regexp_replace(lower(regexp_replace(p.prosrc, '--[^\n]*', '', 'g')), '\s+', '', 'g') AS norm_body,
    'beginiftg_op=''insert''thenifnew.status=''completed''thennew.completed:=true;elsifnew.statusin(''postponed'',''cancelled'')thennew.completed:=false;elsifnew.completed=trueand(new.statusisnullornew.status=''pending'')thennew.status:=''completed'';elsenew.completed:=false;endif;elsiftg_op=''update''thenifnew.statusisdistinctfromold.statusthennew.completed:=(new.status=''completed'');elsifnew.completedisdistinctfromold.completedthenifnew.completed=truethennew.status:=''completed'';elsifnew.status=''completed''thennew.status:=''pending'';endif;elseifnew.status=''completed''andnew.completed=falsethennew.completed:=true;elsifnew.statusin(''pending'',''postponed'',''cancelled'')andnew.completed=truethennew.completed:=false;endif;endif;endif;iftg_op=''update''thennew.updated_at:=now();endif;returnnew;end;'::text AS exp_body,
    ARRAY(
      SELECT DISTINCT
        (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END) || ':' || a.privilege_type
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.privilege_type = 'EXECUTE'
        AND (a.grantee = 0 OR r.rolname IN ('anon', 'authenticated'))
      ORDER BY 1
    ) AS bad_exec_grants
  FROM pg_catalog.pg_proc p
  CROSS JOIN pub_nsp pn
  WHERE p.pronamespace = pn.nsp_oid
    AND p.proname = 'fn_sync_smart_completion_status'
),
fn_summary AS (
  SELECT COUNT(*) AS fn_count FROM fn_candidates
),
function_checks AS (
  SELECT
    '4_FUNCTION'::text AS section,
    'public.fn_sync_smart_completion_status()'::text AS object_name,
    'count=1 nargs=0 returns=trigger secdef=false search_path="pg_catalog, pg_temp" exact_body bad_exec=[]'::text AS expected_state,
    CASE
      WHEN (SELECT fn_count FROM fn_summary) = 0 THEN 'MISSING'
      WHEN (SELECT fn_count FROM fn_summary) > 1 THEN format('OVERLOADED count=%s', (SELECT fn_count FROM fn_summary))
      ELSE (
        SELECT format(
          'count=1 nargs=%s returns=%s secdef=%s proconfig=%s body_match=%s bad_exec=%s',
          pronargs,
          prorettype::regtype::text,
          prosecdef,
          COALESCE(proconfig::text, 'NULL'),
          (norm_body = exp_body),
          COALESCE(bad_exec_grants::text, '{}')
        )
        FROM fn_candidates LIMIT 1
      )
    END AS actual_state,
    CASE
      WHEN (SELECT fn_count FROM fn_summary) = 0 THEN 'MISSING'
      WHEN (SELECT fn_count FROM fn_summary) > 1 THEN 'CONFLICT'
      WHEN EXISTS (
        SELECT 1 FROM fn_candidates
        WHERE pronargs IS DISTINCT FROM 0
           OR prorettype IS DISTINCT FROM 'trigger'::regtype
           OR prosecdef IS DISTINCT FROM false
           OR proconfig IS NULL
           OR NOT ('search_path=pg_catalog, pg_temp' = ANY(proconfig))
           OR norm_body IS DISTINCT FROM exp_body
           OR COALESCE(array_length(bad_exec_grants, 1), 0) > 0
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN (SELECT fn_count FROM fn_summary) = 0 THEN 'WARNING'
      WHEN (SELECT fn_count FROM fn_summary) > 1 THEN 'FAIL'
      WHEN EXISTS (
        SELECT 1 FROM fn_candidates
        WHERE pronargs IS DISTINCT FROM 0
           OR prorettype IS DISTINCT FROM 'trigger'::regtype
           OR prosecdef IS DISTINCT FROM false
           OR proconfig IS NULL
           OR NOT ('search_path=pg_catalog, pg_temp' = ANY(proconfig))
           OR norm_body IS DISTINCT FROM exp_body
           OR COALESCE(array_length(bad_exec_grants, 1), 0) > 0
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
),

-- ----------------------------------------------------------------------------
-- 5. Expected Trigger trg_sync_smart_completion_status
-- ----------------------------------------------------------------------------
trg_raw AS (
  SELECT
    cl.relname AS table_name,
    tr.tgenabled,
    p.proname AS func_name,
    pg_catalog.pg_get_triggerdef(tr.oid, true) AS trg_def
  FROM pg_catalog.pg_trigger tr
  JOIN pg_catalog.pg_class cl ON cl.oid = tr.tgrelid
  CROSS JOIN pub_nsp pn
  JOIN pg_catalog.pg_proc p ON p.oid = tr.tgfoid
  WHERE cl.relnamespace = pn.nsp_oid
    AND tr.tgname = 'trg_sync_smart_completion_status'
    AND NOT tr.tgisinternal
),
trigger_checks AS (
  SELECT
    '5_TRIGGER'::text AS section,
    'trg_sync_smart_completion_status'::text AS object_name,
    'table=smart_routine_completions enabled=O func=fn_sync_smart_completion_status BEFORE INSERT OR UPDATE FOR EACH ROW'::text AS expected_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM trg_raw) THEN 'MISSING'
      ELSE (
        SELECT string_agg(
          format('table=%s enabled=%s func=%s def=%s', table_name, tgenabled, func_name, trg_def),
          ' | '
        )
        FROM trg_raw
      )
    END AS actual_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM trg_raw) THEN 'MISSING'
      WHEN (SELECT COUNT(*) FROM trg_raw) <> 1
        OR EXISTS (
          SELECT 1 FROM trg_raw
          WHERE table_name IS DISTINCT FROM 'smart_routine_completions'
             OR tgenabled IS DISTINCT FROM 'O'
             OR func_name IS DISTINCT FROM 'fn_sync_smart_completion_status'
             OR trg_def !~* 'BEFORE INSERT OR UPDATE'
             OR trg_def !~* 'FOR EACH ROW'
        ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM trg_raw) THEN 'WARNING'
      WHEN (SELECT COUNT(*) FROM trg_raw) <> 1
        OR EXISTS (
          SELECT 1 FROM trg_raw
          WHERE table_name IS DISTINCT FROM 'smart_routine_completions'
             OR tgenabled IS DISTINCT FROM 'O'
             OR func_name IS DISTINCT FROM 'fn_sync_smart_completion_status'
             OR trg_def !~* 'BEFORE INSERT OR UPDATE'
             OR trg_def !~* 'FOR EACH ROW'
        ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
),

-- ----------------------------------------------------------------------------
-- 6. RLS, Exact Table ACLs & Policies across the 4 Smart Lists Tables
-- ----------------------------------------------------------------------------
smart_tables(table_name) AS (
  VALUES
    ('smart_routines'),
    ('smart_routine_completions'),
    ('smart_routine_reports'),
    ('smart_routine_settings')
),
rls_acl_raw AS (
  SELECT
    st.table_name,
    c.oid AS tbl_oid,
    c.relrowsecurity,
    c.relforcerowsecurity,
    (SELECT COUNT(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = st.table_name) AS pol_count,
    (
      SELECT ARRAY_AGG(DISTINCT a.privilege_type ORDER BY a.privilege_type)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated'
    ) AS auth_privs,
    (
      SELECT COUNT(*)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated' AND a.is_grantable = true
    ) AS auth_grantable,
    (
      SELECT COUNT(*)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.grantee = 0 OR r.rolname = 'anon'
    ) AS unauth_acl_privs,
    (
      SELECT COUNT(*)
      FROM information_schema.role_table_grants rtg
      WHERE rtg.table_schema = 'public'
        AND rtg.table_name = st.table_name
        AND rtg.grantee IN ('anon', 'PUBLIC')
    ) AS unauth_info_privs
  FROM smart_tables st
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid
   AND c.relname = st.table_name
   AND c.relkind = 'r'
),
rls_acl_checks AS (
  SELECT
    '6_RLS_AND_ACL'::text AS section,
    'public.' || table_name AS object_name,
    'rls=true forced=false policies=4 auth=[DELETE,INSERT,SELECT,UPDATE] grantable=0 anon_public=0'::text AS expected_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'TABLE MISSING'
      ELSE format(
        'rls=%s forced=%s policies=%s auth=%s grantable=%s anon_public_acl=%s anon_public_info=%s',
        relrowsecurity, relforcerowsecurity, pol_count,
        COALESCE(auth_privs::text, '{}'), auth_grantable, unauth_acl_privs, unauth_info_privs
      )
    END AS actual_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'MISSING'
      WHEN relrowsecurity IS DISTINCT FROM true
        OR relforcerowsecurity IS DISTINCT FROM false
        OR pol_count IS DISTINCT FROM 4
        OR auth_privs IS DISTINCT FROM ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
        OR auth_grantable > 0
        OR unauth_acl_privs > 0
        OR unauth_info_privs > 0
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'FAIL'
      WHEN relrowsecurity IS DISTINCT FROM true
        OR relforcerowsecurity IS DISTINCT FROM false
        OR pol_count IS DISTINCT FROM 4
        OR auth_privs IS DISTINCT FROM ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
        OR auth_grantable > 0
        OR unauth_acl_privs > 0
        OR unauth_info_privs > 0
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM rls_acl_raw
),
expected_policies(table_name, policy_name, cmd, check_qual, check_with_check) AS (
  VALUES
    ('smart_routines',            'smart_routines_select_policy',    'SELECT', true,  false),
    ('smart_routines',            'smart_routines_insert_policy',    'INSERT', false, true),
    ('smart_routines',            'smart_routines_update_policy',    'UPDATE', true,  true),
    ('smart_routines',            'smart_routines_delete_policy',    'DELETE', true,  false),
    ('smart_routine_completions', 'smart_completions_select_policy', 'SELECT', true,  false),
    ('smart_routine_completions', 'smart_completions_insert_policy', 'INSERT', false, true),
    ('smart_routine_completions', 'smart_completions_update_policy', 'UPDATE', true,  true),
    ('smart_routine_completions', 'smart_completions_delete_policy', 'DELETE', true,  false),
    ('smart_routine_reports',     'smart_reports_select_policy',     'SELECT', true,  false),
    ('smart_routine_reports',     'smart_reports_insert_policy',     'INSERT', false, true),
    ('smart_routine_reports',     'smart_reports_update_policy',     'UPDATE', true,  true),
    ('smart_routine_reports',     'smart_reports_delete_policy',     'DELETE', true,  false),
    ('smart_routine_settings',    'smart_settings_select_policy',    'SELECT', true,  false),
    ('smart_routine_settings',    'smart_settings_insert_policy',    'INSERT', false, true),
    ('smart_routine_settings',    'smart_settings_update_policy',    'UPDATE', true,  true),
    ('smart_routine_settings',    'smart_settings_delete_policy',    'DELETE', true,  false)
),
policy_checks AS (
  SELECT
    '7_POLICY'::text AS section,
    ep.table_name || '.' || ep.policy_name AS object_name,
    format('cmd=%s PERMISSIVE roles={authenticated} auth.uid()=user_id', ep.cmd) AS expected_state,
    CASE
      WHEN p.policyname IS NULL THEN 'MISSING'
      ELSE format(
        'cmd=%s %s roles=%s qual=%s with_check=%s',
        p.cmd, p.permissive, p.roles::text, COALESCE(p.qual, 'NULL'), COALESCE(p.with_check, 'NULL')
      )
    END AS actual_state,
    CASE
      WHEN p.policyname IS NULL THEN 'MISSING'
      WHEN p.cmd IS DISTINCT FROM ep.cmd
        OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
        OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name]
        OR (ep.check_qual AND (p.qual IS NULL OR regexp_replace(lower(p.qual), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_qual AND p.qual IS NOT NULL)
        OR (ep.check_with_check AND (p.with_check IS NULL OR regexp_replace(lower(p.with_check), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_with_check AND p.with_check IS NOT NULL)
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN p.policyname IS NULL THEN 'FAIL'
      WHEN p.cmd IS DISTINCT FROM ep.cmd
        OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
        OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name]
        OR (ep.check_qual AND (p.qual IS NULL OR regexp_replace(lower(p.qual), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_qual AND p.qual IS NOT NULL)
        OR (ep.check_with_check AND (p.with_check IS NULL OR regexp_replace(lower(p.with_check), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_with_check AND p.with_check IS NOT NULL)
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM expected_policies ep
  LEFT JOIN pg_policies p
    ON p.schemaname = 'public'
   AND p.tablename = ep.table_name
   AND p.policyname = ep.policy_name
  UNION ALL
  SELECT
    '7_POLICY_UNEXPECTED'::text AS section,
    p.tablename || '.' || p.policyname AS object_name,
    '0 unexpected policies'::text AS expected_state,
    format('cmd=%s roles=%s qual=%s', p.cmd, p.roles::text, COALESCE(p.qual, 'NULL')) AS actual_state,
    'CONFLICT'::text AS definition_state,
    'FAIL'::text AS status
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings')
    AND NOT EXISTS (
      SELECT 1 FROM expected_policies ep
      WHERE ep.table_name = p.tablename AND ep.policy_name = p.policyname
    )
),

-- ----------------------------------------------------------------------------
-- 8. Existing Data Compatibility (schema-safe via to_jsonb)
-- ----------------------------------------------------------------------------
comp_data AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE (to_jsonb(c) ->> 'completed') = 'true' AND (to_jsonb(c) ->> 'status') IS DISTINCT FROM 'completed') AS unsynced_completed,
    COUNT(*) FILTER (WHERE (to_jsonb(c) ->> 'status') IN ('postponed', 'cancelled') AND (to_jsonb(c) ->> 'completed') = 'true') AS invalid_true_on_postponed_cancelled,
    COUNT(*) FILTER (WHERE (to_jsonb(c) ->> 'status') IS NULL OR (to_jsonb(c) ->> 'status') NOT IN ('completed', 'pending', 'postponed', 'cancelled')) AS invalid_or_null_status,
    COUNT(*) FILTER (WHERE c.date !~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$') AS non_iso_dates
  FROM public.smart_routine_completions c
),
rep_data AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (
      WHERE (CASE WHEN (to_jsonb(r) ->> 'eligible_count') ~ '^-?\d+$' THEN (to_jsonb(r) ->> 'eligible_count')::int ELSE 0 END) = 0
        AND r.total_routines > 0
        AND (CASE WHEN (to_jsonb(r) ->> 'cancelled_count') ~ '^-?\d+$' THEN (to_jsonb(r) ->> 'cancelled_count')::int ELSE 0 END) = 0
        AND (CASE WHEN (to_jsonb(r) ->> 'postponed_count') ~ '^-?\d+$' THEN (to_jsonb(r) ->> 'postponed_count')::int ELSE 0 END) = 0
    ) AS needs_003_report_backfill,
    COUNT(*) FILTER (
      WHERE (to_jsonb(r) ->> 'is_streak_qualified') = 'true'
        AND (
          r.completed_count = 0
          OR (CASE WHEN (to_jsonb(r) ->> 'eligible_count') ~ '^-?\d+$' THEN (to_jsonb(r) ->> 'eligible_count')::int ELSE 0 END) = 0
        )
    ) AS invalid_streak_qualified
  FROM public.smart_routine_reports r
),
set_data AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (
      WHERE NOT ((to_jsonb(s) ->> 'streak_threshold') ~ '^\d+$')
         OR (to_jsonb(s) ->> 'streak_threshold')::int < 1
         OR (to_jsonb(s) ->> 'streak_threshold')::int > 100
    ) AS out_of_range_threshold
  FROM public.smart_routine_settings s
),
data_checks AS (
  SELECT
    '8_DATA_COMPAT'::text AS section,
    'smart_routine_completions'::text AS object_name,
    'unsynced=0 bad_true=0 bad_status=0 non_iso=0'::text AS expected_state,
    format(
      'rows=%s unsynced=%s bad_true=%s bad_status=%s non_iso=%s',
      total_rows, unsynced_completed, invalid_true_on_postponed_cancelled, invalid_or_null_status, non_iso_dates
    ) AS actual_state,
    CASE
      WHEN invalid_true_on_postponed_cancelled > 0 OR non_iso_dates > 0 THEN 'CONFLICT'
      WHEN unsynced_completed > 0 OR invalid_or_null_status > 0 THEN 'WARNING'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN invalid_true_on_postponed_cancelled > 0 OR non_iso_dates > 0 THEN 'FAIL'
      WHEN unsynced_completed > 0 OR invalid_or_null_status > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status
  FROM comp_data
  UNION ALL
  SELECT
    '8_DATA_COMPAT'::text,
    'smart_routine_reports'::text,
    'needs_backfill=0 invalid_streak_qualified=0'::text,
    format('rows=%s needs_backfill=%s invalid_streak_qualified=%s', total_rows, needs_003_report_backfill, invalid_streak_qualified),
    CASE
      WHEN invalid_streak_qualified > 0 THEN 'CONFLICT'
      WHEN needs_003_report_backfill > 0 THEN 'WARNING'
      ELSE 'MATCH'
    END,
    CASE
      WHEN invalid_streak_qualified > 0 THEN 'FAIL'
      WHEN needs_003_report_backfill > 0 THEN 'WARNING'
      ELSE 'PASS'
    END
  FROM rep_data
  UNION ALL
  SELECT
    '8_DATA_COMPAT'::text,
    'smart_routine_settings'::text,
    'out_of_range_threshold=0'::text,
    format('rows=%s out_of_range_threshold=%s', total_rows, out_of_range_threshold),
    CASE
      WHEN out_of_range_threshold > 0 THEN 'WARNING'
      ELSE 'MATCH'
    END,
    CASE
      WHEN out_of_range_threshold > 0 THEN 'WARNING'
      ELSE 'PASS'
    END
  FROM set_data
),

-- ----------------------------------------------------------------------------
-- 9. Combined Results & Overall Classification
-- ----------------------------------------------------------------------------
all_checks AS (
  SELECT * FROM col_checks
  UNION ALL SELECT * FROM constraint_checks
  UNION ALL SELECT * FROM index_checks
  UNION ALL SELECT * FROM function_checks
  UNION ALL SELECT * FROM trigger_checks
  UNION ALL SELECT * FROM rls_acl_checks
  UNION ALL SELECT * FROM policy_checks
  UNION ALL SELECT * FROM data_checks
),
m003_core AS (
  SELECT * FROM all_checks
  WHERE section IN ('1_COLUMN', '2_CONSTRAINT', '3_INDEX', '4_FUNCTION', '5_TRIGGER')
),
classification_calc AS (
  SELECT
    (SELECT COUNT(*) FROM m003_core WHERE definition_state = 'MATCH') AS core_match,
    (SELECT COUNT(*) FROM m003_core WHERE definition_state = 'MISSING') AS core_missing,
    (SELECT COUNT(*) FROM m003_core WHERE definition_state = 'CONFLICT') AS core_conflict,
    (SELECT COUNT(*) FROM all_checks WHERE section IN ('6_RLS_AND_ACL', '7_POLICY', '7_POLICY_UNEXPECTED') AND status = 'FAIL') AS security_fail,
    (SELECT COUNT(*) FROM all_checks WHERE section = '8_DATA_COMPAT' AND status = 'FAIL') AS data_fail,
    (SELECT COUNT(*) FROM all_checks WHERE section = '8_DATA_COMPAT' AND status = 'WARNING') AS data_warning
),
summary_row AS (
  SELECT
    '0_SUMMARY'::text AS section,
    'MIGRATION_003_DIAGNOSTIC'::text AS object_name,
    'All 17 Migration 003 objects + RLS, 16 policies & ACLs match scripts/003_habit_streaks_schema.sql'::text AS expected_state,
    format(
      'classification=%s core_match=%s/17 core_missing=%s core_conflict=%s security_fail=%s data_fail=%s data_warning=%s',
      CASE
        WHEN core_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'CONFLICTING'
        WHEN core_match = 0 AND core_missing = 17 THEN 'NOT APPLIED'
        WHEN core_missing = 0 AND core_match = 17 THEN 'FULLY APPLIED'
        ELSE 'PARTIALLY APPLIED'
      END,
      core_match, core_missing, core_conflict, security_fail, data_fail, data_warning
    ) AS actual_state,
    CASE
      WHEN core_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'CONFLICTING'
      WHEN core_match = 0 AND core_missing = 17 THEN 'NOT APPLIED'
      WHEN core_missing = 0 AND core_match = 17 THEN 'FULLY APPLIED'
      ELSE 'PARTIALLY APPLIED'
    END AS definition_state,
    CASE
      WHEN core_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'FAIL'
      WHEN core_missing > 0 AND core_match > 0 THEN 'FAIL'
      WHEN core_match = 0 AND core_missing = 17 THEN 'WARNING'
      WHEN data_warning > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status
  FROM classification_calc
)
SELECT * FROM summary_row
UNION ALL
SELECT * FROM all_checks
ORDER BY section, object_name;
