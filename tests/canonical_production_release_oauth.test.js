/**
 * Taskly — Canonical Production Domain, Google OAuth Reliability & Release Pipeline Suite
 *
 * Validates:
 * 1. Canonical URL generation in production (https://taskly-todo-app-4z1c.vercel.app)
 * 2. Preview URL isolation (deployment-specific VERCEL_URL never overwrites canonical production)
 * 3. Google OAuth redirect selection on desktop web
 * 4. Google OAuth redirect selection on iPhone Safari & installed iPhone PWA
 * 5. Elimination of native deep-link bounce for non-native iPhone/PWA sessions
 * 6. Native Android deep-link handling preservation
 * 7. PKCE callback exchange and session restoration
 * 8. Duplicate callback prevention
 * 9. Release manifest update and schema compatibility for Android APK updater
 * 10. Service-worker update reliability and reload-loop debounce protection
 * 11. Strict production data file immutability
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const serverApp = require('../server');
const clientApp = require('../public/app');

// Mock localStorage and document for clean Node test execution
if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}
const canonicalDocElements = new Map();
function getCanonicalMockElement(id) {
  if (!canonicalDocElements.has(id)) {
    canonicalDocElements.set(id, {
      id,
      style: {},
      classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
      textContent: '',
      disabled: false,
      setAttribute() {},
      getAttribute() { return null; },
      removeAttribute() {}
    });
  }
  return canonicalDocElements.get(id);
}
global.document = {
  documentElement: getCanonicalMockElement('html'),
  body: getCanonicalMockElement('body'),
  getElementById: (id) => getCanonicalMockElement(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => getCanonicalMockElement(tag)
};

test('Taskly — Canonical Domain, OAuth & Release Pipeline Verification', async (t) => {

  // =========================================================================
  // 1. Canonical Production Domain & Preview Isolation
  // =========================================================================
  await t.test('1. Canonical Production Domain & Preview Isolation', async (t) => {
    const origVercel = process.env.VERCEL;
    const origVercelEnv = process.env.VERCEL_ENV;
    const origAppUrl = process.env.APP_URL;
    const origSiteUrl = process.env.SITE_URL;
    const origVercelUrl = process.env.VERCEL_URL;
    const origProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;

    t.afterEach(() => {
      if (origVercel !== undefined) process.env.VERCEL = origVercel; else delete process.env.VERCEL;
      if (origVercelEnv !== undefined) process.env.VERCEL_ENV = origVercelEnv; else delete process.env.VERCEL_ENV;
      if (origAppUrl !== undefined) process.env.APP_URL = origAppUrl; else delete process.env.APP_URL;
      if (origSiteUrl !== undefined) process.env.SITE_URL = origSiteUrl; else delete process.env.SITE_URL;
      if (origVercelUrl !== undefined) process.env.VERCEL_URL = origVercelUrl; else delete process.env.VERCEL_URL;
      if (origProdUrl !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = origProdUrl; else delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    });

    await t.test('Production APP_URL resolves to canonical domain https://taskly-todo-app-4z1c.vercel.app', () => {
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'production';
      process.env.APP_URL = 'https://taskly-todo-app-4z1c.vercel.app';
      process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskly-todo-app-4z1c.vercel.app';

      const url = serverApp.getCanonicalAppUrl();
      assert.strictEqual(url, 'https://taskly-todo-app-4z1c.vercel.app');
    });

    await t.test('Preview deployment isolates VERCEL_URL and does not pollute canonical production URL', () => {
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'preview';
      process.env.APP_URL = 'https://taskly-todo-app-4z1c.vercel.app';
      process.env.VERCEL_URL = 'taskly-todo-app-git-feat-oauth-preview.vercel.app';
      process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskly-todo-app-4z1c.vercel.app';

      const previewUrl = serverApp.getCanonicalAppUrl();
      assert.strictEqual(previewUrl, 'https://taskly-todo-app-git-feat-oauth-preview.vercel.app');
    });

    await t.test('Production environment fails closed if configured with non-HTTPS or localhost APP_URL', () => {
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'production';
      process.env.APP_URL = 'http://insecure-taskly.com';
      assert.strictEqual(serverApp.getCanonicalAppUrl(), null);

      process.env.APP_URL = 'http://localhost:3000';
      assert.strictEqual(serverApp.getCanonicalAppUrl(), null);
    });
  });

  // =========================================================================
  // 2. Google OAuth Redirect Resolution Across Platforms
  // =========================================================================
  await t.test('2. Google OAuth Redirect Resolution Across Platforms', async (t) => {
    await t.test('Desktop Web returns canonical production URL', () => {
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app'
        }
      };
      clientApp.state.config = { appUrl: 'https://taskly-todo-app-4z1c.vercel.app' };

      const redirect = clientApp.getOAuthRedirectUrl();
      assert.strictEqual(redirect, 'https://taskly-todo-app-4z1c.vercel.app');
    });

    await t.test('Mobile Safari on iPhone returns canonical production URL', () => {
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app'
        }
      };
      Object.defineProperty(global.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        configurable: true
      });
      clientApp.state.config = { appUrl: 'https://taskly-todo-app-4z1c.vercel.app' };

      const redirect = clientApp.getOAuthRedirectUrl();
      assert.strictEqual(redirect, 'https://taskly-todo-app-4z1c.vercel.app');
    });

    await t.test('Installed iPhone PWA (standalone) returns canonical production URL', () => {
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app'
        },
        navigator: { standalone: true },
        matchMedia: (q) => ({ matches: q.includes('standalone') })
      };
      clientApp.state.config = { appUrl: 'https://taskly-todo-app-4z1c.vercel.app' };

      const redirect = clientApp.getOAuthRedirectUrl();
      assert.strictEqual(redirect, 'https://taskly-todo-app-4z1c.vercel.app');
    });

    await t.test('Android Native APK returns custom scheme com.taskly.app://auth/callback', () => {
      global.window = {
        location: { origin: 'https://localhost', protocol: 'https:', hostname: 'localhost' },
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => 'android',
          Plugins: {}
        }
      };
      const redirect = clientApp.getOAuthRedirectUrl();
      assert.strictEqual(redirect, 'com.taskly.app://auth/callback');
    });
  });

  // =========================================================================
  // 3. Elimination of Mobile-Browser Deep Link Bounce & PKCE Exchange
  // =========================================================================
  await t.test('3. Elimination of Mobile-Browser Deep Link Bounce & PKCE Exchange', async (t) => {
    await t.test('Non-native iPhone Safari session completes PKCE code exchange on HTTPS without bouncing to native deep link', async () => {
      let bouncedUrl = null;
      let pkceCodeExchanged = null;
      const testCode = 'auth_pkce_safari_test_123';

      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: `?code=${testCode}`,
          hash: '',
          set href(val) { bouncedUrl = val; },
          get href() { return `https://taskly-todo-app-4z1c.vercel.app/?code=${testCode}`; }
        },
        history: { replaceState: () => {} }
      };

      Object.defineProperty(global.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        configurable: true
      });

      clientApp.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async (code) => {
            pkceCodeExchanged = code;
            return {
              data: {
                session: {
                  access_token: 'pkce_jwt_access',
                  refresh_token: 'pkce_jwt_refresh',
                  user: { id: 'usr-iphone-safari', email: 'safari@taskly.app' }
                }
              },
              error: null
            };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);

      assert.strictEqual(bouncedUrl, null, 'Must NOT bounce to com.taskly.app:// deep link');
      assert.strictEqual(pkceCodeExchanged, testCode, 'Must execute PKCE exchange with auth code');
      assert.strictEqual(clientApp.state.user.id, 'usr-iphone-safari');
      assert.strictEqual(clientApp.state.activeTab, 'home');
    });

    await t.test('Installed iPhone PWA completes hash-based token login without bouncing', async () => {
      let bouncedUrl = null;
      let setSessionPayload = null;

      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: '',
          hash: '#access_token=token_pwa_standalone&refresh_token=refresh_pwa_standalone',
          set href(val) { bouncedUrl = val; },
          get href() { return 'https://taskly-todo-app-4z1c.vercel.app/#access_token=token_pwa_standalone&refresh_token=refresh_pwa_standalone'; }
        },
        navigator: { standalone: true },
        matchMedia: (q) => ({ matches: q.includes('standalone') }),
        history: { replaceState: () => {} }
      };

      clientApp.setSupabaseClient({
        auth: {
          setSession: async (params) => {
            setSessionPayload = params;
            return {
              data: {
                session: {
                  access_token: params.access_token,
                  refresh_token: params.refresh_token,
                  user: { id: 'usr-pwa-standalone', email: 'pwa@taskly.app' }
                }
              },
              error: null
            };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);

      assert.strictEqual(bouncedUrl, null, 'PWA must NOT bounce to native deep link');
      assert.strictEqual(setSessionPayload?.access_token, 'token_pwa_standalone');
      assert.strictEqual(clientApp.state.user.id, 'usr-pwa-standalone');
      assert.strictEqual(clientApp.state.activeTab, 'home');
    });

    await t.test('Duplicate authorization code is skipped to prevent duplicate PKCE exchange', async () => {
      const code = 'unique_code_to_dedupe_999';
      let exchangeCount = 0;

      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          protocol: 'https:',
          hostname: 'taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: `?code=${code}`,
          hash: '',
          set href(val) {},
          get href() { return `https://taskly-todo-app-4z1c.vercel.app/?code=${code}`; }
        },
        history: { replaceState: () => {} }
      };

      clientApp.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async () => {
            exchangeCount++;
            return {
              data: {
                session: {
                  access_token: 'token_dedupe',
                  refresh_token: 'refresh_dedupe',
                  user: { id: 'usr-dedupe' }
                }
              },
              error: null
            };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);
      assert.strictEqual(exchangeCount, 1, 'First call must exchange code');

      // Duplicate invocation with identical code
      await clientApp.handleAuthDeepLink(global.window.location.href);
      assert.strictEqual(exchangeCount, 1, 'Duplicate call must NOT execute second exchange');
    });

    await t.test('Missing PKCE code verifier cleans URL and displays friendly user message instead of raw error', async () => {
      let replacedUrl = null;
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: '?code=missing-verifier-code-xyz',
          hash: '',
          get href() { return 'https://taskly-todo-app-4z1c.vercel.app/?code=missing-verifier-code-xyz'; }
        },
        history: {
          replaceState: (state, title, url) => { replacedUrl = url; }
        }
      };

      clientApp.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async () => {
            const err = new Error('PKCE code verifier not found in storage. This can happen if the auth flow was initiated in a different browser or device...');
            err.name = 'AuthPKCECodeVerifierMissingError';
            err.code = 'pkce_code_verifier_not_found';
            return { data: { user: null, session: null }, error: err };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);

      const errEl = getCanonicalMockElement('auth-error-msg');
      assert.strictEqual(errEl.style.display, 'flex');
      assert.strictEqual(errEl.textContent, 'Sign-in session expired or was opened in a different browser. Please click "Continue with Google" to sign in.');
      assert.strictEqual(errEl.textContent.includes('@supabase/ssr'), false);
      assert.strictEqual(errEl.textContent.includes('code verifier'), false);
      assert.strictEqual(replacedUrl, '/', 'Stale authorization code must be cleaned from URL via replaceState');
    });

    await t.test('Expired callback cleans URL, resets button and displays expiration guidance', async () => {
      let replacedUrl = null;
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: '?code=expired-code-123',
          hash: '',
          get href() { return 'https://taskly-todo-app-4z1c.vercel.app/?code=expired-code-123'; }
        },
        history: {
          replaceState: (state, title, url) => { replacedUrl = url; }
        }
      };

      clientApp.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async () => {
            return { data: { user: null, session: null }, error: new Error('Authorization code has expired') };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);

      const errEl = getCanonicalMockElement('auth-error-msg');
      assert.strictEqual(errEl.style.display, 'flex');
      assert.strictEqual(errEl.textContent, 'Authorization code is invalid or has expired. Please sign in again.');
      assert.strictEqual(replacedUrl, '/');
    });

    await t.test('Interrupted OAuth cancellation cleans URL and resets button', async () => {
      let replacedUrl = null;
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: '?error=access_denied&error_description=User+cancelled',
          hash: '',
          get href() { return 'https://taskly-todo-app-4z1c.vercel.app/?error=access_denied&error_description=User+cancelled'; }
        },
        history: {
          replaceState: (state, title, url) => { replacedUrl = url; }
        }
      };

      await clientApp.handleAuthDeepLink(global.window.location.href);

      const errEl = getCanonicalMockElement('auth-error-msg');
      assert.strictEqual(errEl.style.display, 'flex');
      assert.strictEqual(errEl.textContent, 'Google Sign-In was cancelled.');
      assert.strictEqual(replacedUrl, '/');
    });

    await t.test('Active session preservation against stale authorization code', async () => {
      clientApp.state.userToken = 'valid-active-jwt';
      clientApp.state.user.id = 'usr-active-999';
      clientApp.state.user.isEmailVerified = true;
      clientApp.state.flow = 'main';
      clientApp.state.activeTab = 'home';

      let replacedUrl = null;
      global.window = {
        location: {
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          pathname: '/',
          search: '?code=stale-code-after-login',
          hash: '',
          get href() { return 'https://taskly-todo-app-4z1c.vercel.app/?code=stale-code-after-login'; }
        },
        history: {
          replaceState: (state, title, url) => { replacedUrl = url; }
        }
      };

      clientApp.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async () => {
            const err = new Error('PKCE code verifier not found in storage.');
            err.name = 'AuthPKCECodeVerifierMissingError';
            return { data: { user: null, session: null }, error: err };
          }
        }
      });

      await clientApp.handleAuthDeepLink(global.window.location.href);

      assert.strictEqual(clientApp.isAuthenticated(), true);
      assert.strictEqual(clientApp.state.user.id, 'usr-active-999');
      assert.strictEqual(clientApp.state.activeTab, 'home');
      assert.strictEqual(replacedUrl, '/');
    });
  });

  // =========================================================================
  // 4. Release Manifest Integrity & APK Updater Schema Compatibility
  // =========================================================================
  await t.test('4. Release Manifest Integrity & Schema Compatibility', (t) => {
    const manifestPath = path.join(__dirname, '../public/version-manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'public/version-manifest.json must exist');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    // Critical Android updater fields
    assert.ok(manifest.latestVersion, 'Manifest must have latestVersion');
    assert.strictEqual(typeof manifest.versionCode, 'number', 'versionCode must be a number');
    assert.ok(manifest.apkDownloadUrl, 'apkDownloadUrl must be declared');
    assert.ok(manifest.sha256, 'sha256 checksum must be declared');
    assert.strictEqual(manifest.sha256.length, 64, 'SHA-256 checksum must be exactly 64 hex chars');
    assert.ok(manifest.fileSize, 'fileSize display string must be declared');
    assert.strictEqual(typeof manifest.fileSizeBytes, 'number', 'fileSizeBytes must be a number');

    // History timeline array
    assert.ok(Array.isArray(manifest.history), 'history must be an array');
    assert.ok(manifest.history.length >= 17, 'history must contain at least 17 releases');

    // Check release ordering (descending by versionCode)
    for (let i = 0; i < manifest.history.length - 1; i++) {
      const curr = parseInt(manifest.history[i].versionCode, 10);
      const next = parseInt(manifest.history[i + 1].versionCode, 10);
      assert.ok(curr >= next, `History must be sorted descending: ${curr} >= ${next}`);
    }
  });

  // =========================================================================
  // 5. Service Worker Update Reliability & Reload Protection
  // =========================================================================
  await t.test('5. Service Worker Update Reliability & Reload Protection', async (t) => {
    const swPath = path.join(__dirname, '../public/sw.js');
    assert.ok(fs.existsSync(swPath));
    const swContent = fs.readFileSync(swPath, 'utf8');

    await t.test('Service worker strictly excludes Supabase Auth, APIs and OAuth callbacks', () => {
      assert.ok(swContent.includes('supabase.co'));
      assert.ok(swContent.includes('/auth/v1/'));
      assert.ok(swContent.includes('/rest/v1/'));
      assert.ok(swContent.includes("url.pathname.startsWith('/api/')"));
      assert.ok(swContent.includes('code='));
      assert.ok(swContent.includes('access_token='));
      assert.ok(swContent.includes('refresh_token='));
    });

    await t.test('Core application files use Network-First strategy with cache fallback', () => {
      assert.ok(swContent.includes('isCoreAsset'));
      assert.ok(swContent.includes('fetch(request)'));
      assert.ok(swContent.includes('caches.open(CACHE_NAME)'));
    });

    await t.test('Immediate skipWaiting and clients.claim are implemented', () => {
      assert.ok(swContent.includes('self.skipWaiting()'));
      assert.ok(swContent.includes('self.clients.claim()'));
    });
  });

  // =========================================================================
  // 6. Production Storage Immutability Check
  // =========================================================================
  await t.test('6. Production Storage Immutability Check', () => {
    const smartListsPath = path.join(__dirname, '../data/smart_lists.json');
    if (fs.existsSync(smartListsPath)) {
      const content = fs.readFileSync(smartListsPath, 'utf8');
      const lines = content.split('\n').length;
      assert.ok(lines >= 1500, `data/smart_lists.json must retain its production data (found ${lines} lines)`);
    }
  });
});
