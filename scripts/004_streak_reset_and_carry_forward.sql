-- ==============================================================================
-- Taskly - Staging Database Migration: Streak Reset & Carry-Forward
-- File: scripts/004_streak_reset_and_carry_forward.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 14+) — ref: dhuxdiqtxdogsmdbgpzd
-- Feature: Taskly v2.0.0 Build 11 - Streak Baseline Reset & Carry-Forward Enhancements
--
-- Notice:
--   DO NOT EXECUTE WITHOUT EXPLICIT SEPARATE USER AUTHORIZATION.
--   Intended exclusively for Supabase staging project ref dhuxdiqtxdogsmdbgpzd.
--   Do not add credentials or hardcoded connection details.
--   This script is idempotent, conflict-aware, and transaction-wrapped.
--
-- Prerequisites:
--   Requires scripts/002_smart_lists_schema.sql and scripts/003_habit_streaks_schema.sql.
--   Pre-migration checks verify that Migrations 002 and 003 have already been
--   applied to staging project dhuxdiqtxdogsmdbgpzd.
--
-- Architectural Improvements:
--   1. Strict Prerequisite & Gregorian Calendar Date Validation:
--      - Confirms presence of tables, Migration 003 columns, types, and unique constraint.
--      - Aborts immediately if Migration 002 or 003 was not applied to the target database.
--      - Validates every existing 'date' in smart_routine_completions as a real
--        Gregorian calendar date (ISO YYYY-MM-DD, month day bounds, leap years)
--        before evaluating ::DATE casts.
--   2. smart_routine_settings:
--      - Add 'streak_reset_at' TIMESTAMPTZ DEFAULT NULL and verify column schema.
--   3. smart_routine_completions:
--      - Add 'original_date' DATE DEFAULT NULL and verify column schema.
--      - Enforce PostgreSQL-safe CASE-guarded Gregorian calendar validation on
--        'date' (including leap years and month limits) without unsafe ::DATE casts.
--      - Enforce CASE-guarded chk_smart_completions_orig_date_valid returning FALSE
--        (never NULL/UNKNOWN) if 'date' is invalid so invalid rows cannot bypass.
--      - Detect and abort on any pre-existing same-name constraint/index conflicts.
--   4. Optimized Partial Index:
--      - Create partial index (user_id ASC, original_date ASC) WHERE original_date IS NOT NULL
--        and verify table ownership, definition, readiness, and validity.
--   5. Rollback Scripts:
--      - Non-destructive (drops index and constraints, retains data).
--      - Destructive (drops columns with explicit data loss warning).
--
-- Security:
--   Preserves existing Row Level Security (ENABLE RLS enforcing auth.uid() = user_id)
--   and grant boundaries without altering FORCE ROW LEVEL SECURITY settings.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- Step 1: Pre-Migration Prerequisites & Gregorian Calendar Date Validation
-- ------------------------------------------------------------------------------
-- Aborts immediately if the staging database is missing Migration 002/003 schema
-- or if any existing record contains non-ISO or impossible calendar dates.
DO $$
DECLARE
  r RECORD;
  v_test DATE;
  v_year INTEGER;
  v_month INTEGER;
  v_day INTEGER;
  v_max_day INTEGER;
  v_missing_items TEXT := '';
BEGIN
  -- 1.1 Verify all prerequisite ordinary tables exist in public
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'smart_routines') THEN
    v_missing_items := v_missing_items || ' table: public.smart_routines;';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'smart_routine_completions') THEN
    v_missing_items := v_missing_items || ' table: public.smart_routine_completions;';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'smart_routine_settings') THEN
    v_missing_items := v_missing_items || ' table: public.smart_routine_settings;';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'smart_routine_reports') THEN
    v_missing_items := v_missing_items || ' table: public.smart_routine_reports;';
  END IF;

  IF length(v_missing_items) > 0 THEN
    RAISE EXCEPTION 'Pre-migration check failed! Core tables missing:% Please run scripts/002_smart_lists_schema.sql first.', v_missing_items;
  END IF;

  -- 1.2 Verify Migration 002 & 003 prerequisite columns exist
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'user_id'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.user_id;';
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
    v_missing_items := v_missing_items || ' column: smart_routine_completions.status;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'postponed_to'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.postponed_to;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'cancellation_reason'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_completions.cancellation_reason;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_settings' AND column_name = 'streak_threshold'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_settings.streak_threshold;';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_reports' AND column_name = 'is_streak_qualified'
  ) THEN
    v_missing_items := v_missing_items || ' column: smart_routine_reports.is_streak_qualified;';
  END IF;

  IF length(v_missing_items) > 0 THEN
    RAISE EXCEPTION 'Pre-migration check failed! The target database has NOT received Migration 003 (Habit Streaks schema). Missing prerequisite columns:% Please apply scripts/003_habit_streaks_schema.sql before applying Migration 004.', v_missing_items;
  END IF;

  -- 1.3 Verify expected data types of prerequisite columns
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions'
      AND column_name = 'date' AND data_type = 'character varying' AND character_maximum_length = 10
  ) THEN
    RAISE EXCEPTION 'Pre-migration check failed: smart_routine_completions.date exists but is not VARCHAR(10).';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions'
      AND column_name = 'postponed_to' AND data_type = 'date'
  ) THEN
    RAISE EXCEPTION 'Pre-migration check failed: smart_routine_completions.postponed_to exists but is not of data type DATE.';
  END IF;

  -- 1.4 Verify prerequisite unique constraint on smart_routine_completions(user_id, routine_id, date)
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'public'
      AND t.relname = 'smart_routine_completions'
      AND c.contype = 'u'
      AND c.convalidated = true
      AND c.conname = 'uq_smart_completions_user_routine_date'
      AND ARRAY(
        SELECT a.attname
        FROM pg_catalog.unnest(c.conkey) k
        JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k
        ORDER BY a.attname
      ) = ARRAY['date', 'routine_id', 'user_id']::name[]
  ) THEN
    RAISE EXCEPTION 'Pre-migration check failed: Expected validated unique constraint uq_smart_completions_user_routine_date on public.smart_routine_completions(user_id, routine_id, date) is missing.';
  END IF;

  -- 1.5 Validate strict ISO YYYY-MM-DD and Gregorian calendar dates for all existing completions
  FOR r IN
    SELECT id, user_id, routine_id, date
    FROM public.smart_routine_completions
  LOOP
    -- Guard strictly before integer/date parsing
    IF r.date IS NULL OR r.date !~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
      RAISE EXCEPTION 'Pre-migration check failed: Non-ISO date format "%" on record id=%, user_id=%, routine_id=%',
        r.date, r.id, r.user_id, r.routine_id;
    END IF;

    v_year := substring(r.date, 1, 4)::INTEGER;
    v_month := substring(r.date, 6, 2)::INTEGER;
    v_day := substring(r.date, 9, 2)::INTEGER;

    IF v_year < 1 THEN
      RAISE EXCEPTION 'Pre-migration check failed: Invalid year "%" on record id=%, user_id=%, routine_id=%',
        r.date, r.id, r.user_id, r.routine_id;
    END IF;

    IF v_month IN (4, 6, 9, 11) THEN
      v_max_day := 30;
    ELSIF v_month = 2 THEN
      IF (v_year % 400 = 0 OR (v_year % 4 = 0 AND v_year % 100 <> 0)) THEN
        v_max_day := 29;
      ELSE
        v_max_day := 28;
      END IF;
    ELSE
      v_max_day := 31;
    END IF;

    IF v_day > v_max_day THEN
      RAISE EXCEPTION 'Pre-migration check failed: Impossible calendar date "%" (max day for month=% is %) on record id=%, user_id=%, routine_id=%',
        r.date, v_month, v_max_day, r.id, r.user_id, r.routine_id;
    END IF;

    -- Secondary PostgreSQL DATE cast verification after safe regex + calendar validation
    BEGIN
      v_test := r.date::DATE;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Pre-migration check failed: Invalid calendar date "%" on record id=%, user_id=%, routine_id=% (PostgreSQL Error: %)',
        r.date, r.id, r.user_id, r.routine_id, SQLERRM;
    END;
  END LOOP;
END $$;


-- ------------------------------------------------------------------------------
-- Step 2: Extend smart_routine_settings Table & Verify Column Schema
-- ------------------------------------------------------------------------------
-- Add streak_reset_at to track when a user resets their habit streak baseline.
ALTER TABLE public.smart_routine_settings
  ADD COLUMN IF NOT EXISTS streak_reset_at TIMESTAMPTZ DEFAULT NULL;

DO $$
DECLARE
  v_data_type TEXT;
  v_udt_name TEXT;
  v_is_nullable TEXT;
  v_column_default TEXT;
  v_default_norm TEXT;
BEGIN
  SELECT
    c.data_type,
    c.udt_name,
    c.is_nullable,
    c.column_default,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text|jsonb|date|timestamp with time zone|timestamptz)', '', 'g'),
      '\s+', '', 'g'
    )
  INTO
    v_data_type,
    v_udt_name,
    v_is_nullable,
    v_column_default,
    v_default_norm
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'smart_routine_settings'
    AND c.column_name = 'streak_reset_at';

  IF v_data_type IS NULL
     OR v_udt_name IS DISTINCT FROM 'timestamptz'
     OR v_is_nullable IS DISTINCT FROM 'YES'
     OR (v_default_norm IS NOT NULL AND v_default_norm <> 'null') THEN
    RAISE EXCEPTION 'Migration 004 conflict: Column public.smart_routine_settings.streak_reset_at expected (udt=timestamptz, nullable=YES, default=NULL), found (data_type=%, udt=%, nullable=%, default=%).',
      v_data_type, v_udt_name, v_is_nullable, COALESCE(v_column_default, 'NULL');
  END IF;
END $$;


-- ------------------------------------------------------------------------------
-- Step 3: Extend smart_routine_completions Table & Harden Constraints
-- ------------------------------------------------------------------------------
-- Add original_date (DATE) to track origin date of carried-forward routines.
ALTER TABLE public.smart_routine_completions
  ADD COLUMN IF NOT EXISTS original_date DATE DEFAULT NULL;

-- Verify original_date schema and enforce hardened, conflict-checked CHECK constraints.
-- Scoped explicitly to schema 'public' and table 'smart_routine_completions'.
DO $$
DECLARE
  v_data_type TEXT;
  v_udt_name TEXT;
  v_is_nullable TEXT;
  v_column_default TEXT;
  v_default_norm TEXT;
  v_contype "char";
  v_convalidated BOOLEAN;
  v_condef TEXT;
  v_condef_compact TEXT;
BEGIN
  -- 3.1 Verify original_date column type, nullability, and default
  SELECT
    c.data_type,
    c.udt_name,
    c.is_nullable,
    c.column_default,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text|jsonb|date|timestamp with time zone|timestamptz)', '', 'g'),
      '\s+', '', 'g'
    )
  INTO
    v_data_type,
    v_udt_name,
    v_is_nullable,
    v_column_default,
    v_default_norm
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'smart_routine_completions'
    AND c.column_name = 'original_date';

  IF v_data_type IS NULL
     OR v_udt_name IS DISTINCT FROM 'date'
     OR v_is_nullable IS DISTINCT FROM 'YES'
     OR (v_default_norm IS NOT NULL AND v_default_norm <> 'null') THEN
    RAISE EXCEPTION 'Migration 004 conflict: Column public.smart_routine_completions.original_date expected (udt=date, nullable=YES, default=NULL), found (data_type=%, udt=%, nullable=%, default=%).',
      v_data_type, v_udt_name, v_is_nullable, COALESCE(v_column_default, 'NULL');
  END IF;

  -- 3.2 chk_smart_completions_date_iso:
  -- Enforces strict ISO YYYY-MM-DD AND actual Gregorian calendar validity
  -- (year >= 0001, 30-day months, 31-day months, leap-year Feb 29 vs Feb 28)
  -- using nested CASE guards with zero ::DATE casts on VARCHAR(10).
  SELECT c.contype, c.convalidated, pg_catalog.pg_get_constraintdef(c.oid, true)
  INTO v_contype, v_convalidated, v_condef
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
  JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routine_completions'
    AND c.conname = 'chk_smart_completions_date_iso';

  IF NOT FOUND THEN
    ALTER TABLE public.smart_routine_completions
      ADD CONSTRAINT chk_smart_completions_date_iso
      CHECK (
        CASE
          WHEN date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
            substring(date, 1, 4)::INTEGER >= 1
            AND substring(date, 9, 2)::INTEGER <= (
              CASE
                WHEN substring(date, 6, 2)::INTEGER IN (4, 6, 9, 11) THEN 30
                WHEN substring(date, 6, 2)::INTEGER = 2 THEN
                  CASE
                    WHEN (
                      substring(date, 1, 4)::INTEGER % 400 = 0
                      OR (
                        substring(date, 1, 4)::INTEGER % 4 = 0
                        AND substring(date, 1, 4)::INTEGER % 100 <> 0
                      )
                    ) THEN 29
                    ELSE 28
                  END
                ELSE 31
              END
            )
          ELSE false
        END
      );
  ELSE
    v_condef_compact := regexp_replace(lower(COALESCE(v_condef, '')), '["()\s]', '', 'g');
    IF v_contype IS DISTINCT FROM 'c'
       OR v_convalidated IS DISTINCT FROM true
       OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN COALESCE(v_condef, '')) = 0
       OR position('casewhen' IN v_condef_compact) = 0
       OR position('elsefalseend' IN v_condef_compact) = 0
       OR (position(',1,4::integer>=1' IN v_condef_compact) = 0 AND position('1,4::text::integer>=1' IN v_condef_compact) = 0)
       OR position('4,6,9,11' IN v_condef_compact) = 0
       OR position('%400=0' IN v_condef_compact) = 0
       OR position('%4=0' IN v_condef_compact) = 0
       OR position('%100<>0' IN v_condef_compact) = 0
       OR position('then29else28end' IN v_condef_compact) = 0
       OR position('then30' IN v_condef_compact) = 0
       OR position('else31' IN v_condef_compact) = 0 THEN
      RAISE EXCEPTION 'Migration 004 conflict: Existing constraint chk_smart_completions_date_iso on public.smart_routine_completions has unexpected or weaker definition (contype=%, validated=%, def=%). Aborting safely.',
        v_contype, v_convalidated, COALESCE(v_condef, 'NULL');
    END IF;
  END IF;

  -- 3.3 chk_smart_completions_orig_date_valid:
  -- Allows original_date IS NULL; when present, verifies strict ISO + Gregorian
  -- calendar validity BEFORE safely guarded date::DATE comparison, returning
  -- ELSE false (never ELSE NULL) so invalid completion dates cannot bypass.
  v_contype := NULL;
  v_convalidated := NULL;
  v_condef := NULL;

  SELECT c.contype, c.convalidated, pg_catalog.pg_get_constraintdef(c.oid, true)
  INTO v_contype, v_convalidated, v_condef
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
  JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routine_completions'
    AND c.conname = 'chk_smart_completions_orig_date_valid';

  IF NOT FOUND THEN
    ALTER TABLE public.smart_routine_completions
      ADD CONSTRAINT chk_smart_completions_orig_date_valid
      CHECK (
        original_date IS NULL
        OR CASE
          WHEN date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
            CASE
              WHEN substring(date, 1, 4)::INTEGER >= 1
               AND substring(date, 9, 2)::INTEGER <= (
                 CASE
                   WHEN substring(date, 6, 2)::INTEGER IN (4, 6, 9, 11) THEN 30
                   WHEN substring(date, 6, 2)::INTEGER = 2 THEN
                     CASE
                       WHEN (
                         substring(date, 1, 4)::INTEGER % 400 = 0
                         OR (
                           substring(date, 1, 4)::INTEGER % 4 = 0
                           AND substring(date, 1, 4)::INTEGER % 100 <> 0
                         )
                       ) THEN 29
                       ELSE 28
                     END
                   ELSE 31
                 END
               )
              THEN original_date <= date::DATE
              ELSE false
            END
          ELSE false
        END
      );
  ELSE
    v_condef_compact := regexp_replace(lower(COALESCE(v_condef, '')), '["()\s]', '', 'g');
    IF v_contype IS DISTINCT FROM 'c'
       OR v_convalidated IS DISTINCT FROM true
       OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN COALESCE(v_condef, '')) = 0
       OR position('original_dateisnullorcasewhen' IN v_condef_compact) = 0
       OR (position(',1,4::integer>=1' IN v_condef_compact) = 0 AND position('1,4::text::integer>=1' IN v_condef_compact) = 0)
       OR position('4,6,9,11' IN v_condef_compact) = 0
       OR position('%400=0' IN v_condef_compact) = 0
       OR position('%4=0' IN v_condef_compact) = 0
       OR position('%100<>0' IN v_condef_compact) = 0
       OR position('then29else28end' IN v_condef_compact) = 0
       OR position('thenoriginal_date<=date::date' IN v_condef_compact) = 0
       OR position('elsefalseend' IN v_condef_compact) = 0
       OR position('elsenull' IN v_condef_compact) > 0 THEN
      RAISE EXCEPTION 'Migration 004 conflict: Existing constraint chk_smart_completions_orig_date_valid on public.smart_routine_completions has unexpected or weaker definition (contype=%, validated=%, def=%). Aborting safely.',
        v_contype, v_convalidated, COALESCE(v_condef, 'NULL');
    END IF;
  END IF;
END $$;


-- ------------------------------------------------------------------------------
-- Step 4: Optimized Partial Index for Carry-Forward Queries
-- ------------------------------------------------------------------------------
-- Check for pre-existing same-name relation/index conflicts before creating,
-- then verify index ownership, predicate, column order, readiness, and validity.
DO $$
DECLARE
  v_relkind "char";
BEGIN
  SELECT c.relkind
  INTO v_relkind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
  WHERE cn.nspname = 'public'
    AND c.relname = 'idx_smart_completions_user_original_date';

  IF FOUND AND v_relkind IS DISTINCT FROM 'i' THEN
    RAISE EXCEPTION 'Migration 004 conflict: Relation public.idx_smart_completions_user_original_date already exists with relkind=% (expected index i).',
      v_relkind;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_smart_completions_user_original_date
  ON public.smart_routine_completions (user_id, original_date)
  WHERE original_date IS NOT NULL;


-- ------------------------------------------------------------------------------
-- Step 5: Fail-Closed Post-Migration Verification & PostgREST Reload
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_idx_table NAME;
  v_idx_valid BOOLEAN;
  v_idx_ready BOOLEAN;
  v_idx_has_expr BOOLEAN;
  v_idx_has_pred BOOLEAN;
  v_idx_pred_norm TEXT;
  v_idx_nkeyatts INTEGER;
  v_idx_natts INTEGER;
  v_idx_cols NAME[];
  v_idx_desc_flags BOOLEAN[];
  v_convalidated BOOLEAN;
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_tbl TEXT;
BEGIN
  -- 5.1 Re-verify both constraints exist and remain validated
  SELECT c.convalidated
  INTO v_convalidated
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routine_completions'
    AND c.conname = 'chk_smart_completions_date_iso'
    AND c.contype = 'c';

  IF v_convalidated IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'POST-CHECK FAILED: Constraint chk_smart_completions_date_iso missing or not validated (convalidated=%).', v_convalidated;
  END IF;

  v_convalidated := NULL;
  SELECT c.convalidated
  INTO v_convalidated
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routine_completions'
    AND c.conname = 'chk_smart_completions_orig_date_valid'
    AND c.contype = 'c';

  IF v_convalidated IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'POST-CHECK FAILED: Constraint chk_smart_completions_orig_date_valid missing or not validated (convalidated=%).', v_convalidated;
  END IF;

  -- 5.2 Verify partial index definition, ownership, readiness, sort order, and validity
  SELECT
    t.relname,
    i.indisvalid,
    i.indisready,
    (i.indexprs IS NOT NULL),
    (i.indpred IS NOT NULL),
    regexp_replace(lower(pg_catalog.pg_get_expr(i.indpred, i.indrelid, true)), '[()\s]', '', 'g'),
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
    v_idx_table,
    v_idx_valid,
    v_idx_ready,
    v_idx_has_expr,
    v_idx_has_pred,
    v_idx_pred_norm,
    v_idx_nkeyatts,
    v_idx_natts,
    v_idx_cols,
    v_idx_desc_flags
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE cn.nspname = 'public'
    AND c.relname = 'idx_smart_completions_user_original_date'
    AND c.relkind = 'i'
    AND n.nspname = 'public';

  IF v_idx_table IS DISTINCT FROM 'smart_routine_completions'
     OR v_idx_valid IS DISTINCT FROM true
     OR v_idx_ready IS DISTINCT FROM true
     OR v_idx_has_expr IS DISTINCT FROM false
     OR v_idx_has_pred IS DISTINCT FROM true
     OR v_idx_pred_norm IS DISTINCT FROM 'original_dateisnotnull'
     OR v_idx_nkeyatts IS DISTINCT FROM 2
     OR v_idx_natts IS DISTINCT FROM 2
     OR v_idx_cols IS DISTINCT FROM ARRAY['user_id', 'original_date']::name[]
     OR v_idx_desc_flags IS DISTINCT FROM ARRAY[false, false]::boolean[] THEN
    RAISE EXCEPTION 'Migration 004 conflict / post-check failed: Index public.idx_smart_completions_user_original_date mismatch (table=%, valid=%, ready=%, expr=%, has_pred=%, pred_norm=%, nkeyatts=%, natts=%, cols=%, desc=%).',
      v_idx_table, v_idx_valid, v_idx_ready, v_idx_has_expr, v_idx_has_pred, v_idx_pred_norm, v_idx_nkeyatts, v_idx_natts, v_idx_cols, v_idx_desc_flags;
  END IF;

  -- 5.3 Preserve Smart Lists RLS security posture (ENABLE RLS, no unintended FORCE change)
  FOREACH v_tbl IN ARRAY ARRAY['smart_routine_settings', 'smart_routine_completions'] LOOP
    SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls_enabled, v_rls_forced
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND c.relkind = 'r';

    IF v_rls_enabled IS DISTINCT FROM true OR v_rls_forced IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'POST-CHECK FAILED: public.% expected RLS enabled=true forced=false, found enabled=% forced=%.',
        v_tbl, v_rls_enabled, v_rls_forced;
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ==============================================================================
-- ROLLBACK SCRIPTS (Reference only — do not execute without explicit authorization)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- OPTION A: Non-Destructive Rollback (Recommended / Safe)
-- Drops the new index and table constraints, but retains data columns and all
-- existing user streak_reset_at and original_date values. Zero data loss.
-- ------------------------------------------------------------------------------
-- BEGIN;
-- DROP INDEX IF EXISTS public.idx_smart_completions_user_original_date;
-- ALTER TABLE public.smart_routine_completions
--   DROP CONSTRAINT IF EXISTS chk_smart_completions_orig_date_valid;
-- ALTER TABLE public.smart_routine_completions
--   DROP CONSTRAINT IF EXISTS chk_smart_completions_date_iso;
-- COMMIT;

-- ------------------------------------------------------------------------------
-- OPTION B: Destructive Rollback (Permanent Data Loss Hazard)
-- Drops index, constraints, and permanently removes original_date and streak_reset_at.
-- WARNING: All recorded streak reset timestamps and carry-forward origin audits
-- across all users will be irreversibly erased from the database!
-- ------------------------------------------------------------------------------
-- BEGIN;
-- DROP INDEX IF EXISTS public.idx_smart_completions_user_original_date;
-- ALTER TABLE public.smart_routine_completions
--   DROP CONSTRAINT IF EXISTS chk_smart_completions_orig_date_valid;
-- ALTER TABLE public.smart_routine_completions
--   DROP CONSTRAINT IF EXISTS chk_smart_completions_date_iso;
-- ALTER TABLE public.smart_routine_completions
--   DROP COLUMN IF EXISTS original_date;
-- ALTER TABLE public.smart_routine_settings
--   DROP COLUMN IF EXISTS streak_reset_at;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
