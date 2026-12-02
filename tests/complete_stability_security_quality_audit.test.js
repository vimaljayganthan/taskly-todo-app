const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_JS = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
const SW_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const DOCKERFILE = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
const VERCEL_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
const VALIDATOR_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkUpdaterValidator.java'), 'utf8');
const PLUGIN_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkInstallerPlugin.java'), 'utf8');
const DEVICE_COMPAT_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'DeviceCompatPlugin.java'), 'utf8');
const MAIN_ACTIVITY_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'MainActivity.java'), 'utf8');
const FILE_PATHS_XML = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'res', 'xml', 'file_paths.xml'), 'utf8');
const MANIFEST_XML = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');

const HabitStreakService = require('../services/habitStreakService');
const { FirestoreStorageAdapter } = require('../storage/taskStore');

// In-process Express dispatcher (works without TCP sockets inside restricted sandboxes)
function dispatchExpress(app, method, reqUrl, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = reqUrl;
    req.originalUrl = reqUrl;
    req.headers = {};
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;
    req.body = body;
    req._body = body !== null;
    req.pipe = () => {};
    req.unpipe = () => {};
    req.resume = () => {};

    const resHeaders = {};
    const chunks = [];
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headersSent = false;
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v; };
    res.getHeader = (k) => resHeaders[k.toLowerCase()];
    res.removeHeader = (k) => { delete resHeaders[k.toLowerCase()]; };
    res.writeHead = (code, hdrs) => {
      res.statusCode = code;
      if (hdrs) Object.entries(hdrs).forEach(([k, v]) => { resHeaders[k.toLowerCase()] = v; });
      return res;
    };
    res.status = (code) => { res.statusCode = code; return res; };
    res.set = (k, v) => { res.setHeader(k, v); return res; };
    res.header = res.set;
    res.type = (t) => { res.setHeader('content-type', t); return res; };
    res.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
    res.end = (chunk) => {
      if (chunk !== undefined && chunk !== null) res.write(chunk);
      res.headersSent = true;
      res.emit('finish');
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch (_) {}
      resolve({ status: res.statusCode, headers: resHeaders, body: raw, json });
    };
    res.json = (obj) => {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(obj));
    };
    res.send = (val) => {
      if (typeof val === 'object' && !Buffer.isBuffer(val)) return res.json(val);
      return res.end(val);
    };

    try {
      app(req, res, (err) => {
        if (err) reject(err);
      });
    } catch (err) {
      reject(err);
    }
  });
}

describe('Taskly — Complete Stability, Security, Performance & Quality Audit Regression Suite', () => {
  describe('1. Backend Security, CORS Allowlist, Validation & DoS Guards', () => {
    test('Express API blocks untrusted CORS origin reflection, sets Vary: Origin, and validates malformed inputs', async () => {
      const app = require('../server');

      // 1. Untrusted origin must NOT be reflected with credentials
      const evilRes = await dispatchExpress(app, 'GET', '/api/health', { Origin: 'https://evil.attacker.example' });
      assert.strictEqual(evilRes.status, 200);
      assert.strictEqual(evilRes.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(evilRes.headers['access-control-allow-credentials'], undefined);
      assert.match(String(evilRes.headers['vary'] || ''), /Origin/i);
      assert.strictEqual(evilRes.json.version, require('../package.json').version);

      // 2. Trusted Capacitor origin is allowed
      const capRes = await dispatchExpress(app, 'GET', '/api/health', { Origin: 'capacitor://localhost' });
      assert.strictEqual(capRes.headers['access-control-allow-origin'], 'capacitor://localhost');
      assert.strictEqual(capRes.headers['access-control-allow-credentials'], 'true');

      // 3. Malformed percent-encoded mock token returns 401 (never 500 URIError)
      const badMockRes = await dispatchExpress(app, 'GET', '/api/todos', { Authorization: 'Bearer mock-user:u1:%E0%A4%A' });
      assert.strictEqual(badMockRes.status, 401);

      // 4. Impossible calendar date (2026-02-31) returns 400 on POST /api/todos
      const badDateRes = await dispatchExpress(
        app,
        'POST',
        '/api/todos',
        { Authorization: 'Bearer mock-user:audit-user:audit@taskly.app' },
        { title: 'Invalid Date Task', dueDate: '2026-02-31' }
      );
      assert.strictEqual(badDateRes.status, 400);

      // 5. Unbounded performance limit (DoS vector) rejected with 400
      const dosLimitRes = await dispatchExpress(
        app,
        'GET',
        '/api/smart-lists/performance?limit=1000000',
        { Authorization: 'Bearer mock-user:audit-user:audit@taskly.app' }
      );
      assert.strictEqual(dosLimitRes.status, 400);

      // 6. Invalid scope on DELETE routine rejected with 400 instead of destructive default
      const badScopeRes = await dispatchExpress(
        app,
        'DELETE',
        '/api/smart-lists/routines/nonexistent-id?scope=occurance',
        { Authorization: 'Bearer mock-user:audit-user:audit@taskly.app' }
      );
      assert.strictEqual(badScopeRes.status, 400);

      // 7. Invalid timezone & resetAt rejected with 400
      const badTzRes = await dispatchExpress(
        app,
        'POST',
        '/api/smart-lists/settings',
        { Authorization: 'Bearer mock-user:audit-user:audit@taskly.app' },
        { timezone: 'Mars/Phobos' }
      );
      assert.strictEqual(badTzRes.status, 400);

      const badResetRes = await dispatchExpress(
        app,
        'POST',
        '/api/smart-lists/streaks/reset',
        { Authorization: 'Bearer mock-user:audit-user:audit@taskly.app' },
        { resetAt: 'not-a-timestamp' }
      );
      assert.strictEqual(badResetRes.status, 400);
    });

    test('HabitStreakService rejects impossible dates and spans exceeding 366 days', () => {
      assert.throws(() => HabitStreakService.parseYmd('2026-02-31'), /Invalid calendar date/);
      assert.throws(() => HabitStreakService.getHistoricalPerformance({
        routines: [],
        completions: [],
        startDate: '2020-01-01',
        endDate: '2026-01-01'
      }), /cannot exceed 366 days/);
      assert.throws(() => HabitStreakService.getHistoricalPerformance({
        routines: [],
        completions: [],
        limit: 9999
      }), /between 1 and 366/);
    });

    test('FirestoreStorageAdapter enforces tenant isolation when userId is provided and fails closed in production', async () => {
      const fakeDb = {
        collection() {
          return {
            where() { return this; },
            orderBy() { return this; },
            async get() { return { empty: true, size: 0, docs: [] }; },
            doc() {
              return {
                async get() { return { exists: true, data: () => ({ id: 't1', user_id: 'owner-A' }) }; },
                async update() {},
                async delete() {},
                async set() {}
              };
            }
          };
        }
      };
      const adapter = new FirestoreStorageAdapter(fakeDb);
      assert.strictEqual(await adapter.updateTask('t1', { title: 'hijack' }, 'attacker-B'), null);
      assert.strictEqual(await adapter.deleteTask('t1', 'attacker-B'), false);

      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await assert.rejects(() => adapter.getAllTasks(null), /userId is required/);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    test('Security headers and Dockerfile completeness are enforced', () => {
      const globalHeaders = VERCEL_JSON.headers[0].headers.map(h => h.key);
      assert.ok(globalHeaders.includes('Strict-Transport-Security'));
      assert.ok(globalHeaders.includes('Referrer-Policy'));
      assert.ok(globalHeaders.includes('Permissions-Policy'));
      assert.ok(DOCKERFILE.includes('COPY services/ ./services/'));
      assert.ok(SERVER_JS.includes('Object.create(null)'));
    });
  });

  describe('2. Frontend XSS Neutralization, Auth Isolation & Calendar/Modal Fixes', () => {
    test('escapeHtml coerces numbers/0 safely and neutralizes HTML/attribute XSS payloads', () => {
      delete require.cache[require.resolve('../public/app')];
      const clientApp = require('../public/app');
      assert.strictEqual(clientApp.escapeHtml(0), '0');
      assert.strictEqual(clientApp.escapeHtml(null), '');
      assert.strictEqual(clientApp.escapeHtml(undefined), '');
      const escaped = clientApp.escapeHtml('<img src=x onerror="alert(\'xss\')">');
      assert.ok(!escaped.includes('<img') && !escaped.includes('"alert'));
      assert.ok(escaped.includes('&lt;img') && escaped.includes('&quot;'));
    });

    test('Smart Lists Daily Summary & Calendar timeline escape user-controlled fields', () => {
      assert.ok(APP_JS.includes('<span class="paper-routine-title">${escapeHtml(title)}</span>'));
      assert.ok(APP_JS.includes('data-category="${escapeHtml(catConfig.name)}"'));
      assert.ok(APP_JS.includes('${escapeHtml(shortTime)}'));
      assert.ok(!APP_JS.includes('data-category="${catConfig.name}"'));
    });

    test('changeCalendarMonth advances Jan 31 cleanly to Feb 1 without skipping February', () => {
      const prevDoc = global.document;
      global.document = {
        addEventListener: () => {},
        removeEventListener: () => {},
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
      };
      try {
        delete require.cache[require.resolve('../public/app')];
        const clientApp = require('../public/app');
        clientApp.state.calendarViewMode = 'month';
        clientApp.state.calCurrentDate = new Date(2026, 0, 31);
        clientApp.changeCalendarMonth(1);
        assert.strictEqual(clientApp.state.calCurrentDate.getMonth(), 1);
        assert.strictEqual(clientApp.state.selectedDateStr, '2026-02-01');
      } finally {
        global.document = prevDoc;
      }
    });

    test('Sign-out clears notifications, todosLoaded, tomorrowRoutines, and fetchTodos guards against stale races', () => {
      assert.ok(APP_JS.includes('state.notifications = []'));
      assert.ok(APP_JS.includes('state.todosLoaded = false'));
      assert.ok(APP_JS.includes('this.state.tomorrowRoutines = []'));
      assert.ok(APP_JS.includes('fetchSeq !== __todosFetchSeq'));
      assert.ok(APP_JS.includes('dismissTopActiveModal'));
      assert.ok(APP_JS.includes('modal-smart-remove-tomorrow-confirm'));
      assert.ok(APP_JS.includes('TasklyUpdateManager.closeWhatsNew'));
    });
  });

  describe('3. PWA Service Worker Hardening', () => {
    test('sw.js enforces same-origin caching, excludes recovery tokens and .apk binaries, and avoids undefined offline response', () => {
      assert.ok(SW_JS.includes("url.search.includes('token_hash=')"));
      assert.ok(SW_JS.includes("url.pathname.toLowerCase().endsWith('.apk')"));
      assert.ok(SW_JS.includes('url.origin !== self.location.origin'));
      assert.ok(SW_JS.includes("new Response('Offline', { status: 503"));
    });
  });

  describe('4. Android Native Security & CSS Contrast Hardening', () => {
    test('Android updater, DeviceCompat, MainActivity, FileProvider, and Manifest apply defense-in-depth', () => {
      assert.ok(VALIDATOR_JAVA.includes('MAX_APK_SIZE_BYTES'));
      assert.ok(VALIDATOR_JAVA.includes('new URL(trimmed)'));
      assert.ok(VALIDATOR_JAVA.includes('if (!hasInstalled && !hasPinned)'));
      assert.ok(PLUGIN_JAVA.includes('downloadInProgress.compareAndSet(false, true)'));
      assert.ok(PLUGIN_JAVA.includes('protected void handleOnDestroy()'));
      assert.ok(DEVICE_COMPAT_JAVA.includes('Intent.CATEGORY_BROWSABLE'));
      assert.ok(MAIN_ACTIVITY_JAVA.includes('settings.setAllowFileAccess(false)'));
      assert.ok(MAIN_ACTIVITY_JAVA.includes('settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)'));
      assert.ok(FILE_PATHS_XML.includes('path="updates/"'));
      assert.ok(!FILE_PATHS_XML.includes('path="."'));
      assert.ok(!FILE_PATHS_XML.includes('<external-path'));
      assert.ok(MANIFEST_XML.includes('android:allowBackup="false"'));
      assert.ok(MANIFEST_XML.includes('android:usesCleartextTraffic="false"'));
    });

    test('CSS defines missing theme token aliases, dark contrast fixes, tablet header compaction, and focus-visible outlines', () => {
      assert.ok(STYLES_CSS.includes('--bg-secondary: #253241'));
      assert.ok(STYLES_CSS.includes('[data-theme="dark"] .about-feat-name'));
      assert.ok(STYLES_CSS.includes('[data-theme="dark"] .paper-report-sheet'));
      assert.ok(STYLES_CSS.includes('@media (min-width: 768px) and (max-width: 1024px)'));
      assert.ok(STYLES_CSS.includes(':focus-visible'));
    });
  });
});
