# Taskly Production Migration Execution Plan (`010`, `011`, `012`)

- **Target Production Project Ref:** `liucmamlownxfshnaxtc`
- **Target Production URL:** `https://liucmamlownxfshnaxtc.supabase.co`
- **Review Status:** Planning & Review Only — **Zero SQL executed against production**
- **Candidate App Context:** Taskly Build 27 (`v2.11.0`, `versionCode 270`, Stage A) / Published PWA Baseline (`v2.10.0`, `versionCode 250`, Build 25)

---

## 1. Target Verification & Guardrails

1. **Operator Target Verification (Required):**
   Verify inside the Supabase Dashboard URL (`https://supabase.com/dashboard/project/liucmamlownxfshnaxtc/sql/new`) or authenticated `psql` session that you are connected to **`liucmamlownxfshnaxtc`**.
   > [!IMPORTANT]
   > `SET LOCAL taskly.target_project_ref = 'liucmamlownxfshnaxtc'` inside each `scripts/prod_*.sql` script is a PostgreSQL custom-setting **operator assertion only** — PostgreSQL settings do **not** authoritatively detect which Supabase project a SQL editor tab is connected to. Still, each production script fails closed if any staging ref (`dhuxdiqtxdogsmdbgpzd`, `mbmqybxwibvqzomssopw`) or `staging` env setting is active.
2. **Never Use Staging Scripts Against Production:**
   Do **not** execute [scripts/010_smart_lists_adapter_columns.sql](../../scripts/010_smart_lists_adapter_columns.sql), [scripts/011_todo_backup_completed_at.sql](../../scripts/011_todo_backup_completed_at.sql), or [scripts/012_todo_tombstones.sql](../../scripts/012_todo_tombstones.sql) on production; they remain locked to staging `dhuxdiqtxdogsmdbgpzd` and reject `liucmamlownxfshnaxtc`.
3. **Production-Authorized Files to Use (Separate, Per-Migration):**
   - Step 0 (Read-Only Check): [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql)
   - Step 1 (Conditional on `010` Check): [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql)
   - Step 2: [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql)
   - Step 3: [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql)

---

## 2. Actual Production State Before Execution

| Object / Check | Production Status (`liucmamlownxfshnaxtc`) | Verification Method & Evidence |
| :--- | :--- | :--- |
| **`public.todos.completed_at` (Migration `011`)** | **CONFIRMED MISSING** | Read-only REST probe `GET /rest/v1/todos?select=id,completed_at&limit=0` via live `/api/config` key → HTTP `400`, PostgreSQL `42703: column todos.completed_at does not exist` |
| **`public.todo_tombstones` (Migration `012`)** | **CONFIRMED MISSING** | Read-only REST probe `GET /rest/v1/todo_tombstones?select=todo_id,deleted_at&limit=0` → HTTP `404`, `PGRST205: Could not find the table 'public.todo_tombstones' in the schema cache` |
| **Migration `012` RPCs (`delete_todo_with_tombstone`, `clear_completed_todos_with_tombstones`)** | **UNABLE TO VERIFY** *(presumed missing alongside absent `todo_tombstones` table)* | Parameterless `GET` probes return `PGRST202` regardless of signature; exact overload/ACL audit requires running Section `3C` of `prod_010_011_012_read_only_check.sql` |
| **Migration `010` Smart Lists columns, constraints, indexes & ACLs** | **UNABLE TO VERIFY** | REST probes on `smart_routines`, `smart_routine_reports`, and `smart_routine_settings` return HTTP `401` (`42501: permission denied for table ...`) because `anon` privileges are revoked — this proves privilege isolation, **not** absence of `010` objects |
| **Backfill volume, `todos` `FORCE RLS`, & pre-existing table `MAINTAIN` grants** | **UNABLE TO VERIFY** | Requires privileged read-only SQL Editor execution (`prod_010_011_012_read_only_check.sql`) |

---

## 3. Step 0 — Read-Only Pre-Execution Audit & Backup Gate

Before executing any DDL:
1. Complete the Supabase Dashboard backup/snapshot procedure documented in [PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md](PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md).
2. Open Supabase Dashboard → Project **`liucmamlownxfshnaxtc`** → SQL Editor and run the entire [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) script verbatim (contains `SELECT` queries only).
3. Inspect and record:
   - **Query 1A/1B:** Whether any of the 10 expected `010` columns (`start_date`, `end_date`, `recurrence`, `deleted_at`, `is_reconciled`, `routines_snapshot`, `status_badge`, `closing_statement`, `deleted_report_dates`, `timezone`) or `003`–`005` predecessor columns are missing, and whether `authenticated` holds any unexpected grant (such as `MAINTAIN`) on Smart Lists tables.
   - **Query 2A/2B/2C:** Confirms `todos` columns (`user_id uuid NOT NULL`, `completed bool`, `created_at timestamptz`, `updated_at timestamptz`), `todos.relrowsecurity = true`, **`todos.relforcerowsecurity = true`**, and row counts for `completed = true` vs `completed = false`.
   - **Query 3A–3D:** Confirms `todo_tombstones` is absent, no conflicting prior policy/table/RPC exists, and `postgres` has `rolbypassrls = true`.

---

## 4. Sequential Deployment Execution Steps

### Step 1 (Conditional): Migration `010` — Smart Lists Adapter Columns
Execute **only if Step 0 (`1A`/`1B`) shows missing `010` columns, missing constraints (`chk_smart_routines_recurrence`, `chk_smart_routines_date_range`), or missing `idx_smart_routines_user_active`**.
- **Script:** [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql) (`BEGIN; ... COMMIT;`)
- **Preconditions:**
  - Base `smart_routines`, `smart_routine_completions`, `smart_routine_reports`, `smart_routine_settings` tables exist (`002`).
  - Predecessor columns `smart_routine_completions.status` (`003`), `smart_routine_reports.is_streak_qualified` (`003`), `smart_routine_completions.original_date` (`004`), `smart_routine_settings.streak_reset_at` (`004`), `smart_routine_completions.title_override` (`005`) exist.
  - All 4 Smart Lists tables have `ENABLE ROW LEVEL SECURITY` (`true`), **no** `FORCE ROW LEVEL SECURITY` (`false`), exact 16 owner-isolated `authenticated` policies (`auth.uid() = user_id`), and zero extra privileges on `authenticated` (note: if Step 0 reveals `MAINTAIN` granted to `authenticated`, Section `6.2` of `prod_010` will intentionally abort and roll back cleanly — see Failure Conditions below).
- **Actions Inside Transaction:**
  - Validates project ref `liucmamlownxfshnaxtc` & prerequisite `002`–`005` schema.
  - `ADD COLUMN IF NOT EXISTS` for `smart_routines` (`start_date`, `end_date`, `recurrence`, `deleted_at`), `smart_routine_reports` (`status_badge`, `closing_statement`, `is_reconciled`, `routines_snapshot`), and `smart_routine_settings` (`timezone`, `deleted_report_dates`) + verifies exact types/nullability/defaults.
  - Adds/verifies `chk_smart_routines_recurrence` and `chk_smart_routines_date_range`; creates partial index `idx_smart_routines_user_active`.
  - Safely inspects and drops redundant `idx_smart_completions_user_routine_date` only if verified non-unique, non-constraint-owned, and covered by `uq_smart_completions_user_routine_date`.
  - Re-asserts `ENABLE ROW LEVEL SECURITY`, revokes `anon`/`PUBLIC` and `REFERENCES, TRIGGER, TRUNCATE` from `authenticated`, verifies 4-table ACLs + all 16 policies, emits `NOTIFY pgrst, 'reload schema'`, and `COMMIT`s.
- **Expected Result:** Clean `COMMIT` with zero exceptions.
- **Post-Execution Verification:** Re-run Queries `1A`, `1B`, `2C`, and `3B` from [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) (`10/10` `PRESENT`, 16 policies, `idx_smart_routines_user_active` `indisvalid = true`, `auth` privs `{DELETE,INSERT,SELECT,UPDATE}`).
- **Failure Conditions (Atomic Rollback on Any Error):** Missing predecessor columns (`42703`/`42P01`), conflicting column type/default, `FORCE RLS = true`, unexpected policy name/expression, or unexpected `authenticated` table privilege (e.g. `MAINTAIN`).
- **Rollback Reference:** See [PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md](PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md#21-migration-010-rollback-analysis) *(not safely reversible without data loss once new `010` field data or ACL/index state must be restored)*.

---

### Step 2: Migration `011` — Persistent Todo Backup Completion Timestamp
- **Script:** [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql) (`BEGIN; ... COMMIT;`)
- **Preconditions:**
  - `public.todos` exists with `user_id` (`uuid`, `NOT NULL`), `completed` (`bool`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`).
  - `public.todos` has **both** `ENABLE ROW LEVEL SECURITY` (`true`) and `FORCE ROW LEVEL SECURITY` (`true`) (from Migration `001`).
- **Actions Inside Transaction:**
  - Validates project ref `liucmamlownxfshnaxtc` & `0B` prerequisites.
  - `ALTER TABLE public.todos ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ DEFAULT NULL;` and verifies `(timestamptz, nullable=YES, default=NULL)`.
  - Runs best-effort **estimate** backfill for pre-existing rows: `UPDATE public.todos SET completed_at = COALESCE(updated_at, created_at, NOW()) WHERE completed = true AND completed_at IS NULL;` *(documented as estimates, not verified historical completion times)*.
  - Clears any stale timestamp on incomplete rows: `UPDATE public.todos SET completed_at = NULL WHERE completed = false AND completed_at IS NOT NULL;`.
  - Creates `idx_todos_user_completed_at` on `(user_id, completed_at DESC)`.
  - Fail-closed post-check verifies column definition, index validity/readiness/non-uniqueness/`btree`/`[user_id ASC, completed_at DESC]`, and preserved `ENABLE` + `FORCE RLS`; emits `NOTIFY pgrst, 'reload schema'`, and `COMMIT`s.
- **Expected Result:** Clean `COMMIT` with zero exceptions.
- **Locking Consideration:** `ALTER TABLE ... ADD COLUMN ... DEFAULT NULL` is metadata-only in PostgreSQL 14+, while `UPDATE public.todos` locks matching completed rows and `CREATE INDEX` acquires `SHARE` lock (blocks writes briefly while building index; execute during low-traffic window).
- **Post-Execution Verification:** Re-run Queries `2A`, `2C`, and `2D` from [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql), plus verify zero `completed = true AND completed_at IS NULL` and zero `completed = false AND completed_at IS NOT NULL` rows remain.
- **Failure Conditions (Atomic Rollback):** Missing `001` columns (`42703`), `FORCE RLS` not enabled (`42501`), pre-existing conflicting `completed_at` or `idx_todos_user_completed_at` definition.
- **Rollback Reference:** See [PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md](PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md#22-migration-011-rollback-analysis) *(safe schema drop only before clients write post-011 `completed_at` values; destructive to new `completed_at` timestamps afterward)*.

---

### Step 3: Migration `012` — Persistent Server-Side Todo Tombstones
- **Script:** [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql) (`BEGIN; ... COMMIT;`)
- **Preconditions:**
  - `auth.users(id)` and `public.todos` exist.
  - Role `postgres` exists with `rolbypassrls = true`, `SELECT`/`DELETE` privileges on `public.todos`, and `SELECT`/`INSERT`/`UPDATE` on `public.todo_tombstones`.
- **Actions Inside Transaction:**
  - Validates project ref `liucmamlownxfshnaxtc`.
  - Creates `public.todo_tombstones` (`user_id UUID NOT NULL`, `todo_id TEXT NOT NULL`, `deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `PRIMARY KEY (user_id, todo_id)`, `CONSTRAINT fk_todo_tombstones_user FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE`) and validates every column, PK order, and FK cascade.
  - Creates `idx_todo_tombstones_user_deleted_at` (`btree`, `(user_id ASC, deleted_at DESC)`).
  - Enables `ROW LEVEL SECURITY` and explicitly sets `NO FORCE ROW LEVEL SECURITY`; drops legacy/write policies; installs single permissive `SELECT` policy `"todo_tombstones_select_authenticated"` (`USING (auth.uid() = user_id)`).
  - Revokes `PUBLIC`, `anon`, and all non-`SELECT` privileges from `authenticated` (`REVOKE ALL PRIVILEGES ... FROM authenticated; GRANT SELECT ... TO authenticated;`).
  - Creates the **two** Migration `012` RPC functions (`SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`, owned by `postgres`, `EXECUTE` revoked from `PUBLIC`, `anon`, `service_role` and granted directly to `authenticated`):
    1. `public.delete_todo_with_tombstone(p_todo_id TEXT) RETURNS BOOLEAN`
    2. `public.clear_completed_todos_with_tombstones() RETURNS INTEGER`
  - Fail-closed Section `9` validates both RPCs (signatures, return types, `postgres` ownership, `BYPASSRLS`, `SECURITY DEFINER`, `search_path`, exact `proacl` via `aclexplode`), index, RLS (`ENABLE` + `NO FORCE`), policy count (`1`), and `aclexplode` table privileges (`ARRAY['SELECT']` for `authenticated` only), emits `NOTIFY pgrst, 'reload schema'`, and `COMMIT`s.
- **Expected Result:** Clean `COMMIT` with zero exceptions.
- **Post-Execution Verification:** Re-run Queries `2C` and `3A`–`3D` from [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql).
- **Failure Conditions (Atomic Rollback):** Existing conflicting `todo_tombstones` table/PK/FK/index, `postgres` lacking `rolbypassrls`, extra RLS policy, pre-existing default grants remaining in `relacl`/`proacl` (e.g. `service_role` or `MAINTAIN`).
- **Rollback Reference:** See [PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md](PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md#23-migration-012-rollback-analysis) *(safe to drop before cross-device deletes populate tombstones; removes tombstone records written after `012` if dropped later)*.

---

## 5. Application Compatibility During Staged Migration Rollout

Verified against [storage/taskStore.js](../../storage/taskStore.js), [storage/supabaseSmartListAdapter.js](../../storage/supabaseSmartListAdapter.js), [public/app.js](../../public/app.js), and [server.js](../../server.js):

1. **Before `010`, `011`, `012` are applied (`liucmamlownxfshnaxtc` current baseline):**
   - **PWA (`v2.10.0` / Build 25):** Works normally.
   - **Android Build 27 (`v2.11.0` / `270`):**
     - `010`: `SupabaseSmartListAdapter._mutateWithOptionalColumns` retries without optional `010` columns (`start_date`, `end_date`, `recurrence`, `deleted_at`, `status_badge`, `closing_statement`, `is_reconciled`, `routines_snapshot`, `timezone`, `deleted_report_dates`) on `42703`/`PGRST204`; `mapRoutineFromDb` reconstructs date bounds from completion markers (`supabaseSmartListAdapter.js:336-376`).
     - `011`: `SupabaseStorageAdapter.createTask` / `updateTask` (`taskStore.js:528-536, 604-613`) and `public/app.js` (`7255-7262`, `8076`, `8389`) detect missing `completed_at` errors and retry without `completed_at`.
     - `012`: `SupabaseStorageAdapter.deleteTask` / `clearCompleted` / `isTombstoned` / `getTombstones` and `public/app.js` (`_deleteTodoWithTombstoneSupabase`, `_isServerTombstonedSupabase`, `fetchServerTombstones`) detect `PGRST202`/`42883`/`PGRST205`/`42P01` and fall back to standard `.delete()` + empty server tombstone list `[]` (`app.js` keeps local per-device tombstones).
   - **Important Runtime Note (`inProgress`):** Both `server.js` (`PATCH /api/todos/:id`) and `public/app.js` (`TasklyTodoBackups.normalizeTodo`) propagate `inProgress` in memory/API responses and local backup metadata; `SupabaseStorageAdapter` does not persist an `in_progress` column to `public.todos`.
2. **After `011` is applied (while `012` is pending):**
   - New completions & sync flush operations persist `todos.completed_at` authoritatively on Supabase without triggering `42703`/`PGRST204` retries. Existing completed rows have backfilled estimate timestamps.
3. **After `012` is applied:**
   - Every authenticated request in `server.js` uses `getScopedStorage(req)` → `createScopedSupabaseClient(req.userToken)` (`taskStore.js:1163-1221`), executing as PostgreSQL role `authenticated` with the user's verified JWT (`auth.uid()`).
   - `deleteTask` and `clearCompleted` (and direct browser/Android `supabaseClient.rpc('delete_todo_with_tombstone')`) execute atomically via the `postgres`-owned `SECURITY DEFINER` RPCs rather than direct `.from('todo_tombstones').upsert()` (which is blocked by `SELECT`-only `authenticated` privileges).
   - `POST /api/todos` and `PATCH /api/todos/:id` enforce HTTP `410 TODO_DELETED` cross-device via `isTombstoned()` against `public.todo_tombstones`. *(Note: PWA `v2.10.0` `DELETE` routes through `.from('todos').delete()`, whereas `delete_todo_with_tombstone` RPC is used by Build 27 / backend `SupabaseStorageAdapter`.)*
   - **Verdict on Staged Rollout Safety:** Both existing **PWA `v2.10.0`** and **Android Build 27 `v2.11.0`** can operate cleanly throughout a staged `010 → 011 → 012` rollout without downtime or client crashes, provided `NOTIFY pgrst, 'reload schema'` completes at each `COMMIT`.
