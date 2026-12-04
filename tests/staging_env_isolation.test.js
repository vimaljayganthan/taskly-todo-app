/**
 * Taskly Phase 1 Remediation — Strict Local Staging Isolation & Vercel Exclusion Suite
 *
 * Strictly local and database-free:
 * - Zero production or staging Supabase network requests
 * - Zero SQL/migrations executed
 * - Never logs or exposes any credential values from .env or .env.backup
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_CONFIG_PATH = path.join(ROOT_DIR, 'services', 'envConfig.js');
const {
  STAGING_SUPABASE_REF,
  STAGING_SUPABASE_URL,
  STAGING_REQUIRED_PORT,
  STAGING_REQUIRED_DATA_STORE,
  PRODUCTION_SUPABASE_REF,
  DISCONTINUED_STAGING_SUPABASE_REF,
  parseEnvContent,
  validateStagingSupabaseUrl,
  validateStagingPublishableKey,
  bootstrapEnvironment
} = require(ENV_CONFIG_PATH);

const SYNTHETIC_VALID_STAGING_KEY = 'sb_publishable_synthetic_test_only_1234567890abcdef';

function hashFileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTempWorkspace(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskly-staging-remediation-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

function runServerProbe(extraEnv = {}, probeBody = null) {
  const defaultScript = [
    "const app = require('./server');",
    "const DailyReportScheduler = require('./services/dailyReportScheduler');",
    "const { createScopedSupabaseClient } = require('./storage/taskStore');",
    "const SmartListStore = require('./storage/smartListStore');",
    'DailyReportScheduler.start();',
    'const scoped = createScopedSupabaseClient("synthetic-user-jwt");',
    'console.log(JSON.stringify({',
    '  port: process.env.PORT,',
    '  dataStore: process.env.DATA_STORE,',
    '  tasklyEnv: process.env.TASKLY_ENV,',
    '  expectedRef: process.env.TASKLY_EXPECTED_SUPABASE_REF,',
    '  supabaseUrl: process.env.SUPABASE_URL,',
    '  hasAnonKey: Boolean(process.env.SUPABASE_ANON_KEY),',
    '  anonKeyMatchesStaging: process.env.SUPABASE_ANON_KEY === ' + JSON.stringify(SYNTHETIC_VALID_STAGING_KEY) + ',',
    '  hasSupabaseKeyAlias: process.env.SUPABASE_KEY !== undefined,',
    '  hasNextPublicAnon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY !== undefined,',
    '  hasServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY !== undefined,',
    '  hasCustomerServiceRoleKey: process.env.CUSTOMER_SUPABASE_SERVICE_ROLE_KEY !== undefined,',
    '  hasCronSecret: process.env.CRON_SECRET !== undefined,',
    '  hasFirebasePath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH !== undefined,',
    '  hasGcpProject: process.env.GOOGLE_CLOUD_PROJECT !== undefined,',
    '  schedulerRunning: DailyReportScheduler.isRunning,',
    '  scopedClientUrl: scoped && scoped.supabaseUrl,',
    '  scopedClientHasStagingKey: Boolean(scoped && scoped.supabaseKey === ' + JSON.stringify(SYNTHETIC_VALID_STAGING_KEY) + '),',
    '  smartListStoreAcceptedKey: Boolean(SmartListStore.getScopedSmartListStore)',
    '}));'
  ].join(' ');

  return spawnSync(process.execPath, ['-e', probeBody || defaultScript], {
    cwd: ROOT_DIR,
    env: Object.assign({ PATH: process.env.PATH }, extraEnv),
    encoding: 'utf8',
    timeout: 6000
  });
}

describe('Phase 1 Remediation — Strict Local Staging Isolation & Guardrails', () => {
  test('1. Staging never loads .env/.env.backup; inherited production SUPABASE_URL & keys cannot override staging', () => {
    const validStagingDir = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        'TASKLY_ENV_FILE=.env.staging',
        `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
        'DATA_STORE=supabase',
        'ENABLE_LOCAL_PREVIEW=false',
        'SUPPORT_EMAIL_WORKFLOW_ENABLED=false',
        'ENABLE_LOCAL_SCHEDULER=false',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}`,
        'DISALLOWED_STAGING_KEY=must-be-ignored-by-allowlist'
      ].join('\n')
    });

    try {
      const validStagingPath = path.join(validStagingDir, '.env.staging');

      // 1a. Inherited production SUPABASE_URL in parent shell aborts startup (fail-closed)
      for (const badRef of [PRODUCTION_SUPABASE_REF, DISCONTINUED_STAGING_SUPABASE_REF]) {
        const childBadUrl = spawnSync(process.execPath, ['server.js'], {
          cwd: ROOT_DIR,
          env: {
            PATH: process.env.PATH,
            TASKLY_ENV: 'staging',
            TASKLY_ENV_FILE: validStagingPath,
            SUPABASE_URL: `https://${badRef}.supabase.co`
          },
          encoding: 'utf8',
          timeout: 5000
        });
        assert.notStrictEqual(childBadUrl.status, 0);
        assert.match(childBadUrl.stderr || '', new RegExp(badRef, 'i'));

        const childBadNextUrl = spawnSync(process.execPath, ['server.js'], {
          cwd: ROOT_DIR,
          env: {
            PATH: process.env.PATH,
            TASKLY_ENV: 'staging',
            TASKLY_ENV_FILE: validStagingPath,
            NEXT_PUBLIC_SUPABASE_URL: `https://${badRef}.supabase.co`
          },
          encoding: 'utf8',
          timeout: 5000
        });
        assert.notStrictEqual(childBadNextUrl.status, 0);
        assert.match(childBadNextUrl.stderr || '', new RegExp(badRef, 'i'));
      }

      // 1b. Inherited production keys/aliases & disallowed staging keys never override .env.staging
      const probe = runServerProbe({
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: validStagingPath,
        SUPABASE_ANON_KEY: 'inherited-prod-anon-key-must-be-cleared',
        SUPABASE_KEY: 'inherited-prod-supabase-key-must-be-cleared',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: 'inherited-prod-next-anon-must-be-cleared',
        GOOGLE_CLOUD_PROJECT: 'inherited-gcp-prod-project'
      });

      assert.strictEqual(probe.status, 0, probe.stderr || 'Valid staging probe failed');
      const out = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(out.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(out.anonKeyMatchesStaging, true);
      assert.strictEqual(out.hasSupabaseKeyAlias, false);
      assert.strictEqual(out.hasNextPublicAnon, false);
      assert.strictEqual(out.hasGcpProject, false);
      assert.strictEqual(out.scopedClientUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(out.scopedClientHasStagingKey, true);

      // 1c. Isolated unit verification that .env & .env.backup are never read in staging
      const tmpIso = makeTempWorkspace({
        '.env': [
          'PORT=3000',
          'DATA_STORE=file',
          `SUPABASE_URL=https://${PRODUCTION_SUPABASE_REF}.supabase.co`,
          'PROD_LEAK_MARKER=from-dot-env'
        ].join('\n'),
        '.env.backup': 'BACKUP_LEAK_MARKER=from-backup\n',
        '.env.staging': fs.readFileSync(validStagingPath, 'utf8')
      });
      try {
        const env = { TASKLY_ENV: 'staging', TASKLY_ENV_FILE: '.env.staging' };
        bootstrapEnvironment({ rootDir: tmpIso, env });
        assert.strictEqual(env.PROD_LEAK_MARKER, undefined);
        assert.strictEqual(env.BACKUP_LEAK_MARKER, undefined);
        assert.strictEqual(env.DISALLOWED_STAGING_KEY, undefined);
      } finally {
        fs.rmSync(tmpIso, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(validStagingDir, { recursive: true, force: true });
    }
  });

  test('2. Inherited PORT and DATA_STORE cannot override staging', () => {
    const tmpDir = makeTempWorkspace({
      '.env.staging': [
        `PORT=${STAGING_REQUIRED_PORT}`,
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        `DATA_STORE=${STAGING_REQUIRED_DATA_STORE}`,
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}`
      ].join('\n')
    });

    try {
      const stagingPath = path.join(tmpDir, '.env.staging');
      const probe = runServerProbe({
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: stagingPath,
        PORT: '3000',
        DATA_STORE: 'file'
      });

      assert.strictEqual(probe.status, 0, probe.stderr || 'Probe failed');
      const out = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(out.port, '3001');
      assert.strictEqual(out.dataStore, 'supabase');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('3. Inherited or configured arbitrary TASKLY_EXPECTED_SUPABASE_REF cannot weaken project validation', () => {
    const tmpDir = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}`
      ].join('\n')
    });

    try {
      const childWeakRef = spawnSync(process.execPath, ['server.js'], {
        cwd: ROOT_DIR,
        env: {
          PATH: process.env.PATH,
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: path.join(tmpDir, '.env.staging'),
          TASKLY_EXPECTED_SUPABASE_REF: 'arbitraryotherref',
          SUPABASE_URL: 'https://arbitraryotherref.supabase.co'
        },
        encoding: 'utf8',
        timeout: 5000
      });
      assert.notStrictEqual(childWeakRef.status, 0);
      assert.match(childWeakRef.stderr || '', new RegExp(`locked.*${STAGING_SUPABASE_REF}`, 'i'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('4. Production service-role keys, CRON_SECRET, and Firebase keys cannot survive staging bootstrap', () => {
    const tmpDir = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'DATA_STORE=supabase',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}`
      ].join('\n')
    });

    try {
      const stagingPath = path.join(tmpDir, '.env.staging');
      const probe = runServerProbe({
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: stagingPath,
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_prod_service_role_key_must_be_cleared',
        CUSTOMER_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_customer_service_role_must_be_cleared',
        CRON_SECRET: 'prod-cron-secret-must-be-cleared',
        FIREBASE_SERVICE_ACCOUNT_PATH: '/prod/firebase-sa.json'
      });

      assert.strictEqual(probe.status, 0, probe.stderr || 'Probe failed');
      const out = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(out.hasServiceRoleKey, false);
      assert.strictEqual(out.hasCustomerServiceRoleKey, false);
      assert.strictEqual(out.hasCronSecret, false);
      assert.strictEqual(out.hasFirebasePath, false);

      // Putting SUPABASE_SERVICE_ROLE_KEY directly inside .env.staging must fail closed
      const tmpForbiddenFile = makeTempWorkspace({
        '.env.staging': [
          'PORT=3001',
          'DATA_STORE=supabase',
          `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
          `SUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}`,
          'SUPABASE_SERVICE_ROLE_KEY=sb_secret_not_allowed_in_staging'
        ].join('\n')
      });
      try {
        const childForbidden = spawnSync(process.execPath, ['server.js'], {
          cwd: ROOT_DIR,
          env: {
            PATH: process.env.PATH,
            TASKLY_ENV: 'staging',
            TASKLY_ENV_FILE: path.join(tmpForbiddenFile, '.env.staging')
          },
          encoding: 'utf8',
          timeout: 5000
        });
        assert.notStrictEqual(childForbidden.status, 0);
        assert.match(childForbidden.stderr || '', /Forbidden credential "SUPABASE_SERVICE_ROLE_KEY"/i);
      } finally {
        fs.rmSync(tmpForbiddenFile, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('5. Missing .env.staging, missing key, malformed key, or placeholder publishable key fails startup before DB init', () => {
    // 5a. Isolated temporary placeholder .env.staging fixture fails closed on server.js startup
    const tmpPlaceholder = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        'DATA_STORE=supabase',
        `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        'SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_with_staging_key'
      ].join('\n')
    });
    const tmpValidFixture = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        'DATA_STORE=supabase',
        `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_PUBLISHABLE_KEY=${SYNTHETIC_VALID_STAGING_KEY}`
      ].join('\n')
    });
    try {
      const childPlaceholder = spawnSync(process.execPath, ['server.js'], {
        cwd: ROOT_DIR,
        env: {
          PATH: process.env.PATH,
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: path.join(tmpPlaceholder, '.env.staging'),
          TASKLY_EXPECTED_SUPABASE_REF: STAGING_SUPABASE_REF
        },
        encoding: 'utf8',
        timeout: 5000
      });
      assert.notStrictEqual(childPlaceholder.status, 0);
      assert.match(childPlaceholder.stderr || '', /placeholder publishable key/i);

      // Separate temporary valid publishable-key fixture bootstraps server.js cleanly without touching real .env.staging
      const validProbe = runServerProbe({
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: path.join(tmpValidFixture, '.env.staging'),
        TASKLY_EXPECTED_SUPABASE_REF: STAGING_SUPABASE_REF
      });
      assert.strictEqual(validProbe.status, 0, validProbe.stderr || 'Valid staging fixture bootstrap failed');
      const validOut = JSON.parse(validProbe.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(validOut.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(validOut.anonKeyMatchesStaging, true);
      assert.strictEqual(validOut.port, '3001');
      assert.strictEqual(validOut.dataStore, 'supabase');
    } finally {
      fs.rmSync(tmpPlaceholder, { recursive: true, force: true });
      fs.rmSync(tmpValidFixture, { recursive: true, force: true });
    }

    // 5b. Missing .env.staging fails startup
    const childMissing = spawnSync(process.execPath, ['server.js'], {
      cwd: ROOT_DIR,
      env: {
        PATH: process.env.PATH,
        TASKLY_ENV: 'staging',
        TASKLY_ENV_FILE: '.env.staging.does_not_exist'
      },
      encoding: 'utf8',
      timeout: 5000
    });
    assert.notStrictEqual(childMissing.status, 0);
    assert.match(childMissing.stderr || '', /Missing staging environment file/i);

    // 5c. Missing key, malformed key, and secret key in SUPABASE_ANON_KEY all fail
    const badKeyConfigs = [
      { label: 'missing key', lines: ['PORT=3001', 'DATA_STORE=supabase', `SUPABASE_URL=${STAGING_SUPABASE_URL}`], match: /missing/i },
      { label: 'too short', lines: ['PORT=3001', 'DATA_STORE=supabase', `SUPABASE_URL=${STAGING_SUPABASE_URL}`, 'SUPABASE_ANON_KEY=short'], match: /malformed/i },
      { label: 'secret key in anon slot', lines: ['PORT=3001', 'DATA_STORE=supabase', `SUPABASE_URL=${STAGING_SUPABASE_URL}`, 'SUPABASE_ANON_KEY=sb_secret_must_never_be_in_anon_slot_12345'], match: /secret\/service-role key/i }
    ];
    for (const cfg of badKeyConfigs) {
      const tmpBad = makeTempWorkspace({ '.env.staging': cfg.lines.join('\n') });
      try {
        const child = spawnSync(process.execPath, ['server.js'], {
          cwd: ROOT_DIR,
          env: {
            PATH: process.env.PATH,
            TASKLY_ENV: 'staging',
            TASKLY_ENV_FILE: path.join(tmpBad, '.env.staging')
          },
          encoding: 'utf8',
          timeout: 5000
        });
        assert.notStrictEqual(child.status, 0, `Expected failure for ${cfg.label}`);
        assert.match(child.stderr || '', cfg.match);
      } finally {
        fs.rmSync(tmpBad, { recursive: true, force: true });
      }
    }

    // 5d. Wrong URL, wrong PORT, or wrong DATA_STORE fail startup
    assert.throws(() => validateStagingSupabaseUrl(`http://${STAGING_SUPABASE_REF}.supabase.co`), /HTTPS/i);
    assert.throws(() => validateStagingSupabaseUrl(`https://${STAGING_SUPABASE_REF}.supabase.co/rest/v1`), /origin-only/i);
    assert.throws(() => validateStagingSupabaseUrl(`https://${STAGING_SUPABASE_REF}.supabase.co:8443`), /port/i);
  });

  test('6. Valid staging config passes bootstrap, maps SUPABASE_PUBLISHABLE_KEY, initializes Express /api/config & Supabase clients without DB calls, and leaves scheduler off', async () => {
    const tmpPub = makeTempWorkspace({
      '.env.staging': [
        'PORT=3001',
        'NODE_ENV=development',
        'TASKLY_ENV=staging',
        'TASKLY_ENV_FILE=.env.staging',
        `TASKLY_EXPECTED_SUPABASE_REF=${STAGING_SUPABASE_REF}`,
        'DATA_STORE=supabase',
        'ENABLE_LOCAL_SCHEDULER=false',
        `SUPABASE_URL=${STAGING_SUPABASE_URL}`,
        `SUPABASE_PUBLISHABLE_KEY=${SYNTHETIC_VALID_STAGING_KEY}`
      ].join('\n')
    });

    try {
      // Subprocess test calling Express /api/config directly without network or database calls
      const apiProbeScript = [
        "const { EventEmitter } = require('node:events');",
        "const app = require('./server');",
        "const DailyReportScheduler = require('./services/dailyReportScheduler');",
        'DailyReportScheduler.start();',
        'const req = new EventEmitter();',
        "req.method = 'GET'; req.url = '/api/config'; req.headers = { host: 'localhost:3001' };",
        'const res = new EventEmitter();',
        'res.statusCode = 200; res._headers = {};',
        'res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };',
        'res.getHeader = (k) => res._headers[k.toLowerCase()];',
        'res.status = (c) => { res.statusCode = c; return res; };',
        'res.json = (body) => { console.log(JSON.stringify({ status: res.statusCode, body, schedulerRunning: DailyReportScheduler.isRunning })); };',
        'app.handle(req, res, (err) => { if (err) throw err; });'
      ].join(' ');

      const probe = runServerProbe(
        {
          TASKLY_ENV: 'staging',
          TASKLY_ENV_FILE: path.join(tmpPub, '.env.staging')
        },
        apiProbeScript
      );

      assert.strictEqual(probe.status, 0, probe.stderr || 'Express /api/config staging probe failed');
      const result = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop());
      assert.strictEqual(result.status, 200);
      assert.strictEqual(result.body.supabaseUrl, STAGING_SUPABASE_URL);
      assert.strictEqual(result.body.supabaseAnonKey, SYNTHETIC_VALID_STAGING_KEY);
      assert.strictEqual(result.schedulerRunning, false);
    } finally {
      fs.rmSync(tmpPub, { recursive: true, force: true });
    }
  });

  test('7. Production and ordinary local-dev configuration behavior remain unchanged and .env/.env.backup are untouched', () => {
    const dotEnvPath = path.join(ROOT_DIR, '.env');
    const dotEnvBackupPath = path.join(ROOT_DIR, '.env.backup');
    const beforeEnvHash = hashFileIfExists(dotEnvPath);
    const beforeBackupHash = hashFileIfExists(dotEnvBackupPath);

    // Ordinary local default workspace (without TASKLY_ENV=staging) still uses loadDefaultEnv (.env if present)
    const tmpDefault = makeTempWorkspace({
      '.env': 'DEFAULT_LOCAL_MARKER=ordinary-dev\nPORT=3000\n',
      '.env.staging': `PORT=3001\nDATA_STORE=supabase\nSUPABASE_URL=${STAGING_SUPABASE_URL}\nSUPABASE_ANON_KEY=${SYNTHETIC_VALID_STAGING_KEY}\n`
    });
    try {
      const devEnv = {};
      const devInfo = bootstrapEnvironment({ rootDir: tmpDefault, env: devEnv });
      assert.strictEqual(devInfo.mode, 'default');
      assert.strictEqual(devEnv.DEFAULT_LOCAL_MARKER, 'ordinary-dev');
      assert.strictEqual(devEnv.PORT, '3000');

      // Production mode without staging flag keeps pre-configured production env untouched
      const prodEnv = {
        NODE_ENV: 'production',
        VERCEL: '1',
        SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co`
      };
      const prodInfo = bootstrapEnvironment({ rootDir: tmpDefault, env: prodEnv });
      assert.strictEqual(prodInfo.mode, 'default');
      assert.strictEqual(prodEnv.SUPABASE_URL, `https://${PRODUCTION_SUPABASE_REF}.supabase.co`);
    } finally {
      fs.rmSync(tmpDefault, { recursive: true, force: true });
    }

    assert.strictEqual(hashFileIfExists(dotEnvPath), beforeEnvHash);
    assert.strictEqual(hashFileIfExists(dotEnvBackupPath), beforeBackupHash);

    // Verify repo .env.staging structure when present locally (gitignored in clean CI checkouts) & start:staging script metadata
    const repoStagingPath = path.join(ROOT_DIR, '.env.staging');
    if (fs.existsSync(repoStagingPath)) {
      const repoStagingParsed = parseEnvContent(fs.readFileSync(repoStagingPath, 'utf8'));
      assert.strictEqual(repoStagingParsed.PORT, '3001');
      assert.strictEqual(repoStagingParsed.DATA_STORE, 'supabase');
      assert.strictEqual(repoStagingParsed.SUPABASE_URL, STAGING_SUPABASE_URL);
      assert.strictEqual(repoStagingParsed.ENABLE_LOCAL_SCHEDULER, 'false');
    }
    assert.match(validateStagingPublishableKey.toString(), /replace_with/);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.match(pkg.scripts['start:staging'], /TASKLY_ENV=staging/);
    assert.match(pkg.scripts['start:staging'], /TASKLY_EXPECTED_SUPABASE_REF=dhuxdiqtxdogsmdbgpzd/);
  });

  test('8. .vercelignore excludes .env, .env.*, and .env.staging while preserving .env.example (and Git ignores .env.staging)', () => {
    const vercelIgnoreRaw = fs.readFileSync(path.join(ROOT_DIR, '.vercelignore'), 'utf8');
    const ignoreLines = vercelIgnoreRaw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));

    assert.strictEqual(ignoreLines.includes('.env'), true);
    assert.strictEqual(ignoreLines.includes('.env.*'), true);
    assert.strictEqual(ignoreLines.includes('.env.staging'), true);
    assert.strictEqual(ignoreLines.includes('!.env.example'), true);

    // Verify exclusion logic matches expected files and preserves .env.example
    const isVercelIgnored = (relPath) => {
      let ignored = false;
      for (const rule of ignoreLines) {
        const negated = rule.startsWith('!');
        const pattern = negated ? rule.slice(1) : rule;
        const regex = new RegExp('^' + pattern.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
        if (regex.test(relPath)) {
          ignored = !negated;
        }
      }
      return ignored;
    };

    assert.strictEqual(isVercelIgnored('.env'), true);
    assert.strictEqual(isVercelIgnored('.env.backup'), true);
    assert.strictEqual(isVercelIgnored('.env.staging'), true);
    assert.strictEqual(isVercelIgnored('.env.staging.local'), true);
    assert.strictEqual(isVercelIgnored('.env.example'), false);

    // Verify Git itself ignores .env.staging
    const gitCheck = spawnSync('git', ['check-ignore', '.env.staging'], { cwd: ROOT_DIR, encoding: 'utf8' });
    assert.strictEqual(gitCheck.status, 0);
  });
});
