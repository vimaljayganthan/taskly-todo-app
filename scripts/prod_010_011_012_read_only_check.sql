-- ==============================================================================
-- Taskly - Read-Only Production Migration Readiness Check (010, 011, 012)
-- File: scripts/prod_010_011_012_read_only_check.sql
-- Target Production Project: liucmamlownxfshnaxtc (Verify in Supabase SQL Editor!)
-- Strictly Read-Only: ZERO DDL, ZERO DML, ZERO role/ACL changes.
-- ==============================================================================

-- 1. Migration 010 columns on smart_routines / smart_routine_reports / smart_routine_settings
SELECT
  expected.table_name,
  expected.column_name,
  expected.expected_udt,
  COALESCE(c.udt_name, 'MISSING') AS actual_udt,
  COALESCE(c.is_nullable, 'MISSING') AS is_nullable,
  c.column_default,
  CASE WHEN c.udt_name = expected.expected_udt THEN 'PRESENT' ELSE 'MISSING_OR_MISMATCH' END AS status
FROM (
  VALUES
    ('smart_routines',           'start_date',           'date'),
    ('smart_routines',           'end_date',             'date'),
    ('smart_routines',           'recurrence',           'varchar'),
    ('smart_routines',           'deleted_at',           'timestamptz'),
    ('smart_routine_reports',    'is_reconciled',        'bool'),
    ('smart_routine_reports',    'routines_snapshot',    'jsonb'),
    ('smart_routine_reports',    'status_badge',         'varchar'),
    ('smart_routine_reports',    'closing_statement',    'text'),
    ('smart_routine_settings',   'deleted_report_dates', 'jsonb'),
    ('smart_routine_settings',   'timezone',             'varchar')
) AS expected(table_name, column_name, expected_udt)
LEFT JOIN information_schema.columns c
  ON c.table_schema = 'public'
 AND c.table_name = expected.table_name
 AND c.column_name = expected.column_name
ORDER BY expected.table_name, expected.column_name;

-- 2. Migration 011 prerequisites & completed_at status on public.todos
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

SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner_role
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('todos', 'todo_tombstones', 'smart_routines', 'smart_routine_reports', 'smart_routine_settings')
ORDER BY c.relname;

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

-- 3. Migration 012 tombstones table, policies, and RPC status
SELECT
  COALESCE(c.relname, 'MISSING: public.todo_tombstones') AS table_status,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM (SELECT 'todo_tombstones'::name AS target) t
LEFT JOIN pg_catalog.pg_class c ON c.relname = t.target
LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public';

SELECT
  policyname,
  permissive,
  cmd,
  roles,
  qual,
  with_check
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
  AND tablename = 'todo_tombstones'
ORDER BY policyname;

SELECT
  expected.fn_name,
  COALESCE(p.proname, 'MISSING') AS actual_fn,
  pg_catalog.pg_get_userbyid(p.proowner) AS owner_role,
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
