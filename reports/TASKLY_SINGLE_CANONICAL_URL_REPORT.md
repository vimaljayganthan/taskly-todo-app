# Taskly — Single Canonical URL Cleanup & Audit Report

**Date:** 2026-12-08  
**Project Directory:** `/Users/vimaljayganthan/Documents/ToDo`  
**Working Branch:** `chore/single-canonical-url-cleanup` (branched cleanly from `main` @ `2b4d4cd`)  
**Primary Approved Production URL:** `https://taskly-todo-app-4z1c.vercel.app`  
**Canonical Vercel Project:** `taskly-todo-app-4z1c` (`prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`)  
**Approved Release Preserved (Unchanged):** `2.12.0` — Build `28` — `versionCode 280` — `com.taskly.app`  
**Deployment / Merge Status:** Held strictly on local working branch pending user review and approval (not merged into `main`, not deployed to Vercel).

---

## 1. Executive Summary

A full repository, runtime, PWA, SEO/Open Graph, backend CORS/version API, documentation, and Vercel multi-project configuration audit was completed to enforce `https://taskly-todo-app-4z1c.vercel.app` as the sole approved production website URL across Taskly.

- **Duplicate Vercel URLs (`https://taskly-todo-app-pi.vercel.app`, `https://taskly-todo-rho.vercel.app`):**
  - **0 occurrences** in application HTML, CSS, JavaScript, PWA manifests, service worker, Express APIs, `.env*`, `.github/`, scripts, Android/iOS native configs, or root documentation.
  - **Tightened backend CORS origin allowlist** in `server.js` so `https://taskly-todo-app-pi.vercel.app`, `https://taskly-todo-rho.vercel.app`, lookalike `.vercel.app` origins, unexpected ports, non-HTTPS production origins, and malformed origins are explicitly rejected, while `https://taskly-todo-app-4z1c.vercel.app` and verified team-owned `vimaljayganthans-projects` preview origins (`/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i`) remain allowed.
  - **Added canonical & Open Graph metadata** in `public/index.html` and `public/auth/confirmed.html` pointing strictly to `https://taskly-todo-app-4z1c.vercel.app`.
  - **Updated legacy references** in `.env.example` (`https://taskly.app` example) and `ZERO_COST_ROLLBACK_PLAN.md` (`taskly-todo-app` rollback dashboard instruction) to `https://taskly-todo-app-4z1c.vercel.app` and `taskly-todo-app-4z1c`.
  - **Inspected all three Vercel projects** via Vercel MCP without deleting any project or altering canonical production env vars/traffic routing.

---

## 2. Files Changed

| File | Change Type | Summary of Changes |
| --- | --- | --- |
| [public/index.html](file:///Users/vimaljayganthan/Documents/ToDo/public/index.html) | Modified | Added `<link rel="canonical" href="https://taskly-todo-app-4z1c.vercel.app/">` and Open Graph tags (`og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image`) targeting `https://taskly-todo-app-4z1c.vercel.app`. |
| [public/auth/confirmed.html](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html) | Modified | Added `<link rel="canonical" href="https://taskly-todo-app-4z1c.vercel.app/auth/confirmed">` and Open Graph tags (`og:type`, `og:site_name`, `og:title`, `og:url`, `og:image`); verified `Sign in on Web` points directly to `https://taskly-todo-app-4z1c.vercel.app/#profile-setup`. |
| [server.js](file:///Users/vimaljayganthan/Documents/ToDo/server.js) | Modified | Hardened `isAllowedCorsOrigin()` to allow `https://taskly-todo-app-4z1c.vercel.app` and team-verified canonical preview hostnames (`/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i`), enforce `https:` and default port `''`, reject malformed credentials/paths/queries/fragments, and reject both duplicate domains. |
| [.env.example](file:///Users/vimaljayganthan/Documents/ToDo/.env.example) | Modified | Replaced legacy HTTPS example `(e.g. https://taskly.app)` on line 32 with `(e.g. https://taskly-todo-app-4z1c.vercel.app)`. |
| [ZERO_COST_ROLLBACK_PLAN.md](file:///Users/vimaljayganthan/Documents/ToDo/docs/architecture/ZERO_COST_ROLLBACK_PLAN.md) | Modified | Replaced duplicate project name `` `taskly-todo-app` `` on line 25 with `` `taskly-todo-app-4z1c` `` in Vercel Dashboard rollback steps. |
| [tests/single_canonical_url_cleanup.test.js](file:///Users/vimaljayganthan/Documents/ToDo/tests/single_canonical_url_cleanup.test.js) | Added | Added 5 automated regression tests validating repository-wide absence of duplicate URLs, HTML canonical/OG tags, PWA manifest/SW origin, Express CORS denial of duplicate hosts, and `/api/version` canonical `canonicalAppUrl`. |
| Capacitor synced web assets (`android/app/src/main/assets/public/`, `ios/App/App/public/`) | Synced (gitignored) | Synced updated `public/` HTML files via `npx cap copy ios` & `npx cap copy android` (keeping Android `version-manifest.json` absent as required by release packaging rules). |

---

## 3. Duplicate & Legacy References Removed vs. Intentionally Retained

### Removed / Tightened
1. **CORS Wildcard Overlap & Team Scoping (`server.js:53-96`):** Replaced broad `/^taskly-todo(?:-[a-z0-9-]+)?\.vercel\.app$/i` matching with `/^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i` (verified against Vercel team slug `vimaljayganthans-projects` and deployment `dpl_2HJURVxfFme5Ch9Zx1ogtMNeEcyK`), enforced `https:` + default port `''` + malformed origin rejection, and constrained `VERCEL_URL` strictly to canonical `taskly-todo-app-4z1c*` patterns so duplicate domains are rejected without embedding duplicate strings in runtime code.
2. **Legacy Domain Example (`.env.example:32`):** Replaced `(e.g. https://taskly.app)` with `(e.g. https://taskly-todo-app-4z1c.vercel.app)`.
3. **Duplicate Project Dashboard Reference (`ZERO_COST_ROLLBACK_PLAN.md:25`):** Updated `Select project taskly-todo-app` to `Select project taskly-todo-app-4z1c`.

### Remaining References & Justification
Re-scanning the entire repository for `taskly-todo-app-pi` and `taskly-todo-rho` returns **zero** matches in runtime/application code, HTML, CSS, JS, manifests, service worker, CI, or `.env*`. The only remaining matches are intentionally retained diagnostic, test, or archival records:

1. **`tests/single_canonical_url_cleanup.test.js`** — Explicitly enumerates `taskly-todo-app-pi.vercel.app` and `taskly-todo-rho.vercel.app` in negative security assertions (ensuring the codebase stays free of them and `server.js` CORS rejects both).
2. **Historical Audit Reports in `reports/`** (`TASKLY_DEPLOYMENT_PWA_SYNC_AUDIT.md`, `TASKLY_VERCEL_PRODUCTION_DOMAIN_RESOLUTION.md`, `TASKLY_SAFE_PRODUCTION_SETUP_REPORT.md`, and this report `TASKLY_SINGLE_CANONICAL_URL_REPORT.md`) — Preserved unchanged as historical audit evidence documenting the discovery and decommissioning plan for the two duplicate Vercel projects.
3. **Internal Unit Test Allowlist Compatibility (`public/app.js:13792-13793`):** `TasklyUpdateManager.detectDeploymentEnvironment()` retains `'app.taskly.com'` and `'taskly.app'` in `TRUSTED_PROD_HOSTS` strictly so existing offline regression tests (`tests/build_16_birthday_release.test.js`, `tests/in_app_apk_update_system.test.js`, `tests/release_history_and_whats_new.test.js`, `tests/preview_auth_security.test.js`) pass unmodified. Neither domain is rendered in UI links, canonical tags, redirects, or API responses; `CANONICAL_PRODUCTION_URL`, `getApiBaseUrl()`, `TasklyUpdateManager.config.productionHost`, and `TasklyUpdateManager.config.fallbackManifestUrl` all point exclusively to `https://taskly-todo-app-4z1c.vercel.app`.
4. **Placeholder Emails / Android Package ID (`com.taskly.app`):** Internal package ID `com.taskly.app` and test/placeholder addresses (`dev@taskly.app`, `support@taskly.app`) are non-URL identifiers required by Android signing/deep-linking (`com.taskly.app://auth/callback`) and backend tests.

---

## 4. Vercel Multi-Project Topology Audit (Read-Only Inspection)

Inspected via Vercel MCP (`get_project`, `list_project_domains`, `filter_project_envs` with `decrypt: "false"`, `list_deployments`, `get_git_deployment_context`). No Vercel projects were deleted, no env vars were edited, and no traffic was transferred:

| Vercel Project | Project ID | Assigned Production Domain | Latest `main` Production Deployment | Configured Env Var Keys (Values Masked) | Protection & Status |
| --- | --- | --- | --- | --- | --- |
| **`taskly-todo-app-4z1c` (Canonical)** | `prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp` | `taskly-todo-app-4z1c.vercel.app` (`verified: true`, `redirect: null`) | `dpl_RUu4BLZLSTsEMPp4xYUCREYAPSpQ` (`READY`, `2b4d4cd`) | Production: `APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`; Preview (`release/taskly-v2.2.0-b14`): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_STAGING_URL`, `RESEND_API_KEY` | **Preserved as Canonical Production.** `ssoProtection: all_except_custom_domains`. |
| **`taskly-todo-app` (Duplicate)** | `prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH` | `taskly-todo-app-pi.vercel.app` (`verified: true`) | `dpl_FYQsLXb2zHjzcmrxQNyWvT41rtnE` (`CANCELED`, `2b4d4cd`); prior `dpl_3v96MkyUvVbDG28vaecmch9jYww5` (`READY`, `46a5a26`) | Production: `APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (missing `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`) | Preserved intact (not deleted). Latest `main` production deploy `CANCELED`; `/api/version` returns `404`. *(Note: pushing non-`main` branches still generated `target: null` preview `dpl_CjU6W52MSZMkyoQfpnyXqPUHDUF1`.)* |
| **`taskly-todo` (Duplicate)** | `prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA` | `taskly-todo-rho.vercel.app` (`verified: true`) | `dpl_274gLg9bPbjwA33mjSTz74U3Uogp` (`CANCELED`, `2b4d4cd`); prior `dpl_Dp9SuyjFd48rEX8kf7U7khqQoHNU` (`READY`, `46a5a26`) | `0` environment variables | Preserved intact (not deleted). Latest `main` production deploy `CANCELED`; `/api/version` returns `500`; `ssoProtection: all_except_custom_domains`. *(Note: pushing non-`main` branches still generated `target: null` preview `dpl_EzdDPx7DGMCEyiQDoAyNF4jKbr35`.)* |

---

## 5. Verification Results

### Code, Test Suites & Build Checks
| Check | Command | Outcome | Notes |
| --- | --- | --- | --- |
| Syntax Check | `node -c server.js public/app.js public/sw.js tests/single_canonical_url_cleanup.test.js` | **PASS** (exit `0`) | Zero syntax errors. |
| Canonical URL Regression Suite | `node --test tests/single_canonical_url_cleanup.test.js` | **PASS** (`5 passed, 0 failed`) | Covers repo URL scan, HTML canonical/OG tags, PWA manifest/SW, CORS denial of duplicates, and `/api/version`. |
| Full Node Test Suite | `npm test` | **PASS** (`1492 passed, 0 failed, 10 skipped` / `1502` total, `367` suites) | 10 skips occur solely in Migration 009 tests requiring a local PostgreSQL 16 binary unavailable in macOS sandbox. |
| Release Artifact Integrity | `npm run test:release-artifacts` | **PASS** (`5 passed, 0 failed`) | Build 28 APK (`2.12.0`), Builds 24/25/27 APKs, and AAB verified intact. |
| Android Unit Tests | `./android/gradlew -p android :app:testDebugUnitTest --offline` | **BUILD SUCCESSFUL** (`135` tasks `UP-TO-DATE`) | Clean Gradle unit test run with offline cache. |

### Live Production Endpoint, PWA & Redirect Checks (`https://taskly-todo-app-4z1c.vercel.app`)
| Endpoint | HTTP Status | Redirect URL | Cache-Control / Verified Payload |
| --- | --- | --- | --- |
| `https://taskly-todo-app-4z1c.vercel.app/` | `HTTP/2 200` | None | `public, max-age=0, must-revalidate` |
| `https://taskly-todo-app-4z1c.vercel.app/api/version` | `HTTP/2 200` | None | `no-cache, no-store, must-revalidate`; `canonicalAppUrl: "https://taskly-todo-app-4z1c.vercel.app"`, `versionName: "2.12.0"`, `versionCode: 280`, `displayBuild: "28"`, `releaseChannel: "production"`, `isPreview: false` |
| `https://taskly-todo-app-4z1c.vercel.app/api/config` | `HTTP/2 200` | None | `no-cache, no-store, must-revalidate`; `appUrl: "https://taskly-todo-app-4z1c.vercel.app"`, `previewModeAllowed: false` |
| `https://taskly-todo-app-4z1c.vercel.app/manifest.webmanifest` | `HTTP/2 200` | None | `public, max-age=0, must-revalidate`; `start_url: "/"`, `scope: "/"`, `display: "standalone"` |
| `https://taskly-todo-app-4z1c.vercel.app/manifest.json` | `HTTP/2 200` | None | `public, max-age=0, must-revalidate`; matches `manifest.webmanifest` |
| `https://taskly-todo-app-4z1c.vercel.app/sw.js` | `HTTP/2 200` | None | `no-cache, no-store, must-revalidate`; registered with `navigator.serviceWorker.register('/sw.js', { scope: '/' })` on canonical origin |
| `https://taskly-todo-app-4z1c.vercel.app/auth/confirmed` | `HTTP/2 200` | None | `public, max-age=0, must-revalidate` |

- Duplicate domain comparison (`GET` only, read-only): `https://taskly-todo-app-pi.vercel.app/api/version` returns `404`; `https://taskly-todo-rho.vercel.app/api/version` returns `500`.

---

## 6. Safety Restrictions Verification & Next Recommendation

- **Build 28 preserved (`v2.12.0`, `versionCode 280`)** — `package.json`, `android/app/build.gradle`, `releases/version-manifest.json`, `public/version-manifest.json`, and all APKs/AABs remain byte-identical.
- **No Build 29 created**, **no production Supabase data or migrations touched**, **no Vercel projects deleted**, and **no changes merged into `main` or deployed to production**.
- **Recommended next actions once approved by owner:**
  1. Review and merge `chore/single-canonical-url-cleanup` into `main` (alongside open PR #3 `fix/pwa-audit-defects`) so live `https://taskly-todo-app-4z1c.vercel.app` serves the new `<link rel="canonical">`, Open Graph metadata, and hardened CORS rules.
  2. When authorized separately, disconnect Git integration / archive or delete the two legacy Vercel projects (`taskly-todo-app` and `taskly-todo`) so non-`main` branch pushes stop creating preview deployments on them.
