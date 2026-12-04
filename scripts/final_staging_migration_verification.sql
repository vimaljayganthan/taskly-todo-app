-- ==============================================================================
-- Taskly - Consolidated Read-Only Final Staging Migration Verification
-- File: scripts/final_staging_migration_verification.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 14+) — ref: dhuxdiqtxdogsmdbgpzd
-- Expected Staging URL:   https://dhuxdiqtxdogsmdbgpzd.supabase.co
-- Production Ref (FORBIDDEN — NEVER TARGET): liucmamlownxfshnaxtc
--
-- Verifies live staging database state after applying:
--   1. scripts/staging_base_todos_schema.sql
--   2. scripts/001_multi_user_isolation.sql (and 001 privilege lockdown)
--   3. scripts/002_smart_lists_schema.sql
--   4. scripts/003_habit_streaks_schema.sql
--   5. scripts/004_streak_reset_and_carry_forward.sql
--   6. scripts/005_smart_routine_title_override.sql
--   7. scripts/010_smart_lists_adapter_columns.sql
--   8. scripts/011_todo_backup_completed_at.sql
--   9. scripts/012_todo_tombstones.sql
--
-- Confirms independence from excluded scripts:
--   - scripts/002_import_historical_tasks.sql
--   - scripts/004_daily_report_scheduler_schema.sql
--   - scripts/006_smart_routine_deletion_safety.sql
--   - Migrations 007 (customer support), 008 (push notifications), 009 (support hardening)
--
-- Strict Read-Only Guarantees:
--   - Single SELECT / WITH catalog & safe data query only.
--   - Zero state-mutating SQL commands or transaction control blocks.
--   - Zero unsafe ::DATE casts on unvalidated VARCHAR(10) columns.
--   - Inspects column data safely via to_jsonb() + regex/calendar arithmetic.
--
-- Output Schema:
--   check_name | expected | actual | status | evidence
--   Statuses: PASS, FAIL, WARNING
--   Final row: 99_FINAL_VERIFICATION_SUMMARY with total PASS, FAIL, and WARNING counts.
-- ==============================================================================

WITH
pub_nsp AS (
  SELECT oid AS nsp_oid
  FROM pg_catalog.pg_namespace
  WHERE nspname = 'public'
),

-- ============================================================================
-- 0. Session Environment & Production-Safety Sanity Check
-- ============================================================================
env_context AS (
  SELECT
    current_database() AS db_name,
    current_user AS sql_user,
    version() AS pg_version,
    NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.target_project_ref', true), '')), '') AS s_target_ref,
    NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.expected_supabase_ref', true), '')), '') AS s_expected_ref,
    NULLIF(btrim(COALESCE(pg_catalog.current_setting('app.supabase_project_ref', true), '')), '') AS s_app_ref,
    NULLIF(btrim(COALESCE(pg_catalog.current_setting('supabase.project_ref', true), '')), '') AS s_sb_ref,
    NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('taskly.env', true), ''))), '') AS s_taskly_env,
    NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('app.environment', true), ''))), '') AS s_app_env
),
env_checks AS (
  SELECT
    10 AS sort_group,
    '00_env_and_prod_guard'::text AS check_name,
    'Not targeted to forbidden prod ref (liucmamlownxfshnaxtc) or production env; verify staging ref dhuxdiqtxdogsmdbgpzd in Supabase SQL Editor'::text AS expected,
    format(
      'db=%s user=%s taskly.env=%s app.env=%s refs=(target=%s, expected=%s, app=%s, sb=%s)',
      db_name,
      sql_user,
      COALESCE(s_taskly_env, '<unset>'),
      COALESCE(s_app_env, '<unset>'),
      COALESCE(s_target_ref, '<unset>'),
      COALESCE(s_expected_ref, '<unset>'),
      COALESCE(s_app_ref, '<unset>'),
      COALESCE(s_sb_ref, '<unset>')
    ) AS actual,
    CASE
      WHEN 'liucmamlownxfshnaxtc' IN (s_target_ref, s_expected_ref, s_app_ref, s_sb_ref)
        OR s_taskly_env = 'production'
        OR s_app_env = 'production'
        THEN 'FAIL'
      WHEN (s_target_ref IS NOT NULL AND s_target_ref <> 'dhuxdiqtxdogsmdbgpzd')
        OR (s_expected_ref IS NOT NULL AND s_expected_ref <> 'dhuxdiqtxdogsmdbgpzd')
        OR (s_app_ref IS NOT NULL AND s_app_ref <> 'dhuxdiqtxdogsmdbgpzd')
        OR (s_sb_ref IS NOT NULL AND s_sb_ref <> 'dhuxdiqtxdogsmdbgpzd')
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('pg=%s | note=custom GUCs are session-scoped and not authoritative Supabase project proof; confirm dhuxdiqtxdogsmdbgpzd URL manually', split_part(pg_version, ' on ', 1)) AS evidence
  FROM env_context
),

-- ============================================================================
-- 1. Required Ordinary Tables (Base, 002, 012)
-- ============================================================================
expected_tables(table_name, origin) AS (
  VALUES
    ('todos',                     'Base + 001 + 011'),
    ('smart_routines',            '002 + 010'),
    ('smart_routine_completions', '002 + 003 + 004 + 005'),
    ('smart_routine_reports',     '002 + 003 + 010'),
    ('smart_routine_settings',    '002 + 003 + 004 + 010'),
    ('todo_tombstones',           '012')
),
table_checks AS (
  SELECT
    100 AS sort_group,
    '01_table:public.' || et.table_name AS check_name,
    format('ordinary table (relkind=r) [%s]', et.origin) AS expected,
    CASE
      WHEN c.oid IS NULL THEN 'MISSING'
      ELSE format('exists oid=%s relkind=%s owner=%s', c.oid, c.relkind, pg_catalog.pg_get_userbyid(c.relowner))
    END AS actual,
    CASE WHEN c.oid IS NULL THEN 'FAIL' ELSE 'PASS' END AS status,
    format('migration_source=%s', et.origin) AS evidence
  FROM expected_tables et
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid
   AND c.relname = et.table_name
   AND c.relkind = 'r'
),

-- ============================================================================
-- 2. Required Columns, Data Types, Nullability & Normalized Defaults (All 71 Columns)
-- ============================================================================
expected_columns(table_name, column_name, exp_udt, exp_max_len, exp_nullable, exp_default_exact, case_sensitive_def, origin) AS (
  VALUES
    -- public.todos (Base + 001 + 011)
    ('todos', 'id',           'text',        NULL::integer, 'NO',  NULL,          false, 'Base'),
    ('todos', 'title',        'varchar',     150,           'NO',  NULL,          false, 'Base'),
    ('todos', 'completed',    'bool',        NULL::integer, 'NO',  'false',       false, 'Base'),
    ('todos', 'due_date',     'varchar',     10,            'YES', NULL,          false, 'Base'),
    ('todos', 'created_at',   'timestamptz', NULL::integer, 'NO',  'now()',       false, 'Base'),
    ('todos', 'updated_at',   'timestamptz', NULL::integer, 'YES', NULL,          false, 'Base'),
    ('todos', 'user_id',      'uuid',        NULL::integer, 'NO',  NULL,          false, '001'),
    ('todos', 'description',  'text',        NULL::integer, 'YES', '''''',        false, '001'),
    ('todos', 'time',         'varchar',     20,            'YES', NULL,          false, '001'),
    ('todos', 'priority',     'varchar',     20,            'YES', '''Medium''',  true,  '001'),
    ('todos', 'category',     'varchar',     50,            'YES', '''Personal''',true,  '001'),
    ('todos', 'reminder',     'bool',        NULL::integer, 'YES', 'false',       false, '001'),
    ('todos', 'completed_at', 'timestamptz', NULL::integer, 'YES', NULL,          false, '011'),

    -- public.smart_routines (002 + 010)
    ('smart_routines', 'id',          'uuid',        NULL::integer, 'NO',  'gen_random_uuid()', false, '002'),
    ('smart_routines', 'user_id',     'uuid',        NULL::integer, 'NO',  NULL,                false, '002'),
    ('smart_routines', 'title',       'varchar',     150,           'NO',  NULL,                false, '002'),
    ('smart_routines', 'order_index', 'int4',        NULL::integer, 'NO',  '0',                 false, '002'),
    ('smart_routines', 'created_at',  'timestamptz', NULL::integer, 'NO',  'now()',             false, '002'),
    ('smart_routines', 'updated_at',  'timestamptz', NULL::integer, 'YES', NULL,                false, '002'),
    ('smart_routines', 'start_date',  'date',        NULL::integer, 'YES', NULL,                false, '010'),
    ('smart_routines', 'end_date',    'date',        NULL::integer, 'YES', NULL,                false, '010'),
    ('smart_routines', 'recurrence',  'varchar',     20,            'NO',  '''daily''',         true,  '010'),
    ('smart_routines', 'deleted_at',  'timestamptz', NULL::integer, 'YES', NULL,                false, '010'),

    -- public.smart_routine_completions (002 + 003 + 004 + 005)
    ('smart_routine_completions', 'id',                  'uuid',        NULL::integer, 'NO',  'gen_random_uuid()', false, '002'),
    ('smart_routine_completions', 'user_id',             'uuid',        NULL::integer, 'NO',  NULL,                false, '002'),
    ('smart_routine_completions', 'routine_id',          'uuid',        NULL::integer, 'NO',  NULL,                false, '002'),
    ('smart_routine_completions', 'date',                'varchar',     10,            'NO',  NULL,                false, '002'),
    ('smart_routine_completions', 'completed',           'bool',        NULL::integer, 'NO',  'false',             false, '002'),
    ('smart_routine_completions', 'completed_at',        'timestamptz', NULL::integer, 'YES', NULL,                false, '002'),
    ('smart_routine_completions', 'carried_forward',     'bool',        NULL::integer, 'NO',  'false',             false, '002'),
    ('smart_routine_completions', 'created_at',          'timestamptz', NULL::integer, 'NO',  'now()',             false, '002'),
    ('smart_routine_completions', 'status',              'varchar',     20,            'NO',  '''pending''',       true,  '003'),
    ('smart_routine_completions', 'postponed_to',        'date',        NULL::integer, 'YES', NULL,                false, '003'),
    ('smart_routine_completions', 'cancellation_reason', 'varchar',     100,           'YES', NULL,                false, '003'),
    ('smart_routine_completions', 'updated_at',          'timestamptz', NULL::integer, 'YES', NULL,                false, '003'),
    ('smart_routine_completions', 'original_date',       'date',        NULL::integer, 'YES', NULL,                false, '004'),
    ('smart_routine_completions', 'title_override',      'text',        NULL::integer, 'YES', NULL,                false, '005'),

    -- public.smart_routine_reports (002 + 003 + 010)
    ('smart_routine_reports', 'id',                     'uuid',        NULL::integer, 'NO',  'gen_random_uuid()', false, '002'),
    ('smart_routine_reports', 'user_id',                'uuid',        NULL::integer, 'NO',  NULL,                false, '002'),
    ('smart_routine_reports', 'date',                   'varchar',     10,            'NO',  NULL,                false, '002'),
    ('smart_routine_reports', 'total_routines',         'int4',        NULL::integer, 'NO',  '0',                 false, '002'),
    ('smart_routine_reports', 'completed_count',        'int4',        NULL::integer, 'NO',  '0',                 false, '002'),
    ('smart_routine_reports', 'incomplete_count',       'int4',        NULL::integer, 'NO',  '0',                 false, '002'),
    ('smart_routine_reports', 'completion_rate',        'int4',        NULL::integer, 'NO',  '0',                 false, '002'),
    ('smart_routine_reports', 'status',                 'varchar',     50,            'NO',  '''Not Started''',   true,  '002'),
    ('smart_routine_reports', 'completed_routines',     'jsonb',       NULL::integer, 'NO',  '''[]''',            false, '002'),
    ('smart_routine_reports', 'incomplete_routines',    'jsonb',       NULL::integer, 'NO',  '''[]''',            false, '002'),
    ('smart_routine_reports', 'carry_forward_decision', 'varchar',     20,            'YES', '''pending''',       true,  '002'),
    ('smart_routine_reports', 'created_at',             'timestamptz', NULL::integer, 'NO',  'now()',             false, '002'),
    ('smart_routine_reports', 'updated_at',             'timestamptz', NULL::integer, 'YES', NULL,                false, '002'),
    ('smart_routine_reports', 'eligible_count',         'int4',        NULL::integer, 'NO',  '0',                 false, '003'),
    ('smart_routine_reports', 'postponed_count',        'int4',        NULL::integer, 'NO',  '0',                 false, '003'),
    ('smart_routine_reports', 'cancelled_count',        'int4',        NULL::integer, 'NO',  '0',                 false, '003'),
    ('smart_routine_reports', 'postponed_routines',     'jsonb',       NULL::integer, 'NO',  '''[]''',            false, '003'),
    ('smart_routine_reports', 'cancelled_routines',     'jsonb',       NULL::integer, 'NO',  '''[]''',            false, '003'),
    ('smart_routine_reports', 'is_streak_qualified',    'bool',        NULL::integer, 'NO',  'false',             false, '003'),
    ('smart_routine_reports', 'status_badge',           'varchar',     50,            'YES', '''Not Started''',   true,  '010'),
    ('smart_routine_reports', 'closing_statement',      'text',        NULL::integer, 'YES', NULL,                false, '010'),
    ('smart_routine_reports', 'is_reconciled',          'bool',        NULL::integer, 'NO',  'false',             false, '010'),
    ('smart_routine_reports', 'routines_snapshot',      'jsonb',       NULL::integer, 'NO',  '''[]''',            false, '010'),

    -- public.smart_routine_settings (002 + 003 + 004 + 010)
    ('smart_routine_settings', 'user_id',               'uuid',        NULL::integer, 'NO',  NULL,          false, '002'),
    ('smart_routine_settings', 'daily_summary_enabled', 'bool',        NULL::integer, 'NO',  'true',        false, '002'),
    ('smart_routine_settings', 'daily_summary_time',    'varchar',     10,            'NO',  '''22:00''',   true,  '002'),
    ('smart_routine_settings', 'timezone',              'varchar',     50,            'NO',  '''UTC''',     true,  '002+010'),
    ('smart_routine_settings', 'updated_at',            'timestamptz', NULL::integer, 'NO',  'now()',       false, '002'),
    ('smart_routine_settings', 'streak_threshold',      'int4',        NULL::integer, 'NO',  '80',          false, '003'),
    ('smart_routine_settings', 'streak_reset_at',       'timestamptz', NULL::integer, 'YES', NULL,          false, '004'),
    ('smart_routine_settings', 'deleted_report_dates',  'jsonb',       NULL::integer, 'NO',  '''[]''',      false, '010'),

    -- public.todo_tombstones (012)
    ('todo_tombstones', 'user_id',    'uuid',        NULL::integer, 'NO', NULL,    false, '012'),
    ('todo_tombstones', 'todo_id',    'text',        NULL::integer, 'NO', NULL,    false, '012'),
    ('todo_tombstones', 'deleted_at', 'timestamptz', NULL::integer, 'NO', 'now()', false, '012')
),
column_raw AS (
  SELECT
    ec.*,
    c.data_type,
    c.udt_name,
    c.character_maximum_length,
    c.is_nullable,
    c.column_default,
    NULLIF(
      lower(btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamp with time zone|timestamptz|uuid|integer|boolean)\s*', '', 'gi'))),
      ''
    ) AS norm_lower,
    NULLIF(
      btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamp with time zone|timestamptz|uuid|integer|boolean)\s*', '', 'gi')),
      ''
    ) AS norm_exact
  FROM expected_columns ec
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = ec.table_name
   AND c.column_name = ec.column_name
),
column_checks AS (
  SELECT
    200 AS sort_group,
    format('02_col:%s.%s', table_name, column_name) AS check_name,
    format(
      'udt=%s%s nullable=%s default=%s [%s]',
      exp_udt,
      COALESCE('(' || exp_max_len || ')', ''),
      exp_nullable,
      COALESCE(exp_default_exact, 'NULL'),
      origin
    ) AS expected,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      ELSE format(
        'udt=%s%s nullable=%s default=%s',
        udt_name,
        COALESCE('(' || character_maximum_length || ')', ''),
        is_nullable,
        COALESCE(norm_exact, 'NULL')
      )
    END AS actual,
    CASE
      WHEN data_type IS NULL THEN 'FAIL'
      WHEN udt_name IS DISTINCT FROM exp_udt
        OR (exp_max_len IS NOT NULL AND character_maximum_length IS DISTINCT FROM exp_max_len)
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (exp_default_exact IS NULL AND norm_lower IS NOT NULL AND norm_lower <> 'null')
        OR (exp_default_exact IS NOT NULL AND case_sensitive_def AND norm_exact IS DISTINCT FROM exp_default_exact)
        OR (exp_default_exact IS NOT NULL AND NOT case_sensitive_def AND norm_lower IS DISTINCT FROM lower(exp_default_exact))
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('migration=%s raw_default=%s', origin, COALESCE(column_default, 'NULL')) AS evidence
  FROM column_raw
),

-- ============================================================================
-- 3. Primary Keys, Foreign Keys, Unique Keys & CHECK Constraints
-- ============================================================================
expected_pks(table_name, exp_cols, origin) AS (
  VALUES
    ('todos',                     ARRAY['id']::name[],                  'Base'),
    ('smart_routines',            ARRAY['id']::name[],                  '002'),
    ('smart_routine_completions', ARRAY['id']::name[],                  '002'),
    ('smart_routine_reports',     ARRAY['id']::name[],                  '002'),
    ('smart_routine_settings',    ARRAY['user_id']::name[],             '002'),
    ('todo_tombstones',           ARRAY['user_id', 'todo_id']::name[],  '012')
),
pk_raw AS (
  SELECT
    ep.table_name,
    ep.exp_cols,
    ep.origin,
    c.conname,
    c.convalidated,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = t.oid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS actual_cols
  FROM expected_pks ep
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class t
    ON t.relnamespace = pn.nsp_oid AND t.relname = ep.table_name AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint c
    ON c.conrelid = t.oid AND c.contype = 'p'
),
pk_checks AS (
  SELECT
    300 AS sort_group,
    format('03_pk:%s', table_name) AS check_name,
    format('validated PK (%s) [%s]', array_to_string(exp_cols, ', '), origin) AS expected,
    CASE
      WHEN conname IS NULL THEN 'MISSING'
      ELSE format('%s validated=%s cols=(%s)', conname, convalidated, COALESCE(array_to_string(actual_cols, ', '), ''))
    END AS actual,
    CASE
      WHEN conname IS NULL OR convalidated IS DISTINCT FROM true OR actual_cols IS DISTINCT FROM exp_cols THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('migration=%s ordered_cols_exact=%s', origin, COALESCE(actual_cols = exp_cols, false)) AS evidence
  FROM pk_raw
),

expected_fks(table_name, expected_conname, local_col, ref_schema, ref_table, ref_col, exp_deltype, origin) AS (
  VALUES
    ('todos',                     'fk_todos_user',            'user_id',    'auth',   'users',          'id', 'r', '001'),
    ('smart_routines',            NULL::text,                 'user_id',    'auth',   'users',          'id', 'c', '002'),
    ('smart_routine_completions', NULL::text,                 'user_id',    'auth',   'users',          'id', 'c', '002'),
    ('smart_routine_completions', NULL::text,                 'routine_id', 'public', 'smart_routines', 'id', 'c', '002 (ON DELETE CASCADE independent of 006)'),
    ('smart_routine_reports',     NULL::text,                 'user_id',    'auth',   'users',          'id', 'c', '002'),
    ('smart_routine_settings',    NULL::text,                 'user_id',    'auth',   'users',          'id', 'c', '002'),
    ('todo_tombstones',           'fk_todo_tombstones_user',  'user_id',    'auth',   'users',          'id', 'c', '012')
),
fk_raw AS (
  SELECT
    ef.*,
    con.conname AS actual_conname,
    con.convalidated,
    con.confdeltype,
    fn.nspname AS actual_ref_schema,
    ft.relname AS actual_ref_table,
    fa.attname AS actual_ref_col
  FROM expected_fks ef
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class t
    ON t.relnamespace = pn.nsp_oid AND t.relname = ef.table_name AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint con
    ON con.conrelid = t.oid
   AND con.contype = 'f'
   AND array_length(con.conkey, 1) = 1
   AND array_length(con.confkey, 1) = 1
   AND (SELECT a.attname FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = con.conkey[1]) = ef.local_col
   AND (ef.expected_conname IS NULL OR con.conname = ef.expected_conname)
  LEFT JOIN pg_catalog.pg_class ft ON ft.oid = con.confrelid
  LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = ft.relnamespace
  LEFT JOIN pg_catalog.pg_attribute fa ON fa.attrelid = ft.oid AND fa.attnum = con.confkey[1]
),
fk_checks AS (
  SELECT
    310 AS sort_group,
    format('03_fk:%s.%s', table_name, local_col) AS check_name,
    format(
      '%s(%s) -> %s.%s(%s) ON DELETE %s validated=true [%s]',
      COALESCE(expected_conname, '<fk>'),
      local_col,
      ref_schema,
      ref_table,
      ref_col,
      CASE exp_deltype WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' ELSE exp_deltype END,
      origin
    ) AS expected,
    CASE
      WHEN actual_conname IS NULL THEN 'MISSING'
      ELSE format(
        '%s -> %s.%s(%s) deltype=%s validated=%s',
        actual_conname,
        actual_ref_schema,
        actual_ref_table,
        actual_ref_col,
        confdeltype,
        convalidated
      )
    END AS actual,
    CASE
      WHEN actual_conname IS NULL
        OR convalidated IS DISTINCT FROM true
        OR confdeltype IS DISTINCT FROM exp_deltype
        OR actual_ref_schema IS DISTINCT FROM ref_schema
        OR actual_ref_table IS DISTINCT FROM ref_table
        OR actual_ref_col IS DISTINCT FROM ref_col
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('migration=%s', origin) AS evidence
  FROM fk_raw
),

expected_uqs(table_name, conname, exp_cols, origin) AS (
  VALUES
    ('smart_routine_completions', 'uq_smart_completions_user_routine_date', ARRAY['user_id', 'routine_id', 'date']::name[], '002 + 005'),
    ('smart_routine_reports',     'uq_smart_reports_user_date',             ARRAY['user_id', 'date']::name[],               '002')
),
uq_raw AS (
  SELECT
    eu.*,
    con.contype,
    con.convalidated,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS actual_cols
  FROM expected_uqs eu
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class t
    ON t.relnamespace = pn.nsp_oid AND t.relname = eu.table_name AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint con
    ON con.conrelid = t.oid AND con.conname = eu.conname
),
uq_checks AS (
  SELECT
    320 AS sort_group,
    format('03_uq:%s.%s', table_name, conname) AS check_name,
    format('validated UNIQUE (%s) [%s]', array_to_string(exp_cols, ', '), origin) AS expected,
    CASE
      WHEN contype IS NULL THEN 'MISSING'
      ELSE format('contype=%s validated=%s cols=(%s)', contype, convalidated, COALESCE(array_to_string(actual_cols, ', '), ''))
    END AS actual,
    CASE
      WHEN contype IS DISTINCT FROM 'u'
        OR convalidated IS DISTINCT FROM true
        OR actual_cols IS DISTINCT FROM exp_cols
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('migration=%s', origin) AS evidence
  FROM uq_raw
),

-- CHECK Constraints (003, 004, 010)
chk_defs_raw AS (
  SELECT
    t.relname AS table_name,
    con.conname,
    con.contype,
    con.convalidated,
    pg_catalog.pg_get_constraintdef(con.oid, true) AS con_def,
    regexp_replace(lower(COALESCE(pg_catalog.pg_get_constraintdef(con.oid, true), '')), '["()\s]', '', 'g') AS compact_def
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relkind = 'r'
    AND t.relname IN ('smart_routines', 'smart_routine_completions', 'smart_routine_settings')
),
expected_chks(table_name, conname, origin) AS (
  VALUES
    ('smart_routine_completions', 'chk_smart_completions_status',          '003'),
    ('smart_routine_settings',    'chk_smart_settings_streak_threshold',   '003'),
    ('smart_routine_completions', 'chk_smart_completions_date_iso',        '004 (Gregorian calendar hardened)'),
    ('smart_routine_completions', 'chk_smart_completions_orig_date_valid', '004 (CASE-guarded original_date <= date::DATE)'),
    ('smart_routines',            'chk_smart_routines_recurrence',         '010'),
    ('smart_routines',            'chk_smart_routines_date_range',         '010')
),
chk_evaluated AS (
  SELECT
    ec.table_name,
    ec.conname,
    ec.origin,
    r.contype,
    r.convalidated,
    r.con_def,
    r.compact_def,
    regexp_replace(COALESCE(r.compact_def, ''), '::(charactervarying|varchar|text|date)(\[\])?', '', 'g') AS type_stripped_compact,
    CASE
      WHEN r.conname IS NULL THEN false
      WHEN r.contype IS DISTINCT FROM 'c' OR r.convalidated IS DISTINCT FROM true THEN false
      WHEN ec.conname = 'chk_smart_completions_status' THEN
        r.con_def ~* 'status.*(ANY.*ARRAY.*completed.*pending.*postponed.*cancelled|IN.*completed.*pending.*postponed.*cancelled)'
      WHEN ec.conname = 'chk_smart_settings_streak_threshold' THEN
        r.con_def ~* 'streak_threshold\s*>=\s*1.*streak_threshold\s*<=\s*100'
      WHEN ec.conname = 'chk_smart_completions_date_iso' THEN
        position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN COALESCE(r.con_def, '')) > 0
        AND position('casewhen' IN r.compact_def) > 0
        AND position('elsefalseend' IN r.compact_def) > 0
        AND (position(',1,4::integer>=1' IN r.compact_def) > 0 OR position('1,4::text::integer>=1' IN r.compact_def) > 0)
        AND position('4,6,9,11' IN r.compact_def) > 0
        AND position('%400=0' IN r.compact_def) > 0
        AND position('%4=0' IN r.compact_def) > 0
        AND position('%100<>0' IN r.compact_def) > 0
        AND position('then29else28end' IN r.compact_def) > 0
        AND position('then30' IN r.compact_def) > 0
        AND position('else31' IN r.compact_def) > 0
      WHEN ec.conname = 'chk_smart_completions_orig_date_valid' THEN
        position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN COALESCE(r.con_def, '')) > 0
        AND position('original_dateisnullorcasewhen' IN r.compact_def) > 0
        AND (position(',1,4::integer>=1' IN r.compact_def) > 0 OR position('1,4::text::integer>=1' IN r.compact_def) > 0)
        AND position('4,6,9,11' IN r.compact_def) > 0
        AND position('%400=0' IN r.compact_def) > 0
        AND position('%4=0' IN r.compact_def) > 0
        AND position('%100<>0' IN r.compact_def) > 0
        AND position('then29else28end' IN r.compact_def) > 0
        AND position('thenoriginal_date<=date::date' IN r.compact_def) > 0
        AND position('elsefalseend' IN r.compact_def) > 0
        AND position('elsenull' IN r.compact_def) = 0
      WHEN ec.conname = 'chk_smart_routines_recurrence' THEN
        regexp_replace(r.compact_def, '::(charactervarying|varchar|text)(\[\])?', '', 'g') IN (
          'checkrecurrence=anyarray[''daily'',''once'']',
          'checkrecurrence=anyarray[''once'',''daily'']',
          'checkrecurrencein''daily'',''once''',
          'checkrecurrencein''once'',''daily'''
        )
      WHEN ec.conname = 'chk_smart_routines_date_range' THEN
        regexp_replace(r.compact_def, '::date', '', 'g') IN (
          'checkend_dateisnullorstart_dateisnullorend_date>=start_date',
          'checkstart_dateisnullorend_dateisnullorend_date>=start_date',
          'checkend_dateisnullorstart_dateisnullorstart_date<=end_date',
          'checkstart_dateisnullorend_dateisnullorstart_date<=end_date'
        )
      ELSE false
    END AS matches_expected
  FROM expected_chks ec
  LEFT JOIN chk_defs_raw r
    ON r.table_name = ec.table_name AND r.conname = ec.conname
),
chk_checks AS (
  SELECT
    330 AS sort_group,
    format('03_chk:%s.%s', table_name, conname) AS check_name,
    format('validated CHECK definition matching [%s]', origin) AS expected,
    CASE
      WHEN contype IS NULL THEN 'MISSING'
      ELSE format('contype=%s validated=%s matches=%s', contype, convalidated, matches_expected)
    END AS actual,
    CASE WHEN matches_expected THEN 'PASS' ELSE 'FAIL' END AS status,
    format('def=%s', COALESCE(con_def, 'NULL')) AS evidence
  FROM chk_evaluated
  UNION ALL
  SELECT
    335 AS sort_group,
    format('03_chk_unexpected:%s.%s', r.table_name, r.conname) AS check_name,
    '0 conflicting or duplicate CHECK constraints'::text AS expected,
    format('validated=%s', r.convalidated) AS actual,
    'FAIL'::text AS status,
    format('unexpected_def=%s', r.con_def) AS evidence
  FROM chk_defs_raw r
  WHERE r.contype = 'c'
    AND r.conname NOT IN (SELECT conname FROM expected_chks)
),

-- ============================================================================
-- 4. Indexes (Base, 001, 002, 003, 004, 010, 011, 012) & Dropped Redundant Index
-- ============================================================================
expected_indexes(table_name, index_name, exp_cols, exp_desc, exp_pred_norm, origin) AS (
  VALUES
    ('todos',                     'idx_todos_created_at',                  ARRAY['created_at']::name[],                         ARRAY[true]::boolean[],         NULL::text,                  'Base'),
    ('todos',                     'idx_todos_user_id',                     ARRAY['user_id']::name[],                            ARRAY[false]::boolean[],        NULL::text,                  '001'),
    ('todos',                     'idx_todos_user_created',                ARRAY['user_id', 'created_at']::name[],              ARRAY[false, true]::boolean[],  NULL::text,                  '001'),
    ('todos',                     'idx_todos_user_completed',              ARRAY['user_id', 'completed']::name[],               ARRAY[false, false]::boolean[], NULL::text,                  '001'),
    ('todos',                     'idx_todos_user_completed_at',           ARRAY['user_id', 'completed_at']::name[],            ARRAY[false, true]::boolean[],  NULL::text,                  '011'),
    ('smart_routines',            'idx_smart_routines_user_order',         ARRAY['user_id', 'order_index', 'created_at']::name[], ARRAY[false, false, false]::boolean[], NULL::text,           '002'),
    ('smart_routines',            'idx_smart_routines_user_active',        ARRAY['user_id', 'order_index', 'created_at']::name[], ARRAY[false, false, false]::boolean[], 'deleted_atisnull',   '010'),
    ('smart_routine_completions', 'idx_smart_completions_user_date',       ARRAY['user_id', 'date']::name[],                    ARRAY[false, false]::boolean[], NULL::text,                  '002'),
    ('smart_routine_completions', 'idx_smart_completions_user_date_status',ARRAY['user_id', 'date', 'status']::name[],          ARRAY[false, false, false]::boolean[], NULL::text,           '003'),
    ('smart_routine_completions', 'idx_smart_completions_user_original_date', ARRAY['user_id', 'original_date']::name[],        ARRAY[false, false]::boolean[], 'original_dateisnotnull',    '004'),
    ('smart_routine_reports',     'idx_smart_reports_user_date',           ARRAY['user_id', 'date']::name[],                    ARRAY[false, true]::boolean[],  NULL::text,                  '002'),
    ('smart_routine_reports',     'idx_smart_reports_user_streak',         ARRAY['user_id', 'is_streak_qualified', 'date']::name[], ARRAY[false, false, true]::boolean[], NULL::text,        '003'),
    ('todo_tombstones',           'idx_todo_tombstones_user_deleted_at',   ARRAY['user_id', 'deleted_at']::name[],              ARRAY[false, true]::boolean[],  NULL::text,                  '012')
),
idx_raw AS (
  SELECT
    ei.*,
    c.oid AS idx_oid,
    t.relname AS actual_table,
    am.amname AS actual_am,
    i.indisvalid,
    i.indisready,
    i.indisunique,
    i.indisprimary,
    (i.indexprs IS NOT NULL) AS has_expr,
    (i.indpred IS NOT NULL) AS has_pred,
    regexp_replace(lower(COALESCE(pg_catalog.pg_get_expr(i.indpred, i.indrelid, true), '')), '[()\s]', '', 'g') AS actual_pred_norm,
    i.indnkeyatts::int AS nkeyatts,
    i.indnatts::int AS natts,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS actual_cols,
    ARRAY(
      SELECT ((k.opt & 1) = 1)
      FROM pg_catalog.unnest(i.indoption) WITH ORDINALITY AS k(opt, ord)
      ORDER BY k.ord
    ) AS actual_desc,
    pg_catalog.pg_get_indexdef(c.oid) AS idx_def
  FROM expected_indexes ei
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid AND c.relname = ei.index_name AND c.relkind = 'i'
  LEFT JOIN pg_catalog.pg_am am ON am.oid = c.relam
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid
  LEFT JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
),
idx_checks AS (
  SELECT
    400 AS sort_group,
    format('04_idx:%s', index_name) AS check_name,
    format(
      'table=%s am=btree unique=false valid=true ready=true cols=%s desc=%s pred=%s [%s]',
      table_name, exp_cols::text, exp_desc::text, COALESCE(exp_pred_norm, '<none>'), origin
    ) AS expected,
    CASE
      WHEN idx_oid IS NULL THEN 'MISSING'
      ELSE format(
        'table=%s am=%s unique=%s valid=%s ready=%s cols=%s desc=%s pred=%s',
        actual_table, actual_am, indisunique, indisvalid, indisready, actual_cols::text, actual_desc::text,
        COALESCE(NULLIF(actual_pred_norm, ''), '<none>')
      )
    END AS actual,
    CASE
      WHEN idx_oid IS NULL
        OR actual_table IS DISTINCT FROM table_name
        OR actual_am IS DISTINCT FROM 'btree'
        OR indisvalid IS DISTINCT FROM true
        OR indisready IS DISTINCT FROM true
        OR indisunique IS DISTINCT FROM false
        OR indisprimary IS DISTINCT FROM false
        OR has_expr IS DISTINCT FROM false
        OR (exp_pred_norm IS NULL AND has_pred IS DISTINCT FROM false)
        OR (exp_pred_norm IS NOT NULL AND (has_pred IS DISTINCT FROM true OR actual_pred_norm IS DISTINCT FROM exp_pred_norm))
        OR nkeyatts IS DISTINCT FROM cardinality(exp_cols)
        OR natts IS DISTINCT FROM cardinality(exp_cols)
        OR actual_cols IS DISTINCT FROM exp_cols
        OR actual_desc IS DISTINCT FROM exp_desc
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('indexdef=%s', COALESCE(idx_def, 'NULL')) AS evidence
  FROM idx_raw
  UNION ALL
  -- Verify redundant index idx_smart_completions_user_routine_date was dropped by Migration 010
  SELECT
    410 AS sort_group,
    '04_idx_dropped:idx_smart_completions_user_routine_date'::text AS check_name,
    'ABSENT (dropped cleanly by Migration 010 because uq_smart_completions_user_routine_date covers key)'::text AS expected,
    CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c CROSS JOIN pub_nsp pn
        WHERE c.relnamespace = pn.nsp_oid AND c.relname = 'idx_smart_completions_user_routine_date'
      ) THEN 'ABSENT'
      ELSE 'STILL EXISTS'
    END AS actual,
    CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c CROSS JOIN pub_nsp pn
        WHERE c.relnamespace = pn.nsp_oid AND c.relname = 'idx_smart_completions_user_routine_date'
      ) THEN 'PASS'
      ELSE 'FAIL'
    END AS status,
    'migration=010 Section 4'::text AS evidence
),

-- ============================================================================
-- 5. RLS Status, Exact Policy Sets & Table Privileges (All 6 Tables)
-- ============================================================================
expected_rls_privs(table_name, exp_rls_enabled, exp_rls_forced, exp_pol_count, exp_auth_privs, origin) AS (
  VALUES
    ('todos',                     true, true,  4, ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[], '001 + 011'),
    ('smart_routines',            true, false, 4, ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[], '002 + 010'),
    ('smart_routine_completions', true, false, 4, ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[], '002..010'),
    ('smart_routine_reports',     true, false, 4, ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[], '002..010'),
    ('smart_routine_settings',    true, false, 4, ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[], '002..010'),
    ('todo_tombstones',           true, false, 1, ARRAY['SELECT']::text[],                               '012')
),
rls_priv_raw AS (
  SELECT
    erp.*,
    c.oid AS tbl_oid,
    c.relrowsecurity,
    c.relforcerowsecurity,
    (SELECT COUNT(*) FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = erp.table_name) AS actual_pol_count,
    (
      SELECT ARRAY_AGG(DISTINCT a.privilege_type ORDER BY a.privilege_type)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated'
    ) AS actual_auth_privs,
    (
      SELECT COUNT(*)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated' AND a.is_grantable = true
    ) AS auth_grantable_cnt,
    (
      SELECT ARRAY_AGG(
        DISTINCT (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END) || ':' || a.privilege_type
        ORDER BY (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END) || ':' || a.privilege_type
      )
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.grantee = 0 OR r.rolname = 'anon'
    ) AS unauth_acl_entries,
    (
      SELECT ARRAY_AGG(DISTINCT a.privilege_type ORDER BY a.privilege_type)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'service_role'
    ) AS service_role_privs
  FROM expected_rls_privs erp
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid AND c.relname = erp.table_name AND c.relkind = 'r'
),
rls_priv_checks AS (
  SELECT
    500 AS sort_group,
    format('05_rls_acl:%s', table_name) AS check_name,
    format(
      'rls=%s forced=%s policies=%s auth=%s grantable=0 anon_public=[] [%s]',
      exp_rls_enabled, exp_rls_forced, exp_pol_count, exp_auth_privs::text, origin
    ) AS expected,
    CASE
      WHEN tbl_oid IS NULL THEN 'TABLE MISSING'
      ELSE format(
        'rls=%s forced=%s policies=%s auth=%s grantable=%s anon_public=%s',
        relrowsecurity, relforcerowsecurity, actual_pol_count,
        COALESCE(actual_auth_privs::text, '{}'), auth_grantable_cnt, COALESCE(unauth_acl_entries::text, '{}')
      )
    END AS actual,
    CASE
      WHEN tbl_oid IS NULL
        OR relrowsecurity IS DISTINCT FROM exp_rls_enabled
        OR relforcerowsecurity IS DISTINCT FROM exp_rls_forced
        OR actual_pol_count IS DISTINCT FROM exp_pol_count
        OR actual_auth_privs IS DISTINCT FROM exp_auth_privs
        OR auth_grantable_cnt > 0
        OR COALESCE(array_length(unauth_acl_entries, 1), 0) > 0
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('service_role_privs=%s | acl_checked_via=aclexplode', COALESCE(service_role_privs::text, '{}')) AS evidence
  FROM rls_priv_raw
),

expected_policies(table_name, policy_name, exp_cmd, check_qual, check_with_check, origin) AS (
  VALUES
    ('todos', 'todos_select_authenticated', 'SELECT', true,  false, '001'),
    ('todos', 'todos_insert_authenticated', 'INSERT', false, true,  '001'),
    ('todos', 'todos_update_authenticated', 'UPDATE', true,  true,  '001'),
    ('todos', 'todos_delete_authenticated', 'DELETE', true,  false, '001'),

    ('smart_routines', 'smart_routines_select_policy', 'SELECT', true,  false, '002'),
    ('smart_routines', 'smart_routines_insert_policy', 'INSERT', false, true,  '002'),
    ('smart_routines', 'smart_routines_update_policy', 'UPDATE', true,  true,  '002'),
    ('smart_routines', 'smart_routines_delete_policy', 'DELETE', true,  false, '002'),

    ('smart_routine_completions', 'smart_completions_select_policy', 'SELECT', true,  false, '002'),
    ('smart_routine_completions', 'smart_completions_insert_policy', 'INSERT', false, true,  '002'),
    ('smart_routine_completions', 'smart_completions_update_policy', 'UPDATE', true,  true,  '002'),
    ('smart_routine_completions', 'smart_completions_delete_policy', 'DELETE', true,  false, '002'),

    ('smart_routine_reports', 'smart_reports_select_policy', 'SELECT', true,  false, '002'),
    ('smart_routine_reports', 'smart_reports_insert_policy', 'INSERT', false, true,  '002'),
    ('smart_routine_reports', 'smart_reports_update_policy', 'UPDATE', true,  true,  '002'),
    ('smart_routine_reports', 'smart_reports_delete_policy', 'DELETE', true,  false, '002'),

    ('smart_routine_settings', 'smart_settings_select_policy', 'SELECT', true,  false, '002'),
    ('smart_routine_settings', 'smart_settings_insert_policy', 'INSERT', false, true,  '002'),
    ('smart_routine_settings', 'smart_settings_update_policy', 'UPDATE', true,  true,  '002'),
    ('smart_routine_settings', 'smart_settings_delete_policy', 'DELETE', true,  false, '002'),

    ('todo_tombstones', 'todo_tombstones_select_authenticated', 'SELECT', true, false, '012')
),
policy_checks AS (
  SELECT
    550 AS sort_group,
    format('05_pol:%s.%s', ep.table_name, ep.policy_name) AS check_name,
    format('PERMISSIVE %s TO authenticated auth.uid()=user_id [%s]', ep.exp_cmd, ep.origin) AS expected,
    CASE
      WHEN p.policyname IS NULL THEN 'MISSING'
      ELSE format(
        '%s %s roles=%s qual=%s with_check=%s',
        p.permissive, p.cmd, p.roles::text, COALESCE(p.qual, 'NULL'), COALESCE(p.with_check, 'NULL')
      )
    END AS actual,
    CASE
      WHEN p.policyname IS NULL
        OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
        OR p.cmd IS DISTINCT FROM ep.exp_cmd
        OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name]
        OR (ep.check_qual AND (p.qual IS NULL OR regexp_replace(lower(p.qual), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_qual AND p.qual IS NOT NULL)
        OR (ep.check_with_check AND (p.with_check IS NULL OR regexp_replace(lower(p.with_check), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_with_check AND p.with_check IS NOT NULL)
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format('migration=%s', ep.origin) AS evidence
  FROM expected_policies ep
  LEFT JOIN pg_catalog.pg_policies p
    ON p.schemaname = 'public' AND p.tablename = ep.table_name AND p.policyname = ep.policy_name
  UNION ALL
  SELECT
    560 AS sort_group,
    format('05_pol_unexpected:%s.%s', p.tablename, p.policyname) AS check_name,
    '0 unexpected permissive or restrictive policies'::text AS expected,
    format('%s %s roles=%s', p.permissive, p.cmd, p.roles::text) AS actual,
    'FAIL'::text AS status,
    format('qual=%s with_check=%s', COALESCE(p.qual, 'NULL'), COALESCE(p.with_check, 'NULL')) AS evidence
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('todos', 'smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings', 'todo_tombstones')
    AND NOT EXISTS (
      SELECT 1 FROM expected_policies ep
      WHERE ep.table_name = p.tablename AND ep.policy_name = p.policyname
    )
),

-- ============================================================================
-- 6. Migration 003 Trigger & Trigger Function + Migration 012 Security-Definer RPCs
-- ============================================================================
m003_fn_raw AS (
  SELECT
    p.oid,
    p.pronargs,
    p.prorettype,
    p.prosecdef,
    p.proconfig,
    pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
    regexp_replace(lower(regexp_replace(p.prosrc, '--[^\n]*', '', 'g')), '\s+', '', 'g') AS norm_body,
    'beginiftg_op=''insert''thenifnew.status=''completed''thennew.completed:=true;elsifnew.statusin(''postponed'',''cancelled'')thennew.completed:=false;elsifnew.completed=trueand(new.statusisnullornew.status=''pending'')thennew.status:=''completed'';elsenew.completed:=false;endif;elsiftg_op=''update''thenifnew.statusisdistinctfromold.statusthennew.completed:=(new.status=''completed'');elsifnew.completedisdistinctfromold.completedthenifnew.completed=truethennew.status:=''completed'';elsifnew.status=''completed''thennew.status:=''pending'';endif;elseifnew.status=''completed''andnew.completed=falsethennew.completed:=true;elsifnew.statusin(''pending'',''postponed'',''cancelled'')andnew.completed=truethennew.completed:=false;endif;endif;endif;iftg_op=''update''thennew.updated_at:=now();endif;returnnew;end;'::text AS exp_body,
    (
      SELECT ARRAY_AGG(
        DISTINCT (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END)
        ORDER BY (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END)
      )
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.privilege_type = 'EXECUTE'
        AND (a.grantee = 0 OR r.rolname IN ('anon', 'authenticated'))
    ) AS bad_exec_roles
  FROM pg_catalog.pg_proc p
  CROSS JOIN pub_nsp pn
  WHERE p.pronamespace = pn.nsp_oid
    AND p.proname = 'fn_sync_smart_completion_status'
),
m003_trg_raw AS (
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
m003_fn_trg_checks AS (
  SELECT
    600 AS sort_group,
    '06_fn:public.fn_sync_smart_completion_status()'::text AS check_name,
    'count=1 nargs=0 returns=trigger secdef=false search_path=pg_catalog,pg_temp exact_body no PUBLIC/anon/auth EXECUTE [003]'::text AS expected,
    CASE
      WHEN (SELECT COUNT(*) FROM m003_fn_raw) = 0 THEN 'MISSING'
      WHEN (SELECT COUNT(*) FROM m003_fn_raw) > 1 THEN format('OVERLOADED count=%s', (SELECT COUNT(*) FROM m003_fn_raw))
      ELSE (
        SELECT format(
          'owner=%s nargs=%s ret=%s secdef=%s search_path_ok=%s body_ok=%s bad_exec=%s',
          owner_name,
          pronargs,
          prorettype::regtype::text,
          prosecdef,
          EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(proconfig, ARRAY[]::text[])) cfg WHERE pg_catalog.replace(cfg, ' ', '') = 'search_path=pg_catalog,pg_temp'),
          (norm_body = exp_body),
          COALESCE(bad_exec_roles::text, '{}')
        )
        FROM m003_fn_raw LIMIT 1
      )
    END AS actual,
    CASE
      WHEN (SELECT COUNT(*) FROM m003_fn_raw) <> 1 THEN 'FAIL'
      WHEN EXISTS (
        SELECT 1 FROM m003_fn_raw
        WHERE pronargs IS DISTINCT FROM 0
           OR prorettype IS DISTINCT FROM 'trigger'::regtype
           OR prosecdef IS DISTINCT FROM false
           OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(proconfig, ARRAY[]::text[])) cfg WHERE pg_catalog.replace(cfg, ' ', '') = 'search_path=pg_catalog,pg_temp')
           OR norm_body IS DISTINCT FROM exp_body
           OR COALESCE(array_length(bad_exec_roles, 1), 0) > 0
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    'migration=003 trigger sync fn'::text AS evidence
  UNION ALL
  SELECT
    605 AS sort_group,
    '06_trg:trg_sync_smart_completion_status'::text AS check_name,
    'table=smart_routine_completions enabled=O BEFORE INSERT OR UPDATE FOR EACH ROW -> fn_sync_smart_completion_status [003]'::text AS expected,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m003_trg_raw) THEN 'MISSING'
      ELSE (SELECT string_agg(format('table=%s enabled=%s fn=%s', table_name, tgenabled, func_name), ' | ') FROM m003_trg_raw)
    END AS actual,
    CASE
      WHEN (SELECT COUNT(*) FROM m003_trg_raw) <> 1
        OR EXISTS (
          SELECT 1 FROM m003_trg_raw
          WHERE table_name IS DISTINCT FROM 'smart_routine_completions'
             OR tgenabled IS DISTINCT FROM 'O'
             OR func_name IS DISTINCT FROM 'fn_sync_smart_completion_status'
             OR trg_def !~* 'BEFORE INSERT OR UPDATE'
             OR trg_def !~* 'FOR EACH ROW'
        ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    COALESCE((SELECT string_agg(trg_def, ' | ') FROM m003_trg_raw), 'NULL') AS evidence
),

-- Migration 012 RPCs: delete_todo_with_tombstone(text), clear_completed_todos_with_tombstones()
expected_m012_rpcs(sig, exp_nargs, exp_ret) AS (
  VALUES
    ('public.delete_todo_with_tombstone(text)',          1, 'boolean'::regtype),
    ('public.clear_completed_todos_with_tombstones()',   0, 'integer'::regtype)
),
m012_rpc_raw AS (
  SELECT
    er.*,
    p.oid AS fn_oid,
    p.prokind,
    p.pronargs,
    p.prorettype,
    p.prosecdef,
    p.proconfig,
    p.proowner,
    p.proacl,
    pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
    r.rolbypassrls,
    regexp_replace(lower(regexp_replace(COALESCE(p.prosrc, ''), '--[^\n]*', '', 'g')), '\s+', '', 'g') AS norm_body,
    EXISTS (
      SELECT 1 FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
      WHERE pg_catalog.replace(cfg, ' ', '') = 'search_path=pg_catalog,pg_temp'
    ) AS has_pinned_search_path,
    (
      SELECT COALESCE(BOOL_OR(acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'), false)
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
    ) AS public_exec,
    (
      SELECT COALESCE(BOOL_OR(gr.rolname = 'authenticated' AND acl.privilege_type = 'EXECUTE'), false)
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
      JOIN pg_catalog.pg_roles gr ON gr.oid = acl.grantee
    ) AS auth_direct_exec,
    (
      SELECT ARRAY_AGG(
        DISTINCT (CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(gr.rolname, acl.grantee::text) END)
        ORDER BY (CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(gr.rolname, acl.grantee::text) END)
      )
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
      LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = acl.grantee
      WHERE acl.privilege_type = 'EXECUTE'
        AND acl.grantee <> p.proowner
        AND COALESCE(gr.rolname, '') <> 'authenticated'
    ) AS unexpected_exec_grantees,
    (
      SELECT ARRAY_AGG(
        DISTINCT (CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(gr.rolname, acl.grantee::text) END)
        ORDER BY (CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(gr.rolname, acl.grantee::text) END)
      )
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
      LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = acl.grantee
      WHERE acl.privilege_type = 'EXECUTE'
    ) AS all_exec_grantees
  FROM expected_m012_rpcs er
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(er.sig)
  LEFT JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
),
m012_rpc_checks AS (
  SELECT
    620 AS sort_group,
    format('06_rpc:%s', sig) AS check_name,
    format('owner=postgres(BYPASSRLS) prokind=f nargs=%s ret=%s secdef=true search_path=pg_catalog,pg_temp proacl_exec=[postgres,authenticated] direct_auth=true unexpected=[] [012]', exp_nargs, exp_ret::text) AS expected,
    CASE
      WHEN fn_oid IS NULL THEN 'MISSING'
      ELSE format(
        'owner=%s(bypass=%s) kind=%s nargs=%s ret=%s secdef=%s sp=%s exec=%s direct_auth=%s unexpected=%s',
        owner_name,
        rolbypassrls,
        prokind,
        pronargs,
        prorettype::regtype::text,
        prosecdef,
        has_pinned_search_path,
        COALESCE(all_exec_grantees::text, '{}'),
        auth_direct_exec,
        COALESCE(unexpected_exec_grantees::text, '{}')
      )
    END AS actual,
    CASE
      WHEN fn_oid IS NULL
        OR prokind IS DISTINCT FROM 'f'
        OR pronargs IS DISTINCT FROM exp_nargs
        OR prorettype IS DISTINCT FROM exp_ret
        OR owner_name IS DISTINCT FROM 'postgres'
        OR rolbypassrls IS DISTINCT FROM true
        OR prosecdef IS DISTINCT FROM true
        OR has_pinned_search_path IS DISTINCT FROM true
        OR public_exec IS DISTINCT FROM false
        OR pg_catalog.has_function_privilege('anon', fn_oid, 'EXECUTE') IS DISTINCT FROM false
        OR pg_catalog.has_function_privilege('authenticated', fn_oid, 'EXECUTE') IS DISTINCT FROM true
        OR auth_direct_exec IS DISTINCT FROM true
        OR COALESCE(array_length(unexpected_exec_grantees, 1), 0) > 0
        OR NOT (
          pg_catalog.has_table_privilege(owner_name, 'public.todos', 'SELECT')
          AND pg_catalog.has_table_privilege(owner_name, 'public.todos', 'DELETE')
          AND pg_catalog.has_table_privilege(owner_name, 'public.todo_tombstones', 'SELECT')
          AND pg_catalog.has_table_privilege(owner_name, 'public.todo_tombstones', 'INSERT')
          AND pg_catalog.has_table_privilege(owner_name, 'public.todo_tombstones', 'UPDATE')
        )
        OR position('auth.uid()' IN norm_body) = 0
        OR position('auth.role()' IN norm_body) = 0
        OR position('public.todos' IN norm_body) = 0
        OR position('public.todo_tombstones' IN norm_body) = 0
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status,
    format(
      'owner_table_privs_ok=%s anon_exec=%s body_auth_and_tables_ok=%s',
      (fn_oid IS NOT NULL AND pg_catalog.has_table_privilege(owner_name, 'public.todos', 'DELETE') AND pg_catalog.has_table_privilege(owner_name, 'public.todo_tombstones', 'INSERT')),
      CASE WHEN fn_oid IS NULL THEN NULL ELSE pg_catalog.has_function_privilege('anon', fn_oid, 'EXECUTE') END,
      (position('auth.uid()' IN norm_body) > 0 AND position('auth.role()' IN norm_body) > 0 AND position('public.todos' IN norm_body) > 0 AND position('public.todo_tombstones' IN norm_body) > 0)
    ) AS evidence
  FROM m012_rpc_raw
),

-- ============================================================================
-- 7. Excluded Migration Independence & Non-Presence Verification
-- ============================================================================
excluded_objects(category, obj_kind, obj_name) AS (
  VALUES
    -- Excluded 007 & 009
    ('007_009', 'table', 'support_tickets'),
    ('007_009', 'table', 'support_ticket_messages'),
    ('007_009', 'table', 'support_ticket_routing'),
    ('007_009', 'table', 'support_quarantined_messages'),
    ('007_009', 'table', 'support_ticket_events'),
    ('007_009', 'table', 'support_security_incidents'),
    ('007_009', 'table', 'support_email_outbox'),
    ('007_009', 'table', 'inbound_webhook_events'),
    ('007_009', 'table', 'support_ticket_idempotency'),
    ('007_009', 'table', 'support_message_idempotency'),
    ('007_009', 'func',  'create_support_ticket_atomic'),
    ('007_009', 'func',  'add_support_ticket_message_atomic'),
    ('007_009', 'func',  'resolve_ticket_by_routing_token'),
    ('007_009', 'func',  'ingest_developer_reply_atomic'),
    ('007_009', 'func',  'escape_html_text'),
    -- Excluded 008
    ('008',     'table', 'user_device_tokens'),
    ('008',     'table', 'notification_outbox'),
    ('008',     'table', 'notifications'),
    ('008',     'table', 'user_notification_inbox'),
    ('008',     'table', 'notification_delivery_logs'),
    ('008',     'func',  'get_authorized_developer_user_ids'),
    ('008',     'func',  'enqueue_admin_custom_notification'),
    ('008',     'func',  'is_internal_note_json')
),
excluded_found AS (
  SELECT
    eo.category,
    ARRAY_AGG(eo.obj_kind || ':' || eo.obj_name ORDER BY eo.obj_kind, eo.obj_name) FILTER (
      WHERE (eo.obj_kind = 'table' AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_class c CROSS JOIN pub_nsp pn
          WHERE c.relnamespace = pn.nsp_oid AND c.relname = eo.obj_name
        ))
        OR (eo.obj_kind = 'func' AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_proc p CROSS JOIN pub_nsp pn
          WHERE p.pronamespace = pn.nsp_oid AND p.proname = eo.obj_name
        ))
    ) AS found_objs
  FROM excluded_objects eo
  GROUP BY eo.category
),
excluded_dep_check AS (
  -- Confirm no active applied staging function body references any excluded 007-009 or scheduler objects
  SELECT
    COUNT(*) FILTER (
      WHERE pg_catalog.pg_get_functiondef(p.oid) ~* '(support_tickets|support_email_outbox|user_device_tokens|notification_outbox|escape_html_text|create_support_ticket_atomic)'
    ) AS bad_fn_refs
  FROM pg_catalog.pg_proc p
  CROSS JOIN pub_nsp pn
  WHERE p.pronamespace = pn.nsp_oid
    AND p.proname IN ('fn_sync_smart_completion_status', 'delete_todo_with_tombstone', 'clear_completed_todos_with_tombstones')
),
excluded_checks AS (
  SELECT
    700 AS sort_group,
    format('07_excluded:%s_objects', category) AS check_name,
    '0 excluded objects present'::text AS expected,
    format('present_count=%s', COALESCE(array_length(found_objs, 1), 0)) AS actual,
    CASE WHEN COALESCE(array_length(found_objs, 1), 0) = 0 THEN 'PASS' ELSE 'WARNING' END AS status,
    format('found=%s', COALESCE(array_to_string(found_objs, ', '), 'NONE')) AS evidence
  FROM excluded_found
  UNION ALL
  SELECT
    710 AS sort_group,
    '07_excluded:no_code_dependency_on_excluded_migrations'::text AS check_name,
    '0 references in applied functions to excluded 007-009 / scheduler objects; 010/002 satisfy parity independently of 004_scheduler & 006'::text AS expected,
    format('bad_fn_refs=%s', bad_fn_refs) AS actual,
    CASE WHEN bad_fn_refs = 0 THEN 'PASS' ELSE 'FAIL' END AS status,
    'inspected=fn_sync_smart_completion_status,delete_todo_with_tombstone,clear_completed_todos_with_tombstones'::text AS evidence
  FROM excluded_dep_check
  UNION ALL
  SELECT
    720 AS sort_group,
    '07_excluded:no_historical_or_sample_todo_import'::text AS check_name,
    '0 historical prod import IDs (002_import_historical_tasks) or baseline sample rows present'::text AS expected,
    format(
      'hist_import_matches=%s baseline_sample_matches=%s',
      (SELECT COUNT(*) FROM public.todos WHERE id IN ('95255954-1c20-4ce5-9756-20213f323739', 'e2f1837a-4c29-4f76-bc34-90a18734e123')),
      (SELECT COUNT(*) FROM public.todos WHERE id IN ('1', '2', '3') AND title IN ('Welcome to your sleek Todo list!', 'Try clicking the check circle to complete a task', 'Double-click or tap edit to customize tasks'))
    ) AS actual,
    CASE
      WHEN (SELECT COUNT(*) FROM public.todos WHERE id IN ('95255954-1c20-4ce5-9756-20213f323739', 'e2f1837a-4c29-4f76-bc34-90a18734e123')) > 0
        OR (SELECT COUNT(*) FROM public.todos WHERE id IN ('1', '2', '3') AND title IN ('Welcome to your sleek Todo list!', 'Try clicking the check circle to complete a task', 'Double-click or tap edit to customize tasks')) > 0
        THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    'checked_ids=[95255954-..., e2f1837a-...], sample_ids=[1,2,3]'::text AS evidence
),

-- ============================================================================
-- 8. Existing Data Integrity & Consistency Checks Across All Applied Tables
-- ============================================================================
todos_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE user_id IS NULL) AS null_user_rows,
    COUNT(*) FILTER (WHERE completed = false AND (to_jsonb(t) ->> 'completed_at') IS NOT NULL) AS active_with_completed_at,
    COUNT(*) FILTER (WHERE completed = true AND (to_jsonb(t) ->> 'completed_at') IS NULL) AS completed_missing_completed_at,
    COUNT(*) FILTER (WHERE user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.user_id)) AS orphaned_users
  FROM public.todos t
),
tombstone_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = tt.user_id)) AS orphaned_users,
    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.todos td WHERE td.user_id = tt.user_id AND td.id = tt.todo_id)) AS active_todo_tombstone_overlaps
  FROM public.todo_tombstones tt
),
comp_data_parsed AS (
  SELECT
    c.id,
    c.user_id,
    c.routine_id,
    c.date AS raw_date,
    c.completed,
    (to_jsonb(c) ->> 'status') AS raw_status,
    (to_jsonb(c) ->> 'original_date') AS raw_orig_date,
    ((to_jsonb(c) ->> 'carried_forward')::boolean) AS carried_forward,
    (c.date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$') AS date_iso_ok,
    CASE
      WHEN c.date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
        substring(c.date, 9, 2)::int <= (
          CASE
            WHEN substring(c.date, 6, 2)::int IN (4, 6, 9, 11) THEN 30
            WHEN substring(c.date, 6, 2)::int = 2 THEN
              CASE
                WHEN (substring(c.date, 1, 4)::int % 400 = 0
                  OR (substring(c.date, 1, 4)::int % 4 = 0 AND substring(c.date, 1, 4)::int % 100 <> 0))
                THEN 29
                ELSE 28
              END
            ELSE 31
          END
        )
      ELSE false
    END AS date_cal_ok,
    CASE
      WHEN (to_jsonb(c) ->> 'original_date') ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
        substring((to_jsonb(c) ->> 'original_date'), 9, 2)::int <= (
          CASE
            WHEN substring((to_jsonb(c) ->> 'original_date'), 6, 2)::int IN (4, 6, 9, 11) THEN 30
            WHEN substring((to_jsonb(c) ->> 'original_date'), 6, 2)::int = 2 THEN
              CASE
                WHEN (substring((to_jsonb(c) ->> 'original_date'), 1, 4)::int % 400 = 0
                  OR (substring((to_jsonb(c) ->> 'original_date'), 1, 4)::int % 4 = 0 AND substring((to_jsonb(c) ->> 'original_date'), 1, 4)::int % 100 <> 0))
                THEN 29
                ELSE 28
              END
            ELSE 31
          END
        )
      ELSE false
    END AS orig_cal_ok
  FROM public.smart_routine_completions c
),
comp_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE raw_date IS NULL OR NOT date_iso_ok OR NOT date_cal_ok) AS bad_dates,
    COUNT(*) FILTER (WHERE raw_orig_date IS NOT NULL AND (NOT orig_cal_ok OR (date_cal_ok AND raw_orig_date > raw_date))) AS bad_orig_dates,
    COUNT(*) FILTER (
      WHERE (raw_status = 'completed' AND completed IS DISTINCT FROM true)
         OR (raw_status IN ('pending', 'postponed', 'cancelled') AND completed IS DISTINCT FROM false)
         OR raw_status NOT IN ('completed', 'pending', 'postponed', 'cancelled')
         OR raw_status IS NULL
    ) AS status_completed_drift,
    COUNT(*) FILTER (WHERE carried_forward = true AND raw_orig_date IS NULL) AS carried_without_orig,
    COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.smart_routines sr WHERE sr.id = comp_data_parsed.routine_id)) AS orphaned_routines
  FROM comp_data_parsed
),
routines_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE (to_jsonb(r) ->> 'recurrence') NOT IN ('daily', 'once') OR (to_jsonb(r) ->> 'recurrence') IS NULL) AS bad_recurrence,
    COUNT(*) FILTER (
      WHERE (to_jsonb(r) ->> 'start_date') IS NOT NULL
        AND (to_jsonb(r) ->> 'end_date') IS NOT NULL
        AND (to_jsonb(r) ->> 'end_date') < (to_jsonb(r) ->> 'start_date')
    ) AS bad_date_range
  FROM public.smart_routines r
),
reports_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (
      WHERE r.date IS NULL
         OR r.date !~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
    ) AS non_iso_report_dates,
    COUNT(*) FILTER (
      WHERE r.total_routines > 0
        AND COALESCE((to_jsonb(r) ->> 'eligible_count')::int, -1) = 0
        AND COALESCE((to_jsonb(r) ->> 'postponed_count')::int, 0) = r.total_routines
        AND COALESCE((to_jsonb(r) ->> 'is_streak_qualified')::boolean, false) = true
    ) AS invalid_all_postponed_qualified
  FROM public.smart_routine_reports r
),
settings_data_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (
      WHERE COALESCE((to_jsonb(s) ->> 'streak_threshold')::int, 0) < 1
         OR COALESCE((to_jsonb(s) ->> 'streak_threshold')::int, 0) > 100
    ) AS bad_threshold,
    COUNT(*) FILTER (
      WHERE jsonb_typeof(to_jsonb(s) -> 'deleted_report_dates') IS DISTINCT FROM 'array'
    ) AS non_array_deleted_report_dates
  FROM public.smart_routine_settings s
),
data_checks AS (
  SELECT
    800 AS sort_group,
    '08_data:todos_integrity'::text AS check_name,
    'null_user=0 orphaned_users=0 active_with_completed_at=0 (completed_missing_completed_at=0 ideal)'::text AS expected,
    format(
      'rows=%s null_user=%s orphaned=%s active_with_completed_at=%s completed_missing_completed_at=%s',
      total_rows, null_user_rows, orphaned_users, active_with_completed_at, completed_missing_completed_at
    ) AS actual,
    CASE
      WHEN null_user_rows > 0 OR orphaned_users > 0 OR active_with_completed_at > 0 THEN 'FAIL'
      WHEN completed_missing_completed_at > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    'migrations=001+011'::text AS evidence
  FROM todos_data_stats
  UNION ALL
  SELECT
    810 AS sort_group,
    '08_data:todo_tombstones_integrity'::text AS check_name,
    'orphaned_users=0 active_todo_tombstone_overlaps=0'::text AS expected,
    format('rows=%s orphaned=%s active_overlaps=%s', total_rows, orphaned_users, active_todo_tombstone_overlaps) AS actual,
    CASE
      WHEN orphaned_users > 0 THEN 'FAIL'
      WHEN active_todo_tombstone_overlaps > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    'migration=012'::text AS evidence
  FROM tombstone_data_stats
  UNION ALL
  SELECT
    820 AS sort_group,
    '08_data:smart_routine_completions_integrity'::text AS check_name,
    'bad_dates=0 bad_orig_dates=0 status_drift=0 orphaned_routines=0'::text AS expected,
    format(
      'rows=%s bad_dates=%s bad_orig_dates=%s status_drift=%s orphaned_routines=%s carried_without_orig=%s',
      total_rows, bad_dates, bad_orig_dates, status_completed_drift, orphaned_routines, carried_without_orig
    ) AS actual,
    CASE
      WHEN bad_dates > 0 OR bad_orig_dates > 0 OR status_completed_drift > 0 OR orphaned_routines > 0 THEN 'FAIL'
      WHEN carried_without_orig > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    'migrations=002+003+004+005'::text AS evidence
  FROM comp_data_stats
  UNION ALL
  SELECT
    830 AS sort_group,
    '08_data:smart_routines_reports_settings_integrity'::text AS check_name,
    'bad_recurrence=0 bad_date_range=0 bad_all_postponed=0 bad_threshold=0 non_array_tombstones=0'::text AS expected,
    format(
      'routines=%s(bad_rec=%s bad_range=%s) reports=%s(non_iso=%s bad_postponed=%s) settings=%s(bad_thresh=%s bad_deleted_arr=%s)',
      (SELECT total_rows FROM routines_data_stats),
      (SELECT bad_recurrence FROM routines_data_stats),
      (SELECT bad_date_range FROM routines_data_stats),
      (SELECT total_rows FROM reports_data_stats),
      (SELECT non_iso_report_dates FROM reports_data_stats),
      (SELECT invalid_all_postponed_qualified FROM reports_data_stats),
      (SELECT total_rows FROM settings_data_stats),
      (SELECT bad_threshold FROM settings_data_stats),
      (SELECT non_array_deleted_report_dates FROM settings_data_stats)
    ) AS actual,
    CASE
      WHEN (SELECT bad_recurrence + bad_date_range FROM routines_data_stats) > 0
        OR (SELECT invalid_all_postponed_qualified FROM reports_data_stats) > 0
        OR (SELECT bad_threshold + non_array_deleted_report_dates FROM settings_data_stats) > 0
        THEN 'FAIL'
      WHEN (SELECT non_iso_report_dates FROM reports_data_stats) > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    'migrations=003+004+010'::text AS evidence
),

-- ============================================================================
-- 9. Consolidated Results & Final PASS / FAIL / WARNING Summary
-- ============================================================================
all_checks AS (
  SELECT * FROM env_checks
  UNION ALL SELECT * FROM table_checks
  UNION ALL SELECT * FROM column_checks
  UNION ALL SELECT * FROM pk_checks
  UNION ALL SELECT * FROM fk_checks
  UNION ALL SELECT * FROM uq_checks
  UNION ALL SELECT * FROM chk_checks
  UNION ALL SELECT * FROM idx_checks
  UNION ALL SELECT * FROM rls_priv_checks
  UNION ALL SELECT * FROM policy_checks
  UNION ALL SELECT * FROM m003_fn_trg_checks
  UNION ALL SELECT * FROM m012_rpc_checks
  UNION ALL SELECT * FROM excluded_checks
  UNION ALL SELECT * FROM data_checks
),
summary_totals AS (
  SELECT
    COUNT(*) AS total_checks,
    COUNT(*) FILTER (WHERE status = 'PASS') AS pass_count,
    COUNT(*) FILTER (WHERE status = 'FAIL') AS fail_count,
    COUNT(*) FILTER (WHERE status = 'WARNING') AS warning_count,
    COUNT(*) FILTER (WHERE sort_group < 500 AND status = 'FAIL') AS schema_object_fails,
    COUNT(*) FILTER (WHERE sort_group BETWEEN 500 AND 699 AND status = 'FAIL') AS security_rpc_fails,
    COUNT(*) FILTER (WHERE sort_group BETWEEN 700 AND 799 AND status IN ('FAIL', 'WARNING')) AS excluded_issues,
    COUNT(*) FILTER (WHERE sort_group >= 800 AND status = 'FAIL') AS data_fails,
    COUNT(*) FILTER (WHERE status = 'WARNING') AS total_warnings
  FROM all_checks
),
final_summary_row AS (
  SELECT
    9999 AS sort_group,
    '99_FINAL_VERIFICATION_SUMMARY'::text AS check_name,
    'FAIL=0 across all Base, 001, 002, 003, 004-streak, 005, 010, 011 & 012 checks'::text AS expected,
    format(
      'TOTAL=%s | PASS=%s | FAIL=%s | WARNING=%s',
      total_checks, pass_count, fail_count, warning_count
    ) AS actual,
    CASE
      WHEN fail_count > 0 THEN 'FAIL'
      WHEN warning_count > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status,
    format(
      'schema_fails=%s security_rpc_fails=%s excluded_issues=%s data_fails=%s warnings=%s | target_ref=dhuxdiqtxdogsmdbgpzd',
      schema_object_fails, security_rpc_fails, excluded_issues, data_fails, total_warnings
    ) AS evidence
  FROM summary_totals
)
SELECT
  check_name,
  expected,
  actual,
  status,
  evidence
FROM (
  SELECT * FROM all_checks
  UNION ALL
  SELECT * FROM final_summary_row
) combined
ORDER BY sort_group ASC, check_name ASC;
