# Contributing to Taskly

Thank you for helping keep Taskly reliable, secure, and well-tested!

## Development Workflow

1. **Branching:** Always branch from an up-to-date `main` using a descriptive branch prefix (`feat/`, `fix/`, `chore/`, `docs/`, `ci/`). Avoid pushing directly to `main`.
2. **Commits:** Use clear, conventional commit messages (for example: `fix(pwa): avoid duplicate sw update reload`, `docs: update local setup steps`).
3. **Pull Requests:** Open PRs against `main` using the PR template and wait for all required GitHub Actions CI checks to pass before merging.

## Quality & Verification Checklist

Before opening a pull request:

- **Syntax check:**
  ```bash
  node -c server.js && node -c api/index.js && node -c public/app.js && node -c public/sw.js
  ```
- **Automated Node tests:**
  ```bash
  npm test
  ```
- **Android unit tests** (when touching `android/`, updater logic, or release manifests):
  ```bash
  ./android/gradlew -p android :app:testDebugUnitTest
  ```
- **Capacitor asset sync** (when modifying files under `public/`):
  ```bash
  npx cap copy
  ```

## Hygiene & Safety Rules

- Never commit `.env`, `.env.staging`, API keys, keystores (`*.jks`), `google-services.json`, or generated APK/AAB binaries unless managed cleanly via GitHub Releases.
- Preserve existing version manifests (`releases/version-manifest.json`, `public/version-manifest.json`) and historical release entries; never alter published release checksums or tags.
- Preserve the canonical production URL (`https://taskly-todo-app-4z1c.vercel.app`) across CORS, OAuth redirect logic, and metadata.
