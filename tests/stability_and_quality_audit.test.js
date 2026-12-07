'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { describe, test, beforeEach, afterEach } = require('node:test');

const ROOT_DIR = path.join(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const SERVER_JS = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
const ADAPTER_JS = fs.readFileSync(path.join(ROOT_DIR, 'storage', 'supabaseSmartListAdapter.js'), 'utf8');
const UPDATER_JAVA = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkUpdaterValidator.java'),
  'utf8'
);

function createMockElement(id, tag = 'div') {
  const attrs = {};
  const classes = new Set();
  return {
    id,
    tagName: String(tag).toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    children: [],
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        if (f === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (f) classes.add(c);
        else classes.delete(c);
      }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    appendChild(child) {
      if (child) child.parentNode = this;
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function setupMockEnv() {
  const store = new Map();
  const elements = new Map();
  const getEl = (id, tag) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id, tag));
    return elements.get(id);
  };

  global.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => Array.from(store.keys())[i] || null,
    get length() { return store.size; }
  };
  global.sessionStorage = {
    _map: new Map(),
    getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
    setItem(k, v) { this._map.set(k, String(v)); },
    removeItem(k) { this._map.delete(k); }
  };
  global.document = {
    documentElement: { setAttribute() {}, removeAttribute() {} },
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => getEl(id),
    createElement: (tag) => createMockElement('dyn_' + Math.random().toString(36).slice(2), tag),
    querySelector: () => null,
    querySelectorAll: () => []
  };
  global.window = {
    location: { protocol: 'http:', hostname: 'localhost', port: '3000', origin: 'http://localhost:3000', href: 'http://localhost:3000/' },
    addEventListener() {},
    removeEventListener() {}
  };
  Object.defineProperty(global, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true
  });
  return { store, elements, getEl };
}

describe('Taskly Application-Wide Stability & Quality Audit Regression Suite', () => {
  let app;
  let env;

  beforeEach(() => {
    env = setupMockEnv();
    delete require.cache[require.resolve('../public/app.js')];
    app = require('../public/app.js');
    app.setSupabaseClient(null);
  });

  afterEach(() => {
    delete global.localStorage;
    delete global.sessionStorage;
    delete global.document;
    delete global.window;
    delete global.navigator;
    delete global.fetch;
  });

  test('1. sanitizeUrlForLog strips OAuth query and hash secrets', () => {
    assert.strictEqual(
      app.sanitizeUrlForLog('com.taskly.app://auth-callback?code=secret_pkce_code#access_token=topsecret&refresh_token=abc'),
      'com.taskly.app://auth-callback'
    );
    assert.strictEqual(
      app.sanitizeUrlForLog('https://taskly.example.com/auth/callback?code=123&state=xyz'),
      'https://taskly.example.com/auth/callback'
    );
  });

  test('2. parseTaskDeadline rejects invalid calendar rollovers while parsing valid ISO substrings', () => {
    assert.strictEqual(app.parseTaskDeadline('2026-02-31', '10:00 AM'), null);
    assert.strictEqual(app.parseTaskDeadline('2025-02-29', '10:00 AM'), null);
    const valid = app.parseTaskDeadline('2026-03-15T12:00:00.000Z', '06:30 PM');
    assert.ok(valid instanceof Date);
    assert.strictEqual(valid.getFullYear(), 2026);
    assert.strictEqual(valid.getMonth(), 2);
    assert.strictEqual(valid.getDate(), 15);
    assert.strictEqual(valid.getHours(), 18);
    assert.strictEqual(valid.getMinutes(), 30);
  });

  test('3. cancelTaskReminders timestamp guard preserves newer scheduled entries on race', async () => {
    app.state.user.id = 'user-rem-1';
    const baseNow = Date.now();
    let cancelResolve;
    const cancelGate = new Promise(resolve => { cancelResolve = resolve; });
    global.window.Capacitor = {
      Plugins: {
        LocalNotifications: {
          cancel: async () => { await cancelGate; }
        }
      }
    };

    app.TasklyNotifications.recordScheduled(101, 'task', 'task-1', 'Old', 'Old', new Date(baseNow + 60000).toISOString(), 'deadline_reached');
    const cancelPromise = app.TasklyNotifications.cancelTaskReminders('task-1');

    // Simulate a newer schedule arriving while async cancel is awaiting plugin response
    await new Promise(r => setTimeout(r, 10));
    app.TasklyNotifications.recordScheduled(202, 'task', 'task-1', 'New', 'New', new Date(baseNow + 120000).toISOString(), 'deadline_reached');
    cancelResolve();
    await cancelPromise;

    const reg = app.TasklyNotifications.getScheduledRegistry();
    assert.strictEqual(reg.some(r => r.id === 101), false, 'Old notification entry removed');
    assert.strictEqual(reg.some(r => r.id === 202), true, 'Newer notification entry preserved');
  });

  test('4. flushPendingOps serializes concurrent flushes and preserves ops queued mid-flush', async () => {
    app.state.user.id = 'user-flush-1';
    app.state.userToken = 'tok-flush-1';
    app.TasklyTodoBackups.enqueuePendingOp('t1', 'upsert', {
      id: 't1',
      title: 'Offline Task 1',
      completed: false,
      createdAt: '2026-12-07T10:00:00.000Z'
    }, 'user-flush-1', { isNew: true });

    let postCalls = 0;
    let releaseFirstFetch;
    const firstFetchGate = new Promise(r => { releaseFirstFetch = r; });

    global.fetch = async (url, opts) => {
      if (url.endsWith('/api/todos') && opts.method === 'POST') {
        postCalls++;
        if (postCalls === 1) await firstFetchGate;
        return { ok: true, status: 201, json: async () => ({ id: 't1', title: 'Offline Task 1' }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const p1 = app.TasklyTodoBackups.flushPendingOps('user-flush-1');
    const p2 = app.TasklyTodoBackups.flushPendingOps('user-flush-1');

    // Queue a second op while first flush is in flight
    await new Promise(r => setTimeout(r, 10));
    app.TasklyTodoBackups.enqueuePendingOp('t2', 'upsert', {
      id: 't2',
      title: 'Queued Mid-Flush',
      completed: false,
      createdAt: '2026-12-07T10:01:00.000Z'
    }, 'user-flush-1', { isNew: true });

    releaseFirstFetch();
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.strictEqual(postCalls, 1, 'Concurrent flush calls share one in-flight execution without duplicate POST');
    assert.strictEqual(r1.flushed, 1);
    assert.strictEqual(r2.flushed, 1);
    const remaining = app.TasklyTodoBackups.readPendingOps('user-flush-1');
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].id, 't2', 'Mid-flush queued op is preserved');
  });

  test('5. syncAuthSession account switch clears previous modal locks and user state', () => {
    app.state.user.id = 'user-A';
    app.state.userToken = 'tok-A';
    app.state.todos = [{ id: 'a1', title: 'A Task', completed: false }];
    env.getEl('modal-remove-task-confirm').classList.add('active');
    env.getEl('modal-edit-task').classList.add('active');
    app.TasklyTodoBackups._pendingRemoveTaskId = 'a1';

    app.syncAuthSession({
      access_token: 'tok-B',
      user: { id: 'user-B', email: 'b@example.com', email_confirmed_at: '2026-12-07T00:00:00Z' }
    });

    assert.strictEqual(app.state.user.id, 'user-B');
    assert.deepStrictEqual(app.state.todos, []);
    assert.strictEqual(env.getEl('modal-remove-task-confirm').classList.contains('active'), false);
    assert.strictEqual(env.getEl('modal-edit-task').classList.contains('active'), false);
    assert.strictEqual(app.TasklyTodoBackups._pendingRemoveTaskId, null);
  });

  test('6. SmartListsManager.renderRoutines preserves 4-state dailyStats counts and eligible denominator', () => {
    const sm = app.SmartListsManager;
    const today = sm.getTodayYmd();
    sm.state.activeDate = today;
    sm.state.routines = [
      { id: 'r1', title: 'Done One' },
      { id: 'r2', title: 'Pending One' },
      { id: 'r3', title: 'Postponed One' },
      { id: 'r4', title: 'Cancelled One' }
    ];
    sm.state.completions = {
      [`r1_${today}`]: { status: 'completed', completed: true },
      [`r2_${today}`]: { status: 'pending', completed: false },
      [`r3_${today}`]: { status: 'postponed', completed: false, postponedToDate: sm.getNextDayYmd(today) },
      [`r4_${today}`]: { status: 'cancelled', completed: false, cancellationReason: 'Sick' }
    };

    sm.renderRoutines();

    assert.strictEqual(sm.state.dailyStats.totalCount, 4);
    assert.strictEqual(sm.state.dailyStats.completedCount, 1);
    assert.strictEqual(sm.state.dailyStats.pendingCount, 1);
    assert.strictEqual(sm.state.dailyStats.postponedCount, 1);
    assert.strictEqual(sm.state.dailyStats.cancelledCount, 1);
    assert.strictEqual(sm.state.dailyStats.eligibleCount, 3);
    assert.strictEqual(sm.state.dailyStats.completionRate, 33);
  });

  test('7. SmartListsManager.saveSettings preserves streakResetAt and generateDailyReport excludes cancelled from denominator', async () => {
    const sm = app.SmartListsManager;
    const today = sm.getTodayYmd();
    sm.state.activeDate = today;
    sm.state.settings = {
      dailySummaryEnabled: true,
      dailySummaryTime: '22:00',
      timezone: 'UTC',
      streakResetAt: '2026-12-06T09:00:00.000Z'
    };

    await sm.saveSettings({ dailySummaryEnabled: false, dailySummaryTime: '21:30' });
    assert.strictEqual(sm.state.settings.streakResetAt, '2026-12-06T09:00:00.000Z', 'streakResetAt preserved');
    assert.strictEqual(sm.state.settings.dailySummaryEnabled, false);
    assert.strictEqual(sm.state.settings.dailySummaryTime, '21:30');

    sm.state.routines = [
      { id: 'r1', title: 'Done' },
      { id: 'r2', title: 'Cancelled' },
      { id: 'r3', title: 'Removed' }
    ];
    sm.state.completions = {
      [`r1_${today}`]: { status: 'completed', completed: true },
      [`r2_${today}`]: { status: 'cancelled', completed: false, cancellationReason: 'Travel' },
      [`r3_${today}`]: { status: 'removed', removed: true, completed: false }
    };

    const rep = await sm.generateDailyReport(today, { persistAsync: true, force: true });
    assert.strictEqual(rep.totalRoutines, 2, 'Removed routine excluded from report total');
    assert.strictEqual(rep.eligibleCount, 1, 'Eligible count tracks non-cancelled routines');
    assert.strictEqual(rep.completedCount, 1);
    assert.strictEqual(rep.incompleteCount, 1);
    assert.strictEqual(rep.cancelledCount, 1);
    assert.strictEqual(rep.completionRate, 50);
  });

  test('8. TasklyUpdateManager keeps Update/Retry button visible on download/install error and orders init detection first', () => {
    global.window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
    const mgr = app.TasklyUpdateManager;
    mgr.state.deploymentEnvironment = 'native_android';
    mgr.state.isNative = true;
    mgr.state.manifest = { latestVersion: '2.13.0', versionCode: 290 };
    mgr.state.updateStatus = 'error';
    mgr.state.lastUpdateErrorCategory = 'download';
    mgr.state.errorMessage = 'Download interrupted';

    mgr.renderUI();
    const btnUpdate = env.getEl('btn-update-now');
    const titleErr = env.getEl('version-error-title');
    assert.strictEqual(btnUpdate.style.display, 'inline-flex', 'Retry Update remains visible after download error');
    assert.strictEqual(titleErr.textContent, 'Update installation failed');

    const initMatch = APP_JS.match(/async init\(options = \{\}\) \{[\s\S]*?await this\.detectInstalledVersion\(\);[\s\S]*?await this\.loadInitialManifest\(\);/);
    assert.ok(initMatch, 'TasklyUpdateManager.init awaits detectInstalledVersion before loadInitialManifest');
  });

  test('9. CSS, HTML, Server API validation & Android updater cancellation hardening checks', () => {
    assert.ok(STYLES_CSS.includes('#home-quick-capture,\n  #home-quickcapture-card') || STYLES_CSS.includes('#home-quick-capture,'), 'Home quick capture ID covered in responsive grid');
    assert.ok(STYLES_CSS.includes('.btn-routine-status-pill.status-completed'), 'Routine status pills match JS classes');
    assert.ok(STYLES_CSS.includes('.next-day-routine-left'), 'Next-day card layout classes styled');
    assert.ok(STYLES_CSS.includes('[data-theme="dark"] .heatmap-label'), 'Heatmap label dark theme override present');
    assert.ok(STYLES_CSS.includes('[data-theme="dark"] .btn-notif-cream'), 'Notif cream button dark theme override present');
    assert.ok(INDEX_HTML.includes('minmax(0, 1fr) minmax(0, 1fr)'), 'Quick Note edit modal date/time grid prevents overflow');

    assert.ok(SERVER_JS.includes("error: 'completedAt must be a valid ISO timestamp'"), 'Server validates completedAt ISO timestamps');
    assert.ok(SERVER_JS.includes("error: 'refDate must be in YYYY-MM-DD format'"), 'Server validates analytics refDate');
    assert.ok(SERVER_JS.includes("error: 'Valid YYYY-MM-DD date is required'"), 'Server validates report/occurrence dates');
    assert.ok(ADAPTER_JS.includes("comp.status === 'removed'"), 'Supabase report reconciliation skips removed occurrences');
    assert.ok(UPDATER_JAVA.includes('cancellationCheck.isCancelled()') && UPDATER_JAVA.includes('return new DownloadResult(targetApkFile, urlString, 0, null, 0, 0, null, 0, attempt, true);'), 'Android updater checks cancellation in retry catch block');
  });

  test('10. Complete 9-step task & routine lifecycle, offline create->toggle ordering, restore, and permanent delete non-resurrection', async () => {
    const serverTodos = new Map();
    const serverTombstones = new Set();
    const requestLog = [];

    app.state.user.id = 'user-lifecycle-1';
    app.state.userToken = 'tok-lifecycle-1';
    app.state.todos = [];
    app.state.todosLoaded = true;

    global.fetch = async (url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      requestLog.push(`${method} ${url}`);
      if (url.endsWith('/api/todos/tombstones')) {
        return { ok: true, status: 200, json: async () => Array.from(serverTombstones) };
      }
      if (url.endsWith('/api/todos') && method === 'POST') {
        const body = JSON.parse(opts.body);
        if (serverTombstones.has(body.id)) return { ok: false, status: 410, json: async () => ({ code: 'TODO_DELETED' }) };
        const saved = Object.assign({ createdAt: new Date().toISOString() }, body);
        serverTodos.set(saved.id, saved);
        return { ok: true, status: 201, json: async () => saved };
      }
      if (url.endsWith('/api/todos') && method === 'GET') {
        return { ok: true, status: 200, json: async () => Array.from(serverTodos.values()) };
      }
      if (url.includes('/api/todos/') && method === 'PATCH') {
        const tid = decodeURIComponent(url.split('/api/todos/')[1].split('?')[0]);
        if (serverTombstones.has(tid)) return { ok: false, status: 410, json: async () => ({ code: 'TODO_DELETED' }) };
        if (!serverTodos.has(tid)) return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
        const patch = JSON.parse(opts.body);
        const updated = Object.assign({}, serverTodos.get(tid), patch);
        serverTodos.set(tid, updated);
        return { ok: true, status: 200, json: async () => updated };
      }
      if (url.includes('/api/todos/') && method === 'DELETE') {
        const tid = decodeURIComponent(url.split('/api/todos/')[1].split('?')[0]);
        serverTodos.delete(tid);
        serverTombstones.add(tid);
        return { ok: true, status: 200, json: async () => ({ deleted: true }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    // Step 1: Create offline task -> reconnect -> immediate toggle must POST before PATCH
    const taskId = 'life-task-1001';
    const createdOffline = {
      id: taskId,
      title: 'Initial Task',
      description: '',
      dueDate: '2026-12-08',
      priority: 'Low',
      category: 'Work',
      reminder: false,
      completed: false,
      completedAt: null,
      createdAt: '2026-12-07T10:00:00.000Z'
    };
    app.state.todos.push(createdOffline);
    app.TasklyTodoBackups.enqueuePendingOp(taskId, 'upsert', createdOffline, 'user-lifecycle-1', { isNew: true });

    // Come online and immediately complete task (Step 4) -> must flush POST then PATCH!
    await app.handleToggleComplete(taskId);
    assert.strictEqual(app.state.todos.length, 1);
    assert.strictEqual(app.state.todos[0].completed, true);
    assert.ok(app.state.todos[0].completedAt);
    assert.strictEqual(serverTodos.get(taskId)?.title, 'Initial Task');
    const postIdx = requestLog.findIndex(r => r.startsWith('POST '));
    const patchIdx = requestLog.findIndex(r => r.startsWith('PATCH '));
    assert.ok(postIdx !== -1 && patchIdx > postIdx, 'POST created row before PATCH ran');

    // Step 2 & 3: Edit task title, dueDate, and priority
    const edited = await app.updateTask(taskId, { title: 'Edited Task', dueDate: '2026-12-10', priority: 'High' });
    assert.strictEqual(edited.title, 'Edited Task');
    assert.strictEqual(edited.dueDate, '2026-12-10');
    assert.strictEqual(edited.priority, 'High');

    // Step 5: Reopen task
    await app.handleToggleComplete(taskId);
    assert.strictEqual(app.state.todos[0].completed, false);
    assert.strictEqual(app.state.todos[0].completedAt, null);

    // Complete again, then Step 8: Restore via restoreIndividualTask (zero duplicate IDs)
    await app.handleToggleComplete(taskId);
    assert.strictEqual(app.state.todos[0].completed, true);
    await app.restoreIndividualTask(taskId);
    assert.strictEqual(app.state.todos.filter(t => t.id === taskId).length, 1, 'No duplicate IDs after restore');
    assert.strictEqual(app.state.todos[0].completed, false);
    assert.strictEqual(app.state.todos[0].completedAt, null);

    // Step 9: Permanent delete -> must remove locally, add tombstone, and stay deleted across fetchTodos
    await app.permanentlyDeleteTodoRecord(taskId, { notify: false });
    assert.strictEqual(app.state.todos.length, 0);
    assert.strictEqual(app.TasklyTodoBackups.isTombstoned(taskId, 'user-lifecycle-1'), true);
    await app.fetchTodos();
    assert.strictEqual(app.state.todos.length, 0, 'Permanently deleted task does not resurrect on fetchTodos');

    // Step 6 & 7: Smart Lists postpone & cancel lifecycle
    const sm = app.SmartListsManager;
    const today = sm.getTodayYmd();
    const tomorrow = sm.getNextDayYmd(today);
    sm.state.activeDate = today;
    sm.state.routines = [{ id: 'r-life-1', title: 'Read Paper' }];
    sm.state.completions = {};
    await sm.setRoutineStatus('r-life-1', today, 'postponed', { postponedToDate: tomorrow });
    assert.strictEqual(sm.getCompletion('r-life-1', today).status, 'postponed');
    assert.strictEqual(sm.getCompletion('r-life-1', tomorrow).carriedForward, true);
    await sm.setRoutineStatus('r-life-1', today, 'cancelled', { cancellationReason: 'Skipped' });
    assert.strictEqual(sm.getCompletion('r-life-1', today).status, 'cancelled');
    assert.strictEqual(sm.state.dailyStats.eligibleCount, 0);
  });
});
