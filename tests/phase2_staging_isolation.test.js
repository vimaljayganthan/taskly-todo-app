/**
 * Taskly Phase 2 — End-to-End Staging Isolation & Security Regression Suite
 *
 * Strictly database-free and offline:
 * - Zero production or staging Supabase network requests
 * - Zero SQL, migration, or backfill executions against live DBs
 * - Never prints or exposes secrets from .env or .env.backup
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const {
  STAGING_SUPABASE_REF,
  STAGING_SUPABASE_URL,
  PRODUCTION_SUPABASE_REF,
  DISCONTINUED_STAGING_SUPABASE_REF,
  validateStagingPublishableKey,
  validateConfirmedSupabaseTarget,
  bootstrapEnvironment
} = require(path.join(ROOT_DIR, 'services', 'envConfig.js'));
const { resolveVerificationConfig, sendServerApiRequest } = require(path.join(ROOT_DIR, 'scripts', 'verify-live-supabase.js'));
const { resolveMigrationConfig, runSupabaseMigration } = require(path.join(ROOT_DIR, 'scripts', 'migrate-to-supabase.js'));
const { resolveBackfillConfig, evaluateAccountEligibility, runBackfillAudit } = require(path.join(ROOT_DIR, 'scripts', 'legacy_customer_backfill.js'));

const SYNTHETIC_STAGING_KEY = 'sb_publishable_synthetic_phase2_test_key_1234567890';
const SYNTHETIC_PROD_KEY = 'sb_publishable_synthetic_prod_test_key_0987654321';

function makeTempDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskly-phase2-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

function makeStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
  return {
    _map: map,
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    clear: () => map.clear()
  };
}

const BROWSER_GLOBAL_KEYS = [
  'window',
  'location',
  'navigator',
  'document',
  'localStorage',
  'sessionStorage',
  'fetch'
];

async function withRestoredBrowserGlobals(fn) {
  const snapshots = BROWSER_GLOBAL_KEYS.map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key)
  ]);
  const appModulePath = require.resolve('../public/app.js');
  try {
    return await fn();
  } finally {
    delete require.cache[appModulePath];
    for (const [key, desc] of snapshots) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete globalThis[key];
      }
    }
  }
}

describe('Phase 2 — Scripts, Frontend Auth, Config Cache & Inherited Var Isolation', () => {
  test('A1. verify-live-supabase.js rejects missing SUPABASE_URL (no production URL fallback) and blocks prod/legacy refs in staging', () => {
    const emptyRoot = makeTempDir({});
    try {
      // Missing SUPABASE_URL without staging must fail closed instead of falling back to liucmamlownxfshnaxtc
      assert.throws(
        () => resolveVerificationConfig({
          env: { SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY },
          argv: ['node', 'verify-live-supabase.js'],
          rootDir: emptyRoot
        }),
        /SUPABASE_URL is required.*production fallback is disabled/i
      );

      // Discontinued staging ref blocked
      assert.throws(
        () => resolveVerificationConfig({
          env: {
            SUPABASE_URL: `https://${DISCONTINUED_STAGING_SUPABASE_REF}.supabase.co`,
            SUPABASE_ANON_KEY: SYNTHETIC_STAGING_KEY
          },
          argv: ['node', 'verify-live-supabase.js'],
          rootDir: emptyRoot
        }),
        new RegExp(DISCONTINUED_STAGING_SUPABASE_REF, 'i')
      );

      // Staging rejects production ref via --staging CLI flag or TASKLY_ENV=staging
      const prodStagingDir = makeTempDir({
        '.env.staging': [
          'PORT=3001',
          'DATA_STORE=supabase',
          `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
        ].join('\n')
      });
      try {
        assert.throws(
          () => resolveVerificationConfig({
            env: {},
            argv: ['node', 'verify-live-supabase.js', '--staging'],
            rootDir: prodStagingDir
          }),
          new RegExp(PRODUCTION_SUPABASE_REF, 'i')
        );
      } finally {
        fs.rmSync(prodStagingDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  test('A2. verify-live-supabase.js ignores .env/.env.backup in staging, clears inherited prod credentials, and selects active staging port 3001', () => {
    const tmpDir = makeTempDir({
      '.env': [
        'PORT=3000',
        `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_PROD_KEY}`,
        'SUPABASE_SERVICE_ROLE_KEY=sb_secret_prod_leak'
      ].join('\n'),
      '.env.backup': `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co\n`,
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        'TASKLY_ENV=staging',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_PUBLISHABLE_KEY=${SYNTHETIC_STAGING_KEY}`
      ].join('\n')
    });

    try {
      const stagingEnv = {
        TASKLY_ENV: 'staging',
        PORT: '3000',
        SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY,
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_inherited_prod'
      };
      const cfg = resolveVerificationConfig({
        env: stagingEnv,
        argv: ['node', 'verify-live-supabase.js'],
        rootDir: tmpDir
      });
      assert.strictEqual(cfg.isStaging, true);
      assert.strictEqual(cfg.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(cfg.supabaseAnonKey, SYNTHETIC_STAGING_KEY);
      assert.strictEqual(cfg.port, 3001);
      assert.strictEqual(stagingEnv.SUPABASE_SERVICE_ROLE_KEY, undefined);

      // Verify script source no longer hardcodes port: 3000 or production fallback URL
      const scriptSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'verify-live-supabase.js'), 'utf8');
      assert.doesNotMatch(scriptSrc, /liucmamlownxfshnaxtc/);
      assert.doesNotMatch(scriptSrc, /port:\s*3000/);

      // Isolated temporary placeholder-key .env.staging fixture aborts before DB access
      const tmpPlaceholderDir = makeTempDir({
        '.env.staging': [
          'PORT=3001',
          'DATA_STORE=supabase',
          'TASKLY_ENV=staging',
          `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
          `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
          'SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_with_real_staging_key'
        ].join('\n')
      });
      const tmpValidFixtureDir = makeTempDir({
        '.env.staging': [
          'PORT=3001',
          'DATA_STORE=supabase',
          'TASKLY_ENV=staging',
          `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
          `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
          `SUPABASE_PUBLISHABLE_KEY=${SYNTHETIC_STAGING_KEY}`
        ].join('\n')
      });
      try {
        const subPlaceholder = spawnSync(
          process.execPath,
          ['scripts/verify-live-supabase.js', '--staging', `--env-file=${path.join(tmpPlaceholderDir, '.env.staging')}`],
          {
            cwd: ROOT_DIR,
            env: { PATH: process.env.PATH, TASKLY_ENV: 'staging' },
            encoding: 'utf8',
            timeout: 5000
          }
        );
        assert.notStrictEqual(subPlaceholder.status, 0);
        assert.match(subPlaceholder.stderr || '', /placeholder publishable key/i);

        // Separate temporary valid-publishable-key fixture passes config validation cleanly without live credentials or DB calls
        const subValid = spawnSync(
          process.execPath,
          ['scripts/verify-live-supabase.js', '--staging', `--env-file=${path.join(tmpValidFixtureDir, '.env.staging')}`],
          {
            cwd: ROOT_DIR,
            env: { PATH: process.env.PATH, TASKLY_ENV: 'staging' },
            encoding: 'utf8',
            timeout: 5000
          }
        );
        assert.strictEqual(subValid.status, 0, subValid.stderr || 'Valid staging fixture should pass verification config');
        assert.match(subValid.stdout || '', new RegExp(`Supabase Project URL:\\s*${STAGING_SUPABASE_URL.replace(/\./g, '\\.')}`));
        assert.match(subValid.stdout || '', /Local API Server Port:\s*3001/);
        assert.match(subValid.stdout || '', /Awaiting test account credentials/i);
        assert.doesNotMatch(subValid.stdout || '', new RegExp(SYNTHETIC_STAGING_KEY));
      } finally {
        fs.rmSync(tmpPlaceholderDir, { recursive: true, force: true });
        fs.rmSync(tmpValidFixtureDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('A3. verify-live-supabase.js rejects non-Supabase hostnames, malformed project hostnames, credentials, custom ports, paths, queries, and fragments', () => {
    const emptyRoot = makeTempDir({});
    const invalidCases = [
      { url: 'https://evil.example.com', match: /must be a valid \.supabase\.co host/i },
      { url: 'https://.supabase.co', match: /Malformed Supabase project hostname/i },
      { url: 'https://nested.sub.supabase.co', match: /Malformed Supabase project hostname/i },
      { url: 'https://-badref.supabase.co', match: /Malformed Supabase project hostname/i },
      { url: 'https://badref-.supabase.co', match: /Malformed Supabase project hostname/i },
      { url: 'https://bad_ref.supabase.co', match: /Malformed Supabase project hostname/i },
      { url: `https://user:pass@${PRODUCTION_SUPABASE_REF}.supabase.co`, match: /credentials or a custom port/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co:8443`, match: /credentials or a custom port/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co/rest/v1`, match: /origin-only URL/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co?foo=bar`, match: /origin-only URL/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co#frag`, match: /origin-only URL/i },
      { url: `http://${PRODUCTION_SUPABASE_REF}.supabase.co`, match: /must use HTTPS/i }
    ];

    try {
      for (const tc of invalidCases) {
        assert.throws(
          () => resolveVerificationConfig({
            env: { SUPABASE_URL: tc.url, SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY },
            argv: ['node', 'verify-live-supabase.js'],
            rootDir: emptyRoot
          }),
          tc.match,
          `Expected rejection for ${tc.url}`
        );
      }

      // Valid non-staging Supabase URL still resolves cleanly
      const prodCfg = resolveVerificationConfig({
        env: { SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`, SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY },
        argv: ['node', 'verify-live-supabase.js'],
        rootDir: emptyRoot
      });
      assert.strictEqual(prodCfg.supabaseUrl, `https://${PRODUCTION_SUPABASE_REF}.supabase.co`);
      assert.strictEqual(prodCfg.isStaging, false);
      assert.strictEqual(prodCfg.port, 3000);
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  test('B. confirmed.html removes hardcoded production URL, requires /api/config, fails explicitly when unavailable, and stays synced across Android/iOS assets', async () => {
    const webHtmlPath = path.join(ROOT_DIR, 'public', 'auth', 'confirmed.html');
    const androidHtmlPath = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'assets', 'public', 'auth', 'confirmed.html');
    const iosHtmlPath = path.join(ROOT_DIR, 'ios', 'App', 'App', 'public', 'auth', 'confirmed.html');

    const webHtml = fs.readFileSync(webHtmlPath, 'utf8');
    const androidHtml = fs.readFileSync(androidHtmlPath, 'utf8');
    const iosHtml = fs.readFileSync(iosHtmlPath, 'utf8');

    // Synced parity and zero production project references
    assert.strictEqual(webHtml, androidHtml);
    assert.strictEqual(webHtml, iosHtml);
    assert.doesNotMatch(webHtml, /liucmamlownxfshnaxtc/);

    // Execute inline script from confirmed.html cleanly in VM when /api/config fails (503 / network error / missing key)
    const scriptMatches = Array.from(webHtml.matchAll(/<script>([\s\S]*?)<\/script>/g));
    assert.ok(scriptMatches.length >= 1);
    const inlineScript = scriptMatches[scriptMatches.length - 1][1];

    for (const badConfigMode of ['network_error', 'http_500', 'empty_anon_key']) {
      const fetchCalls = [];
      let verifyOtpCalls = 0;
      const panels = new Map([
        ['panel-loading', { classList: { add: () => {}, remove: () => {} } }],
        ['panel-success', { classList: { add: () => {}, remove: () => {} } }],
        ['panel-expired', { classList: { add: () => {}, remove: () => {} } }],
        ['panel-error', { classList: { add: () => {}, remove: () => {} } }],
        ['expired-message', { textContent: '' }],
        ['error-message', { textContent: '' }]
      ]);
      const domPanelState = new Set(['panel-loading']);
      for (const [id, obj] of panels.entries()) {
        obj.classList = {
          add: (c) => { if (c === 'active') domPanelState.add(id); },
          remove: (c) => { if (c === 'active') domPanelState.delete(id); },
          toggle: (c, force) => {
            if (c !== 'active') return false;
            const next = force === undefined ? !domPanelState.has(id) : Boolean(force);
            if (next) domPanelState.add(id); else domPanelState.delete(id);
            return next;
          },
          contains: (c) => c === 'active' && domPanelState.has(id)
        };
      }

      const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        URL,
        URLSearchParams,
        document: {
          readyState: 'complete',
          getElementById: (id) => panels.get(id) || null,
          querySelectorAll: (sel) => (sel === '.status-panel' ? Array.from(panels.values()) : []),
          addEventListener: () => {}
        },
        window: {
          location: { search: '?token_hash=valid-hash-123&type=signup', hash: '', origin: 'http://localhost:3001' },
          supabase: {
            createClient: () => ({
              auth: {
                verifyOtp: async () => {
                  verifyOtpCalls++;
                  return { error: null };
                }
              }
            })
          }
        },
        fetch: async (url) => {
          fetchCalls.push(String(url));
          if (badConfigMode === 'network_error') throw new Error('Network unreachable');
          if (badConfigMode === 'http_500') return { ok: false, status: 500, json: async () => ({ error: 'down' }) };
          return { ok: true, status: 200, json: async () => ({ supabaseUrl: STAGING_SUPABASE_URL, supabaseAnonKey: '' }) };
        }
      };

      vm.runInNewContext(inlineScript, sandbox);
      await new Promise((r) => setTimeout(r, 15));

      assert.deepStrictEqual(fetchCalls, ['/api/config'], `No fallback auth fetch allowed (${badConfigMode})`);
      assert.strictEqual(verifyOtpCalls, 0, `verifyOtp must not run without valid config (${badConfigMode})`);
      assert.strictEqual(domPanelState.has('panel-error'), true, `panel-error must show on ${badConfigMode}`);
      assert.strictEqual(domPanelState.has('panel-success'), false);
      assert.match(panels.get('error-message').textContent, /configuration is unavailable/i);
    }
  });

  test('C. public/app.js rejects stale cached prod config across origins, validates /api/config first, and purges old prod JWT/sb-* keys on switch to staging', async () => {
    await withRestoredBrowserGlobals(async () => {
      const localStore = makeStorageMock({
        // Legacy un-scoped OR stale production cache on same origin
        taskly_supabase_config_cache: JSON.stringify({
          origin: 'http://localhost:3001',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          savedAt: Date.now()
        }),
        // Different origin cache (:3000) must also never load on :3001
        'taskly_supabase_config_cache_http://localhost:3000': JSON.stringify({
          origin: 'http://localhost:3000',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          savedAt: Date.now()
        }),
        [`sb-${PRODUCTION_SUPABASE_REF}-auth-token`]: JSON.stringify({ access_token: 'prod-jwt-never-send-to-staging' }),
        taskly_user_token: 'prod-jwt-never-send-to-staging',
        taskly_user: JSON.stringify({ id: 'prod-user-1', email: 'prod@taskly.app' })
      });
      const sessionStore = makeStorageMock({
        [`sb-${PRODUCTION_SUPABASE_REF}-auth-token-code-verifier`]: 'old-prod-pkce-verifier'
      });

      global.localStorage = localStore;
      global.sessionStorage = sessionStore;
      global.navigator = { onLine: true };
      global.document = undefined;
      global.window = {
        location: { origin: 'http://localhost:3001', hostname: 'localhost', port: '3001', protocol: 'http:', pathname: '/', search: '', hash: '', href: 'http://localhost:3001/' },
        navigator: global.navigator,
        addEventListener: () => {},
        Capacitor: null
      };
      global.location = global.window.location;

      const createdClients = [];
      const sessionChecks = [];
      global.window.supabase = {
        createClient: (url, key) => {
          createdClients.push({ url, key });
          return {
            auth: {
              getSession: async () => {
                // Assert old prod JWT/sb-* keys are ALREADY purged before getSession runs!
                sessionChecks.push({
                  hadOldSbKey: localStore._map.has(`sb-${PRODUCTION_SUPABASE_REF}-auth-token`),
                  hadOldToken: localStore.getItem('taskly_user_token')
                });
                return { data: { session: null }, error: null };
              },
              onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } })
            }
          };
        }
      };

      global.fetch = async (url) => {
        if (String(url).includes('/api/config')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              supabaseUrl: STAGING_SUPABASE_URL,
              supabaseAnonKey: SYNTHETIC_STAGING_KEY,
              appUrl: 'http://localhost:3001'
            })
          };
        }
        return { ok: true, status: 200, json: async () => ([]) };
      };

      delete require.cache[require.resolve('../public/app.js')];
      const clientApp = require('../public/app.js');

      await clientApp.initSupabaseAuth();

      // Strictly initialized ONLY ONCE, targeting staging dhuxdiqtxdogsmdbgpzd (never cached production URL!)
      assert.strictEqual(createdClients.length, 1);
      assert.strictEqual(createdClients[0].url, STAGING_SUPABASE_URL);
      assert.strictEqual(createdClients[0].key, SYNTHETIC_STAGING_KEY);

      // Old prod session tokens and PKCE verifiers purged BEFORE getSession
      assert.strictEqual(localStore._map.has(`sb-${PRODUCTION_SUPABASE_REF}-auth-token`), false);
      assert.strictEqual(sessionStore._map.has(`sb-${PRODUCTION_SUPABASE_REF}-auth-token-code-verifier`), false);
      assert.strictEqual(localStore.getItem('taskly_user_token'), null);
      assert.strictEqual(sessionChecks.length, 1);
      assert.strictEqual(sessionChecks[0].hadOldSbKey, false);
      assert.strictEqual(sessionChecks[0].hadOldToken, null);

      // Same-origin :3001 cache updated to staging, while foreign :3000 cache is ignored on offline :3001 read
      const activeCache = clientApp.getCachedSupabaseConfig();
      assert.strictEqual(activeCache.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(activeCache.origin, 'http://localhost:3001');

      // Simulate switching window origin to http://localhost:3002 with no :3002 cache -> getCachedSupabaseConfig returns null
      global.window.location.origin = 'http://localhost:3002';
      global.window.location.port = '3002';
      assert.strictEqual(clientApp.getCachedSupabaseConfig(), null);
    });
  });

  test('D. migrate-to-supabase.js requires explicit project confirmation, rejects prod in staging, and disables silent default user in CLI', () => {
    const tmpStaging = makeTempDir({
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
      ].join('\n')
    });
    const stagingPath = path.join(tmpStaging, '.env.staging');

    try {
      // Missing target project confirmation fails
      assert.throws(
        () => validateConfirmedSupabaseTarget({ rawUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`, env: {}, confirmRef: null }),
        /Explicit target project confirmation is required/i
      );

      // Mismatched project confirmation fails
      assert.throws(
        () => validateConfirmedSupabaseTarget({ rawUrl: STAGING_SUPABASE_URL, env: {}, confirmRef: 'wrongprojectref' }),
        /does not match configured SUPABASE_URL project/i
      );

      // CLI resolveMigrationConfig fails without explicit --user-id / MIGRATION_USER_ID (no silent DEFAULT_PRIMARY_USER_ID!)
      assert.throws(
        () => resolveMigrationConfig({
          env: { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: stagingPath },
          argv: ['node', 'migrate-to-supabase.js', `--target-ref=${STAGING_SUPABASE_REF}`],
          rootDir: ROOT_DIR
        }),
        /Silent default user targeting is disabled/i
      );

      // Subprocess CLI refuses prod SUPABASE_URL in staging mode before touching DB
      const badProdSub = spawnSync(process.execPath, [
        'scripts/migrate-to-supabase.js',
        '--dry-run',
        '--staging',
        `--target-ref=${PRODUCTION_SUPABASE_REF}`,
        '--user-id=11111111-1111-1111-1111-111111111111'
      ], {
        cwd: ROOT_DIR,
        env: {
          PATH: process.env.PATH,
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: stagingPath,
          SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`
        },
        encoding: 'utf8',
        timeout: 5000
      });
      assert.notStrictEqual(badProdSub.status, 0);
      assert.match(badProdSub.stderr || '', new RegExp(PRODUCTION_SUPABASE_REF, 'i'));

      // Inherited MIGRATION_TARGET_REF / TASKLY_EXPECTED_SUPABASE_REF in .env or shell cannot authorize non-staging migration
      const prodMigrationEnvDir = makeTempDir({
        '.env': [
          `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          `SUPABASE_ANON_KEY=${SYNTHETIC_PROD_KEY}`,
          `TASKLY_EXPECTED_SUPABASE_REF=${PRODUCTION_SUPABASE_REF}`,
          `MIGRATION_TARGET_REF=${PRODUCTION_SUPABASE_REF}`,
          'MIGRATION_USER_ID=33333333-3333-4333-8333-333333333333'
        ].join('\n')
      });
      try {
        assert.throws(
          () => resolveMigrationConfig({
            env: {
              TASKLY_EXPECTED_SUPABASE_REF: PRODUCTION_SUPABASE_REF,
              MIGRATION_TARGET_REF: PRODUCTION_SUPABASE_REF
            },
            argv: ['node', 'migrate-to-supabase.js', '--dry-run', '--user-id=33333333-3333-4333-8333-333333333333'],
            rootDir: prodMigrationEnvDir
          }),
          /requires explicit per-invocation CLI flag --confirm-project-ref/i
        );
        assert.throws(
          () => resolveMigrationConfig({
            env: {},
            argv: ['node', 'migrate-to-supabase.js', `--target-ref=${PRODUCTION_SUPABASE_REF}`, '--user-id=33333333-3333-4333-8333-333333333333'],
            rootDir: prodMigrationEnvDir
          }),
          /requires explicit per-invocation CLI flag --confirm-project-ref/i
        );
        const explicitProdMig = resolveMigrationConfig({
          env: {},
          argv: [
            'node',
            'migrate-to-supabase.js',
            `--confirm-project-ref=${PRODUCTION_SUPABASE_REF}`,
            '--user-id=33333333-3333-4333-8333-333333333333'
          ],
          rootDir: prodMigrationEnvDir
        });
        assert.strictEqual(explicitProdMig.projectRef, PRODUCTION_SUPABASE_REF);
        assert.strictEqual(explicitProdMig.isStaging, false);
      } finally {
        fs.rmSync(prodMigrationEnvDir, { recursive: true, force: true });
      }

      // Explicit valid staging confirmation & explicit user ID passes config resolution without DB call
      const validMig = resolveMigrationConfig({
        env: { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: stagingPath },
        argv: [
          'node',
          'migrate-to-supabase.js',
          `--target-ref=${STAGING_SUPABASE_REF}`,
          '--user-id=22222222-2222-2222-2222-222222222222'
        ],
        rootDir: ROOT_DIR
      });
      assert.strictEqual(validMig.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(validMig.projectRef, STAGING_SUPABASE_REF);
      assert.strictEqual(validMig.targetUserId, '22222222-2222-2222-2222-222222222222');
      assert.strictEqual(validMig.isStaging, true);
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  });

  test('E. legacy_customer_backfill.js removes hardcoded absolute path, blocks staging->prod execution, and requires explicit --confirm-project-ref before --execute', async () => {
    const backfillSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'legacy_customer_backfill.js'), 'utf8');
    assert.doesNotMatch(backfillSrc, /\/Users\/vimaljayganthan\//);
    assert.match(backfillSrc, /require\('@supabase\/supabase-js'\)/);

    const tmpStaging = makeTempDir({
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
      ].join('\n')
    });

    try {
      // Staging mode blocks execution (including any production target)
      assert.throws(
        () => resolveBackfillConfig({
          env: {
            TASKLY_ENV: 'staging',
            TASKLY_ENV_FILE: path.join(tmpStaging, '.env.staging'),
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_prod_key'
          },
          argv: ['node', 'legacy_customer_backfill.js', '--execute', `--confirm-project-ref=${PRODUCTION_SUPABASE_REF}`],
          rootDir: ROOT_DIR
        }),
        /Backfill Security Violation/i
      );

      // Dry-run against unconfirmed production/discontinued target fails closed
      const unconfirmedRoot = makeTempDir({
        '.env': `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=sb_secret_prod\n`
      });
      try {
        assert.throws(
          () => resolveBackfillConfig({
            env: {},
            argv: ['node', 'legacy_customer_backfill.js'],
            rootDir: unconfirmedRoot
          }),
          /Explicit target project confirmation is required/i
        );
      } finally {
        fs.rmSync(unconfirmedRoot, { recursive: true, force: true });
      }

      // Inherited BACKFILL_CONFIRM_PROJECT_REF cannot authorize --execute or bypass --confirm-project-ref
      assert.throws(
        () => resolveBackfillConfig({
          env: {
            SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890',
            BACKFILL_CONFIRM_PROJECT_REF: PRODUCTION_SUPABASE_REF
          },
          argv: ['node', 'legacy_customer_backfill.js', '--execute'],
          rootDir: makeTempDir({})
        }),
        /requires explicit CLI flag --confirm-project-ref/i
      );

      // Missing authoritative customerEligibility fails closed before evaluation or backfill
      assert.throws(
        () => evaluateAccountEligibility({ email: 'user@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' }, { todoCount: 1 }),
        /Authoritative eligibility module.*unavailable|failing closed/i
      );
      await assert.rejects(
        () => runBackfillAudit(),
        /Authoritative eligibility module.*unavailable|failing closed/i
      );
      assert.throws(
        () => resolveBackfillConfig({
          env: {
            SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890'
          },
          argv: ['node', 'legacy_customer_backfill.js', '--execute'],
          rootDir: makeTempDir({})
        }),
        /requires explicit CLI flag --confirm-project-ref/i
      );

      // Non-staging --execute with mismatched --confirm-project-ref fails closed
      assert.throws(
        () => resolveBackfillConfig({
          env: {
            SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890'
          },
          argv: ['node', 'legacy_customer_backfill.js', '--execute', '--confirm-project-ref=wrongref'],
          rootDir: makeTempDir({})
        }),
        /does not match/i
      );

      // Non-staging --execute with matching --confirm-project-ref resolves cleanly (no DB call executed)
      const emptyRoot = makeTempDir({});
      try {
        const okCfg = resolveBackfillConfig({
          env: {
            SUPABASE_URL: STAGING_SUPABASE_URL,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890'
          },
          argv: ['node', 'legacy_customer_backfill.js', '--execute', `--confirm-project-ref=${STAGING_SUPABASE_REF}`],
          rootDir: emptyRoot
        });
        assert.strictEqual(okCfg.supabaseUrl, STAGING_SUPABASE_URL);
        assert.strictEqual(okCfg.executeMode, true);
      } finally {
        fs.rmSync(emptyRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  });

  test('F. envConfig.js clears inherited APP_URL, SITE_URL, VERCEL*, TODO_DATA_FILE, SMART_LISTS_DATA_FILE, SMART_LISTS_STORAGE_BACKEND and keeps /api/config clean', () => {
    const tmpStaging = makeTempDir({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
      ].join('\n')
    });

    try {
      const stagingPath = path.join(tmpStaging, '.env.staging');
      const inheritedEnv = {
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: stagingPath,
        APP_URL: 'https://taskly-todo-app-4z1c.vercel.app',
        SITE_URL: 'https://taskly-todo-app-4z1c.vercel.app',
        VERCEL: '1',
        VERCEL_ENV: 'production',
        VERCEL_URL: 'taskly-todo-app-4z1c.vercel.app',
        VERCEL_PROJECT_PRODUCTION_URL: 'taskly-todo-app-4z1c.vercel.app',
        TODO_DATA_FILE: '/tmp/evil-todos.json',
        SMART_LISTS_DATA_FILE: '/tmp/evil-smart-lists.json',
        SMART_LISTS_STORAGE_BACKEND: 'json'
      };

      const bootInfo = bootstrapEnvironment({ rootDir: ROOT_DIR, env: inheritedEnv });
      assert.strictEqual(bootInfo.mode, 'staging');
      assert.strictEqual(inheritedEnv.APP_URL, undefined);
      assert.strictEqual(inheritedEnv.SITE_URL, undefined);
      assert.strictEqual(inheritedEnv.VERCEL, undefined);
      assert.strictEqual(inheritedEnv.VERCEL_ENV, undefined);
      assert.strictEqual(inheritedEnv.VERCEL_URL, undefined);
      assert.strictEqual(inheritedEnv.VERCEL_PROJECT_PRODUCTION_URL, undefined);
      assert.strictEqual(inheritedEnv.TODO_DATA_FILE, undefined);
      assert.strictEqual(inheritedEnv.SMART_LISTS_DATA_FILE, undefined);
      assert.strictEqual(inheritedEnv.SMART_LISTS_STORAGE_BACKEND, undefined);
      assert.strictEqual(inheritedEnv.DATA_STORE, 'supabase');
      assert.strictEqual(inheritedEnv.PORT, '3001');

      // Verify end-to-end via server.js /api/config subprocess under poisoned APP_URL / VERCEL / SMART_LISTS env
      const probeScript = [
        "const { EventEmitter } = require('node:events');",
        "const app = require('./server');",
        'const req = new EventEmitter();',
        "req.method = 'GET'; req.url = '/api/config'; req.headers = { host: 'localhost:3001' };",
        'const res = new EventEmitter();',
        'res.statusCode = 200; res._headers = {};',
        'res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };',
        'res.getHeader = (k) => res._headers[k.toLowerCase()];',
        'res.status = (c) => { res.statusCode = c; return res; };',
        'res.json = (body) => { console.log(JSON.stringify({ status: res.statusCode, body, smartListBackend: process.env.SMART_LISTS_STORAGE_BACKEND || null, dataStore: process.env.DATA_STORE })); };',
        'app.handle(req, res, (err) => { if (err) throw err; });'
      ].join(' ');

      const sub = spawnSync(process.execPath, ['-e', probeScript], {
        cwd: ROOT_DIR,
        env: Object.assign({ PATH: process.env.PATH }, {
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: stagingPath,
          APP_URL: 'https://taskly-todo-app-4z1c.vercel.app',
          SITE_URL: 'https://taskly-todo-app-4z1c.vercel.app',
          VERCEL: '1',
          VERCEL_ENV: 'production',
          VERCEL_PROJECT_PRODUCTION_URL: 'taskly-todo-app-4z1c.vercel.app',
          SMART_LISTS_STORAGE_BACKEND: 'json',
          SMART_LISTS_DATA_FILE: '/tmp/evil-smart-lists.json',
          TODO_DATA_FILE: '/tmp/evil-todos.json'
        }),
        encoding: 'utf8',
        timeout: 6000
      });

      assert.strictEqual(sub.status, 0, sub.stderr || 'Subprocess /api/config probe failed');
      const result = JSON.parse(sub.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(result.status, 200);
      assert.strictEqual(result.body.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(result.body.supabaseAnonKey, SYNTHETIC_STAGING_KEY);
      assert.strictEqual(result.body.appUrl, 'http://localhost:3001');
      assert.strictEqual(result.smartListBackend, null);
      assert.strictEqual(result.dataStore, 'supabase');
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  });

  test('G. All three scripts reject --staging / --env-file conflicts when TASKLY_ENV=production or TASKLY_ENV_FILE conflicts', async () => {
    const tmpStaging = makeTempDir({
      '.env': `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co\nSUPABASE_ANON_KEY=${SYNTHETIC_PROD_KEY}\n`,
      '.env.staging': `PORT=3001\nDATA_STORE=supabase\nSUPABASE_URL=${STAGING_SUPABASE_URL}\nSUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}\n`
    });

    try {
      for (const fn of [resolveVerificationConfig, resolveMigrationConfig, resolveBackfillConfig]) {
        assert.throws(
          () => fn({
            env: { TASKLY_ENV: 'production' },
            argv: ['node', 'script.js', '--staging'],
            rootDir: tmpStaging
          }),
          /Environment Conflict.*--staging.*TASKLY_ENV/i
        );
        assert.throws(
          () => fn({
            env: { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: '.env.staging' },
            argv: ['node', 'script.js', '--env-file=.env'],
            rootDir: tmpStaging
          }),
          /Environment Conflict.*--env-file/i
        );
      }

      // runSupabaseMigration must also fail closed when called programmatically without targetUserId
      await assert.rejects(
        () => runSupabaseMigration({ supabase: { from: () => ({}) }, tasks: [], dryRun: true }),
        /Explicit targetUserId is required/i
      );
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  });

  test('H. Legacy JWT service-role keys are rejected while anon JWTs and local preview inherited var isolation work safely', () => {
    function makeUnsignedJwt(payload) {
      const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${h}.${p}.synthetic_signature_segment`;
    }

    const legacyServiceRoleJwt = makeUnsignedJwt({ role: 'service_role', ref: STAGING_SUPABASE_REF });
    const legacyAnonJwt = makeUnsignedJwt({ role: 'anon', ref: STAGING_SUPABASE_REF });

    assert.throws(
      () => validateStagingPublishableKey(legacyServiceRoleJwt),
      /secret\/service-role key/i
    );
    assert.strictEqual(validateStagingPublishableKey(legacyAnonJwt), legacyAnonJwt);

    const tmpDir = makeTempDir({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${legacyServiceRoleJwt}`
      ].join('\n'),
      '.env.staging.anon': [
        'PORT=3001',
        'NODE_ENV=development',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${legacyAnonJwt}`
      ].join('\n')
    });

    try {
      // Staging bootstrap rejects legacy service_role JWT
      assert.throws(
        () => bootstrapEnvironment({
          rootDir: tmpDir,
          env: { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: '.env.staging' }
        }),
        /secret\/service-role key/i
      );

      // Verification rejects legacy service_role JWT even outside staging
      assert.throws(
        () => resolveVerificationConfig({
          rootDir: tmpDir,
          env: { SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`, SUPABASE_ANON_KEY: legacyServiceRoleJwt },
          argv: ['node', 'verify-live-supabase.js']
        }),
        /Secret\/service-role key/i
      );

      // Staging clears inherited ENABLE_LOCAL_PREVIEW, ALLOW_LOCAL_PREVIEW, and LOCAL_PREVIEW even when .env.staging omits ENABLE_LOCAL_PREVIEW
      const previewProbeScript = [
        "const { EventEmitter } = require('node:events');",
        "const app = require('./server');",
        'const req = new EventEmitter();',
        "req.method = 'GET'; req.url = '/api/config'; req.headers = { host: 'localhost:3001' };",
        'const res = new EventEmitter(); res._headers = {}; res.statusCode = 200;',
        'res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };',
        'res.getHeader = (k) => res._headers[k.toLowerCase()];',
        'res.json = (body) => { console.log(JSON.stringify({ enableLocalPreview: process.env.ENABLE_LOCAL_PREVIEW || null, allowLocalPreview: process.env.ALLOW_LOCAL_PREVIEW || null, localPreview: process.env.LOCAL_PREVIEW || null, previewModeAllowed: body.previewModeAllowed })); };',
        'app.handle(req, res, (err) => { if (err) throw err; });'
      ].join(' ');

      const sub = spawnSync(process.execPath, ['-e', previewProbeScript], {
        cwd: ROOT_DIR,
        env: {
          PATH: process.env.PATH,
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: path.join(tmpDir, '.env.staging.anon'),
          ENABLE_LOCAL_PREVIEW: 'true',
          ALLOW_LOCAL_PREVIEW: 'true',
          LOCAL_PREVIEW: 'true'
        },
        encoding: 'utf8',
        timeout: 6000
      });
      assert.strictEqual(sub.status, 0, sub.stderr || 'Local preview probe failed');
      const previewResult = JSON.parse(sub.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(previewResult.enableLocalPreview, null);
      assert.strictEqual(previewResult.allowLocalPreview, null);
      assert.strictEqual(previewResult.localPreview, null);
      assert.strictEqual(previewResult.previewModeAllowed, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('I. public/app.js fails closed on online /api/config HTTP 500 or timeout, clears in-memory tokens, and tears down prior client listeners on project switch', async () => {
    await withRestoredBrowserGlobals(async () => {
      const localStore = makeStorageMock({
        'taskly_supabase_config_cache_http://localhost:3001': JSON.stringify({
          origin: 'http://localhost:3001',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          savedAt: Date.now()
        }),
        taskly_supabase_config_cache: JSON.stringify({
          origin: 'http://localhost:3001',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          savedAt: Date.now()
        }),
        taskly_active_supabase_project: JSON.stringify({
          origin: 'http://localhost:3001',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          updatedAt: Date.now()
        }),
        taskly_user_token: 'stale-online-prod-jwt',
        taskly_user: JSON.stringify({ id: 'prod-u-1', email: 'prod@taskly.app', isEmailVerified: true }),
        [`sb-${PRODUCTION_SUPABASE_REF}-auth-token`]: JSON.stringify({ access_token: 'stale-online-prod-jwt' })
      });

      global.localStorage = localStore;
      global.sessionStorage = makeStorageMock();
      global.navigator = { onLine: true };
      global.document = undefined;
      global.window = {
        location: { origin: 'http://localhost:3001', hostname: 'localhost', port: '3001', protocol: 'http:', pathname: '/', search: '', hash: '', href: 'http://localhost:3001/' },
        navigator: global.navigator,
        addEventListener: () => {},
        Capacitor: null
      };
      global.location = global.window.location;

      const clientEvents = [];
      const oldCallbacks = [];
      global.window.supabase = {
        createClient: (url, key) => {
          const entry = { url, key, unsubscribed: false, stoppedAutoRefresh: false };
          clientEvents.push(entry);
          return {
            auth: {
              getSession: async () => ({ data: { session: null }, error: null }),
              stopAutoRefresh: () => { entry.stoppedAutoRefresh = true; },
              onAuthStateChange: (cb) => {
                oldCallbacks.push({ url, cb });
                return { data: { subscription: { unsubscribe: () => { entry.unsubscribed = true; } } } };
              }
            }
          };
        }
      };

      // 1. Online HTTP 500 with stale cached production config + existing in-memory userToken -> must fail closed & clear token
      global.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'internal error' }) });
      delete require.cache[require.resolve('../public/app.js')];
      let clientApp = require('../public/app.js');
      clientApp.state.userToken = 'in-memory-stale-prod-jwt';
      clientApp.state.user.id = 'prod-u-1';
      clientApp.state.user.isEmailVerified = true;

      await clientApp.initSupabaseAuth();
      assert.strictEqual(clientEvents.length, 0, 'Must never initialize Supabase client from stale cache on online HTTP 500');
      assert.strictEqual(clientApp.getSupabaseClient(), null);
      assert.strictEqual(clientApp.state.userToken, null);
      assert.strictEqual(localStore.getItem('taskly_user_token'), null);
      assert.strictEqual(localStore._map.has(`sb-${PRODUCTION_SUPABASE_REF}-auth-token`), false);

      // 2. Online timeout (AbortError) with stale cached production config + existing in-memory userToken -> must fail closed
      localStore.setItem('taskly_supabase_config_cache_http://localhost:3001', JSON.stringify({
        origin: 'http://localhost:3001',
        supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
        supabaseAnonKey: SYNTHETIC_PROD_KEY,
        savedAt: Date.now()
      }));
      localStore.setItem('taskly_user_token', 'in-memory-stale-prod-jwt');
      clientApp.state.userToken = 'in-memory-stale-prod-jwt';
      clientApp.state.user.id = 'prod-u-2';
      global.fetch = async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      };
      await clientApp.initSupabaseAuth();
      assert.strictEqual(clientEvents.length, 0, 'Must never initialize Supabase client from stale cache on timeout');
      assert.strictEqual(clientApp.state.userToken, null);
      assert.strictEqual(localStore.getItem('taskly_user_token'), null);

      // 3. Project switch in same runtime (Client A prod -> Client B staging): old subscription unsubscribed, stopAutoRefresh called, old callback cannot mutate new state
      let activePhase = 'prod';
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => activePhase === 'prod'
          ? { supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`, supabaseAnonKey: SYNTHETIC_PROD_KEY }
          : { supabaseUrl: STAGING_SUPABASE_URL, supabaseAnonKey: SYNTHETIC_STAGING_KEY }
      });

      await clientApp.initSupabaseAuth();
      assert.strictEqual(clientEvents.length, 1);
      assert.strictEqual(clientEvents[0].url, `https://${PRODUCTION_SUPABASE_REF}.supabase.co`);

      activePhase = 'staging';
      await clientApp.initSupabaseAuth();
      assert.strictEqual(clientEvents.length, 2);
      assert.strictEqual(clientEvents[0].unsubscribed, true);
      assert.strictEqual(clientEvents[0].stoppedAutoRefresh, true);
      assert.strictEqual(clientEvents[1].url, STAGING_SUPABASE_URL);

      // Trigger old client callback after switch -> must NOT mutate state
      oldCallbacks[0].cb('SIGNED_IN', {
        access_token: 'late-old-prod-jwt',
        user: { id: 'old-prod-user', email: 'old@prod.test', email_confirmed_at: '2026-01-01T00:00:00Z' }
      });
      assert.strictEqual(clientApp.state.userToken, null);
    });
  });

  test('J. public/app.js purges cross-origin project tokens even without sb-* storage keys, while keeping offline cache safe', async () => {
    await withRestoredBrowserGlobals(async () => {
      const localStore = makeStorageMock({
        // Active project recorded from previous Capacitor Vercel prod origin, with ONLY taskly_user_token + taskly_user (no sb-* keys!)
        taskly_active_supabase_project: JSON.stringify({
          origin: 'https://taskly-todo-app-4z1c.vercel.app',
          supabaseUrl: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          supabaseAnonKey: SYNTHETIC_PROD_KEY,
          updatedAt: Date.now()
        }),
        taskly_custom_api_url: 'http://localhost:3001',
        taskly_user_token: 'prod-token-without-sb-key',
        taskly_user: JSON.stringify({ id: 'prod-u-no-sb', email: 'prod@taskly.app', isEmailVerified: true })
      });

      global.localStorage = localStore;
      global.sessionStorage = makeStorageMock();
      global.navigator = { onLine: true };
      global.document = undefined;
      global.window = {
        location: { origin: 'https://localhost', hostname: 'localhost', port: '', protocol: 'https:', pathname: '/', search: '', hash: '', href: 'https://localhost/' },
        navigator: global.navigator,
        addEventListener: () => {},
        Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' }
      };
      global.location = global.window.location;

      let tokenAtGetSession = 'unset';
      global.window.supabase = {
        createClient: () => ({
          auth: {
            getSession: async () => {
              tokenAtGetSession = localStore.getItem('taskly_user_token');
              return { data: { session: null }, error: null };
            },
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } })
          }
        })
      };

      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ supabaseUrl: STAGING_SUPABASE_URL, supabaseAnonKey: SYNTHETIC_STAGING_KEY })
      });

      delete require.cache[require.resolve('../public/app.js')];
      const clientApp = require('../public/app.js');
      clientApp.loadStoredPreferences();
      assert.strictEqual(clientApp.state.userToken, 'prod-token-without-sb-key');

      await clientApp.initSupabaseAuth();
      assert.strictEqual(tokenAtGetSession, null, 'Cross-origin project change must purge taskly_user_token even without sb-* keys');
      assert.strictEqual(clientApp.state.userToken, null);

      // Verify genuinely offline mode uses same-origin cached staging config safely without network calls
      global.navigator.onLine = false;
      let offlineFetchCount = 0;
      global.fetch = async () => { offlineFetchCount++; throw new Error('should not fetch while offline'); };
      await clientApp.initSupabaseAuth();
      assert.strictEqual(offlineFetchCount, 0);
      assert.ok(clientApp.getSupabaseClient(), 'Genuinely offline launch should initialize from verified same-origin cached config');
    });
  });

  test('K. confirmed.html rejects insecure non-localhost Supabase URLs and verify-live-supabase routes to mock server on port 3001', async () => {
    const webHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'auth', 'confirmed.html'), 'utf8');
    const scriptMatches = Array.from(webHtml.matchAll(/<script>([\s\S]*?)<\/script>/g));
    const inlineScript = scriptMatches[scriptMatches.length - 1][1];

    const panels = new Map([
      ['panel-loading', {}],
      ['panel-success', {}],
      ['panel-expired', {}],
      ['panel-error', {}],
      ['expired-message', { textContent: '' }],
      ['error-message', { textContent: '' }]
    ]);
    const activePanels = new Set(['panel-loading']);
    for (const [id, obj] of panels.entries()) {
      obj.classList = {
        add: (c) => { if (c === 'active') activePanels.add(id); },
        remove: (c) => { if (c === 'active') activePanels.delete(id); },
        toggle: (c, f) => (f ? activePanels.add(id) : activePanels.delete(id)),
        contains: (c) => c === 'active' && activePanels.has(id)
      };
    }

    let authAttempts = 0;
    const sandbox = {
      console: { log: () => {}, warn: () => {}, error: () => {} },
      URL,
      URLSearchParams,
      document: {
        readyState: 'complete',
        getElementById: (id) => panels.get(id) || null,
        querySelectorAll: (sel) => (sel === '.status-panel' ? Array.from(panels.values()) : []),
        addEventListener: () => {}
      },
      window: {
        location: { search: '?token_hash=valid-hash&type=signup', hash: '', origin: 'http://localhost:3001' },
        supabase: {
          createClient: () => {
            authAttempts++;
            return { auth: { verifyOtp: async () => ({ error: null }) } };
          }
        }
      },
      fetch: async (url) => {
        if (String(url) === '/api/config') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ supabaseUrl: 'http://evil-non-localhost.example.com', supabaseAnonKey: SYNTHETIC_STAGING_KEY })
          };
        }
        authAttempts++;
        return { ok: true, status: 200, json: async () => ({}) };
      }
    };
    vm.runInNewContext(inlineScript, sandbox);
    await new Promise((r) => setTimeout(r, 15));
    assert.strictEqual(authAttempts, 0);
    assert.strictEqual(activePanels.has('panel-error'), true);

    // Mock server routing on active staging port 3001 via sendServerApiRequest
    const tmpStaging = makeTempDir({
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
      ].join('\n')
    });
    const receivedRequests = [];
    const mockHttpClient = {
      request: (options, onResponse) => {
        const req = new EventEmitter();
        const chunks = [];
        req.write = (c) => chunks.push(c);
        req.end = () => {
          receivedRequests.push({
            hostname: options.hostname,
            port: options.port,
            path: options.path,
            method: options.method,
            headers: options.headers,
            body: chunks.join('')
          });
          const res = new EventEmitter();
          res.statusCode = options.port === 3001 ? 401 : 500;
          onResponse(res);
          process.nextTick(() => {
            res.emit('data', JSON.stringify({ error: 'Unauthorized', targetPort: options.port }));
            res.emit('end');
          });
        };
        return req;
      }
    };
    try {
      const cfg = resolveVerificationConfig({
        env: { TASKLY_ENV: 'staging' },
        argv: ['node', 'verify-live-supabase.js'],
        rootDir: tmpStaging
      });
      assert.strictEqual(cfg.port, 3001);
      const apiRes = await sendServerApiRequest({
        method: 'GET',
        pathUrl: '/api/todos',
        token: null,
        port: cfg.port,
        httpClient: mockHttpClient
      });
      assert.strictEqual(apiRes.status, 401);
      assert.strictEqual(apiRes.body.targetPort, 3001);
      assert.strictEqual(receivedRequests.length, 1);
      assert.strictEqual(receivedRequests[0].hostname, 'localhost');
      assert.strictEqual(receivedRequests[0].port, 3001);
      assert.strictEqual(receivedRequests[0].path, '/api/todos');
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  });

  test('L. Browser-global cleanup helper restores window, navigator, localStorage, sessionStorage, document, location, and fetch even on test failure', async () => {
    const beforeDescriptors = BROWSER_GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);

    await assert.rejects(
      () => withRestoredBrowserGlobals(async () => {
        global.window = { customPollutedFlag: true };
        global.location = { origin: 'http://polluted.example' };
        global.navigator = { onLine: false };
        global.document = { body: {} };
        global.localStorage = makeStorageMock({ leak: '1' });
        global.sessionStorage = makeStorageMock({ leak: '2' });
        global.fetch = async () => { throw new Error('polluted fetch'); };
        throw new Error('simulated mid-test failure');
      }),
      /simulated mid-test failure/
    );

    for (const [key, expectedDesc] of beforeDescriptors) {
      const currentDesc = Object.getOwnPropertyDescriptor(globalThis, key);
      if (!expectedDesc) {
        assert.strictEqual(currentDesc, undefined, `Global "${key}" must not remain defined after failure`);
      } else {
        assert.strictEqual(currentDesc?.get, expectedDesc.get, `Global "${key}" getter must be restored`);
        assert.strictEqual(currentDesc?.value, expectedDesc.value, `Global "${key}" value must be restored`);
      }
    }
  });

  test('M. validateConfirmedSupabaseTarget, migrate-to-supabase.js, and legacy_customer_backfill.js reject non-Supabase/lookalike/trailing-dot targets while accepting valid prod & staging URLs', () => {
    const emptyRoot = makeTempDir({});
    const invalidTargets = [
      { url: 'https://evil.example.com', confirm: 'evil.example.com', match: /must be a valid \.supabase\.co host/i },
      { url: 'https://project.supabase.co.attacker.com', confirm: 'project.supabase.co.attacker.com', match: /must be a valid \.supabase\.co host/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co.evil.com`, confirm: `${PRODUCTION_SUPABASE_REF}.supabase.co.evil.com`, match: /must be a valid \.supabase\.co host/i },
      { url: `https://${PRODUCTION_SUPABASE_REF}.supabase.co.`, confirm: `${PRODUCTION_SUPABASE_REF}.supabase.co.`, match: /trailing dot|\.supabase\.co host/i },
      { url: `https://nested.${PRODUCTION_SUPABASE_REF}.supabase.co`, confirm: `nested.${PRODUCTION_SUPABASE_REF}`, match: /Malformed Supabase project hostname/i },
      { url: 'https://.supabase.co', confirm: 'emptyref', match: /SUPABASE_URL is malformed|Malformed Supabase project hostname/i },
      { url: 'https://-badref.supabase.co', confirm: '-badref', match: /Malformed Supabase project hostname/i },
      { url: 'https://badref-.supabase.co', confirm: 'badref-', match: /Malformed Supabase project hostname/i },
      { url: 'https://bad_ref.supabase.co', confirm: 'bad_ref', match: /Malformed Supabase project hostname/i }
    ];

    try {
      for (const tc of invalidTargets) {
        assert.throws(
          () => validateConfirmedSupabaseTarget({ rawUrl: tc.url, env: {}, confirmRef: tc.confirm }),
          tc.match,
          `validateConfirmedSupabaseTarget must reject ${tc.url}`
        );

        assert.throws(
          () => resolveMigrationConfig({
            env: {
              SUPABASE_URL: tc.url,
              SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY,
              MIGRATION_USER_ID: '11111111-1111-4111-8111-111111111111'
            },
            argv: ['node', 'migrate-to-supabase.js', `--confirm-project-ref=${tc.confirm}`],
            rootDir: emptyRoot
          }),
          tc.match,
          `resolveMigrationConfig must reject ${tc.url}`
        );

        assert.throws(
          () => resolveBackfillConfig({
            env: {
              SUPABASE_URL: tc.url,
              SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890'
            },
            argv: ['node', 'legacy_customer_backfill.js', '--dry-run', `--confirm-project-ref=${tc.confirm}`],
            rootDir: emptyRoot
          }),
          tc.match,
          `resolveBackfillConfig must reject ${tc.url}`
        );
      }

      // Positive checks: valid production URL and staging URL pass with explicit confirmation
      const prodUrl = `https://${PRODUCTION_SUPABASE_REF}.supabase.co`;
      const confirmedProd = validateConfirmedSupabaseTarget({ rawUrl: prodUrl, env: {}, confirmRef: PRODUCTION_SUPABASE_REF });
      assert.strictEqual(confirmedProd.supabaseUrl, prodUrl);
      assert.strictEqual(confirmedProd.projectRef, PRODUCTION_SUPABASE_REF);

      const confirmedStaging = validateConfirmedSupabaseTarget({ rawUrl: STAGING_SUPABASE_URL, env: { TASKLY_ENV: 'staging' }, confirmRef: STAGING_SUPABASE_REF });
      assert.strictEqual(confirmedStaging.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(confirmedStaging.projectRef, STAGING_SUPABASE_REF);

      const migProd = resolveMigrationConfig({
        env: { SUPABASE_URL: prodUrl, SUPABASE_ANON_KEY: SYNTHETIC_PROD_KEY },
        argv: ['node', 'migrate-to-supabase.js', `--confirm-project-ref=${PRODUCTION_SUPABASE_REF}`, '--user-id=44444444-4444-4444-8444-444444444444'],
        rootDir: emptyRoot
      });
      assert.strictEqual(migProd.supabaseUrl, prodUrl);
      assert.strictEqual(migProd.projectRef, PRODUCTION_SUPABASE_REF);
      assert.strictEqual(migProd.isStaging, false);

      const backfillProd = resolveBackfillConfig({
        env: { SUPABASE_URL: prodUrl, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_test_key_1234567890' },
        argv: ['node', 'legacy_customer_backfill.js', '--dry-run', `--confirm-project-ref=${PRODUCTION_SUPABASE_REF}`],
        rootDir: emptyRoot
      });
      assert.strictEqual(backfillProd.supabaseUrl, prodUrl);
      assert.strictEqual(backfillProd.executeMode, false);

      const stagingDir = makeTempDir({
        '.env.staging': [
          'PORT=3001',
          'DATA_STORE=supabase',
          `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
          `SUPABASE_ANON_KEY=${SYNTHETIC_STAGING_KEY}`
        ].join('\n')
      });
      try {
        const migStaging = resolveMigrationConfig({
          env: { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: path.join(stagingDir, '.env.staging') },
          argv: ['node', 'migrate-to-supabase.js', `--confirm-project-ref=${STAGING_SUPABASE_REF}`, '--user-id=44444444-4444-4444-8444-444444444444'],
          rootDir: stagingDir
        });
        assert.strictEqual(migStaging.supabaseUrl, STAGING_SUPABASE_URL);
        assert.strictEqual(migStaging.projectRef, STAGING_SUPABASE_REF);
        assert.strictEqual(migStaging.isStaging, true);
      } finally {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  test('N. Staging SQL preparation (static SQL check): 012_todo_tombstones restricts authenticated to SELECT-only, locks search_path/grants/RPCs, and staging_base_todos_schema excludes sample rows', () => {
    const tombstoneSql = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '012_todo_tombstones.sql'), 'utf8');
    const strippedTombstoneSql = tombstoneSql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');

    // Static SQL checks on table privileges and RLS configuration
    assert.match(strippedTombstoneSql, /ALTER TABLE public\.todo_tombstones ENABLE ROW LEVEL SECURITY;/i);
    assert.match(strippedTombstoneSql, /ALTER TABLE public\.todo_tombstones NO FORCE ROW LEVEL SECURITY;/i);
    assert.doesNotMatch(strippedTombstoneSql, /ALTER TABLE public\.todo_tombstones FORCE ROW LEVEL SECURITY;/i);

    assert.match(strippedTombstoneSql, /REVOKE REFERENCES,\s*TRIGGER,\s*TRUNCATE ON TABLE public\.todo_tombstones FROM authenticated;/i);
    assert.match(strippedTombstoneSql, /REVOKE INSERT,\s*UPDATE,\s*DELETE ON TABLE public\.todo_tombstones FROM authenticated;/i);
    assert.match(strippedTombstoneSql, /REVOKE ALL ON TABLE public\.todo_tombstones FROM PUBLIC;/i);
    assert.match(strippedTombstoneSql, /REVOKE ALL ON TABLE public\.todo_tombstones FROM anon;/i);
    assert.match(strippedTombstoneSql, /GRANT SELECT\s+ON TABLE public\.todo_tombstones\s+TO authenticated;/is);
    assert.doesNotMatch(
      strippedTombstoneSql,
      /GRANT\s+[^;]*\b(INSERT|UPDATE|DELETE|ALL|REFERENCES|TRIGGER|TRUNCATE)\b[^;]*\s+ON\s+(?:TABLE\s+)?public\.todo_tombstones\s+TO\s+[^;]*\bauthenticated\b/i,
      'authenticated must receive SELECT only on public.todo_tombstones'
    );

    // Static SQL checks on RLS policies: SELECT policy only; INSERT/UPDATE/DELETE policies dropped & absent
    assert.match(
      strippedTombstoneSql,
      /CREATE POLICY "todo_tombstones_select_authenticated" ON public\.todo_tombstones\s+FOR SELECT\s+TO authenticated\s+USING\s*\(\s*auth\.uid\(\)\s*=\s*user_id\s*\);/is
    );
    assert.match(strippedTombstoneSql, /DROP POLICY IF EXISTS "todo_tombstones_insert_authenticated" ON public\.todo_tombstones;/i);
    assert.match(strippedTombstoneSql, /DROP POLICY IF EXISTS "todo_tombstones_update_authenticated" ON public\.todo_tombstones;/i);
    assert.match(strippedTombstoneSql, /DROP POLICY IF EXISTS "todo_tombstones_delete_authenticated" ON public\.todo_tombstones;/i);

    const createPoliciesOnTombstones = strippedTombstoneSql.match(/CREATE POLICY\s+"[^"]+"\s+ON public\.todo_tombstones[^;]*;/gi) || [];
    assert.strictEqual(createPoliciesOnTombstones.length, 1, 'public.todo_tombstones must define only the authenticated SELECT policy');
    assert.doesNotMatch(
      strippedTombstoneSql,
      /CREATE POLICY[^;]*?ON public\.todo_tombstones[^;]*?\bFOR\s+(INSERT|UPDATE|DELETE|ALL)\b/i,
      'public.todo_tombstones must have no INSERT, UPDATE, DELETE, or ALL policies'
    );

    const searchPathMatches = strippedTombstoneSql.match(/SET search_path\s*=\s*pg_catalog,\s*pg_temp/gi) || [];
    assert.strictEqual(searchPathMatches.length, 2, 'Both SECURITY DEFINER function definitions in 012_todo_tombstones.sql must set search_path = pg_catalog, pg_temp');
    assert.doesNotMatch(strippedTombstoneSql, /SET search_path\s*=\s*pg_catalog,\s*public/i);

    // Static SQL inspection of each SECURITY DEFINER RPC definition and its function grants/revocations
    // (does not claim to prove PostgreSQL runtime execution without running a live cluster).
    const rpcSpecs = [
      {
        name: 'delete_todo_with_tombstone',
        defPattern: /CREATE OR REPLACE FUNCTION public\.delete_todo_with_tombstone\(p_todo_id TEXT\)[\s\S]*?\$\$;/i,
        sigPattern: 'public\\.delete_todo_with_tombstone\\(TEXT\\)',
        deleteOwnershipPattern: /DELETE FROM public\.todos[\s\S]*?WHERE\s+id\s*=\s*p_todo_id[\s\S]*?AND\s+user_id\s*=\s*v_uid\b/i,
        insertOwnershipPattern: /INSERT INTO public\.todo_tombstones\s*\(\s*user_id\s*,\s*todo_id\s*,\s*deleted_at\s*\)\s*VALUES\s*\(\s*v_uid\s*,/i
      },
      {
        name: 'clear_completed_todos_with_tombstones',
        defPattern: /CREATE OR REPLACE FUNCTION public\.clear_completed_todos_with_tombstones\(\)[\s\S]*?\$\$;/i,
        sigPattern: 'public\\.clear_completed_todos_with_tombstones\\(\\)',
        deleteOwnershipPattern: /DELETE FROM public\.todos[\s\S]*?WHERE\s+user_id\s*=\s*v_uid\b[\s\S]*?AND\s+completed\s*=\s*TRUE/i,
        insertOwnershipPattern: /INSERT INTO public\.todo_tombstones\s*\(\s*user_id\s*,\s*todo_id\s*,\s*deleted_at\s*\)\s*SELECT\s+v_uid\s*,/i
      }
    ];

    for (const rpc of rpcSpecs) {
      const fnMatch = tombstoneSql.match(rpc.defPattern);
      assert.ok(fnMatch, `Expected SQL definition for ${rpc.name}`);
      const fnSql = fnMatch[0];

      assert.match(fnSql, /\bSECURITY DEFINER\b/i, `${rpc.name} must declare SECURITY DEFINER`);
      assert.match(fnSql, /SET search_path\s*=\s*pg_catalog,\s*pg_temp/i, `${rpc.name} must pin search_path`);
      assert.match(fnSql, /v_uid\s*:=\s*auth\.uid\(\)\s*;/i, `${rpc.name} must derive v_uid from auth.uid()`);
      assert.match(
        fnSql,
        /IF\s+v_uid\s+IS\s+NULL\s+OR\s+COALESCE\(\s*auth\.role\(\)\s*,\s*''\s*\)\s*<>\s*'authenticated'\s+THEN[\s\S]*?ERRCODE\s*=\s*'42501'/i,
        `${rpc.name} SQL definition must check v_uid IS NOT NULL and auth.role() = 'authenticated'`
      );
      assert.match(fnSql, rpc.deleteOwnershipPattern, `${rpc.name} SQL definition must scope todos DELETE to user_id = v_uid`);
      assert.match(fnSql, rpc.insertOwnershipPattern, `${rpc.name} SQL definition must write tombstones under v_uid`);

      assert.match(tombstoneSql, new RegExp(`REVOKE ALL ON FUNCTION ${rpc.sigPattern} FROM PUBLIC;`, 'i'), `${rpc.name} must revoke ALL from PUBLIC`);
      assert.match(tombstoneSql, new RegExp(`REVOKE ALL ON FUNCTION ${rpc.sigPattern} FROM anon;`, 'i'), `${rpc.name} must revoke ALL from anon`);
      assert.match(tombstoneSql, new RegExp(`GRANT EXECUTE ON FUNCTION ${rpc.sigPattern} TO authenticated;`, 'i'), `${rpc.name} must grant EXECUTE to authenticated`);
    }

    const stagingBaseSql = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'staging_base_todos_schema.sql'), 'utf8');
    assert.match(stagingBaseSql, /CREATE TABLE IF NOT EXISTS public\.todos/i);
    assert.match(stagingBaseSql, /CREATE INDEX IF NOT EXISTS idx_todos_created_at/i);
    assert.match(stagingBaseSql, /ALTER TABLE public\.todos ENABLE ROW LEVEL SECURITY;/i);
    assert.doesNotMatch(stagingBaseSql, /INSERT INTO public\.todos/i);
    assert.doesNotMatch(stagingBaseSql, /58233a4e-2f73-49bf-b927-a5e59acbcf12|90bcd97e-6f57-4855-828f-a95ee31dd371|ad48a114-ca80-465b-b7ba-b97a8dbae729/);
    assert.match(stagingBaseSql, /scripts\/supabase-schema\.sql/i);
    assert.match(stagingBaseSql, /lines 1-24/i);
    assert.match(stagingBaseSql, /1\.\s+scripts\/staging_base_todos_schema\.sql[\s\S]*2\.\s+scripts\/001_multi_user_isolation\.sql[\s\S]*12\.\s+scripts\/012_todo_tombstones\.sql/);
  });

  test('O. Staging SQL security (static SQL check): staging_base_todos_schema.sql defines no policies with TO public or unconditional USING (true)/WITH CHECK (true)', () => {
    const stagingBaseSql = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'staging_base_todos_schema.sql'), 'utf8');
    const strippedSql = stagingBaseSql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');

    assert.match(strippedSql, /CREATE TABLE IF NOT EXISTS public\.todos/i);
    assert.match(strippedSql, /CREATE INDEX IF NOT EXISTS idx_todos_created_at/i);
    assert.match(strippedSql, /ALTER TABLE public\.todos ENABLE ROW LEVEL SECURITY;/i);

    for (const targetSql of [stagingBaseSql, strippedSql]) {
      assert.doesNotMatch(targetSql, /\bCREATE\s+POLICY\b/i, 'staging_base_todos_schema.sql must not create any baseline RLS policies');
      assert.doesNotMatch(targetSql, /\bTO\s+public\b/i, 'staging_base_todos_schema.sql must not grant access TO public');
      assert.doesNotMatch(targetSql, /\bUSING\s*\(\s*true\s*\)/i, 'staging_base_todos_schema.sql must not contain USING (true)');
      assert.doesNotMatch(targetSql, /\bWITH\s+CHECK\s*\(\s*true\s*\)/i, 'staging_base_todos_schema.sql must not contain WITH CHECK (true)');
    }
  });

  test('P. Staging SQL security (static SQL check): 012_todo_tombstones enforces verified postgres RPC ownership, BYPASSRLS, privileges, and fail-closed post-checks', () => {
    const tombstoneSql = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '012_todo_tombstones.sql'), 'utf8');
    const strippedSql = tombstoneSql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');

    // Pre-ownership verification block must run before ALTER FUNCTION ... OWNER TO postgres
    const alterDeleteIdx = strippedSql.search(/ALTER FUNCTION public\.delete_todo_with_tombstone\(TEXT\) OWNER TO postgres;/i);
    const alterClearIdx = strippedSql.search(/ALTER FUNCTION public\.clear_completed_todos_with_tombstones\(\) OWNER TO postgres;/i);
    assert.ok(alterDeleteIdx > -1, '012_todo_tombstones.sql must explicitly set OWNER TO postgres on delete_todo_with_tombstone(TEXT)');
    assert.ok(alterClearIdx > -1, '012_todo_tombstones.sql must explicitly set OWNER TO postgres on clear_completed_todos_with_tombstones()');

    const preCheckSql = strippedSql.slice(0, Math.min(alterDeleteIdx, alterClearIdx));
    assert.match(preCheckSql, /FROM pg_catalog\.pg_roles r[\s\S]*?WHERE r\.rolname = 'postgres'/i, 'Pre-check must verify postgres role exists before ALTER FUNCTION');
    assert.match(preCheckSql, /r\.rolbypassrls/i, 'Pre-check must inspect rolbypassrls on postgres');
    assert.match(preCheckSql, /RAISE EXCEPTION[\s\S]*?BYPASSRLS/i, 'Pre-check must fail closed if postgres lacks BYPASSRLS');
    assert.match(preCheckSql, /pg_catalog\.has_table_privilege\('postgres',\s*'public\.todos',\s*'SELECT'\)/i);
    assert.match(preCheckSql, /pg_catalog\.has_table_privilege\('postgres',\s*'public\.todos',\s*'DELETE'\)/i);
    assert.match(preCheckSql, /pg_catalog\.has_table_privilege\('postgres',\s*'public\.todo_tombstones',\s*'SELECT'\)/i);
    assert.match(preCheckSql, /pg_catalog\.has_table_privilege\('postgres',\s*'public\.todo_tombstones',\s*'INSERT'\)/i);
    assert.match(preCheckSql, /pg_catalog\.has_table_privilege\('postgres',\s*'public\.todo_tombstones',\s*'UPDATE'\)/i);

    // Post-creation fail-closed verification block must inspect pg_proc/pg_roles for both RPCs
    const postCheckSql = strippedSql.slice(Math.max(alterDeleteIdx, alterClearIdx));
    assert.match(postCheckSql, /'public\.delete_todo_with_tombstone\(text\)'/i);
    assert.match(postCheckSql, /'public\.clear_completed_todos_with_tombstones\(\)'/i);
    assert.match(postCheckSql, /pg_catalog\.pg_get_userbyid\(p\.proowner\)/i);
    assert.match(postCheckSql, /IF v_owner_name <> 'postgres' THEN\s*RAISE EXCEPTION/i);
    assert.match(postCheckSql, /IF NOT COALESCE\(v_fn\.rolbypassrls,\s*FALSE\) THEN\s*RAISE EXCEPTION/i);
    assert.match(postCheckSql, /IF NOT COALESCE\(v_fn\.prosecdef,\s*FALSE\) THEN\s*RAISE EXCEPTION/i);
    assert.match(postCheckSql, /'search_path=pg_catalog,pg_temp'/i);
    assert.match(postCheckSql, /pg_catalog\.has_table_privilege\(v_owner_name,\s*'public\.todos',\s*'DELETE'\)/i);
    assert.match(postCheckSql, /pg_catalog\.has_table_privilege\(v_owner_name,\s*'public\.todo_tombstones',\s*'INSERT'\)/i);
    assert.match(postCheckSql, /pg_catalog\.has_table_privilege\(v_owner_name,\s*'public\.todo_tombstones',\s*'UPDATE'\)/i);
    assert.doesNotMatch(
      strippedSql,
      /has_function_privilege\s*\(\s*'public'/i,
      "012_todo_tombstones.sql must not call invalid has_function_privilege('public', ...)"
    );
    assert.match(postCheckSql, /p\.proowner/i);
    assert.match(postCheckSql, /p\.proacl/i);
    assert.match(postCheckSql, /pg_catalog\.aclexplode\s*\(\s*COALESCE\(\s*v_fn\.proacl\s*,\s*pg_catalog\.acldefault\(\s*'f'\s*,\s*v_fn\.proowner\s*\)\s*\)\s*\)/is);
    assert.match(postCheckSql, /acl\.grantee\s*=\s*0/i);
    assert.match(postCheckSql, /acl\.privilege_type\s*=\s*'EXECUTE'/i);
    assert.match(postCheckSql, /pg_catalog\.has_function_privilege\('anon',\s*v_fn\.oid,\s*'EXECUTE'\)/i);
    assert.match(postCheckSql, /pg_catalog\.has_function_privilege\('authenticated',\s*v_fn\.oid,\s*'EXECUTE'\)/i);
    assert.match(postCheckSql, /c\.relrowsecurity/i);
    assert.match(postCheckSql, /pg_catalog\.has_table_privilege\('authenticated',\s*'public\.todo_tombstones',\s*'INSERT'\)/i);
  });

  test('Q. Post-migration check (static SQL check): 001_post_migration_check.sql validates local/referenced FK columns, uses IS DISTINCT FROM for NULL-safe policy/missing-policy checks, and stays read-only', () => {
    const postCheckPath = path.join(ROOT_DIR, 'scripts', '001_post_migration_check.sql');
    const postCheckSql = fs.readFileSync(postCheckPath, 'utf8');
    const strippedSql = postCheckSql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');
    const strippedNoStrings = strippedSql.replace(/'(?:''|[^'])*'/g, "''");

    // 1. Read-only guarantee: no SQL DML/DDL mutation keywords outside string literals & comments
    assert.doesNotMatch(
      strippedNoStrings,
      /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i,
      'scripts/001_post_migration_check.sql must remain strictly read-only'
    );

    // 2. Foreign key validation: local public.todos(user_id), referenced auth.users(id), single-column FK, ON DELETE RESTRICT
    const fkStart = strippedSql.indexOf('SELECT\n    c.contype,');
    const rlsStart = strippedSql.indexOf('SELECT c.relrowsecurity, c.relforcerowsecurity');
    const privStart = strippedSql.indexOf('SELECT COUNT(*) INTO v_anon_priv_count');
    assert.ok(fkStart > -1 && rlsStart > fkStart && privStart > rlsStart, 'Expected FK, RLS, and privilege assertion sections in 001_post_migration_check.sql');
    const fkSection = strippedSql.slice(fkStart, rlsStart);
    assert.match(fkSection, /JOIN pg_attribute la ON la\.attrelid = t\.oid AND la\.attnum = c\.conkey\[1\]/i);
    assert.match(fkSection, /JOIN pg_attribute fa ON fa\.attrelid = ft\.oid AND fa\.attnum = c\.confkey\[1\]/i);
    assert.match(fkSection, /v_fk_contype IS DISTINCT FROM 'f'/i);
    assert.match(fkSection, /v_local_schema IS DISTINCT FROM 'public'/i);
    assert.match(fkSection, /v_local_table IS DISTINCT FROM 'todos'/i);
    assert.match(fkSection, /v_conkey_len IS DISTINCT FROM 1 OR v_local_col IS DISTINCT FROM 'user_id'/i);
    assert.match(fkSection, /v_confkey_len IS DISTINCT FROM 1[\s\S]*v_fk_schema IS DISTINCT FROM 'auth'[\s\S]*v_fk_table IS DISTINCT FROM 'users'[\s\S]*v_fk_col IS DISTINCT FROM 'id'/i);
    assert.match(fkSection, /v_fk_deltype IS DISTINCT FROM 'r'/i);
    assert.doesNotMatch(fkSection, /<>/, 'FK validation block must use IS DISTINCT FROM rather than nullable <>');

    // 3. Policy validation: NULL-safe IS DISTINCT FROM checks and missing-policy fail-closed guards
    const rlsAndPolicySection = strippedSql.slice(rlsStart, privStart);

    assert.match(rlsAndPolicySection, /IF NOT FOUND OR v_rls_enabled IS DISTINCT FROM true THEN/i);
    assert.match(rlsAndPolicySection, /IF v_rls_forced IS DISTINCT FROM true THEN/i);
    assert.match(rlsAndPolicySection, /IF v_policy_count IS DISTINCT FROM 4 THEN/i);
    assert.match(rlsAndPolicySection, /AND roles::text\[\] IS DISTINCT FROM ARRAY\['authenticated'\]::text\[\]/i);
    assert.doesNotMatch(rlsAndPolicySection, /<>/, 'Policy & RLS validation must use IS DISTINCT FROM rather than nullable <>');

    const policyExpectations = [
      { name: 'todos_select_authenticated', cmd: 'SELECT', requireQual: true, requireWithCheck: false },
      { name: 'todos_insert_authenticated', cmd: 'INSERT', requireQual: false, requireWithCheck: true },
      { name: 'todos_update_authenticated', cmd: 'UPDATE', requireQual: true, requireWithCheck: true },
      { name: 'todos_delete_authenticated', cmd: 'DELETE', requireQual: true, requireWithCheck: false }
    ];

    for (const pol of policyExpectations) {
      const polMatch = rlsAndPolicySection.match(
        new RegExp(`policyname = '${pol.name}'[\\s\\S]*?(?=policyname = 'todos_|-- 6\\. Verify Table Privileges|$)`, 'i')
      );
      assert.ok(polMatch, `Expected policy check block for ${pol.name}`);
      const polSql = polMatch[0];

      // Missing policy check
      assert.match(polSql, /IF NOT FOUND OR v_cmd IS NULL THEN\s*RAISE EXCEPTION/i, `${pol.name} must fail closed when missing`);
      assert.match(polSql, new RegExp(`IF v_cmd IS DISTINCT FROM '${pol.cmd}' THEN`, 'i'));
      assert.match(polSql, /IF v_permissive IS DISTINCT FROM 'PERMISSIVE' THEN/i);
      assert.match(polSql, /IF v_roles IS DISTINCT FROM ARRAY\['authenticated'\]::TEXT\[\] THEN/i);

      if (pol.requireQual) {
        assert.match(
          polSql,
          /IF v_qual IS NULL OR replace\(v_qual,\s*' ',\s*''\) IS DISTINCT FROM '\(auth\.uid\(\)=user_id\)' THEN/i,
          `${pol.name} must reject NULL or unexpected USING expression`
        );
      } else {
        assert.match(polSql, /IF v_qual IS NOT NULL THEN/i);
      }

      if (pol.requireWithCheck) {
        assert.match(
          polSql,
          /IF v_with_check IS NULL OR replace\(v_with_check,\s*' ',\s*''\) IS DISTINCT FROM '\(auth\.uid\(\)=user_id\)' THEN/i,
          `${pol.name} must reject NULL or unexpected WITH CHECK expression`
        );
      } else {
        assert.match(polSql, /IF v_with_check IS NOT NULL THEN/i);
      }
    }

    // 4. Verify three-valued SQL NULL semantics contrast (model of why `IS DISTINCT FROM` fixes the old `<>` bug)
    const sqlDistinctFrom = (a, b) => (a === null || b === null ? a !== b : a !== b);
    const oldSqlNotEqual = (a, b) => (a === null || b === null ? false : a !== b);
    assert.strictEqual(oldSqlNotEqual(null, '(auth.uid()=user_id)'), false, 'Old nullable <> silently skipped NULL policy expressions');
    assert.strictEqual(sqlDistinctFrom(null, '(auth.uid()=user_id)'), true, 'IS DISTINCT FROM catches NULL policy expressions');
    assert.strictEqual(sqlDistinctFrom('wrong_col', 'user_id'), true, 'Incorrect local FK column triggers failure');
    assert.strictEqual(sqlDistinctFrom('wrong_ref_col', 'id'), true, 'Incorrect referenced FK column triggers failure');
    assert.strictEqual(sqlDistinctFrom(3, 4), true, 'Missing policy count triggers failure');
  });

  test('R. Staging remediation batch (static SQL checks): verifies 003, 004_streak, 010, 011, and 012 fixes without altering Smart Lists FORCE RLS', () => {
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');

    // 1. 003_habit_streaks_schema.sql excludes all-postponed days in Step 2.3 report backfill
    const sql003 = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '003_habit_streaks_schema.sql'), 'utf8'));
    assert.match(sql003, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    assert.match(
      sql003,
      /UPDATE public\.smart_routine_reports[\s\S]*?WHERE eligible_count = 0[\s\S]*?AND total_routines > 0[\s\S]*?AND cancelled_count = 0[\s\S]*?AND postponed_count = 0;/is
    );
    assert.doesNotMatch(sql003, /FORCE ROW LEVEL SECURITY/i, '003 must not alter Smart Lists FORCE RLS settings');

    // 2. 004_streak_reset_and_carry_forward.sql enforces strict ISO + Gregorian calendar validation and ELSE false guards
    const sql004Streak = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '004_streak_reset_and_carry_forward.sql'), 'utf8'));
    assert.match(sql004Streak, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    const isoRegexStr = '\\^\\\\d\\{4\\}-\\(0\\[1-9\\]\\|1\\[0-2\\]\\)-\\(0\\[1-9\\]\\|\\[12\\]\\\\d\\|3\\[01\\]\\)\\$';
    assert.match(sql004Streak, new RegExp(`r\\.date IS NULL OR r\\.date !~ '${isoRegexStr}'`));
    assert.match(
      sql004Streak,
      new RegExp(`ADD CONSTRAINT chk_smart_completions_date_iso[\\s\\S]*CHECK\\s*\\([\\s\\S]*CASE[\\s\\S]*WHEN date ~ '${isoRegexStr}' THEN[\\s\\S]*% 400 = 0[\\s\\S]*ELSE false[\\s\\S]*END`, 'i')
    );
    assert.match(
      sql004Streak,
      new RegExp(`ADD CONSTRAINT chk_smart_completions_orig_date_valid[\\s\\S]*CASE[\\s\\S]*WHEN date ~ '${isoRegexStr}' THEN[\\s\\S]*THEN original_date <= date::DATE[\\s\\S]*ELSE false[\\s\\S]*END`, 'i')
    );
    assert.doesNotMatch(
      sql004Streak,
      /ADD CONSTRAINT chk_smart_completions_orig_date_valid[\s\S]*ELSE NULL/i,
      'chk_smart_completions_orig_date_valid must return FALSE rather than NULL on invalid dates'
    );

    // Compatibility check of the exact ISO pattern against valid vs malformed dates
    const isoRe = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    for (const validDate of ['2026-11-10', '2024-02-29', '2026-01-01', '2026-12-31']) {
      assert.strictEqual(isoRe.test(validDate), true, `Expected intended date ${validDate} to match strict ISO regex`);
    }
    for (const invalidDate of ['2026-13-01', '2026-00-10', '2026-11-32', '11-10-2026', '2026-1-5', 'not-a-date']) {
      assert.strictEqual(isoRe.test(invalidDate), false, `Expected malformed date ${invalidDate} to fail strict ISO regex`);
    }

    // 3. 010_smart_lists_adapter_columns.sql removes redundant index, revokes DDL privileges from authenticated, keeps ENABLE RLS, & reloads PostgREST
    const sql010 = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '010_smart_lists_adapter_columns.sql'), 'utf8'));
    assert.match(sql010, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    assert.doesNotMatch(sql010, /CREATE INDEX[^;]*idx_smart_completions_user_routine_date/i, '010 must not recreate redundant idx_smart_completions_user_routine_date');
    assert.match(sql010, /DROP INDEX IF EXISTS public\.idx_smart_completions_user_routine_date;/i);
    for (const tbl of ['smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings']) {
      assert.match(
        sql010,
        new RegExp(`REVOKE REFERENCES,\\s*TRIGGER,\\s*TRUNCATE ON TABLE public\\.${tbl} FROM authenticated;`, 'i'),
        `010 must explicitly revoke REFERENCES, TRIGGER, TRUNCATE from authenticated on ${tbl}`
      );
      assert.match(sql010, new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY;`, 'i'));
    }
    assert.doesNotMatch(sql010, /FORCE ROW LEVEL SECURITY/i, '010 must not alter Smart Lists FORCE RLS settings');
    assert.match(sql010, /NOTIFY pgrst,\s*'reload schema';[\s\S]*COMMIT;/i);

    // 4. 011_todo_backup_completed_at.sql adds fail-closed prerequisite checks, post-migration verification, & PostgREST reload
    const sql011 = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '011_todo_backup_completed_at.sql'), 'utf8'));
    assert.match(sql011, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    const alter011Idx = sql011.search(/ALTER TABLE public\.todos\s+ADD COLUMN IF NOT EXISTS completed_at/i);
    const createIdx011Idx = sql011.search(/CREATE INDEX IF NOT EXISTS idx_todos_user_completed_at/i);
    assert.ok(alter011Idx > -1 && createIdx011Idx > alter011Idx);

    const pre011Sql = sql011.slice(0, alter011Idx);
    assert.match(pre011Sql, /pg_catalog\.to_regclass\('public\.todos'\) IS NULL/i);
    assert.match(pre011Sql, /column_name = 'user_id'[\s\S]*udt_name = 'uuid'[\s\S]*is_nullable = 'NO'/i);
    assert.match(pre011Sql, /relrowsecurity[\s\S]*relforcerowsecurity/i);
    assert.match(pre011Sql, /RAISE EXCEPTION/i);

    const post011Sql = sql011.slice(createIdx011Idx);
    assert.match(post011Sql, /column_name = 'completed_at'/i);
    assert.match(post011Sql, /indisvalid/i);
    assert.match(post011Sql, /c\.relname = 'idx_todos_user_completed_at'/i);
    assert.match(post011Sql, /relrowsecurity[\s\S]*relforcerowsecurity/i);
    assert.match(post011Sql, /NOTIFY pgrst,\s*'reload schema';[\s\S]*COMMIT;/i);

    // 5. 012_todo_tombstones.sql emits NOTIFY pgrst before COMMIT while retaining RPC ownership/ACL checks
    const sql012 = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '012_todo_tombstones.sql'), 'utf8'));
    assert.match(sql012, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    assert.match(sql012, /NOTIFY pgrst,\s*'reload schema';\s*COMMIT;/i);
  });

  test('S. Migration 011 post-migration index verification: enforces table ownership, validity, readiness, key column order, and DESC direction', () => {
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const sql011 = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, 'scripts', '011_todo_backup_completed_at.sql'), 'utf8'));

    assert.match(sql011, /\bBEGIN;[\s\S]*\bCOMMIT;/i);
    const postCheckIdx = sql011.search(/v_idx_cols\s+NAME\[\];/i);
    assert.ok(postCheckIdx > -1, '011 must declare pg_catalog index verification variables');

    const postSql = sql011.slice(postCheckIdx);
    // 1. Belongs to public.todos and public schema index name
    assert.match(postSql, /n\.nspname = 'public'/i);
    assert.match(postSql, /t\.relname = 'todos'/i);
    assert.match(postSql, /cn\.nspname = 'public'/i);
    assert.match(postSql, /c\.relname = 'idx_todos_user_completed_at'/i);
    assert.match(postSql, /c\.relkind = 'i'/i);

    // 2. Valid, ready, non-expression, non-partial
    assert.match(postSql, /i\.indisvalid/i);
    assert.match(postSql, /i\.indisready/i);
    assert.match(postSql, /i\.indexprs IS NOT NULL/i);
    assert.match(postSql, /i\.indpred IS NOT NULL/i);

    // 3. Exact key count, column sequence (user_id, completed_at), and sort direction (ASC, DESC)
    assert.match(postSql, /i\.indnkeyatts::integer/i);
    assert.match(postSql, /i\.indnatts::integer/i);
    assert.match(postSql, /pg_catalog\.unnest\(i\.indkey\) WITH ORDINALITY/i);
    assert.match(postSql, /ARRAY\['user_id', 'completed_at'\]::name\[\]/i);
    assert.match(postSql, /pg_catalog\.unnest\(i\.indoption\) WITH ORDINALITY/i);
    assert.match(postSql, /\(\(k\.opt & 1\) = 1\)/i);
    assert.match(postSql, /ARRAY\[false, true\]::boolean\[\]/i);

    // 4. Fail-closed NULL-safe comparisons using IS DISTINCT FROM
    assert.match(postSql, /v_idx_valid IS DISTINCT FROM true/i);
    assert.match(postSql, /v_idx_ready IS DISTINCT FROM true/i);
    assert.match(postSql, /v_idx_has_expr IS DISTINCT FROM false/i);
    assert.match(postSql, /v_idx_has_pred IS DISTINCT FROM false/i);
    assert.match(postSql, /v_idx_nkeyatts IS DISTINCT FROM 2/i);
    assert.match(postSql, /v_idx_natts IS DISTINCT FROM 2/i);
    assert.match(postSql, /v_idx_cols IS DISTINCT FROM ARRAY\['user_id', 'completed_at'\]::name\[\]/i);
    assert.match(postSql, /v_idx_desc_flags IS DISTINCT FROM ARRAY\[false, true\]::boolean\[\]/i);

    // 5. Model the exact NULL-safe predicate against index catalog states
    const verify011IndexState = (row) => {
      if (!row || row.nspname !== 'public' || row.relname !== 'todos' || row.idxName !== 'idx_todos_user_completed_at') {
        return false; // Equivalent to SELECT ... INTO yielding all NULLs -> IS DISTINCT FROM triggers RAISE EXCEPTION
      }
      if (row.indisvalid !== true || row.indisready !== true) return false;
      if (row.hasExpr !== false || row.hasPred !== false) return false;
      if (row.indnkeyatts !== 2 || row.indnatts !== 2) return false;
      if (!Array.isArray(row.cols) || row.cols[0] !== 'user_id' || row.cols[1] !== 'completed_at') return false;
      if (!Array.isArray(row.descFlags) || row.descFlags[0] !== false || row.descFlags[1] !== true) return false;
      return true;
    };

    assert.strictEqual(
      verify011IndexState({
        nspname: 'public',
        relname: 'todos',
        idxName: 'idx_todos_user_completed_at',
        indisvalid: true,
        indisready: true,
        hasExpr: false,
        hasPred: false,
        indnkeyatts: 2,
        indnatts: 2,
        cols: ['user_id', 'completed_at'],
        descFlags: [false, true]
      }),
      true,
      'Correct index definition must pass'
    );

    assert.strictEqual(
      verify011IndexState({
        nspname: 'public',
        relname: 'todos',
        idxName: 'idx_todos_user_completed_at',
        indisvalid: true,
        indisready: true,
        hasExpr: false,
        hasPred: false,
        indnkeyatts: 2,
        indnatts: 2,
        cols: ['completed_at', 'user_id'],
        descFlags: [true, false]
      }),
      false,
      'Wrong column order must fail'
    );

    assert.strictEqual(
      verify011IndexState({
        nspname: 'public',
        relname: 'todos',
        idxName: 'idx_todos_user_completed_at',
        indisvalid: true,
        indisready: true,
        hasExpr: false,
        hasPred: false,
        indnkeyatts: 2,
        indnatts: 2,
        cols: ['user_id', 'completed_at'],
        descFlags: [false, false]
      }),
      false,
      'Ascending completed_at instead of DESC must fail'
    );

    assert.strictEqual(verify011IndexState(null), false, 'Missing index must fail');

    assert.strictEqual(
      verify011IndexState({
        nspname: 'public',
        relname: 'todos',
        idxName: 'idx_todos_user_completed_at',
        indisvalid: false,
        indisready: true,
        hasExpr: false,
        hasPred: false,
        indnkeyatts: 2,
        indnatts: 2,
        cols: ['user_id', 'completed_at'],
        descFlags: [false, true]
      }),
      false,
      'Invalid index must fail'
    );
  });

  test('T. staging_continuation_preflight.sql ACL inspection: strictly isolates authenticated grantee from postgres/service_role MAINTAIN and preserves DDL privilege checks', () => {
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const preflightSql = stripSqlComments(
      fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'staging_continuation_preflight.sql'), 'utf8')
    );

    // 1. Verify Step 6 uses direct pg_class.relacl aclexplode (not information_schema.role_table_grants which hides MAINTAIN)
    assert.match(preflightSql, /WITH table_acl AS \(/i);
    assert.match(preflightSql, /aclexplode\(COALESCE\(c\.relacl,\s*acldefault\('r',\s*c\.relowner\)\)\)\s+a/i);
    assert.match(preflightSql, /LEFT JOIN pg_roles r ON r\.oid = a\.grantee/i);
    assert.match(preflightSql, /CASE WHEN a\.grantee = 0 THEN 'PUBLIC' ELSE r\.rolname END AS grantee_name/i);
    assert.match(preflightSql, /WHERE c\.relnamespace = v_public_nsp[\s\S]*AND c\.relname = v_tbl\.relname[\s\S]*AND c\.relkind = 'r'/i);

    // 2. Verify exact FILTER scoping on authenticated, grantable, forbidden DDL privs, and anon/PUBLIC
    assert.match(
      preflightSql,
      /ARRAY_AGG\(DISTINCT privilege_type ORDER BY privilege_type\) FILTER \(WHERE grantee_name = 'authenticated'\)/i
    );
    assert.match(
      preflightSql,
      /COUNT\(\*\) FILTER \(WHERE grantee_name = 'authenticated' AND is_grantable = true\)/i
    );
    assert.match(
      preflightSql,
      /COUNT\(\*\) FILTER \(WHERE grantee_name = 'authenticated' AND privilege_type IN \('REFERENCES', 'TRIGGER', 'TRUNCATE'\)\)/i
    );
    assert.match(
      preflightSql,
      /COUNT\(\*\) FILTER \(WHERE grantee_name IN \('anon', 'PUBLIC'\)\)/i
    );
    assert.match(
      preflightSql,
      /v_auth_privileges <> ARRAY\['DELETE', 'INSERT', 'SELECT', 'UPDATE'\]::TEXT\[\]/i
    );

    // 3. Deterministic model of PostgreSQL 17 relacl explosion vs role_table_grants SQL-standard filter
    const ACL_BITS = [
      ['a', 'INSERT'],
      ['r', 'SELECT'],
      ['w', 'UPDATE'],
      ['d', 'DELETE'],
      ['D', 'TRUNCATE'],
      ['x', 'REFERENCES'],
      ['t', 'TRIGGER'],
      ['m', 'MAINTAIN']
    ];
    const explodeRelacl = (aclEntries) => {
      const rows = [];
      for (const { grantee, bits, grantable = false } of aclEntries) {
        for (const [ch, priv] of ACL_BITS) {
          if (bits.includes(ch)) {
            rows.push({ grantee_name: grantee, privilege_type: priv, is_grantable: grantable });
          }
        }
      }
      return rows;
    };
    const evaluatePreflightStep6 = (aclEntries) => {
      const rows = explodeRelacl(aclEntries);
      const authPrivs = Array.from(
        new Set(rows.filter(r => r.grantee_name === 'authenticated').map(r => r.privilege_type))
      ).sort();
      const forbiddenCount = rows.filter(
        r => r.grantee_name === 'authenticated' && ['REFERENCES', 'TRIGGER', 'TRUNCATE'].includes(r.privilege_type)
      ).length;
      const unauthCount = rows.filter(r => r.grantee_name === 'anon' || r.grantee_name === 'PUBLIC').length;
      return { authPrivs, forbiddenCount, unauthCount };
    };
    const simulateRoleTableGrants = (aclEntries, roleName) => {
      const SQL_STANDARD_PRIVS = new Set(['INSERT', 'SELECT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']);
      return Array.from(
        new Set(
          explodeRelacl(aclEntries)
            .filter(r => r.grantee_name === roleName && SQL_STANDARD_PRIVS.has(r.privilege_type))
            .map(r => r.privilege_type)
        )
      ).sort();
    };

    // Case A: Exact staging relacl state (postgres/service_role have MAINTAIN, authenticated has arwd only)
    const stagingRelacl = [
      { grantee: 'postgres', bits: 'arwdDxtm' },
      { grantee: 'authenticated', bits: 'arwd' },
      { grantee: 'service_role', bits: 'arwdDxtm' }
    ];
    const step6Staging = evaluatePreflightStep6(stagingRelacl);
    assert.deepStrictEqual(step6Staging.authPrivs, ['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    assert.strictEqual(step6Staging.forbiddenCount, 0);
    assert.strictEqual(step6Staging.unauthCount, 0);
    assert.deepStrictEqual(simulateRoleTableGrants(stagingRelacl, 'authenticated'), ['DELETE', 'INSERT', 'SELECT', 'UPDATE']);

    // Case B: If authenticated actually has arwdm (PG 17 MAINTAIN granted), aclexplode catches it while role_table_grants hides it
    const authWithMaintainRelacl = [
      { grantee: 'postgres', bits: 'arwdDxtm' },
      { grantee: 'authenticated', bits: 'arwdm' }
    ];
    const step6Maintain = evaluatePreflightStep6(authWithMaintainRelacl);
    assert.deepStrictEqual(step6Maintain.authPrivs, ['DELETE', 'INSERT', 'MAINTAIN', 'SELECT', 'UPDATE']);
    assert.deepStrictEqual(simulateRoleTableGrants(authWithMaintainRelacl, 'authenticated'), ['DELETE', 'INSERT', 'SELECT', 'UPDATE']);

    // Case C: Missing grantee filter leaks owner MAINTAIN privilege (explains false positive if grantee filter omitted)
    const unfilteredPrivs = Array.from(new Set(explodeRelacl(stagingRelacl).map(r => r.privilege_type))).sort();
    assert.strictEqual(unfilteredPrivs.includes('MAINTAIN'), true);

    // Case D: Strict REFERENCES / TRIGGER / TRUNCATE / anon / PUBLIC detection stays enforced
    const excessDdlRelacl = [
      { grantee: 'postgres', bits: 'arwdDxtm' },
      { grantee: 'authenticated', bits: 'arwdx' },
      { grantee: 'anon', bits: 'r' }
    ];
    const step6Excess = evaluatePreflightStep6(excessDdlRelacl);
    assert.strictEqual(step6Excess.forbiddenCount, 1);
    assert.strictEqual(step6Excess.unauthCount, 1);
  });

  test('U. Migration 004 hardening: Gregorian calendar validation, safe original_date guard, conflict aborts, staging docs & safe re-runs', () => {
    const raw004 = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '004_streak_reset_and_carry_forward.sql'), 'utf8');
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const sql004 = stripSqlComments(raw004);

    // 1. Documentation, transaction boundary, PostgREST reload, security model, and non-destructive rollback
    assert.match(raw004, /dhuxdiqtxdogsmdbgpzd/, 'Migration 004 header must identify staging project ref dhuxdiqtxdogsmdbgpzd');
    assert.doesNotMatch(raw004, /Production Database Migration Proposal/i, 'Stale production migration header must be removed');
    assert.doesNotMatch(raw004, /applied in production/i, 'Stale production preflight wording must be removed');
    assert.doesNotMatch(raw004, /liucmamlownxfshnaxtc/, 'Migration 004 must never embed production ref');
    assert.doesNotMatch(raw004, /(postgres:\/\/|postgresql:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sbp_)/i, 'Must not embed credentials or connection strings');
    assert.match(sql004, /\bBEGIN;[\s\S]*NOTIFY pgrst,\s*'reload schema';\s*COMMIT;/i);
    assert.doesNotMatch(sql004, /FORCE ROW LEVEL SECURITY/i, 'Must not alter Smart Lists FORCE RLS posture');
    assert.match(raw004, /OPTION A: Non-Destructive Rollback[\s\S]*DROP INDEX IF EXISTS public\.idx_smart_completions_user_original_date/);

    // 2. Column verification after ADD COLUMN IF NOT EXISTS + conflict checks for constraints and index
    assert.match(sql004, /column_name = 'streak_reset_at'[\s\S]*v_udt_name IS DISTINCT FROM 'timestamptz'[\s\S]*RAISE EXCEPTION 'Migration 004 conflict/i);
    assert.match(sql004, /column_name = 'original_date'[\s\S]*v_udt_name IS DISTINCT FROM 'date'[\s\S]*RAISE EXCEPTION 'Migration 004 conflict/i);
    assert.match(sql004, /c\.conname = 'chk_smart_completions_date_iso'[\s\S]*RAISE EXCEPTION 'Migration 004 conflict: Existing constraint chk_smart_completions_date_iso/i);
    assert.match(sql004, /c\.conname = 'chk_smart_completions_orig_date_valid'[\s\S]*RAISE EXCEPTION 'Migration 004 conflict: Existing constraint chk_smart_completions_orig_date_valid/i);
    assert.match(sql004, /c\.relname = 'idx_smart_completions_user_original_date'[\s\S]*v_idx_pred_norm IS DISTINCT FROM 'original_dateisnotnull'[\s\S]*v_idx_cols IS DISTINCT FROM ARRAY\['user_id', 'original_date'\]::name\[\]/i);

    // 3. Model the exact CHECK constraint expressions from Migration 004 (verifying zero unsafe casts & no UNKNOWN bypass)
    const ISO_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const isGregorianValid = (dateStr) => {
      if (typeof dateStr !== 'string' || !ISO_RE.test(dateStr)) return false;
      const year = Number(dateStr.slice(0, 4));
      const month = Number(dateStr.slice(5, 7));
      const day = Number(dateStr.slice(8, 10));
      if (year < 1) return false;
      let maxDay = 31;
      if ([4, 6, 9, 11].includes(month)) maxDay = 30;
      else if (month === 2) maxDay = (year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0)) ? 29 : 28;
      return day <= maxDay;
    };

    // Mirrors chk_smart_completions_date_iso and chk_smart_completions_orig_date_valid returning strict boolean
    const evaluateRowConstraints = (row) => {
      const dateIsoPass = isGregorianValid(row.date);
      let origDatePass;
      if (row.original_date === null || row.original_date === undefined) {
        origDatePass = true;
      } else if (!isGregorianValid(row.date)) {
        // Safely short-circuits BEFORE date::DATE cast and returns FALSE (never NULL/UNKNOWN)
        origDatePass = false;
      } else {
        origDatePass = row.original_date <= row.date;
      }
      return {
        accepted: dateIsoPass && origDatePass,
        dateIsoPass,
        origDatePass
      };
    };

    // Valid dates including Gregorian leap-year rules (2024 leap, 2000 400-yr leap)
    for (const d of ['2024-02-29', '2000-02-29', '2026-01-31', '2025-04-30', '2026-11-10', '2026-12-31']) {
      assert.strictEqual(evaluateRowConstraints({ date: d, original_date: null }).accepted, true, `Valid date ${d} with NULL original_date must pass`);
      assert.strictEqual(evaluateRowConstraints({ date: d, original_date: d }).accepted, true, `Valid date ${d} with original_date == date must pass`);
    }
    assert.strictEqual(evaluateRowConstraints({ date: '2026-03-01', original_date: '2026-02-28' }).accepted, true);

    // Invalid calendar dates (even when original_date IS NULL or non-NULL) must be rejected without throwing cast error or returning NULL bypass
    for (const badDate of ['2026-02-30', '2025-04-31', '2025-02-29', '1900-02-29', '0000-01-01', '2026-13-01', 'not-a-date', null]) {
      const withNullOrig = evaluateRowConstraints({ date: badDate, original_date: null });
      assert.strictEqual(withNullOrig.dateIsoPass, false, `Invalid date ${String(badDate)} must fail chk_smart_completions_date_iso when original_date is NULL`);
      assert.strictEqual(withNullOrig.accepted, false, `Invalid date ${String(badDate)} must be rejected when original_date is NULL`);

      const withNonNullOrig = evaluateRowConstraints({ date: badDate, original_date: '2025-01-01' });
      assert.strictEqual(withNonNullOrig.origDatePass, false, `Invalid completion date ${String(badDate)} must evaluate chk_smart_completions_orig_date_valid to false (no NULL/UNKNOWN bypass)`);
      assert.strictEqual(withNonNullOrig.accepted, false);
    }

    // original_date later than completion date must fail
    const laterOrig = evaluateRowConstraints({ date: '2026-11-10', original_date: '2026-11-11' });
    assert.strictEqual(laterOrig.dateIsoPass, true);
    assert.strictEqual(laterOrig.origDatePass, false);
    assert.strictEqual(laterOrig.accepted, false);

    // 4. Simulate Migration 004 idempotency vs conflict detection across columns, constraints, and index
    const ISO_LITERAL = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$';
    const compactDef = (s) => String(s || '').toLowerCase().replace(/["()\s]/g, '');
    const checkDateIsoDef = (con) => {
      if (!con || con.contype !== 'c' || con.convalidated !== true) return false;
      const c = compactDef(con.def);
      return con.def.includes(ISO_LITERAL)
        && c.includes('casewhen')
        && c.includes('elsefalseend')
        && (c.includes(',1,4::integer>=1') || c.includes('1,4::text::integer>=1'))
        && c.includes('4,6,9,11')
        && c.includes('%400=0')
        && c.includes('%4=0')
        && c.includes('%100<>0')
        && c.includes('then29else28end')
        && c.includes('then30')
        && c.includes('else31');
    };
    const checkOrigDateDef = (con) => {
      if (!con || con.contype !== 'c' || con.convalidated !== true) return false;
      const c = compactDef(con.def);
      return con.def.includes(ISO_LITERAL)
        && c.includes('original_dateisnullorcasewhen')
        && (c.includes(',1,4::integer>=1') || c.includes('1,4::text::integer>=1'))
        && c.includes('4,6,9,11')
        && c.includes('%400=0')
        && c.includes('%4=0')
        && c.includes('%100<>0')
        && c.includes('then29else28end')
        && c.includes('thenoriginal_date<=date::date')
        && c.includes('elsefalseend')
        && !c.includes('elsenull');
    };
    const simulateMigration004Rerun = (state) => {
      const s = state.streakResetCol;
      if (!s || s.udt !== 'timestamptz' || s.nullable !== 'YES' || (s.defaultNorm && s.defaultNorm !== 'null')) {
        throw new Error('CONFLICT: streak_reset_at');
      }
      const o = state.originalDateCol;
      if (!o || o.udt !== 'date' || o.nullable !== 'YES' || (o.defaultNorm && o.defaultNorm !== 'null')) {
        throw new Error('CONFLICT: original_date');
      }
      if (!checkDateIsoDef(state.dateIsoConstraint)) {
        throw new Error('CONFLICT: chk_smart_completions_date_iso');
      }
      if (!checkOrigDateDef(state.origDateConstraint)) {
        throw new Error('CONFLICT: chk_smart_completions_orig_date_valid');
      }
      const idx = state.partialIndex;
      if (!idx || idx.relkind !== 'i' || idx.table !== 'smart_routine_completions'
          || !idx.indisvalid || !idx.indisready || idx.hasExpr || !idx.hasPred
          || compactDef(idx.pred) !== 'original_dateisnotnull'
          || idx.cols.join(',') !== 'user_id,original_date'
          || idx.descFlags.join(',') !== 'false,false') {
        throw new Error('CONFLICT: idx_smart_completions_user_original_date');
      }
      return 'APPLIED_IDEMPOTENTLY';
    };

    // Real PostgreSQL-decompiled constraint definitions pass re-run cleanly
    const validCatalogState = {
      streakResetCol: { udt: 'timestamptz', nullable: 'YES', defaultNorm: null },
      originalDateCol: { udt: 'date', nullable: 'YES', defaultNorm: 'null' },
      dateIsoConstraint: {
        contype: 'c',
        convalidated: true,
        def: "CHECK (CASE WHEN ((date)::text ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$'::text) THEN (((\"substring\"((date)::text, 1, 4))::integer >= 1) AND ((\"substring\"((date)::text, 9, 2))::integer <= CASE WHEN ((\"substring\"((date)::text, 6, 2))::integer = ANY (ARRAY[4, 6, 9, 11])) THEN 30 WHEN ((\"substring\"((date)::text, 6, 2))::integer = 2) THEN CASE WHEN ((((\"substring\"((date)::text, 1, 4))::integer % 400) = 0) OR ((((\"substring\"((date)::text, 1, 4))::integer % 4) = 0) AND (((\"substring\"((date)::text, 1, 4))::integer % 100) <> 0))) THEN 29 ELSE 28 END ELSE 31 END)) ELSE false END)"
      },
      origDateConstraint: {
        contype: 'c',
        convalidated: true,
        def: "CHECK (((original_date IS NULL) OR CASE WHEN ((date)::text ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$'::text) THEN CASE WHEN (((\"substring\"((date)::text, 1, 4))::integer >= 1) AND ((\"substring\"((date)::text, 9, 2))::integer <= CASE WHEN ((\"substring\"((date)::text, 6, 2))::integer = ANY (ARRAY[4, 6, 9, 11])) THEN 30 WHEN ((\"substring\"((date)::text, 6, 2))::integer = 2) THEN CASE WHEN ((((\"substring\"((date)::text, 1, 4))::integer % 400) = 0) OR ((((\"substring\"((date)::text, 1, 4))::integer % 4) = 0) AND (((\"substring\"((date)::text, 1, 4))::integer % 100) <> 0))) THEN 29 ELSE 28 END ELSE 31 END)) THEN (original_date <= (date)::date) ELSE false END ELSE false END))"
      },
      partialIndex: {
        relkind: 'i',
        table: 'smart_routine_completions',
        indisvalid: true,
        indisready: true,
        hasExpr: false,
        hasPred: true,
        pred: '(original_date IS NOT NULL)',
        cols: ['user_id', 'original_date'],
        descFlags: [false, false]
      }
    };
    assert.strictEqual(simulateMigration004Rerun(validCatalogState), 'APPLIED_IDEMPOTENTLY');
    assert.strictEqual(simulateMigration004Rerun(validCatalogState), 'APPLIED_IDEMPOTENTLY');

    // Conflicting same-name objects must abort
    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      streakResetCol: { udt: 'text', nullable: 'YES', defaultNorm: null }
    }), /CONFLICT: streak_reset_at/);

    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      originalDateCol: { udt: 'date', nullable: 'NO', defaultNorm: null }
    }), /CONFLICT: original_date/);

    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      dateIsoConstraint: { contype: 'c', convalidated: true, def: "CHECK (((date)::text ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$'::text))" }
    }), /CONFLICT: chk_smart_completions_date_iso/);

    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      origDateConstraint: { contype: 'c', convalidated: true, def: "CHECK (((original_date IS NULL) OR (original_date <= CASE WHEN ((date)::text ~ '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$'::text) THEN (date)::date ELSE NULL END)))" }
    }), /CONFLICT: chk_smart_completions_orig_date_valid/);

    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      partialIndex: { ...validCatalogState.partialIndex, hasPred: false, pred: null }
    }), /CONFLICT: idx_smart_completions_user_original_date/);

    assert.throws(() => simulateMigration004Rerun({
      ...validCatalogState,
      partialIndex: { ...validCatalogState.partialIndex, indisvalid: false }
    }), /CONFLICT: idx_smart_completions_user_original_date/);
  });

  test('V. Migration 011 hardening: staging marker, prerequisite column types, completed_at conflicts, index conflicts & idempotency', () => {
    const raw011 = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '011_todo_backup_completed_at.sql'), 'utf8');
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const sql011 = stripSqlComments(raw011);

    // 1. Static SQL and documentation checks
    assert.match(raw011, /dhuxdiqtxdogsmdbgpzd/);
    assert.match(raw011, /NOT authoritative Supabase project detection/i);
    assert.match(raw011, /ESTIMATES.*NOT verified historical completion/is);
    assert.doesNotMatch(raw011, /(postgres:\/\/|postgresql:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sbp_)/i);
    assert.match(sql011, /\bBEGIN;\s*SET LOCAL taskly\.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';/i);
    assert.match(sql011, /c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';/);
    assert.match(sql011, /\('completed',\s*'bool'\)[\s\S]*\('created_at',\s*'timestamptz'\)[\s\S]*\('updated_at',\s*'timestamptz'\)/);
    assert.match(sql011, /ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ DEFAULT NULL;[\s\S]*Migration 011 conflict: public\.todos\.completed_at/);
    assert.match(sql011, /JOIN pg_catalog\.pg_am am ON am\.oid = c\.relam/i);
    assert.match(sql011, /v_idx_unique IS DISTINCT FROM false/i);
    assert.match(sql011, /v_idx_amname IS DISTINCT FROM 'btree'/i);
    assert.match(sql011, /NOTIFY pgrst,\s*'reload schema';\s*COMMIT;/i);

    // 2. Deterministic behavioral model of Migration 011
    const EXPECTED_REF = 'dhuxdiqtxdogsmdbgpzd';
    const FORBIDDEN_PROD = 'liucmamlownxfshnaxtc';
    const clean = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

    const simulateMigration011 = (state) => {
      const next = structuredClone(state);
      // 0A: Staging operator assertion & env guard
      const tEnv = clean(next.settings?.['taskly.env'])?.toLowerCase() || null;
      const aEnv = clean(next.settings?.['app.environment'])?.toLowerCase() || null;
      if (tEnv === 'production' || aEnv === 'production'
          || (tEnv !== null && tEnv !== 'staging')
          || (aEnv !== null && aEnv !== 'staging')) {
        throw new Error('ENV_LOCK_REJECTED');
      }
      const refs = {
        target: clean(next.settings?.['taskly.target_project_ref']),
        expected: clean(next.settings?.['taskly.expected_supabase_ref']),
        app: clean(next.settings?.['app.supabase_project_ref']),
        sb: clean(next.settings?.['supabase.project_ref'])
      };
      if (Object.values(refs).includes(FORBIDDEN_PROD)) throw new Error('FORBIDDEN_PRODUCTION_REF');
      const resolved = refs.target || refs.expected || refs.app || refs.sb;
      if (!resolved) throw new Error('MISSING_PROJECT_ASSERTION');
      if (Object.values(refs).some((r) => r !== null && r !== EXPECTED_REF)) {
        throw new Error('PROJECT_ASSERTION_MISMATCH');
      }

      // 0B: Table, prerequisite column types, and ENABLE+FORCE RLS
      if (!next.hasTodosTable) throw new Error('MISSING_TODOS_TABLE');
      const cols = next.columns || {};
      if (!cols.user_id || cols.user_id.udt !== 'uuid' || cols.user_id.nullable !== 'NO') {
        throw new Error('PREREQ_TYPE_CONFLICT:user_id');
      }
      for (const [name, expUdt] of [['completed', 'bool'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']]) {
        if (!cols[name] || cols[name].udt !== expUdt) {
          throw new Error(`PREREQ_TYPE_CONFLICT:${name}`);
        }
      }
      if (next.rlsEnabled !== true || next.rlsForced !== true) {
        throw new Error('PREREQ_RLS_REQUIRED');
      }

      // 1: ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ DEFAULT NULL + verify
      if (!cols.completed_at) {
        cols.completed_at = { udt: 'timestamptz', nullable: 'YES', defaultValue: null };
      }
      const ca = cols.completed_at;
      const caDefNorm = ca.defaultValue == null
        ? null
        : String(ca.defaultValue).replace(/\s*::\s*(timestamptz|timestamp with time zone|text)\s*/gi, '').trim().toLowerCase();
      if (ca.udt !== 'timestamptz' || ca.nullable !== 'YES' || (caDefNorm !== null && caDefNorm !== 'null')) {
        throw new Error('CONFLICT:completed_at');
      }

      // 2 & 3: Estimate backfill + clear stale active completed_at
      for (const row of next.rows || []) {
        if (row.completed === true && row.completed_at == null) {
          row.completed_at = row.updated_at || row.created_at || 'NOW_FALLBACK';
        } else if (row.completed === false && row.completed_at != null) {
          row.completed_at = null;
        }
      }

      // 4 & 5: Index verification & post-check RLS
      const idx = next.index;
      if (!idx || idx.table !== 'todos' || idx.schema !== 'public' || idx.relkind !== 'i'
          || idx.indisvalid !== true || idx.indisready !== true
          || idx.indisunique !== false || idx.amname !== 'btree'
          || idx.hasExpr !== false || idx.hasPred !== false
          || idx.indnkeyatts !== 2 || idx.indnatts !== 2
          || (idx.cols || []).join(',') !== 'user_id,completed_at'
          || (idx.descFlags || []).join(',') !== 'false,true') {
        throw new Error('INDEX_POSTCHECK_FAILED');
      }
      if (next.rlsEnabled !== true || next.rlsForced !== true) {
        throw new Error('POSTCHECK_RLS_LOST');
      }
      next.reloadedSchema = true;
      return next;
    };

    const validState = () => ({
      settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd' },
      hasTodosTable: true,
      columns: {
        user_id: { udt: 'uuid', nullable: 'NO' },
        completed: { udt: 'bool', nullable: 'NO' },
        created_at: { udt: 'timestamptz', nullable: 'NO' },
        updated_at: { udt: 'timestamptz', nullable: 'YES' }
      },
      rlsEnabled: true,
      rlsForced: true,
      rows: [
        { id: 't1', completed: true, updated_at: '2026-12-01T10:00:00Z', created_at: '2026-12-01T08:00:00Z', completed_at: null },
        { id: 't2', completed: true, updated_at: null, created_at: '2026-12-01T07:00:00Z', completed_at: '2026-12-01T09:30:00Z' },
        { id: 't3', completed: false, updated_at: '2026-12-01T11:00:00Z', created_at: '2026-12-01T06:00:00Z', completed_at: '2026-12-01T09:00:00Z' }
      ],
      index: {
        schema: 'public',
        table: 'todos',
        relkind: 'i',
        indisvalid: true,
        indisready: true,
        indisunique: false,
        amname: 'btree',
        hasExpr: false,
        hasPred: false,
        indnkeyatts: 2,
        indnatts: 2,
        cols: ['user_id', 'completed_at'],
        descFlags: [false, true]
      }
    });

    // Wrong / production / missing project assertion
    assert.throws(() => simulateMigration011({ ...validState(), settings: {} }), /MISSING_PROJECT_ASSERTION/);
    assert.throws(() => simulateMigration011({
      ...validState(),
      settings: { 'taskly.target_project_ref': 'liucmamlownxfshnaxtc' }
    }), /FORBIDDEN_PRODUCTION_REF/);
    assert.throws(() => simulateMigration011({
      ...validState(),
      settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'supabase.project_ref': 'wrongref' }
    }), /PROJECT_ASSERTION_MISMATCH/);
    assert.throws(() => simulateMigration011({
      ...validState(),
      settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'taskly.env': 'production' }
    }), /ENV_LOCK_REJECTED/);

    // Incorrect prerequisite column types
    const badCompletedType = validState();
    badCompletedType.columns.completed.udt = 'text';
    assert.throws(() => simulateMigration011(badCompletedType), /PREREQ_TYPE_CONFLICT:completed/);

    const badCreatedType = validState();
    badCreatedType.columns.created_at.udt = 'varchar';
    assert.throws(() => simulateMigration011(badCreatedType), /PREREQ_TYPE_CONFLICT:created_at/);

    const badUpdatedType = validState();
    badUpdatedType.columns.updated_at.udt = 'date';
    assert.throws(() => simulateMigration011(badUpdatedType), /PREREQ_TYPE_CONFLICT:updated_at/);

    const badUserNullable = validState();
    badUserNullable.columns.user_id.nullable = 'YES';
    assert.throws(() => simulateMigration011(badUserNullable), /PREREQ_TYPE_CONFLICT:user_id/);

    // Conflicting completed_at definitions/defaults
    const badCompletedAtType = validState();
    badCompletedAtType.columns.completed_at = { udt: 'text', nullable: 'YES', defaultValue: null };
    assert.throws(() => simulateMigration011(badCompletedAtType), /CONFLICT:completed_at/);

    const badCompletedAtNullable = validState();
    badCompletedAtNullable.columns.completed_at = { udt: 'timestamptz', nullable: 'NO', defaultValue: null };
    assert.throws(() => simulateMigration011(badCompletedAtNullable), /CONFLICT:completed_at/);

    const badCompletedAtDefault = validState();
    badCompletedAtDefault.columns.completed_at = { udt: 'timestamptz', nullable: 'YES', defaultValue: 'now()' };
    assert.throws(() => simulateMigration011(badCompletedAtDefault), /CONFLICT:completed_at/);

    // Index conflicts
    const ascIdx = validState();
    ascIdx.index.descFlags = [false, false];
    assert.throws(() => simulateMigration011(ascIdx), /INDEX_POSTCHECK_FAILED/);

    const wrongColsIdx = validState();
    wrongColsIdx.index.cols = ['completed_at', 'user_id'];
    assert.throws(() => simulateMigration011(wrongColsIdx), /INDEX_POSTCHECK_FAILED/);

    const invalidIdx = validState();
    invalidIdx.index.indisvalid = false;
    assert.throws(() => simulateMigration011(invalidIdx), /INDEX_POSTCHECK_FAILED/);

    const uniqueIdx = validState();
    uniqueIdx.index.indisunique = true;
    assert.throws(() => simulateMigration011(uniqueIdx), /INDEX_POSTCHECK_FAILED/);

    const nonBtreeIdx = validState();
    nonBtreeIdx.index.amname = 'hash';
    assert.throws(() => simulateMigration011(nonBtreeIdx), /INDEX_POSTCHECK_FAILED/);

    const ginIdx = validState();
    ginIdx.index.amname = 'gin';
    assert.throws(() => simulateMigration011(ginIdx), /INDEX_POSTCHECK_FAILED/);

    // Idempotent execution & backfill preservation
    const run1 = simulateMigration011(validState());
    assert.strictEqual(run1.reloadedSchema, true);
    assert.strictEqual(run1.rows[0].completed_at, '2026-12-01T10:00:00Z');
    assert.strictEqual(run1.rows[1].completed_at, '2026-12-01T09:30:00Z'); // Existing completed_at untouched
    assert.strictEqual(run1.rows[2].completed_at, null); // Stale non-completed cleared

    // Re-run with PG-normalized NULL::timestamp with time zone default succeeds idempotently
    run1.columns.completed_at.defaultValue = 'NULL::timestamp with time zone';
    const run2 = simulateMigration011(run1);
    assert.deepStrictEqual(run2.rows, run1.rows);
    assert.strictEqual(run2.reloadedSchema, true);
  });
});
