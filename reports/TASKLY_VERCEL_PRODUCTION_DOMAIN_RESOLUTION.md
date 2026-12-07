# Taskly — Final Vercel Production Domain Resolution Report

**Investigation Date:** 2026-12-08  
**Repository:** `vimaljayganthan/taskly-todo-app` (`main` @ `46a5a26`)  
**Vercel Team:** `vimaljayganthan's projects` (`team_peSsxMDVqIbtIbU1rk2liX82`, `hobby` plan)  
**Safety Compliance:** Strictly read-only inspection against Vercel, GitHub, and live endpoints; zero projects deleted, zero DNS/domain/GitHub changes, zero new releases published, zero env values decrypted or exposed.

---

## 1. Executive Conclusions

- **Actual Canonical Production Project:** **`taskly-todo-app-4z1c`** (`prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`)
- **Actual Permanent Production URL:** **`https://taskly-todo-app-4z1c.vercel.app`**
- **Is `https://taskly-todo-app-4z1c.vercel.app` a deployment-specific preview URL?**  
  **No.** It is the verified permanent production domain alias for project `taskly-todo-app-4z1c` (`verified: true`, `redirect: null`). By contrast, `taskly-todo-app-4z1c-bdyemdyyc-vimaljayganthans-projects.vercel.app` is the immutable per-deployment URL for deployment `dpl_HwVDqoTU6iRBdCc3BsAE4okggCbg`.
- **Safe Candidates for Eventual Cleanup (Requires Explicit Approval):**
  1. **`taskly-todo`** (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`, `https://taskly-todo-rho.vercel.app`) — **0 environment variables**, `/api/config` returns `hasSupabaseUrl: false`, `/api/version` returns HTTP `500` (`{"error":"Database connection error"}`). Immediate cleanup candidate once approved.
  2. **`taskly-todo-app`** (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`, `https://taskly-todo-app-pi.vercel.app`) — **incomplete environment variables** (`APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` only; **missing** `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET`), `ssoProtection` disabled, and triggers `vercel_preview` fallback in client code because its hostname is not the canonical host. Safe cleanup candidate after confirming no external bookmarks or OAuth redirect entries depend on `taskly-todo-app-pi.vercel.app`.

---

## 2. Three-Project Vercel Comparison Table

*(Environment variables were inspected with `decrypt: "false"` — keys and target scopes only; zero values or secrets were decrypted or read.)*

| Project | Production Domain | Git Branch | Latest Production Deployment | Environment Configuration | Recommendation |
|---|---|---|---|---|---|
| `taskly-todo-app-4z1c` (`prj_B0xZEDfa4aHQLZtl4aO3b122J0Tp`) | `https://taskly-todo-app-4z1c.vercel.app` (`verified: true`; git-main alias `taskly-todo-app-4z1c-git-main-vimaljayganthans-projects.vercel.app`) | `main` (`vimaljayganthan/taskly-todo-app`) | `dpl_HwVDqoTU6iRBdCc3BsAE4okggCbg` (`READY`, `46a5a26`, `taskly-todo-app-4z1c-bdyemdyyc-vimaljayganthans-projects.vercel.app`) | **Complete Production Config (9 entries):** Production (`5`): `APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`. Preview (`4`, scoped to `release/taskly-v2.2.0-b14`): `RESEND_API_KEY`, `SUPABASE_URL`, `SUPABASE_STAGING_URL`, `SUPABASE_ANON_KEY`. Live `/api/config` reports `appUrl: https://taskly-todo-app-4z1c.vercel.app`. | **KEEP — Canonical Production Project** |
| `taskly-todo-app` (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`) | `https://taskly-todo-app-pi.vercel.app` (`verified: true`; git-main alias `taskly-todo-app-git-main-vimaljayganthans-projects.vercel.app`) | `main` (`vimaljayganthan/taskly-todo-app`) | `dpl_3v96MkyUvVbDG28vaecmch9jYww5` (`READY`, `46a5a26`, `taskly-todo-468rtqd6n-vimaljayganthans-projects.vercel.app`) | **Incomplete (3 entries):** `APP_URL` (`production`), `SUPABASE_URL` (`production, preview`), `SUPABASE_ANON_KEY` (`production, preview`). Missing `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET`. Live `/api/config` reports `appUrl: https://taskly-todo-app-pi.vercel.app`. `ssoProtection: false`. | **Candidate for Eventual Cleanup** (disconnect Git / archive or delete after verifying zero external links) |
| `taskly-todo` (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`) | `https://taskly-todo-rho.vercel.app` (`verified: true`; git-main alias `taskly-todo-git-main-vimaljayganthans-projects.vercel.app`) | `main` (`vimaljayganthan/taskly-todo-app`) | `dpl_Dp9SuyjFd48rEX8kf7U7khqQoHNU` (`READY`, `46a5a26`, `taskly-todo-6s6cmwjuj-vimaljayganthans-projects.vercel.app`) | **Unconfigured (0 entries):** Zero production or preview env vars. Live `/api/config` reports `supabaseUrl: false`, `anonKey: false`; unconfigured routes hit DB error (`500`). | **Candidate for Eventual Cleanup** (disconnect Git / delete immediately upon approval) |

---

## 3. Evidence Proving `taskly-todo-app-4z1c` Is Canonical (Beyond Naming)

1. **Deployment History Parity Across All Three Projects:**  
   All three projects were linked to the same GitHub repository `vimaljayganthan/taskly-todo-app` on creation (`taskly-todo-app` at `1793513945179`, `taskly-todo` at `1793514022230`, and `taskly-todo-app-4z1c` ~38 minutes later at `1793516242651`) and therefore built identical historical commits on `main` (`46a5a26`, `7187807`, `52f4592`, `cac8906`, `8550c68`, `9f402df`, back through `738aff1`). Every Git push currently creates 3 parallel Vercel builds.
2. **Environment Variable Completeness:**  
   Only `taskly-todo-app-4z1c` possesses all five required production variables (`APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`) needed for authenticated user routes, admin/service operations, and scheduled cron execution (`/api/cron/daily-reports` in [vercel.json](file:///Users/vimaljayganthan/Documents/ToDo/vercel.json)).
3. **Codebase, OAuth, and Native Android Client Affinity:**  
   - Native Android API base routing ([app.js:37](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L37)): hardcodes `'https://taskly-todo-app-4z1c.vercel.app'`.
   - OAuth redirect resolution & canonical origin ([app.js:510-537](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L510-L537)): defines `CANONICAL_PRODUCTION_URL = 'https://taskly-todo-app-4z1c.vercel.app'`.
   - Update manager production host & fallback manifest ([app.js:12680-12684](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L12680-L12684), [app.js:13711](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L13711)): classifies only `taskly-todo-app-4z1c.vercel.app`, `app.taskly.com`, and `taskly.app` as `production_web`. Accessing `taskly-todo-app-pi.vercel.app` or `taskly-todo-rho.vercel.app` falls through to `vercel_preview`.
   - Email confirmation redirect page ([confirmed.html:277](file:///Users/vimaljayganthan/Documents/ToDo/public/auth/confirmed.html#L277)) and CORS origin checks ([server.js:48,290](file:///Users/vimaljayganthan/Documents/ToDo/server.js#L48)) point exclusively to `https://taskly-todo-app-4z1c.vercel.app`.
4. **Live Config Verification:**  
   Live `GET https://taskly-todo-app-4z1c.vercel.app/api/config` returns `200` with `appUrl: "https://taskly-todo-app-4z1c.vercel.app"`, `hasSupabaseUrl: true`, and `hasAnonKey: true`.

---

## 4. PWA Origin, Manifest, Scope & Service Worker Architecture

- **PWA Origin Binding:** Installed PWAs bind Service Worker registration, `CacheStorage` (`taskly-pwa-v2.12.0`), IndexedDB/localStorage, and OAuth PKCE state per origin. Consolidating on `https://taskly-todo-app-4z1c.vercel.app` ensures all web and PWA installs share one origin without cache fragmentation or false `vercel_preview` routing.
- **Manifest (`start_url`, `scope`, `display`):** Both [manifest.webmanifest](file:///Users/vimaljayganthan/Documents/ToDo/public/manifest.webmanifest) (referenced by `public/index.html`) and [manifest.json](file:///Users/vimaljayganthan/Documents/ToDo/public/manifest.json) specify:
  - `"start_url": "/"`
  - `"scope": "/"`
  - `"display": "standalone"`
- **Service Worker Registration & Update Behavior:**
  - [app.js:3126-3306](file:///Users/vimaljayganthan/Documents/ToDo/public/app.js#L3126-L3306) registers `/sw.js` with `{ scope: '/' }` (`isNativeApp()` excluded), runs `registration.update()` on load, `visibilitychange` (`visible`), `focus`, `online`, and a 60-minute timer, sends `SKIP_WAITING` on `updatefound` / waiting worker, and executes a guarded single reload on `controllerchange` (10-second loop guard, deferred if editing or task/backup/SmartLists sync mutations are in flight).
  - [sw.js](file:///Users/vimaljayganthan/Documents/ToDo/public/sw.js) uses Network-First for core HTML/JS/CSS shell assets (falling back to cache if offline or if upstream returns `>= 400`), Stale-While-Revalidate for static icons/media/sounds, and strict bypasses for `/api/*`, OAuth callbacks, `/releases/*`, `*-manifest.json`, `/release-history.json`, `/sw.js`, and `.apk`.

---

## 5. Live Production Verification Results (`https://taskly-todo-app-4z1c.vercel.app`)

Direct read-only HTTPS checks ran against the currently deployed `main` commit (`46a5a26`, *prior to deploying the local audit working tree*):

| Check | Endpoint / Method | Observed Result |
|---|---|---|
| Application Loads & HTML Served | `GET /` | **HTTP `200`** (`text/html`, `198384` bytes, `<title>` present). Note: currently deployed `46a5a26` serves `Cache-Control: public, max-age=86400` via Express `maxAge: '1d'` — resolved locally in `server.js` (`max-age=0, must-revalidate`), awaiting approved deployment. |
| Production Backend Health | `GET /api/health` | **HTTP `200`**: `{"status":"UP","service":"taskly-backend","version":"2.12.0","environment":"production"}` |
| `/api/version` Metadata | `GET /api/version` | **HTTP `404`** (`{"error":"Endpoint not found"}`) on live `46a5a26` because `GET /api/version` and [versionService.js](file:///Users/vimaljayganthan/Documents/ToDo/services/versionService.js) currently reside only in the local working tree and have not been deployed yet. |
| Release History & Approved Manifest | `GET /version-manifest.json`, `GET /release-history.json` | **HTTP `200`** on both (`latestVersion: "2.12.0"`, `versionCode: 280`, `displayBuild: "28"`, `historyLen: 27`). Note: live `GET /preview-manifest.json` still returns stale `2.2.0` (`versionCode: 140`, `historyLen: 12`) until local changes are deployed. |
| PWA Manifest Accessibility | `GET /manifest.webmanifest` | **HTTP `200`** (`Cache-Control: public, max-age=0, must-revalidate`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`) |
| Service Worker Script Accessibility | `GET /sw.js` | **HTTP `200`** (`Cache-Control: no-cache, no-store, must-revalidate`, `CACHE_NAME = 'taskly-pwa-v2.12.0'`) |
| Production URL Stability | `GET /` redirect header check | **Stable** — HTTP `200` with `location: null` (stays on `https://taskly-todo-app-4z1c.vercel.app`) |
| **Live Browser SW Registration & Auto PWA Update Test** | Chrome DevTools (`browser` subagent) | **NOT TESTED** — Chrome DevTools was unavailable in this environment (`ENOENT: no such file or directory, open '.../Google/Chrome/DevToolsActivePort'`). Live Service Worker registration in Chrome (`navigator.serviceWorker.getRegistrations()`) and real-browser automatic PWA updates across two live deployments were **not verified**. |

---

## 6. Changes Required for Single-URL Production Consistency (Awaiting Your Approval)

No external changes have been made yet. With your approval, the following clean sequence resolves the topology permanently:

1. **Archive / Disconnect Duplicate Projects (Vercel Dashboard):**
   - Delete (or disconnect the Git integration from) **`taskly-todo`** (`prj_hjeWq1BdwUOJyDGYRHyEPeCrNhhA`) immediately.
   - Disconnect Git integration (and optionally delete once confirmed unused) from **`taskly-todo-app`** (`prj_dVB8LH6Te6BV3c5WRMogKdHxaQYH`).
   - Result: Every push or PR merge into `main` on `vimaljayganthan/taskly-todo-app` builds once and deploys strictly to **`taskly-todo-app-4z1c`**, automatically updating **`https://taskly-todo-app-4z1c.vercel.app`** cleanly.
2. **Verify Production Env & Protection Settings on `taskly-todo-app-4z1c`:**
   - Confirm `APP_URL` on `taskly-todo-app-4z1c` is `https://taskly-todo-app-4z1c.vercel.app` (and clean up obsolete branch-scoped preview env entries tied to `release/taskly-v2.2.0-b14` if unbranched preview envs are desired).
   - Confirm Supabase Auth **Site URL** and **Redirect URLs** include `https://taskly-todo-app-4z1c.vercel.app/**`.
   - Note that `ssoProtection` (`all_except_custom_domains`) currently gates Vercel *preview* URLs (while production `https://taskly-todo-app-4z1c.vercel.app` served `200 OK` publicly in live HTTPS checks). Attach a custom domain later if desired, keeping `taskly-todo-app-4z1c.vercel.app` or redirecting transparently.
3. **Commit & Deploy Local Working-Tree Audit Fixes:**
   - Once approved to commit/push/deploy the local audit changes (`services/versionService.js`, `server.js`, `vercel.json`, `public/preview-manifest.json`, `public/index.html`, `public/sw.js`, `public/app.js`), `https://taskly-todo-app-4z1c.vercel.app` will serve `GET /api/version`, `max-age=0, must-revalidate` on `/` (replacing live `max-age=86400`), Build 28 preview/fallback metadata, and the hardened PWA auto-sync lifecycle, after which a real-browser SW registration and update test should be run against the live deployment.
