-- ==============================================================================
-- Taskly - Read-Only Production Migration Readiness Check (010, 011, 012)
-- File: scripts/prod_010_011_012_read_only_check.sql
-- Target Production Project: liucmamlownxfshnaxtc (Verify in Supabase SQL Editor!)
-- Strictly Read-Only: ZERO DDL, ZERO DML, ZERO role/ACL changes.
-- ==============================================================================

-- 1A. Migration 010 columns on smart_routines / smart_routine_reports / smart_routine_settings
SELECT
  expected.table_name,
  expected.column_name,
  expected.expected_udt,
  COALESCE(c.udt_name, 'MISSING') AS actual_udt,
  expected.expected_nullable,
  COALESCE(c.is_nullable, 'MISSING') AS actual_nullable,
  c.column_default,
  CASE
    WHEN c.udt_name = expected.expected_udt
     AND c.is_nullable = expected.expected_nullable
    THEN 'PRESENT'
    ELSE 'MISSING_OR_MISMATCH'
  END AS status
FROM (
  VALUES
    ('smart_routines',         'start_date',           'date',        'YES'),
    ('smart_routines',         'end_date',             'date',        'YES'),
    ('smart_routines',         'recurrence',           'varchar',     'NO'),
    ('smart_routines',         'deleted_at',           'timestamptz', 'YES'),
    ('smart_routine_reports',  'is_reconciled',        'bool',        'NO'),
    ('smart_routine_reports',  'routines_snapshot',    'jsonb',       'NO'),
    ('smart_routine_reports',  'status_badge',         'varchar',     'YES'),
    ('smart_routine_reports',  'closing_statement',    'text',        'YES'),
    ('smart_routine_settings', 'deleted_report_dates', 'jsonb',       'NO'),
    ('smart_routine_settings', 'timezone',             'varchar',     'NO')
) AS expected(table_name, column_name, expected_udt, expected_nullable)
LEFT JOIN information_schema.columns c
  ON c.table_schema = 'public'
 AND c.table_name = expected.table_name
 AND c.column_name = expected.column_name
ORDER BY expected.table_name, expected.column_name;

-- 1B. Migration 010 predecessor columns (003/004/005) & check constraints & indexes
SELECT
  expected.table_name,
  expected.column_name,
  COALESCE(c.udt_name, 'MISSING') AS actual_udt
FROM (
  VALUES
    ('smart_routine_completions', 'status'),
    ('smart_routine_completions', 'original_date'),
    ('smart_routine_completions', 'title_override'),
    ('smart_routine_reports',     'is_streak_qualified'),
    ('smart_routine_settings',    'streak_reset_at')
) AS expected(table_name, column_name)
LEFT JOIN information_schema.columns c
  ON c.table_schema = 'public'
 AND c.table_name = expected.table_name
 AND c.column_name = expected.column_name
ORDER BY expected.table_name, expected.column_name;

SELECT
  t.relname AS table_name,
  c.conname AS constraint_name,
  c.contype,
  c.convalidated,
  pg_catalog.pg_get_constraintdef(c.oid, true) AS definition
FROM pg_catalog.pg_constraint c
JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname IN ('smart_routines', 'smart_routine_completions')
  AND c.conname IN (
    'chk_smart_routines_recurrence',
    'chk_smart_routines_date_range',
    'uq_smart_completions_user_routine_date'
  )
ORDER BY t.relname, c.conname;

SELECT
  tbl.relname AS table_name,
  idx.relname AS index_name,
  i.indisvalid,
  i.indisready,
  i.indisunique,
  pg_catalog.pg_get_indexdef(idx.oid) AS index_def
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
WHERE ns.nspname = 'public'
  AND idx.relname IN ('idx_smart_routines_user_active', 'idx_smart_completions_user_routine_date')
ORDER BY tbl.relname, idx.relname;

-- 2A. Migration 011 prerequisites & completed_at status on public.todos
SELECT
  expected.column_name,
  expected.expected_udt,
  COALESCE(c.udt_name, 'MISSING') AS actual_udt,
  COALESCE(c.is_nullable, 'MISSING') AS is_nullable,
  c.column_default,
  CASE WHEN c.udt_name = expected.expected_udt THEN 'PRESENT' ELSE 'MISSING' END AS status
FROM (
  VALUES
    ('user_id',      'uuid'),
    ('completed',    'bool'),
    ('created_at',   'timestamptz'),
    ('updated_at',   'timestamptz'),
    ('completed_at', 'timestamptz')
) AS expected(column_name, expected_udt)
LEFT JOIN information_schema.columns c
  ON c.table_schema = 'public'
 AND c.table_name = 'todos'
 AND c.column_name = expected.column_name
ORDER BY expected.column_name;

-- 2B. Migration 011 backfill volume estimate on public.todos (read-only counts)
SELECT
  COUNT(*) AS total_todo_rows,
  COUNT(*) FILTER (WHERE completed = true) AS completed_rows_to_backfill_if_null,
  COUNT(*) FILTER (WHERE completed = false) AS active_rows_expected_null
FROM public.todos;

-- 2C. RLS state, ownership & table ACL inspection across todos / todo_tombstones / Smart Lists
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner_role
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'todos',
    'todo_tombstones',
    'smart_routines',
    'smart_routine_completions',
    'smart_routine_reports',
    'smart_routine_settings'
  )
ORDER BY c.relname;

SELECT
  c.relname AS table_name,
  CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END AS grantee,
  a.privilege_type,
  a.is_grantable
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'todos',
    'todo_tombstones',
    'smart_routines',
    'smart_routine_completions',
    'smart_routine_reports',
    'smart_routine_settings'
  )
ORDER BY c.relname, grantee, a.privilege_type;

-- 2D. Migration 011 index check on public.todos
SELECT
  idx.relname AS index_name,
  i.indisvalid,
  i.indisready,
  i.indisunique,
  am.amname AS access_method,
  pg_catalog.pg_get_indexdef(idx.oid) AS index_def
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
JOIN pg_catalog.pg_am am ON am.oid = idx.relam
WHERE ns.nspname = 'public'
  AND tbl.relname = 'todos'
  AND idx.relname = 'idx_todos_user_completed_at';

-- 3A. Migration 012 tombstones table, columns, PK, FK, and index
SELECT
  COALESCE(c.relname, 'MISSING: public.todo_tombstones') AS table_status,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM (SELECT 'todo_tombstones'::name AS target) t
LEFT JOIN pg_catalog.pg_class c ON c.relname = t.target
LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public';

SELECT
  c.conname AS constraint_name,
  c.contype,
  c.convalidated,
  c.confdeltype,
  pg_catalog.pg_get_constraintdef(c.oid, true) AS definition
FROM pg_catalog.pg_constraint c
JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname = 'todo_tombstones'
ORDER BY c.contype, c.conname;

SELECT
  idx.relname AS index_name,
  i.indisvalid,
  i.indisready,
  i.indisunique,
  am.amname AS access_method,
  pg_catalog.pg_get_indexdef(idx.oid) AS index_def
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
JOIN pg_catalog.pg_am am ON am.oid = idx.relam
WHERE ns.nspname = 'public'
  AND tbl.relname = 'todo_tombstones';

-- 3B. Migration 012 & Smart Lists RLS policy audit
SELECT
  tablename,
  policyname,
  permissive,
  cmd,
  roles,
  qual,
  with_check
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'todo_tombstones',
    'smart_routines',
    'smart_routine_completions',
    'smart_routine_reports',
    'smart_routine_settings'
  )
ORDER BY tablename, policyname;

-- 3C. Migration 012 RPCs & EXECUTE ACL inspection (defines 2 RPCs; also checks whether any unrelated/legacy 3rd RPC exists)
SELECT
  expected.fn_name,
  COALESCE(pg_catalog.pg_get_function_identity_arguments(p.oid), 'MISSING') AS args,
  COALESCE(pg_catalog.pg_get_userbyid(p.proowner), 'MISSING') AS owner_role,
  p.prosecdef AS security_definer,
  p.proconfig AS function_config
FROM (
  VALUES
    ('delete_todo_with_tombstone'),
    ('clear_completed_todos_with_tombstones'),
    ('create_todo_checked')
) AS expected(fn_name)
LEFT JOIN pg_catalog.pg_proc p
  ON p.proname = expected.fn_name
 AND p.pronamespace = 'public'::regnamespace
ORDER BY expected.fn_name;

SELECT
  p.proname AS fn_name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS args,
  CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, acl.grantee::text) END AS grantee,
  acl.privilege_type,
  acl.is_grantable
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
LEFT JOIN pg_catalog.pg_roles r ON r.oid = acl.grantee
WHERE n.nspname = 'public'
  AND p.proname IN (
    'delete_todo_with_tombstone',
    'clear_completed_todos_with_tombstones',
    'create_todo_checked'
  )
ORDER BY p.proname, grantee, acl.privilege_type;

-- 3D. Owner role check (postgres rolbypassrls)
SELECT rolname, rolbypassrls, rolsuper
FROM pg_catalog.pg_roles
WHERE rolname = 'postgres';
