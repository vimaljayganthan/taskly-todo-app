# Taskly Production Migration Backup, Recovery & Rollback Plan (`010`, `011`, `012`)

- **Target Production Project Ref:** `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`)
- **Policy Principle:** **Never drop or overwrite user data as a routine rollback.** Use Supabase backups/snapshots/PITR for data restoration, and limit SQL DDL rollback strictly to pre-traffic or pre-write recovery with explicit acknowledgement of data-loss boundaries.

---

## 1. Pre-Migration Supabase Backup & Snapshot Procedure

Complete **all** steps below on project `liucmamlownxfshnaxtc` before executing any migration script:

1. **Create Manual Backup / Verify PITR Window (Supabase Dashboard):**
   - Open `https://supabase.com/dashboard/project/liucmamlownxfshnaxtc/database/backups`.
   - Record the latest verified scheduled backup timestamp / Point-in-Time Recovery (PITR) earliest restore boundary (or trigger a manual backup snapshot if enabled on your plan tier).
2. **Capture Pre-Migration Logical Schema & State Snapshot (Owner Shell / Safe Workstation):**
   If using `pg_dump` against the owner-authenticated `liucmamlownxfshnaxtc` connection string (never store credentials in the repo):
   ```bash
   # Pre-migration logical backup (schema + data for Taskly tables only, compressed custom format)
   pg_dump "$PROD_SUPABASE_DB_URL" \
     --format=custom \
     --no-owner \
     --no-privileges \
     --table=public.todos \
     --table=public.smart_routines \
     --table=public.smart_routine_completions \
     --table=public.smart_routine_reports \
     --table=public.smart_routine_settings \
     --file="taskly_prod_pre_010_011_012_$(date +%Y%m%d_%H%M%S).dump"
   ```
   Also export a read-only pre-migration catalog baseline by running [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) in the SQL Editor and saving the JSON/CSV result tabs (specifically table ACLs `pg_class.relacl`, RLS policy lists, and `COUNT(*)` on `public.todos`).

### Required Backup Verification Checklist (Gate Before DDL)
- [ ] Backup timestamp / dump file exists, is non-zero size, and `pg_restore --list <dump_file>` succeeds cleanly (if `pg_dump` was taken).
- [ ] Saved read-only output of `scripts/prod_010_011_012_read_only_check.sql` (including pre-migration `relacl` grants and `todos` row counts).
- [ ] Confirmed project ref is `liucmamlownxfshnaxtc` (not `dhuxdiqtxdogsmdbgpzd`).

---

## 2. Failure Handling & Per-Migration Rollback Analysis

### Transaction Atomicity Within Each Migration Script
All three scripts ([scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql), [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql), [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql)) run inside explicit **`BEGIN; ... COMMIT;`** blocks with fail-closed `DO $$ ... RAISE EXCEPTION ... END $$;` verification gates before `COMMIT;`.
- **If a script fails during preflight, DDL, backfill, or post-verification:** PostgreSQL automatically rolls back the entire transaction atomically (`ROLLBACK`), leaving production schema, grants, and data **100% unchanged** in their pre-script state (note: if the SQL Editor client session still sits in an aborted transaction block `25P02`, run `ROLLBACK;` to clear the session state cleanly before fixing or investigating).
- **Partially Completed Multi-Script Sequence (e.g., `010` or `011` committed, then `012` failed and rolled back):**
  - Because `prod_011` and `prod_012` are independent in [storage/taskStore.js](../../storage/taskStore.js) and [public/app.js](../../public/app.js), leaving `011` committed while resolving why `012` failed is **safe**; there is no need to destructively drop `011` just to retry `012`.

---

### 2.1 Migration `010` Rollback Analysis
- **Source Script:** [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql)
- **Is DDL rollback safe after production writes?** **NO — DESTRUCTIVE.**
  - **Data Loss:** Dropping `start_date`, `end_date`, `recurrence`, `deleted_at`, `is_reconciled`, `routines_snapshot`, or `deleted_report_dates` permanently erases routine schedules, soft-deletes, report snapshots, and deleted-report tombstones recorded after `010`.
  - **Irreversible ACL / Pre-Existing State:** Section 5 executes `REVOKE ALL ON ... FROM anon, PUBLIC` and `REVOKE REFERENCES, TRIGGER, TRUNCATE ... FROM authenticated`; Section 4 drops `idx_smart_completions_user_routine_date` if redundant; `ADD COLUMN IF NOT EXISTS` converges `status_badge`, `closing_statement`, `timezone` without recording whether they existed previously.
- **When Schema-Only Cleanup Is Acceptable (Immediate Pre-Traffic Failure Only, Zero New `010` Writes):**
  1. Restore missing redundant index (only if Step 0 snapshot showed `idx_smart_completions_user_routine_date` existed previously):
     ```sql
     CREATE INDEX IF NOT EXISTS idx_smart_completions_user_routine_date
       ON public.smart_routine_completions (user_id, routine_id, date);
     ```
  2. Manually restore any non-default grants captured in Step 0's `pg_class.relacl` snapshot.
  3. Only if explicitly authorized and zero user `010` data exists:
     ```sql
     BEGIN;
     DROP INDEX IF EXISTS public.idx_smart_routines_user_active;
     ALTER TABLE public.smart_routines DROP CONSTRAINT IF EXISTS chk_smart_routines_date_range;
     ALTER TABLE public.smart_routines DROP CONSTRAINT IF EXISTS chk_smart_routines_recurrence;
     ALTER TABLE public.smart_routines
       DROP COLUMN IF EXISTS deleted_at,
       DROP COLUMN IF EXISTS recurrence,
       DROP COLUMN IF EXISTS end_date,
       DROP COLUMN IF EXISTS start_date;
     ALTER TABLE public.smart_routine_reports
       DROP COLUMN IF EXISTS routines_snapshot,
       DROP COLUMN IF EXISTS is_reconciled;
     ALTER TABLE public.smart_routine_settings
       DROP COLUMN IF EXISTS deleted_report_dates;
     NOTIFY pgrst, 'reload schema';
     COMMIT;
     ```
     *(Omit `status_badge`, `closing_statement`, and `timezone` unless Step 0 confirmed all three were absent before `010`.)*
- **If User `010` Data Has Already Been Written:** Do **not** drop columns; keep `010` in place (application stays compatible) or perform PITR/table recovery via Supabase Backups.

---

### 2.2 Migration `011` Rollback Analysis
- **Source Script:** [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql)
- **Is DDL rollback safe after production writes?** **ONLY PARTIALLY / DESTRUCTIVE AFTER NEW COMPLETIONS.**
  - **Backfill Side Effect:** `UPDATE public.todos SET completed_at = COALESCE(updated_at, created_at, NOW()) WHERE completed = true AND completed_at IS NULL;` populates estimates on existing completed rows, and `UPDATE ... SET completed_at = NULL WHERE completed = false` clears stale non-completed values. Neither modifies `title`, `completed`, `created_at`, or `updated_at`.
  - **Data Loss Boundary:** Dropping `completed_at` (`ALTER TABLE public.todos DROP COLUMN IF EXISTS completed_at`) permanently deletes all explicit `completed_at` timestamps saved by clients after `011` was applied.
- **Immediate Rollback SQL (Acceptable ONLY if zero post-011 completion timestamps need retention, e.g. immediate post-deploy rollback):**
  ```sql
  BEGIN;
  DROP INDEX IF EXISTS public.idx_todos_user_completed_at;
  ALTER TABLE public.todos DROP COLUMN IF EXISTS completed_at;
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```
- **Safer Alternative:** Because both PWA `v2.10.0` and Build 27 tolerate `completed_at` cleanly (`ALTER` is additive and nullable), **keeping `011` in place** (while rolling back client deployment if needed) avoids dropping any completion timestamps.

---

### 2.3 Migration `012` Rollback Analysis
- **Source Script:** [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql)
- **Is DDL rollback safe after production writes?** **SAFE FOR EXISTING `todos` ROWS, BUT DROPS TOMBSTONE HISTORY.**
  - **Effect of Rollback:** Dropping the two RPCs and `public.todo_tombstones` does **not** touch `public.todos` rows, and both [storage/taskStore.js](../../storage/taskStore.js) and [public/app.js](../../public/app.js) automatically detect missing `todo_tombstones` (`PGRST205`/`42P01`) and missing RPCs (`PGRST202`/`42883`) and fall back to pre-012 `.delete()` behavior.
  - **Irreversible Limitation:** Any deletion tombstones written to `public.todo_tombstones` after `012` are lost upon `DROP TABLE`, meaning offline clients holding stale deleted tasks could potentially recreate those tasks on reconnect. Moreover, any `todos` rows actually deleted via `delete_todo_with_tombstone` or `clear_completed_todos_with_tombstones` are permanently deleted and can only be recovered via backup/PITR.
- **Emergency Non-Todo-Destructive Schema Rollback SQL:**
  ```sql
  BEGIN;
  DROP FUNCTION IF EXISTS public.clear_completed_todos_with_tombstones();
  DROP FUNCTION IF EXISTS public.delete_todo_with_tombstone(TEXT);
  DROP TABLE IF EXISTS public.todo_tombstones;
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```

---

## 3. Catastrophic Recovery Procedure (Backup / PITR)

If a data-corruption incident or unintended post-write state requires full restoration:
1. Pause incoming traffic or place client integrations in maintenance mode before restoring data.
2. **Preferred Method (Supabase PITR):** In Supabase Dashboard (`liucmamlownxfshnaxtc` → Database → Backups → Point in Time), select the exact pre-migration UTC timestamp recorded in Section 1 and restore into a recovery project/branch first (to verify integrity cleanly) or perform primary restore per Supabase recovery workflow.
3. **Selective Logical Dump Recovery (if `pg_dump` custom dump was taken in Section 1):** Restore targeted tables into a temporary staging/recovery schema first (`pg_restore --schema=...`), verify row counts & user `user_id` ownership parity, and only merge/restore verified rows back to production under owner sign-off. Never execute blind `TRUNCATE` or destructive drops on production `public.todos` or Smart Lists tables.
4. Notify PostgREST (`NOTIFY pgrst, 'reload schema';`) and verify health via [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql).
