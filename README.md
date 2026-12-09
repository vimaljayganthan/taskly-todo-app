# Taskly

**A full-stack daily task manager, habit tracker, and Progressive Web App with cross-platform Android & iOS builds.**

[![Continuous Integration](https://github.com/vimaljayganthan/taskly-todo-app/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vimaljayganthan/taskly-todo-app/actions/workflows/ci.yml)

- **Production Web App & PWA:** https://taskly-todo-app-4z1c.vercel.app
- **Latest Android Release:** [Taskly Build 28.1 (`v2.12.1`, `versionCode 281`)](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.12.1-b28.1)

<p align="center">
  <img src="public/landing-hero.png" alt="Taskly Hero Preview" width="420" />
</p>

<p align="center">
  <img src="public/assets/welcome/scene-1-welcome.webp" alt="Welcome Scene" width="150" />
  <img src="public/assets/welcome/scene-2-organize.webp" alt="Organize Scene" width="150" />
  <img src="public/assets/welcome/scene-3-focus.webp" alt="Focus Scene" width="150" />
  <img src="public/assets/welcome/scene-4-complete.webp" alt="Complete Scene" width="150" />
  <img src="public/assets/welcome/scene-5-ready.webp" alt="Ready Scene" width="150" />
</p>

---

## Key Features

- **Task & Priority Management:** Create, edit, filter, prioritize (`High`, `Medium`, `Low`), and categorize tasks with custom categories, search, and offline mutation queuing.
- **Smart Lists & Daily Habit Streaks:** Recurring daily routines with completion tracking, carry-forward/postpone/cancel workflows, four-state habit status, and automated daily summary reports.
- **Calendar & Workload Visualization:** Monthly calendar heatmap by priority/category with interactive daily task drill-down and completion parity.
- **Quick Notes & Productivity Analytics:** Fast reminder capture with custom notification sounds (`public/assets/sounds/`) and multi-metric productivity charts.
- **Cross-Device Sync & Tombstones:** Per-user Supabase PostgreSQL isolation with Row Level Security (RLS) and deletion tombstone tracking across devices.
- **PWA Auto-Sync:** Versioned Service Worker (`public/sw.js`), strict `Cache-Control` revalidation headers (`vercel.json`), and centralized `/api/version` release metadata so web and installed PWAs stay synchronized without reinstalling.
- **Multi-Theme UI & Pet Companions:** Supports four themes (`Pet`, `Day`, `Night`, `Dark`) with illustrated pet companions (`public/assets/pets/`) and accessible high-contrast tokens.
- **Native Android App (Capacitor):** Signed production APK (`com.taskly.app`) with custom native APK updater (`ApkInstaller` / `ApkUpdaterValidator.java`) validating GitHub Release SHA-256 checksums and signing certificate fingerprints before installation.

---

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend & PWA** | Vanilla HTML5, CSS3, ES6+ JavaScript (`public/`), Service Worker (`public/sw.js`), Web App Manifest |
| **Backend API** | Node.js (v20/v22), Express 5 (`server.js`), Vercel Serverless (`api/index.js`) |
| **Production Database & Auth** | Supabase PostgreSQL with Row Level Security & Supabase Auth (Email + Google OAuth + PKCE) |
| **Local / Fallback Storage** | Atomic local JSON stores (`storage/taskStore.js`, `storage/smartListStore.js`) and Firestore adapter option |
| **Mobile Runtime** | Capacitor 8 (`@capacitor/core`, `@capacitor/android`, `@capacitor/ios`) |
| **CI/CD & Hosting** | Vercel (Web & API), GitHub Actions (Node + PostgreSQL 16 + Android Gradle + APK/Docker verification), GitHub Releases |

---

## Architecture Overview

```text
Browser / Installed PWA / Capacitor Android & iOS
        │
        ├── Static & PWA Shell ──► vercel.json (no-store on /sw.js, manifests; revalidated app shell)
        ├── REST & Version API ──► api/index.js ──► server.js (Express 5 + CORS allowlist)
        │                                               │
        │                                               ├── services/versionService.js (/api/version)
        │                                               ├── services/habitStreakService.js
        │                                               ├── services/dailyReportScheduler.js
        │                                               ├── storage/taskStore.js
        │                                               └── storage/supabaseSmartListAdapter.js
        │
        └── Persistence ─────────► Supabase PostgreSQL (RLS)  [or Local JSON / Firestore]
```

---

## Project Structure

```text
.
├── api/                         # Vercel Serverless entrypoint (api/index.js)
├── android/                     # Capacitor Android native project & Gradle tests
├── ios/                         # Capacitor iOS project wrapper
├── docs/                        # Organized documentation (architecture, migrations, releases)
├── public/                      # Frontend SPA, PWA manifest, sw.js, version manifests, assets
├── releases/                    # Version manifests (version-manifest.json) & release notes
├── reports/                     # Deployment, CORS, and real-browser PWA audit reports
├── scripts/                     # SQL migrations (001–012), seed/backfill & release scripts
├── services/                    # Backend domain logic (version, env config, habit streaks, cron)
├── storage/                     # Task & Smart Lists persistence adapters
├── tests/                       # Node.js test suite & release binary verification
├── .github/workflows/           # CI pipeline (ci.yml) and optional manual GCP workflow
├── server.js                    # Express API & static asset server
├── vercel.json                  # Canonical headers & routing configuration
└── Dockerfile                   # Non-root production Alpine container build
```

---

## Getting Started (Local Development)

### Prerequisites

- **Node.js** `>= 20` (`22` used in CI) & **npm**
- **Git**
- Optional (for Android builds/tests): **Java 21 (JDK 21)** & **Android SDK** (`compileSdk 36`)
- Optional (for local DB tests): **PostgreSQL 16**

### Setup

1. **Clone and install dependencies:**
   ```bash
   git clone https://github.com/vimaljayganthan/taskly-todo-app.git
   cd taskly-todo-app
   npm install
   ```

2. **Create your local environment file:**
   ```bash
   cp .env.example .env
   ```
   By default, local development runs with `DATA_STORE=file` and `ENABLE_LOCAL_PREVIEW=true` without requiring live Supabase credentials.

3. **Run the development server:**
   ```bash
   npm run dev
   ```
   Open http://localhost:3000 in your browser.

---

## Environment Variables

See [`.env.example`](.env.example) for the complete annotated template. Do **not** commit `.env`, `.env.staging`, keystores, or service account files.

| Variable | Purpose | Typical Scope |
| :--- | :--- | :--- |
| `PORT` | HTTP server port (defaults to `3000`) | Local / Container |
| `NODE_ENV` | `development` or `production` | All |
| `DATA_STORE` | `file`, `supabase`, or `firestore` | All |
| `ENABLE_LOCAL_PREVIEW` | Explicit localhost inspection flag (ignored in production) | Local only |
| `SUPABASE_URL` | Supabase project URL (`https://<ref>.supabase.co`) | Production / Preview |
| `SUPABASE_ANON_KEY` | Supabase public anon API key | Production / Preview |
| `APP_URL` | Canonical HTTPS URL (`https://taskly-todo-app-4z1c.vercel.app`) for auth callbacks | Production |
| `CRON_SECRET` | Bearer secret authorizing `/api/cron/daily-reports` triggers | Production |

---

## Supabase & Production Deployment

### Supabase Database & Auth Setup
1. Create a Supabase project and apply schema & migrations in order from `scripts/`:
   - `scripts/supabase-schema.sql`
   - Sequential numbered migrations `scripts/001_*.sql` through `scripts/012_*.sql`
2. In **Supabase Dashboard → Authentication → URL Configuration**:
   - **Site URL:** `https://taskly-todo-app-4z1c.vercel.app`
   - **Redirect Allowlist:** Include `https://taskly-todo-app-4z1c.vercel.app/auth/confirmed`, verified preview callbacks, `http://localhost:3000/auth/confirmed`, and Android deep link `com.taskly.app://auth/callback`.

### Web & PWA Production (Vercel)
Production deployments promote commits from `main` directly to the canonical production alias:
- **Live Website & PWA:** https://taskly-todo-app-4z1c.vercel.app
- **Version Endpoint:** https://taskly-todo-app-4z1c.vercel.app/api/version

---

## Android APK & Latest Release

### Current Approved Production Release: **Build 28.1 (`v2.12.1`)**
- **Tag:** [`v2.12.1-b28.1`](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.12.1-b28.1)
- **APK Download:** [`taskly-v2.12.1.apk`](https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.12.1-b28.1/taskly-v2.12.1.apk) (`versionCode 281`, `19,304,815` bytes)
- **APK SHA-256:** `6ca1e337c2800e76775348ec678c89f86ab157d8be5c4b035c6b338841580084`
- **Signing Certificate SHA-256:** `D1:36:70:0B:CF:B2:85:28:FF:3B:83:56:60:4B:3F:06:8C:A6:2F:F7:80:EA:22:24:E1:DC:7E:CD:7A:3F:4F:CE`

### Previous Preserved Release: **Build 28 (`v2.12.0`)**
- **Tag:** [`v2.12.0-b28`](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.12.0-b28) (`versionCode 280`, retained for rollback parity)

### Building Locally via Capacitor
```bash
npm run cap:sync
./android/gradlew -p android :app:testDebugUnitTest
```
Unsigned debug or signed release builds require local Gradle signing configuration outside version control (`~/.gradle/gradle.properties` and local keystore).

---

## Testing & Verification

Run the Node.js automated test suite:
```bash
npm test
```

Run release manifest & binary verification (requires baseline release binaries in `releases/`):
```bash
npm run test:release-artifacts
```

Run Android JUnit tests:
```bash
./android/gradlew -p android :app:testDebugUnitTest
```

Verify JS syntax on entrypoints:
```bash
node -c server.js && node -c api/index.js && node -c public/app.js && node -c public/sw.js
```

---

## Documentation & Contribution

- [Documentation Index](docs/README.md) — Architecture, migrations, and historical release reports
- [Changelog](CHANGELOG.md) — Release history summary
- [Contributing Guide](CONTRIBUTING.md) — Branching, commit conventions, and PR validation
- [Security Policy](SECURITY.md) — Vulnerability reporting and security architecture

## License

Metadata in [`package.json`](package.json) declares `ISC`.
