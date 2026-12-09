# Security Policy

## Supported Versions

| Version | Supported | Notes |
| :--- | :--- | :--- |
| `v2.12.1` (Build 28.1) | Yes | Current web, PWA, and Android production release |
| `v2.12.0` (Build 28) | Rollback baseline | Preserved release & rollback reference |
| `< v2.12.0` | No | Users should update to Build 28.1 |

## Built-In Security Controls

- **Data Isolation:** Production user tasks, Smart Lists routines, completions, reports, and tombstones are protected by Supabase Row Level Security (`auth.uid() = user_id`) with scoped per-request clients.
- **CORS Restrictions:** Express CORS (`server.js`) strictly restricts browser origins to `https://taskly-todo-app-4z1c.vercel.app`, verified team preview hostnames, Capacitor native WebView origins, and localhost in non-production environments.
- **Signed Release Verification:** Android APK updates (`ApkUpdaterValidator.java`) verify HTTPS origins, byte sizes, SHA-256 file hashes, ZIP structure, package ID (`com.taskly.app`), and the production signing certificate fingerprint before launching Android package installation.
- **Service Worker Scope:** Authenticated `/api/*` endpoints, Supabase auth/REST traffic, release manifests, and OAuth callbacks (`?code=`, `?token_hash=`) are excluded from Service Worker caching.

## Reporting a Vulnerability

If you discover a security vulnerability, **do not open a public GitHub issue** with exploit details or sensitive tokens.

Instead, contact the repository maintainer privately via GitHub (`@vimaljayganthan`) with:
- A clear description of the issue and affected files/endpoints.
- Minimal reproduction steps without exposing real user accounts or credentials.
- Any suggested remediation.
