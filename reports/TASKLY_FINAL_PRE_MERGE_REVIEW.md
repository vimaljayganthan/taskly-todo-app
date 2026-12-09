# Taskly — Final Pre-Merge Code Review (`chore/single-canonical-url-cleanup`)

**Review Date:** 2026-12-08  
**Project Directory:** `/Users/vimaljayganthan/Documents/ToDo`  
**Review Branch:** `chore/single-canonical-url-cleanup`  
**Base Branch:** `main` (`2b4d4cd1a15b883ad030238c944ed3e164e6c244`)  
**Primary Production URL:** `https://taskly-todo-app-4z1c.vercel.app`  
**Canonical Vercel Project:** `taskly-todo-app-4z1c` (`prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`)  
**Current Production Release (Unchanged):** `2.12.0` — Build `28` — `versionCode 280` — `com.taskly.app`  
**Final Recommendation:** **APPROVED TO MERGE** *(owner-authorized CORS & test scanner hardening applied and verified)*

---

## 1. Branch, Commit, and PR #3 Verification

- **Current branch (`git branch --show-current`):** `chore/single-canonical-url-cleanup`
- **Branch `HEAD` SHA (`git rev-parse HEAD`):** `2b4d4cd1a15b883ad030238c944ed3e164e6c244` (identical to `main` — all cleanup edits are currently **uncommitted in the working tree**).
- **Base `main` SHA (`git rev-parse main`):** `2b4d4cd1a15b883ad030238c944ed3e164e6c244`
- **PR #3 (`fix/pwa-audit-defects` -> `main`):** Verified separate and untouched via `gh pr view 3`:
  - URL: `https://github.com/vimaljayganthan/taskly-todo-app/pull/3`
  - State: `OPEN` (`mergeable: MERGEABLE`)
  - Head OID: `6a41a5e5a43325302c97ed7bbb46a42edc607684`
  - Changed files: `public/app.js` (`+249/-127`), `public/index.html` (`+1/-1` at line 883 `<svg>`), `tests/pwa_audit_defects_fix.test.js` (`+490`)
  - Merge compatibility: `chore/single-canonical-url-cleanup` edits `public/index.html` lines `14-22` (`<head>`), which does not overlap PR #3's line `883` edit.
- **Release & secret protection:** `git diff main -- releases/ package.json android/app/build.gradle public/version-manifest.json public/release-history.json public/preview-manifest.json public/sw.js public/manifest.json public/manifest.webmanifest public/app.js` is empty; no secrets or release artifacts were modified.

---

## 2. Complete Changed-File List (Working Tree vs. `main`)

### Intended Cleanup Scope (`5` modified, `1` added test, `2` review/cleanup reports)
| Path | Status | Diff Size | Purpose |
| --- | --- | --- | --- |
| [public/index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) | Modified | `+8 / -0` | Added `<link rel="canonical">` and Open Graph `og:*` metadata pointing to `https://taskly-todo-app-4z1c.vercel.app/`. |
| [public/auth/confirmed.html](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html) | Modified | `+6 / -0` | Added `<link rel="canonical">` and Open Graph `og:*` metadata pointing to `https://taskly-todo-app-4z1c.vercel.app/auth/confirmed`. |
| [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js) | Modified | Hardened CORS | Hardened `isAllowedCorsOrigin()` to team-owned preview regex `/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i` with HTTPS/port/userinfo/subpath checks and `[::1]` dev hostname fix. |
| [.env.example](file:///Users/vimaljayganthan/Documents/ToDo/.env.example) | Modified | `+1 / -1` | Updated HTTPS URL example from `https://taskly.app` to `https://taskly-todo-app-4z1c.vercel.app`. |
| [ZERO_COST_ROLLBACK_PLAN.md](file:///Users/vimaljayganthan/Documents/ToDo/docs/architecture/ZERO_COST_ROLLBACK_PLAN.md) | Modified | `+1 / -1` | Updated Vercel dashboard project reference from `taskly-todo-app` to `taskly-todo-app-4z1c`. |
| [tests/single_canonical_url_cleanup.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/single_canonical_url_cleanup.test.js) | Untracked (New) | Expanded regression suite | Repository scan (including `.java`/`.kt`/`.swift`/`.plist`/`.pbxproj`/`Dockerfile`), canonical/OG tags, PWA manifest/SW, strict CORS lookalike/port/scheme/duplicate denial, `/api/version`. |
| [reports/TASKLY_SINGLE_CANONICAL_URL_REPORT.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_SINGLE_CANONICAL_URL_REPORT.md) | Untracked (New) | Report | Cleanup implementation & audit report. |
| [reports/TASKLY_FINAL_PRE_MERGE_REVIEW.md](file:///Users/vimaljayganthan/Documents/ToDo/reports/TASKLY_FINAL_PRE_MERGE_REVIEW.md) | Untracked (New) | Report | This independent pre-merge review report. |

### Pre-Existing Unrelated Untracked Files in Working Tree (Must Not Be Accidentally Swept Into Merge Commit)
- `reports/TASKLY_PWA_AUDIT_FIX_REPORT.md`
- `reports/TASKLY_REAL_BROWSER_PWA_VERIFICATION.md`
- `reports/TASKLY_SAFE_PRODUCTION_SETUP_REPORT.md`

*(Gitignored synced Capacitor web assets under `android/app/src/main/assets/public/` and `ios/App/App/public/` were also updated cleanly without affecting tracked files.)*

---

## 3. Categorized Review Findings

### Critical
- **None.**

### High
- **None.**

### Medium
- **None remaining** *(owner authorized committing the 8 cleanup files cleanly on `chore/single-canonical-url-cleanup`, leaving the 3 pre-existing `reports/*.md` files untracked).*

### Low
1. **[Low — Resolved] CORS Hostname Prefix Scope & Test Scanner Extensions ([server.js:53-98](file:///Users/vimaljayganthan/Documents/ToDo/server.js#L53-L98), [tests/single_canonical_url_cleanup.test.js:15-45](file:///Users/vimaljayganthan/Documents/ToDo/tests/single_canonical_url_cleanup.test.js#L15-L45))**
   - Verified team slug `vimaljayganthans-projects` via Vercel MCP (`get_team`, `dpl_2HJURVxfFme5Ch9Zx1ogtMNeEcyK`, `dpl_RUu4BLZLSTsEMPp4xYUCREYAPSpQ`) and restricted preview CORS matching to `/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i` with `parsed.port === ''`, `https:` protocol, userinfo/subpath/query/hash rejection, `VERCEL_URL` validation, and `[::1]` loopback support. Expanded `tests/single_canonical_url_cleanup.test.js` with lookalike, unexpected port, non-HTTPS, malformed origin, and native/Dockerfile scan checks.

2. **[Low — Auth Confirmation Link in Preview Environments ([public/auth/confirmed.html:277](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html#L277))]**
   - In `panel-success`, `#btn-web-signin` links directly to `https://taskly-todo-app-4z1c.vercel.app/#profile-setup`, whereas `panel-expired` (line 297) and `panel-error` (line 316) link relatively to `/#profile-setup`. Intentional for canonical web enforcement; non-blocking.

### Informational
5. **[Informational — Legacy Test Hostnames Preserved ([public/app.js:13792-13793](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L13792-L13793))]**
   - `'app.taskly.com'` and `'taskly.app'` remain inside `TRUSTED_PROD_HOSTS` in `TasklyUpdateManager.detectDeploymentEnvironment()` so existing regression tests (`build_16_birthday_release.test.js`, `in_app_apk_update_system.test.js`, `release_history_and_whats_new.test.js`) stay passing. Not exposed in any UI link, canonical tag, or redirect.
6. **[Informational — Duplicate Vercel Projects Still Generate `target: null` Previews on Non-`main` Branch Pushes]**
   - Because `taskly-todo-app` (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`) and `taskly-todo` (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`) remain Git-connected to `vimaljayganthan/taskly-todo-app`, `main` production deploys are blocked/canceled (`2b4d4cd`), while non-`main` branch pushes still emit `READY` `target: null` preview deployments on Vercel until disconnected/deleted under a separate owner authorization.
7. **[Informational — Live Production Pre-Merge State]**
   - Live `https://taskly-todo-app-4z1c.vercel.app/` still serves `main` (`2b4d4cd`), so `hasCanonical=false` and Open Graph tags are not yet live until this cleanup branch is committed, merged into `main`, and deployed.

---

## 4. Detailed CORS Security Analysis ([server.js:37-91](file:///Users/vimaljayganthan/Documents/ToDo/server.js#L37-L91))

- **Canonical Origin (`https://taskly-todo-app-4z1c.vercel.app`):** Accepted via exact match and `getCanonicalAppUrl()`. Sets `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials: true`, and `Vary: Origin`.
- **Verified Team Preview Pattern (`/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i`):** Matches actual preview URLs/aliases (`dpl_2HJURVxfFme5Ch9Zx1ogtMNeEcyK`, `dpl_QDibWefLRyamPXDWLbjyXvX9YK4w`, `dpl_RUu4BLZLSTsEMPp4xYUCREYAPSpQ`) owned by team `vimaljayganthans-projects`, requiring `https:` and default port `''`.
- **Rejected Origins:** Both duplicate domains (`taskly-todo-app-pi.vercel.app`, `taskly-todo-rho.vercel.app`) and their team aliases, lookalike third-party `.vercel.app` projects (`taskly-todo-app-4z1c-evil.vercel.app`), suffix attacks, unexpected ports (`:8443`, `:3000`), non-HTTPS production origins, malformed credentials/paths/queries/fragments, and `http://localhost:3000` in production.
- **Preserved Integrations:** Capacitor (`capacitor://localhost`, `ionic://localhost`, `https://localhost`, `http://localhost`) and non-prod loopback (`localhost`, `127.0.0.1`, `[::1]`).

---

## 5. Canonical Metadata & PWA Findings

- **[public/index.html:16-22](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html#L16-L22):** Declares single `<link rel="canonical" href="https://taskly-todo-app-4z1c.vercel.app/">` and non-conflicting Open Graph metadata (`og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image` -> `https://taskly-todo-app-4z1c.vercel.app/icon-512.png`). No duplicate `<link rel="canonical">` tags or viewport/theme breakages. Does not alter relative manifest/icon/stylesheet/script paths (`preview`, `localhost`, and Capacitor assets remain intact).
- **[public/auth/confirmed.html:7-12](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html#L7-L12):** Declares single `<link rel="canonical" href="https://taskly-todo-app-4z1c.vercel.app/auth/confirmed">` and matching Open Graph metadata.
- **PWA Manifest & Service Worker:**
  - [public/manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/manifest.json) and [public/manifest.webmanifest](file:///Users/vimaljayganthan/Documents/ToDo/public/manifest.webmanifest) are byte-identical JSON files with `"start_url": "/"`, `"scope": "/"`, `"display": "standalone"`.
  - [public/app.js:3302](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L3302) registers `'/sw.js'` with `{ scope: '/' }` (guarded off on native Capacitor via `isNativeApp()`), binding cleanly to `https://taskly-todo-app-4z1c.vercel.app` in production.
  - [public/sw.js](file:///Users/vimaljayganthan/Documents/ToDo/public/sw.js) uses `taskly-pwa-v2.12.0` cache and strictly skips `/api/*`, `*.supabase.co`, `/auth/v1/*`, `/rest/v1/*`, and OAuth query/hash params.

---

## 6. Authentication & Capacitor Compatibility Findings

- **Confirmation flow ([public/auth/confirmed.html](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html)):** Verification uses `/api/config` (`fetch('/api/config', { cache: 'no-store' })`) and `/vendor/supabase.js` on the served origin ( supporting `token_hash` OTP, `code` PKCE, and `access_token`), then exposes `Sign in on Web` (`https://taskly-todo-app-4z1c.vercel.app/#profile-setup`) and `Open Taskly App` (`com.taskly.app://`).
- **OAuth / Recovery / Session Restoration ([public/app.js](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js)):** `getOAuthRedirectUrl()` (`542-582`) preserves `com.taskly.app://auth/callback` on native Capacitor, `localhost` locally, Vercel preview origin on preview hosts (for PKCE `code_verifier` continuity), and `CANONICAL_PRODUCTION_URL` (`https://taskly-todo-app-4z1c.vercel.app`) in production. `server.js` and `public/index.html` changes do not alter session restoration or password recovery tokens (`#access_token=...`).
- **Capacitor Asset Parity Verified (`MD5` Exact Match):**
  - `public/index.html`, `android/app/src/main/assets/public/index.html`, `ios/App/App/public/index.html`: `1a064bf2a4caab5046779cea4bb80213`
  - `public/auth/confirmed.html`, `android/app/src/main/assets/public/auth/confirmed.html`, `ios/App/App/public/auth/confirmed.html`: `3e9e70c3d0e64bdaa69c01e7c011df9c`
  - `public/app.js`, `android/app/src/main/assets/public/app.js`, `ios/App/App/public/app.js`: `5043a0d2919092af8ad55079adf71eea`
  - `android/app/src/main/assets/public/version-manifest.json` remains absent as required.

---

## 7. Independent Test Results & Skipped-Test Explanations

| Suite / Command | Observed Result | Baseline Comparison | Notes |
| --- | --- | --- | --- |
| `node -c server.js public/app.js public/sw.js tests/single_canonical_url_cleanup.test.js` | **Exit 0** | Matches | Valid syntax across modified & test files. |
| `node --test tests/single_canonical_url_cleanup.test.js` | **5 passed, 0 failed** (`1` suite) | Matches baseline (`5` passed) | Repo duplicate scan, canonical/OG tags, PWA manifest/SW, CORS denial, `/api/version`. |
| `npm test` | **1,492 passed, 0 failed, 10 skipped** (`1,502` total, `367` suites) | Exact match (`1,492 / 0 / 10`) | All `10` skipped tests are explicit `t.skip(...)` calls in [tests/support_ticket_security_hardening.test.js:290-528](file:///Users/vimaljayganthan/Documents/ToDo/tests/support_ticket_security_hardening.test.js#L290-L528) requiring a local PostgreSQL 16 binary for Migrations 007 + 009 (`pgUnavailableReason` in local macOS sandbox). Covered in GitHub Ubuntu CI when pushed. |
| `npm run test:release-artifacts` | **5 passed, 0 failed** (`1` suite) | Exact match (`5` passed) | Build 28 APK (`v2.12.0`), Builds 24/25/27 APKs, and AAB verified intact against SHA-256 and signing certs. |
| `./android/gradlew -p android :app:testDebugUnitTest --offline` | **BUILD SUCCESSFUL** (`135` tasks `UP-TO-DATE`) | Matches | Android Java unit tests compile and pass offline. |
| All-text-file duplicate domain scan (`grep -rnI -E "taskly-todo-app-pi\|taskly-todo-rho"`) | **0 runtime/config matches** | Verified | Only matches exist in negative assertions (`tests/single_canonical_url_cleanup.test.js`) and `reports/*.md` audit docs. |

---

## 8. Read-Only Production Verification (`https://taskly-todo-app-4z1c.vercel.app`)

Verified via read-only `fetch(..., { redirect: 'manual' })` requests against unmodified live production (`2b4d4cd`):

| Endpoint | HTTP Status | Redirected / `Location` | `Cache-Control` | Key Observed Values |
| --- | --- | --- | --- | --- |
| `/` | `200` | `false` / `none` | `public, max-age=0, must-revalidate` | `len=198217`, `hasPi=false`, `hasRho=false`, `hasCanonical=false` *(expected until branch is merged & deployed)* |
| `/api/version` | `200` | `false` / `none` | `no-cache, no-store, must-revalidate` | `versionName: "2.12.0"`, `versionCode: 280`, `displayBuild: "28"`, `releaseChannel: "production"`, `isPreview: false`, `canonicalAppUrl: "https://taskly-todo-app-4z1c.vercel.app"`, `latestApproved: 2.12.0 / 280` |
| `/api/config` | `200` | `false` / `none` | `no-cache, no-store, must-revalidate` | `hasSupabaseUrl: true`, `hasAnonKey: true`, `appUrl: "https://taskly-todo-app-4z1c.vercel.app"`, `previewModeAllowed: false` |
| `/manifest.webmanifest` | `200` | `false` / `none` | `public, max-age=0, must-revalidate` | `start_url: "/"`, `scope: "/"`, `display: "standalone"` |
| `/manifest.json` | `200` | `false` / `none` | `public, max-age=0, must-revalidate` | `start_url: "/"`, `scope: "/"`, `display: "standalone"` |
| `/sw.js` | `200` | `false` / `none` | `no-cache, no-store, must-revalidate` | `CACHE_NAME = 'taskly-pwa-v2.12.0'` |
| `/auth/confirmed` | `200` | `false` / `none` | `public, max-age=0, must-revalidate` | `len=20186`, `hasPi=false`, `hasRho=false`, `hasCanonical=false` *(expected until deployed)* |

---

## 9. Manual Testing Limitations

1. **Live Authenticated E2E Sign-Up / Confirmation / OAuth / Password Recovery:** Cannot be exercised end-to-end against production Supabase accounts under strict read-only rules; live auth token exchange, email confirmation click-through on `https://taskly-todo-app-4z1c.vercel.app/auth/confirmed`, and Google OAuth PKCE return must be spot-checked after deployment if desired.
2. **PostgreSQL 16 Migration 007/009 Database Suite (`10` skipped tests):** Local macOS sandbox lacks PostgreSQL 16; requires GitHub Actions Ubuntu CI runner after pushing `chore/single-canonical-url-cleanup`.
3. **Post-Deploy Crawler / Link Preview Verification:** Live `og:image`, `og:url`, and `<link rel="canonical">` meta rendering on `https://taskly-todo-app-4z1c.vercel.app` can only be observed after merge to `main` and Vercel production deployment.

---

## 10. Final Recommendation

**APPROVED TO MERGE**

All CORS hardening and test scanner updates have been applied and verified cleanly (`5/5` canonical tests, `1,492` passed / `10` PG-16 skipped in `npm test`, `5/5` release artifact tests, and `Gradle :app:testDebugUnitTest`), leaving zero unresolved Critical, High, or Medium findings. Ready to commit strictly the 8 approved files on `chore/single-canonical-url-cleanup`, push to `origin`, and open a PR targeting `main` while holding merge and deployment for human approval and CI.
