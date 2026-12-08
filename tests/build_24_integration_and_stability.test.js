const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

process.env.NODE_ENV = 'development';
const app = require('../server.js');
const { setStorage, FileStorageAdapter } = require('../storage/taskStore.js');
const dailyReportScheduler = require('../services/dailyReportScheduler.js');
const { SupabaseSmartListAdapter } = require('../storage/supabaseSmartListAdapter.js');

function createStorageMock(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
    _raw: store
  };
}

function createElementMock(id = '', tagName = 'DIV') {
  const classes = new Set();
  const listeners = {};
  const attrs = {};
  return {
    id,
    tagName: tagName.toUpperCase(),
    style: {},
    dataset: {},
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c); else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c)
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: function (child) { this.children.push(child); return child; },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] || null,
    addEventListener: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    removeEventListener: (ev, fn) => {
      if (listeners[ev]) listeners[ev] = listeners[ev].filter(cb => cb !== fn);
    },
    trigger: (ev, payload) => {
      if (listeners[ev]) listeners[ev].forEach(fn => fn(payload));
    }
  };
}

function mockRequest(expressApp, options) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = (options.method || 'GET').toUpperCase();
    req.url = options.url || '/';
    req.headers = Object.assign({
      'content-type': 'application/json',
      'authorization': 'Bearer mock-user:build24-test-user:b24@taskly.app'
    }, options.headers || {});
    req.body = options.body;

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };
    res.getHeader = (k) => res._headers[k.toLowerCase()];
    res.status = (code) => { res.statusCode = code; return res; };

    let resBody = '';
    res.json = (data) => {
      resBody = data;
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: data });
    };
    res.send = (data) => {
      resBody = data;
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: data });
    };
    res.end = (data) => {
      if (data) resBody = data;
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: resBody });
    };

    expressApp.handle(req, res, reject);
  });
}

describe('Taskly v2.9.0 Build 24 — Integration, Auth & Stability Regression Suite', () => {
  const ROOT = path.join(__dirname, '..');
  let elements;
  let origWindow;
  let origDocument;
  let origLocalStorage;
  let origFetch;

  beforeEach(() => {
    elements = new Map();
    origWindow = global.window;
    origDocument = global.document;
    origLocalStorage = global.localStorage;
    origFetch = global.fetch;

    const getEl = (id, tag = 'DIV') => {
      if (!elements.has(id)) elements.set(id, createElementMock(id, tag));
      return elements.get(id);
    };

    global.localStorage = createStorageMock();
    global.document = {
      documentElement: getEl('html'),
      body: getEl('body'),
      activeElement: null,
      getElementById: (id) => getEl(id),
      querySelector: (sel) => (sel && sel.startsWith('#') ? getEl(sel.slice(1)) : createElementMock('', 'DIV')),
      querySelectorAll: () => [],
      createElement: (tag) => createElementMock('', tag),
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    global.window = {
      location: { origin: 'https://taskly-todo-app-4z1c.vercel.app', hostname: 'taskly-todo-app-4z1c.vercel.app', protocol: 'https:', port: '', hash: '', search: '', pathname: '/' },
      history: { replaceState: () => {}, pushState: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    delete require.cache[require.resolve('../public/app.js')];
  });

  afterEach(() => {
    global.window = origWindow;
    global.document = origDocument;
    global.localStorage = origLocalStorage;
    global.fetch = origFetch;
  });

  describe('1. Google OAuth, Config Cache & Account Isolation Fixes', () => {
    test('Vercel preview host preserves preview origin for PKCE code_verifier even when config.appUrl is canonical', () => {
      global.window.location = {
        origin: 'https://taskly-todo-app-git-feat-preview.vercel.app',
        hostname: 'taskly-todo-app-git-feat-preview.vercel.app',
        protocol: 'https:',
        port: '',
        hash: '',
        search: '',
        pathname: '/'
      };
      const clientApp = require('../public/app.js');
      clientApp.state.config = { appUrl: 'https://taskly-todo-app-4z1c.vercel.app' };
      assert.strictEqual(
        clientApp.getOAuthRedirectUrl(),
        'https://taskly-todo-app-git-feat-preview.vercel.app'
      );
    });

    test('handleGoogleSignIn removes stale Browser/App listener handles and never falls back to raw WebView navigation', async () => {
      let browserRemoved = 0;
      let appRemoved = 0;
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          Browser: {
            open: async () => { throw new Error('Custom Tabs unavailable'); },
            addListener: async () => ({ remove: async () => { browserRemoved++; } })
          },
          App: {
            addListener: async () => ({ remove: async () => { appRemoved++; } })
          }
        }
      };

      const clientApp = require('../public/app.js');
      clientApp.state.config = { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon-key' };
      clientApp.setSupabaseClient({
        auth: {
          signInWithOAuth: async () => ({ data: { url: 'https://example.supabase.co/auth/v1/authorize?provider=google' }, error: null })
        }
      });

      await clientApp.handleGoogleSignIn();
      await new Promise(r => setTimeout(r, 10));

      const errEl = document.getElementById('auth-error-msg');
      assert.ok(errEl.textContent.includes('Could not open an external browser for Google Sign-In'), 'Must show clear external browser failure message');
      assert.strictEqual(browserRemoved, 1, 'Previous Browser listener handle must be cleaned up on failure');
      assert.strictEqual(appRemoved, 0, 'App listener should not leak before Browser.open succeeds');
      assert.strictEqual(clientApp.isGoogleAuthInProgress(), false, 'Sign-in lock must reset on failure');
    });

    test('handleAuthDeepLink surfaces implicit flow hash errors cleanly instead of silently failing', async () => {
      const clientApp = require('../public/app.js');
      clientApp.state.config = { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon-key' };

      await clientApp.handleAuthDeepLink(
        'com.taskly.app://auth/callback#error=server_error&error_description=Google+OAuth+rejected'
      );
      const errEl = document.getElementById('auth-error-msg');
      assert.ok(errEl.textContent.includes('Google OAuth rejected'), 'Implicit flow hash error must surface in #auth-error-msg');
    });

    test('app.js persists appUrl/previewModeAllowed in config cache and clears stale state on account switch', () => {
      const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      assert.ok(appSource.includes("appUrl: typeof config.appUrl === 'string'"), 'saveCachedSupabaseConfig must cache appUrl');
      assert.ok(appSource.includes('previewModeAllowed: Boolean(config.previewModeAllowed)'), 'saveCachedSupabaseConfig must cache previewModeAllowed');
      assert.ok(appSource.includes('const isAccountSwitch = Boolean(previousUserId && nextUserId && previousUserId !== nextUserId)'), 'syncAuthSession must detect cross-user switch');
      assert.ok(appSource.includes('loadQuickNotesFromStorage()'), 'syncAuthSession must reload user-scoped quick notes on login/switch');
      assert.ok(appSource.includes('loadTodosFromLocalCache(nextUserId)'), 'syncAuthSession must load user-scoped offline todos cache');
    });
  });

  describe('2. Notifications Scoping, Offline Todos Cache & UI Fixes', () => {
    test('TasklyNotifications scopes schedule registry per user and clears both scoped & legacy keys on sign-out', async () => {
      const clientApp = require('../public/app.js');
      const cancelled = [];
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          LocalNotifications: {
            cancel: async ({ notifications }) => { cancelled.push(...notifications.map(n => n.id)); }
          }
        }
      };

      clientApp.state.user.id = 'user-alpha';
      assert.strictEqual(clientApp.TasklyNotifications.getScheduleRegistryKey(), 'taskly_scheduled_reminders_user-alpha');
      clientApp.TasklyNotifications.recordScheduled(101, 'task', 't-1', 'Title', 'Body', new Date(Date.now() + 60000).toISOString(), 'task_deadline');
      assert.ok(localStorage.getItem('taskly_scheduled_reminders_user-alpha'));

      await clientApp.TasklyNotifications.clearScheduledForSignOut('user-alpha');
      assert.strictEqual(localStorage.getItem('taskly_scheduled_reminders_user-alpha'), null);
      assert.ok(cancelled.includes(101), 'Sign-out cleanup must cancel previously scheduled native notification IDs');
    });

    test('saveTodosLocally and loadTodosFromLocalCache roundtrip user tasks safely', () => {
      const clientApp = require('../public/app.js');
      clientApp.state.user.id = 'user-offline-1';
      clientApp.state.todos = [
        { id: 't1', title: 'Offline Task', completed: false, dueDate: '2026-12-10', priority: 'High' }
      ];
      clientApp.saveTodosLocally();
      clientApp.state.todos = [];
      const loaded = clientApp.loadTodosFromLocalCache('user-offline-1');
      assert.strictEqual(loaded.length, 1);
      assert.strictEqual(clientApp.state.todos[0].title, 'Offline Task');
      assert.strictEqual(clientApp.state.todosLoaded, true);
    });

    test('handleClearCompleted cancels task reminders and retains completed backups in state.todos without deleting backups', async () => {
      const clientApp = require('../public/app.js');
      clientApp.state.userToken = 'jwt-token';
      clientApp.state.user = { id: 'u-clr', email: 'u@taskly.app', isEmailVerified: true };
      clientApp.state.todos = [
        { id: 'done-1', title: 'Done 1', completed: true },
        { id: 'open-1', title: 'Open 1', completed: false }
      ];
      clientApp.setSupabaseClient(null);

      let cancelledTaskId = null;
      let deleteCalled = false;
      clientApp.TasklyNotifications.cancelTaskReminders = async (id) => { cancelledTaskId = id; };
      global.fetch = async () => { deleteCalled = true; return { status: 500, ok: false, json: async () => ({ error: 'DB down' }) }; };

      await clientApp.handleClearCompleted();
      assert.strictEqual(cancelledTaskId, 'done-1');
      assert.strictEqual(deleteCalled, false, 'Must not silently wipe Progress backups via server bulk delete');
      assert.strictEqual(clientApp.state.todos.length, 2, 'Completed backup must remain preserved in state.todos');
    });

    test('renderHome respects #home-progress-filter and renderProfile preserves .pet-circle-profile-avatar', () => {
      const clientApp = require('../public/app.js');
      const todayYmd = new Date().toISOString().slice(0, 10);
      clientApp.state.todos = [
        { id: '1', title: 'Today done', completed: true, dueDate: todayYmd },
        { id: '2', title: 'Old open', completed: false, dueDate: '2024-01-01' }
      ];

      const filterEl = document.getElementById('home-progress-filter');
      filterEl.value = 'week';
      clientApp.renderAll();
      assert.strictEqual(document.getElementById('home-progress-percent').textContent, '100%');
      assert.strictEqual(document.getElementById('home-progress-task-count').textContent, '1 of 1 tasks completed');

      filterEl.value = 'all';
      clientApp.renderAll();
      assert.strictEqual(document.getElementById('home-progress-percent').textContent, '50%');

      const avatarCircle = document.getElementById('profile-avatar-circle');
      avatarCircle.innerHTML = '<div class="pet-circle-container pet-circle-profile-avatar">dog</div>';
      avatarCircle.querySelector = (sel) => sel === '.pet-circle-profile-avatar' ? {} : null;
      clientApp.renderAll();
      assert.ok(avatarCircle.innerHTML.includes('pet-circle-profile-avatar'), 'renderProfile must preserve pet dog avatar and edit button');
    });
  });

  describe('3. Smart Lists Alignment & Postgres Constraint Safety', () => {
    test('deleteRoutine occurrence uses Postgres-valid cancelled status with removed_from_today and rolls back on DB error', async () => {
      const clientApp = require('../public/app.js');
      clientApp.state.user = { id: 'u-sl-1', isEmailVerified: true };
      let upsertedRow = null;
      clientApp.setSupabaseClient({
        from: () => ({
          upsert: async (row) => {
            upsertedRow = row;
            return { error: null };
          }
        })
      });
      clientApp.SmartListsManager.state.routines = [{ id: 'r1', title: 'Hydrate', orderIndex: 0 }];
      clientApp.SmartListsManager.state.activeDate = '2026-12-03';
      clientApp.SmartListsManager.state.completions = {};

      await clientApp.SmartListsManager.deleteRoutine('r1', '2026-12-03', 'occurrence');
      assert.ok(upsertedRow, 'Must upsert occurrence tombstone to Supabase');
      assert.strictEqual(upsertedRow.status, 'cancelled', 'Postgres check constraint allows cancelled (never removed)');
      assert.strictEqual(upsertedRow.cancellation_reason, 'removed_from_today');
      assert.strictEqual(clientApp.SmartListsManager.getCompletion('r1', '2026-12-03').removed, true);
    });

    test('setRoutineStatus sends { date, postponedTo } to /postpone and confirmStatusPicker guards concurrent clicks', async () => {
      const clientApp = require('../public/app.js');
      clientApp.state.userToken = 'jwt-token';
      clientApp.state.user = { id: 'u-postpone', isEmailVerified: true };
      clientApp.setSupabaseClient(null);

      let postedBody = null;
      let postedUrl = null;
      global.fetch = async (url, opts) => {
        if (String(url).includes('/postpone')) {
          postedUrl = url;
          postedBody = JSON.parse(opts.body);
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };

      const ok = await clientApp.SmartListsManager.setRoutineStatus('r1', '2026-12-03', 'postponed', {
        postponedToDate: '2026-12-05'
      });
      assert.strictEqual(ok, true);
      assert.ok(String(postedUrl).includes('/api/smart-lists/routines/r1/postpone'));
      assert.deepStrictEqual(postedBody, { date: '2026-12-03', postponedTo: '2026-12-05' });

      const appSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      assert.ok(appSrc.includes('this.state.isUpdatingStatus = true;'), 'confirmStatusPicker must engage isUpdatingStatus lock');
    });

    test('Native Android loadInitialManifest continues checking remote manifest after bundled manifest', async () => {
      global.window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
      const clientApp = require('../public/app.js');
      clientApp.TasklyUpdateManager.state.installedVersionCode = 230;

      const requestedUrls = [];
      global.fetch = async (url) => {
        const s = String(url);
        requestedUrls.push(s);
        if (s.startsWith('/version-manifest.json')) {
          return {
            ok: true,
            json: async () => ({ latestVersion: '2.8.2', versionCode: 230, history: [{ version: '2.8.2', versionCode: 230 }] })
          };
        }
        if (s.includes('raw.githubusercontent.com/vimaljayganthan/taskly-todo-app/main/releases/version-manifest.json')) {
          return {
            ok: true,
            json: async () => ({ latestVersion: '2.9.0', versionCode: 240, history: [{ version: '2.9.0', versionCode: 240 }] })
          };
        }
        return { ok: false, status: 404 };
      };

      await clientApp.TasklyUpdateManager.loadInitialManifest();
      assert.ok(requestedUrls.some(u => u.includes('raw.githubusercontent.com/vimaljayganthan/taskly-todo-app/main/releases/version-manifest.json')), 'Must query remote primaryManifestUrl even when local manifest matches installedVersionCode');
      assert.strictEqual(clientApp.TasklyUpdateManager.state.latestVersionCode, 240);
    });
  });

  describe('4. Backend Validation, Scheduler Tolerance & Migration Prerequisite Guards', () => {
    let tmpFile;
    beforeEach(() => {
      tmpFile = path.join('/tmp', `taskly-b24-test-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
      setStorage(new FileStorageAdapter(tmpFile));
    });
    afterEach(() => {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    });

    test('API rejects invalid DELETE occurrence without date, negative orderIndex, invalid postpone date, and invalid settings', async () => {
      const badRoutine = await mockRequest(app, {
        method: 'POST',
        url: '/api/smart-lists/routines',
        body: { title: 'Valid Routine', orderIndex: -1 }
      });
      assert.strictEqual(badRoutine.status, 400);

      const badOcc = await mockRequest(app, {
        method: 'DELETE',
        url: '/api/smart-lists/routines/r1?scope=occurrence'
      });
      assert.strictEqual(badOcc.status, 400);

      const badPostpone = await mockRequest(app, {
        method: 'POST',
        url: '/api/smart-lists/routines/r1/postpone',
        body: { date: '2026-02-30', postponedTo: '2026-03-01' }
      });
      assert.strictEqual(badPostpone.status, 400);

      const badSettings = await mockRequest(app, {
        method: 'POST',
        url: '/api/smart-lists/settings',
        body: { streakThreshold: 150 }
      });
      assert.strictEqual(badSettings.status, 400);
    });

    test('DailyReportScheduler honors deleted_report_dates and retries report upsert without optional status_badge', async () => {
      const upsertedPayloads = [];
      const mockSupa = {
        from(table) {
          const filters = {};
          const chain = {
            select() { return chain; },
            eq(k, v) { filters[k] = v; return chain; },
            order() { return chain; },
            limit() {
              if (table === 'smart_routine_settings') {
                return Promise.resolve({
                  data: [{
                    user_id: 'u-sched-1',
                    daily_summary_enabled: true,
                    daily_summary_time: '00:00',
                    timezone: 'UTC',
                    deleted_report_dates: ['2026-12-01']
                  }]
                });
              }
              return Promise.resolve({ data: [] });
            },
            upsert(payload) {
              upsertedPayloads.push(payload);
              if (Object.prototype.hasOwnProperty.call(payload, 'status_badge')) {
                return Promise.resolve({ error: { code: '42703', message: 'column "status_badge" does not exist' } });
              }
              return Promise.resolve({ error: null });
            },
            then(resolve) {
              if (table === 'smart_routines') {
                return Promise.resolve({ data: [{ id: 'r1', user_id: 'u-sched-1', title: 'Walk', created_at: '2026-12-01T00:00:00Z' }] }).then(resolve);
              }
              if (table === 'smart_routine_reports') {
                return Promise.resolve({ data: [{ id: 'rep-old', user_id: 'u-sched-1', date: '2026-11-30' }] }).then(resolve);
              }
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
          };
          return chain;
        }
      };

      const res = await dailyReportScheduler.processTickSupabase({
        supabase: mockSupa,
        now: new Date('2026-12-02T12:00:00Z'),
        userId: 'u-sched-1',
        forceToday: true
      });
      assert.ok(res.processedUsersCount >= 1);
      assert.ok(!upsertedPayloads.some(p => p.date === '2026-12-01'), 'Must not regenerate deleted_report_dates entries');
      assert.ok(upsertedPayloads.some(p => p.date === '2026-12-02' && !Object.prototype.hasOwnProperty.call(p, 'status_badge')), 'Must retry upsert without status_badge when legacy table lacks column');
    });

    test('Migration 008 fails closed if 007 support_tickets table is missing and MainActivity re-applies theme after super.onCreate', () => {
      const m008 = fs.readFileSync(path.join(ROOT, 'scripts/008_push_notifications_schema.sql'), 'utf8');
      assert.ok(m008.includes("to_regclass('public.support_tickets') IS NULL"), 'Migration 008 must guard 007 prerequisite');

      const mainAct = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/taskly/app/MainActivity.java'), 'utf8');
      const superIdx = mainAct.indexOf('super.onCreate(savedInstanceState);');
      const afterThemeIdx = mainAct.indexOf('setTheme(R.style.AppTheme_NoActionBar);', superIdx);
      assert.ok(superIdx > 0 && afterThemeIdx > superIdx, 'MainActivity must re-apply AppTheme_NoActionBar after super.onCreate');

      const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
      assert.ok(vercelJson.headers.some(h => h.source === '/preview-manifest.json'), 'vercel.json must configure no-cache headers for /preview-manifest.json');

      const adapterSrc = fs.readFileSync(path.join(ROOT, 'storage/supabaseSmartListAdapter.js'), 'utf8');
      assert.ok(adapterSrc.includes("['timezone', 'streak_threshold', 'streak_reset_at', 'deleted_report_dates']"), 'Adapter settings upserts must treat schema-evolution columns as optional');
    });
  });

  describe('5. Non-Circular Manifest Agreement & Strict SHA-256 Enforcement', () => {
    test('Bundled catalog and external manifests agree on Build 28 metadata, Build 27, Build 25 & Build 24 preservation, and non-circular checksums without requiring local APK binaries', () => {
      const releaseManager = require('../scripts/release-manager.js');
      const prodRaw = fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8');
      const pubRaw = fs.readFileSync(path.join(ROOT, 'public/version-manifest.json'), 'utf8');
      const catRaw = fs.readFileSync(path.join(ROOT, 'public/release-history.json'), 'utf8');

      assert.strictEqual(prodRaw, pubRaw, 'releases/version-manifest.json and public/version-manifest.json must be byte-identical');
      assert.ok(!prodRaw.includes('pending-local-build') && !catRaw.includes('pending-local-build'), 'No pending-local-build placeholder allowed');

      const prodManifest = JSON.parse(prodRaw);
      const bundledCatalog = JSON.parse(catRaw);
      const computedBundleSha = releaseManager.computeWebBundleSha256();
      const expectedCertSha = 'd136700bcfb28528ff3b8356604b3f068ca62ff780ea2224e1dc7ecd7a3f4fce';

      assert.match(computedBundleSha, /^[0-9a-f]{64}$/, 'computeWebBundleSha256 must return a valid 64-hex digest');
      assert.match(prodManifest.contentBundleSha256, /^[0-9a-f]{64}$/, 'External manifest contentBundleSha256 must be a valid 64-hex digest');

      // Build 28.1 top-level and catalog metadata consistency
      assert.strictEqual(prodManifest.latestVersion, '2.12.1');
      assert.strictEqual(prodManifest.versionCode, 281);
      assert.strictEqual(prodManifest.displayBuild, '28.1');
      assert.strictEqual(prodManifest.buildLabel, 'Build 28.1');
      assert.strictEqual(
        prodManifest.apkDownloadUrl,
        'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.12.1-b28.1/taskly-v2.12.1.apk'
      );
      assert.match(prodManifest.sha256, /^[0-9a-f]{64}$/, 'External manifest sha256 must be a valid 64-hex SHA-256 digest');
      assert.ok(Number.isInteger(prodManifest.fileSizeBytes) && prodManifest.fileSizeBytes > 0, 'External manifest fileSizeBytes must be a positive integer');
      assert.strictEqual(prodManifest.signingCertSha256, expectedCertSha);
      assert.ok(prodManifest.internalReleaseMetadata, 'internalReleaseMetadata must be present');
      assert.strictEqual(prodManifest.internalReleaseMetadata.packageId, 'com.taskly.app');
      assert.strictEqual(prodManifest.internalReleaseMetadata.sha256, prodManifest.sha256);
      assert.strictEqual(prodManifest.internalReleaseMetadata.fileSizeBytes, prodManifest.fileSizeBytes);
      assert.strictEqual(prodManifest.internalReleaseMetadata.signingCertSha256, expectedCertSha);
      assert.strictEqual(prodManifest.internalReleaseMetadata.contentBundleSha256, prodManifest.contentBundleSha256);

      assert.strictEqual(bundledCatalog.contentBundleSha256, prodManifest.contentBundleSha256);
      assert.strictEqual(bundledCatalog.sha256, undefined, 'Bundled APK catalog must omit circular self-APK sha256');
      assert.strictEqual(bundledCatalog.fileSizeBytes, undefined, 'Bundled APK catalog must omit circular self-APK fileSizeBytes');
      assert.strictEqual(bundledCatalog.signingCertSha256, expectedCertSha);

      // Historical entries, corrected build labels, and Build 28, Build 27, Build 25 & Build 24 preservation
      assert.strictEqual(prodManifest.history.length, 28);
      assert.strictEqual(bundledCatalog.history.length, 28);

      const b281Entry = prodManifest.history.find(h => Number(h.versionCode) === 281);
      assert.ok(b281Entry, 'Build 28.1 history entry must exist');
      assert.strictEqual(b281Entry.version, '2.12.1');
      assert.strictEqual(b281Entry.sha256, prodManifest.sha256);
      assert.strictEqual(b281Entry.contentBundleSha256, prodManifest.contentBundleSha256);

      const b28Entry = prodManifest.history.find(h => Number(h.versionCode) === 280);
      assert.ok(b28Entry, 'Preserved Build 28 history entry must exist');
      assert.strictEqual(b28Entry.version, '2.12.0');
      assert.strictEqual(b28Entry.sha256, '0bb0343f75315e9fd9028de4bdb5e75eef6d5a0038150ecaf315391b409596d9');
      assert.strictEqual(b28Entry.downloadUrl, 'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.12.0-b28/taskly-v2.12.0.apk');

      const b27Entry = prodManifest.history.find(h => Number(h.versionCode) === 270);
      assert.ok(b27Entry, 'Preserved Build 27 history entry must exist');
      assert.strictEqual(b27Entry.version, '2.11.0');
      assert.match(b27Entry.sha256, /^[0-9a-f]{64}$/);
      assert.strictEqual(
        b27Entry.downloadUrl,
        'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.11.0-b27/taskly-v2.11.0.apk'
      );

      const b25Entry = prodManifest.history.find(h => Number(h.versionCode) === 250);
      assert.ok(b25Entry, 'Preserved Build 25 history entry must exist');
      assert.strictEqual(b25Entry.version, '2.10.0');
      assert.match(b25Entry.sha256, /^[0-9a-f]{64}$/);
      assert.strictEqual(
        b25Entry.downloadUrl,
        'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.10.0-b25/taskly-v2.10.0.apk'
      );

      const b24Entry = prodManifest.history.find(h => Number(h.versionCode) === 240);
      assert.ok(b24Entry, 'Preserved Build 24 history entry must exist');
      assert.strictEqual(b24Entry.version, '2.9.0');
      assert.strictEqual(b24Entry.sha256, '74e8e62dbbe17e93e5f93de3a4b4201334dd89d9f09ad62521d9696f1a69b776');
      assert.strictEqual(b24Entry.fileSizeBytes, 19243344);
      assert.strictEqual(
        b24Entry.downloadUrl,
        'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.9.0-b24/taskly-v2.9.0.apk'
      );

      for (const [code, label] of [[8, 'Build 7.2'], [121, 'Build 12.2'], [152, 'Build 15.4'], [153, 'Build 15.5']]) {
        const entry = prodManifest.history.find(h => Number(h.versionCode) === code);
        assert.ok(entry && entry.buildLabel === label, `History entry ${code} must preserve ${label}`);
      }

      for (const entry of prodManifest.history) {
        const url = entry.downloadUrl || entry.apkDownloadUrl;
        if (url) {
          assert.match(url, /^https:\/\/github\.com\/vimaljayganthan\/taskly-todo-app\/releases\/download\/.+\.apk$/);
        }
        if (entry.sha256) {
          assert.match(entry.sha256, /^[0-9a-f]{64}$/);
        }
      }
    });

    test('startUpdate and ApkInstallerPlugin reject missing or placeholder SHA-256 and checkForUpdates avoids local APK asset fallback', async () => {
      let nativeCalled = false;
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          ApkInstaller: {
            canRequestPackageInstalls: async () => ({ canInstall: true }),
            downloadAndInstall: async () => {
              nativeCalled = true;
              return { status: 'installer_launched' };
            }
          }
        }
      };

      const clientApp = require('../public/app.js');
      clientApp.TasklyUpdateManager.state.installedVersionCode = 230;
      clientApp.TasklyUpdateManager.state.updateStatus = 'update_available';
      clientApp.TasklyUpdateManager.state.manifest = {
        latestVersion: '2.9.0',
        versionCode: 240,
        apkDownloadUrl: 'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.9.0-b24/taskly-v2.9.0.apk'
      };

      await clientApp.TasklyUpdateManager.startUpdate();
      assert.strictEqual(nativeCalled, false, 'Missing sha256 must block downloadAndInstall');
      assert.strictEqual(clientApp.TasklyUpdateManager.state.updateStatus, 'error');
      assert.ok(clientApp.TasklyUpdateManager.state.errorMessage.includes('missing a required SHA-256'));

      global.fetch = async (url) => {
        if (String(url).includes('raw.githubusercontent.com')) {
          throw new Error('Offline network error');
        }
        return {
          ok: true,
          json: async () => ({ latestVersion: '2.9.0', versionCode: 240, sha256: 'a'.repeat(64) })
        };
      };
      await clientApp.TasklyUpdateManager.checkForUpdates(true);
      assert.strictEqual(clientApp.TasklyUpdateManager.state.updateStatus, 'error', 'Offline remote failure on native Android must NOT fall back to bundled /version-manifest.json');

      const pluginJava = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/taskly/app/ApkInstallerPlugin.java'), 'utf8');
      assert.ok(pluginJava.includes('^[a-fA-F0-9]{64}$'), 'ApkInstallerPlugin must strictly enforce 64-character hex SHA-256');
    });
  });

  describe('6. Mock-Client Google OAuth PKCE Lifecycle & Account Sign-Out Isolation', () => {
    test('Simulates Google Sign-In launch, callback PKCE exchange, profile hydration, persistence, and clean logout', async () => {
      let browserOpenArgs = null;
      let browserClosed = false;
      let signInOAuthArgs = null;
      let exchangedCode = null;
      let signedOutCalled = false;

      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          Browser: {
            open: async (args) => { browserOpenArgs = args; },
            close: async () => { browserClosed = true; }
          }
        }
      };

      const clientApp = require('../public/app.js');
      assert.strictEqual(clientApp.getOAuthRedirectUrl(), 'com.taskly.app://auth/callback');

      const oauthSession = {
        access_token: 'mock-oauth-jwt-user-a',
        user: {
          id: 'u-oauth-b24',
          email: 'oauth.tester@taskly.app',
          email_confirmed_at: '2026-12-03T00:00:00Z',
          app_metadata: { provider: 'google' },
          user_metadata: { name: 'OAuth Tester', age: 29, onboarding_completed: true }
        }
      };

      clientApp.setSupabaseClient({
        auth: {
          signInWithOAuth: async (args) => {
            signInOAuthArgs = args;
            return { data: { url: 'https://accounts.google.com/o/oauth2/v2/auth?mock=1' }, error: null };
          },
          exchangeCodeForSession: async (code) => {
            exchangedCode = code;
            return { data: { session: oauthSession }, error: null };
          },
          getSession: async () => ({ data: { session: null }, error: null }),
          signOut: async () => {
            signedOutCalled = true;
            return { error: null };
          }
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              order: async () => ({ data: [], error: null })
            })
          })
        })
      });

      global.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

      await clientApp.handleGoogleSignIn();
      assert.strictEqual(signInOAuthArgs.provider, 'google');
      assert.strictEqual(signInOAuthArgs.options.redirectTo, 'com.taskly.app://auth/callback');
      assert.strictEqual(browserOpenArgs.url, 'https://accounts.google.com/o/oauth2/v2/auth?mock=1');

      await clientApp.handleAuthDeepLink('com.taskly.app://auth/callback?code=oauth-pkce-code-b24');
      assert.strictEqual(browserClosed, true);
      assert.strictEqual(exchangedCode, 'oauth-pkce-code-b24');
      assert.strictEqual(clientApp.isAuthenticated(), true);
      assert.strictEqual(clientApp.state.user.id, 'u-oauth-b24');
      assert.strictEqual(clientApp.state.user.name, 'OAuth Tester');
      assert.strictEqual(clientApp.state.user.email, 'oauth.tester@taskly.app');
      assert.strictEqual(localStorage.getItem('taskly_user_token'), 'mock-oauth-jwt-user-a');

      // Duplicate authorization code must be safely deduplicated without second PKCE exchange
      exchangedCode = null;
      await clientApp.handleAuthDeepLink('com.taskly.app://auth/callback?code=oauth-pkce-code-b24');
      assert.strictEqual(exchangedCode, null);

      // Persist user-scoped task offline and verify cold-start cache restore
      clientApp.state.todos = [{ id: 't-oauth-1', title: 'Persisted OAuth Task', completed: false }];
      clientApp.saveTodosLocally();
      assert.ok(localStorage.getItem('taskly_todos_cache_u-oauth-b24').includes('Persisted OAuth Task'));

      await clientApp.handleConfirmLogout();
      assert.strictEqual(signedOutCalled, true);
      assert.strictEqual(clientApp.isAuthenticated(), false);
      assert.strictEqual(clientApp.state.user.id, null);
      assert.strictEqual(clientApp.state.todos.length, 0);
      assert.strictEqual(localStorage.getItem('taskly_user_token'), null);
      assert.strictEqual(localStorage.getItem('taskly_todos_cache_u-oauth-b24'), null);
    });

    test('Account switching clears prior user runtime state and offline task cache reconciles cleanly when reconnected', async () => {
      const clientApp = require('../public/app.js');
      let serverTodosByUser = {
        'u-switch-a': [{ id: 'a-1', user_id: 'u-switch-a', title: 'Alpha Server Task', completed: false, created_at: '2026-12-03T00:00:00Z' }],
        'u-switch-b': [{ id: 'b-1', user_id: 'u-switch-b', title: 'Beta Reconciled Task', completed: true, created_at: '2026-12-03T01:00:00Z' }]
      };
      let isOffline = false;

      clientApp.setSupabaseClient({
        from: () => ({
          select: () => ({
            eq: (_col, uid) => ({
              order: async () => {
                if (isOffline) throw new Error('Network disconnected');
                return { data: serverTodosByUser[uid] || [], error: null };
              }
            })
          })
        })
      });
      global.fetch = async () => {
        if (isOffline) throw new Error('Network disconnected');
        return { ok: true, status: 200, json: async () => ({}) };
      };

      // 1. Bind Account A, create offline-cached task, verify fallback while offline, then reconcile online
      clientApp.syncAuthSession({
        access_token: 'jwt-a',
        user: { id: 'u-switch-a', email: 'alpha@taskly.app', email_confirmed_at: '2026-12-03T00:00:00Z', user_metadata: { name: 'Alpha' } }
      });
      clientApp.state.quickNotes = [{ id: 11, text: 'Alpha Private Note', isPinned: false }];
      clientApp.saveQuickNotesToStorage();
      clientApp.state.todos = [{ id: 'a-offline-1', user_id: 'u-switch-a', title: 'Offline Draft Task', completed: false }];
      clientApp.saveTodosLocally('u-switch-a');
      clientApp.SmartListsManager.state.routines = [{ id: 'ra-1', title: 'Alpha Routine' }];

      isOffline = true;
      clientApp.state.todos = [];
      await clientApp.fetchTodos();
      assert.strictEqual(clientApp.state.todos.length, 1);
      assert.strictEqual(clientApp.state.todos[0].title, 'Offline Draft Task');

      isOffline = false;
      await clientApp.fetchTodos();
      assert.strictEqual(clientApp.state.todos.length, 1);
      assert.strictEqual(clientApp.state.todos[0].title, 'Alpha Server Task');
      assert.ok(localStorage.getItem('taskly_todos_cache_u-switch-a').includes('Alpha Server Task'));

      // 2. Switch directly to Account B and verify zero runtime leakage from Account A
      clientApp.syncAuthSession({
        access_token: 'jwt-b',
        user: { id: 'u-switch-b', email: 'beta@taskly.app', email_confirmed_at: '2026-12-03T00:00:00Z', user_metadata: { name: 'Beta' } }
      });
      await new Promise(r => setTimeout(r, 15));

      assert.strictEqual(clientApp.state.user.id, 'u-switch-b');
      assert.strictEqual(clientApp.state.user.name, 'Beta');
      assert.ok(!clientApp.state.quickNotes.some(n => n.text === 'Alpha Private Note'), 'Account B must not inherit Account A quick notes');
      assert.strictEqual(clientApp.SmartListsManager.state.routines.length, 0, 'Account switching must clear previous user SmartLists routines');
      assert.strictEqual(clientApp.state.todos.length, 1);
      assert.strictEqual(clientApp.state.todos[0].title, 'Beta Reconciled Task');
    });
  });

  describe('7. Profile Persistence, Cold-Start Hydration, Offline & Race Safety (Tests A–F)', () => {
    function createSupabaseProfileHarness(accountsById, options = {}) {
      const db = {};
      for (const [uid, rec] of Object.entries(accountsById)) {
        db[uid] = JSON.parse(JSON.stringify(rec));
      }
      let activeUserId = options.initialUserId || null;
      return {
        db,
        setActiveUserId(uid) { activeUserId = uid; },
        client: {
          auth: {
            async getSession() {
              const user = activeUserId && db[activeUserId] ? db[activeUserId] : null;
              if (!user) return { data: { session: null }, error: null };
              const sessionUser = options.staleJwtUser ? options.staleJwtUser(user) : JSON.parse(JSON.stringify(user));
              return {
                data: { session: { access_token: `jwt-${user.id}`, user: sessionUser } },
                error: null
              };
            },
            async getUser() {
              if (options.getUserOverride) return options.getUserOverride(activeUserId, db);
              const user = activeUserId && db[activeUserId] ? db[activeUserId] : null;
              if (!user) return { data: { user: null }, error: { message: 'Not authenticated' } };
              return { data: { user: JSON.parse(JSON.stringify(user)) }, error: null };
            },
            async updateUser({ data: updates }) {
              if (options.updateUserOverride) return options.updateUserOverride(activeUserId, updates, db);
              const user = activeUserId && db[activeUserId] ? db[activeUserId] : null;
              if (!user) return { data: { user: null }, error: { message: 'Not authenticated' } };
              user.user_metadata = Object.assign({}, user.user_metadata || {}, updates || {});
              return { data: { user: JSON.parse(JSON.stringify(user)) }, error: null };
            },
            onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
            async signOut() {
              activeUserId = null;
              return { error: null };
            }
          },
          from: () => ({
            select: () => ({
              eq: () => ({
                order: async () => ({ data: [], error: null })
              })
            })
          })
        }
      };
    }

    test('Test A & B — Basic persistence & complete cold restart load updated name/age from Supabase instead of stale JWT or local cache', async () => {
      const harness = createSupabaseProfileHarness(
        {
          'u-prof-1': {
            id: 'u-prof-1',
            email: 'vimal@taskly.app',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            app_metadata: { provider: 'google' },
            user_metadata: { name: 'Old Google Name', full_name: 'Old Google Name', age: 18, custom_categories: ['Gym'] }
          }
        },
        {
          initialUserId: 'u-prof-1',
          // Simulate Supabase getSession() returning stale initial Google JWT claims even after updateUser()
          staleJwtUser: () => ({
            id: 'u-prof-1',
            email: 'vimal@taskly.app',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            app_metadata: { provider: 'google' },
            user_metadata: { name: 'Old Google Name', full_name: 'Old Google Name', age: 18 }
          })
        }
      );

      let clientApp = require('../public/app.js');
      clientApp.setSupabaseClient(harness.client);
      clientApp.syncAuthSession({
        access_token: 'jwt-u-prof-1',
        user: harness.db['u-prof-1']
      });
      await clientApp.hydrateAuthenticatedProfile({ user: harness.db['u-prof-1'] });

      const modal = document.getElementById('modal-edit-profile');
      modal.classList.add('active');
      const res = await clientApp.saveUserProfile({ name: 'Vimal Updated', age: 27 });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(harness.db['u-prof-1'].user_metadata.name, 'Vimal Updated');
      assert.strictEqual(harness.db['u-prof-1'].user_metadata.profile_name, 'Vimal Updated');
      assert.strictEqual(harness.db['u-prof-1'].user_metadata.age, 27);
      assert.strictEqual(harness.db['u-prof-1'].user_metadata.profile_age, 27);
      assert.deepStrictEqual(harness.db['u-prof-1'].user_metadata.custom_categories, ['Gym'], 'Unrelated metadata must remain preserved');
      assert.strictEqual(modal.classList.contains('active'), false);

      // Simulate complete app close + stale local cache overwrite + cold restart
      localStorage.setItem('taskly_user', JSON.stringify({ id: 'u-prof-1', name: 'Old Google Name', age: 18, email: 'vimal@taskly.app' }));
      delete require.cache[require.resolve('../public/app.js')];
      global.window.supabase = { createClient: () => harness.client };
      global.fetch = async (url) => {
        if (String(url).includes('/api/config')) {
          return { ok: true, json: async () => ({ supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon-key' }) };
        }
        return { ok: true, json: async () => ([]) };
      };

      clientApp = require('../public/app.js');
      clientApp.loadStoredPreferences();
      await clientApp.initSupabaseAuth();

      assert.strictEqual(clientApp.state.user.name, 'Vimal Updated');
      assert.strictEqual(clientApp.state.user.age, 27);
      assert.strictEqual(document.getElementById('profile-display-name').textContent, 'Vimal Updated');
      assert.strictEqual(document.getElementById('profile-display-age').textContent, 'Age: 27');
      delete global.window.supabase;
    });

    test('Test C — Account isolation prevents Account A profile and late async responses from leaking into Account B', async () => {
      let releaseSlowGetUserA;
      let slowCallCount = 0;
      const harness = createSupabaseProfileHarness(
        {
          'acct-a': {
            id: 'acct-a',
            email: 'alice@taskly.app',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            user_metadata: { name: 'Alice', age: 24 }
          },
          'acct-b': {
            id: 'acct-b',
            email: 'bob@taskly.app',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            user_metadata: { name: 'Bob', age: 35 }
          }
        },
        {
          initialUserId: 'acct-a',
          getUserOverride: (uid, db) => {
            if (uid === 'acct-a' && slowCallCount++ === 0) {
              return new Promise((resolve) => {
                releaseSlowGetUserA = () => resolve({
                  data: { user: { id: 'acct-a', email: 'alice@taskly.app', user_metadata: { name: 'Alice Stale Async', age: 99 } } },
                  error: null
                });
              });
            }
            return Promise.resolve({ data: { user: db[uid] }, error: null });
          }
        }
      );

      const clientApp = require('../public/app.js');
      clientApp.setSupabaseClient(harness.client);
      clientApp.syncAuthSession({ access_token: 'jwt-a', user: harness.db['acct-a'] });

      // Start hydration for Account A, then sign out + sign in as Account B before Account A resolves
      const pendingHydrateA = clientApp.hydrateAuthenticatedProfile({ user: harness.db['acct-a'] });
      await clientApp.handleConfirmLogout();
      harness.setActiveUserId('acct-b');
      clientApp.syncAuthSession({ access_token: 'jwt-b', user: harness.db['acct-b'] });
      await clientApp.hydrateAuthenticatedProfile({ user: harness.db['acct-b'] });

      if (releaseSlowGetUserA) releaseSlowGetUserA();
      await pendingHydrateA;

      assert.strictEqual(clientApp.state.user.id, 'acct-b');
      assert.strictEqual(clientApp.state.user.name, 'Bob');
      assert.strictEqual(clientApp.state.user.age, 35);
      assert.strictEqual(localStorage.getItem('taskly_user_acct-a'), null);
      assert.ok(localStorage.getItem('taskly_user_acct-b').includes('"Bob"'));
    });

    test('Test D — Database error never shows false success, preserves prior state, and blocks concurrent submits', async () => {
      let releaseSave;
      let calls = 0;
      const harness = createSupabaseProfileHarness(
        {
          'u-fail': {
            id: 'u-fail',
            email: 'fail@taskly.app',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            user_metadata: { name: 'Original Name', age: 25 }
          }
        },
        {
          initialUserId: 'u-fail',
          updateUserOverride: () => {
            calls++;
            return new Promise((resolve) => {
              releaseSave = () => resolve({ data: { user: null }, error: { message: 'Supabase write forbidden (403)' } });
            });
          }
        }
      );

      const clientApp = require('../public/app.js');
      clientApp.setSupabaseClient(harness.client);
      clientApp.syncAuthSession({ access_token: 'jwt-fail', user: harness.db['u-fail'] });
      document.getElementById('modal-edit-profile').classList.add('active');

      const savePromise1 = clientApp.saveUserProfile({ name: 'Should Not Persist', age: 40 });
      const savePromise2 = clientApp.saveUserProfile({ name: 'Double Tap', age: 41 });
      const res2 = await savePromise2;
      assert.strictEqual(res2.inProgress, true, 'Rapid second submit must be blocked while first save is in flight');
      assert.strictEqual(document.getElementById('btn-save-edit-profile').disabled, true);

      releaseSave();
      const res1 = await savePromise1;
      assert.strictEqual(calls, 1);
      assert.strictEqual(res1.ok, false);
      assert.ok(res1.error.includes('403'));
      assert.strictEqual(clientApp.state.user.name, 'Original Name');
      assert.strictEqual(clientApp.state.user.age, 25);
      assert.strictEqual(document.getElementById('modal-edit-profile').classList.contains('active'), true);
      assert.strictEqual(document.getElementById('edit-profile-success').style.display, 'none');
      assert.ok(document.getElementById('edit-profile-error').textContent.includes('403'));
      assert.strictEqual(JSON.parse(localStorage.getItem('taskly_user_u-fail')).name, 'Original Name');
    });

    test('Test E — Offline save communicates unconfirmed status cleanly and reconciles automatically when online resumes', async () => {
      const origNavigator = global.navigator;
      let onlineFlag = false;
      Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: false } });

      try {
        const harness = createSupabaseProfileHarness(
          {
            'u-off': {
              id: 'u-off',
              email: 'offline@taskly.app',
              email_confirmed_at: '2026-12-01T00:00:00Z',
              user_metadata: { name: 'Before Offline', age: 22 }
            }
          },
          { initialUserId: 'u-off' }
        );

        const clientApp = require('../public/app.js');
        clientApp.setSupabaseClient(harness.client);
        clientApp.syncAuthSession({ access_token: 'jwt-off', user: harness.db['u-off'] });
        document.getElementById('modal-edit-profile').classList.add('active');

        const offlineRes = await clientApp.saveUserProfile({ name: 'Queued Offline', age: 33 });
        assert.strictEqual(offlineRes.ok, false);
        assert.strictEqual(offlineRes.offlineQueued, true);
        assert.ok(document.getElementById('edit-profile-error').textContent.includes('not yet been confirmed as saved'));
        assert.ok(localStorage.getItem('taskly_profile_pending_u-off').includes('Queued Offline'));
        assert.strictEqual(harness.db['u-off'].user_metadata.name, 'Before Offline');

        // Simulate network reconnect and reconciliation
        Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: true } });
        onlineFlag = true;
        const syncRes = await clientApp.reconcilePendingProfileUpdate('u-off');
        assert.strictEqual(syncRes.ok, true);
        assert.strictEqual(clientApp.state.user.name, 'Queued Offline');
        assert.strictEqual(clientApp.state.user.age, 33);
        assert.strictEqual(harness.db['u-off'].user_metadata.profile_name, 'Queued Offline');
        assert.strictEqual(harness.db['u-off'].user_metadata.profile_age, 33);
        assert.strictEqual(localStorage.getItem('taskly_profile_pending_u-off'), null);
      } finally {
        if (origNavigator === undefined) delete global.navigator;
        else Object.defineProperty(global, 'navigator', { configurable: true, value: origNavigator });
      }
    });

    test('Test F — Existing users with legacy profile metadata retain saved name, age, email, and unrelated fields cleanly', async () => {
      const harness = createSupabaseProfileHarness(
        {
          'u-legacy': {
            id: 'u-legacy',
            email: 'legacy@taskly.app',
            email_confirmed_at: '2026-06-01T00:00:00Z',
            user_metadata: {
              name: 'Legacy Member',
              age: 45,
              onboarding_completed: true,
              avatar_url: 'https://cdn.example/avatar.png',
              custom_categories: ['Reading']
            }
          }
        },
        { initialUserId: 'u-legacy' }
      );

      const clientApp = require('../public/app.js');
      clientApp.setSupabaseClient(harness.client);
      clientApp.syncAuthSession({ access_token: 'jwt-legacy', user: harness.db['u-legacy'] });
      await clientApp.hydrateAuthenticatedProfile({ user: harness.db['u-legacy'] });

      assert.strictEqual(clientApp.state.user.name, 'Legacy Member');
      assert.strictEqual(clientApp.state.user.age, 45);
      assert.strictEqual(clientApp.state.user.email, 'legacy@taskly.app');
      assert.strictEqual(clientApp.isOnboardingCompleted(), true);

      const editRes = await clientApp.saveUserProfile({ name: 'Legacy Edited', age: 46 });
      assert.strictEqual(editRes.ok, true);
      assert.strictEqual(harness.db['u-legacy'].user_metadata.avatar_url, 'https://cdn.example/avatar.png');
      assert.deepStrictEqual(harness.db['u-legacy'].user_metadata.custom_categories, ['Reading']);
      assert.strictEqual(harness.db['u-legacy'].user_metadata.onboarding_completed, true);
    });
  });
});
