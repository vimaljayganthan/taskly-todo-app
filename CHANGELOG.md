# Changelog

All notable releases of **Taskly** are recorded in [`releases/version-manifest.json`](releases/version-manifest.json) and published via [GitHub Releases](https://github.com/vimaljayganthan/taskly-todo-app/releases).

## [v2.12.1 — Build 28.1](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.12.1-b28.1) (`2026-12-08`)
- **Version Code:** `281` | **Package:** `com.taskly.app`
- **PWA Auto-Sync & Auth Synchronization Fix:** Resolved `USER_UPDATED` / `TOKEN_REFRESHED` onboarding metadata sync loops, prevented unauthenticated `/api/smart-lists/next-day` startup calls, fixed the Progress radar `<svg>` height attribute, and updated Service Worker cache (`taskly-pwa-v2.12.1`) and `/api/version` parity.
- **Canonical Production URL & CORS Hardening:** Consolidated all production links and metadata on `https://taskly-todo-app-4z1c.vercel.app` and tightened Express CORS validation strictly to canonical production and verified preview hosts.
- **CI Verification:** Added `v2.12.1-b28.1` APK integrity checks while keeping Build 28 (`v2.12.0-b28`) preserved intact.

## [v2.12.0 — Build 28](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.12.0-b28) (`2026-12-07`)
- **Version Code:** `280`
- **Stability & Data Safety:** Added permanent task removal action (`Remove`) from backup/history recovery flows, Smart Lists summary polish, Progress task recovery, and Android APK updater hardening.

## [v2.11.0 — Build 27](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.11.0-b27) (`2026-12-07`)
- **Version Code:** `270`
- Added Progress recovery workflows, instant Smart List history rendering, and PostgreSQL 16 + Migration 009/010/011/012 CI validation.

## [v2.10.0 — Build 25](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.10.0-b25) (`2026-12-03`)
- **Version Code:** `250`
- Centralized bundled release catalog parity, historical build label corrections, and signed AAB verification.

## [v2.9.0 — Build 24](https://github.com/vimaljayganthan/taskly-todo-app/releases/tag/v2.9.0-b24) (`2026-12-03`)
- **Version Code:** `240`
- Full-app Supabase Smart Lists & Tombstone adapter persistence integration and Google OAuth PKCE deep-link improvements.

## Earlier Releases (`Build 1` – `Build 23`)
Complete structured release notes, checksums, and APK download links for all 28 historical releases are maintained in [`releases/version-manifest.json`](releases/version-manifest.json) and `releases/*_notes.txt`.
