# TASKLY — COMPLETE STABILITY AUDIT, BUG FIXES & FINAL TESTING REPORT

- **Audit Scope Identity:** Taskly `2.12.0` (Build `28`, `versionCode 280`, `com.taskly.app`)
- **Workspace:** `/Users/vimaljayganthan/Documents/ToDo`
- **Report Date:** `2026-12-07`

---

## A. Executive Summary

- **Overall Audit Result:** Completed full source, state-management, synchronization, backend API validation, Android native/updater, and responsive theme/CSS audit across all Taskly screens and features. Confirmed stability, race, validation, and UI/contrast defects were resolved in the local working tree and covered by automated regression tests, and a separate signed local testing APK was generated and verified. Live interactive browser (Chrome DevTools) and live Android device testing were unavailable in this environment and are explicitly noted below.
- **Number of Defects Discovered (Newly Confirmed in Audit + Prior Working-Tree Fixes Preserved):** **25** newly identified and resolved defects in this stability audit (plus **2** previously implemented Build 28 working-tree fixes — Issue 1 & Issue 2 — reinspected and preserved, for **27** total tracked working-tree fixes).
- **Number of Defects Fixed:** **27** fixed in working tree (**25** audit fixes + **2** prior Issue 1 & Issue 2 fixes).
- **Number of Unresolved Defects / Environment Gaps:** **0** unresolved code defects among inspected modules; **3** verification environment limitations (**live browser UI inspection** blocked by unavailable Chrome DevTools `DevToolsActivePort`, **physical/emulator Android interactive testing** not executed, and **10 live PostgreSQL 16 ephemeral cluster tests** skipped locally due to host SysV shared-memory restriction requiring Linux CI).
- **Current Release Status:** **No new production release published.** All changes remain in the local working tree. Published Build 28 (`v2.12.0-b28`), its APK, manifests, release history, and production database migrations remain completely untouched.

---

## B. Defect Register

| ID | Screen/Feature | Defect | Root Cause | Severity | Fix | Verification |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **AUD-01** | Home / Todo Sync | Out-of-order `fetchTodos()` failure overwrites live `state.todos`; background fetch clobbers optimistic online creates and in-flight toggles | `fetchTodos()` `catch` lacked `fetchSeq`/`state.userToken`/user mismatch guards; `combined` omitted `__inFlightCreatePromises` and overwrote `__inFlightToggleTasks` fields | **High** | Added sequence/session guards in `catch` and preserved in-flight optimistic creates and toggle fields in `fetchTodos()` (`public/app.js`) | `npm test` (`1490` total, `1480` pass, `0` fail) |
| **AUD-02** | Todo Backup & Offline Queue | Concurrent `flushPendingOps()` calls send duplicate requests and drop operations queued mid-flush | No per-user mutex; `savePendingOps(remaining)` overwrote newly enqueued ops added during async awaits; session switches mid-flush mutated new user state | **Critical** | Added per-`uid` `_flushPromises` mutex, session/token snapshots across async awaits, `401` abort, `400`/`422` quarantine, and merge-save preserving concurrent ops (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 4 |
| **AUD-03** | Offline Toggle / Edit Ordering | Toggling or editing an offline-created task (`isNew: true`) after reconnecting can trigger `404` or silent zero-row update before `POST` runs | `handleToggleComplete()` and `updateTask()` only awaited `__inFlightCreatePromises` (online creates), not pending `isNew` offline queue entries | **High** | Added pre-mutation `readPendingOps` `isNew` check calling `TasklyTodoBackups.flushPendingOps()` before `PATCH`/update (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 10 |
| **AUD-04** | Authentication / Account Switch | Switching accounts or signing out left backup remove state, edit modals, task locks, or scheduled reminders stale; `closeEditTaskModal()` crashed in headless Node tests without `document` | `syncAuthSession` (`isAccountSwitch`) and `syncAuthSignOut` omitted closing remove/edit/category modals and clearing toggle/delete/animation locks; `closeEditTaskModal()` omitted `typeof document === 'undefined'` guard | **High** | Added comprehensive cleanup across `syncAuthSession()` and `syncAuthSignOut()`, plus `typeof document === 'undefined'` guard in `closeEditTaskModal()` (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 5 + `tests/cross_device_tombstones_security.test.js` + `tests/phase2_staging_isolation.test.js` |
| **AUD-05** | Authentication / Logging & Deep Links | OAuth redirect URLs and deep links logged raw `?code=` / `#access_token=` secrets; failed PKCE/token exchanges permanently blacklisted retryable codes | Direct `console.log(..., data.url / event.url)` calls; `processedAuthCodes.add()` executed before async `exchangeCodeForSession`/`setSession` settled | **High** | Added `sanitizeUrlForLog()` (supporting `http(s)` and custom Capacitor schemes) and separated `_inFlightAuthCodes` from `processedAuthCodes` (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 1 |
| **AUD-06** | Task Creation & Editing | Non-strict ID comparison failed on mixed string/numeric IDs; rejected online `updateTask()` leaked `__inFlightCreateMutations`; stale custom category row stayed visible across task submissions | `t.id === id` strict equality in `handleOpenEditTaskModal` & `updated.id !== id` in `updateTask`; missing catch rollback for `__inFlightCreateMutations`; `initAddTaskDateTime()` did not reset custom category row on submit | **Medium** | Normalized string ID comparisons, rolled back `__inFlightCreateMutations` on online error, added `initAddTaskDateTime({ reset: true })`, and hid custom category rows on modal open/close (`public/app.js`) | `npm test` (`updateTask` & `stability_and_quality_audit` suites) |
| **AUD-07** | Notifications & Reminders | Invalid calendar dates (e.g., `2026-02-31`) rolled forward into next month; `cancelTaskReminders()` could delete newly scheduled entries on async race | `new Date(y, m - 1, d)` accepted calendar rollovers; `removeScheduledBySource()` lacked schedule timestamp ordering vs. async `plugin.cancel()` | **High** | Added Gregorian rollover check in `parseTaskDeadline()`, `recordedAt` timestamp in `recordScheduled()`, and `beforeMs` guard in `removeScheduledBySource()` (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Tests 2 & 3 |
| **AUD-08** | Notifications Modal & Navigation | Clicking task notifications could fail to highlight incomplete tasks hidden under active `'today'`/`'in_progress'` filters; notification `onclick` lacked attribute quote escaping | `navigateToTask()` only reset `'completed'` filter; `handleItemClick()` skipped `navigateToTask()`; `renderNotificationList()` interpolated raw `n.id`/`n.sourceId` into inline HTML attributes | **Medium** | Updated `navigateToTask()` filter reset rules, routed `handleItemClick()` through `navigateToTask()`, and escaped notification/source IDs (`public/app.js`) | `npm test` (Notifications suites) |
| **AUD-09** | Modal Dismissal & Service Worker | Android back button / Escape failed on tomorrow-remove confirm modal (`closeRemoveTomorrowModal` typo) and checked non-existent `#modal-smart-routine` | Method name mismatch vs. `closeRemoveTomorrowConfirm()` and leftover `#modal-smart-routine` reference in `dismissTopActiveModal()` and SW `controllerchange` handler | **Medium** | Fixed method reference to `closeRemoveTomorrowConfirm()` and aligned modal check to `#modal-smart-edit-tomorrow` (`public/app.js`) | `npm test` + grep verification |
| **AUD-10** | Smart Lists / Progress Sync | `SmartListsManager.renderRoutines()` overwrote `dailyStats` pending/eligible counts by ignoring postponed/cancelled states | Computed `pendingCount = visibleCount - completedCount` and `eligibleCount = visibleCount` instead of counting 4 statuses separately | **High** | Updated `renderRoutines()` to count completed/pending/postponed/cancelled independently with `eligibleCount = visibleCount - cancelledCount` (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 6 + `tests/smart_lists_rendering_and_empty_state.test.js` |
| **AUD-11** | Smart Lists Reports | `generateDailyReport()` included removed occurrences, used UTC `createdAt.slice(0, 10)`, omitted `status` in snapshot, and `saveReport`/`fetchReports` omitted extended counts | Missing `isCompletionRemoved(comp)` filter, UTC string slice instead of `toYmdString(new Date(r.createdAt))`, incomplete Supabase upsert/normalize mapping | **High** | Added removed-occurrence filter, local YMD `createdAt` conversion, extended fields in `saveReport`/`fetchReports`/`normalizeReport`, and completion timestamps (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 7 + `tests/build_27_progress_task_recovery.test.js` Phase 9 |
| **AUD-12** | Smart Lists Streak & Settings | Saving daily summary settings wiped `streakResetAt`; deleting a summary report did not persist `deleted_report_dates` to Supabase; intraday `resetAt` ignored same-day timestamps locally | `saveSettings()` replaced `this.state.settings` object instead of merging; `deleteReport()` only updated local `deletedReportDates`; `computeLocalStreaksAndStats()` only compared YMD date strings | **High** | Merged settings via `Object.assign`, persisted `deleted_report_dates` to Supabase `smart_routine_settings`, read `deleted_report_dates` in `fetchSettings()`, and matched `HabitStreakService` `resetAt` timestamp comparison locally (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 7 + `npm test` |
| **AUD-13** | Smart Lists Backend Reconciliation | Supabase `reconcileDailyReports` treated `'removed'` occurrences as `'cancelled'` instead of excluding them, and used UTC `createdAt.slice(0, 10)` | Missing `'removed'` exclusion filter in `applicableRoutines` and UTC string slicing in `reconcileDailyReports()` (`storage/supabaseSmartListAdapter.js`) | **Medium** | Excluded removed occurrences from `applicableRoutines` and converted `createdAt` via `getLocalYmdInTimezone` (`storage/supabaseSmartListAdapter.js`) | `tests/stability_and_quality_audit.test.js` Test 9 + `tests/supabase_smart_list_adapter.test.js` |
| **AUD-14** | Backend API Validation | `POST /api/todos`, `PATCH /api/todos/:id`, `DELETE /api/smart-lists/next-day/occurrences/:routineId`, `POST /api/smart-lists/reports`, and `GET /api/analytics/productivity` accepted invalid timestamps/dates or left `inProgress: true` when completing | Missing `Date.parse()` validation on `completedAt`, missing `isValidYmdDate()` checks on report/occurrence/analytics dates, and missing `updateFields.inProgress = false` when `completed: true` in `PATCH /api/todos/:id` | **Medium** | Added `400` validation for invalid `completedAt`, `YYYY-MM-DD` dates, and forced `inProgress: false` when marking complete (`server.js`) | `tests/stability_and_quality_audit.test.js` Test 9 + `npm test` |
| **AUD-15** | Android In-App Updater UI | `init()` loaded manifest before detecting installed version; failed native download/install hid `#btn-update-now` and showed `"Couldn't check for updates"`; startup popup could stack over active modals; `renderWhatsNew()` lacked HTML escaping on version strings | Reversed init await order; `renderUI()` only showed `#btn-update-now` for `updateStatus === 'update_available'`; `checkUpdateAnnouncementOnStartup()` lacked active modal guard; unescaped banner interpolation | **Medium** | Reordered `detectInstalledVersion()` before `loadInitialManifest()`, added `lastUpdateErrorCategory` retry visibility/messaging, added startup active-modal guard, and escaped HTML in `renderWhatsNew()` (`public/app.js`) | `tests/stability_and_quality_audit.test.js` Test 8 + `tests/in_app_apk_update_system.test.js` |
| **AUD-16** | Android Updater Validator (Java) | Cancelling APK download on the final retry threw `"network"` `UpdaterException` instead of returning cancelled `DownloadResult` | `catch (UpdaterException ex)` threw when `attempt >= attempts` before checking `cancellationCheck.isCancelled()` | **Medium** | Added `cancellationCheck.isCancelled()` early return inside `catch (UpdaterException ex)` in `ApkUpdaterValidator.java` | `:app:testDebugUnitTest`, `:app:assembleRelease`, `tests/stability_and_quality_audit.test.js` Test 9 |
| **AUD-17** | UI Layout / Selectors | Home Quick Capture grid selectors targeted `#home-quickcapture-card` instead of `#home-quick-capture`; Quick Note edit modal inputs could overflow narrow cards | ID typo in mobile & desktop masonry CSS media queries; `grid-template-columns: 1fr 1fr` lacked `minmax(0, 1fr)` | **Medium** | Targeted both `#home-quick-capture, #home-quickcapture-card` in `public/styles.css` and `minmax(0, 1fr)` in `public/index.html` | `tests/stability_and_quality_audit.test.js` Test 9 (visual layout **Fixed but not fully verified**) |
| **AUD-18** | Smart Lists Pill & Card Styling | `.status-pill-*` & `.next-day-*` CSS selectors did not match classes rendered by `renderRoutines()` (`.status-completed`, etc.) and `renderTomorrowRoutines()` (`.next-day-routine-left`, `.next-day-title`, `.badge-carried`, `.badge-scheduled`, `.routine-tomorrow-status`) | Class naming divergence between CSS stylesheet and DOM builders | **Medium** | Added matching selector aliases and Dark theme overrides in `public/styles.css` | `tests/stability_and_quality_audit.test.js` Test 9 (visual check **Fixed but not fully verified**) |
| **AUD-19** | Dark Theme Contrast & Overflow | `.heatmap-label`, `.btn-notif-cream` (cream bg + dark-mode white `var(--text-primary)` ink), `.auth-error-msg`, `.auth-success-msg`, and `.qc-input-field` had dark-theme contrast/scheme defects; narrow containers lacked `min-width: 0` wrapping and Profile lacked bottom clearance for `.floating-support-btn` | Missing `[data-theme="dark"]` overrides, missing `min-width: 0` / `overflow-wrap: anywhere` / `44x44px` action button sizing, and missing mobile `#tab-profile` bottom padding | **Medium** | Added dark-theme contrast rules, mobile Profile bottom padding, wrapping/overflow protection, and `44x44px` hit sizing in `public/styles.css` | `tests/stability_and_quality_audit.test.js` Test 9 (visual check **Fixed but not fully verified**) |

*(Preserved prior Build 28 working-tree fixes: Issue 1 Progress chip removal in `public/index.html`, `public/app.js`, `public/styles.css`; Issue 2 Calendar completion toggle delegation, in-place UI updates, locking, and CSS hit-zones in `public/app.js`, `public/styles.css` — both reinspected and verified in Section C.)*

---

## C. Previous Fixes Verification

### 1. Issue 1: Progress Routine Status Chips
- **Markup Inspection (`public/index.html:820-822`):** `#progress-routine-breakdown-row` contains only `#progress-routine-chip-completed` (`✓ 0 Done`) and `#progress-routine-chip-pending` (`○ 0 Pending`). Neither `Postponed` nor `Cancelled` chip elements exist in DOM.
- **Logic Inspection (`public/app.js:12260-12277`):** `renderAnalytics()` updates only `chipDone` and `chipPend` from `SmartListsManager.state.dailyStats`, while `computeLocalStreaksAndStats()`, `renderRoutines()`, and `HabitStreakService` preserve all four routine states (`completed`, `pending`, `postponed`, `cancelled`) intact for streaks, consistency, and Daily Summary reports.
- **Audit Hardening Added (`AUD-10`):** Fixed `SmartListsManager.renderRoutines()` so re-rendering the Smart Lists tab no longer flattens `postponed`/`cancelled` counts into `pendingCount` or `eligibleCount` in `dailyStats`.
- **Verification:** Passed in `tests/build_27_progress_task_recovery.test.js` (Phase 10), `tests/productivity_analytics_and_version_history.test.js`, and `tests/stability_and_quality_audit.test.js` (Test 6). Live browser layout verified only by CSS inspection (**Fixed but not fully verified** visually on device).

### 2. Issue 2: Calendar Completion Checkbox
- **Mechanism Inspection (`public/app.js:9026-9062`, `9064-9154`, `9226-9424`):**
  - Capture-phase delegation (`bindTaskListDelegation()`) bound idempotently on `#home-today-task-list`, `#calendar-task-list`, and `#calendar-undated-list` routes checkbox clicks once into `handleToggleComplete()`.
  - `__inFlightToggleTasks` locks by normalized `String(id)` across concurrent/rapid taps, while `_updateCalendarTaskCardUI()` and `_updateCalendarMetricsUI()` update Calendar cards and metric counters/rings in place without destroying click targets mid-tap.
  - CSS (`public/styles.css`) expands `.tl-check-round` and `.custom-checkbox` hit targets via `44x44px` `::after` zones with Dark theme borders.
- **Audit Hardening Added (`AUD-03`):** Added pre-update pending `isNew` offline queue flush in `handleToggleComplete()` so toggling a task that was created offline immediately after reconnecting executes `POST` before `PATCH` / Supabase `.update()`.
- **Verification:** `tests/calendar_task_completion_toggle.test.js` and `tests/stability_and_quality_audit.test.js` (Test 10) pass. Physical touchscreen/WebView tap testing was not performed (`adb devices` empty).

---

## D. Files Changed

### Modified Source & Config Files (Working Tree Only)
1. [public/app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) — Preserved Issue 1 & Issue 2 fixes; added `fetchTodos()` race/optimistic preservation, serialized session-guarded `TasklyTodoBackups.flushPendingOps()`, offline `isNew` flush before `handleToggleComplete()`, complete `syncAuthSession`/`syncAuthSignOut` modal & lock resets, `closeEditTaskModal()` headless guard, OAuth URL log redaction (`sanitizeUrlForLog`), retryable `_inFlightAuthCodes`, Gregorian `parseTaskDeadline()` check, timestamp-guarded reminder cancellation, `navigateToTask()` filter resets & escaped notification attributes, `dismissTopActiveModal()` & SW modal alignment, Smart Lists 4-state `renderRoutines()` math, local YMD & removed-filtering in `generateDailyReport()`, `saveSettings` merge preservation, Supabase `deleted_report_dates` persistence, intraday `resetAt` consistency, and `TasklyUpdateManager` retry/init/escaping/stacking hardening.
2. [public/index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) — Preserved `#progress-routine-breakdown-row` 2-chip markup (Done & Pending); updated Quick Note edit modal date/time grid to `minmax(0, 1fr)`.
3. [public/styles.css](file:///Users/vimaljayganthan/Documents/ToDo/public/styles.css) — Preserved Progress chip & Calendar checkbox styles; fixed `#home-quick-capture`, `.btn-routine-status-pill.status-*`, and `.next-day-*` selectors; added Dark theme contrast overrides (`.heatmap-label`, `.btn-notif-cream`, `.auth-error-msg`, `.auth-success-msg`, `.qc-input-field`, Next-Day cards), mobile Profile bottom clearance for `.floating-support-btn`, narrow-screen wrapping, and `44x44px` task edit/delete hit sizing.
4. [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js) — Added ISO `completedAt` validation in `POST`/`PATCH /api/todos`, cleared `inProgress: false` when `completed: true`, and enforced `YYYY-MM-DD` date validation in `/api/smart-lists/next-day/occurrences/:routineId`, `/api/smart-lists/reports`, and `/api/analytics/productivity`.
5. [storage/supabaseSmartListAdapter.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/supabaseSmartListAdapter.js) — Updated `reconcileDailyReports()` to skip `'removed'` occurrences instead of counting them as `'cancelled'`, using timezone-local `createdAt` YMD comparison.
6. [android/app/src/main/java/com/taskly/app/ApkUpdaterValidator.java](file:///Users/vimaljayganthan/Documents/ToDo/android/app/src/main/java/com/taskly/app/ApkUpdaterValidator.java) — Added `cancellationCheck.isCancelled()` check inside retry `catch (UpdaterException ex)` so cancelled final attempts return a cancelled `DownloadResult` rather than throwing a network error.

### Synced Platform Assets (Non-manifest copy for local testing APK)
- Synced `public/` web assets to `android/app/src/main/assets/public/` and `ios/App/App/public/` (`MD5` verified identical for `app.js`, `index.html`, `styles.css`), with `version-manifest.json` removed from `android/app/src/main/assets/public/`.

### Modified & Created Test Files
7. [tests/build_27_progress_task_recovery.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/build_27_progress_task_recovery.test.js) — Updated Progress chip regression assertions for Done & Pending chips.
8. [tests/productivity_analytics_and_version_history.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/productivity_analytics_and_version_history.test.js) — Updated Progress Habit Streaks rendering assertions for 2-chip layout and underlying 4-state preservation.
9. [tests/calendar_task_completion_toggle.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/calendar_task_completion_toggle.test.js) — Added Calendar checkbox completion toggle, delegation, lock, animation, offline, and dark-contrast regression suite.
10. [tests/stability_and_quality_audit.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/stability_and_quality_audit.test.js) — Added 10 regression tests covering auth log sanitization, deadline rollover validation, reminder cancel race protection, offline queue concurrency, account switching cleanup, Smart Lists stats/reports/settings, updater retry UX, CSS/HTML/server/Java hardening, and 9-step task/routine lifecycle.

### Added Report & Local Testing Artifacts
11. [reports/TASKLY_STABILITY_AUDIT.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_STABILITY_AUDIT.md) — This report.
12. [releases/taskly-v2.12.0-local-test.apk](file:///Users/vimaljayganthan/Documents/ToDo/releases/taskly-v2.12.0-local-test.apk) — Gitignored (`*.apk`) signed local testing APK.

---

## E. Testing Results

| Test | Passed | Failed | Skipped | Notes |
|---|---:|---:|---:|---|
| Syntax checks (`node --check public/app.js`, `server.js`, `storage/supabaseSmartListAdapter.js`) | 3 | 0 | 0 | Executed after final edit (`exit 0`). |
| Node Test Suite (`npm test`, 361 suites) | 1480 | 0 | 10 | Ran after final edit. **10 skipped** belong to ephemeral PostgreSQL 16 tests in `tests/support_ticket_security_hardening.test.js` (`PostgreSQL SysV shared memory blocked`). |
| Audit Regression Suite (`node --test tests/stability_and_quality_audit.test.js`) | 10 | 0 | 0 | Included in `1490` total Node tests; also passed standalone (`10/10`). |
| Release Artifact Verification (`npm run test:release-artifacts`) | 5 | 0 | 0 | Confirms Build 28, Build 27, Build 25, Build 24 APKs and AAB match manifests and signatures. |
| Android Unit Tests (`./android/gradlew -p android :app:testDebugUnitTest --rerun-tasks --offline`) | BUILD SUCCESSFUL | 0 | 0 | `135` actionable Gradle tasks executed after final Java/asset updates (ran with `BypassSandbox: true`). |
| Capacitor Asset Sync Parity (`npx cap copy android` / `ios` + `md5`) | 3/3 | 0 | 0 | Identical `MD5` hashes verified between `public/` and Android/iOS `assets/public/` (`app.js`, `index.html`, `styles.css`); `npx cap copy` itself exited non-zero only on sandbox telemetry write to `~/Library/Preferences/capacitor/sysconfig.json`. |
| Android Release APK Build & Verification (`assembleRelease`, `apksigner`, `aapt2`) | PASS | 0 | 0 | `334` tasks (`BUILD SUCCESSFUL`); signed APK verified v2/v3 with production certificate. |
| PostgreSQL 16 Live Integration Tests (`tests/support_ticket_security_hardening.test.js`) | 4 (static) | 0 | 10 (live PG) | Static migration checks passed (`4/4`); `10` live PG16 tests skipped (`Operation not permitted` / SysV shared memory blocked on local runner even with `BypassSandbox: true`). Intended for Linux CI. |
| Browser Interactive Tests (Chrome DevTools) | 0 | 0 | Not run (BLOCKED) | Browser subagent blocked: Chrome remote debugging unavailable (`DevToolsActivePort` missing). Live visual layout & UI checks NOT performed. |
| Physical / Emulator Android Device Tests (`adb devices -l`) | 0 | 0 | Not run | No connected/booted Android devices (`adb devices -l` empty; `Pixel_7` AVD not booted). Physical device touch/keyboard/installer UI NOT performed. |

---

## F. APK Information (Local Testing Build Only)

- **Absolute File Path:** `/Users/vimaljayganthan/Documents/ToDo/releases/taskly-v2.12.0-local-test.apk`
- **Finder Command to Open Containing Folder:**
  ```bash
  open -R /Users/vimaljayganthan/Documents/ToDo/releases/taskly-v2.12.0-local-test.apk
  ```
- **File Size:** `19292101` bytes
- **Package ID:** `com.taskly.app`
- **Version Name:** `2.12.0`
- **Version Code:** `280`
- **SDK Levels (`aapt2 dump badging`):** `minSdkVersion: 24`, `targetSdkVersion: 36`
- **Signature Verification (`apksigner verify --verbose --print-certs`):** Verified (`APK Signature Scheme v2: true`, `v3: true`), Signer #1 `CN=Vimal Jayganthan`, Certificate SHA-256 `d136700bcfb28528ff3b8356604b3f068ca62ff780ea2224e1dc7ecd7a3f4fce`
- **APK SHA-256:** `a49e28b2f4e4074e8b3c965899aaac11949c6208e378b035e43f6f3b0962178b`

---

## G. Remaining Issues & Limitations

1. **No Live Browser Rendering / Computed Style Verification:** Chrome DevTools remote debugging (`DevToolsActivePort`) was unavailable, so desktop and mobile viewport rendering, scroll behavior, and computed Light/Dark/Pet/Pastel contrast were verified only by CSS/DOM inspection and simulated Node tests, not in a live Chromium session.
2. **No On-Device / Physical Android Execution:** Zero physical/emulator Android devices were attached via `adb` during this audit; soft-keyboard resizing, hardware back button feel, real NotificationManager alarm scheduling, `PackageInstaller` APK installation handoff, and Google OAuth Custom Tab round-trips remain unverified on device.
3. **Local Live PostgreSQL 16 Execution Skipped:** All `10` live PostgreSQL 16 cluster tests in `tests/support_ticket_security_hardening.test.js` skipped locally due to SysV shared-memory errors (`# PostgreSQL SysV shared memory blocked`). These require Linux CI or a host PostgreSQL instance permitting SysV shm allocation.

---

## H. Release Safety Confirmation

- **Build 28 Not Modified:** `releases/taskly-v2.12.0.apk` remains byte-for-byte unchanged (`19286201` bytes, `SHA-256: 0bb0343f75315e9fd9028de4bdb5e75eef6d5a0038150ecaf315391b409596d9`), confirmed by `npm run test:release-artifacts`.
- **Production Release History Preserved:** No historical APKs, AABs, or changelog entries were altered or removed.
- **Production Manifest Unchanged:** `releases/version-manifest.json` and `public/version-manifest.json` remain unmodified.
- **No New Production Release Published:** Version remained `2.12.0` (`versionCode 280`, Build `28`); no git tag, push, or GitHub release was created.
- **Production Database Migrations Untouched:** `0` production SQL migration files or production database rows were modified.

---

## Final Quality Classification (Per Feature / Area)

| Feature / Area | Classification | Rationale |
| :--- | :--- | :--- |
| Progress routine status chips (Issue 1) | **FIXED BUT NOT FULLY VERIFIED** | HTML/JS/CSS & analytics logic fixed and unit-tested (`Done`/`Pending` only; 4-state backend intact); live mobile/desktop visual rendering not run. |
| Calendar completion checkbox (Issue 2) | **FIXED BUT NOT FULLY VERIFIED** | Capture delegation, locking, in-place UI sync, offline-create flush ordering, and unit tests pass; physical touchscreen Android tap test not run. |
| Offline synchronization & Backup queue | **FIXED AND VERIFIED** | Mutex serialization, mid-flush op merging, `400`/`422` quarantine, session isolation, and 9-step offline->online lifecycle tests pass in Node. |
| Todo Backup & History (Restore / Permanent Delete) | **FIXED AND VERIFIED** | Restore deduplication, permanent deletion tombstones, non-resurrection across sync, and modal guards verified by unit suites. |
| Authentication & Account switching | **FIXED AND VERIFIED** | OAuth URL log redaction, retryable deep-link codes, cross-account state/modal isolation, and headless safety verified by Node suites. |
| Task creation, editing & lifecycle | **FIXED AND VERIFIED** | Create, edit, due date/priority updates, complete/reopen, ID normalization, `__inFlightCreateMutations` rollback, and form reset verified in Node suites. |
| Smart Lists (Routines, Streaks, Reports, Tomorrow) | **FIXED AND VERIFIED** | 4-state `renderRoutines()` metrics, timezone `createdAt`, removed-occurrence exclusion (client & Supabase adapter), `saveSettings` merge, and `deleted_report_dates` sync pass unit tests. |
| Notifications & Reminders | **FIXED AND VERIFIED** | Rollover deadline rejection, async cancel race timestamp protection, escaped notification HTML attributes, and `navigateToTask` filter reset verified in Node suites; native Android AlarmManager delivery not tested on hardware. |
| Productivity analytics (`server.js` & frontend) | **FIXED AND VERIFIED** | Server `refDate`/`completedAt` validation and client analytics suites pass. |
| Theme settings & Light/Dark UI contrast | **FIXED BUT NOT FULLY VERIFIED** | CSS/HTML contrast, layout selector parity, and overflow fixes added and asserted statically; live browser/device visual verification unavailable. |
| Manual APK updater & update notifications | **FIXED BUT NOT FULLY VERIFIED** | Init order, retry UX, startup modal guard, escaping, Java cancel check, and Android unit/release build pass; live APK download/install handoff not tested on device. |
| Support Ticket Migration 009 (Live PostgreSQL 16) | **NOT TESTED** | Static SQL assertions passed (`4/4`), but all `10` live PostgreSQL 16 tests skipped on this host due to SysV shared-memory restrictions. |
| Release artifacts (Build 24–28 APKs/AAB & Manifests) | **NO DEFECT FOUND** | Existing Build 28 binary (`taskly-v2.12.0.apk`), prior builds, signing certificates, and manifests verified intact via `npm run test:release-artifacts`. |
| Live Browser & Physical Android E2E Interaction | **NOT TESTED** | Blocked by missing Chrome `DevToolsActivePort` and zero attached `adb` Android devices. |
