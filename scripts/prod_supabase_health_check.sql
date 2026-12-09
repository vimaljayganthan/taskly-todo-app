-- ==============================================================================
-- Taskly - Production Supabase Read-Only Health, Index & Data Integrity Audit
-- File: scripts/prod_supabase_health_check.sql
-- Target Production Project: liucmamlownxfshnaxtc (https://liucmamlownxfshnaxtc.supabase.co)
-- ==============================================================================
-- Strictly READ-ONLY: Single SELECT ... UNION ALL / diagnostic query set.
-- Zero DDL, zero DML, zero GRANT/REVOKE, zero personal emails or credentials.
-- Safe to run directly in Supabase Dashboard -> SQL Editor.
-- ==============================================================================

-- 1. Schema, Table Inventory, Estimated Rows & Disk Sizes
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.reltuples::bigint AS estimated_rows,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
  pg_size_pretty(pg_relation_size(c.oid)) AS heap_size,
  pg_size_pretty(pg_indexes_size(c.oid)) AS indexes_size,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS force_rls
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC, c.relname;

-- 2. Primary Keys, Unique Constraints, Foreign Keys & Check Constraints
SELECT
  t.relname AS table_name,
  con.conname AS constraint_name,
  con.contype AS constraint_type, -- p=PK, u=Unique, f=FK, c=Check
  con.convalidated AS is_validated,
  pg_catalog.pg_get_constraintdef(con.oid, true) AS definition
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
ORDER BY t.relname, con.contype, con.conname;

-- 3. Indexes & Live Usage Statistics (pg_stat_user_indexes)
SELECT
  s.relname AS table_name,
  s.indexrelname AS index_name,
  i.indisunique AS is_unique,
  i.indisprimary AS is_primary,
  i.indisvalid AS is_valid,
  s.idx_scan,
  s.idx_tup_read,
  s.idx_tup_fetch,
  pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size,
  pg_catalog.pg_get_indexdef(s.indexrelid) AS index_definition
FROM pg_catalog.pg_stat_user_indexes s
JOIN pg_catalog.pg_index i ON i.indexrelid = s.indexrelid
WHERE s.schemaname = 'public'
ORDER BY s.relname, s.idx_scan ASC, pg_relation_size(s.indexrelid) DESC;

-- 4. RLS Policy Audit & auth.uid() initPlan Check
SELECT
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check,
  CASE
    WHEN (qual LIKE '%auth.uid()%' AND qual NOT LIKE '%select auth.uid()%')
      OR (with_check LIKE '%auth.uid()%' AND with_check NOT LIKE '%select auth.uid()%')
    THEN 'NEEDS_INITPLAN_WRAP'
    ELSE 'OK'
  END AS rls_initplan_status
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, cmd, policyname;

-- 5. Functions & Triggers in public (SECURITY DEFINER & search_path check)
SELECT
  p.proname AS function_name,
  pg_catalog.pg_get_userbyid(p.proowner) AS owner,
  p.prosecdef AS is_security_definer,
  p.proconfig AS config_settings,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS args
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.proname;

SELECT
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled,
  pg_catalog.pg_get_triggerdef(t.oid, true) AS trigger_definition
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
ORDER BY c.relname, t.tgname;

-- 6. Read-Only Data Integrity & Anomaly Counts (Zero PII Returned)
SELECT 'todos.stale_completed_at_when_incomplete' AS check_name,
       COUNT(*) AS affected_count
FROM public.todos
WHERE completed = false AND completed_at IS NOT NULL
UNION ALL
SELECT 'todos.completed_missing_completed_at' AS check_name,
       COUNT(*) AS affected_count
FROM public.todos
WHERE completed = true AND completed_at IS NULL
UNION ALL
SELECT 'todos.null_title_or_empty' AS check_name,
       COUNT(*) AS affected_count
FROM public.todos
WHERE title IS NULL OR btrim(title) = ''
UNION ALL
SELECT 'smart_routine_completions.orphan_routine_id' AS check_name,
       COUNT(*) AS affected_count
FROM public.smart_routine_completions c
LEFT JOIN public.smart_routines r ON r.id = c.routine_id
WHERE r.id IS NULL
UNION ALL
SELECT 'smart_routine_completions.status_completed_mismatch' AS check_name,
       COUNT(*) AS affected_count
FROM public.smart_routine_completions
WHERE (status = 'completed' AND completed = false)
   OR (status IN ('pending', 'postponed', 'cancelled') AND completed = true)
UNION ALL
SELECT 'smart_routine_completions.invalid_date_format' AS check_name,
       COUNT(*) AS affected_count
FROM public.smart_routine_completions
WHERE date !~ '^\d{4}-\d{2}-\d{2}$'
UNION ALL
SELECT 'smart_routine_reports.invalid_date_format' AS check_name,
       COUNT(*) AS affected_count
FROM public.smart_routine_reports
WHERE date !~ '^\d{4}-\d{2}-\d{2}$';

-- 7. Storage Buckets & Extension Inventory
SELECT id, name, public, file_size_limit, allowed_mime_types, created_at
FROM storage.buckets
ORDER BY name;

SELECT extname, extversion
FROM pg_catalog.pg_extension
ORDER BY extname;
