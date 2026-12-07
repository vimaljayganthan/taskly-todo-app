/**
 * Build 27 Complete Implementation & Verification Suite
 * Covers:
 *  1. Todo Backup integration (backup creation, progress, completion, restore, corruption/missing/permission/duplicate/cancellation handling)
 *  2. Smart List View history retention (strict latest 10 entries, deduped, ordered, persisted across restarts & sync)
 *  3. Manual APK update workflow (manifest checking, download progress/completion, checksum/cert verification, install handoff & resume recovery, duplicate-op prevention)
 *  4. In-app update notification (active foreground checking, non-duplicate banner/notification/modal, action button, Android background limits)
 */

const { describe, test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'taskly-b27-complete-'));
const TEST_SMART_LISTS_FILE = path.join(TEST_TMP_DIR, 'smart_lists.json');

const PROD_MANIFEST = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8')
);

function createMockElement(id = '', tagName = 'div') {
  const attrs = {};
  const listeners = {};
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    scrollTop: 0,
    style: {},
    dataset: {},
    children: [],
    className: '',
    classList: {
      classes: new Set(),
      add(...cs) { cs.forEach(c => this.classes.add(c)); },
      remove(...cs) { cs.forEach(c => this.classes.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.classes.has(c)) this.classes.delete(c);
          else this.classes.add(c);
        } else if (force) {
          this.classes.add(c);
        } else {
          this.classes.delete(c);
        }
      },
      contains(c) { return this.classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter(c => c !== child);
      if (child) child.parentNode = null;
      return child;
    },
    querySelector(sel) {
      if (sel === '.version-scroll-body') return el.__docRef?.getElementById('version-scroll-body') || null;
      if (sel === '.version-actions-bar') return el.__docRef?.getElementById('version-actions-bar') || null;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (!listeners[evt]) return;
      listeners[evt] = listeners[evt].filter(cb => cb !== fn);
    },
    async trigger(evt, payload = {}) {
      const list = listeners[evt] || [];
      for (const fn of list) {
        await fn(payload);
      }
    },
    click() {}
  };
  return el;
}

function createHarness() {
  const storageMap = new Map();
  const elements = new Map();
  const docListeners = new Map();

  const getEl = (id, tag = 'div') => {
    if (!elements.has(id)) {
      const el = createMockElement(id, tag);
      el.__docRef = doc;
      elements.set(id, el);
    }
    return elements.get(id);
  };

  const doc = {
    visibilityState: 'visible',
    body: createMockElement('body', 'body'),
    documentElement: createMockElement('html', 'html'),
    getElementById: (id) => getEl(id),
    querySelector: (sel) => {
      if (typeof sel === 'string') {
        if (sel.startsWith('#') || sel.startsWith('.')) return getEl(sel.slice(1));
      }
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(`dyn-${Math.random().toString(36).slice(2, 7)}`, tag),
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
    removeEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) return;
      docListeners.set(evt, docListeners.get(evt).filter(cb => cb !== fn));
    }
  };
  doc.body.__docRef = doc;

  const ls = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); }
  };

  const appStateCallbacks = [];
  const win = {
    location: {
      protocol: 'capacitor:',
      origin: 'capacitor://localhost',
      hostname: 'localhost',
      pathname: '/',
      search: '',
      hash: ''
    },
    history: { replaceState() {}, pushState() {} },
    scrollTo: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        App: {
          getInfo: async () => ({ version: '2.10.0', build: 250 }),
          addListener: (evt, fn) => {
            if (evt === 'appStateChange') appStateCallbacks.push(fn);
          }
        },
        ApkInstaller: {
          getAppInfo: async () => ({ versionName: '2.10.0', versionCode: 250 }),
          canRequestPackageInstalls: async () => ({ canInstall: true }),
          openInstallPermissionSettings: async () => ({ success: true }),
          downloadAndInstall: async () => ({ status: 'installer_launched' }),
          cancelDownload: async () => ({ cancelled: true }),
          addListener: () => {}
        },
        LocalNotifications: {
          checkPermissions: async () => ({ display: 'granted' }),
          requestPermissions: async () => ({ display: 'granted' }),
          schedule: async () => {}
        }
      }
    }
  };

  return { storageMap, elements, docListeners, appStateCallbacks, getEl, doc, ls, win };
}

describe('Taskly Build 27 Complete Implementation & Verification Suite', () => {
  let prevDocument;
  let prevWindow;
  let prevLocalStorage;
  let prevFetch;
  let prevAlert;
  let prevConfirm;
  let prevSmartDataFile;
  let h;
  let app;

  beforeEach(() => {
    prevDocument = global.document;
    prevWindow = global.window;
    prevLocalStorage = global.localStorage;
    prevFetch = global.fetch;
    prevAlert = global.alert;
    prevConfirm = global.confirm;
    prevSmartDataFile = process.env.SMART_LISTS_DATA_FILE;

    process.env.SMART_LISTS_DATA_FILE = TEST_SMART_LISTS_FILE;
    h = createHarness();
    global.document = h.doc;
    global.window = h.win;
    global.localStorage = h.ls;
    global.alert = () => {};
    global.confirm = () => true;
    global.fetch = async () => ({ ok: true, json: async () => PROD_MANIFEST });

    delete require.cache[require.resolve('../public/app.js')];
    app = require('../public/app.js');
    app.state.user = { id: 'b27-user-1', name: 'B27 Tester', email: 'b27@taskly.app', isEmailVerified: true };
    app.state.userToken = 'jwt-token-b27';
    app.state.flow = 'main';
    app.state.todos = [];
    app.state.notifications = [];
  });

  afterEach(() => {
    global.document = prevDocument;
    global.window = prevWindow;
    global.localStorage = prevLocalStorage;
    global.fetch = prevFetch;
    global.alert = prevAlert;
    global.confirm = prevConfirm;
    if (prevSmartDataFile === undefined) delete process.env.SMART_LISTS_DATA_FILE;
    else process.env.SMART_LISTS_DATA_FILE = prevSmartDataFile;
  });

  after(() => {
    try { fs.rmSync(TEST_TMP_DIR, { recursive: true, force: true }); } catch (_) {}
  });

  // =========================================================================
  // 1. Todo Backup Integration
  // =========================================================================
  describe('1. Todo Backup Integration (Creation, Progress, Restore, Integrity & Error Recovery)', () => {
    test('computeSha256Hex matches Node crypto SHA-256 across ASCII and Unicode inputs', () => {
      const sample = 'Taskly Backup Test 🚀 — JSON { "id": "t1", "title": "Buy coffee ☕" }';
      const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      const actual = app.TasklyTodoBackups.computeSha256Hex(sample);
      assert.strictEqual(actual, expected);
    });

    test('createTodoBackup emits ordered progress, verifies checksum, updates UI only after success, and restores data accurately', async () => {
      app.state.todos = [
        {
          id: 'bk-1',
          userId: 'b27-user-1',
          title: 'Finish Build 27 audit',
          completed: true,
          dueDate: '2026-12-07',
          priority: 'High',
          category: 'Work',
          createdAt: '2026-12-06T09:00:00.000Z',
          updatedAt: '2026-12-07T08:30:00.000Z',
          completedAt: '2026-12-07T08:30:00.000Z'
        },
        {
          id: 'bk-2',
          userId: 'b27-user-1',
          title: 'Walk the dog',
          completed: false,
          inProgress: true,
          dueDate: '2026-12-08',
          priority: 'Medium',
          category: 'Personal',
          createdAt: '2026-12-07T09:00:00.000Z',
          updatedAt: '2026-12-07T09:05:00.000Z'
        }
      ];

      const progressSnapshots = [];
      let exported = null;
      const createRes = await app.TasklyTodoBackups.createTodoBackup({
        onProgress: (snap) => progressSnapshots.push({ status: snap.status, percent: snap.percent }),
        exportFile: async ({ filename, content }) => {
          exported = { filename, content };
        }
      });

      assert.strictEqual(createRes.ok, true);
      assert.strictEqual(createRes.count, 2);
      assert.match(createRes.sha256, /^[a-f0-9]{64}$/);
      assert.ok(exported && exported.filename.startsWith('taskly-todos-backup-'));
      assert.deepStrictEqual(progressSnapshots.map(p => p.percent), [10, 45, 75, 100]);
      assert.strictEqual(app.TasklyTodoBackups.backupOpState.status, 'completed');
      assert.strictEqual(h.getEl('backup-op-progress-card').style.display, 'none');
      assert.strictEqual(h.getEl('backup-op-banner').style.display, 'block');
      assert.ok(h.getEl('backup-op-banner').classList.contains('is-success'));
      assert.ok(h.getEl('backup-op-banner-text').textContent.includes('2 records'));

      // Wipe todos + tombstone one record, then restore from verified exported JSON
      app.state.todos = [];
      app.TasklyTodoBackups.addDeletedTombstone('bk-1', 'b27-user-1');
      h.ls.setItem('taskly_todos_cache_b27-user-1', '[]');

      const restoreProgress = [];
      const restoreRes = await app.TasklyTodoBackups.restoreTodoBackup(exported.content, {
        onProgress: (snap) => restoreProgress.push({ status: snap.status, percent: snap.percent })
      });

      assert.strictEqual(restoreRes.ok, true);
      assert.strictEqual(restoreRes.restoredCount, 2);
      assert.strictEqual(app.state.todos.length, 2);
      assert.strictEqual(app.state.todos.find(t => t.id === 'bk-1')?.completedAt, '2026-12-07T08:30:00.000Z');
      assert.strictEqual(app.state.todos.find(t => t.id === 'bk-2')?.inProgress, true);
      assert.strictEqual(app.TasklyTodoBackups.isTombstoned('bk-1', 'b27-user-1'), false);
      assert.deepStrictEqual(restoreProgress.map(p => p.percent), [15, 50, 85, 100]);
      assert.strictEqual(app.TasklyTodoBackups.backupOpState.status, 'completed');
    });

    test('prevents duplicate concurrent backup/restore operations cleanly', async () => {
      app.state.todos = [{ id: 'dup-1', title: 'Concurrent Task', completed: false }];
      let releaseExport;
      const exportGate = new Promise(r => { releaseExport = r; });

      const firstPromise = app.TasklyTodoBackups.createTodoBackup({
        exportFile: async () => exportGate
      });

      // Wait briefly until first operation holds the lock
      await new Promise(r => setTimeout(r, 15));
      const dupBackup = await app.TasklyTodoBackups.createTodoBackup();
      const dupRestore = await app.TasklyTodoBackups.restoreTodoBackup('{}');

      assert.strictEqual(dupBackup.ok, false);
      assert.strictEqual(dupBackup.code, 'DUPLICATE_BACKUP_OPERATION');
      assert.strictEqual(dupRestore.ok, false);
      assert.strictEqual(dupRestore.code, 'DUPLICATE_BACKUP_OPERATION');

      releaseExport();
      const firstRes = await firstPromise;
      assert.strictEqual(firstRes.ok, true);
    });

    test('rejects invalid, missing, unreadable, tampered, and truncated backup files without mutating existing todos', async () => {
      const existing = [{ id: 'keep-1', title: 'Safe Todo', completed: false, createdAt: '2026-12-07T08:00:00.000Z' }];
      app.state.todos = [...existing];
      app.saveTodosLocally('b27-user-1');

      const validBackup = await app.TasklyTodoBackups.createTodoBackup({ exportFile: async () => {} });
      assert.strictEqual(validBackup.ok, true);

      // 1. Missing / empty file
      const missingRes = await app.TasklyTodoBackups.restoreTodoBackup(null);
      assert.strictEqual(missingRes.ok, false);
      assert.strictEqual(missingRes.code, 'MISSING_BACKUP_FILE');

      const emptyFileRes = await app.TasklyTodoBackups.restoreTodoBackup({ size: 0, text: async () => '' });
      assert.strictEqual(emptyFileRes.ok, false);
      assert.strictEqual(emptyFileRes.code, 'INVALID_BACKUP_EMPTY');

      // 2. Storage permission error reading file
      const permFileRes = await app.TasklyTodoBackups.restoreTodoBackup({
        size: 50,
        text: async () => {
          const e = new Error('Permission denied');
          e.name = 'NotReadableError';
          throw e;
        }
      });
      assert.strictEqual(permFileRes.ok, false);
      assert.strictEqual(permFileRes.code, 'STORAGE_PERMISSION_DENIED');

      // 3. Corrupted JSON
      const badJsonRes = await app.TasklyTodoBackups.restoreTodoBackup('{bad json');
      assert.strictEqual(badJsonRes.ok, false);
      assert.strictEqual(badJsonRes.code, 'INVALID_BACKUP_JSON');

      // 4. Tampered payload (checksum mismatch)
      const tamperedObj = JSON.parse(JSON.stringify(validBackup.envelope));
      tamperedObj.records[0].title = 'Tampered Title';
      const tamperedRes = await app.TasklyTodoBackups.restoreTodoBackup(JSON.stringify(tamperedObj));
      assert.strictEqual(tamperedRes.ok, false);
      assert.strictEqual(tamperedRes.code, 'CORRUPTED_BACKUP_CHECKSUM');

      // 5. Truncated count mismatch
      const truncatedObj = JSON.parse(JSON.stringify(validBackup.envelope));
      truncatedObj.count = 99;
      const truncatedRes = await app.TasklyTodoBackups.restoreTodoBackup(JSON.stringify(truncatedObj));
      assert.strictEqual(truncatedRes.ok, false);
      assert.strictEqual(truncatedRes.code, 'CORRUPTED_BACKUP_COUNT');

      // Existing todos remained intact across all failed restores
      assert.strictEqual(app.state.todos.length, 1);
      assert.strictEqual(app.state.todos[0].title, 'Safe Todo');
    });

    test('handles interrupted/cancelled operations and storage permission errors with full rollback', async () => {
      app.state.todos = [{ id: 'orig-1', title: 'Original Todo', completed: false, createdAt: '2026-12-07T08:00:00.000Z' }];
      const created = await app.TasklyTodoBackups.createTodoBackup({ exportFile: async () => {} });
      assert.strictEqual(created.ok, true);

      // Cancel in-flight backup
      let releaseSlowExport;
      const slowBackup = app.TasklyTodoBackups.createTodoBackup({
        exportFile: () => new Promise(r => { releaseSlowExport = r; })
      });
      await new Promise(r => setTimeout(r, 15));
      assert.strictEqual(app.TasklyTodoBackups.cancelBackupOperation(), true);
      releaseSlowExport();
      const cancelRes = await slowBackup;
      assert.strictEqual(cancelRes.ok, false);
      assert.strictEqual(cancelRes.cancelled, true);
      assert.strictEqual(app.TasklyTodoBackups.backupOpState.status, 'cancelled');
      assert.ok(h.getEl('backup-op-banner').classList.contains('is-cancelled'));

      // Storage QuotaExceeded / SecurityError during restore rolls back pre-restore todos
      app.state.todos = [{ id: 'orig-only', title: 'Keep Me Safe', completed: false, createdAt: '2026-12-07T08:00:00.000Z' }];
      app.saveTodosLocally('b27-user-1');

      const origSetItem = h.ls.setItem;
      h.ls.setItem = (k, v) => {
        if (k.startsWith('taskly_todos_cache_')) {
          const e = new Error('Storage quota exceeded');
          e.name = 'QuotaExceededError';
          throw e;
        }
        return origSetItem.call(h.ls, k, v);
      };

      const failRestore = await app.TasklyTodoBackups.restoreTodoBackup(JSON.stringify(created.envelope));
      h.ls.setItem = origSetItem;

      assert.strictEqual(failRestore.ok, false);
      assert.strictEqual(failRestore.code, 'STORAGE_QUOTA_EXCEEDED');
      assert.strictEqual(app.TasklyTodoBackups.backupOpState.status, 'error');
      assert.strictEqual(app.state.todos.length, 1);
      assert.strictEqual(app.state.todos[0].id, 'orig-only');

      // Primary cache corruption automatically recovers from last verified snapshot
      h.ls.setItem('taskly_todos_cache_b27-user-1', '{CORRUPTED_JSON');
      const recovered = app.loadTodosFromLocalCache('b27-user-1');
      assert.strictEqual(recovered.length, 1);
      assert.strictEqual(recovered[0].id, 'orig-1');
    });
  });

  // =========================================================================
  // 2. Smart List View History (Strict Latest 10 Retention)
  // =========================================================================
  describe('2. Smart List View History (10-Entry Limit, Ordering, Deduplication, Restart Persistence)', () => {
    test('retains strictly latest 10 entries when >10 exist (including duplicates & unsorted) and persists across restart', async () => {
      const mgr = app.SmartListsManager;
      mgr.clearLocalState();

      // Seed localStorage directly with 15 unsorted, duplicate-dated entries
      const seeded = [];
      for (let day = 1; day <= 15; day++) {
        const d = `2026-11-${String(day).padStart(2, '0')}`;
        seeded.push({
          id: `rep-${day}`,
          date: d,
          totalRoutines: 2,
          completedCount: day % 3,
          incompleteCount: 2 - (day % 3),
          completionRate: (day % 3) * 50,
          completedRoutines: [],
          incompleteRoutines: ['Walk', 'Read'],
          createdAt: `${d}T22:00:00.000Z`,
          updatedAt: `${d}T22:00:00.000Z`
        });
      }
      // Add duplicate for 2026-11-15 with newer updatedAt + carried decision
      seeded.unshift({
        id: 'rep-15-newer',
        date: '2026-11-15T00:00:00.000Z',
        totalRoutines: 2,
        completedCount: 2,
        incompleteCount: 0,
        completionRate: 100,
        completedRoutines: ['Walk', 'Read'],
        incompleteRoutines: [],
        carryForwardDecision: 'no',
        createdAt: '2026-11-15T22:00:00.000Z',
        updatedAt: '2026-11-15T23:00:00.000Z'
      });

      h.ls.setItem(mgr.STORAGE_KEY_REPORTS, JSON.stringify(seeded));

      // Simulate app restart via loadFromStorage()
      mgr.loadFromStorage();
      assert.strictEqual(mgr.state.reports.length, 10, 'Must trim >10 entries down to 10 on restart');
      assert.strictEqual(mgr.state.reports[0].date, '2026-11-15');
      assert.strictEqual(mgr.state.reports[0].id, 'rep-15-newer', 'Deduplication must retain newest timestamp entry for date');
      assert.strictEqual(mgr.state.reports[9].date, '2026-11-06');

      // Persisted localStorage must also be pruned to 10
      const persistedAfterLoad = JSON.parse(h.ls.getItem(mgr.STORAGE_KEY_REPORTS));
      assert.strictEqual(persistedAfterLoad.length, 10);

      // Adding an even newer entry automatically drops oldest retained (2026-11-06)
      await mgr.generateDailyReport('2026-11-16');
      assert.strictEqual(mgr.state.reports.length, 10);
      assert.strictEqual(mgr.state.reports[0].date, '2026-11-16');
      assert.strictEqual(mgr.state.reports.some(r => r.date === '2026-11-06'), false);

      // Simulate full JS module reload restart
      delete require.cache[require.resolve('../public/app.js')];
      const restartedApp = require('../public/app.js');
      restartedApp.SmartListsManager.loadFromStorage();
      assert.strictEqual(restartedApp.SmartListsManager.state.reports.length, 10);
      assert.strictEqual(restartedApp.SmartListsManager.state.reports[0].date, '2026-11-16');
      assert.strictEqual(restartedApp.SmartListsManager.state.reports[9].date, '2026-11-07');

      // Verify renderHistoryList renders exactly 10 ordered DOM items
      restartedApp.SmartListsManager.renderHistoryList();
      const renderedDates = h.getEl('smart-history-list').children.map(el => el.getAttribute('data-report-date'));
      assert.strictEqual(renderedDates.length, 10);
      assert.deepStrictEqual(renderedDates, [
        '2026-11-16', '2026-11-15', '2026-11-14', '2026-11-13', '2026-11-12',
        '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-08', '2026-11-07'
      ]);
    });

    test('SmartListStore and SupabaseSmartListAdapter enforce 10-entry deduplicated history retention', async () => {
      const SmartListStore = require('../storage/smartListStore');
      SmartListStore.__resetForTests();
      const uid = '11111111-1111-4111-8111-111111111111';
      for (let d = 1; d <= 13; d++) {
        await SmartListStore.saveReport(uid, {
          date: `2026-10-${String(d).padStart(2, '0')}`,
          totalRoutines: 1,
          completedCount: 1,
          incompleteCount: 0,
          completedRoutines: ['Habit'],
          incompleteRoutines: []
        });
      }
      const retained = await SmartListStore.getReports(uid);
      assert.strictEqual(retained.length, 10);
      assert.strictEqual(retained[0].date, '2026-10-13');
      assert.strictEqual(retained[9].date, '2026-10-04');
    });
  });

  // =========================================================================
  // 3. Manual APK Update Workflow
  // =========================================================================
  describe('3. Manual APK Update Workflow (Progress, Cancellation, Resume Recovery & Duplicate Lock)', () => {
    test('prevents duplicate concurrent downloads and handles native cancellation cleanly without false success', async () => {
      const mgr = app.TasklyUpdateManager;
      let calls = 0;
      let resolveInstall;
      h.win.Capacitor.Plugins.ApkInstaller.downloadAndInstall = () => {
        calls++;
        return new Promise(r => { resolveInstall = r; });
      };

      mgr.state.installedVersionCode = 250;
      mgr.state.installedVersionName = '2.10.0';
      const newerManifest = { ...PROD_MANIFEST, latestVersion: '2.11.0', versionCode: 270 };
      mgr.setCachedManifest(newerManifest);
      mgr.state.updateStatus = 'update_available';

      const p1 = mgr.startUpdate();
      await new Promise(r => setTimeout(r, 10));
      assert.strictEqual(mgr.state.updateStatus, 'downloading');
      assert.strictEqual(h.getEl('btn-update-now').disabled, true);

      // Duplicate tap while downloading coalesces cleanly without calling plugin twice
      const p2 = mgr.startUpdate();
      assert.strictEqual(calls, 1);

      resolveInstall({ cancelled: true });
      await Promise.all([p1, p2]);

      assert.strictEqual(calls, 1);
      assert.strictEqual(mgr.state.updateStatus, 'update_available');
      assert.ok(mgr.state.statusNotice && mgr.state.statusNotice.includes('cancelled'));
      assert.strictEqual(h.getEl('version-status-notice').style.display, 'flex');
    });

    test('handleAppBecomeActive clears interrupted installing state when user returns without upgrading, and completes on upgrade', async () => {
      const mgr = app.TasklyUpdateManager;
      let currentCode = 250;
      let currentName = '2.10.0';
      h.win.Capacitor.Plugins.ApkInstaller.getAppInfo = async () => ({ versionName: currentName, versionCode: currentCode });
      h.win.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => ({ status: 'installer_launched' });

      mgr.state.installedVersionCode = 250;
      mgr.state.installedVersionName = '2.10.0';
      const newerManifest = { ...PROD_MANIFEST, latestVersion: '2.11.0', versionCode: 270 };
      mgr.setCachedManifest(newerManifest);
      mgr.state.updateStatus = 'update_available';

      await mgr.startUpdate();
      assert.strictEqual(mgr.state.updateStatus, 'installing');

      // Case A: User returns to app after cancelling Android package installer (version remains 250)
      mgr.setupNativeListeners();
      mgr.state.lastChecked = new Date(); // avoid re-fetching right now
      await h.appStateCallbacks[0]({ isActive: true });

      assert.strictEqual(mgr.state.updateStatus, 'update_available');
      assert.ok(mgr.state.statusNotice && mgr.state.statusNotice.includes('closed before finishing'));
      assert.strictEqual(h.getEl('btn-check-updates').disabled, false);

      // Case B: User actually completes upgrade to 270 and resumes
      await mgr.startUpdate();
      assert.strictEqual(mgr.state.updateStatus, 'installing');
      currentCode = 270;
      currentName = '2.11.0';
      await h.appStateCallbacks[0]({ isActive: true });

      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.installedVersionCode, 270);
      assert.strictEqual(h.getEl('inapp-update-banner').style.display, 'none');
    });

    test('native ApkInstallerPlugin and ApkUpdaterValidator enforce install permission, synchronous launch checks, and storage exhaustion classification', () => {
      const pluginJava = fs.readFileSync(
        path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkInstallerPlugin.java'),
        'utf8'
      );
      const validatorJava = fs.readFileSync(
        path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkUpdaterValidator.java'),
        'utf8'
      );
      assert.ok(pluginJava.includes('canRequestPackageInstalls()'), 'Plugin must verify install permission natively before downloading');
      assert.ok(pluginJava.includes('resolveActivity(pm) == null'), 'Plugin must verify an Android package installer activity exists');
      assert.ok(pluginJava.includes('CountDownLatch'), 'Plugin must confirm startActivity succeeds on UI thread before resolving installer_launched');
      assert.ok(validatorJava.includes('no space left'), 'Validator must classify disk exhaustion during download as storage error');
    });
  });

  // =========================================================================
  // 4. In-App Update Notification
  // =========================================================================
  describe('4. In-App Update Notification (Active Detection, Deduplication, Banner Action & Platform Safety)', () => {
    test('active startup & resume check shows non-duplicate in-app banner and notification center item, and opens update modal on action', async () => {
      const mgr = app.TasklyUpdateManager;
      const scheduledLocalNotifs = [];
      h.win.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
      h.win.Capacitor.Plugins.ApkInstaller.getAppInfo = async () => ({ versionName: '2.11.0', versionCode: 270 });
      h.win.Capacitor.Plugins.App.getInfo = async () => ({ version: '2.11.0', build: 270 });
      h.win.Capacitor.Plugins.LocalNotifications.schedule = async ({ notifications }) => {
        scheduledLocalNotifs.push(...notifications);
      };

      const newerManifest = {
        ...PROD_MANIFEST,
        latestVersion: '2.12.0',
        versionCode: 280,
        displayBuild: '28',
        buildLabel: 'Build 28',
        history: [{ ...PROD_MANIFEST.history[0], version: '2.12.0', versionName: '2.12.0', versionCode: 280, displayBuild: '28', buildLabel: 'Build 28' }, ...PROD_MANIFEST.history]
      };
      global.fetch = async (url) => {
        if (String(url).includes('version-manifest.json')) {
          return { ok: true, json: async () => newerManifest };
        }
        throw new Error('Unexpected fetch ' + url);
      };

      app.setupEventListeners();
      await mgr.init({ checkOnActive: true });

      // Banner visible with clear version and Open Update action
      const banner = h.getEl('inapp-update-banner');
      assert.strictEqual(banner.style.display, 'flex');
      assert.ok(h.getEl('inapp-update-banner-title').textContent.includes('v2.12.0'));

      // Single Notification Center item + single LocalNotification for 280
      assert.strictEqual(app.state.notifications.filter(n => n.sourceId === 'app_update_280').length, 1);
      assert.strictEqual(scheduledLocalNotifs.length, 1);

      // Simulate user dismissing announcement & banner, then app returning active again
      mgr.dismissUpdateAnnouncement();
      await h.getEl('btn-inapp-update-dismiss').trigger('click');
      assert.strictEqual(banner.style.display, 'none');

      // Force interval expiry + resume foreground: MUST NOT re-show dismissed banner/modal or duplicate notification
      mgr.state.lastChecked = new Date(Date.now() - 30 * 60 * 1000);
      await h.appStateCallbacks[0]({ isActive: true });

      assert.strictEqual(banner.style.display, 'none', 'Dismissed update banner must not repeat for same versionCode');
      assert.strictEqual(h.getEl('modal-update-announcement').classList.contains('active'), false, 'Dismissed popup must not repeat for same versionCode');
      assert.strictEqual(app.state.notifications.filter(n => n.sourceId === 'app_update_280').length, 1);
      assert.strictEqual(scheduledLocalNotifs.length, 1);

      // When an even newer version (290) arrives, notify cleanly again
      const evenNewerManifest = {
        ...PROD_MANIFEST,
        latestVersion: '2.13.0',
        versionCode: 290,
        displayBuild: '29',
        buildLabel: 'Build 29',
        history: [{ ...PROD_MANIFEST.history[0], version: '2.13.0', versionName: '2.13.0', versionCode: 290, displayBuild: '29', buildLabel: 'Build 29' }, ...newerManifest.history]
      };
      global.fetch = async () => ({ ok: true, json: async () => evenNewerManifest });
      mgr.state.lastChecked = new Date(Date.now() - 30 * 60 * 1000);
      await h.appStateCallbacks[0]({ isActive: true });

      assert.strictEqual(banner.style.display, 'flex');
      assert.ok(h.getEl('inapp-update-banner-title').textContent.includes('v2.13.0'));
      assert.strictEqual(app.state.notifications.filter(n => n.sourceId === 'app_update_290').length, 1);

      // Clicking Open Update on the banner opens modal-version
      await h.getEl('btn-inapp-update-open').trigger('click');
      assert.strictEqual(h.getEl('modal-version').classList.contains('active'), true);

      // Clicking notification center update item also opens modal-version
      mgr.closeModal();
      const notifObj = app.state.notifications.find(n => n.sourceId === 'app_update_290');
      app.TasklyNotifications.handleItemClick(notifObj.id);
      assert.strictEqual(h.getEl('modal-version').classList.contains('active'), true);
    });

    test('never shows APK update notification banner on Web or iPhone PWA', () => {
      delete h.win.Capacitor;
      h.win.location.protocol = 'https:';
      h.win.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
      app.TasklyUpdateManager.state.installedVersionCode = 250;
      app.TasklyUpdateManager.state.latestVersionCode = 280;
      app.TasklyUpdateManager.renderInAppUpdateBanner();
      assert.strictEqual(h.getEl('inapp-update-banner').style.display, 'none');
    });
  });
});
