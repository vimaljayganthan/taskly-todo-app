-- ==============================================================================
-- Taskly - Forward-Only Database Migration: Smart Lists Adapter Parity Columns
-- File: scripts/010_smart_lists_adapter_columns.sql
-- ==============================================================================
-- Target: Supabase PostgreSQL (PostgreSQL 15+)
-- Predecessors:
--   - scripts/002_smart_lists_schema.sql
--   - scripts/003_habit_streaks_schema.sql
--   - scripts/004_daily_report_scheduler_schema.sql
--   - scripts/004_streak_reset_and_carry_forward.sql
--   - scripts/005_smart_routine_title_override.sql
--   - scripts/006_smart_routine_deletion_safety.sql
--
-- Compatibility Note:
--   SupabaseSmartListAdapter is fully compatible with existing production schemas
--   (Migrations 002–006) BEFORE this migration is applied. Applying this migration
--   is optional and adds native columns for explicit date-bounded routines,
--   reconciliation flags, report snapshots, and deleted-report tombstones.
--
-- Data Audit Note (data/smart_lists.json):
--   Static inspection of data/smart_lists.json (1,507 lines: 5 routines,
--   17 completions, 39 reports, 1 settings row) confirmed that all 9 distinct
--   user IDs are synthetic non-UUID test fixtures (e.g., 'usr-alice-carry-test',
--   'user-streak-integrity-*'). Zero real auth.users records exist solely in
--   data/smart_lists.json; therefore NO automatic data import into production
--   Supabase tables is performed or recommended.
--
-- Notice:
--   DO NOT EXECUTE AGAINST PRODUCTION WITHOUT EXPLICIT SEPARATE AUTHORIZATION.
--   This migration is forward-only, idempotent, non-destructive, and
--   transaction-wrapped.
-- ==============================================================================

BEGIN;

-- ============================================================================
-- 0. Fail-Closed Prerequisite Guard (Requires Migration 002 Base Schema)
-- ============================================================================

DO $$
DECLARE
  v_missing TEXT;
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
  WHERE to_regclass('public.' || t.name) IS NULL;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT ABORT: Migration 002 Smart Lists base table(s) missing (%). Apply scripts/002_smart_lists_schema.sql first.', v_missing
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ============================================================================
-- 1. Optional Scheduling Columns on public.smart_routines
-- ============================================================================

ALTER TABLE public.smart_routines
  ADD COLUMN IF NOT EXISTS start_date DATE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS end_date DATE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS recurrence VARCHAR(20) NOT NULL DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'public'
      AND t.relname = 'smart_routines'
      AND c.conname = 'chk_smart_routines_recurrence'
  ) THEN
    ALTER TABLE public.smart_routines
      ADD CONSTRAINT chk_smart_routines_recurrence
      CHECK (recurrence IN ('daily', 'once'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'public'
      AND t.relname = 'smart_routines'
      AND c.conname = 'chk_smart_routines_date_range'
  ) THEN
    ALTER TABLE public.smart_routines
      ADD CONSTRAINT chk_smart_routines_date_range
      CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_smart_routines_user_active
  ON public.smart_routines (user_id, order_index ASC, created_at ASC)
  WHERE deleted_at IS NULL;

-- ============================================================================
-- 2. Reconciliation, Snapshot & Missed 004 Columns on public.smart_routine_reports
-- ============================================================================
-- Live production preflight identified that scripts/004_daily_report_scheduler_schema.sql
-- columns (status_badge, closing_statement, and settings.timezone) were not yet
-- applied on production. ADD COLUMN IF NOT EXISTS safely converges both environments.

ALTER TABLE public.smart_routine_reports
  ADD COLUMN IF NOT EXISTS status_badge VARCHAR(50) DEFAULT 'Not Started',
  ADD COLUMN IF NOT EXISTS closing_statement TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS is_reconciled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS routines_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

-- ============================================================================
-- 3. Timezone (from 004) & Deleted-Report Tombstones on public.smart_routine_settings
-- ============================================================================

ALTER TABLE public.smart_routine_settings
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS deleted_report_dates JSONB NOT NULL DEFAULT '[]'::jsonb;

-- ============================================================================
-- 4. Performance Index for Per-Routine Historical Occurrence Queries
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_smart_completions_user_routine_date
  ON public.smart_routine_completions (user_id, routine_id, date ASC);

-- ============================================================================
-- 5. Re-assert Strict RLS & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.smart_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smart_routine_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.smart_routines FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_completions FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_reports FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.smart_routine_settings FROM anon, PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routines TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_completions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.smart_routine_settings TO authenticated;

COMMIT;

-- ==============================================================================
-- Non-Destructive Rollback Plan (Execute ONLY if reverting Migration 010)
-- ==============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS public.idx_smart_completions_user_routine_date;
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
-- COMMIT;
