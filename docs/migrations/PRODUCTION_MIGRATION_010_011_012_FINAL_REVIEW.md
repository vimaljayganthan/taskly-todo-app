# Taskly Production Database Migration Final Review (`010`, `011`, `012`)

- **Target Production Project:** `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`)
- **Review Scope:** Read-only code, SQL, fallback, security, and schema audit — **zero SQL executed, zero DDL/DML run, zero credentials changed, zero Stage B promotion**
- **Recommendation:** **`APPROVED FOR OWNER REVIEW`** *(scripts and rollout/rollback plans are verified and ready for owner-authorized read-only audit, backup, and sequential execution; public execution itself awaits explicit owner sign-off)*

---

## 1. Exact Production Target Verification

- **Verified Production Target:** `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`), verified against live `https://taskly-todo-app-4z1c.vercel.app/api/config`, `.env` / `.env.backup`, and [services/envConfig.js](../../services/envConfig.js).
- **Project-Ref Guard Audit (`scripts/prod_010_*.sql`, `prod_011_*.sql`, `prod_012_*.sql`):**
  - Each `prod_*` script runs `SET LOCAL taskly.target_project_ref = 'liucmamlownxfshnaxtc';` immediately inside `BEGIN;`, explicitly checks `taskly.env`/`app.environment`, and **rejects staging refs** (`dhuxdiqtxdogsmdbgpzd`, `mbmqybxwibvqzomssopw`).
  - Original staging scripts ([scripts/010_smart_lists_adapter_columns.sql](../../scripts/010_smart_lists_adapter_columns.sql), [scripts/011_todo_backup_completed_at.sql](../../scripts/011_todo_backup_completed_at.sql), [scripts/012_todo_tombstones.sql](../../scripts/012_todo_tombstones.sql)) remain unmodified and strictly locked to `dhuxdiqtxdogsmdbgpzd` (rejecting `liucmamlownxfshnaxtc`). Verified by [tests/prod_migration_readiness.test.js](../../tests/prod_migration_readiness.test.js) (`3/3` pass) and Linux CI (`42c0b37`, `1,446/1,446` pass).
  - **Guard Limitation Documented:** PostgreSQL `SET LOCAL` / `current_setting(...)` checks reflect session assertions only; the human operator **must** still visually confirm `liucmamlownxfshnaxtc` in the Supabase SQL Editor or connection URI.

---

## 2. Migration-by-Migration Readiness & Production State

| Migration | Script | Observed Production State (`liucmamlownxfshnaxtc`) | Readiness |
| :--- | :--- | :--- | :--- |
| **Step 0 (Audit)** | [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) | Strictly read-only (`SELECT` only) covering `010`, `011`, `012`, table ACLs, RLS, policies, indexes, `postgres.rolbypassrls`, and RPC ACLs | **READY TO RUN FIRST** |
| **Migration `010`** *(Conditional)* | [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql) | **UNABLE TO VERIFY** (`anon` REST returns `401 / 42501 permission denied`, proving RLS/grant lockdown rather than missing objects) | **READY (RUN ONLY IF STEP 0 SHOWS MISSING `010` ITEMS)** |
| **Migration `011`** | [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql) | **CONFIRMED MISSING** (`GET /rest/v1/todos?select=id,completed_at&limit=0` → `400 / 42703 column todos.completed_at does not exist`) | **READY (SUBJECT TO STEP 0 BACKUP & `FORCE RLS` CHECK)** |
| **Migration `012`** | [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql) | **CONFIRMED MISSING** (`GET /rest/v1/todo_tombstones?select=todo_id,deleted_at&limit=0` → `404 / PGRST205` missing table) | **READY (SUBJECT TO STEP 0 BACKUP & `postgres` CHECK)** |

---

## 3. SQL Safety & Compatibility Findings

1. **Transaction Boundaries & Atomic Failure:**
   All three migration files run strictly inside `BEGIN; ... COMMIT;` with pre-checks and fail-closed post-checks (`DO $$ ... RAISE EXCEPTION ... END $$;`). Any error rolls back that script atomically with zero partial schema changes.
2. **Existing Data & Backfill Semantics (`prod_011`):**
   - `completed_at TIMESTAMPTZ DEFAULT NULL` preserves active todos cleanly; existing completed rows receive `COALESCE(updated_at, created_at, NOW())` explicitly documented as best-effort **estimates** (not verified historical completion timestamps); stale non-completed rows (`completed = false AND completed_at IS NOT NULL`) are normalized to `NULL`.
3. **Foreign Keys, PKs, Indexes & Idempotency:**
   - `prod_012`: Composite `PRIMARY KEY (user_id, todo_id)` isolates tombstones strictly per user; `CONSTRAINT fk_todo_tombstones_user FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE` cleans tombstones cleanly on account deletion; `CREATE INDEX IF NOT EXISTS idx_todo_tombstones_user_deleted_at` (`btree`, `(user_id, deleted_at DESC)`).
   - `prod_011`: `CREATE INDEX IF NOT EXISTS idx_todos_user_completed_at` (`btree`, `(user_id, completed_at DESC)`) verified non-unique, valid, ready, exact key/direction.
   - `prod_010`: `CREATE INDEX IF NOT EXISTS idx_smart_routines_user_active` (`WHERE deleted_at IS NULL`); drops `idx_smart_completions_user_routine_date` only after verifying non-unique, non-constraint-owned, and covered by `uq_smart_completions_user_routine_date`.
   - All three scripts are **idempotent** for re-runs against converged target state (while `prod_011` only backfills rows where `completed_at IS NULL`).
4. **RLS, Privileges & RPC Security:**
   - `prod_011`: Preserves `ENABLE` + `FORCE ROW LEVEL SECURITY` on `public.todos` (aborts if missing).
   - `prod_010`: Preserves `ENABLE` + `NO FORCE RLS`, 16 `auth.uid() = user_id` `authenticated` policies, and exact `{DELETE, INSERT, SELECT, UPDATE}` ACLs across all 4 Smart Lists tables.
   - `prod_012`: Enforces `ENABLE` + `NO FORCE RLS` on `public.todo_tombstones`, single permissive `SELECT` policy (`auth.uid() = user_id`), revokes `PUBLIC`, `anon`, and all non-`SELECT` grants (`REVOKE ALL PRIVILEGES ... FROM authenticated; GRANT SELECT ... TO authenticated`), sets RPC `OWNER TO postgres` (verified `rolbypassrls = true`), sets `SECURITY DEFINER` + `SET search_path = pg_catalog, pg_temp`, revokes `EXECUTE` from `PUBLIC`, `anon`, and `service_role`, and grants direct `EXECUTE` strictly to `authenticated` (verified via `aclexplode`).
5. **Verified Schema / Code Nuances (Important):**
   - **Migration `012` Defines Two RPCs (Not Three):** Exact RPCs in [scripts/012_todo_tombstones.sql](../../scripts/012_todo_tombstones.sql) and [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql) are `public.delete_todo_with_tombstone(p_todo_id TEXT) RETURNS BOOLEAN` and `public.clear_completed_todos_with_tombstones() RETURNS INTEGER`. There is **no** `create_todo_checked` RPC (`POST /api/todos` checks tombstones via `SupabaseStorageAdapter.isTombstoned` + `410 TODO_DELETED` and client `fetchServerTombstones` + `localTombstones`). `prod_010_011_012_read_only_check.sql` checks both `012` RPCs cleanly and also checks whether any unexpected legacy function exists.
   - **Pre-Existing `MAINTAIN` Grant Sensitivity in `prod_010`:** Unlike `prod_012` (which executes `REVOKE ALL PRIVILEGES ... FROM authenticated`), `prod_010` Section 5 only revokes `REFERENCES, TRIGGER, TRUNCATE` while Section 6.2 rejects any `authenticated` privilege other than `DELETE, INSERT, SELECT, UPDATE`. Running Step 0 first detects if `MAINTAIN` is present on production Smart Lists tables before `prod_010` runs (and `prod_010` itself fails closed without mutating if encountered).
   - **`authenticated` JWT Requirement for `012` RPCs:** Verified in [server.js](../../server.js#L450-L673) and [storage/taskStore.js](../../storage/taskStore.js#L1163-L1221) that production API requests construct a per-request Supabase client using `SUPABASE_ANON_KEY` + user `Bearer` JWT (`authenticated` role), which satisfies `auth.role() = 'authenticated'` and direct `EXECUTE` grants on both `012` RPCs.
   - **`inProgress` Field Handling:** Propagated cleanly in `server.js` and `public/app.js` local backup metadata; `SupabaseStorageAdapter` does not map an `in_progress` DB column on `public.todos` (only `completed_at`).
6. **Application Staged Compatibility:**
   - Verified `storage/taskStore.js`, `storage/supabaseSmartListAdapter.js`, and `public/app.js` fall back gracefully on missing `010` optional columns (`42703`/`PGRST204`), missing `011` `completed_at` (`42703`/`PGRST204`), and missing `012` `todo_tombstones`/RPCs (`PGRST205`/`42P01`/`PGRST202`/`42883`). Both PWA `v2.10.0 (250)` and Android Build 27 `v2.11.0 (270)` operate safely throughout sequential rollout.

---

## 4. Data-Loss Risks, Backup Requirements & Rollback Limitations

- **Required Pre-Migration Backup:** Mandatory Supabase Dashboard backup / PITR timestamp check + optional owner `pg_dump` of Taskly tables (`todos`, `smart_routines`, `smart_routine_completions`, `smart_routine_reports`, `smart_routine_settings`) + saved output of [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql).
- **Data-Loss & Rollback Limits:**
  - Any `010` fields written post-migration, any explicit `011` `completed_at` values saved post-migration, and any `012` `todo_tombstones` entries saved post-migration **are permanently lost if their DDL columns/table are dropped** (and deleted `todos` rows cannot be recovered by dropping `todo_tombstones`).
  - `010` permission revocations (`anon`, `PUBLIC`, `REFERENCES`/`TRIGGER`/`TRUNCATE`) and converged pre-existing columns (`status_badge`, `closing_statement`, `timezone`) require Step 0 snapshot comparison/manual restoration or Supabase PITR.
  - Full operational details are in [PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md](PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md).

---

## 5. Exact Deployment Order & Verification Queries

1. Verify target `liucmamlownxfshnaxtc` & create backup/PITR baseline.
2. Execute read-only check: [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql).
3. *(Only if Step 2 reports missing `010` schema/constraints/index):* Execute [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql).
4. Execute [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql).
5. Execute [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql).
6. Re-run [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) to confirm `PRESENT` across all objects, valid/ready indexes, exact RLS states/policies, `postgres` ownership, and strict ACLs.
7. Run Step-by-step instructions in [PRODUCTION_MIGRATION_010_011_012_EXECUTION_PLAN.md](PRODUCTION_MIGRATION_010_011_012_EXECUTION_PLAN.md).

---

## 6. Outstanding Uncertainties (Until Owner Runs Step 0 Read-Only SQL)

- Exact live presence/definition of Migration `010` columns, constraints, and `pg_class.relacl` grants (e.g., whether `MAINTAIN` exists for `authenticated`) on production `liucmamlownxfshnaxtc`.
- Live `relforcerowsecurity` state on `public.todos` (expected `true` from Migration `001`; `prod_011` aborts cleanly if `false`).
- Exact count of existing `completed = true` rows on `public.todos` that will receive best-effort estimate backfill timestamps in `prod_011`.
- Reason local `.env` API keys returned `401 Invalid API key` against `liucmamlownxfshnaxtc` (stale local keys vs production Vercel `/api/config` JWT `anon` key; credential rotation explicitly deferred/prohibited here).

---

## 7. Final Recommendation

**`APPROVED FOR OWNER REVIEW`**

All production SQL execution scripts, read-only audit queries, rollout sequencing, application compatibility checks, and backup/rollback procedures have been audited and documented. **No production SQL, DDL, DML, permission changes, deployments, or Stage B releases were executed.** Awaiting explicit owner authorization before running Step 0 in `liucmamlownxfshnaxtc`.
