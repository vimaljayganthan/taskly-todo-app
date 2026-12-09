## Summary
<!-- Briefly describe what this pull request changes and why. -->

## Type of Change
- [ ] Bug fix
- [ ] New feature
- [ ] Release preparation / metadata update
- [ ] CI / Repository maintenance / Documentation

## Verification Checklist
- [ ] `npm test` passes (no weakened or skipped tests)
- [ ] Relevant syntax checks pass (`node -c ...`)
- [ ] Android unit tests pass (`./android/gradlew -p android :app:testDebugUnitTest`), if applicable
- [ ] Capacitor web assets synced (`npx cap copy`), if `public/` changed
- [ ] No secrets, `.env` files, keystores, or unintended generated files included
- [ ] Canonical URL (`https://taskly-todo-app-4z1c.vercel.app`) and prior releases remain intact
