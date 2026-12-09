# Taskly Build 27 (`v2.11.0`, `versionCode 270`) — Final Release Readiness Report

**Report Timestamp:** `2026-12-04`
**Candidate Version:** `v2.11.0` (`versionCode: 270`, `Build 27`) — Stage A Private Draft
**Published Baseline:** `v2.10.0` (`versionCode: 250`, `Build 25`)
**Verdict:** **`NOT READY`** *(for immediate public production release until production Supabase migrations, physical-device checks, and explicit Stage B owner approval are completed)*

---

## 1. Completed Blockers & Verified Evidence

1. **Linux CI Pipeline & 10 Live PostgreSQL 16 Integration Tests (RESOLVED)**
   - **Fix Applied:** Added `/usr/lib/postgresql/16/bin` lookup to [tests/support_ticket_security_hardening.test.js](../../tests/support_ticket_security_hardening.test.js), fixed CI checkout handling when gitignored `.env.staging` is absent in [tests/staging_env_isolation.test.js](../../tests/staging_env_isolation.test.js), and configured [.github/workflows/ci.yml](../../.github/workflows/ci.yml) on dedicated branch `ci/build-27-validation` (`main` untouched).
   - **CI Run Result (All Steps Green):**
     - `npm test` (with `postgresql-16` live cluster): **`1,446` tests, `352` suites, `1,446` passed, `0` failed, `0` skipped** (including `PostgreSQL 16 local test cluster is running and migrations 007 + 009 applied cleanly` and all 10 live security/XSS/RPC tests).
     - `npm run test:release-artifacts` (with `APKSIGNER_BIN=/usr/local/lib/android/sdk/build-tools/36.0.0/apksigner`): **`3` passed, `0` failed, `0` skipped**.
     - Android Gradle `:app:testDebugUnitTest`: **`13` passed, `0` failed, `0` skipped** (`ExampleUnitTest`: `1`, `ApkUpdaterValidatorTest`: `12`).
     - Docker container image verification (`docker build -t taskly-app:test .`): **Succeeded**.

2. **Production SQL Scripts & Diagnostic Prepared Safely (RESOLVED — DRY PREPARATION ONLY)**
   - Preserved staging-locked scripts (`scripts/010_smart_lists_adapter_columns.sql`, `scripts/011_todo_backup_completed_at.sql`, `scripts/012_todo_tombstones.sql`) strictly pinned to `dhuxdiqtxdogsmdbgpzd` with production-ref rejection intact.
   - Created production-authorized scripts strictly locked to `liucmamlownxfshnaxtc` (rejecting staging refs `dhuxdiqtxdogsmdbgpzd` and `mbmqybxwibvqzomssopw`, preserving all schema/PK/FK/RLS/index/ownership/ACL checks):
     - [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) (strictly read-only diagnostic)
     - [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql)
     - [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql)
     - [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql)
   - Verified guard separation & read-only invariants via [tests/prod_migration_readiness.test.js](../../tests/prod_migration_readiness.test.js) (**`3/3` pass** locally and in Linux CI).

3. **Capacitor Asset Parity, Signed Stage A APK, & Release Integrity (VERIFIED)**
   - Web assets in `public/` match `android/app/src/main/assets/public/` and `ios/App/App/public/`.
   - **Signed Stage A APK:** `android/app/build/outputs/apk/release/app-release.apk`
     - **Package / Version:** `com.taskly.app`, `versionName "2.11.0"`, `versionCode 270`, `minSdkVersion 24`, `targetSdkVersion 36`
     - **File Size:** `19,260,774` bytes (`18.4 MB`)
     - **APK SHA-256:** `81fe5c4b6f7692c636888f961db84999a3ce8e73e10aea24343ba46cfe449ebb`
     - **Signing Cert SHA-256 (`apksigner verify --print-certs`):** `d136700bcfb28528ff3b8356604b3f068ca62ff780ea2224e1dc7ecd7a3f4fce`
   - **Stage A Draft & Notes:** [releases/draft-release.json](../../releases/draft-release.json) & [releases/v2110_notes.txt](../../releases/v2110_notes.txt). Published Builds 1–25 history (`releases/version-manifest.json`, `public/version-manifest.json`, `public/release-history.json`, `releases/taskly-v2.9.0.apk`, `releases/taskly-v2.10.0.apk`, `releases/taskly-v2.10.0.aab`) untouched.
   - **Cross-Platform Version Compatibility Confirmed:** Android `2.11.0/270`, PWA `2.10.0/250`, and iOS `2.4.0/160` remain fully compatible with OAuth callbacks (`com.taskly.app://auth/callback` for native; canonical HTTPS/preview origins for web/PWA), `TasklyUpdateManager`, and all platform tests.

---

## 2. Remaining Blockers Before Public Release

1. **Production Supabase Migrations (`liucmamlownxfshnaxtc`) Not Yet Applied:** Live read-only schema probes confirmed Migration `011` (`todos.completed_at`) and Migration `012` (`public.todo_tombstones` + RPCs) are missing in production, and Migration `010` column presence requires read-only SQL Editor verification.
2. **Physical-Device Test Execution Pending:** Zero physical Android/iOS/PWA manual tests have been executed by a human operator against Build 27.
3. **Owner Promotion Approval & Branch Merge Pending:** Build 27 code lives on `ci/build-27-validation` locally/on CI and Stage A `releases/draft-release.json` has not been merged to `main` or promoted to Stage B (`release-manager.js publish --confirm-owner-approval`).

---

## 3. Linux CI Evidence

- **CI Branch:** `ci/build-27-validation` (without modifying or pushing `main`)
- **Verified Commit SHA:** `42c0b3798e1c8306ac73c79f60326abb745b8a6b`
- **Workflow Run URL:** https://github.com/vimaljayganthan/taskly-todo-app/actions/runs/47347430897
- **Status / Conclusion:** `completed` / **`success`**
  - PostgreSQL 16.16 live cluster + `npm test`: `1446/1446` passed (`0` failed, `0` skipped)
  - `npm run test:release-artifacts`: `3/3` passed (`0` skipped)
  - `./android/gradlew -p android :app:testDebugUnitTest`: `13/13` passed (`0` skipped)
  - `docker build -t taskly-app:test .`: passed

---

## 4. Production Migration Status & Deployment / Rollback Plan

### Live Read-Only Production Schema Evidence (`liucmamlownxfshnaxtc.supabase.co`)
Probed via live production `https://taskly-todo-app-4z1c.vercel.app/api/config` (`anon` key, `limit=0`, zero rows read/mutated):

| Migration | Status on `liucmamlownxfshnaxtc` | Observed Evidence | Requires DB Action Before Cross-Device Full Release? |
| :--- | :--- | :--- | :--- |
| **010** (`010_smart_lists_adapter_columns.sql`) | **UNVERIFIED VIA ANON** | `401 (42501: permission denied)` on `smart_routines`/`smart_routine_reports`/`smart_routine_settings` (RLS/revoked `anon`); requires SQL Editor read-only check | Inspect first via `scripts/prod_010_011_012_read_only_check.sql`; apply `scripts/prod_010_smart_lists_adapter_columns.sql` if any `010` columns are absent |
| **011** (`todos.completed_at`) | **NOT APPLIED** | `400 (42703: column todos.completed_at does not exist)` | **Yes** (app degrades via fallback without crashing, but DB `completed_at` persistence requires `scripts/prod_011_todo_backup_completed_at.sql`) |
| **012** (`todo_tombstones` + RPCs) | **NOT APPLIED** | `404 (PGRST205: Could not find the table 'public.todo_tombstones' in the schema cache)` | **Yes** (app degrades locally via fallback, but cross-device server `410 TODO_DELETED` protection requires `scripts/prod_012_todo_tombstones.sql`) |

> [!CAUTION]
> Never run `scripts/010_smart_lists_adapter_columns.sql`, `scripts/011_todo_backup_completed_at.sql`, or `scripts/012_todo_tombstones.sql` against production (`liucmamlownxfshnaxtc`). Those files intentionally abort on production ref `liucmamlownxfshnaxtc`. Only use the dedicated `scripts/prod_*` files after owner review and backup.

### Production SQL Deployment Plan (Execute Only With Owner Approval)
1. **Backup:** Create a manual backup/snapshot in Supabase Dashboard for project `liucmamlownxfshnaxtc`.
2. **Read-Only Audit:** Run [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) in Supabase Dashboard → `liucmamlownxfshnaxtc` → SQL Editor and record missing `010` columns alongside `011` and `012`.
3. **Apply Missing Migrations in Order:**
   - If any `010` columns/constraints are missing: run [scripts/prod_010_smart_lists_adapter_columns.sql](../../scripts/prod_010_smart_lists_adapter_columns.sql).
   - Run [scripts/prod_011_todo_backup_completed_at.sql](../../scripts/prod_011_todo_backup_completed_at.sql).
   - Run [scripts/prod_012_todo_tombstones.sql](../../scripts/prod_012_todo_tombstones.sql).
4. **Post-Apply Verification:** Re-run [scripts/prod_010_011_012_read_only_check.sql](../../scripts/prod_010_011_012_read_only_check.sql) to confirm all `010`, `011`, and `012` checks report `PRESENT` with expected RLS/ACL/RPC ownership.

### Rollback SQL Plan (Emergency Only)
*(Note: Rolling back `011` removes the `completed_at` column values; snapshot backup is primary recovery.)*
- **Rollback 012:**
  ```sql
  BEGIN;
  DROP FUNCTION IF EXISTS public.clear_completed_todos_with_tombstones();
  DROP FUNCTION IF EXISTS public.delete_todo_with_tombstone(TEXT);
  DROP TABLE IF EXISTS public.todo_tombstones;
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```
- **Rollback 011:**
  ```sql
  BEGIN;
  DROP INDEX IF EXISTS idx_todos_user_completed_at;
  ALTER TABLE public.todos DROP COLUMN IF EXISTS completed_at;
  NOTIFY pgrst, 'reload schema';
  COMMIT;
  ```
- **Rollback 010:** Refer to transaction rollback block in `scripts/prod_010_smart_lists_adapter_columns.sql`.

---

## 5. Physical-Device Manual Test Report

| # | Test Scenario | Requires Prod Migrations Applied First? | Automated Test Status | Physical-Device Result | Notes / Pass Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Android Google OAuth & deep-link callback (`com.taskly.app://auth/callback`) | No | **PASS** (JS/Manifest checks) | **NOT EXECUTED** | Verify Custom Tab opens Google OAuth, returns via `com.taskly.app://auth/callback`, exchanges PKCE code once, dismisses auth gate. |
| 2 | Todo creation, editing, deletion & cross-device sync | **Partial (Requires Migration `012` for cross-device tombstones)** | **PASS** (API + mocked sync tests) | **NOT EXECUTED** | Device A create/edit/delete syncs to Device B; deleted todo stays deleted after Device B offline edit + reconnect (`410 TODO_DELETED`). |
| 3 | Offline operation & recovery (create/edit/delete -> close -> reconnect/sign-in) | **Yes (Migration `012` recommended)** | **PASS** (`TasklyTodoBackups` offline queue tests) | **NOT EXECUTED** | Airplane mode edits queue cleanly, survive cold restart, flush once on reconnect/logout without duplicates or resurrection. |
| 4 | Todo Backup & History + Clear Completed from Home | **Partial (Requires Migration `011` for DB `completed_at`)** | **PASS** (DOM/state/storage tests) | **NOT EXECUTED** | `Clear Completed from Home` clears Home cards smoothly while retaining records + `completedAt` in `Progress → Todo Backup & History` (`All`/`Active`/`In Progress`/`Overdue`/`Completed`). |
| 5 | Smart routine carry-forward & next-day independence | **Recommended (`010` verified/applied)** | **PASS** (adapter & carry-forward tests) | **NOT EXECUTED** | Incomplete routine carry-forward updates tomorrow's list immediately and survives restart; `No, finish today's list` leaves tomorrow unmodified. |
| 6 | Theme-based notification sounds (`Cat Meow` / `Calm Melody`) & snooze | No | **PASS** (channel/reschedule tests) | **NOT EXECUTED** | Read-only banner reflects Pet (`Cat Meow`) vs Standard (`Calm Melody`); snoozed reminder preserves fire time and picks up new theme channel sound on theme change. |
| 7 | Android APK updater (`Profile → App Version`) | No *(Stage B required for upgrade prompt test from older APK)* | **PASS** (`12/12` JUnit + JS updater tests) | **NOT EXECUTED** | Build 27 (`v2.11.0`) reports `Installed Version: v2.11.0 (Build 27)`, `Latest Approved: v2.10.0 (Build 25)`, `"You're up to date"`, zero raw Markdown in What's New. |
| 8 | PWA service-worker update (`https://taskly-todo-app-4z1c.vercel.app`) | No *(Requires Vercel deployment)* | **PASS** (`pwa.test.js` & `web_version_sync_and_auto_update.test.js`) | **NOT EXECUTED** | Reloading deployed PWA fetches `/sw.js` & `/version-manifest.json` with `no-cache` and activates new UI cleanly. |

---

## 6. Exact Next Actions (In Required Order)

1. **Merge / Review `ci/build-27-validation` → `main`:** Review diff cleanly and merge/cherry-pick via PR so CI runs green on `main` as well (`releases/draft-release.json`, `.env*`, and `.apk` files stay excluded).
2. **Audit & Migrate Production Supabase (`liucmamlownxfshnaxtc`):** Backup DB → run `scripts/prod_010_011_012_read_only_check.sql` → execute `prod_010` (if needed), `prod_011`, and `prod_012` → re-verify read-only check.
3. **Run Physical-Device Manual Checklist:** Sideload `android/app/build/outputs/apk/release/app-release.apk` (`SHA-256: 81fe5c4b...`) on Android + test Web PWA, completing all 8 manual checks above.
4. **Stage B Public Release Promotion (Only After Explicit Owner Approval):**
   ```bash
   cp android/app/build/outputs/apk/release/app-release.apk releases/taskly-v2.11.0.apk
   node scripts/release-manager.js publish --confirm-owner-approval
   node scripts/release-manager.js sync-catalog
   npm run test:release-artifacts && npm test
   gh release create v2.11.0-b27 releases/taskly-v2.11.0.apk --title "Taskly v2.11.0 — Build 27" --notes-file releases/v2110_notes.txt
   ```

---

## 7. Final Verdict

**`NOT READY`** *(for public production release until production Supabase Migrations `011` & `012` + `010` check, physical-device manual validation, and Stage B owner confirmation are completed).*
*(Stage A APK build, Capacitor sync, production SQL preparation, and full Linux CI `42c0b37` verification are complete and passing.)*
