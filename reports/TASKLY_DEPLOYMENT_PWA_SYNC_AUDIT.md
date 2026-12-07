# Taskly — Production Deployment, Version Consistency & PWA Auto-Sync Audit Report

**Audit Date:** 2026-12-08  
**Project Directory:** `/Users/vimaljayganthan/Documents/ToDo`  
**Verified Production Release Baseline (Unmodified):** Taskly `v2.12.0` (Build `28`, `versionCode 280`, package `com.taskly.app`)  
**Canonical Production Web URL:** `https://taskly-todo-app-4z1c.vercel.app`  
**Status Legend:** `FIXED AND VERIFIED` | `FIXED BUT NOT FULLY VERIFIED` | `UNRESOLVED` | `NOT TESTED`

---

## 1. Executive Summary

Investigation of the inconsistent version screens (`Preview Build: v2.2.0 (Build 14)`, `Latest Approved: v2.1.1 (Build 12.2)`, and `Release notes: Taskly v2.12.0`) alongside production Vercel configuration and PWA caching behavior identified four interacting root causes:

1. **Duplicate Vercel Projects & Environment Mismatch (External Vercel Dashboard State — `UNRESOLVED` without dashboard authorization):**  
   Team `team_peSsxMDVqIbtIbU1rk2liX82` currently hosts three Vercel projects linked to `vimaljayganthan/taskly-todo-app`:
   - `taskly-todo-app-4z1c` (`prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`) — canonical production project (`https://taskly-todo-app-4z1c.vercel.app`), `ssoProtection` enabled (`deploymentType: "all_except_custom_domains"`), full production env vars (`APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`), and preview env vars scoped only to `gitBranch: "release/taskly-v2.2.0-b14"`.
   - `taskly-todo-app` (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`) — duplicate project serving `https://taskly-todo-app-pi.vercel.app` with `ssoProtection` disabled and only partial env vars (`APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`).
   - `taskly-todo` (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`) — duplicate project serving `https://taskly-todo-rho.vercel.app` with `0` env vars and `ssoProtection` enabled.
   Because `TasklyUpdateManager.detectDeploymentEnvironment()` in [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) only classifies `taskly-todo-app-4z1c.vercel.app`, `app.taskly.com`, and `taskly.app` as `production_web`, opening either duplicate Vercel domain or a preview deployment routes to `vercel_preview` and reads [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json).

2. **Frozen Preview Manifest & Legacy Runtime Fallbacks (`FIXED AND VERIFIED`):**  
   [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) was frozen at `2.2.0` (`versionCode: 140`, `displayBuild: "14"`) with `history[1]` stopping at `2.1.1 (Build 12.2)`, while [index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) and [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) retained hardcoded `v2.4.0 (Build 16)`, `v2.2.0-dev (Build 14)`, `2.1.0`/`2.1.1` fallbacks, and a `1.5.0 (Build 6)` `fallbackHistory` leakage path when `state.manifest` was unloaded. Meanwhile `webVersionCode = 280` opened Build 28 release notes, producing three different version numbers on screen at once.

3. **Missing Centralized Metadata Service & Static Revalidation Gaps (`FIXED AND VERIFIED`):**  
   Created [versionService.js](file:///Users/vimaljayganthan/Documents/ToDo/services/versionService.js), exposed uncached `GET /api/version` and strict `Cache-Control` static rules in [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js), and added `no-cache, no-store, must-revalidate` for `/release-history.json` plus `max-age=0, must-revalidate` for `/manifest.webmanifest` and `/manifest.json` in [vercel.json](file:///Users/vimaljayganthan/Documents/ToDo/vercel.json).

4. **PWA Automatic Sync & Failed-Deploy Shell Protection (`FIXED BUT NOT FULLY VERIFIED`):**  
   Hardened [sw.js](file:///Users/vimaljayganthan/Documents/ToDo/public/sw.js) so failed/partial deployments (`status >= 400` or network failure) fall back to known-good cached shell assets instead of rendering a broken deployment, added `TasklyUpdateManager.syncWebDeploymentVersion()` with foreground/online listeners and single-notification suppression in [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js), and guarded `controllerchange` reloads until active task, backup-queue, and Smart Lists mutations finish. Automated unit/VM/Express verification passes; live deployed Vercel traffic and physical Android Chrome/WebView runtime were not tested (`NOT TESTED`) under current authorization and environment constraints.

---

## 2. Production Safety & Release Protection Compliance

| Protected Asset / Constraint | Verification Status | Notes |
| --- | --- | --- |
| Baseline version `2.12.0` / Build `28` / `versionCode 280` | `FIXED AND VERIFIED` | Preserved in [package.json](file:///Users/vimaljayganthan/Documents/ToDo/package.json), [version-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/version-manifest.json), and [releases/version-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/releases/version-manifest.json). |
| Published `releases/taskly-v2.12.0.apk` & prior APKs/AAB | `FIXED AND VERIFIED` | Unmodified (`git status -s` clean on `releases/`); `npm run test:release-artifacts` passed **5/5**. |
| Historical release history entries (`27` releases, incl. `Build 7.2`, `Build 12.2`, `Build 15.4`, `Build 15.5`, `Build 16`) | `FIXED AND VERIFIED` | Verified across `release_history_and_whats_new.test.js` and `build_16_birthday_release.test.js`. |
| Production Vercel projects/domains, Git remote, Supabase schema/data | `FIXED AND VERIFIED` | Zero remote mutations performed; all code changes remain strictly in the local working tree. |

---

## 3. Root-Cause Breakdown of Version Mismatch (`Build 14`, `Build 12.2`, `v2.12.0`)

| UI Element in Screenshots | Observed Stale Value | Root Cause | Resolution |
| --- | --- | --- | --- |
| `Preview Build` (`#val-installed-version`) | `v2.2.0 (Build 14)` | Duplicate Vercel deployment or preview URL hit `vercel_preview` and read frozen [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) (`previewVersion: "2.2.0"`, `versionCode: 140`) + hardcoded `'2.2.0'`/`'2.2.0-dev'` defaults in [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js). | Updated [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) and `TasklyUpdateManager` config/state/localPreviewRelease/`detectInstalledVersion()`/`renderUI()` to `2.12.0-preview` (`versionCode: 280`, `Build 28`) and `${webVersionName}-dev` (`Build 28`). |
| `Latest Approved` (`#val-latest-version`) | `v2.1.1 (Build 12.2)` (or `v1.5.0 (Build 6)` before fetch) | [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) skipped all releases between `Build 14` and `2.1.1 (Build 12.2)`; `getLatestApprovedRelease()` excluded preview entry `history[0]` and resolved `history[1]` = `v2.1.1 (Build 12.2)`, or fell back to `fallbackHistory` (`1.5.0` Build `6`) when `state.manifest` was `null`. | Populated [preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) `history` with `2.12.0-preview` followed by all 27 approved releases (starting at `2.12.0 (Build 28)` while retaining `121` Build `12.2` in history); updated `getLatestApprovedRelease()` to fall back to `build28Release` when unloaded. |
| Release notes / modal static fallbacks | `Taskly v2.12.0` alongside `v2.4.0 (Build 16)` / `v2.1.0 (Build 12)` | `openWhatsNew()` resolved `config.webVersionCode` (`280`), while [index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) and `showUpdateAnnouncement()` / `whatsNewBannerSub` retained hardcoded Build 12/14/16 placeholders. | Replaced all static fallback spans in [index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) (`#val-installed-version`, `#val-latest-version`, `#whats-new-banner-subtitle`, `#whats-new-hero-version-pill`, `#whats-new-hero-date`, `#whats-new-hero-title`, `#announcement-installed-version`, `#announcement-available-version`) and runtime fallbacks in [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) with Build 28 baseline metadata. |

---

## 4. Vercel & Hosting Topology Findings

### Inspected Live Vercel State (`team_peSsxMDVqIbtIbU1rk2liX82`)

- **Canonical Production Project (`taskly-todo-app-4z1c`, `prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`):**
  - **Framework:** Express (`nodeVersion: "26.x"`), latest deployment `dpl_HwVDqoTU6iRBdCc3BsAE4okggCbg` (`READY`, `target: "production"`).
  - **Domains:** `taskly-todo-app-4z1c.vercel.app`, `taskly-todo-app-4z1c-vimaljayganthans-projects.vercel.app`, `taskly-todo-app-4z1c-git-main-vimaljayganthans-projects.vercel.app`.
  - **Protection:** `ssoProtection` enabled (`deploymentType: "all_except_custom_domains"`). Because `.vercel.app` subdomains are subject to Vercel SSO protection when enabled in `all_except_custom_domains` mode, unauthenticated background fetches (e.g., native APK fallback queries to `https://taskly-todo-app-4z1c.vercel.app/version-manifest.json` or anonymous PWA checks without session cookie) can be challenged unless either a custom domain is attached or deployment protection policy allows public access. (`UNRESOLVED` — requires owner authorization in Vercel Dashboard.)
- **Duplicate Projects Found (`UNRESOLVED` — cleanup requires user authorization):**
  - `taskly-todo-app` (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`, domains `taskly-todo-app-pi.vercel.app` et al., `ssoProtection` disabled, missing backend secrets).
  - `taskly-todo` (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`, domains `taskly-todo-rho.vercel.app` et al., zero environment variables configured).

---

## 5. Implemented Code & Configuration Changes

1. **[services/versionService.js](file:///Users/vimaljayganthan/Documents/ToDo/services/versionService.js) (`FIXED AND VERIFIED`):**
   - Single server-side source deriving `getPackageVersion()`, `getAuthoritativeManifest()`, `getPreviewManifest()`, `resolveReleaseChannel()`, and sanitized `getVersionMetadata()` (production vs preview vs development, without leaking secrets or internal signing fields).
2. **[server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js) (`FIXED AND VERIFIED`):**
   - Uses `VersionService.getPackageVersion()` for `APP_PKG_VERSION`.
   - Adds `GET /api/version` with `Cache-Control: no-cache, no-store, must-revalidate`, host/environment preview detection, and canonical `APP_URL`.
   - Enforces `no-cache, no-store, must-revalidate` on `sw.js`, `version-manifest.json`, `preview-manifest.json`, `release-history.json`, and `public, max-age=0, must-revalidate` on `index.html`, `app.js`, `styles.css`, `manifest.json`, `manifest.webmanifest` in `express.static`.
3. **[vercel.json](file:///Users/vimaljayganthan/Documents/ToDo/vercel.json) (`FIXED AND VERIFIED`):**
   - Added `/release-history.json` (`no-cache, no-store, must-revalidate`) and `/manifest.webmanifest` + `/manifest.json` (`public, max-age=0, must-revalidate`) alongside existing HTML/JS/CSS/SW/manifest cache rules.
4. **[public/preview-manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/preview-manifest.json) (`FIXED AND VERIFIED`):**
   - Updated to `previewVersion: "2.12.0-preview"`, `latestVersion: "2.12.0"`, `versionCode: 280`, `displayBuild: "28"`, null APK fields, and 28-entry `history` (`2.12.0-preview` + all 27 approved releases from `public/version-manifest.json`, keeping `versionCode: 121` Build `12.2` intact).
5. **[public/index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) (`FIXED AND VERIFIED`):**
   - Updated static fallback version/release labels (`#val-installed-version`, `#val-latest-version`, `#whats-new-banner-subtitle`, `#whats-new-hero-version-pill`, `#whats-new-hero-date`, `#whats-new-hero-title`, `#announcement-installed-version`, `#announcement-available-version`) from Build 12/14/16 placeholders to `2.12.0 (Build 28)`.
6. **[public/sw.js](file:///Users/vimaljayganthan/Documents/ToDo/public/sw.js) (`FIXED AND VERIFIED`):**
   - Bypassed `/release-history.json` and `/sw.js` alongside `/api/`, `-manifest.json`, `/releases/`, and `.apk`.
   - Hardened `isCoreAsset` Network-First handler: when `!networkResponse || networkResponse.status >= 400` (failed/partial deploy) or network rejects, falls back to cached core assets (`matchCoreCache()`) instead of overwriting or serving error HTML/JS.
7. **[public/app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js) (`FIXED BUT NOT FULLY VERIFIED` in live browser/Android runtime):**
   - Synced `TasklyUpdateManager.config`, `state`, `localPreviewRelease`, `syncWebVersionFromManifest()`, `setCachedManifest()`, `loadInitialManifest()`, `detectInstalledVersion()`, `updateProfileBadge()`, `getLatestApprovedRelease()`, `getReleaseByVersion()`, `renderUI()`, and `showUpdateAnnouncement()` to eliminate Build 6/12/14/16 drift on web and preview builds while preserving native Android APK checks and Build 16 historical display when running Build 16.
   - Added `TasklyUpdateManager.syncWebDeploymentVersion({ force })` and `_bindWebSyncLifecycleListeners()` (`visibilitychange` + `online`), querying `/api/version` (with `/version-manifest.json` fallback) or `/preview-manifest.json`, triggering `registration.update()` when a newer web version is detected, notifying once per version via `taskly_last_notified_web_version_code`, and preserving offline tasks/data on network outage.
   - Enhanced `registerServiceWorker()` `controllerchange` deferral (`hasActiveUserOrSyncWork()`) to wait for in-flight task creations/toggles/deletions (`__inFlightCreatePromises`, `__inFlightToggleTasks`, `__inFlightDeleteTasks`), `TasklyTodoBackups` flushes, and `SmartListsManager` status updates before reloading (with 10s loop prevention).
8. **Capacitor Asset Parity (`FIXED AND VERIFIED`):**
   - Synced `public/` to `android/app/src/main/assets/public/` via `npx cap copy android` (removing bundled `version-manifest.json` per non-circular manifest policy); verified matching MD5 checksums (`app.js`, `index.html`, `sw.js`, `preview-manifest.json`).

---

## 6. Test Results & Verification Scope

| Check / Suite | Command | Result | Notes & Classification |
| --- | --- | --- | --- |
| JS Syntax Validation | `node --check services/versionService.js server.js public/sw.js public/app.js tests/deployment_pwa_sync_audit.test.js` | **Passed (exit 0)** | `FIXED AND VERIFIED` |
| Deployment & PWA Sync Audit Suite | `node --test tests/deployment_pwa_sync_audit.test.js` | **7 passed, 0 failed** (5 suites) | Verifies `VersionService`, `GET /api/version` & static `Cache-Control` via in-process Express `http.IncomingMessage`/`http.ServerResponse`, `vercel.json`, SW 500/offline fallback + bypasses, `syncWebDeploymentVersion`, and `controllerchange` safety guards. `FIXED AND VERIFIED` |
| Release Artifact Integrity Suite | `npm run test:release-artifacts` | **5 passed, 0 failed** (1 suite) | Verifies Build 28 APK (`taskly-v2.12.0.apk`), preserved Builds 24/25/27 APKs, and AAB hashes/signatures. `FIXED AND VERIFIED` |
| Full Node Test Suite (Local IST Midnight `00:12 +05:30`) | `npm test` | **1485 passed, 2 failed, 10 skipped** (1497 tests, 366 suites) | Only failures are 2 pre-existing UTC-date (`new Date().toISOString().slice(0, 10)`) vs local IST date mismatches at midnight in untouched `tests/supabase_smart_list_adapter.test.js` (`395`, `1326`). |
| Full Node Test Suite (`TZ=UTC`) | `TZ=UTC npm test` | **1487 passed, 0 failed, 10 skipped** (1497 tests, 366 suites) | All 24 tests in `tests/supabase_smart_list_adapter.test.js` and all version/PWA/security suites pass. `FIXED AND VERIFIED` (with 10 pre-existing skipped tests noted). |
| Android Gradle Unit Tests | `./android/gradlew -p android :app:testDebugUnitTest --rerun-tasks --offline` | **BUILD SUCCESSFUL** (135 tasks) | Verified after final `npx cap copy android`. `FIXED AND VERIFIED` |
| Live Vercel Deployment (`taskly-todo-app-4z1c.vercel.app`) & Duplicate Project Archive | `NOT TESTED` / `UNRESOLVED` | Not deployed or mutated | Requires explicit user authorization to deploy working tree changes, disable/archive duplicate Vercel projects (`taskly-todo`, `taskly-todo-app`), and review Vercel SSO Protection for `.vercel.app` vs custom domain. |
| Interactive Browser PWA Lifecycle & Physical Android APK Install | `NOT TESTED` | Not executed | `adb` not installed (`command not found: adb`) and live Chrome DevTools/deployed PWA lifecycle (`visibilitychange`, offline/online, SW update across two live deploys) were not executed end-to-end. |

---

## 7. Recommended Operator Actions (Requires Separate User Authorization)

1. Consolidate Vercel projects in team `team_peSsxMDVqIbtIbU1rk2liX82` by deleting or disconnecting git deploys on duplicate projects `taskly-todo` (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`) and `taskly-todo-app` (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`), keeping **`taskly-todo-app-4z1c`** as the sole production project.
2. Decide on public domain / Vercel SSO Protection policy for `https://taskly-todo-app-4z1c.vercel.app` (currently `ssoProtection: "all_except_custom_domains"`). Attach a canonical custom domain or disable SSO protection if unauthenticated browser/PWA visits or `/version-manifest.json` fallback fetches should work directly on `.vercel.app`.
3. Clean up branch-scoped preview env vars tied only to legacy `release/taskly-v2.2.0-b14` on `taskly-todo-app-4z1c`, and deploy/verify the updated working tree when ready.
