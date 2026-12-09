# Taskly — Complete Supabase Infrastructure, Security & Optimization Audit

- **Audit Date:** `2026-12-09`
- **Repository:** `https://github.com/vimaljayganthan/taskly-todo-app` (`main` @ `70898b0`)
- **Production Website & PWA:** `https://taskly-todo-app-4z1c.vercel.app`
- **Current Android Release:** Build `28.1` (`v2.12.1`, `versionCode 281`, `com.taskly.app`)
- **Production Supabase Project Ref:** `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`)
- **Staging Supabase Project Ref:** `dhuxdiqtxdogsmdbgpzd` (`https://dhuxdiqtxdogsmdbgpzd.supabase.co`)
- **Production Safety Status:** **Zero production DDL executed, zero user accounts/tasks/routines/reports modified or deleted, RLS untouched, zero secrets rotated or printed.**

---

## 1. Executive Summary & Access Boundaries

1. **Application Code & Schema Isolation Are Strong:** Production task/routine access in [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js), [taskStore.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/taskStore.js), and [supabaseSmartListAdapter.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/supabaseSmartListAdapter.js) strictly scopes requests via per-user JWT clients (`SUPABASE_ANON_KEY` + user Bearer token) with fail-closed validation. All active production tables/RPCs fail closed (`HTTP 401 / 42501`) under live unauthenticated `anon` probes.
2. **Concrete Application Query & Indexing Bottlenecks Found:**
   - [dailyReportScheduler.js](file:///Users/vimaljayganthan/Documents/ToDo/services/dailyReportScheduler.js) executed an **N+1 completion query per missing day** per user and ran unpaginated `.select('user_id')` discovery across 3 tables (vulnerable to PostgREST's 1,000-row cap). **Fixed in Category A.**
   - `getRoutines()` in [supabaseSmartListAdapter.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/supabaseSmartListAdapter.js) omitted `.is('deleted_at', null)` in SQL despite partial index `idx_smart_routines_user_active` existing explicitly for active routines. **Fixed in Category A.**
   - `getAllTasks()` and `getTombstones()` in [taskStore.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/taskStore.js) lacked `.range()` pagination loops beyond 1,000 rows. **Fixed in Category A.**
   - Frontend `SmartListsManager.updateRoutine()` ([app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L16973-L16990)) checks `catch` instead of Supabase `{ error }` before API fallback, and `fetchRoutines()` omits `.is('deleted_at', null)`. **Documented for next Build 28.2 / 29 web+APK release** (kept untouched here to preserve published Build 28.1 `contentBundleSha256` immutability).
3. **Inspection Scope Boundary (Honest Disclosure):**
   - **Verified Live:** Auth settings (`/auth/v1/settings` via production `anon` key from `/api/config`), table/RPC existence & `anon` lockdown (`401 / 42501` vs `404 / PGRST205`) across all 21 repository-defined tables and key RPCs.
   - **Not Directly Readable Remotely (Requires Operator Run):** Exact live Postgres disk sizes, `pg_stat_user_indexes.idx_scan` counters, live row/orphan counts, Storage dashboard bucket policies, and Auth Redirect allowlist — because local `.env` `SUPABASE_SERVICE_ROLE_KEY` returned `401 Invalid API key` / `403 Invalid Compact JWS` against `liucmamlownxfshnaxtc`, `supabase` CLI is not installed, and Chrome remote debugging (`DevToolsActivePort`) was disabled. Run [prod_supabase_health_check.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_supabase_health_check.sql) in Supabase Dashboard SQL Editor to capture these live catalog metrics safely.

---

## 2. Schema, Tables, Constraints, Indexes & Live Presence Inventory

### 2A. Verified Active Production Schema (`liucmamlownxfshnaxtc`)

| Table / RPC | Live `anon` Probe Result | Key Constraints & Relationships | Defined Indexes | Audit Notes |
| :--- | :--- | :--- | :--- | :--- |
| `public.todos` | `401 / 42501` (Present, locked) | PK `(id TEXT)`, FK `user_id → auth.users(id) ON DELETE CASCADE` | `todos_pkey`, `idx_todos_created_at`, `idx_todos_user_id`, `idx_todos_user_created`, `idx_todos_user_completed`, `idx_todos_user_completed_at` | `idx_todos_created_at` is unscoped legacy (`supabase-schema.sql`); `idx_todos_user_id` is strict left-prefix duplicate |
| `public.todo_tombstones` | `401 / 42501` (Present, locked) | PK `(user_id, todo_id)`, FK `user_id → auth.users(id) ON DELETE CASCADE` | `todo_tombstones_pkey`, `idx_todo_tombstones_user_deleted_at` | Client `authenticated` is strictly `SELECT`-only; writes via `012` RPCs |
| `public.smart_routines` | `401 / 42501` (Present, locked) | PK `(id UUID)`, FK `user_id → auth.users(id) ON DELETE CASCADE`, Check `chk_smart_routines_recurrence`, `chk_smart_routines_date_range` | `smart_routines_pkey`, `idx_smart_routines_user_order`, `idx_smart_routines_user_active` (`WHERE deleted_at IS NULL`) | Partial index `idx_smart_routines_user_active` added in `010`; backend query now filters `deleted_at IS NULL` |
| `public.smart_routine_completions` | `401 / 42501` (Present, locked) | PK `(id UUID)`, FKs `user_id → auth.users(id)`, `routine_id → smart_routines(id) ON DELETE CASCADE`, Unique `uq_smart_completions_user_routine_date` | `idx_smart_completions_user_date`, `idx_smart_completions_user_date_status`, `idx_smart_completions_user_original_date` (`WHERE original_date IS NOT NULL`) | `idx_smart_completions_user_date` (`002`) is left-prefix duplicate of `idx_smart_completions_user_date_status` (`003`) |
| `public.smart_routine_reports` | `401 / 42501` (Present, locked) | PK `(id UUID)`, FK `user_id → auth.users(id) ON DELETE CASCADE`, Unique `uq_smart_reports_user_date (user_id, date)` | `idx_smart_reports_user_date`, `idx_smart_reports_user_streak` | `idx_smart_reports_user_date` overlaps `uq_smart_reports_user_date (user_id, date)` |
| `public.smart_routine_settings` | `401 / 42501` (Present, locked) | PK `(user_id UUID)`, FK `user_id → auth.users(id) ON DELETE CASCADE` | PK index only | Clean |
| `public.delete_todo_with_tombstone(TEXT)` | `401 / 42501` (Present, locked) | `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = pg_catalog, pg_temp` | — | Atomic delete + tombstone; `EXECUTE` restricted to `authenticated` |
| `public.clear_completed_todos_with_tombstones()` | `401 / 42501` (Present, locked) | `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = pg_catalog, pg_temp` | — | Atomic bulk delete + tombstones; `EXECUTE` restricted to `authenticated` |

### 2B. Confirmed Unapplied Migration Tables (`404 / PGRST205`)

All **10 support-ticket tables** (`007`/`009`) and **5 push-notification tables** (`008`) returned `HTTP 404 / PGRST205` (`Could not find the table ... in the schema cache`) on production `liucmamlownxfshnaxtc`, and **0 runtime references** exist in `server.js`, `storage/`, `services/`, or `public/app.js`:
- `007` / `009`: `support_tickets`, `support_ticket_messages`, `support_ticket_routing`, `support_quarantined_messages`, `support_ticket_events`, `support_security_incidents`, `support_email_outbox`, `inbound_webhook_events`, `support_ticket_idempotency`, `support_message_idempotency` (verified only via unit/CI tests).
- `008`: `user_device_tokens`, `notification_outbox`, `notifications`, `user_notification_inbox`, `notification_delivery_logs`.

---

## 3. Row-Level Security (RLS) & Function Privilege Audit

- **RLS Enforcement:** Every active table uses `ENABLE ROW LEVEL SECURITY` (`public.todos` also uses `FORCE ROW LEVEL SECURITY` per `001` & `011`, while `todo_tombstones` uses `NO FORCE` per `012` so `postgres`-owned `SECURITY DEFINER` RPCs atomically write tombstones without opening direct `INSERT`/`UPDATE`/`DELETE` grants to `authenticated`).
- **`PUBLIC` / `anon` Grants:** All active tables reject `anon` (`HTTP 401 / 42501`). `public.todo_tombstones` grants strictly `SELECT` to `authenticated`.
- **Policy Ownership & Symmetry:** `SELECT`, `INSERT`, `UPDATE` (`USING` + `WITH CHECK`), and `DELETE` policies on active tables all enforce `TO authenticated` and `auth.uid() = user_id`.
- **Triggers & `SECURITY DEFINER` Boundary:**
  - `fn_sync_smart_completion_status()` (`003`): trigger `BEFORE INSERT OR UPDATE ON smart_routine_completions`, `SET search_path = pg_catalog, pg_temp`, `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`.
  - `delete_todo_with_tombstone` & `clear_completed_todos_with_tombstones` (`012`): `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = pg_catalog, pg_temp`, `EXECUTE` granted solely to `authenticated`.
- **Optimization Opportunity (`initPlan`):** All policies currently evaluate bare `auth.uid() = user_id` per scanned row instead of `(SELECT auth.uid()) = user_id` (PostgreSQL single-eval `initPlan`). Addressed cleanly in **Category B Proposed Migration `013`**.

---

## 4. Supabase Authentication & Storage Audit

- **Live Auth Configuration (`GET /auth/v1/settings`, HTTP `200`):**
  - Enabled providers: **`email: true`**, **`google: true`**.
  - Disabled providers: `anonymous_users`, `apple`, `github`, `phone`, `saml_enabled`, `passkeys_enabled` (`false`).
  - Email Verification: **`mailer_autoconfirm: false`** (email confirmation required cleanly), `disable_signup: false`.
  - **PKCE & Mobile Auth Flow:** Audited [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) and [confirmed.html](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html); cross-context APK → browser confirmation and password updates (`signInWithPassword` current-password check → `updateUser`) are cleanly structured.
  - **Requires Dashboard Check:** Exact configured Redirect URLs list under **Authentication → URL Configuration** (`Site URL` and wildcard preview URLs) could not be read via anon `/auth/v1/settings` without a Chrome Dashboard session.
- **Storage Audit:**
  - Zero code references to `supabase.storage` exist anywhere in `server.js`, `storage/`, `services/`, or `public/app.js`. Taskly stores all tasks, routines, reports, and quick notes in PostgreSQL (`public.*`) rather than Supabase Storage buckets.
  - Live anon probes against common bucket names (`avatars`, `backups`, `attachments`, `support`, `taskly`) returned `200 []`; `/storage/v1/bucket` returned `403` with local `.env`. Bucket count and policies should be confirmed via section 7 of [prod_supabase_health_check.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_supabase_health_check.sql).

---

## 5. Migration & Schema Hygiene Review (`001`–`012`)

- **Duplicate Numeric Prefixes:** `scripts/` contains paired prefixes (`001_multi_user_isolation.sql` + `001_fix_authenticated_privileges.sql`; `002_import_historical_tasks.sql` + `002_smart_lists_schema.sql`; `004_daily_report_scheduler_schema.sql` + `004_streak_reset_and_carry_forward.sql`), plus separate `prod_010` / `prod_011` / `prod_012` variants locked to `liucmamlownxfshnaxtc` while `010`–`012` are locked to staging `dhuxdiqtxdogsmdbgpzd`.
- **Schema Drift Summary:** Migrations `001`–`006` and `010`–`012` (or converged equivalents) power production `liucmamlownxfshnaxtc`, while `007`/`008`/`009` exist only in repository SQL & CI Postgres tests.
- **Rollback Documentation Coverage:** Dedicated `001_rollback.sql`, `007_rollback.sql`, `PRODUCTION_MIGRATION_010_011_012_ROLLBACK_PLAN.md`, and inline rollbacks in `003`/`004`/`005`/`006`/`010`–`012`. Already-applied files were strictly preserved untouched.

---

## 6. Performance, Cost & Data Integrity Findings

### Code & Query Patterns
- **Fixed (`dailyReportScheduler.js`):** Replaced sequential day-by-day `smart_routine_completions` queries inside `while (cursor <= maxEndDate)` (up to 30 queries/user) with one single `.gte('date', startDate).lte('date', maxEndDate)` range fetch grouped in memory, and paginated user discovery across `.range(offset, offset + 999)` batches.
- **Fixed (`supabaseSmartListAdapter.js`):** Added `.is('deleted_at', null)` SQL filtering in `getRoutines()` (with automatic fallback for missing `deleted_at`) so queries utilize `idx_smart_routines_user_active` instead of pulling soft-deleted rows.
- **Fixed (`storage/taskStore.js`):** Added `.range(offset, offset + 999)` pagination loops in `getAllTasks()` and `getTombstones()` so accounts exceeding 1,000 tasks or tombstones do not silently truncate at PostgREST's default limit.
- **Deferred (Browser / Release-Locked `public/app.js`):**
  1. `fetchRoutines()` ([app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L16796)) omits `.is('deleted_at', null)`.
  2. `SmartListsManager.updateRoutine()` ([app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L16973-L16990)) discards direct Supabase `{ error }` results without falling back to `PATCH /api/smart-lists/routines/:id`.
  3. Recommended for inclusion in the next release build (`Build 28.2` or `Build 29`), because `public/app.js` is part of Build 28.1's `contentBundleSha256`.

### Data Integrity & Cost
- **Live Data Integrity Checks Ready:** Exact zero-PII `COUNT(*)` checks for orphan completions, stale `completed_at`, invalid dates, empty titles, and status/boolean mismatches are included in section 6 of [prod_supabase_health_check.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_supabase_health_check.sql).
- **Resource/Cost Optimizations:**
  - Eliminating daily scheduler N+1 queries and pulling fewer deleted/summary bytes reduces Postgres compute and egress without modifying Vercel cron (`0 0 * * *` on `/api/cron/daily-reports`), backups (`MAX_HISTORY_ENTRIES = 10`), or real-time correctness.
  - Taskly uses REST polling on auth/open/foreground rather than persistent Realtime WebSocket subscriptions, avoiding idle Realtime connection costs.
  - Client backup/retry queues rely on atomic `localStorage` queue + `todo_tombstones` verification rather than unindexed duplicate writes.

---

## 7. Security Findings

- **Credentials Hygiene:** Zero service-role keys, JWT secrets, or DB passwords appear in `public/`, `server.js`, `storage/`, `services/`, or Git-tracked files. Notice local `.env` / `.env.backup` hold stale/rotated keys that return `401`/`403` against `liucmamlownxfshnaxtc` (left untouched per policy).
- **SQL Injection:** All queries use parameterized `@supabase/supabase-js` builders and typed RPC arguments (`p_todo_id TEXT`).
- **Cron & CORS Security:** `/api/cron/daily-reports` uses `crypto.timingSafeEqual` against `CRON_SECRET`; CORS (`server.js`) strictly validates canonical production & team preview origins.

---

## 8. Action Categories (Implemented vs Proposed vs Approval-Gated)

### Category A — Safe Improvements (Implemented & Verified)
- [services/dailyReportScheduler.js](file:///Users/vimaljayganthan/Documents/ToDo/services/dailyReportScheduler.js): Single bounded date-range completion query per user + paginated account discovery.
- [storage/supabaseSmartListAdapter.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/supabaseSmartListAdapter.js): SQL `.is('deleted_at', null)` partial-index filter in `getRoutines()` with missing-column fallback.
- [storage/taskStore.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/taskStore.js): Safe 1,000-row `.range()` pagination loops in `getAllTasks()` and `getTombstones()`.
- [scripts/prod_supabase_health_check.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_supabase_health_check.sql): Read-only diagnostic SQL audit script for `liucmamlownxfshnaxtc`.
- [tests/supabase_cleanup_and_query_optimization.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/supabase_cleanup_and_query_optimization.test.js): Regression tests covering all Category A changes and SQL safety checks.

### Category B — Proposed Migration 013 (Review Only — NOT Executed)
- [scripts/prod_013_rls_initplan_and_index_optimization.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_013_rls_initplan_and_index_optimization.sql):
  - Updates `21` existing RLS policies across `todos`, `todo_tombstones`, `smart_routines`, `smart_routine_completions`, `smart_routine_reports`, and `smart_routine_settings` from bare `auth.uid()` to `(SELECT auth.uid())` (`initPlan` caching).
  - Drops 4 verified redundant/legacy indexes (`idx_todos_created_at`, `idx_todos_user_id`, `idx_smart_completions_user_date`, `idx_smart_reports_user_date`) strictly guarded by live covering index validity checks.
  - Includes project-ref transaction lock (`liucmamlownxfshnaxtc`) and full rollback SQL. **Awaits explicit owner approval after running `scripts/prod_supabase_health_check.sql`.**

### Category C — Destructive / Approval-Required (Deferred & Untouched)
- Refreshing local `.env` keys (Vercel production credentials unaffected).
- Deleting any historical tables, columns, rows, users, or Storage buckets/objects.
- Modifying Supabase Auth Redirect URLs or provider toggles in the Supabase Dashboard.
- Removing unapplied repository SQL files (`007`, `008`, `009`, which remain CI-tested by `tests/support_ticket_security_hardening.test.js`).

---

## 9. Verification Results

- `node --test tests/supabase_cleanup_and_query_optimization.test.js`: **4 passed, 0 failed** (batched scheduler query, >1,000-row pagination, `deleted_at IS NULL` partial-index pushdown, SQL read-only/safety guard checks).
- `npm test`: **1,502 passed, 0 failed, 10 skipped** (`DATABASE_URL` Postgres 16 suite skipped locally without local daemon credentials).
- `npm run test:release-artifacts`: **6 passed, 0 failed** (confirms Build `28.1` `taskly-v2.12.1.apk`, preserved Build `28` `taskly-v2.12.0.apk`, Build `27`, `25`, `24`, and `AAB` remain intact).
- `./android/gradlew -p android :app:testDebugUnitTest --offline --rerun-tasks`: Completed with `BUILD SUCCESSFUL` cleanly after code updates.
- **Live End-to-End Parity:** Build `28.1` (`2.12.1` / `281`), canonical Vercel deployment `https://taskly-todo-app-4z1c.vercel.app`, and all production Supabase user records/policies remain completely intact.
