'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('node:assert');
const { performance } = require('node:perf_hooks');
const { describe, test, beforeEach, afterEach, after } = require('node:test');

const ROOT_DIR = path.join(__dirname, '..');
const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'taskly-smart-history-perf-'));
const TEST_STORE_FILE = path.join(TEST_TMP_DIR, 'smart_lists.json');

function createMockElement(id, tag = 'div') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  let _innerHTML = '';
  const el = {
    id,
    tagName: String(tag).toUpperCase(),
    type: '',
    value: '',
    checked: false,
    disabled: false,
    style: {},
    textContent: '',
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val || '');
      if (_innerHTML === '') el.children = [];
    },
    children: [],
    parentNode: null,
    className: '',
    classList: {
      add: (...cls) => cls.forEach(c => classes.add(c)),
      remove: (...cls) => cls.forEach(c => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        if (f === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (f) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(child) {
      if (child && child.__isFragment) {
        for (const c of child.children) {
          c.parentNode = this;
          this.children.push(c);
        }
        return child;
      }
      if (child) {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (!listeners[evt]) return;
      listeners[evt] = listeners[evt].filter(cb => cb !== fn);
    },
    async trigger(evt, payload = {}) {
      const eventObj = { target: payload.target || el, ...payload };
      const list = listeners[evt] || [];
      for (const fn of list) {
        await fn(eventObj);
      }
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return el;
}

function createDomHarness() {
  const elements = new Map();
  const storage = new Map();

  const getEl = (id, tag = 'div') => {
    if (!elements.has(id)) {
      elements.set(id, createMockElement(id, tag));
    }
    return elements.get(id);
  };

  const doc = {
    visibilityState: 'visible',
    body: createMockElement('body', 'body'),
    documentElement: createMockElement('html', 'html'),
    getElementById: (id) => getEl(id),
    querySelector: (sel) => {
      if (typeof sel === 'string' && sel.startsWith('#')) return getEl(sel.slice(1));
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(`el-${Math.random().toString(36).slice(2, 8)}`, tag),
    createDocumentFragment: () => ({ __isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const ls = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
    clear: () => { storage.clear(); }
  };

  const win = {
    location: {
      protocol: 'https:',
      origin: 'https://taskly-todo-app-4z1c.vercel.app',
      hostname: 'taskly-todo-app-4z1c.vercel.app',
      pathname: '/',
      search: '',
      hash: ''
    },
    history: { replaceState() {}, pushState() {} },
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  return { elements, storage, getEl, doc, ls, win };
}

function createFakeSupabase({ delayMs = 0, rows = [], failMode = null } = {}) {
  let queryCount = 0;
  let lastSelectCols = null;
  let reportRows = rows.map(r => ({ ...r }));

  return {
    getQueryCount: () => queryCount,
    getLastSelectCols: () => lastSelectCols,
    resetCounters: () => { queryCount = 0; lastSelectCols = null; },
    getRows: () => reportRows.map(r => ({ ...r })),
    setFailMode: (m) => { failMode = m; },
    from(table) {
      let op = 'select';
      let payload = null;
      let limitN = null;
      let filters = [];
      let orders = [];
      let isMaybeSingle = false;

      const builder = {
        select(cols) {
          if (op === 'select') lastSelectCols = cols || '*';
          return builder;
        },
        eq(col, val) { filters.push(r => r[col] === val); return builder; },
        in(col, vals) { const set = new Set(vals); filters.push(r => set.has(r[col])); return builder; },
        gte(col, val) { filters.push(r => r[col] >= val); return builder; },
        order(col, { ascending = true } = {}) { orders.push({ col, ascending }); return builder; },
        limit(n) { limitN = n; return builder; },
        maybeSingle() { isMaybeSingle = true; return builder; },
        single() { isMaybeSingle = true; return builder; },
        upsert(p) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; return builder; },
        insert(p) { op = 'insert'; payload = Array.isArray(p) ? p : [p]; return builder; },
        delete() { op = 'delete'; return builder; },
        async then(resolve) {
          queryCount++;
          if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
          if (failMode === 'network') {
            return Promise.reject(new TypeError('fetch failed: offline')).catch(err => resolve({ data: null, error: err }));
          }
          if (table === 'smart_routine_settings') {
            return resolve({ data: isMaybeSingle ? { user_id: 'u-perf', timezone: 'UTC', daily_summary_time: '22:00' } : [], error: null });
          }
          if (table === 'smart_routines') {
            return resolve({ data: [{ id: 'r-1', user_id: 'u-perf', title: 'Morning Walk', created_at: '2026-10-01T00:00:00Z' }], error: null });
          }
          if (table === 'smart_routine_completions') {
            return resolve({ data: [], error: null });
          }
          if (op === 'upsert' || op === 'insert') {
            const saved = [];
            for (const item of payload) {
              const idx = reportRows.findIndex(r => r.user_id === item.user_id && r.date === item.date);
              if (idx >= 0) {
                reportRows[idx] = { ...reportRows[idx], ...item };
                saved.push({ ...reportRows[idx] });
              } else {
                const row = { ...item };
                reportRows.push(row);
                saved.push({ ...row });
              }
            }
            return resolve({ data: isMaybeSingle ? saved[0] : saved, error: null });
          }
          if (op === 'delete') {
            reportRows = reportRows.filter(r => !filters.every(fn => fn(r)));
            return resolve({ data: [], error: null });
          }
          let out = reportRows.filter(r => filters.every(fn => fn(r))).map(r => ({ ...r }));
          for (let i = orders.length - 1; i >= 0; i--) {
            const { col, ascending } = orders[i];
            out.sort((a, b) => (a[col] < b[col] ? (ascending ? -1 : 1) : (a[col] > b[col] ? (ascending ? 1 : -1) : 0)));
          }
          if (typeof limitN === 'number') out = out.slice(0, limitN);
          return resolve({ data: isMaybeSingle ? (out[0] || null) : out, error: null });
        }
      };
      return builder;
    }
  };
}

function makeSampleReports(count = 14, userId = '11111111-1111-4111-8111-111111111111') {
  const client = [];
  const db = [];
  for (let i = 1; i <= count; i++) {
    const day = ((i - 1) % 28) + 1;
    const month = i <= 28 ? 10 : 11;
    const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const completed = ['Meditation', 'Reading'];
    const incomplete = ['Running'];
    client.push({
      id: `rep-${i}`,
      date,
      totalRoutines: 3,
      completedCount: 2,
      incompleteCount: 1,
      completionRate: 67,
      completedRoutines: completed,
      incompleteRoutines: incomplete,
      createdAt: `${date}T22:00:00.000Z`,
      updatedAt: `${date}T22:00:00.000Z`
    });
    db.push({
      id: `rep-${i}`,
      user_id: userId,
      date,
      total_routines: 3,
      completed_count: 2,
      incomplete_count: 1,
      completion_rate: 67,
      completed_routines: completed,
      incomplete_routines: incomplete,
      created_at: `${date}T22:00:00.000Z`,
      updated_at: `${date}T22:00:00.000Z`
    });
  }
  return { client, db };
}

describe('Smart List Summary & View History Performance and Regression Suite', () => {
  let prevDocument;
  let prevWindow;
  let prevLocalStorage;
  let prevFetch;
  let prevSmartDataFile;
  let h;
  let app;

  beforeEach(() => {
    prevDocument = global.document;
    prevWindow = global.window;
    prevLocalStorage = global.localStorage;
    prevFetch = global.fetch;
    prevSmartDataFile = process.env.SMART_LISTS_DATA_FILE;

    process.env.SMART_LISTS_DATA_FILE = TEST_STORE_FILE;
    h = createDomHarness();
    global.document = h.doc;
    global.window = h.win;
    global.localStorage = h.ls;
    global.fetch = async () => ({ ok: true, json: async () => [] });

    delete require.cache[require.resolve('../public/app.js')];
    app = require('../public/app.js');
    app.state.user = { id: '11111111-1111-4111-8111-111111111111', email: 'perf@taskly.app', isEmailVerified: true };
    app.state.userToken = 'jwt-perf';
    app.state.flow = 'main';
    app.SmartListsManager.clearLocalState();
  });

  afterEach(() => {
    global.document = prevDocument;
    global.window = prevWindow;
    global.localStorage = prevLocalStorage;
    global.fetch = prevFetch;
    if (prevSmartDataFile === undefined) delete process.env.SMART_LISTS_DATA_FILE;
    else process.env.SMART_LISTS_DATA_FILE = prevSmartDataFile;
  });

  after(() => {
    try { fs.rmSync(TEST_TMP_DIR, { recursive: true, force: true }); } catch (_) {}
  });

  test('1. Cached View History opens immediately without waiting for slow remote sync or reconcile', async () => {
    const { client, db } = makeSampleReports(14);
    h.ls.setItem('taskly_smart_reports', JSON.stringify(client));
    const sb = createFakeSupabase({ delayMs: 320, rows: db });
    app.setSupabaseClient(sb);

    global.fetch = async (url) => {
      if (String(url).includes('/reconcile')) {
        await new Promise(r => setTimeout(r, 320));
        return { ok: true, json: async () => ({ reconciledCount: 0, reports: [] }) };
      }
      return { ok: true, json: async () => [] };
    };

    const modal = h.getEl('modal-smart-history');
    const list = h.getEl('smart-history-list');
    const t0 = performance.now();
    const openPromise = app.SmartListsManager.openHistoryModal();
    const timeToVisibleMs = performance.now() - t0;

    // Immediately active & populated before any 320ms network call settles
    assert.strictEqual(modal.classList.contains('active'), true);
    assert.strictEqual(list.children.length, 10);
    assert.strictEqual(h.getEl('smart-history-sync-status').style.display, 'flex');
    assert.strictEqual(h.getEl('smart-history-skeleton').style.display, 'none');
    assert.ok(timeToVisibleMs < 35, `Expected near-instant modal open (< 35ms), took ${timeToVisibleMs.toFixed(2)}ms`);

    await openPromise;
    assert.strictEqual(h.getEl('smart-history-sync-status').style.display, 'none');
    assert.ok(!sb.getLastSelectCols().includes('routines_snapshot'), 'Summary fetch must project away heavy routines_snapshot JSONB');
  });

  test('2. Cold empty cache shows loading skeleton, waits gracefully on slow network, and aborts when closed early', async () => {
    const { db } = makeSampleReports(5);
    const sb = createFakeSupabase({ delayMs: 120, rows: db });
    app.setSupabaseClient(sb);

    let abortedCount = 0;
    global.fetch = async (_url, opts = {}) => {
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => { abortedCount++; });
      }
      await new Promise(r => setTimeout(r, 150));
      return { ok: true, json: async () => ({ reconciledCount: 0, reports: [] }) };
    };

    const modal = h.getEl('modal-smart-history');
    const pOpen = app.SmartListsManager.openHistoryModal();
    assert.strictEqual(modal.classList.contains('active'), true);
    assert.strictEqual(h.getEl('smart-history-skeleton').style.display, 'flex');

    // User immediately closes modal while slow network is in flight
    app.SmartListsManager.closeHistoryModal();
    assert.strictEqual(modal.classList.contains('active'), false);
    assert.strictEqual(abortedCount, 1, 'Pending reconcile fetch must abort cleanly on closeHistoryModal');

    await pOpen;
    assert.strictEqual(modal.classList.contains('active'), false, 'Stale completion must never reopen closed modal');
  });

  test('3. Repeated open/close and rapid Summary <-> View History navigation reuse cache with zero redundant DB calls or DOM churn', async () => {
    const { client, db } = makeSampleReports(10);
    h.ls.setItem('taskly_smart_reports', JSON.stringify(client));
    const sb = createFakeSupabase({ delayMs: 25, rows: db });
    app.setSupabaseClient(sb);

    let reconcileCalls = 0;
    global.fetch = async (url) => {
      if (String(url).includes('/reconcile')) {
        reconcileCalls++;
        return { ok: true, json: async () => ({ reconciledCount: 0, reports: [] }) };
      }
      return { ok: true, json: async () => [] };
    };

    // First open runs initial sync
    await app.SmartListsManager.openHistoryModal();
    const initialQueries = sb.getQueryCount();
    const initialReconcile = reconcileCalls;
    assert.strictEqual(initialQueries, 1);
    assert.strictEqual(initialReconcile, 1);

    const firstNodeRef = h.getEl('smart-history-list').children[0];

    // Repeated Summary <-> History hops inside freshness window
    const tNav0 = performance.now();
    for (let i = 0; i < 6; i++) {
      app.SmartListsManager.closeHistoryModal();
      await app.SmartListsManager.openSummaryModal('2026-10-09');
      app.SmartListsManager.closeSummaryModal();
      await app.SmartListsManager.openHistoryModal();
    }
    const navMs = performance.now() - tNav0;

    assert.strictEqual(sb.getQueryCount(), initialQueries, 'Reopening View History must reuse valid cached reports');
    assert.strictEqual(reconcileCalls, initialReconcile, 'Reopening View History must not repeat reconcile calls');
    assert.strictEqual(h.getEl('smart-history-list').children[0], firstNodeRef, 'Unchanged history signature must skip DOM reconstruction');
    assert.ok(navMs < 50, `6 rapid Summary<->History roundtrips should complete in < 50ms, took ${navMs.toFixed(2)}ms`);
  });

  test('4. Concurrent history requests deduplicate and SupabaseSmartListAdapter avoids N+1 reconcile queries', async () => {
    const { db } = makeSampleReports(10);
    const sb = createFakeSupabase({ delayMs: 40, rows: db });
    app.setSupabaseClient(sb);

    const results = await Promise.all([
      app.SmartListsManager.fetchReports(),
      app.SmartListsManager.fetchReports(),
      app.SmartListsManager.fetchReports()
    ]);

    assert.strictEqual(results[0].length, 10);
    assert.strictEqual(sb.getQueryCount(), 1, 'Concurrent fetchReports() must coalesce into a single DB query');

    // Adapter-level N+1 check across 15 missed days
    const { SupabaseSmartListAdapter } = require('../storage/supabaseSmartListAdapter');
    const adapterSb = createFakeSupabase({ delayMs: 5, rows: [] });
    const adapter = new SupabaseSmartListAdapter(adapterSb);
    const rec = await adapter.reconcileDailyReports('11111111-1111-4111-8111-111111111111', {
      now: new Date('2026-10-16T12:00:00Z'),
      startDate: '2026-10-01',
      endDate: '2026-10-15',
      timezone: 'UTC'
    });
    assert.strictEqual(rec.reconciledCount, 15);
    // 4 parallel initial reads + 1 batch upsert + 1 retention fetch + 1 retention delete = 7 queries (vs ~55 before)
    assert.ok(adapterSb.getQueryCount() <= 8, `Expected batched adapter reconcile <= 8 queries, got ${adapterSb.getQueryCount()}`);

    adapterSb.resetCounters();
    const top10 = await adapter.getReports('11111111-1111-4111-8111-111111111111');
    assert.strictEqual(top10.length, 10);
    assert.strictEqual(adapterSb.getQueryCount(), 1, 'Steady-state getReports() with <= 10 distinct rows must execute 1 bounded query');
  });

  test('5. Offline mode, Supabase unavailable, app restart, and subsequent sync preserve latest 10 unique dates cleanly', async () => {
    const sbDown = createFakeSupabase({ delayMs: 5, rows: [], failMode: 'network' });
    app.setSupabaseClient(sbDown);
    global.fetch = async () => { throw new Error('Network offline'); };

    // Generate 12 reports offline (including duplicate date) -> capped cleanly to latest 10
    for (let d = 1; d <= 12; d++) {
      await app.SmartListsManager.generateDailyReport(`2026-11-${String(d).padStart(2, '0')}`);
    }
    await app.SmartListsManager.generateDailyReport('2026-11-12', { force: true });

    await app.SmartListsManager.openHistoryModal();
    assert.strictEqual(h.getEl('smart-history-list').children.length, 10);
    assert.strictEqual(h.getEl('smart-history-list').children[0].getAttribute('data-report-date'), '2026-11-12');
    assert.strictEqual(h.getEl('smart-history-list').children[9].getAttribute('data-report-date'), '2026-11-03');

    // Restart app (reload module from localStorage) & verify persistence
    delete require.cache[require.resolve('../public/app.js')];
    const restarted = require('../public/app.js');
    restarted.state.user = { id: '11111111-1111-4111-8111-111111111111', email: 'perf@taskly.app' };
    restarted.SmartListsManager.loadFromStorage();
    assert.strictEqual(restarted.SmartListsManager.state.reports.length, 10);

    // Come back online with 1 newer remote report and verify two-way merge + background offline upload
    const onlineSb = createFakeSupabase({
      delayMs: 5,
      rows: [
        {
          id: 'rep-remote-13',
          user_id: '11111111-1111-4111-8111-111111111111',
          date: '2026-11-13',
          total_routines: 2,
          completed_count: 2,
          incomplete_count: 0,
          completion_rate: 100,
          completed_routines: ['A', 'B'],
          incomplete_routines: [],
          updated_at: '2026-11-13T22:00:00.000Z'
        }
      ]
    });
    restarted.setSupabaseClient(onlineSb);
    await restarted.SmartListsManager.fetchReports({ force: true });
    await new Promise(r => setTimeout(r, 25));

    assert.strictEqual(restarted.SmartListsManager.state.reports.length, 10);
    assert.strictEqual(restarted.SmartListsManager.state.reports[0].date, '2026-11-13');
    assert.strictEqual(restarted.SmartListsManager.state.reports[9].date, '2026-11-04');
    assert.ok(onlineSb.getRows().some(r => r.date === '2026-11-12'), 'Offline-generated retained report must sync remotely via saveReport');
  });

  test('6. End-to-end integrated flow (Summary -> View History -> Old Entry -> Back to Summary -> New Report -> Persistence -> Large/Malformed safety)', async () => {
    const { client, db } = makeSampleReports(10);
    // Inject malformed & oversized records alongside valid ones
    const dirtyCache = [
      null,
      { id: 'bad-date', date: 'invalid-date' },
      { id: 'dup-newer', date: '2026-10-10', completedRoutines: Array.from({ length: 50 }, (_, i) => `Habit ${i}`), incompleteRoutines: [], updatedAt: '2026-10-10T23:59:00.000Z' },
      ...client
    ];
    h.ls.setItem('taskly_smart_reports', JSON.stringify(dirtyCache));
    const sb = createFakeSupabase({ delayMs: 10, rows: db });
    app.setSupabaseClient(sb);
    global.fetch = async (url) => {
      if (String(url).includes('/reconcile')) {
        return { ok: true, json: async () => ({ reconciledCount: 0, reports: [] }) };
      }
      return { ok: true, json: async () => [] };
    };
    app.SmartListsManager.state.activeDate = '2026-10-11';
    app.SmartListsManager.state.routines = [{ id: 'r1', title: 'Focus Session', createdAt: '2026-10-01T00:00:00Z' }];

    app.setupEventListeners();

    // 1. Load & open Summary for Today
    app.SmartListsManager.loadFromStorage();
    await app.SmartListsManager.openSummaryModal();
    assert.strictEqual(h.getEl('modal-smart-summary').classList.contains('active'), true);

    // 2. Open View History via Summary button
    await h.getEl('btn-smart-open-history').trigger('click');
    assert.strictEqual(h.getEl('modal-smart-summary').classList.contains('active'), false);
    assert.strictEqual(h.getEl('modal-smart-history').classList.contains('active'), true);

    // Wait briefly for initial background sync settle
    if (app.SmartListsManager._historyRefreshPromise) {
      await app.SmartListsManager._historyRefreshPromise;
    }

    const list = h.getEl('smart-history-list');
    assert.strictEqual(list.children.length, 10);

    // 3. Select older entry (2026-10-08) via delegated View button click
    const olderRow = list.children.find(c => c.getAttribute('data-report-date') === '2026-10-08');
    const viewBtn = olderRow.children[1].children[0];
    await list.trigger('click', { target: viewBtn });
    assert.strictEqual(h.getEl('modal-smart-history').classList.contains('active'), false);
    assert.strictEqual(h.getEl('modal-smart-summary').classList.contains('active'), true);
    assert.strictEqual(app.SmartListsManager.state.activeReportDate, '2026-10-08');

    // 4. Navigate back to Summary (Today) & reopen View History
    await h.getEl('btn-smart-open-history').trigger('click');
    assert.strictEqual(h.getEl('modal-smart-history').classList.contains('active'), true);

    // 5. Create new report for 2026-10-12 & verify strictly latest 10 retained
    await app.SmartListsManager.generateDailyReport('2026-10-12');
    app.SmartListsManager.renderHistoryList();
    const datesAfterNew = h.getEl('smart-history-list').children.map(el => el.getAttribute('data-report-date'));
    assert.strictEqual(datesAfterNew.length, 10);
    assert.strictEqual(datesAfterNew[0], '2026-10-12');

    // 6. SmartListStore direct persistence check remains <= 10
    const SmartListStore = require('../storage/smartListStore');
    SmartListStore.__resetForTests();
    for (let i = 1; i <= 15; i++) {
      await SmartListStore.saveReport('store-perf-u', {
        date: `2026-09-${String(i).padStart(2, '0')}`,
        completedRoutines: ['Task 1'],
        incompleteRoutines: []
      });
    }
    const storeReports = await SmartListStore.getReports('store-perf-u');
    assert.strictEqual(storeReports.length, 10);
    assert.strictEqual(storeReports[0].date, '2026-09-15');
    assert.strictEqual(storeReports[9].date, '2026-09-06');
  });
});
