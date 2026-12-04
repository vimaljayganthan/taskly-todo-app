-- ==============================================================================
-- Taskly - Staging Database Migration: Persistent Todo Backup Completion Timestamp
-- File: scripts/011_todo_backup_completed_at.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 14+) — ref: dhuxdiqtxdogsmdbgpzd
-- Target Table: public.todos
-- Purpose:
--   Adds explicit `completed_at` (TIMESTAMPTZ DEFAULT NULL) on todo backup
--   records so new completions persist an explicit timestamp. Pre-existing
--   completed rows backfilled from COALESCE(updated_at, created_at, NOW())
--   are best-effort ESTIMATES, NOT verified historical completion timestamps.
--
-- Notice:
--   DO NOT EXECUTE WITHOUT EXPLICIT SEPARATE USER AUTHORIZATION.
--   Intended exclusively for Supabase staging project ref dhuxdiqtxdogsmdbgpzd.
--   Never fall back to production (liucmamlownxfshnaxtc) and never embed
--   credentials or hardcoded connection details.
--   Verify the connected staging Supabase project manually before running.
--   SET LOCAL taskly.target_project_ref is an explicit operator assertion only —
--   PostgreSQL custom settings are NOT authoritative Supabase project detection.
-- ==============================================================================

BEGIN;

SET LOCAL taskly.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';

-- 0A. Transaction Staging Marker & Production-Ref Guard (Operator Assertion Only)
-- IMPORTANT: Custom PostgreSQL settings reflect operator assertions within the
-- session/transaction and do NOT authoritatively prove the connected Supabase
-- project identity. Still fails closed on forbidden production ref
-- ('liucmamlownxfshnaxtc'), non-staging env settings, empty markers, or mismatches.
DO $$
DECLARE
  c_expected_ref CONSTANT TEXT := 'dhuxdiqtxdogsmdbgpzd';
  c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';
  v_target_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.target_project_ref', true), '')), '');
  v_expected_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.expected_supabase_ref', true), '')), '');
  v_app_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('app.supabase_project_ref', true), '')), '');
  v_sb_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('supabase.project_ref', true), '')), '');
  v_taskly_env TEXT := NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('taskly.env', true), ''))), '');
  v_app_env TEXT := NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('app.environment', true), ''))), '');
  v_resolved_ref TEXT;
BEGIN
  IF v_taskly_env = 'production' OR v_app_env = 'production'
     OR (v_taskly_env IS NOT NULL AND v_taskly_env <> 'staging')
     OR (v_app_env IS NOT NULL AND v_app_env <> 'staging') THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [011]: Environment lock rejected execution (taskly.env=%, app.environment=%). Staging only (%).',
      COALESCE(v_taskly_env, '<unset>'), COALESCE(v_app_env, '<unset>'), c_expected_ref;
  END IF;

  IF c_forbidden_prod_ref IN (v_target_ref, v_expected_ref, v_app_ref, v_sb_ref) THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [011]: Refusing execution against forbidden production project ref "%". Locked strictly to staging ref "%".',
      c_forbidden_prod_ref, c_expected_ref;
  END IF;

  v_resolved_ref := COALESCE(v_target_ref, v_expected_ref, v_app_ref, v_sb_ref);

  IF v_resolved_ref IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [011]: Explicit staging project assertion required (%). Never allow production fallback.',
      c_expected_ref;
  END IF;

  IF (v_target_ref IS NOT NULL AND v_target_ref <> c_expected_ref)
     OR (v_expected_ref IS NOT NULL AND v_expected_ref <> c_expected_ref)
     OR (v_app_ref IS NOT NULL AND v_app_ref <> c_expected_ref)
     OR (v_sb_ref IS NOT NULL AND v_sb_ref <> c_expected_ref) THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [011]: Staging project assertion mismatch (expected="%", target_ref=%, expected_ref=%, app_ref=%, supabase_ref=%). Aborting without fallback.',
      c_expected_ref,
      COALESCE(v_target_ref, '<unset>'),
      COALESCE(v_expected_ref, '<unset>'),
      COALESCE(v_app_ref, '<unset>'),
      COALESCE(v_sb_ref, '<unset>');
  END IF;
END $$;

-- 0B. Fail-Closed Prerequisite Verification (Requires Base Schema + Migration 001)
DO $$
DECLARE
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_bad_cols TEXT;
BEGIN
  IF pg_catalog.to_regclass('public.todos') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Table public.todos does not exist. Apply base schema and Migration 001 first.'
      USING ERRCODE = '42P01';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'todos'
      AND column_name = 'user_id'
      AND udt_name = 'uuid'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Column public.todos.user_id (UUID NOT NULL) missing. Apply Migration 001 before Migration 011.'
      USING ERRCODE = '42703';
  END IF;

  SELECT string_agg(
    format('%s (expected %s, found %s)', ec.column_name, ec.exp_udt, COALESCE(c.udt_name, 'MISSING')),
    '; '
  )
  INTO v_bad_cols
  FROM (
    VALUES
      ('completed',  'bool'),
      ('created_at', 'timestamptz'),
      ('updated_at', 'timestamptz')
  ) AS ec(column_name, exp_udt)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = 'todos'
   AND c.column_name = ec.column_name
  WHERE c.udt_name IS DISTINCT FROM ec.exp_udt;

  IF v_bad_cols IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Prerequisite column(s) missing or type mismatch on public.todos: %.', v_bad_cols
      USING ERRCODE = '42703';
  END IF;

  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_enabled, v_rls_forced
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'todos';

  IF v_rls_enabled IS DISTINCT FROM true OR v_rls_forced IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: public.todos must have ENABLE and FORCE ROW LEVEL SECURITY active before Migration 011.'
      USING ERRCODE = '42501';
  END IF;
END $$;

-- 1. Add idempotent completed_at column to public.todos and verify schema
ALTER TABLE public.todos
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ DEFAULT NULL;

DO $$
DECLARE
  v_col_udt TEXT;
  v_col_nullable TEXT;
  v_col_default TEXT;
  v_default_norm TEXT;
BEGIN
  SELECT
    udt_name,
    is_nullable,
    column_default,
    NULLIF(
      lower(btrim(regexp_replace(COALESCE(column_default, ''), '\s*::\s*(timestamptz|timestamp with time zone|text)\s*', '', 'gi'))),
      ''
    )
  INTO v_col_udt, v_col_nullable, v_col_default, v_default_norm
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'todos'
    AND column_name = 'completed_at';

  IF v_col_udt IS DISTINCT FROM 'timestamptz'
     OR v_col_nullable IS DISTINCT FROM 'YES'
     OR (v_default_norm IS NOT NULL AND v_default_norm <> 'null') THEN
    RAISE EXCEPTION 'Migration 011 conflict: public.todos.completed_at expected (udt=timestamptz, nullable=YES, default=NULL), found (udt=%, nullable=%, default=%). Aborting safely.',
      v_col_udt, v_col_nullable, COALESCE(v_col_default, 'NULL');
  END IF;
END $$;

-- 2. Best-effort backfill of completed_at for existing completed todo records
-- NOTE: Backfilled timestamps derived from COALESCE(updated_at, created_at, NOW())
-- are ESTIMATES only, NOT verified historical completion times.
UPDATE public.todos
SET completed_at = COALESCE(updated_at, created_at, NOW())
WHERE completed = true
  AND completed_at IS NULL;

-- 3. Clear stale completed_at on active (non-completed) records if any
UPDATE public.todos
SET completed_at = NULL
WHERE completed = false
  AND completed_at IS NOT NULL;

-- 4. Index for efficient backup/history sorting and analytics queries
CREATE INDEX IF NOT EXISTS idx_todos_user_completed_at
  ON public.todos (user_id, completed_at DESC);

-- 5. Post-Migration Verification (Fail-closed)
DO $$
DECLARE
  v_col_udt TEXT;
  v_col_nullable TEXT;
  v_col_default TEXT;
  v_default_norm TEXT;
  v_idx_valid BOOLEAN;
  v_idx_ready BOOLEAN;
  v_idx_unique BOOLEAN;
  v_idx_amname NAME;
  v_idx_has_expr BOOLEAN;
  v_idx_has_pred BOOLEAN;
  v_idx_nkeyatts INTEGER;
  v_idx_natts INTEGER;
  v_idx_cols NAME[];
  v_idx_desc_flags BOOLEAN[];
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
BEGIN
  SELECT
    udt_name,
    is_nullable,
    column_default,
    NULLIF(
      lower(btrim(regexp_replace(COALESCE(column_default, ''), '\s*::\s*(timestamptz|timestamp with time zone|text)\s*', '', 'gi'))),
      ''
    )
  INTO v_col_udt, v_col_nullable, v_col_default, v_default_norm
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'todos'
    AND column_name = 'completed_at';

  IF v_col_udt IS DISTINCT FROM 'timestamptz'
     OR v_col_nullable IS DISTINCT FROM 'YES'
     OR (v_default_norm IS NOT NULL AND v_default_norm <> 'null') THEN
    RAISE EXCEPTION 'POST-CHECK FAILED: public.todos.completed_at expected (timestamptz, nullable=YES, default=NULL), found (%, %, %)',
      v_col_udt, v_col_nullable, COALESCE(v_col_default, 'NULL');
  END IF;

  SELECT
    i.indisvalid,
    i.indisready,
    i.indisunique,
    am.amname,
    (i.indexprs IS NOT NULL),
    (i.indpred IS NOT NULL),
    i.indnkeyatts::integer,
    i.indnatts::integer,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = t.oid
       AND a.attnum = k.attnum
       AND NOT a.attisdropped
      ORDER BY k.ord
    ),
    ARRAY(
      SELECT ((k.opt & 1) = 1)
      FROM pg_catalog.unnest(i.indoption) WITH ORDINALITY AS k(opt, ord)
      ORDER BY k.ord
    )
  INTO
    v_idx_valid,
    v_idx_ready,
    v_idx_unique,
    v_idx_amname,
    v_idx_has_expr,
    v_idx_has_pred,
    v_idx_nkeyatts,
    v_idx_natts,
    v_idx_cols,
    v_idx_desc_flags
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_catalog.pg_am am ON am.oid = c.relam
  JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'todos'
    AND cn.nspname = 'public'
    AND c.relname = 'idx_todos_user_completed_at'
    AND c.relkind = 'i';

  IF v_idx_valid IS DISTINCT FROM true
     OR v_idx_ready IS DISTINCT FROM true
     OR v_idx_unique IS DISTINCT FROM false
     OR v_idx_amname IS DISTINCT FROM 'btree'
     OR v_idx_has_expr IS DISTINCT FROM false
     OR v_idx_has_pred IS DISTINCT FROM false
     OR v_idx_nkeyatts IS DISTINCT FROM 2
     OR v_idx_natts IS DISTINCT FROM 2
     OR v_idx_cols IS DISTINCT FROM ARRAY['user_id', 'completed_at']::name[]
     OR v_idx_desc_flags IS DISTINCT FROM ARRAY[false, true]::boolean[] THEN
    RAISE EXCEPTION 'POST-CHECK FAILED: Index public.idx_todos_user_completed_at on public.todos did not match expected definition (valid=%, ready=%, unique=%, am=%, expr=%, pred=%, nkeyatts=%, natts=%, cols=%, desc=%).',
      v_idx_valid, v_idx_ready, v_idx_unique, v_idx_amname, v_idx_has_expr, v_idx_has_pred, v_idx_nkeyatts, v_idx_natts, v_idx_cols, v_idx_desc_flags;
  END IF;

  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_enabled, v_rls_forced
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'todos';

  IF v_rls_enabled IS DISTINCT FROM true OR v_rls_forced IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'POST-CHECK FAILED: public.todos lost ENABLE/FORCE ROW LEVEL SECURITY state.';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ==============================================================================
-- Rollback Instructions (Manual):
--   BEGIN;
--   DROP INDEX IF EXISTS idx_todos_user_completed_at;
--   ALTER TABLE public.todos DROP COLUMN IF EXISTS completed_at;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
-- ==============================================================================
