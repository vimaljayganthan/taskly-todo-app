# Taskly — Complete Local Project Audit & Deep Cleanup Report

- **Audit Date:** `2026-12-09`
- **Project Directory:** `~/Documents/ToDo`
- **Current Local Branch:** `chore/supabase-safe-optimizations` (`df04896` — PR `#8` already merged remotely onto `origin/main` @ `e48b83d`)
- **Current Approved Releases (Untouched):** Build `28.1` (`v2.12.1`, `versionCode 281`) & Build `28` (`v2.12.0`, `versionCode 280`)
- **GitHub / Vercel / Supabase Status:** Zero pushes, zero deployments, zero secret exposures, zero database changes.

---

## 1. Complete Folder Inventory (Before vs. After)

| Directory / Root | Before Files / Size | After Files / Size | Tracking Status | Purpose / Classification | Action Taken |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Root files (`.env*`, `package*.json`, `server.js`, `Dockerfile`, `.dockerignore`, `.gitignore`, `.gitattributes`, `.vercelignore`, `capacitor.config.json`, `vercel.json`, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `.DS_Store`) | `19` files (`.DS_Store` `8.2 KB`) | `18` files (`.DS_Store` removed) | Tracked (except ignored `.env`, `.env.backup`, `.env.staging`, `.DS_Store`) | App entry point, configs, env files, core docs | Removed `.DS_Store`; hardened `.dockerignore`; kept all else |
| `.github/` | `6` files (`28 KB` / `12.4 KB`) | `6` files (`28 KB`) | Tracked | CI & GCP deploy workflows, PR/issue templates | Verified & preserved |
| `.vscode/` | `1` file (`4.0 KB` / `66 B`) | `1` file (`66 B`) | Ignored | Editor Java update setting | Preserved |
| `api/` | `1` file (`175 B`) | `1` file (`175 B`) | Tracked | Vercel Express serverless bridge ([api/index.js](file:///Users/vimaljayganthan/Documents/ToDo/api/index.js)) | Preserved |
| `services/` | `4` files (`80 KB` / `70.4 KB`) | `4` files (`80 KB`) | Tracked | `envConfig`, `versionService`, `habitStreakService`, `dailyReportScheduler` | Preserved |
| `storage/` | `3` files (`188 KB` / `185.7 KB`) | `3` files (`188 KB`) | Tracked | `taskStore`, `smartListStore`, `supabaseSmartListAdapter` | Preserved |
| `public/` | `68` files (`13 MB` / `13.89 MB`) | `68` files (`13 MB`) | Tracked | Web/PWA bundle, icons, sounds, pet illustrations | Preserved (4 Phase 10 assets flagged in Sec. 15) |
| `scripts/` | `58` files (`1.0 MB` / `974.8 KB`) | `42` files (`948 KB` / `888.1 KB`) | Tracked (`1` untracked `prod_013`) | Migrations (`001`–`012`), diagnostics, release manager | Removed **16** dead scripts; removed hardcoded path in `release-manager.js` |
| `tests/` | `91` files (`2.2 MB` / `2.06 MB`) | `91` files (`2.2 MB`) | Tracked | Node test suites + release artifact verification | All 91 retained & verified |
| `docs/` | `19` files (`244 KB` / `212.9 KB`) | `19` files (`244 KB`) | Tracked | Architecture, migration, and release documentation | Fixed 5 dangling links across 2 release docs (`0` broken links across 33 docs) |
| `reports/` | `10` files (`196 KB` / `172.5 KB`) | `11` files (`172.5 KB` + this report) | `6` tracked + `4` pre-existing untracked + this report | Historical & current audit deliverables | All 4 pre-existing untracked reports preserved untouched |
| `data/` | `4` files (`64 KB` / `53.1 KB`) | `4` files (`64 KB`) | `.gitkeep`, `smart_lists.json` tracked; `todos*.json` ignored | Local data & test-asserted `smart_lists.json` | Preserved 100% |
| `backups/` | `2` files (`92 KB` / `89.7 KB`) | `2` files (`92 KB`) | Ignored | Staging DB snapshot (`2026-11-13`) | Preserved (Category C) |
| `releases/` | `50` files (`545 MB` / `571 MB`) | `50` files (`545 MB`) | `version-manifest.json` & `*_notes.txt` tracked; binaries ignored | Historical & current APK/AAB builds + manifests | Preserved 100% (Build 28 & 28.1 intact) |
| `android/` | `3,049` files (`176 MB` / `175.1 MB`) | `858` files (`66 MB` / `65.3 MB`) | Source/config tracked; `build/`, `.gradle/`, `release/`, synced assets ignored | Native Android Capacitor project | Cleaned `app/release/` (18 MB stale v2.2.0 APK), Gradle `9.7.1`, ran `clean` + unit test rebuild (**−110 MB**) |
| `ios/` | `99` files (`18 MB` / `16.83 MB`) | `97` files (`17 MB` / `16.82 MB`) | Source/SPM tracked; `xcuserdata/`, synced `public/` ignored | Native iOS Capacitor project | Removed `xcuserdata/` IDE UI state |
| `scratch/` | `1` file (`0 B`) | `1` file (`0 B`) | Ignored | Empty `.gitkeep` placeholder | Preserved |

---

## 2. Files Deleted and Reasons (`16` Tracked Dead Scripts + Ignored Caches)

### Tracked Dead / One-Off Scripts Removed (`16` files in `scripts/`, `−2,033` lines; `0` codebase/test/CI refs)
1. `scripts/audit_capture_screenshots.js` — Hardcoded to temporary conversation scratch directory (`/Users/vimaljayganthan/.gemini/.../scratch`), zero callers.
2. `scripts/device_compat_render_matrix.js` — Hardcoded to temporary conversation artifact directory, zero callers.
3. `scripts/create_build_15_3_backup.js` — One-off Build `15.3` snapshot script containing hardcoded local paths (`/Users/vimaljayganthan/taskly.jks`), zero callers.
4. `scripts/validate_backup_restoration.js` — One-off Build `15.3` local `/tmp` restore harness, zero callers.
5. `scripts/update-signing-password.sh` — Redundant 92-byte one-line wrapper around [update-signing-password.py](file:///Users/vimaljayganthan/Documents/ToDo/scripts/update-signing-password.py), zero callers.
6. `scripts/publish-github-release.js` and `10` copy-pasted historical release scripts (`publish-release-v230.js`, `v232.js`, `v233.js`, `v240.js`, `v250.js`, `v260.js`, `v270.js`, `v280.js`, `v281.js`, `v282.js`) — Single-use GitHub API uploaders for historical completed tags (`v2.1.1`–`v2.8.2`), unused by `release-manager.js`, CI, or tests (preserved in Git history).

### Ignored Reproducible Caches & OS Junk Removed
- `.DS_Store` (`8,196` bytes) + `android/app/build/outputs/apk/.DS_Store`
- `android/app/release/` (`18 MB` stale `Nov 17` `v2.2.0 / versionCode 140` APK + `baselineProfiles/` + `output-metadata.json`)
- `android/app/build/` + `android/build/` (`106 MB` cleaned via `./android/gradlew -p android clean --offline`; `:app:testDebugUnitTest` regenerated only unit-test intermediates)
- `android/.gradle/9.7.1/` and `android/.gradle/kotlin/errors/` (wrapper uses `8.14.3`)
- `ios/App/App.xcodeproj/xcuserdata/` and `ios/App/App.xcodeproj/project.xcworkspace/xcuserdata/`

---

## 3. Files Moved & Modified

- **Files Moved:** None required (`docs/` and root layout were already organized by PR `#7`).
- **Tracked Files Modified (`4`):**
  1. [scripts/release-manager.js](file:///Users/vimaljayganthan/Documents/ToDo/scripts/release-manager.js) — Removed hardcoded `'/Users/vimaljayganthan/Library/Android/sdk'` fallback in favor of `process.env.HOME || os.homedir()`.
  2. [.dockerignore](file:///Users/vimaljayganthan/Documents/ToDo/.dockerignore) — Added `backups/`, `scratch/`, `android/`, `ios/`, `*.apk`, `*.aab` so local `docker build` does not ingest 545 MB of binary releases when executing `COPY releases/ ./releases/`.
  3. [BUILD_27_FINAL_RELEASE_READINESS.md](file:///Users/vimaljayganthan/Documents/ToDo/docs/releases/BUILD_27_FINAL_RELEASE_READINESS.md) — Converted 1 dangling relative link (`../../releases/draft-release.json`, transient draft consumed on release) to inline code.
  4. [TASKLY_BUILD27_FINAL_PRODUCTION_READINESS.md](file:///Users/vimaljayganthan/Documents/ToDo/docs/releases/TASKLY_BUILD27_FINAL_PRODUCTION_READINESS.md) — Converted 4 dangling links (`releases/draft-release.json` ×2 and transient `android/app/build/outputs/apk/release/app-release.apk` ×2) to inline code (`0` broken links remaining across all `33` Markdown docs).

---

## 4. Duplicate Files Identified (`public/` SHA-256 Scan)

1. `public/manifest.json` == `public/manifest.webmanifest` (`762` B) — Intentional PWA compatibility pair cited across [vercel.json](file:///Users/vimaljayganthan/Documents/ToDo/vercel.json) and `tests/pwa.test.js`. **Retained.**
2. `public/apple-touch-icon-precomposed.png` == `public/apple-touch-icon.png` (`40,439` B) — Legacy pre-iOS 7 Safari fallback (`0` code/test refs). Flagged as optional cleanup.
3. `public/landing-cover.png` == `public/landing-hero.png` (`364,105` B) — Exact SHA-256 duplicate (`README.md:11` embeds `public/landing-hero.png`; `landing-cover.png` has `0` refs). **Preserved in Category C pending next web+APK release approval.**

---

## 5. Dependency Cleanup Audit (`package.json` & `package-lock.json`)

- **Usage Verification (`npm ls --depth=0`):** Every declared dependency (`express`, `@supabase/supabase-js`, `@google-cloud/firestore`, `@capacitor/core`, `@capacitor/android`, `@capacitor/ios`, `@capacitor/app`, `@capacitor/browser`, `@capacitor/keyboard`, `@capacitor/local-notifications`, `@capacitor/splash-screen`, `@capacitor/status-bar`, plus devDependency `@capacitor/cli`) has verified active usage in [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js), [taskStore.js](file:///Users/vimaljayganthan/Documents/ToDo/storage/taskStore.js), [app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js), [capacitor.settings.gradle](file:///Users/vimaljayganthan/Documents/ToDo/android/capacitor.settings.gradle), or [Package.swift](file:///Users/vimaljayganthan/Documents/ToDo/ios/App/CapApp-SPM/Package.swift). **Zero unused packages removed.**
- **`npm audit` Advisories (Read-Only):** `3` advisories (`glob` moderate, `minimatch` moderate, `tar` high — all Capacitor CLI tooling transitives, `0` critical). Not modified to avoid unapproved upgrades.

---

## 6. Source Code Audit (`server.js`, `api/`, `services/`, `storage/`, `public/`)

- Verified clean syntax (`node -c`) across all backend modules and `public/app.js`.
- Verified active callers across backend exports (`envConfig`, `versionService`, `habitStreakService`, `dailyReportScheduler`, `taskStore`, `smartListStore`, `supabaseSmartListAdapter`).
- Confirmed zero remaining hardcoded `/Users/` paths in application or script source code (`.env` `FIREBASE_SERVICE_ACCOUNT_PATH` is local-only and gitignored).

---

## 7. Tests Audit (`tests/`)

- Audited all `91` files (`90` `.test.js` suites + `release_artifacts.verify.js`). No empty, broken, or purely duplicate test files were found; all `91` files were preserved, including [supabase_cleanup_and_query_optimization.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/supabase_cleanup_and_query_optimization.test.js).

---

## 8. Environment Files & Security Findings (Values Never Inspected or Printed)

| File | Size | Key Names Only | Git Status | Finding |
| :--- | :--- | :--- | :--- | :--- |
| `.env` | `481 B` | `PORT`, `NODE_ENV`, `DATA_STORE`, `ENABLE_LOCAL_PREVIEW`, `SUPPORT_EMAIL_WORKFLOW_ENABLED`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `FIREBASE_SERVICE_ACCOUNT_PATH` | Ignored (`!!`) | Local runtime env (keep) |
| `.env.backup` | `197 B` | `PORT`, `NODE_ENV`, `DATA_STORE`, `ENABLE_LOCAL_PREVIEW`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Ignored (`!!`) | Older subset backup; preserved (Category C) |
| `.env.staging` | `895 B` | `PORT`, `NODE_ENV`, `TASKLY_ENV`, `TASKLY_ENV_FILE`, `TASKLY_EXPECTED_SUPABASE_REF`, `DATA_STORE`, `ENABLE_LOCAL_PREVIEW`, `SUPPORT_EMAIL_WORKFLOW_ENABLED`, `ENABLE_LOCAL_SCHEDULER`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Ignored (`!!`) | Isolated staging config (`dhuxdiqtxdogsmdbgpzd`, keep) |
| `.env.example` | `3,719 B` | Template placeholders (`PORT`, `NODE_ENV`, `DATA_STORE`, `ENABLE_LOCAL_PREVIEW`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, GCP keys) | Tracked | Safe template (keep) |

---

## 9. Storage Savings Summary

- **`android/`:** `176 MB (3,049 files)` → `66 MB (858 files)` (**`−110 MB`** / **`−2,191` files** net after rerunning unit tests)
- **`scripts/`:** `974.8 KB (58 files)` → `888.1 KB (42 files)` (**`−86.6 KB`** / **`−16` files** / `−2,033` lines)
- **OS & Xcode caches (`.DS_Store` + `ios/` `xcuserdata/`):** **`−18.8 KB`**
- **Total Verified Reclaimed Disk Space:** **`~110.1 MB`** without altering production code, assets, tests, or releases.

---

## 10. Post-Cleanup Verification Results

| Check | Outcome | Details |
| :--- | :--- | :--- |
| JavaScript Syntax Checks (`node -c`) | **PASS** | `server.js`, `api/index.js`, `public/app.js`, `services/*.js`, `storage/*.js`, `scripts/release-manager.js` exit `0` |
| JSON & Config Integrity (`vercel.json`, `capacitor.config.json`, manifests, `package*.json`) | **PASS** | All 8 JSON files valid |
| Markdown Link Check | **PASS** | `33` Markdown files scanned; **`0` broken links** |
| Capacitor Android Web Asset Parity | **PASS** | Core assets in `public/` match `android/app/src/main/assets/public/` (only expected `cordova*.js`, `preview-manifest.json`, and excluded `version-manifest.json` differ) |
| Supabase Cleanup Suite (`node --test tests/supabase_cleanup_and_query_optimization.test.js`) | **PASS** | **4 passed, 0 failed** |
| Full Node Suite (`npm test`) | **PASS** | **1,502 passed, 0 failed, 10 skipped** (`1,512` tests, `372` suites; 10 skips require Linux CI Postgres 16) |
| Release Artifact Binary Verification (`npm run test:release-artifacts`) | **PASS** | **6 passed, 0 failed** (Build 28.1, Build 28, Build 27, Build 25, Build 24 APKs + AAB intact) |
| Android Gradle Unit Tests (`./android/gradlew -p android :app:testDebugUnitTest --offline`) | **PASS** | **BUILD SUCCESSFUL** in `3s` (`135` tasks executed) |
| Docker Daemon Build | **NOT TESTED** | `docker` CLI not installed in local shell environment (verified via `.dockerignore` + CI) |

---

## 11. Deliberately Preserved Items (VS Code Control + Protected Data & Releases)

- **Five Pre-Existing VS Code Source Control Entries (100% Untouched):**
  - [TASKLY_PWA_AUDIT_FIX_REPORT.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_PWA_AUDIT_FIX_REPORT.md)
  - [TASKLY_REAL_BROWSER_PWA_VERIFICATION.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_REAL_BROWSER_PWA_VERIFICATION.md)
  - [TASKLY_SAFE_PRODUCTION_SETUP_REPORT.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_SAFE_PRODUCTION_SETUP_REPORT.md)
  - [TASKLY_VERCEL_INFRASTRUCTURE_AUDIT.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_VERCEL_INFRASTRUCTURE_AUDIT.md)
  - [prod_013_rls_initplan_and_index_optimization.sql](file:///Users/vimaljayganthan/Documents/ToDo/scripts/prod_013_rls_initplan_and_index_optimization.sql)
- All `50` files in `releases/` (Build 28 `v2.12.0` + Build 28.1 `v2.12.1` verified), `data/smart_lists.json` (`>= 1,500` lines test-enforced), `data/todos*.json`, `backups/staging/`, `.env*`, and `public/pet-theme-preview.html` (test-asserted).

---

## 12. Phase 10 & Category C Items Requiring Your Approval

1. **Unused Assets in `public/` (`~3.47 MB` total — recommended for your next Web+APK release PR so Capacitor assets & Build 28.1 SHA stay aligned):**
   - `public/intro-animation.mp4` (`2.96 MB`): `0` codebase/HTML/CSS/test references (removed intro video).
   - `public/landing-cover.png` (`364 KB`): `0` references and SHA-256 duplicate of `public/landing-hero.png` (`README.md:11`).
   - `public/preview-themes.html` (`49.4 KB`) & `public/theme-preview.html` (`56.4 KB`): `0` codebase/test references.
   - `public/apple-touch-icon-precomposed.png` (`40.4 KB`): SHA-256 duplicate of `public/apple-touch-icon.png`.
   - *(Note: Keep `public/assets/pets/*.svg` `34.8 KB` until the next APK build because `scripts/release-manager.js` `computeWebBundleSha256` hashes `public/assets/**` for Build 28.1 verification.)*
2. **`data/smart_lists.json` (`50.7 KB`):** Actively asserted by 2 test suites (`canonical_production_release_oauth.test.js` & `supabase_smart_list_adapter.test.js`) — **recommend keeping permanently**.
3. **`.env.backup` (`197 B`):** Older local subset of `.env` — safe to delete manually only if you no longer need a local backup.
4. **Proposed Migration `013` (`scripts/prod_013_rls_initplan_and_index_optimization.sql`) & 4 Untracked `reports/*.md`:** Keep separate from code PRs until you decide where to store or apply them.
5. **Local Git Cleanup Diff Review:** Review the `20` changed/deleted tracked files (`git status -s` / `git diff --stat`) before deciding whether to commit on a branch off `origin/main` (`e48b83d`).
