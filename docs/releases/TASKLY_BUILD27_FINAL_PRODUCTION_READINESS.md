# Taskly Build 27 (`v2.11.0`, `versionCode 270`) — Final Production Readiness Audit

**Audit Timestamp:** `2026-12-04`
**Target Production Project:** `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`)
**Release Candidate:** Android `v2.11.0` (`versionCode: 270`, Build 27, Stage A)
**Published Baseline Preserved:** `v2.10.0` (`versionCode: 250`, Build 25)
**Audit Boundaries:** Read-only assessment. Zero production SQL executed, zero DDL/DML/ACL/credential changes, zero deployments, zero Stage B promotion, zero branch merges.

---

## 1. Verified Facts & Evidence

### A. Confirmed Production Database Evidence (`liucmamlownxfshnaxtc`)
- **Project Identity:** Verified target ref `liucmamlownxfshnaxtc` (`https://liucmamlownxfshnaxtc.supabase.co`) via live `GET https://taskly-todo-app-4z1c.vercel.app/api/config` (`200`) and owner-confirmed Step 0.
- **Migration `010` Columns:** All **10** checked columns **PRESENT** (owner-verified Step 0: `smart_routines.{start_date, end_date, recurrence, deleted_at}`, `smart_routine_reports.{is_reconciled, routines_snapshot, status_badge, closing_statement}`, `smart_routine_settings.{deleted_report_dates, timezone}`).
- **Migration `011` Column:** `public.todos.completed_at` **MISSING** (owner-verified Step 0 + read-only REST probe `GET /rest/v1/todos?select=id,completed_at&limit=0` → HTTP `400 / 42703: column todos.completed_at does not exist`).
- **Role Check:** Role `postgres` confirmed **`rolbypassrls = true`**, **`rolsuper = false`** (owner-verified Step 0).
- **Migration `012` Table Probe:** `public.todo_tombstones` **MISSING** (read-only REST probe `GET /rest/v1/todo_tombstones?select=todo_id,deleted_at&limit=0` → HTTP `404 / PGRST205: Could not find the table 'public.todo_tombstones' in the schema cache`).

### B. Engineering, CI & Binary Verification Evidence
- **Linux CI (`ci/build-27-validation` @ `42c0b3798e1c8306ac73c79f60326abb745b8a6b`):**
  - Run URL: https://github.com/vimaljayganthan/taskly-todo-app/actions/runs/47347430897 (`completed` / **`success`**)
  - `npm test` with `PostgreSQL 16.16`: **`1,446/1,446` passed, `0` failed, `0` skipped** (including all 10 live Migration `009` cluster tests).
  - `npm run test:release-artifacts` (`APKSIGNER_BIN` 36.0.0): **`3/3` passed**.
  - Android `:app:testDebugUnitTest`: **`13/13` passed** (`ExampleUnitTest`: `1`, `ApkUpdaterValidatorTest`: `12`).
  - `docker build -t taskly-app:test .`: **passed**.
- **Stage A Build 27 APK ([android/app/build/outputs/apk/release/app-release.apk](../../android/app/build/outputs/apk/release/app-release.apk)):**
  - `com.taskly.app`, `versionName "2.11.0"`, `versionCode 270`, `minSdkVersion 24`, `targetSdkVersion 36`, `19,260,774` bytes (`18.4 MB`).
  - **APK SHA-256:** `81fe5c4b6f7692c636888f961db84999a3ce8e73e10aea24343ba46cfe449ebb`.
  - **Signer Cert SHA-256:** `d136700bcfb28528ff3b8356604b3f068ca62ff780ea2224e1dc7ecd7a3f4fce`.
  - Capacitor Android & iOS web bundles match `public/`; Stage A [releases/draft-release.json](../../releases/draft-release.json) and [releases/v2110_notes.txt](../../releases/v2110_notes.txt) prepared cleanly; Build 1–25 baseline untouched.

---

## 2. Migration Status (`PRESENT` / `MISSING` / `UNVERIFIED`)

*(Consolidated single-query catalog audit for remaining unknowns prepared in [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql); live Supabase Dashboard SQL Editor execution was **unavailable** in this session because Chrome DevTools remote debugging could not connect — `DevToolsActivePort` `ENOENT` — so unqueried items remain `UNVERIFIED` below rather than fabricated.)*

| Migration / Category | Exact Objects / Checks | Status | Evidence Basis |
| :--- | :--- | :--- | :--- |
| **Migration `010` — Target Columns** | All 10 columns on `smart_routines`, `smart_routine_reports`, `smart_routine_settings` | **PRESENT** | Owner Step 0 verified |
| **Migration `010` — Predecessors, Constraints, Indexes, RLS, ACLs, Policies** | `003`–`005` columns, `chk_smart_routines_recurrence`, `chk_smart_routines_date_range`, `uq_smart_completions_user_routine_date`, `idx_smart_routines_user_active`, `idx_smart_completions_user_routine_date`, `relrowsecurity=true`/`relforcerowsecurity=false`, 4-table ACLs (`MAINTAIN` check), 16 policies | **UNVERIFIED** | Dashboard SQL execution unavailable (`anon` REST `401/42501` proves isolation only, not DDL/policy state) |
| **Migration `011` — Target Column** | `public.todos.completed_at` | **MISSING** | Owner Step 0 verified + REST `400/42703` |
| **Migration `011` — Prereqs, RLS & Index** | `todos.{user_id, completed, created_at, updated_at}`, `todos` `ENABLE + FORCE RLS`, `idx_todos_user_completed_at` | **UNVERIFIED** *(index presumed MISSING alongside missing column)* | Dashboard SQL execution unavailable |
| **Migration `012` — Table & Columns** | `public.todo_tombstones` (`user_id`, `todo_id`, `deleted_at`) | **MISSING** | REST `404/PGRST205` (`Could not find the table 'public.todo_tombstones'`) |
| **Migration `012` — PK, FK, Index, RLS, Policies, Both RPCs & ACLs** | Composite PK `(user_id, todo_id)`, FK `auth.users(id) ON DELETE CASCADE`, `idx_todo_tombstones_user_deleted_at`, `ENABLE`/`NO FORCE RLS`, `SELECT`-only policy, `public.delete_todo_with_tombstone(text)`, `public.clear_completed_todos_with_tombstones()`, `postgres` ownership + `authenticated`-only EXECUTE ACLs | **UNVERIFIED** *(presumed MISSING alongside absent `todo_tombstones`)* | Dashboard SQL execution unavailable (`postgres` role `rolbypassrls=true, rolsuper=false` already **PRESENT** per Step 0) |

---

## 3. Backup & PITR Status (`liucmamlownxfshnaxtc`)

- **Latest Backup Timestamp:** **`UNVERIFIED`**
- **PITR Enabled / Disabled:** **`UNVERIFIED`**
- **Recovery Window:** **`UNVERIFIED`**
- **Plan Restrictions / Warnings:** **`UNVERIFIED`**
- **Reason:** Live Supabase Dashboard inspection (`https://supabase.com/dashboard/project/liucmamlownxfshnaxtc/database/backups`) could not be executed in this environment (`chrome_devtools` could not connect: `ENOENT: .../Google/Chrome/DevToolsActivePort`). Backup/PITR state must be visually verified and recorded by the owner before executing any DDL.

---

## 4. Application Compatibility & Rollout Risk Assessment

### Platform Compatibility Overview
| Platform | Version / Build | Manifest / Updater Behavior | OAuth Callback | Compatibility Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Android** | `2.11.0` / `270` (`Build 27`) | `isApkUpdaterEnabled() === true`; treats Build 25 remote manifest as `up_to_date` until Stage B promotion; zero downgrade prompt | `com.taskly.app://auth/callback` via Android intent filter | Compatible; **requires `011` + `012` on DB for full cross-device guarantees** |
| **PWA / Web** | `2.10.0` / `250` (`Build 25`) | Reads `webVersion` (`2.10.0`); `taskly-pwa-v2.10.0` SW; APK updater disabled; tolerant of additive `010`–`012` schema changes | Canonical `https://taskly-todo-app-4z1c.vercel.app` / preview origin | Safe across DB migrations; **`v2.10.0` web deletes do not emit `todo_tombstones` until web deployment updates** |
| **iOS** | `2.4.0` / `160` | APK updater disabled (`isIosNative()`); synced web assets in `ios/App/App/public`; `project.pbxproj` test lock preserved | `com.taskly.app://auth/callback` via `Info.plist` + `AppDelegate.swift` + `CapacitorBrowser` | Compatible; no native iOS changes required |

### Can Build 27 Be Released Before Applying Migrations `011` & `012`?
**NO — NOT RECOMMENDED.** While [storage/taskStore.js](../../storage/taskStore.js), [storage/supabaseSmartListAdapter.js](../../storage/supabaseSmartListAdapter.js), [public/app.js](../../public/app.js), and [server.js](../../server.js) contain defensive fallbacks so the app does **not crash** when `011` or `012` are absent, **graceful fallback does NOT make pre-migration Build 27 release safe**:

1. **Data Consistency Risk — Loss of Explicit `completed_at` History (`011` Missing):**
   `SupabaseStorageAdapter.createTask`/`updateTask` and `public/app.js` strip `completed_at` whenever Supabase returns missing-column errors (`42703`/`PGRST204`), persisting `completedAt` only in per-device `localStorage`. Any task completed before `011` is applied loses its exact completion timestamp across devices/reinstalls (backfill later only reconstructs an estimate via `COALESCE(updated_at, created_at, NOW())`).
2. **Synchronization Risk — Cross-Device Deleted Todo Resurrection (`012` Missing):**
   Without `public.todo_tombstones` and `delete_todo_with_tombstone(text)`, `_isServerTombstonedSupabase` / `isTombstoned` return `false` and `GET /api/todos/tombstones` returns `[]`. An offline Device B editing/flushing a todo deleted on Device A will **not** receive HTTP `410 TODO_DELETED` and can **resurrect** the deleted record on sync.
3. **Unverified `010` Constraint/Index/ACL Risk:**
   Although `010`'s 10 columns are `PRESENT`, unverified `chk_smart_routines_*` checks, `idx_smart_routines_user_active`, `idx_smart_completions_user_routine_date` cleanup, or unexpected `authenticated` grants (like `MAINTAIN`) could affect query performance or cause a blind `prod_010` run to abort safely on post-checks.
4. **Mixed-Client PWA Nuance Even After `012`:**
   After `012` is applied in Postgres, Build 27 Android and backend `SupabaseStorageAdapter` calls use atomic `delete_todo_with_tombstone` RPCs, whereas **existing un-updated PWA `v2.10.0` browsers** still issue plain `.from('todos').delete()` directly to Supabase REST until the web app on Vercel is also updated alongside Stage B / web rollout.

---

## 5. Exact Blockers to Public Release

1. **Consolidated Remaining Read-Only SQL Audit Not Yet Run:** [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql) must run in `liucmamlownxfshnaxtc` SQL Editor to resolve the remaining `UNVERIFIED` checks (`010` constraints/indexes/ACLs/policies, `011` `todos` `FORCE RLS` & prereqs, `012` pre-check cleanliness).
2. **Backup & PITR State Unverified:** Production Database → Backups (latest timestamp, PITR status, recovery window, plan restrictions) must be verified and a snapshot/dump taken before any DDL.
3. **Missing Production Migrations:** Migration **`011`** ([scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql)) and Migration **`012`** ([scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql)) are missing in `liucmamlownxfshnaxtc` (and conditional Migration `010` must be confirmed clean or applied if constraints/indexes are missing).
4. **Physical-Device Verification Pending:** None of the 8 hardware checks in [BUILD_27_FINAL_RELEASE_READINESS.md](BUILD_27_FINAL_RELEASE_READINESS.md#5-physical-device-manual-test-report) have been executed on real Android/Web devices.
5. **Git Branch Merge & Stage B Promotion Pending:** Build 27 changes sit on `ci/build-27-validation` (`42c0b37`) rather than `main`, and Stage A ([releases/draft-release.json](../../releases/draft-release.json)) awaits owner approval for Stage B publication & PWA/Vercel deployment alignment.

---

## 6. Recommended Minimum Safe Release Sequence

1. **Owner Read-Only SQL + Backup Check (`liucmamlownxfshnaxtc`):**
   - Inspect Database → Backups (record latest timestamp, PITR state, recovery window, plan limits) and capture pre-migration backup.
   - Run [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql) in `liucmamlownxfshnaxtc` SQL Editor (single `UNION ALL` table) and save output.
2. **Owner-Authorized Production Migrations (Sequential `BEGIN ... COMMIT` Runs):**
   - *(Conditional, only if Step 1 reveals missing `010` constraints, index, or ACL/policy parity):* Run [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql). *(Note: if Step 1 reveals `MAINTAIN` on Smart Lists tables for `authenticated`, strip/revoke `MAINTAIN` or add `REVOKE ALL` review before running `prod_010`, as `prod_010` Section 6.2 rejects non-CRUD grants on `authenticated`.)*
   - Run [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql).
   - Run [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql).
   - Re-run [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql) to verify `PRESENT` across all `010`–`012` checks.
3. **Physical-Device Sideload Validation:**
   - Install signed Stage A [app-release.apk](../../android/app/build/outputs/apk/release/app-release.apk) on physical Android hardware and verify all 8 manual checks against production `liucmamlownxfshnaxtc` post-migration.
4. **Code Merge, Production Web Deploy & Stage B Publication:**
   - Merge PR to `main` (preserving CI pass on `main`).
   - Deploy updated web/PWA backend & frontend to Vercel (`taskly-todo-app-4z1c.vercel.app`) so browser clients also write `todo_tombstones` via `delete_todo_with_tombstone` and enforce `410 TODO_DELETED`.
   - Execute Stage B promotion (`releases/taskly-v2.11.0.apk`, `release-manager.js publish --confirm-owner-approval`, `sync-catalog`, `npm run test:release-artifacts && npm test`, `gh release create v2.11.0-b27`).

---

## 7. Explicit Separation of Required Owner Approvals

Each gate below requires **separate, explicit owner authorization** — none should be bundled or auto-executed:

1. **Approval Gate 1 — Production Backup & Read-Only Audit:** Authorize checking Database → Backups, taking a pre-migration snapshot/dump, and running [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql) on `liucmamlownxfshnaxtc`.
2. **Approval Gate 2 — Production Database DDL/Backfill Execution:** Explicitly authorize running `prod_010` (if needed), `prod_011` (`ALTER TABLE todos ADD COLUMN completed_at` + estimate backfill + index), and `prod_012` (`todo_tombstones` + 2 `SECURITY DEFINER` RPCs) on `liucmamlownxfshnaxtc`.
3. **Approval Gate 3 — Repository Merge & Vercel Production Web Deployment:** Authorize merging Build 27 changes to `main` and deploying updated backend/frontend (`server.js`, `storage/taskStore.js`, `public/`) to production Vercel.
4. **Approval Gate 4 — Stage B Public APK Publication:** Authorize `node scripts/release-manager.js publish --confirm-owner-approval`, manifest updates, and public GitHub Release upload (`v2.11.0-b27`).

---

## Final Release-Readiness Decision

**Recommendation: `NOT READY FOR IMMEDIATE PUBLIC RELEASE` — Hold Stage A Build 27 until Gates 1–2 (Backup + Remaining SQL Audit + Migrations `011` & `012`) and Physical-Device Smoke Checks complete.**
*(Build 27 engineering/CI/signing readiness is complete; the single consolidated remaining SQL audit query [scripts/prod_remaining_read_only_audit.sql](../../scripts/prod_remaining_read_only_audit.sql) is ready for immediate execution in `liucmamlownxfshnaxtc`.)*
