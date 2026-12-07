'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { describe, test, beforeEach, afterEach } = require('node:test');

const ROOT_DIR = path.join(__dirname, '..');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');

function createDomNode(id = '', tag = 'div') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const node = {
    id,
    tagName: String(tag).toUpperCase(),
    type: '',
    value: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    children: [],
    parentNode: null,
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    appendChild(child) {
      if (child) child.parentNode = this;
      this.children.push(child);
      return child;
    },
    addEventListener(evt, fn, opts = false) {
      if (!listeners[evt]) listeners[evt] = [];
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      listeners[evt].push({ fn, capture });
    },
    removeEventListener(evt, fn) {
      if (!listeners[evt]) return;
      listeners[evt] = listeners[evt].filter(entry => entry.fn !== fn);
    },
    getListenerCount(evt) {
      return (listeners[evt] || []).length;
    },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        if (!part) return false;
        const segments = part.split(/\s+/).filter(Boolean);
        const matchesSegment = (el, seg) => {
          const attrMatches = [...seg.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
          const base = seg.replace(/\[[^\]]+\]/g, '');
          const classTokens = base.split('.').filter(Boolean);
          for (const cls of classTokens) {
            if (!el.classList.contains(cls)) return false;
          }
          for (const m of attrMatches) {
            const val = el.getAttribute(m[1]);
            if (m[2] !== undefined) {
              if (val !== m[2]) return false;
            } else if (val === null) {
              return false;
            }
          }
          return classTokens.length > 0 || attrMatches.length > 0;
        };
        if (!matchesSegment(node, segments[segments.length - 1])) return false;
        let cur = node.parentNode;
        for (let i = segments.length - 2; i >= 0; i--) {
          while (cur && !matchesSegment(cur, segments[i])) {
            cur = cur.parentNode;
          }
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(selector) {
      const stack = [...this.children];
      while (stack.length) {
        const cur = stack.shift();
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        if (Array.isArray(cur.children)) stack.unshift(...cur.children);
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = (item) => {
        for (const child of item.children || []) {
          if (typeof child.matches === 'function' && child.matches(selector)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    async dispatchBubble(evt, target = this) {
      let stopped = false;
      let prevented = false;
      const eventObj = {
        type: evt,
        target,
        currentTarget: this,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
          this.propagationStopped = true;
        }
      };
      // Build path from root down to target
      const pathNodes = [];
      let p = target;
      while (p) {
        pathNodes.unshift(p);
        p = p.parentNode;
      }
      // Capture phase (root -> target)
      for (const cur of pathNodes) {
        eventObj.currentTarget = cur;
        for (const entry of listenersFor(cur, evt).filter(x => x.capture)) {
          await entry.fn(eventObj);
        }
        if (stopped) break;
      }
      // Bubble phase (target -> root) unless stopped during capture
      if (!stopped) {
        for (let i = pathNodes.length - 1; i >= 0; i--) {
          const cur = pathNodes[i];
          eventObj.currentTarget = cur;
          for (const entry of listenersFor(cur, evt).filter(x => !x.capture)) {
            await entry.fn(eventObj);
          }
          if (stopped) break;
        }
      }
      return { prevented, stopped, eventObj };
    }
  };
  node.__listeners = listeners;
  return node;
}

function listenersFor(node, evt) {
  return (node && node.__listeners && node.__listeners[evt]) || [];
}

/**
 * Build interactive Calendar DOM subtree from rendered HTML string so click delegation
 * and targeted in-place card updates operate against real child nodes.
 */
function hydrateCalendarCardDom(calListEl, html) {
  calListEl.children = [];
  const itemRe = /<div class="([^"]*cal-timeline-item[^"]*)" data-id="([^"]+)" data-task-id="([^"]+)"/g;
  let m;
  while ((m = itemRe.exec(html)) !== null) {
    const [, rowCls, idVal, taskIdVal] = m;
    const row = createDomNode('', 'div');
    rowCls.split(/\s+/).filter(Boolean).forEach(c => row.classList.add(c));
    row.setAttribute('data-id', idVal);
    row.setAttribute('data-task-id', taskIdVal);

    const dot = createDomNode('', 'div');
    dot.classList.add('timeline-marker-dot');
    if (row.classList.contains('completed')) dot.classList.add('checked');
    row.appendChild(dot);

    const card = createDomNode('', 'div');
    card.classList.add('timeline-card');
    const titleEl = createDomNode('', 'div');
    titleEl.classList.add('timeline-title');
    const subEl = createDomNode('', 'div');
    subEl.classList.add('timeline-sub');
    card.appendChild(titleEl);
    card.appendChild(subEl);

    const statusCol = createDomNode('', 'div');
    statusCol.classList.add('tl-status-col');
    const pctEl = createDomNode('', 'span');
    pctEl.classList.add('tl-percent');
    pctEl.textContent = row.classList.contains('completed') ? '100%' : '0%';

    const btn = createDomNode('', 'button');
    btn.classList.add('tl-check-round', 'timeline-status-btn');
    if (row.classList.contains('completed')) btn.classList.add('checked');
    btn.setAttribute('data-action', 'toggle-complete');
    btn.setAttribute('data-task-id', taskIdVal);
    btn.setAttribute('aria-pressed', row.classList.contains('completed') ? 'true' : 'false');
    btn.textContent = row.classList.contains('completed') ? '✓' : '';

    const editBtn = createDomNode('', 'button');
    editBtn.classList.add('btn-task-edit');
    editBtn.setAttribute('data-action', 'edit-task');
    editBtn.setAttribute('data-task-id', taskIdVal);

    statusCol.appendChild(pctEl);
    statusCol.appendChild(btn);
    statusCol.appendChild(editBtn);
    card.appendChild(statusCol);
    row.appendChild(card);
    calListEl.appendChild(row);
  }
}

function hydrateUndatedCardDom(undatedEl, html) {
  undatedEl.children = [];
  const itemRe = /<div class="([^"]*task-item[^"]*)" data-id="([^"]+)" data-task-id="([^"]+)"/g;
  let m;
  while ((m = itemRe.exec(html)) !== null) {
    const [, rowCls, idVal, taskIdVal] = m;
    const row = createDomNode('', 'div');
    rowCls.split(/\s+/).filter(Boolean).forEach(c => row.classList.add(c));
    row.setAttribute('data-id', idVal);
    row.setAttribute('data-task-id', taskIdVal);

    const btn = createDomNode('', 'button');
    btn.classList.add('custom-checkbox');
    if (row.classList.contains('completed')) btn.classList.add('checked');
    btn.setAttribute('data-action', 'toggle-complete');
    btn.setAttribute('data-task-id', taskIdVal);
    btn.setAttribute('aria-pressed', row.classList.contains('completed') ? 'true' : 'false');
    btn.textContent = row.classList.contains('completed') ? '✓' : '';

    const badge = createDomNode('', 'span');
    badge.classList.add('badge-pill');
    badge.textContent = row.classList.contains('completed') ? 'Done' : 'Medium';

    row.appendChild(btn);
    row.appendChild(badge);
    undatedEl.appendChild(row);
  }
}

function createHarness() {
  const elements = new Map();
  const storage = new Map();
  let offline = false;

  const getEl = (id, tag = 'div') => {
    if (!elements.has(id)) {
      elements.set(id, createDomNode(id, tag));
    }
    return elements.get(id);
  };

  // Wire innerHTML hooks for interactive Calendar DOM hydration
  const calListEl = getEl('calendar-task-list', 'div');
  let calHtmlVal = '';
  Object.defineProperty(calListEl, 'innerHTML', {
    get: () => calHtmlVal,
    set: (v) => {
      calHtmlVal = String(v || '');
      hydrateCalendarCardDom(calListEl, calHtmlVal);
    }
  });

  const undatedEl = getEl('calendar-undated-list', 'div');
  let undatedHtmlVal = '';
  Object.defineProperty(undatedEl, 'innerHTML', {
    get: () => undatedHtmlVal,
    set: (v) => {
      undatedHtmlVal = String(v || '');
      hydrateUndatedCardDom(undatedEl, undatedHtmlVal);
    }
  });

  const doc = {
    visibilityState: 'visible',
    body: createDomNode('body', 'body'),
    documentElement: createDomNode('html', 'html'),
    getElementById: (id) => getEl(id),
    querySelector: (sel) => (typeof sel === 'string' && sel.startsWith('#') ? getEl(sel.slice(1)) : null),
    querySelectorAll: () => [],
    createElement: (tag) => createDomNode(`dyn-${Math.random().toString(36).slice(2, 6)}`, tag),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const ls = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
    key: (i) => Array.from(storage.keys())[i] || null,
    get length() { return storage.size; }
  };

  const scheduledReminders = [];
  const cancelledReminders = [];
  const win = {
    location: { protocol: 'https:', origin: 'https://taskly-todo-app-4z1c.vercel.app', hostname: 'taskly-todo-app-4z1c.vercel.app', hash: '' },
    navigator: { get onLine() { return !offline; } },
    addEventListener: () => {},
    removeEventListener: () => {},
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        LocalNotifications: {
          checkPermissions: async () => ({ display: 'granted' }),
          requestPermissions: async () => ({ display: 'granted' }),
          schedule: async ({ notifications }) => { scheduledReminders.push(...notifications); },
          cancel: async ({ notifications }) => { cancelledReminders.push(...notifications); }
        },
        App: {
          getInfo: async () => ({ version: '2.12.0', build: 280 }),
          addListener: () => {}
        },
        ApkInstaller: {
          getAppInfo: async () => ({ versionName: '2.12.0', versionCode: 280 }),
          canRequestPackageInstalls: async () => ({ canInstall: true })
        }
      }
    }
  };

  return {
    getEl,
    doc,
    ls,
    win,
    storage,
    scheduledReminders,
    cancelledReminders,
    setOffline: (val) => { offline = Boolean(val); }
  };
}

describe('Calendar Task Completion Toggle — Reliability, Cross-Screen Sync & Regression Suite', () => {
  let prevWindow;
  let prevDocument;
  let prevLocalStorage;
  let prevFetch;
  let prevNavigator;
  let h;
  let app;

  const loadApp = (harness) => {
    global.window = harness.win;
    global.document = harness.doc;
    global.localStorage = harness.ls;
    try {
      Object.defineProperty(global, 'navigator', { value: harness.win.navigator, configurable: true, writable: true });
    } catch (_) {}
    delete require.cache[require.resolve('../public/app.js')];
    const mod = require('../public/app.js');
    harness.win.TasklyApp = mod;
    return mod;
  };

  beforeEach(() => {
    prevWindow = global.window;
    prevDocument = global.document;
    prevLocalStorage = global.localStorage;
    prevFetch = global.fetch;
    prevNavigator = global.navigator;

    h = createHarness();
    app = loadApp(h);
    app.state.userToken = 'jwt-cal-test';
    app.state.user = { id: 'u-cal-1', email: 'cal@taskly.app', name: 'Tester', isEmailVerified: true };
    app.state.activeTab = 'calendar';
    h.getEl('tab-calendar').classList.add('active');
    h.getEl('tab-home').classList.remove('active');
  });

  afterEach(() => {
    app.clearCompletionAnimations?.();
    global.window = prevWindow;
    global.document = prevDocument;
    global.localStorage = prevLocalStorage;
    global.fetch = prevFetch;
    if (prevNavigator !== undefined) {
      try {
        Object.defineProperty(global, 'navigator', { value: prevNavigator, configurable: true, writable: true });
      } catch (_) {}
    }
  });

  test('1. Completing a task from Calendar updates state, completedAt, card UI in-place without DOM replacement, metrics, and persists', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'cal-t1', title: 'Doctor Checkup', dueDate: today, time: '10:00', priority: 'High', category: 'Personal', completed: false, reminder: true, createdAt: '2026-12-01T08:00:00Z' },
      { id: 'cal-t2', title: 'Undated Note Task', dueDate: '', priority: 'Medium', category: 'Work', completed: false, createdAt: '2026-12-01T09:00:00Z' }
    ];

    const patchCalls = [];
    global.fetch = async (url, opts) => {
      patchCalls.push({ url: String(url), method: opts?.method, body: JSON.parse(opts?.body || '{}') });
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    app.setupEventListeners();
    app.renderCalendar();

    const calList = h.getEl('calendar-task-list');
    const cardBefore = calList.querySelector('.cal-timeline-item[data-task-id="cal-t1"]');
    const btnBefore = cardBefore.querySelector('.timeline-status-btn');
    assert.strictEqual(btnBefore.classList.contains('checked'), false);
    assert.strictEqual(h.getEl('cal-metric-tasks-count').textContent, '0 / 1');

    // Simulate real user click on Calendar timeline checkbox button
    let parentClicks = 0;
    cardBefore.addEventListener('click', () => { parentClicks++; });

    const { stopped, prevented } = await calList.dispatchBubble('click', btnBefore);
    assert.strictEqual(prevented, true);
    assert.strictEqual(stopped, true);
    assert.strictEqual(parentClicks, 0, 'Tapping checkbox must stopPropagation and never activate parent card handlers');

    // Wait microtasks for async PATCH completion
    await new Promise(r => setTimeout(r, 10));

    const task = app.state.todos.find(t => t.id === 'cal-t1');
    assert.strictEqual(task.completed, true);
    assert.ok(task.completedAt, 'completedAt must be recorded');
    assert.strictEqual(patchCalls.length, 1);
    assert.strictEqual(patchCalls[0].method, 'PATCH');
    assert.strictEqual(patchCalls[0].body.completed, true);
    assert.strictEqual(patchCalls[0].body.completedAt, task.completedAt);

    // Same card DOM node stays mounted and updated cleanly (no flicker/teardown)
    const cardAfter = calList.querySelector('.cal-timeline-item[data-task-id="cal-t1"]');
    assert.strictEqual(cardAfter, cardBefore, 'Calendar task row must update in place without detaching click target');
    assert.strictEqual(cardAfter.classList.contains('completed'), true);
    assert.strictEqual(btnBefore.classList.contains('checked'), true);
    assert.strictEqual(btnBefore.textContent, '✓');
    assert.strictEqual(btnBefore.getAttribute('aria-pressed'), 'true');
    assert.strictEqual(cardAfter.querySelector('.tl-percent').textContent, '100%');
    assert.strictEqual(h.getEl('cal-metric-tasks-count').textContent, '1 / 1');
    assert.ok(h.cancelledReminders.length >= 1, 'Task reminder cancelled upon completion');

    // Undated task checkbox on Calendar also works cleanly via delegation
    const undatedBtn = h.getEl('calendar-undated-list').querySelector('.custom-checkbox');
    await h.getEl('calendar-undated-list').dispatchBubble('click', undatedBtn);
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(app.state.todos.find(t => t.id === 'cal-t2').completed, true);
    assert.strictEqual(undatedBtn.classList.contains('checked'), true);
    assert.strictEqual(undatedBtn.textContent, '✓');
  });

  test('2. Marking a task incomplete from Calendar clears completed/completedAt, updates card UI & reschedules reminder', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    const futureTime = '23:59';
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'cal-uncheck', title: 'Review Budget', dueDate: today, time: futureTime, priority: 'High', category: 'Work', completed: true, completedAt: '2026-12-07T09:00:00Z', reminder: true, createdAt: '2026-12-01T08:00:00Z' }
    ];

    global.fetch = async (url, opts) => ({ ok: true, status: 200, json: async () => ({ id: 'cal-uncheck', ...JSON.parse(opts.body) }) });

    app.setupEventListeners();
    app.renderCalendar();

    const calList = h.getEl('calendar-task-list');
    const btn = calList.querySelector('.timeline-status-btn');
    assert.strictEqual(btn.classList.contains('checked'), true);

    await calList.dispatchBubble('click', btn);
    await new Promise(r => setTimeout(r, 10));

    const task = app.state.todos.find(t => t.id === 'cal-uncheck');
    assert.strictEqual(task.completed, false);
    assert.strictEqual(task.completedAt, null);
    assert.strictEqual(btn.classList.contains('checked'), false);
    assert.strictEqual(btn.textContent, '');
    assert.strictEqual(btn.getAttribute('aria-pressed'), 'false');
    assert.strictEqual(calList.querySelector('.tl-percent').textContent, '0%');
    assert.strictEqual(h.getEl('cal-metric-tasks-count').textContent, '0 / 1');
  });

  test('3. Rapidly tapping the Calendar checkbox coalesces concurrent in-flight taps and allows immediate sequential toggle-back', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'cal-rapid', title: 'Rapid Tap Task', dueDate: today, time: '14:00', priority: 'Medium', category: 'Work', completed: false, createdAt: '2026-12-01T08:00:00Z' }
    ];

    // Keep Home rendered in background tab to ensure Home's 240ms exit animation NEVER locks Calendar rapid toggles
    h.getEl('home-today-task-list').innerHTML = app.renderTaskItemHtml(app.state.todos[0]);

    let resolvePatch;
    let patchCount = 0;
    global.fetch = () => {
      patchCount++;
      return new Promise(resolve => {
        resolvePatch = () => resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      });
    };

    app.setupEventListeners();
    app.renderCalendar();

    const calList = h.getEl('calendar-task-list');
    const btn = calList.querySelector('.timeline-status-btn');

    // Concurrent triple-tap while first PATCH is still pending -> MUST execute only once
    const p1 = calList.dispatchBubble('click', btn);
    const p2 = calList.dispatchBubble('click', btn);
    const p3 = calList.dispatchBubble('click', btn);
    await new Promise(r => setTimeout(r, 5));

    assert.strictEqual(patchCount, 1, 'Concurrent rapid taps while request is in-flight must send exactly one PATCH');
    assert.strictEqual(app.state.todos[0].completed, true);
    assert.strictEqual(app._getAnimatingCompleteTaskIds().includes('cal-rapid'), false, 'Calendar toggle must not arm Home animation lock');

    resolvePatch();
    await Promise.all([p1, p2, p3]);
    await new Promise(r => setTimeout(r, 5));

    // Immediate next tap right after completion (no 240ms wait!) must toggle cleanly back to incomplete
    global.fetch = async () => {
      patchCount++;
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await calList.dispatchBubble('click', btn);
    await new Promise(r => setTimeout(r, 5));

    assert.strictEqual(patchCount, 2);
    assert.strictEqual(app.state.todos[0].completed, false);
    assert.strictEqual(app.state.todos[0].completedAt, null);
    assert.strictEqual(btn.classList.contains('checked'), false);
  });

  test('4, 5 & 6. Completing & reopening from Calendar immediately syncs Home, Progress analytics, and Todo Backup & History', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'sync-1', title: 'Daily Standup', dueDate: today, time: '09:30', priority: 'High', category: 'Work', completed: false, createdAt: '2026-12-01T08:00:00Z' },
      { id: 'sync-2', title: 'Write Docs', dueDate: today, time: '11:00', priority: 'Low', category: 'Project', completed: false, createdAt: '2026-12-01T09:00:00Z' }
    ];

    global.fetch = async (url, opts) => ({ ok: true, status: 200, json: async () => ({ id: 'sync-1', ...JSON.parse(opts?.body || '{}') }) });
    app.setupEventListeners();
    app.renderAll();

    assert.ok(h.getEl('home-today-task-list').innerHTML.includes('Daily Standup'), 'Home starts with incomplete task');
    assert.strictEqual(String(h.getEl('overview-completed-val').textContent), '0');
    assert.strictEqual(h.getEl('backup-count-completed').textContent, 0);

    // Complete from Calendar
    const calList = h.getEl('calendar-task-list');
    const btn1 = calList.querySelector('.cal-timeline-item[data-task-id="sync-1"] .timeline-status-btn');
    await calList.dispatchBubble('click', btn1);
    await new Promise(r => setTimeout(r, 5));

    // Home immediately removes completed task and updates stats/ring
    assert.ok(!h.getEl('home-today-task-list').innerHTML.includes('Daily Standup'), 'Completed task must disappear from Home active list');
    assert.strictEqual(h.getEl('stat-completed-count').textContent, 1);
    assert.strictEqual(h.getEl('stat-pending-count').textContent, 1);

    // Progress analytics immediately updates
    assert.strictEqual(h.getEl('analytics-percent').textContent, '50%');
    assert.strictEqual(String(h.getEl('overview-completed-val').textContent), '1');
    assert.strictEqual(String(h.getEl('overview-pending-val').textContent), '1');

    // Todo Backup & History immediately shows completed record + timestamp
    assert.strictEqual(h.getEl('backup-count-completed').textContent, 1);
    assert.ok(h.getEl('progress-backup-list').innerHTML.includes('Daily Standup'));
    assert.ok(h.getEl('progress-backup-list').innerHTML.includes('Completed:'));

    // Reopen from Calendar -> restores to Home and updates Progress + Backups back to 0 completed
    await calList.dispatchBubble('click', btn1);
    await new Promise(r => setTimeout(r, 5));

    assert.ok(h.getEl('home-today-task-list').innerHTML.includes('Daily Standup'), 'Reopened task returns to Home');
    assert.strictEqual(h.getEl('stat-completed-count').textContent, 0);
    assert.strictEqual(h.getEl('analytics-percent').textContent, '0%');
    assert.strictEqual(h.getEl('backup-count-completed').textContent, 0);
  });

  test('7 & 8. Persists across restart and supports offline completion + online reconnection sync without duplicates', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'off-1', title: 'Offline Task', dueDate: today, time: '16:00', priority: 'Medium', category: 'Work', completed: false, createdAt: '2026-12-01T08:00:00Z' }
    ];

    app.setupEventListeners();
    app.renderCalendar();

    // Go offline and toggle on Calendar
    h.setOffline(true);
    const calList = h.getEl('calendar-task-list');
    const btn = calList.querySelector('.timeline-status-btn');
    await calList.dispatchBubble('click', btn);
    await new Promise(r => setTimeout(r, 5));

    assert.strictEqual(app.state.todos[0].completed, true);
    const pendingOps = app.TasklyTodoBackups.readPendingOps('u-cal-1');
    const queuedOp = pendingOps.find(op => op && op.id === 'off-1');
    assert.ok(queuedOp && queuedOp.op === 'upsert', 'Offline completion queued for sync');
    assert.strictEqual(queuedOp.payload.completed, true);

    // Restart app from cold localStorage cache (offline) -> Calendar, Home, Progress & Backups stay synchronized
    const restarted = loadApp(h);
    restarted.state.userToken = 'jwt-cal-test';
    restarted.state.user = { id: 'u-cal-1', email: 'cal@taskly.app', name: 'Tester', isEmailVerified: true };
    restarted.state.activeTab = 'calendar';
    restarted.state.selectedDateStr = today;
    restarted.loadTodosFromLocalCache('u-cal-1');
    restarted.setupEventListeners();
    restarted.renderAll();

    assert.strictEqual(restarted.state.todos.length, 1, 'Zero duplicate tasks after restart');
    assert.strictEqual(restarted.state.todos[0].completed, true);
    assert.ok(h.getEl('calendar-task-list').querySelector('.timeline-status-btn').classList.contains('checked'));
    assert.ok(!h.getEl('home-today-task-list').innerHTML.includes('Offline Task'));
    assert.strictEqual(h.getEl('backup-count-completed').textContent, 1);

    // Reconnect online and reconcile pending queue
    h.setOffline(false);
    const flushedBodies = [];
    global.fetch = async (url, opts) => {
      if (String(url).includes('/api/todos/off-1') && (opts?.method === 'PUT' || opts?.method === 'PATCH')) {
        flushedBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: 'off-1', completed: true, completedAt: restarted.state.todos[0].completedAt }) };
      }
      return { ok: true, status: 200, json: async () => restarted.state.todos };
    };

    const flushRes = await restarted.TasklyTodoBackups.flushPendingOps('u-cal-1');
    assert.strictEqual(flushRes.flushed, 1);
    assert.strictEqual(flushRes.remaining, 0);
    assert.strictEqual(flushedBodies.length, 1);
    assert.strictEqual(flushedBodies[0].completed, true);
    assert.strictEqual(restarted.TasklyTodoBackups.readPendingOps('u-cal-1').length, 0);
  });

  test('9 & 10. Prevents duplicate delegated listeners across re-renders, preserves edit modal & card actions, and verifies CSS touch targets & themes', async () => {
    const today = app.SmartListsManager.getTodayYmd();
    app.state.selectedDateStr = today;
    app.state.todos = [
      { id: 'dup-1', title: 'Editable Task', description: 'Check slides', dueDate: today, time: '10:00', priority: 'High', category: 'Study', completed: false, createdAt: '2026-12-01T08:00:00Z' }
    ];

    let patchCalls = 0;
    global.fetch = async () => {
      patchCalls++;
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    // Call setupEventListeners + renderCalendar + renderHome repeatedly
    app.setupEventListeners();
    app.setupEventListeners();
    app.renderCalendar();
    app.renderCalendar();
    app.renderHome();
    app.renderHome();

    const calList = h.getEl('calendar-task-list');
    assert.strictEqual(calList.getListenerCount('click'), 1, 'Calendar list must bind exactly ONE delegated click listener');
    assert.strictEqual(h.getEl('calendar-undated-list').getListenerCount('click'), 1, 'Calendar undated list must bind exactly ONE delegated click listener');
    assert.strictEqual(h.getEl('home-today-task-list').getListenerCount('click'), 1, 'Home list must bind exactly ONE delegated click listener');

    // Click toggle button -> runs handler ONCE -> only 1 PATCH & 1 backup record
    const btn = calList.querySelector('.timeline-status-btn');
    await calList.dispatchBubble('click', btn);
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(patchCalls, 1);
    assert.strictEqual(app.TasklyTodoBackups.getAllBackupRecords().length, 1, 'Zero duplicate backup records created');

    // Edit Task action on the Calendar card still populates and opens Edit modal cleanly
    let editStopped = false;
    app.handleOpenEditTaskModal({ stopPropagation: () => { editStopped = true; } }, 'dup-1');
    assert.strictEqual(editStopped, true);
    assert.strictEqual(h.getEl('edit-task-id').value, 'dup-1');
    assert.strictEqual(h.getEl('edit-task-title').value, 'Editable Task');
    assert.strictEqual(h.getEl('modal-edit-task').classList.contains('active'), true);

    // Static HTML & CSS touch-target + dark/light theme checks
    const htmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    assert.ok(htmlSrc.includes('id="calendar-task-list"'));
    assert.match(STYLES_CSS, /\.tl-check-round\s*\{[^}]*touch-action:\s*manipulation/);
    assert.match(STYLES_CSS, /\.tl-check-round::after\s*\{[^}]*width:\s*44px;\s*height:\s*44px/);
    assert.match(STYLES_CSS, /\.custom-checkbox\s*\{[^}]*touch-action:\s*manipulation/);
    assert.match(STYLES_CSS, /\.custom-checkbox::after\s*\{[^}]*width:\s*44px;\s*height:\s*44px/);
    assert.ok(STYLES_CSS.includes('[data-theme="dark"] #tab-calendar .timeline-status-btn.checked'));
    assert.ok(STYLES_CSS.includes('[data-theme="light"] #tab-calendar .timeline-status-btn.checked'));
  });
});
