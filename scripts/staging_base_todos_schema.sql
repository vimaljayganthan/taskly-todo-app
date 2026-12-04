-- ==============================================================================
-- Taskly - Fresh Staging Database Base Schema (DDL-Only Prerequisite)
-- File: scripts/staging_base_todos_schema.sql
-- ==============================================================================
-- Source Reference:
--   Derived strictly from lines 1-24 of scripts/supabase-schema.sql
--   (lines 26-50 permissive public policies and lines 53-84 sample INSERT
--   statements are intentionally excluded).
--
-- Why Permissive Baseline Policies (lines 26-50) Are Omitted:
--   1. This script enables Row Level Security on public.todos with zero default
--      policies so the table remains locked down (default-deny) until Step 2 runs.
--   2. Step 2 (scripts/001_multi_user_isolation.sql) establishes the four strict
--      authenticated-only, auth.uid()-scoped RLS policies and table privileges.
--
-- Why Sample Data (scripts/supabase-schema.sql lines 53-84) Is Excluded:
--   1. Lines 53-84 of scripts/supabase-schema.sql insert three sample rows into
--      public.todos without a user_id column/value.
--   2. Step 2 in the staging migration sequence (scripts/001_multi_user_isolation.sql,
--      Step 1, lines 61-80) inspects public.todos and fails closed (RAISE EXCEPTION
--      "MIGRATION ABORTED: public.todos contains N record(s) without user_id") if any
--      unowned rows exist.
--   3. Excluding those sample INSERTs keeps public.todos empty and schema-ready so
--      scripts/001_multi_user_isolation.sql succeeds cleanly on a fresh staging
--      Supabase project (e.g. dhuxdiqtxdogsmdbgpzd) without altering
--      scripts/supabase-schema.sql.
--
-- Complete Fresh-Staging Execution Sequence (Run in exact order):
--   1.  scripts/staging_base_todos_schema.sql        (DDL-only base schema; RLS enabled, no policies)
--   2.  scripts/001_multi_user_isolation.sql         (Adds user_id, metadata columns, strict authenticated RLS policies & privileges)
--   3.  scripts/001_fix_authenticated_privileges.sql
--   4.  scripts/002_smart_lists_schema.sql
--   5.  scripts/003_habit_streaks_schema.sql
--   6.  scripts/004_streak_reset_and_carry_forward.sql
--   7.  scripts/004_daily_report_scheduler_schema.sql
--   8.  scripts/005_smart_routine_title_override.sql
--   9.  scripts/006_smart_routine_deletion_safety.sql
--   10. scripts/010_smart_lists_adapter_columns.sql
--   11. scripts/011_todo_backup_completed_at.sql
--   12. scripts/012_todo_tombstones.sql
--
-- Target: Isolated Staging Supabase ONLY (DO NOT execute against production).
-- ==============================================================================

-- 1. Create the todos table (from scripts/supabase-schema.sql lines 11-18)
CREATE TABLE IF NOT EXISTS public.todos (
  id TEXT PRIMARY KEY,
  title VARCHAR(150) NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT false,
  due_date VARCHAR(10) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NULL
);

-- 2. Performance Index: Order by creation date descending (from lines 20-21)
CREATE INDEX IF NOT EXISTS idx_todos_created_at ON public.todos (created_at DESC);

-- 3. Enable Row Level Security without permissive policies (from lines 23-24)
--    Access remains default-denied until Step 2 (scripts/001_multi_user_isolation.sql)
--    creates authenticated tenant-isolated policies.
ALTER TABLE public.todos ENABLE ROW LEVEL SECURITY;
