-- ==============================================================================
-- Taskly - Staging Database Migration: Smart Routine Title Override
-- File: scripts/005_smart_routine_title_override.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 14+) — ref: dhuxdiqtxdogsmdbgpzd
-- Feature: Taskly v2.1.0 - Date-Specific Routine Title Override Persistence
--
-- Notice:
--   DO NOT EXECUTE WITHOUT EXPLICIT SEPARATE USER AUTHORIZATION.
--   Intended exclusively for Supabase staging project ref dhuxdiqtxdogsmdbgpzd.
--   Never fall back to production (liucmamlownxfshnaxtc) and never embed
--   credentials or hardcoded connection details.
--   Verify the connected staging Supabase project (dhuxdiqtxdogsmdbgpzd) manually
--   before executing. This script sets taskly.target_project_ref inside the
--   transaction as an explicit operator assertion only — PostgreSQL custom
--   settings do NOT provide authoritative Supabase project detection.
--   This script is safe, idempotent, conflict-aware, non-destructive, and
--   transaction-wrapped.
--
-- Prerequisites:
--   Requires scripts/002_smart_lists_schema.sql, scripts/003_habit_streaks_schema.sql,
--   and scripts/004_streak_reset_and_carry_forward.sql on staging dhuxdiqtxdogsmdbgpzd.
--   Pre-migration checks validate transaction target/environment markers (operator
--   assertion only), prerequisite tables/columns, and the exact validated unique
--   key (user_id, routine_id, date).
--
-- Architectural Purpose:
--   Enables date-specific routine occurrences (such as Tomorrow's Routines) to
--   have independent title overrides without mutating the underlying master routine
--   in public.smart_routines or affecting other days' occurrences.
--
-- Security:
--   Preserves existing Row Level Security (ENABLE RLS without FORCE RLS) on
--   public.smart_routine_completions and verifies all 4 permissive authenticated
--   policies (smart_completions_select_policy, smart_completions_insert_policy,
--   smart_completions_update_policy, smart_completions_delete_policy) enforce
--   auth.uid() = user_id without weakening grants or adding unexpected policies.
-- ==============================================================================

BEGIN;

SET LOCAL taskly.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';

-- ------------------------------------------------------------------------------
-- Step 0: Transaction Staging Marker & Production-Ref Guard (dhuxdiqtxdogsmdbgpzd)
-- ------------------------------------------------------------------------------
-- IMPORTANT: SET LOCAL and pg_catalog.current_setting(...) reflect operator
-- assertions within PostgreSQL only — they are NOT authoritative Supabase
-- project detection and do NOT independently prove the connected database ref.
-- This guard still rejects any forbidden production ref ('liucmamlownxfshnaxtc'),
-- production/non-staging environment settings, unset/empty markers, or mismatches
-- against 'dhuxdiqtxdogsmdbgpzd'.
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
    RAISE EXCEPTION 'Pre-migration check failed [005]: Environment lock rejected execution (taskly.env=%, app.environment=%). Staging only (%).',
      COALESCE(v_taskly_env, '<unset>'), COALESCE(v_app_env, '<unset>'), c_expected_ref;
  END IF;

  IF c_forbidden_prod_ref IN (v_target_ref, v_expected_ref, v_app_ref, v_sb_ref) THEN
    RAISE EXCEPTION 'Pre-migration check failed [005]: Refusing execution against forbidden production project ref "%". Locked strictly to staging ref "%".',
      c_forbidden_prod_ref, c_expected_ref;
  END IF;

  v_resolved_ref := COALESCE(v_target_ref, v_expected_ref, v_app_ref, v_sb_ref);

  IF v_resolved_ref IS NULL THEN
    RAISE EXCEPTION 'Pre-migration check failed [005]: Explicit staging project identity required (run "SET LOCAL taskly.target_project_ref = ''%'';" in this staging session). Never allow production fallback.',
      c_expected_ref;
  END IF;

  IF (v_target_ref IS NOT NULL AND v_target_ref <> c_expected_ref)
     OR (v_expected_ref IS NOT NULL AND v_expected_ref <> c_expected_ref)
     OR (v_app_ref IS NOT NULL AND v_app_ref <> c_expected_ref)
     OR (v_sb_ref IS NOT NULL AND v_sb_ref <> c_expected_ref) THEN
    RAISE EXCEPTION 'Pre-migration check failed [005]: Staging project identity mismatch (expected="%", target_ref=%, expected_ref=%, app_ref=%, supabase_ref=%). Aborting without fallback.',
      c_expected_ref,
      COALESCE(v_target_ref, '<unset>'),
      COALESCE(v_expected_ref, '<unset>'),
      COALESCE(v_app_ref, '<unset>'),
      COALESCE(v_sb_ref, '<unset>');
  END IF;

  RAISE NOTICE 'Target marker check PASSED: transaction marked for staging ref % (operator assertion only — not authoritative project detection).', c_expected_ref;
END $$;


-- ------------------------------------------------------------------------------
-- Step 1: Pre-Migration Prerequisites & Exact Unique Key Validation
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_items TEXT := '';
  v_uq_contype "char";
  v_uq_validated BOOLEAN;
  v_uq_cols NAME[];
BEGIN
  -- 1.1 Verify prerequisite ordinary tables exist in public
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_tables
    WHERE schemaname = 'public' AND tablename = 'smart_routines'
  ) THEN
    v_missing_items := v_missing_items || ' table: public.smart_routines;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_tables
    WHERE schemaname = 'public' AND tablename = 'smart_routine_completions'
  ) THEN
    v_missing_items := v_missing_items || ' table: public.smart_routine_completions;';
  END IF;

  -- 1.2 Verify prerequisite key & predecessor columns exist on smart_routine_completions
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'user_id'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.user_id;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'routine_id'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.routine_id;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'date'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.date;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'status'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.status (Migration 003);';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'original_date'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.original_date (Migration 004);';
  END IF;

  IF v_missing_items <> '' THEN
    RAISE EXCEPTION 'Pre-migration check failed: Missing prerequisites:%', v_missing_items;
  END IF;

  -- 1.3 Exact validation of required unique constraint on (user_id, routine_id, date)
  SELECT
    c.contype,
    c.convalidated,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = t.oid
       AND a.attnum = k.attnum
       AND NOT a.attisdropped
      ORDER BY k.ord
    )
  INTO v_uq_contype, v_uq_validated, v_uq_cols
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
  JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routine_completions'
    AND c.conname = 'uq_smart_completions_user_routine_date';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-migration check failed: Required UNIQUE constraint uq_smart_completions_user_routine_date on public.smart_routine_completions(user_id, routine_id, date) is missing.';
  END IF;

  IF v_uq_contype IS NULL
     OR NOT (
       v_uq_contype = 'u'
       AND v_uq_validated IS TRUE
       AND v_uq_cols = ARRAY['user_id', 'routine_id', 'date']::name[]
     ) THEN
    RAISE EXCEPTION 'Pre-migration check failed: Conflicting definition for uq_smart_completions_user_routine_date on public.smart_routine_completions (contype=%, validated=%, cols=%). Expected validated contype = ''u'' with cols={user_id,routine_id,date}.',
      v_uq_contype, v_uq_validated, v_uq_cols;
  END IF;

  RAISE NOTICE 'Pre-migration checks PASSED: public.smart_routine_completions is ready for title_override extension.';
END $$;


-- ------------------------------------------------------------------------------
-- Step 2: Extend smart_routine_completions with title_override & Verify Schema
-- ------------------------------------------------------------------------------
-- Adds nullable TEXT column title_override with NULL default. Existing records
-- retain NULL, preserving all historical completion and streak data with zero data mutation.
ALTER TABLE public.smart_routine_completions
  ADD COLUMN IF NOT EXISTS title_override TEXT DEFAULT NULL;

DO $$
DECLARE
  v_col_type TEXT;
  v_udt_name TEXT;
  v_is_nullable TEXT;
  v_col_default TEXT;
  v_default_norm TEXT;
BEGIN
  SELECT
    c.data_type,
    c.udt_name,
    c.is_nullable,
    c.column_default,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text)', '', 'g'),
      '\s+', '', 'g'
    )
  INTO
    v_col_type,
    v_udt_name,
    v_is_nullable,
    v_col_default,
    v_default_norm
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'smart_routine_completions'
    AND c.column_name = 'title_override';

  IF v_col_type IS NULL THEN
    RAISE EXCEPTION 'Post-migration check failed: column title_override was not created on public.smart_routine_completions.';
  END IF;

  IF v_col_type IS DISTINCT FROM 'text' OR v_udt_name IS DISTINCT FROM 'text' THEN
    RAISE EXCEPTION 'Migration 005 conflict: Column public.smart_routine_completions.title_override expected TEXT (udt=text), found data_type=%, udt_name=%. Aborting safely.',
      v_col_type, v_udt_name;
  END IF;

  IF v_is_nullable IS NULL OR v_is_nullable <> 'YES' THEN
    RAISE EXCEPTION 'Migration 005 conflict: Column public.smart_routine_completions.title_override must be nullable (got is_nullable=%). Aborting safely.',
      v_is_nullable;
  END IF;

  IF v_default_norm IS NOT NULL AND v_default_norm <> 'null' THEN
    RAISE EXCEPTION 'Migration 005 conflict: Column public.smart_routine_completions.title_override must have NULL default (got default=%). Aborting safely.',
      v_col_default;
  END IF;
END $$;


-- ------------------------------------------------------------------------------
-- Step 3: Preserve Row Level Security (RLS) Without Altering Policies
-- ------------------------------------------------------------------------------
-- Confirms that ENABLE ROW LEVEL SECURITY remains active on smart_routine_completions.
-- Existing policies and FORCE RLS settings are intentionally preserved intact.
ALTER TABLE public.smart_routine_completions ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------------------------
-- Step 4: Post-Migration Security, RLS Policy & Privilege Verification
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_policy_count INTEGER;
  v_unexpected_pols TEXT;
  v_pol RECORD;
  v_qual_norm TEXT;
  v_with_check_norm TEXT;
  v_unauth_privs INTEGER;
  v_forbidden_auth_privs INTEGER;
BEGIN
  -- 4.1 Verify RLS enabled state (without altering FORCE RLS posture)
  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_enabled, v_rls_forced
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'smart_routine_completions'
    AND c.relkind = 'r';

  IF v_rls_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Post-migration check failed: RLS is not enabled on public.smart_routine_completions (relrowsecurity=%).', v_rls_enabled;
  END IF;

  IF v_rls_forced IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Post-migration check failed: Smart Lists FORCE RLS posture unexpectedly altered on public.smart_routine_completions (relforcerowsecurity=%).', v_rls_forced;
  END IF;

  -- 4.2 Verify all 4 existing owner-isolated policies remain unmodified & zero unexpected policies exist
  SELECT COUNT(*)
  INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'smart_routine_completions';

  IF v_policy_count IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'Post-migration check failed: Expected exactly 4 RLS policies on public.smart_routine_completions, found %.', v_policy_count;
  END IF;

  SELECT string_agg(quote_ident(policyname), ', ')
  INTO v_unexpected_pols
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'smart_routine_completions'
    AND policyname NOT IN (
      'smart_completions_select_policy',
      'smart_completions_insert_policy',
      'smart_completions_update_policy',
      'smart_completions_delete_policy'
    );

  IF v_unexpected_pols IS NOT NULL THEN
    RAISE EXCEPTION 'Post-migration check failed: Unexpected RLS policies detected on public.smart_routine_completions: %.', v_unexpected_pols;
  END IF;

  FOR v_pol IN
    WITH expected_policies(policy_name, expected_cmd, check_qual, check_with_check) AS (
      VALUES
        ('smart_completions_select_policy', 'SELECT', true,  false),
        ('smart_completions_insert_policy', 'INSERT', false, true),
        ('smart_completions_update_policy', 'UPDATE', true,  true),
        ('smart_completions_delete_policy', 'DELETE', true,  false)
    )
    SELECT
      ep.policy_name,
      ep.expected_cmd,
      ep.check_qual,
      ep.check_with_check,
      p.cmd,
      p.permissive,
      p.roles,
      p.qual,
      p.with_check
    FROM expected_policies ep
    LEFT JOIN pg_catalog.pg_policies p
      ON p.schemaname = 'public'
     AND p.tablename = 'smart_routine_completions'
     AND p.policyname = ep.policy_name
  LOOP
    IF v_pol.cmd IS NULL THEN
      RAISE EXCEPTION 'Post-migration check failed: Required RLS policy % missing on public.smart_routine_completions.', v_pol.policy_name;
    END IF;

    IF v_pol.permissive IS DISTINCT FROM 'PERMISSIVE'
       OR v_pol.cmd IS DISTINCT FROM v_pol.expected_cmd
       OR v_pol.roles IS DISTINCT FROM ARRAY['authenticated']::name[] THEN
      RAISE EXCEPTION 'Post-migration check failed: RLS policy % modified (permissive=%, cmd=%, roles=%).',
        v_pol.policy_name, v_pol.permissive, v_pol.cmd, v_pol.roles;
    END IF;

    v_qual_norm := regexp_replace(lower(COALESCE(v_pol.qual, '')), '["\s]', '', 'g');
    v_with_check_norm := regexp_replace(lower(COALESCE(v_pol.with_check, '')), '["\s]', '', 'g');

    IF v_pol.check_qual AND v_qual_norm !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$' THEN
      RAISE EXCEPTION 'Post-migration check failed: RLS policy % USING expression weakened or altered (%).',
        v_pol.policy_name, COALESCE(v_pol.qual, 'NULL');
    END IF;

    IF NOT v_pol.check_qual AND v_pol.qual IS NOT NULL THEN
      RAISE EXCEPTION 'Post-migration check failed: RLS policy % unexpected USING expression (%).',
        v_pol.policy_name, v_pol.qual;
    END IF;

    IF v_pol.check_with_check AND v_with_check_norm !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$' THEN
      RAISE EXCEPTION 'Post-migration check failed: RLS policy % WITH CHECK expression weakened or altered (%).',
        v_pol.policy_name, COALESCE(v_pol.with_check, 'NULL');
    END IF;

    IF NOT v_pol.check_with_check AND v_pol.with_check IS NOT NULL THEN
      RAISE EXCEPTION 'Post-migration check failed: RLS policy % unexpected WITH CHECK expression (%).',
        v_pol.policy_name, v_pol.with_check;
    END IF;
  END LOOP;

  -- 4.3 Verify table ACL lockdown (zero anon/PUBLIC, zero DDL privileges on authenticated)
  WITH table_acl AS (
    SELECT
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee_name,
      a.privilege_type
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
    LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE n.nspname = 'public'
      AND c.relname = 'smart_routine_completions'
      AND c.relkind = 'r'
  )
  SELECT
    COUNT(*) FILTER (WHERE grantee_name IN ('anon', 'PUBLIC')),
    COUNT(*) FILTER (WHERE grantee_name = 'authenticated' AND privilege_type IN ('REFERENCES', 'TRIGGER', 'TRUNCATE'))
  INTO v_unauth_privs, v_forbidden_auth_privs
  FROM table_acl;

  IF v_unauth_privs > 0 OR v_forbidden_auth_privs > 0 THEN
    RAISE EXCEPTION 'Post-migration check failed: Table privilege escalation detected on public.smart_routine_completions (unauth_privs=%, forbidden_auth_privs=%).',
      v_unauth_privs, v_forbidden_auth_privs;
  END IF;

  RAISE NOTICE 'Post-migration verification PASSED: public.smart_routine_completions.title_override (text, nullable=YES, default=NULL), RLS policies (4), and privileges confirmed intact.';
END $$;


-- ------------------------------------------------------------------------------
-- Step 5: PostgREST Schema Cache Refresh
-- ------------------------------------------------------------------------------
-- Notifies PostgREST inside the transaction (delivered cleanly upon COMMIT).
NOTIFY pgrst, 'reload schema';

COMMIT;


-- ==============================================================================
-- ROLLBACK SCRIPTS (Reference only — do not execute without explicit authorization)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- OPTION A: Non-Destructive Rollback (Safe)
-- Clears all title_override values but retains the column definition to avoid
-- breaking active clients while rolling back data.
-- ------------------------------------------------------------------------------
-- BEGIN;
-- UPDATE public.smart_routine_completions SET title_override = NULL WHERE title_override IS NOT NULL;
-- COMMIT;

-- ------------------------------------------------------------------------------
-- OPTION B: Destructive Rollback (Column Removal)
-- Completely drops the title_override column from public.smart_routine_completions.
-- WARNING: All date-specific routine title overrides will be permanently deleted.
-- ------------------------------------------------------------------------------
-- BEGIN;
-- ALTER TABLE public.smart_routine_completions DROP COLUMN IF EXISTS title_override;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
