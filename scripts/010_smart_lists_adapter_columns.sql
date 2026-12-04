-- ==============================================================================
-- Taskly - Forward-Only Staging Database Migration: Smart Lists Adapter Parity
-- File: scripts/010_smart_lists_adapter_columns.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 15+) — ref: dhuxdiqtxdogsmdbgpzd
-- Predecessors (Expected Applied on Staging dhuxdiqtxdogsmdbgpzd):
--   - scripts/002_smart_lists_schema.sql (applied)
--   - scripts/003_habit_streaks_schema.sql (applied)
--   - scripts/004_streak_reset_and_carry_forward.sql (applied)
--   - scripts/005_smart_routine_title_override.sql (applied)
--
-- Excluded / NOT Required:
--   - scripts/004_daily_report_scheduler_schema.sql (explicitly excluded; NOT required)
--   - scripts/006_smart_routine_deletion_safety.sql (explicitly excluded; NOT required)
--   - Migrations 007–009 (excluded)
--   Migration 010 independently provisions all required Smart Lists adapter
--   columns (status_badge, closing_statement, timezone, scheduling bounds,
--   reconciliation flags, snapshots, and deleted-report tombstones) without
--   depending on excluded migrations.
--
-- Compatibility Note:
--   SupabaseSmartListAdapter expects these columns for explicit date-bounded
--   routines, reconciliation flags, report snapshots, timezone persistence, and
--   deleted-report tombstones. Verify the connected staging Supabase project
--   (dhuxdiqtxdogsmdbgpzd) manually before executing.
--
-- Data Audit Note (data/smart_lists.json):
--   Static inspection of data/smart_lists.json (1,507 lines: 5 routines,
--   17 completions, 39 reports, 1 settings row) confirmed that all distinct
--   user IDs are synthetic non-UUID test fixtures (e.g., 'usr-alice-carry-test',
--   'user-streak-integrity-*'). No automatic data import into Supabase tables
--   is performed.
--
-- Notice:
--   DO NOT EXECUTE WITHOUT EXPLICIT SEPARATE USER AUTHORIZATION.
--   Intended exclusively for Supabase staging project ref dhuxdiqtxdogsmdbgpzd.
--   Never fall back to production (liucmamlownxfshnaxtc) and never embed
--   credentials or hardcoded connection details.
--   This migration sets taskly.target_project_ref inside the transaction as an
--   explicit operator assertion only — PostgreSQL custom settings do NOT
--   provide authoritative Supabase project detection.
-- ==============================================================================

BEGIN;

SET LOCAL taskly.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';

-- ============================================================================
-- 0A. Transaction Staging Marker & Production-Ref Guard (dhuxdiqtxdogsmdbgpzd)
-- ============================================================================
-- IMPORTANT: SET LOCAL and pg_catalog.current_setting(...) reflect operator
-- assertions within PostgreSQL only — they are NOT authoritative Supabase
-- project detection and do NOT independently prove the connected project ref.
-- This guard still rejects any forbidden production ref ('liucmamlownxfshnaxtc'),
-- production/non-staging env settings, empty markers, or mismatches against
-- 'dhuxdiqtxdogsmdbgpzd'.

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
    RAISE EXCEPTION 'PREFLIGHT ABORT [010]: Environment lock rejected execution (taskly.env=%, app.environment=%). Staging only (%).',
      COALESCE(v_taskly_env, '<unset>'), COALESCE(v_app_env, '<unset>'), c_expected_ref;
  END IF;

  IF c_forbidden_prod_ref IN (v_target_ref, v_expected_ref, v_app_ref, v_sb_ref) THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [010]: Refusing execution against forbidden production project ref "%". Locked strictly to staging ref "%".',
      c_forbidden_prod_ref, c_expected_ref;
  END IF;

  v_resolved_ref := COALESCE(v_target_ref, v_expected_ref, v_app_ref, v_sb_ref);

  IF v_resolved_ref IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [010]: Explicit staging project assertion required (%). Never allow production fallback.',
      c_expected_ref;
  END IF;

  IF (v_target_ref IS NOT NULL AND v_target_ref <> c_expected_ref)
     OR (v_expected_ref IS NOT NULL AND v_expected_ref <> c_expected_ref)
     OR (v_app_ref IS NOT NULL AND v_app_ref <> c_expected_ref)
     OR (v_sb_ref IS NOT NULL AND v_sb_ref <> c_expected_ref) THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT [010]: Staging project assertion mismatch (expected="%", target_ref=%, expected_ref=%, app_ref=%, supabase_ref=%). Aborting without fallback.',
      c_expected_ref,
      COALESCE(v_target_ref, '<unset>'),
      COALESCE(v_expected_ref, '<unset>'),
      COALESCE(v_app_ref, '<unset>'),
      COALESCE(v_sb_ref, '<unset>');
  END IF;

  RAISE NOTICE 'Target marker check PASSED: transaction marked for staging ref % (operator assertion only — not authoritative project detection).', c_expected_ref;
END $$;

-- ============================================================================
-- 0B. Fail-Closed Prerequisite Guard (Migrations 002, 003, 004-streak, 005)
-- ============================================================================
-- Explicitly does NOT check or require excluded 004_daily_report_scheduler_schema.sql
-- or Migration 006.

DO $$
DECLARE
  v_missing TEXT;
  v_missing_cols TEXT := '';
BEGIN
  SELECT string_agg(t.name, ', ')
  INTO v_missing
  FROM (
    VALUES
      ('smart_routines'),
      ('smart_routine_completions'),
      ('smart_routine_reports'),
      ('smart_routine_settings')
  ) AS t(name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = t.name
      AND c.relkind = 'r'
  );

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Migration 002 Smart Lists base table(s) missing (%). Apply scripts/002_smart_lists_schema.sql first.', v_missing
      USING ERRCODE = '42P01';
  END IF;

  -- Confirm applied predecessor columns from Migrations 003, 004 (streak reset), and 005
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'status'
  ) THEN
    v_missing_cols := v_missing_cols || ' smart_routine_completions.status (003);';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_reports' AND column_name = 'is_streak_qualified'
  ) THEN
    v_missing_cols := v_missing_cols || ' smart_routine_reports.is_streak_qualified (003);';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'original_date'
  ) THEN
    v_missing_cols := v_missing_cols || ' smart_routine_completions.original_date (004);';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_settings' AND column_name = 'streak_reset_at'
  ) THEN
    v_missing_cols := v_missing_cols || ' smart_routine_settings.streak_reset_at (004);';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'smart_routine_completions' AND column_name = 'title_override'
  ) THEN
    v_missing_cols := v_missing_cols || ' smart_routine_completions.title_override (005);';
  END IF;

  IF v_missing_cols <> '' THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Missing predecessor column(s):%. Apply Migrations 002, 003, 004 (streak reset), and 005 first.', v_missing_cols
      USING ERRCODE = '42703';
  END IF;
END;
$$;

-- ============================================================================
-- 1. Scheduling & Soft-Delete Columns on public.smart_routines
-- ============================================================================

ALTER TABLE public.smart_routines
  ADD COLUMN IF NOT EXISTS start_date DATE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS end_date DATE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS recurrence VARCHAR(20) NOT NULL DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

DO $$
DECLARE
  v_col RECORD;
  v_contype "char";
  v_convalidated BOOLEAN;
  v_condef TEXT;
  v_condef_norm TEXT;
BEGIN
  -- 1.1 Verify all 4 smart_routines columns (type, max_len, nullability, default)
  FOR v_col IN
    WITH expected_cols(column_name, exp_udt, exp_max_len, exp_nullable, exp_default_norm) AS (
      VALUES
        ('start_date', 'date',        NULL::integer, 'YES', NULL),
        ('end_date',   'date',        NULL::integer, 'YES', NULL),
        ('recurrence', 'varchar',     20,            'NO',  '''daily'''),
        ('deleted_at', 'timestamptz', NULL::integer, 'YES', NULL)
    )
    SELECT
      ec.*,
      c.data_type,
      c.udt_name,
      c.character_maximum_length,
      c.is_nullable,
      c.column_default,
      NULLIF(
        lower(btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*', '', 'gi'))),
        ''
      ) AS norm_lower,
      btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*', '', 'gi')) AS norm_exact
    FROM expected_cols ec
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public'
     AND c.table_name = 'smart_routines'
     AND c.column_name = ec.column_name
  LOOP
    IF v_col.data_type IS NULL
       OR v_col.udt_name IS DISTINCT FROM v_col.exp_udt
       OR (v_col.exp_max_len IS NOT NULL AND v_col.character_maximum_length IS DISTINCT FROM v_col.exp_max_len)
       OR v_col.is_nullable IS DISTINCT FROM v_col.exp_nullable
       OR (v_col.exp_default_norm IS NULL AND v_col.norm_lower IS NOT NULL AND v_col.norm_lower <> 'null')
       OR (v_col.exp_default_norm IS NOT NULL AND v_col.norm_exact IS DISTINCT FROM v_col.exp_default_norm) THEN
      RAISE EXCEPTION 'Migration 010 conflict on public.smart_routines.%: expected (udt=%, max_len=%, nullable=%, default=%), found (data_type=%, udt=%, max_len=%, nullable=%, default=%).',
        v_col.column_name, v_col.exp_udt, v_col.exp_max_len, v_col.exp_nullable, COALESCE(v_col.exp_default_norm, 'NULL'),
        v_col.data_type, v_col.udt_name, v_col.character_maximum_length, v_col.is_nullable, COALESCE(v_col.column_default, 'NULL');
    END IF;
  END LOOP;

  -- 1.2 chk_smart_routines_recurrence: add if missing, or verify exact definition if present
  SELECT c.contype, c.convalidated, pg_catalog.pg_get_constraintdef(c.oid, true)
  INTO v_contype, v_convalidated, v_condef
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
  JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routines'
    AND c.conname = 'chk_smart_routines_recurrence';

  IF NOT FOUND THEN
    ALTER TABLE public.smart_routines
      ADD CONSTRAINT chk_smart_routines_recurrence
      CHECK (recurrence IN ('daily', 'once'));
  ELSE
    v_condef_norm := regexp_replace(
      regexp_replace(lower(COALESCE(v_condef, '')), '::(character varying|varchar|text)(\[\])?', '', 'g'),
      '["()\s]', '', 'g'
    );
    IF v_contype IS DISTINCT FROM 'c'
       OR v_convalidated IS DISTINCT FROM true
       OR v_condef_norm NOT IN (
         'checkrecurrence=anyarray[''daily'',''once'']',
         'checkrecurrence=anyarray[''once'',''daily'']',
         'checkrecurrencein''daily'',''once''',
         'checkrecurrencein''once'',''daily'''
       ) THEN
      RAISE EXCEPTION 'Migration 010 conflict: Constraint chk_smart_routines_recurrence on public.smart_routines has unexpected definition (contype=%, validated=%, def=%).',
        v_contype, v_convalidated, COALESCE(v_condef, 'NULL');
    END IF;
  END IF;

  -- 1.3 chk_smart_routines_date_range: add if missing, or verify exact definition if present
  v_contype := NULL;
  v_convalidated := NULL;
  v_condef := NULL;

  SELECT c.contype, c.convalidated, pg_catalog.pg_get_constraintdef(c.oid, true)
  INTO v_contype, v_convalidated, v_condef
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
  JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'smart_routines'
    AND c.conname = 'chk_smart_routines_date_range';

  IF NOT FOUND THEN
    ALTER TABLE public.smart_routines
      ADD CONSTRAINT chk_smart_routines_date_range
      CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date);
  ELSE
    v_condef_norm := regexp_replace(
      regexp_replace(lower(COALESCE(v_condef, '')), '::(date)', '', 'g'),
      '["()\s]', '', 'g'
    );
    IF v_contype IS DISTINCT FROM 'c'
       OR v_convalidated IS DISTINCT FROM true
       OR v_condef_norm NOT IN (
         'checkend_dateisnullorstart_dateisnullorend_date>=start_date',
         'checkstart_dateisnullorend_dateisnullorend_date>=start_date',
         'checkend_dateisnullorstart_dateisnullorstart_date<=end_date',
         'checkstart_dateisnullorend_dateisnullorstart_date<=end_date'
       ) THEN
      RAISE EXCEPTION 'Migration 010 conflict: Constraint chk_smart_routines_date_range on public.smart_routines has unexpected definition (contype=%, validated=%, def=%).',
        v_contype, v_convalidated, COALESCE(v_condef, 'NULL');
    END IF;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_smart_routines_user_active
  ON public.smart_routines (user_id, order_index ASC, created_at ASC)
  WHERE deleted_at IS NULL;

-- ============================================================================
-- 2. Reconciliation, Snapshot & Summary Columns on public.smart_routine_reports
-- ============================================================================
-- Independently provides status_badge and closing_statement (from excluded
-- scheduler migration) alongside is_reconciled and routines_snapshot.

ALTER TABLE public.smart_routine_reports
  ADD COLUMN IF NOT EXISTS status_badge VARCHAR(50) DEFAULT 'Not Started',
  ADD COLUMN IF NOT EXISTS closing_statement TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS is_reconciled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS routines_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
DECLARE
  v_col RECORD;
BEGIN
  FOR v_col IN
    WITH expected_cols(column_name, exp_udt, exp_max_len, exp_nullable, exp_default_exact) AS (
      VALUES
        ('status_badge',      'varchar', 50,            'YES', '''Not Started'''),
        ('closing_statement', 'text',    NULL::integer, 'YES', NULL),
        ('is_reconciled',     'bool',    NULL::integer, 'NO',  'false'),
        ('routines_snapshot', 'jsonb',   NULL::integer, 'NO',  '''[]''')
    )
    SELECT
      ec.*,
      c.data_type,
      c.udt_name,
      c.character_maximum_length,
      c.is_nullable,
      c.column_default,
      NULLIF(
        lower(btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*', '', 'gi'))),
        ''
      ) AS norm_lower,
      btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*', '', 'gi')) AS norm_exact
    FROM expected_cols ec
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public'
     AND c.table_name = 'smart_routine_reports'
     AND c.column_name = ec.column_name
  LOOP
    IF v_col.data_type IS NULL
       OR v_col.udt_name IS DISTINCT FROM v_col.exp_udt
       OR (v_col.exp_max_len IS NOT NULL AND v_col.character_maximum_length IS DISTINCT FROM v_col.exp_max_len)
       OR v_col.is_nullable IS DISTINCT FROM v_col.exp_nullable
       OR (v_col.exp_default_exact IS NULL AND v_col.norm_lower IS NOT NULL AND v_col.norm_lower <> 'null')
       OR (v_col.exp_default_exact IS NOT NULL AND (
         (v_col.exp_udt = 'bool' AND v_col.norm_lower IS DISTINCT FROM v_col.exp_default_exact)
         OR (v_col.exp_udt <> 'bool' AND v_col.norm_exact IS DISTINCT FROM v_col.exp_default_exact)
       )) THEN
      RAISE EXCEPTION 'Migration 010 conflict on public.smart_routine_reports.%: expected (udt=%, max_len=%, nullable=%, default=%), found (data_type=%, udt=%, max_len=%, nullable=%, default=%).',
        v_col.column_name, v_col.exp_udt, v_col.exp_max_len, v_col.exp_nullable, COALESCE(v_col.exp_default_exact, 'NULL'),
        v_col.data_type, v_col.udt_name, v_col.character_maximum_length, v_col.is_nullable, COALESCE(v_col.column_default, 'NULL');
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 3. Timezone & Deleted-Report Tombstones on public.smart_routine_settings
-- ============================================================================
-- Independently provides timezone alongside deleted_report_dates.

ALTER TABLE public.smart_routine_settings
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS deleted_report_dates JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
DECLARE
  v_col RECORD;
BEGIN
  FOR v_col IN
    WITH expected_cols(column_name, exp_udt, exp_max_len, exp_nullable, exp_default_exact) AS (
      VALUES
        ('timezone',             'varchar', 50,            'NO', '''UTC'''),
        ('deleted_report_dates', 'jsonb',   NULL::integer, 'NO', '''[]''')
    )
    SELECT
      ec.*,
      c.data_type,
      c.udt_name,
      c.character_maximum_length,
      c.is_nullable,
      c.column_default,
      btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*', '', 'gi')) AS norm_exact
    FROM expected_cols ec
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public'
     AND c.table_name = 'smart_routine_settings'
     AND c.column_name = ec.column_name
  LOOP
    IF v_col.data_type IS NULL
       OR v_col.udt_name IS DISTINCT FROM v_col.exp_udt
       OR (v_col.exp_max_len IS NOT NULL AND v_col.character_maximum_length IS DISTINCT FROM v_col.exp_max_len)
       OR v_col.is_nullable IS DISTINCT FROM v_col.exp_nullable
       OR v_col.norm_exact IS DISTINCT FROM v_col.exp_default_exact THEN
      RAISE EXCEPTION 'Migration 010 conflict on public.smart_routine_settings.%: expected (udt=%, max_len=%, nullable=%, default=%), found (data_type=%, udt=%, max_len=%, nullable=%, default=%).',
        v_col.column_name, v_col.exp_udt, v_col.exp_max_len, v_col.exp_nullable, v_col.exp_default_exact,
        v_col.data_type, v_col.udt_name, v_col.character_maximum_length, v_col.is_nullable, COALESCE(v_col.column_default, 'NULL');
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 4. Redundant Index Guard & Fail-Closed Pre-Drop Inspection
-- ============================================================================
-- Verify BEFORE dropping that public.idx_smart_completions_user_routine_date
-- (if present) is an ordinary, non-unique, non-partial, non-constraint-owned
-- index on public.smart_routine_completions(user_id, routine_id, date), and
-- that canonical uq_smart_completions_user_routine_date remains intact.

DO $$
DECLARE
  v_idx_oid OID;
  v_relkind "char";
  v_tbl_nsp NAME;
  v_tbl_name NAME;
  v_is_unique BOOLEAN;
  v_is_primary BOOLEAN;
  v_has_expr BOOLEAN;
  v_has_pred BOOLEAN;
  v_nkeyatts INTEGER;
  v_natts INTEGER;
  v_cols NAME[];
  v_is_constraint_owned BOOLEAN := false;
BEGIN
  SELECT
    c.oid,
    c.relkind,
    tn.nspname,
    t.relname,
    i.indisunique,
    i.indisprimary,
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
    )
  INTO
    v_idx_oid,
    v_relkind,
    v_tbl_nsp,
    v_tbl_name,
    v_is_unique,
    v_is_primary,
    v_has_expr,
    v_has_pred,
    v_nkeyatts,
    v_natts,
    v_cols
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid
  LEFT JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  LEFT JOIN pg_catalog.pg_namespace tn ON tn.oid = t.relnamespace
  WHERE cn.nspname = 'public'
    AND c.relname = 'idx_smart_completions_user_routine_date';

  IF FOUND THEN
    SELECT
      EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint con WHERE con.conindid = v_idx_oid
      )
      OR EXISTS (
        SELECT 1
        FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_class'::regclass
          AND d.objid = v_idx_oid
          AND d.deptype = 'i'
          AND d.refclassid = 'pg_catalog.pg_constraint'::regclass
      )
    INTO v_is_constraint_owned;

    IF v_relkind IS DISTINCT FROM 'i'
       OR v_tbl_nsp IS DISTINCT FROM 'public'
       OR v_tbl_name IS DISTINCT FROM 'smart_routine_completions'
       OR v_is_unique IS DISTINCT FROM false
       OR v_is_primary IS DISTINCT FROM false
       OR v_has_expr IS DISTINCT FROM false
       OR v_has_pred IS DISTINCT FROM false
       OR v_nkeyatts IS DISTINCT FROM 3
       OR v_natts IS DISTINCT FROM 3
       OR v_cols IS DISTINCT FROM ARRAY['user_id', 'routine_id', 'date']::name[]
       OR v_is_constraint_owned IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Migration 010 conflict: Refusing to drop public.idx_smart_completions_user_routine_date because it does not match the expected redundant index (relkind=%, schema=%, table=%, unique=%, primary=%, expr=%, pred=%, nkeyatts=%, natts=%, cols=%, constraint_owned=%).',
        v_relkind, v_tbl_nsp, v_tbl_name, v_is_unique, v_is_primary, v_has_expr, v_has_pred, v_nkeyatts, v_natts, v_cols, v_is_constraint_owned;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
      JOIN pg_catalog.pg_namespace n ON t.relnamespace = n.oid
      WHERE n.nspname = 'public'
        AND t.relname = 'smart_routine_completions'
        AND c.conname = 'uq_smart_completions_user_routine_date'
        AND c.contype = 'u'
        AND c.convalidated = true
        AND ARRAY(
          SELECT a.attname
          FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = t.oid
           AND a.attnum = k.attnum
           AND NOT a.attisdropped
          ORDER BY k.ord
        ) = ARRAY['user_id', 'routine_id', 'date']::name[]
    ) THEN
      RAISE EXCEPTION 'Migration 010 conflict: Cannot drop redundant idx_smart_completions_user_routine_date because canonical uq_smart_completions_user_routine_date on (user_id, routine_id, date) is missing.';
    END IF;
  END IF;
END $$;

DROP INDEX IF EXISTS public.idx_smart_completions_user_routine_date;

-- ============================================================================
-- 5. Re-assert ENABLE RLS & Least-Privilege Grants (Preserve Non-FORCE RLS)
-- ============================================================================

ALTER TABLE public.smart_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.smart_routines FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_completions FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_reports FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_settings FROM anon, PUBLIC;

REVOKE REFERENCES, TRIGGER, TRUNCATE ON TABLE public.smart_routines FROM authenticated;
REVOKE REFERENCES, TRIGGER, TRUNCATE ON TABLE public.smart_routine_completions FROM authenticated;
REVOKE REFERENCES, TRIGGER, TRUNCATE ON TABLE public.smart_routine_reports FROM authenticated;
REVOKE REFERENCES, TRIGGER, TRUNCATE ON TABLE public.smart_routine_settings FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routines TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_completions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_settings TO authenticated;

-- ============================================================================
-- 6. Post-Migration Security, Constraint, Index & ACL Verification (Fail-Closed)
-- ============================================================================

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
  v_tbl TEXT;
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_pol_count INTEGER;
  v_unexpected_pols TEXT;
  v_pol RECORD;
  v_qual_norm TEXT;
  v_with_check_norm TEXT;
  v_auth_privs TEXT[];
  v_grantable_cnt INTEGER;
  v_forbidden_cnt INTEGER;
  v_unauth_cnt INTEGER;
BEGIN
  -- 6.1 Verify partial active-routine index definition & validity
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
    AND c.relname = 'idx_smart_routines_user_active'
    AND c.relkind = 'i'
    AND n.nspname = 'public';

  IF v_idx_table IS DISTINCT FROM 'smart_routines'
     OR v_idx_valid IS DISTINCT FROM true
     OR v_idx_ready IS DISTINCT FROM true
     OR v_idx_has_expr IS DISTINCT FROM false
     OR v_idx_has_pred IS DISTINCT FROM true
     OR v_idx_pred_norm IS DISTINCT FROM 'deleted_atisnull'
     OR v_idx_nkeyatts IS DISTINCT FROM 3
     OR v_idx_natts IS DISTINCT FROM 3
     OR v_idx_cols IS DISTINCT FROM ARRAY['user_id', 'order_index', 'created_at']::name[]
     OR v_idx_desc_flags IS DISTINCT FROM ARRAY[false, false, false]::boolean[] THEN
    RAISE EXCEPTION 'POST-CHECK FAILED [010]: Index public.idx_smart_routines_user_active mismatch (table=%, valid=%, ready=%, expr=%, has_pred=%, pred_norm=%, nkeyatts=%, natts=%, cols=%, desc=%).',
      v_idx_table, v_idx_valid, v_idx_ready, v_idx_has_expr, v_idx_has_pred, v_idx_pred_norm, v_idx_nkeyatts, v_idx_natts, v_idx_cols, v_idx_desc_flags;
  END IF;

  -- 6.2 Verify non-FORCE RLS, exact policies, and table ACLs on all 4 Smart Lists tables
  FOREACH v_tbl IN ARRAY ARRAY[
    'smart_routines',
    'smart_routine_completions',
    'smart_routine_reports',
    'smart_routine_settings'
  ] LOOP
    SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls_enabled, v_rls_forced
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND c.relkind = 'r';

    IF v_rls_enabled IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: RLS is not enabled on public.% (relrowsecurity=%).', v_tbl, v_rls_enabled;
    END IF;

    IF v_rls_forced IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Preserve non-FORCE RLS design failed on public.% (relforcerowsecurity=%).', v_tbl, v_rls_forced;
    END IF;

    SELECT COUNT(*)
    INTO v_pol_count
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = v_tbl;

    IF v_pol_count IS DISTINCT FROM 4 THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Expected 4 RLS policies on public.%, found %.', v_tbl, v_pol_count;
    END IF;

    WITH table_acl AS (
      SELECT
        CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee_name,
        a.privilege_type,
        a.is_grantable
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE n.nspname = 'public'
        AND c.relname = v_tbl
        AND c.relkind = 'r'
    )
    SELECT
      ARRAY_AGG(DISTINCT privilege_type ORDER BY privilege_type) FILTER (WHERE grantee_name = 'authenticated'),
      COUNT(*) FILTER (WHERE grantee_name = 'authenticated' AND is_grantable = true),
      COUNT(*) FILTER (WHERE grantee_name = 'authenticated' AND privilege_type NOT IN ('DELETE', 'INSERT', 'SELECT', 'UPDATE')),
      COUNT(*) FILTER (WHERE grantee_name IN ('anon', 'PUBLIC'))
    INTO
      v_auth_privs,
      v_grantable_cnt,
      v_forbidden_cnt,
      v_unauth_cnt
    FROM table_acl;

    IF v_auth_privs IS DISTINCT FROM ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
       OR v_grantable_cnt > 0
       OR v_forbidden_cnt > 0
       OR v_unauth_cnt > 0 THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Table privilege verification failed on public.% (auth_privs=%, grantable=%, forbidden=%, unauth=%).',
        v_tbl, COALESCE(array_to_string(v_auth_privs, ','), 'NONE'), v_grantable_cnt, v_forbidden_cnt, v_unauth_cnt;
    END IF;
  END LOOP;

  -- 6.3 Verify exact 16 owner-isolated policy definitions & zero unexpected policies
  SELECT string_agg(tablename || '.' || quote_ident(policyname), ', ')
  INTO v_unexpected_pols
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings')
    AND policyname NOT IN (
      'smart_routines_select_policy', 'smart_routines_insert_policy', 'smart_routines_update_policy', 'smart_routines_delete_policy',
      'smart_completions_select_policy', 'smart_completions_insert_policy', 'smart_completions_update_policy', 'smart_completions_delete_policy',
      'smart_reports_select_policy', 'smart_reports_insert_policy', 'smart_reports_update_policy', 'smart_reports_delete_policy',
      'smart_settings_select_policy', 'smart_settings_insert_policy', 'smart_settings_update_policy', 'smart_settings_delete_policy'
    );

  IF v_unexpected_pols IS NOT NULL THEN
    RAISE EXCEPTION 'POST-CHECK FAILED [010]: Unexpected policy/policies on Smart Lists tables: %.', v_unexpected_pols;
  END IF;

  FOR v_pol IN
    WITH expected_policies(table_name, policy_name, expected_cmd, check_qual, check_with_check) AS (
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
    )
    SELECT
      ep.*,
      p.cmd,
      p.permissive,
      p.roles,
      p.qual,
      p.with_check
    FROM expected_policies ep
    LEFT JOIN pg_catalog.pg_policies p
      ON p.schemaname = 'public'
     AND p.tablename = ep.table_name
     AND p.policyname = ep.policy_name
  LOOP
    IF v_pol.cmd IS NULL THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Missing policy % on public.%.', v_pol.policy_name, v_pol.table_name;
    END IF;

    IF v_pol.permissive IS DISTINCT FROM 'PERMISSIVE'
       OR v_pol.cmd IS DISTINCT FROM v_pol.expected_cmd
       OR v_pol.roles IS DISTINCT FROM ARRAY['authenticated']::name[] THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Policy %.% modified (permissive=%, cmd=%, roles=%).',
        v_pol.table_name, v_pol.policy_name, v_pol.permissive, v_pol.cmd, v_pol.roles;
    END IF;

    v_qual_norm := regexp_replace(lower(COALESCE(v_pol.qual, '')), '["\s]', '', 'g');
    v_with_check_norm := regexp_replace(lower(COALESCE(v_pol.with_check, '')), '["\s]', '', 'g');

    IF v_pol.check_qual AND v_qual_norm !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$' THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Policy %.% USING expression altered (%).',
        v_pol.table_name, v_pol.policy_name, COALESCE(v_pol.qual, 'NULL');
    END IF;

    IF NOT v_pol.check_qual AND v_pol.qual IS NOT NULL THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Policy %.% unexpected USING expression (%).',
        v_pol.table_name, v_pol.policy_name, v_pol.qual;
    END IF;

    IF v_pol.check_with_check AND v_with_check_norm !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$' THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Policy %.% WITH CHECK expression altered (%).',
        v_pol.table_name, v_pol.policy_name, COALESCE(v_pol.with_check, 'NULL');
    END IF;

    IF NOT v_pol.check_with_check AND v_pol.with_check IS NOT NULL THEN
      RAISE EXCEPTION 'POST-CHECK FAILED [010]: Policy %.% unexpected WITH CHECK expression (%).',
        v_pol.table_name, v_pol.policy_name, v_pol.with_check;
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ==============================================================================
-- Partial Non-Destructive Rollback Plan (Manual Restoration Required)
-- ==============================================================================
-- IMPORTANT: The statements below are ONLY a partial schema rollback reference.
-- They do NOT perform a complete rollback and CANNOT automatically restore
-- prior database state in the following cases:
--   1. Permission changes (Section 5):
--      REVOKE ALL ON ... FROM anon, PUBLIC and REVOKE REFERENCES, TRIGGER, TRUNCATE
--      ON ... FROM authenticated are NOT automatically reversible. If any
--      non-default pre-Migration-010 grants existed, they must be restored
--      manually from a pre-migration pg_class.relacl / grant snapshot.
--   2. Dropped redundant index (Section 4):
--      If public.idx_smart_completions_user_routine_date existed and was dropped,
--      restoring it requires manually executing:
--        CREATE INDEX IF NOT EXISTS idx_smart_completions_user_routine_date
--          ON public.smart_routine_completions (user_id, routine_id, date);
--   3. Destructive data loss if dropping added columns:
--      Dropping start_date, end_date, recurrence, deleted_at, is_reconciled,
--      routines_snapshot, or deleted_report_dates permanently erases values stored
--      after Migration 010.
--   4. Pre-existing converged columns (status_badge, closing_statement, timezone):
--      Because ADD COLUMN IF NOT EXISTS converges pre-existing columns if they
--      already existed, those 3 columns are OMITTED from automatic drop below.
--      Only drop them manually if verified absent before Migration 010.
--
-- Partial rollback of newly introduced Migration 010 objects (DESTRUCTIVE TO NEW DATA):
-- BEGIN;
-- DROP INDEX IF EXISTS public.idx_smart_routines_user_active;
-- ALTER TABLE public.smart_routines DROP CONSTRAINT IF EXISTS chk_smart_routines_date_range;
-- ALTER TABLE public.smart_routines DROP CONSTRAINT IF EXISTS chk_smart_routines_recurrence;
-- ALTER TABLE public.smart_routines
--   DROP COLUMN IF EXISTS deleted_at,
--   DROP COLUMN IF EXISTS recurrence,
--   DROP COLUMN IF EXISTS end_date,
--   DROP COLUMN IF EXISTS start_date;
-- ALTER TABLE public.smart_routine_reports
--   DROP COLUMN IF EXISTS routines_snapshot,
--   DROP COLUMN IF EXISTS is_reconciled;
-- ALTER TABLE public.smart_routine_settings
--   DROP COLUMN IF EXISTS deleted_report_dates;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
