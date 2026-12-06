/**
 * Taskly — Integrated Modifications Regression & Integration Suite
 *
 * Covers Section E Requirements (All 16 Scenarios):
 * 1.  Calendar opens in Month View by default and switches cleanly between Month View and Week Strip.
 * 2.  Pet Theme automatically uses Cat Meow (taskly_meow.wav, taskly-reminders-v3).
 * 3.  Every non-Pet theme (light, day, dark, pastel) automatically uses Calm Melody (taskly_melody.wav, taskly-sound-melody).
 * 4.  Switching themes at runtime updates notification sound immediately, reschedules alerts cleanly, and prevents overlapping audio.
 * 5.  Notification Settings UI has no manual sound selector and displays read-only theme sound info.
 * 6.  Creating a todo displays it on Home and automatically creates its backup record in Progress.
 * 7.  Editing a todo updates both Home and its corresponding Progress backup without creating duplicates.
 * 8.  Completing a todo smoothly transitions/removes it from Home, retains completed backup with completedAt in Progress, and keeps stats consistent.
 * 9.  Overdue todos remain visible on Home and show overdue status in Progress.
 * 10. Deleting a todo manually from Home removes it from Home and permanently deletes its Progress backup.
 * 11. Deleting a backup manually from Progress permanently deletes the todo/backup and tombstone prevents resurrection across sync.
 * 12. Creating, completing, deleting todos & backups persist accurately across app restarts (localStorage cache + FileStorageAdapter).
 * 13. Offline queued mutations + remote sync updates sync accurately without duplicate records.
 * 14. Smooth Home completion animation guards: rapid duplicate clicks blocked, prefers-reduced-motion removes immediately, animation error never loses persisted data.
 * 15. Existing Build 27 fixes remain intact (update checker timeout/fallback/strict validation, calendar navigation, cold-launch -> Home navigation) & Build 27 metadata preserved.
 * 16. Local SQL migration scripts/011_todo_backup_completed_at.sql is idempotent and ready without modifying production DB.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT_DIR = path.resolve(__dirname, '..');
const APP_JS_PATH = path.join(ROOT_DIR, 'public', 'app.js');
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'public', 'index.html');
const STYLES_CSS_PATH = path.join(ROOT_DIR, 'public', 'styles.css');
const MIGRATION_011_PATH = path.join(ROOT_DIR, 'scripts', '011_todo_backup_completed_at.sql');
const BUILD_GRADLE_PATH = path.join(ROOT_DIR, 'android', 'app', 'build.gradle');
const CAP_CONFIG_PATH = path.join(ROOT_DIR, 'capacitor.config.json');

const INDEX_HTML = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
const STYLES_CSS = fs.readFileSync(STYLES_CSS_PATH, 'utf8');

function toYmdLocal(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function createHarness({ reducedMotion = false } = {}) {
  const localMap = new Map();
  const sessionMap = new Map();
  const elements = new Map();
  let documentHtml = '';
  let rootThemeAttr = 'light';

  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (...cls) => cls.forEach(c => set.add(c)),
      remove: (...cls) => cls.forEach(c => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === true) { set.add(c); return true; }
        if (force === false) { set.delete(c); return false; }
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c);
        return true;
      },
      toArray: () => Array.from(set)
    };
  };

  const makeEl = (id) => {
    const listeners = {};
    const attrs = { id };
    const el = {
      id,
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      innerHTML: '',
      dataset: {},
      style: {},
      offsetWidth: 320,
      classList: makeClassList(),
      addEventListener: (ev, fn) => {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      trigger: (ev, eventObj = {}) => {
        for (const fn of (listeners[ev] || [])) fn(eventObj);
      },
      getAttribute: (k) => attrs[k] || null,
      setAttribute: (k, v) => {
        attrs[k] = String(v);
        if (k === 'data-theme') rootThemeAttr = String(v);
      },
      removeAttribute: (k) => delete attrs[k],
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      appendChild: () => {},
      focus: () => {},
      select: () => {}
    };
    return el;
  };

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const trackedIds = [
    'home-today-task-list',
    'home-filter-pills',
    'tasks-active-badge',
    'stat-total-count',
    'stat-completed-count',
    'stat-pending-count',
    'stat-efficiency-count',
    'pill-count-all',
    'pill-count-today',
    'pill-count-pending',
    'pill-count-completed',
    'home-progress-percent',
    'home-progress-task-count',
    'home-progress-ring-fill',
    'home-progress-filter',
    'calendar-days-container',
    'calendar-weekdays',
    'btn-cal-view-label',
    'btn-toggle-month-view',
    'cal-month-display',
    'calendar-task-list',
    'progress-backup-list',
    'backup-total-count-pill',
    'backup-count-all',
    'backup-count-active',
    'backup-count-in-progress',
    'backup-count-overdue',
    'backup-count-completed',
    'progress-backup-filters',
    'add-task-form',
    'add-title',
    'add-desc',
    'add-due-date',
    'add-time',
    'add-task-priority',
    'add-task-category',
    'add-reminder',
    'notif-auto-sound-theme-label',
    'notif-auto-sound-name',
    'modal-notification-settings',
    'profile-notifications-badge',
    'current-theme-label',
    'meta-theme-color',
    'btn-toggle-theme',
    'toggle-master-notifications',
    'toggle-notification-sound',
    'overall-score-percent',
    'progress-donut-tasks',
    'progress-donut-completed',
    'progress-donut-efficiency'
  ];
  trackedIds.forEach(id => getEl(id));

  const taskCardElements = new Map();
  getEl('home-today-task-list').querySelector = (selector) => {
    const m = String(selector).match(/\.task-item\[data-(?:task-)?id="([^"]+)"\]/);
    if (m) return taskCardElements.get(m[1]) || null;
    return null;
  };

  global.localStorage = {
    getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
    clear: () => localMap.clear()
  };

  global.sessionStorage = {
    getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
    setItem: (k, v) => sessionMap.set(k, String(v)),
    removeItem: (k) => sessionMap.delete(k),
    clear: () => sessionMap.clear()
  };

  global.document = {
    body: {
      style: {},
      classList: makeClassList(),
      setAttribute: (k, v) => { if (k === 'data-theme') rootThemeAttr = String(v); },
      getAttribute: () => rootThemeAttr
    },
    documentElement: {
      style: {},
      setAttribute: (k, v) => { if (k === 'data-theme') rootThemeAttr = String(v); },
      getAttribute: () => rootThemeAttr
    },
    getElementById: (id) => getEl(id),
    querySelector: (selector) => {
      const m = String(selector).match(/\.task-item\[data-id="([^"]+)"\]/);
      if (m) return taskCardElements.get(m[1]) || null;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: (tag) => makeEl(`created-${tag}-${Math.random()}`)
  };

  global.window = {
    location: { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/' },
    matchMedia: (q) => ({
      matches: reducedMotion && String(q).includes('prefers-reduced-motion'),
      addEventListener: () => {},
      removeEventListener: () => {}
    }),
    addEventListener: () => {},
    scrollTo: () => {},
    navigator: { onLine: true },
    Capacitor: null
  };
  global.location = global.window.location;

  global.navigator = { onLine: true };
  global.alert = () => {};

  delete require.cache[require.resolve(APP_JS_PATH)];
  const app = require(APP_JS_PATH);

  return {
    app,
    getEl,
    taskCardElements,
    localMap,
    sessionMap,
    setReducedMotion: (val) => { reducedMotion = val; },
    setOffline: (offline) => {
      global.navigator.onLine = !offline;
      global.window.navigator.onLine = !offline;
    },
    registerTaskCard: (id) => {
      const card = makeEl(`task-card-${id}`);
      card.dataset.id = String(id);
      taskCardElements.set(String(id), card);
      return card;
    }
  };
}

describe('Taskly Integrated Modifications — Full Regression & Integration Suite', () => {
  let h;
  let origFetch;

  beforeEach(() => {
    origFetch = global.fetch;
    h = createHarness();
    h.app.state.user = { id: 'user-reg-1', name: 'Vimal', email: 'vimal@taskly.app' };
    h.app.state.userToken = 'tok-reg-123';
    h.app.state.isPreviewSession = false;
  });

  afterEach(() => {
    if (h?.app?.clearCompletionAnimations) {
      h.app.clearCompletionAnimations();
    }
    if (h?.app?.TasklyNotifications?.stopActiveAudio) {
      h.app.TasklyNotifications.stopActiveAudio();
    }
    global.fetch = origFetch;
  });

  test('1. Calendar defaults to Month View and switches cleanly between Month View and Week Strip', () => {
    const { app, getEl } = h;
    assert.strictEqual(app.state.calendarViewMode, 'month');
    assert.match(INDEX_HTML, /id="calendar-weekdays"[^>]*style="display:\s*grid;"/);
    assert.match(INDEX_HTML, /id="btn-cal-view-label">Week Strip</);

    app.setupEventListeners();
    app.selectCalendarDate('2026-12-18');
    app.renderCalendar();

    const container = getEl('calendar-days-container');
    assert.ok((container.innerHTML.match(/class="cal-day-cell /g) || []).length >= 28);
    assert.strictEqual(getEl('calendar-weekdays').style.display, 'grid');
    assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Week Strip');

    // Toggle to Week Strip
    getEl('btn-toggle-month-view').trigger('click');
    assert.strictEqual(app.state.calendarViewMode, 'strip');
    assert.strictEqual(app.state.selectedDateStr, '2026-12-18');
    assert.strictEqual(getEl('calendar-weekdays').style.display, 'none');
    assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Month View');
    assert.strictEqual((container.innerHTML.match(/class="cal-strip-day /g) || []).length, 7);

    // Toggle back to Month View
    getEl('btn-toggle-month-view').trigger('click');
    assert.strictEqual(app.state.calendarViewMode, 'month');
    assert.strictEqual(app.state.selectedDateStr, '2026-12-18');
    assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Week Strip');
  });

  test('2 & 3. Pet Theme uses Cat Meow; all non-Pet themes use Calm Melody automatically', async () => {
    const { app } = h;
    const scheduled = [];
    const origPlugin = app.TasklyNotifications.getPlugin;
    app.TasklyNotifications.getPlugin = () => ({
      schedule: async ({ notifications }) => { scheduled.push(...notifications); },
      cancel: async () => {}
    });

    try {
      // Pet theme -> Cat Meow
      app.applyTheme('pet');
      let cfg = app.TasklyNotifications.getActiveChannelConfig();
      assert.strictEqual(cfg.sound, 'taskly_meow.wav');
      assert.strictEqual(cfg.channelId, 'taskly-reminders-v3');
      await app.TasklyNotifications.notifyImmediate({ title: 'Pet', description: 'Meow', type: 'task_created' });
      assert.strictEqual(scheduled[scheduled.length - 1].sound, 'taskly_meow.wav');
      assert.strictEqual(scheduled[scheduled.length - 1].channelId, 'taskly-reminders-v3');

      // Every non-Pet theme -> Calm Melody
      for (const nonPetTheme of ['light', 'day', 'dark', 'pastel']) {
        app.applyTheme(nonPetTheme);
        cfg = app.TasklyNotifications.getActiveChannelConfig();
        assert.strictEqual(cfg.sound, 'taskly_melody.wav', `${nonPetTheme} must resolve taskly_melody.wav`);
        assert.strictEqual(cfg.channelId, 'taskly-sound-melody', `${nonPetTheme} must resolve taskly-sound-melody`);
        await app.TasklyNotifications.notifyImmediate({ title: nonPetTheme, description: 'Melody', type: 'task_created' });
        assert.strictEqual(scheduled[scheduled.length - 1].sound, 'taskly_melody.wav');
        assert.strictEqual(scheduled[scheduled.length - 1].channelId, 'taskly-sound-melody');
      }
    } finally {
      app.TasklyNotifications.getPlugin = origPlugin;
    }
  });

  test('4. Runtime theme change stops overlapping audio, clears stale sound pref, and reschedules pending alerts', async () => {
    const { app, getEl } = h;
    const scheduled = [];
    const cancelled = [];
    const futureDate = new Date(Date.now() + 3 * 3600 * 1000);
    const ymd = toYmdLocal(futureDate);
    const hh = String(futureDate.getHours()).padStart(2, '0');
    const mm = String(futureDate.getMinutes()).padStart(2, '0');

    app.state.todos = [{
      id: 'resched-task-1',
      title: 'Reschedule Theme Sound',
      dueDate: ymd,
      time: `${hh}:${mm}`,
      reminder: true,
      completed: false
    }];

    localStorage.setItem(app.TasklyNotifications.STORAGE_KEY_SELECTED_SOUND, 'water_drop');
    let pausedCount = 0;
    app.TasklyNotifications._activeAudio = { currentTime: 2, pause: () => { pausedCount += 1; } };

    const origPlugin = app.TasklyNotifications.getPlugin;
    app.TasklyNotifications.getPlugin = () => ({
      schedule: async ({ notifications }) => { scheduled.push(...notifications); },
      cancel: async ({ notifications }) => { cancelled.push(...notifications); }
    });

    try {
      app.applyTheme('pet');
      await new Promise(r => setTimeout(r, 15));

      assert.strictEqual(pausedCount, 1, 'Previous playing sound must stop cleanly without overlap');
      assert.strictEqual(localStorage.getItem(app.TasklyNotifications.STORAGE_KEY_SELECTED_SOUND), null);
      assert.ok(scheduled.length > 0 && scheduled.every(n => n.sound === 'taskly_meow.wav' && n.channelId === 'taskly-reminders-v3'));
      assert.strictEqual(getEl('notif-auto-sound-name').textContent, 'Cat Meow');

      // Now switch to dark at runtime -> cancels old schedule & reschedules Calm Melody
      scheduled.length = 0;
      await app.applyTheme('dark');
      await new Promise(r => setTimeout(r, 15));

      assert.ok(cancelled.length >= 1, 'Old schedules cancelled on theme switch');
      assert.ok(scheduled.length > 0 && scheduled.every(n => n.sound === 'taskly_melody.wav' && n.channelId === 'taskly-sound-melody'));
      assert.strictEqual(getEl('notif-auto-sound-name').textContent, 'Calm Melody');
    } finally {
      app.TasklyNotifications.getPlugin = origPlugin;
    }
  });

  test('5. Notification Settings modal removes manual Choose Notification Sound section cleanly', () => {
    assert.doesNotMatch(INDEX_HTML, /id="section-sound-selection"/);
    assert.doesNotMatch(INDEX_HTML, /id="sound-options-list"/);
    assert.doesNotMatch(INDEX_HTML, /class="sound-option-card"/);
    assert.doesNotMatch(STYLES_CSS, /\.sound-option-card/);
    assert.match(INDEX_HTML, /id="notif-auto-sound-info"/);
    assert.match(INDEX_HTML, /notif-auto-sound-name/);
    assert.match(INDEX_HTML, /Automatic/);
  });

  test('6 & 7. Creating a todo shows it on Home and Progress Backup; editing updates same record without duplication', async () => {
    const { app, getEl } = h;
    app.state.isPreviewSession = false;

    const remoteRows = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      if (u.endsWith('/api/todos') && method === 'POST') {
        const body = JSON.parse(opts.body);
        const saved = Object.assign({ user_id: 'user-reg-1', createdAt: new Date().toISOString() }, body);
        remoteRows.push(saved);
        return { ok: true, status: 201, json: async () => saved };
      }
      if (u.includes('/api/todos/') && method === 'PATCH') {
        const patchId = u.split('/').pop();
        const updates = JSON.parse(opts.body);
        const existing = remoteRows.find(r => r.id === patchId);
        if (existing) Object.assign(existing, updates, { updatedAt: new Date().toISOString() });
        return { ok: true, status: 200, json: async () => existing || Object.assign({ id: patchId }, updates) };
      }
      return { ok: true, status: 200, json: async () => remoteRows };
    };

    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
    const tomorrowStr = toYmdLocal(tomorrow);

    getEl('add-title').value = 'Write Architecture Doc';
    getEl('add-desc').value = 'Initial draft';
    getEl('add-due-date').value = tomorrowStr;
    getEl('add-time').value = '14:00';
    getEl('add-task-category').value = 'Work';
    getEl('add-reminder').checked = false;

    await app.handleAddTask({ preventDefault: () => {} });

    assert.strictEqual(app.state.todos.length, 1);
    const createdId = app.state.todos[0].id;

    // Visible on Home
    assert.ok(getEl('home-today-task-list').innerHTML.includes('Write Architecture Doc'));
    // Automatically created in Progress backup
    app.renderTodoBackupsSection();
    assert.strictEqual(getEl('backup-total-count-pill').textContent, '1 Record');
    assert.ok(getEl('progress-backup-list').innerHTML.includes('Write Architecture Doc'));

    // Edit same todo
    await app.updateTask(createdId, {
      title: 'Write Final Architecture Doc',
      description: 'Updated sections',
      inProgress: true
    });

    assert.strictEqual(app.state.todos.length, 1, 'Editing must never duplicate todo');
    const summary = app.TasklyTodoBackups.getBackupSummary('all');
    assert.strictEqual(summary.counts.all, 1, 'Backup count must stay 1 after edit');
    assert.strictEqual(summary.records[0].title, 'Write Final Architecture Doc');
    assert.strictEqual(summary.records[0].status, 'in_progress');
    assert.ok(getEl('home-today-task-list').innerHTML.includes('Write Final Architecture Doc'));
  });

  test('8 & 14. Completing todo persists immediately, smoothly animates off Home, retains backup + completedAt, blocks rapid duplicate taps, and respects reduced motion', async () => {
    const { app, getEl, registerTaskCard, setReducedMotion } = h;
    app.state.isPreviewSession = true;

    app.state.todos = [
      { id: 't-anim-1', title: 'Animated Task', dueDate: '2099-01-10', time: '10:00', priority: 'Medium', category: 'Work', completed: false, createdAt: '2026-12-01T10:00:00Z' }
    ];
    const cardEl = registerTaskCard('t-anim-1');
    app.renderHome();

    // First tap triggers completion & smooth exit animation
    const toggleP = app.handleToggleComplete('t-anim-1');
    // Immediate rapid duplicate tap while animating is ignored cleanly
    await app.handleToggleComplete('t-anim-1');
    await toggleP;

    const recordAfterTap = app.state.todos.find(t => t.id === 't-anim-1');
    assert.strictEqual(recordAfterTap.completed, true, 'Completed state persisted immediately');
    assert.ok(recordAfterTap.completedAt, 'completedAt timestamp recorded immediately');
    assert.ok(cardEl.classList.contains('is-completing') || app._getAnimatingCompleteTaskIds().includes('t-anim-1'), 'Card enters completing animation state');

    // Progress Backup reflects completed record & timestamp while animation runs
    app.renderTodoBackupsSection();
    assert.strictEqual(getEl('backup-count-completed').textContent, 1);
    assert.strictEqual(getEl('stat-completed-count').textContent, 1);
    assert.ok(getEl('progress-backup-list').innerHTML.includes('Completed:'));

    // Wait for animation duration (420ms) to finish cleanly -> Home drops completed task, Progress keeps backup
    await new Promise(r => setTimeout(r, 480));
    assert.strictEqual(app._getAnimatingCompleteTaskIds().length, 0);
    assert.ok(!getEl('home-today-task-list').innerHTML.includes('Animated Task'), 'Completed task removed from Home after animation');
    assert.strictEqual(app.TasklyTodoBackups.getBackupSummary('completed').counts.completed, 1, 'Completed backup retained in Progress');

    // Reduced-motion path: completes & removes from Home immediately without animation timer
    setReducedMotion(true);
    app.state.todos.push({
      id: 't-rm-1', title: 'Reduced Motion Task', dueDate: '2099-01-10', completed: false, createdAt: '2026-12-01T10:00:00Z'
    });
    registerTaskCard('t-rm-1');
    await app.handleToggleComplete('t-rm-1');
    assert.strictEqual(app._getAnimatingCompleteTaskIds().includes('t-rm-1'), false);
    assert.ok(!getEl('home-today-task-list').innerHTML.includes('Reduced Motion Task'));
    assert.strictEqual(app.TasklyTodoBackups.getBackupSummary('completed').counts.completed, 2);

    // Resilience if card element lookup throws / DOM missing: completion data still persists safely
    app.state.todos.push({
      id: 't-err-1', title: 'Error Guard Task', dueDate: '2099-01-10', completed: false, createdAt: '2026-12-01T10:00:00Z'
    });
    const listEl = getEl('home-today-task-list');
    const origListQs = listEl.querySelector;
    listEl.querySelector = () => { throw new Error('DOM detached'); };
    try {
      await app.handleToggleComplete('t-err-1');
      const errTask = app.state.todos.find(t => t.id === 't-err-1');
      assert.strictEqual(errTask.completed, true, 'Data persists even when DOM animation fails');
      assert.ok(errTask.completedAt);
    } finally {
      listEl.querySelector = origListQs;
    }
  });

  test('9. Overdue todos remain visible on Home and show overdue status in Progress', () => {
    const { app, getEl } = h;
    app.state.todos = [
      { id: 't-over-1', title: 'Pay Electric Bill', dueDate: '2020-01-15', time: '09:00', priority: 'High', category: 'Personal', completed: false, createdAt: '2020-01-01T00:00:00Z' },
      { id: 't-done-1', title: 'Done Task', dueDate: '2020-01-10', completed: true, completedAt: '2020-01-10T12:00:00Z', createdAt: '2020-01-01T00:00:00Z' }
    ];

    app.renderHome();
    const homeHtml = getEl('home-today-task-list').innerHTML;
    assert.ok(homeHtml.includes('Pay Electric Bill'), 'Overdue task must stay visible on Home');
    assert.ok(!homeHtml.includes('Done Task'), 'Completed task must be excluded from Home active list');

    app.renderTodoBackupsSection();
    assert.strictEqual(getEl('backup-count-overdue').textContent, 1);
    assert.strictEqual(getEl('backup-count-completed').textContent, 1);
    const backupHtml = getEl('progress-backup-list').innerHTML;
    assert.ok(backupHtml.includes('data-backup-status="overdue"'));
    assert.ok(backupHtml.includes('Pay Electric Bill'));
  });

  test('10 & 11. Deleting Home todo deletes Progress backup; deleting Backup permanently deletes todo & blocks resurrection on sync', async () => {
    const { app, getEl, setOffline } = h;
    app.state.todos = [
      { id: 'del-home-1', title: 'Delete From Home', dueDate: '2099-01-15', completed: false, createdAt: '2026-12-01T00:00:00Z' },
      { id: 'del-backup-1', title: 'Delete From Backup', dueDate: '2099-01-16', completed: true, completedAt: '2026-12-02T00:00:00Z', createdAt: '2026-12-01T00:00:00Z' }
    ];
    app.saveTodosLocally();

    let serverTodos = app.state.todos.map(t => Object.assign({}, t));
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      if (u.includes('/api/todos/') && method === 'DELETE') {
        const delId = u.split('/').pop();
        serverTodos = serverTodos.filter(t => t.id !== delId);
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (u.endsWith('/api/todos') && method === 'GET') {
        return { ok: true, status: 200, json: async () => serverTodos };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    };

    // 10. Manual delete from Home removes from both Home & Progress Backup
    await app.handleDeleteTask(null, 'del-home-1');
    assert.strictEqual(app.state.todos.some(t => t.id === 'del-home-1'), false);
    assert.strictEqual(app.TasklyTodoBackups.getAllBackupRecords().some(r => r.id === 'del-home-1'), false);

    // 11. Manual delete from Progress Backup offline -> tombstone blocks stale server resurrection on subsequent fetchTodos!
    setOffline(true);
    await app.handleDeleteTodoBackup(null, 'del-backup-1');
    assert.strictEqual(app.state.todos.length, 0);
    assert.strictEqual(app.TasklyTodoBackups.isTombstoned('del-backup-1'), true);

    // Simulate server still temporarily returning del-backup-1 during reconnect race before DELETE flushes
    setOffline(false);
    // Inject stale copy response before delete flushes by testing fetchTodos with stale list
    const origFetchFn = global.fetch;
    let deleteCalledOnReconnect = false;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/api/todos/del-backup-1') && opts.method === 'DELETE') {
        deleteCalledOnReconnect = true;
        // Return 503 once to test tombstone protection during GET /api/todos race
        return { ok: false, status: 503, json: async () => ({}) };
      }
      if (u.endsWith('/api/todos')) {
        return { ok: true, status: 200, json: async () => [{ id: 'del-backup-1', title: 'Stale Zombie', completed: true }] };
      }
      return origFetchFn(url, opts);
    };

    await app.fetchTodos();
    assert.strictEqual(deleteCalledOnReconnect, true, 'Offline backup deletion should attempt remote sync on reconnect');
    assert.strictEqual(app.state.todos.length, 0, 'Tombstone MUST prevent deleted backup from resurrecting on fetchTodos');
    assert.strictEqual(getEl('backup-total-count-pill').textContent, '0 Records');
  });

  test('12 & 13. Restart persistence, offline create/sync convergence, repeated sync produces 0 duplicates, and FileStorageAdapter retains completedAt', async () => {
    const { app, localMap } = h;
    app.state.todos = [
      { id: 'persist-1', title: 'Persisted Active', dueDate: '2099-05-01', completed: false, createdAt: '2026-12-01T10:00:00Z' },
      { id: 'persist-2', title: 'Persisted Completed', dueDate: '2026-11-01', completed: true, completedAt: '2026-11-02T15:30:00Z', createdAt: '2026-11-01T08:00:00Z' }
    ];
    app.saveTodosLocally();

    // Simulate full in-memory reset (restart) & reload from local cache
    app.state.todos = [];
    app.loadTodosFromLocalCache('user-reg-1');
    assert.strictEqual(app.state.todos.length, 2);
    const restoredDone = app.state.todos.find(t => t.id === 'persist-2');
    assert.strictEqual(restoredDone.completed, true);
    assert.strictEqual(restoredDone.completedAt, '2026-11-02T15:30:00Z');

    // Repeated sync calls must deduplicate cleanly and produce 0 duplicates
    let postCalls = 0;
    const serverStore = [
      { id: 'persist-1', title: 'Persisted Active', dueDate: '2099-05-01', completed: false, createdAt: '2026-12-01T10:00:00Z' },
      { id: 'persist-2', title: 'Persisted Completed', dueDate: '2026-11-01', completed: true, completedAt: '2026-11-02T15:30:00Z', createdAt: '2026-11-01T08:00:00Z' },
      { id: 'persist-2', title: 'Persisted Completed', dueDate: '2026-11-01', completed: true, completedAt: '2026-11-02T15:30:00Z', createdAt: '2026-11-01T08:00:00Z' }
    ];
    global.fetch = async (url, opts = {}) => {
      if (String(url).endsWith('/api/todos') && (opts.method || 'GET') === 'POST') {
        postCalls += 1;
        const body = JSON.parse(opts.body);
        serverStore.push(body);
        return { ok: true, status: 201, json: async () => body };
      }
      return { ok: true, status: 200, json: async () => serverStore };
    };

    // Enqueue an offline upsert and flush twice via fetchTodos
    app.TasklyTodoBackups.enqueuePendingOp('offline-new-1', 'upsert', {
      id: 'offline-new-1',
      title: 'Offline Queued Task',
      dueDate: '2099-06-01',
      completed: false,
      createdAt: '2026-12-03T10:00:00Z'
    }, 'user-reg-1', { isNew: true });

    await app.fetchTodos();
    await app.fetchTodos();

    assert.strictEqual(postCalls, 1, 'Pending offline creation flushes once and clears queue');
    assert.strictEqual(app.state.todos.length, 3, 'Duplicate server/local entries collapsed to 3 unique records');
    assert.strictEqual(localMap.has('taskly_pending_todo_ops_user-reg-1'), true);

    // Backend FileStorageAdapter roundtrip & idempotent createTask(id)
    const tmpFile = path.join(os.tmpdir(), `taskly-backup-reg-${Date.now()}.json`);
    const { FileStorageAdapter } = require(path.join(ROOT_DIR, 'storage', 'taskStore.js'));
    try {
      const store = new FileStorageAdapter(tmpFile);
      const created = await store.createTask({
        id: 'stable-client-uuid-1234',
        title: 'Adapter Task',
        completed: false,
        dueDate: '2099-07-01'
      }, 'user-a');
      assert.strictEqual(created.id, 'stable-client-uuid-1234');

      // Re-POST same ID -> updates idempotently without duplicating
      await store.createTask({
        id: 'stable-client-uuid-1234',
        title: 'Adapter Task Updated',
        completed: true,
        completedAt: '2026-12-03T12:00:00Z'
      }, 'user-a');

      const list = await store.getAllTasks('user-a');
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0].title, 'Adapter Task Updated');
      assert.strictEqual(list[0].completedAt, '2026-12-03T12:00:00Z');
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  test('15 & 16. Build 27 metadata, prior fixes, smooth CSS exit rules, and local SQL migration 011 remain intact', () => {
    const { app } = h;
    const gradle = fs.readFileSync(BUILD_GRADLE_PATH, 'utf8');
    const capCfg = JSON.parse(fs.readFileSync(CAP_CONFIG_PATH, 'utf8'));
    const migrationSql = fs.readFileSync(MIGRATION_011_PATH, 'utf8');

    assert.match(gradle, /applicationId\s+"com\.taskly\.app"/);
    assert.match(gradle, /versionCode\s+270\b/);
    assert.match(gradle, /versionName\s+"2\.11\.0"/);
    assert.strictEqual(capCfg.appId, 'com.taskly.app');

    assert.strictEqual(app.TasklyUpdateManager.config.fallbackVersionName, '2.11.0');
    assert.strictEqual(app.TasklyUpdateManager.config.fallbackVersionCode, 270);
    assert.strictEqual(typeof app.TasklyLaunchAnimation.evaluateLaunchContext, 'function');

    // Home completion animation & reduced motion CSS rules
    assert.match(STYLES_CSS, /\.task-item\.is-completing-exit/);
    assert.match(STYLES_CSS, /prefers-reduced-motion:\s*reduce/);
    assert.match(STYLES_CSS, /\.backup-record-card/);

    // Migration 011 idempotent completed_at script present locally
    assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ DEFAULT NULL/);
    assert.match(migrationSql, /UPDATE public\.todos[\s\S]*SET completed_at/);
    assert.match(migrationSql, /CREATE INDEX IF NOT EXISTS idx_todos_user_completed_at/);
  });

  test('17. Clear Completed Tasks retains completed Progress backup records and avoids destructive bulk delete', async () => {
    const { app, getEl } = h;
    app.state.todos = [
      { id: 'clr-done-1', title: 'Archived Done', completed: true, completedAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-01T08:00:00Z' },
      { id: 'clr-open-1', title: 'Active Open', completed: false, createdAt: '2026-12-01T09:00:00Z' }
    ];
    let bulkDeleteCalled = false;
    global.fetch = async () => {
      bulkDeleteCalled = true;
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    await app.handleClearCompleted();

    assert.strictEqual(bulkDeleteCalled, false, 'Must NOT trigger destructive bulk DELETE /api/todos');
    const summary = app.TasklyTodoBackups.getBackupSummary('all');
    assert.strictEqual(summary.counts.completed, 1, 'Completed backup must remain in Progress');
    assert.strictEqual(summary.counts.active, 1);
    app.renderTodoBackupsSection();
    assert.ok(getEl('progress-backup-list').innerHTML.includes('Archived Done'));
    app.renderHome();
    assert.ok(!getEl('home-today-task-list').innerHTML.includes('Archived Done'));
  });

  test('18. Offline deletion + sign-out + restart preserves queue & tombstones without leaking between two users', async () => {
    const { app, localMap, setOffline } = h;
    app.state.todos = [
      { id: 'shared-task-1', title: 'User A Record', dueDate: '2099-05-01', completed: false, createdAt: '2026-12-01T10:00:00Z' }
    ];
    app.saveTodosLocally();

    // User A deletes while offline, then signs out
    setOffline(true);
    await app.handleDeleteTodoBackup(null, 'shared-task-1');
    assert.strictEqual(app.TasklyTodoBackups.isTombstoned('shared-task-1', 'user-reg-1'), true);
    app.syncAuthSignOut();

    // Verify User A tombstone & pending delete survive offline sign-out in localStorage
    assert.ok(localMap.get('taskly_deleted_todo_ids_user-reg-1')?.includes('shared-task-1'));
    assert.ok(localMap.get('taskly_pending_todo_ops_user-reg-1')?.includes('delete'));

    // User B signs in while online -> User A's tombstone for 'shared-task-1' MUST NOT suppress User B's task
    setOffline(false);
    global.fetch = async (url, opts = {}) => {
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 'shared-task-1', user_id: 'user-b-2', title: 'User B Owned Task', completed: false, createdAt: '2026-12-02T00:00:00Z' }]
      };
    };
    app.syncAuthSession({ access_token: 'tok-b', user: { id: 'user-b-2', email: 'b@taskly.app', email_confirmed_at: '2026-01-01T00:00:00Z' } });
    await app.fetchTodos();
    assert.strictEqual(app.state.todos.length, 1, 'User A tombstone must never affect User B');
    assert.strictEqual(app.state.todos[0].title, 'User B Owned Task');

    // User A signs back in & reconnects -> pending delete flushes and stale server row does not resurrect
    let deleteFlushedForA = false;
    let serverRowsA = [{ id: 'shared-task-1', user_id: 'user-reg-1', title: 'Stale Server Copy', completed: false }];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/api/todos/shared-task-1') && opts.method === 'DELETE') {
        deleteFlushedForA = true;
        serverRowsA = [];
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      return { ok: true, status: 200, json: async () => serverRowsA };
    };
    app.syncAuthSession({ access_token: 'tok-reg-123', user: { id: 'user-reg-1', email: 'vimal@taskly.app', email_confirmed_at: '2026-01-01T00:00:00Z' } });
    await app.fetchTodos();
    assert.strictEqual(deleteFlushedForA, true, 'Queued offline delete must flush when User A logs back in online');
    assert.strictEqual(app.state.todos.length, 0, 'Deleted task must never resurrect across offline sign-out + login');
  });

  test('19. Concurrent creation and completion preserves completed status and completedAt after POST resolves', async () => {
    const { app, getEl } = h;
    app.state.isPreviewSession = false;

    let releasePost;
    const postGate = new Promise((resolve) => { releasePost = resolve; });
    const calls = [];
    let serverSavedTask = null;

    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      calls.push(`${method} ${u}`);
      if (u.endsWith('/api/todos') && method === 'POST') {
        const body = JSON.parse(opts.body);
        await postGate;
        serverSavedTask = Object.assign({ user_id: 'user-reg-1', completed: false, completedAt: null, createdAt: new Date().toISOString() }, body);
        return { ok: true, status: 201, json: async () => serverSavedTask };
      }
      if (u.includes('/api/todos/') && method === 'PATCH') {
        const updates = JSON.parse(opts.body);
        if (!serverSavedTask) {
          return { ok: false, status: 404, json: async () => ({ error: 'Not yet created' }) };
        }
        Object.assign(serverSavedTask, updates);
        return { ok: true, status: 200, json: async () => serverSavedTask };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    getEl('add-title').value = 'Concurrent Create & Complete';
    getEl('add-due-date').value = '2099-04-10';
    getEl('add-time').value = '15:00';
    getEl('add-reminder').checked = false;

    const addPromise = app.handleAddTask({ preventDefault: () => {} });
    // Yield microtask until optimistic task is inserted while POST is blocked on postGate
    await Promise.resolve();
    assert.strictEqual(app.state.todos.length, 1);
    const tempId = app.state.todos[0].id;

    // User immediately taps complete BEFORE POST finishes
    const togglePromise = app.handleToggleComplete(tempId);
    assert.strictEqual(app.state.todos[0].completed, true, 'Immediate optimistic completion set');
    assert.ok(app.state.todos[0].completedAt, 'completedAt captured immediately');

    // Now release in-flight POST response (which carries completed: false)
    releasePost();
    await Promise.all([addPromise, togglePromise]);

    assert.strictEqual(app.state.todos.length, 1);
    assert.strictEqual(app.state.todos[0].completed, true, 'Server POST response must NOT overwrite newer completion');
    assert.ok(app.state.todos[0].completedAt, 'completedAt must survive POST reconciliation');
    assert.strictEqual(serverSavedTask.completed, true, 'Serialized PATCH updates server cleanly after POST');
  });

  test('20 & 21. Runtime theme changes preserve snoozed reminders and reschedule standalone Smart Lists Daily Summary', async () => {
    const { app } = h;
    const scheduled = [];
    const cancelled = [];
    const origPlugin = app.TasklyNotifications.getPlugin;
    app.TasklyNotifications.getPlugin = () => ({
      schedule: async ({ notifications }) => { scheduled.push(...notifications); },
      cancel: async ({ notifications }) => { cancelled.push(...notifications); }
    });

    try {
      // Clear tasks & quick notes, enable ONLY Smart Lists Daily Summary
      app.state.todos = [];
      app.state.quickNotes = [];
      app.SmartListsManager.state.settings.dailySummaryEnabled = true;
      app.SmartListsManager.state.settings.dailySummaryTime = '21:30';

      await app.applyTheme('pet');
      await new Promise(r => setTimeout(r, 15));
      const petSummary = scheduled.find(n => n.extra?.type === 'smart_lists_summary');
      assert.ok(petSummary, 'Standalone Daily Summary scheduled when switching to Pet theme');
      assert.strictEqual(petSummary.channelId, 'taskly-reminders-v3');
      assert.strictEqual(petSummary.sound, 'taskly_meow.wav');

      scheduled.length = 0;
      await app.applyTheme('dark');
      await new Promise(r => setTimeout(r, 15));
      const darkSummary = scheduled.find(n => n.extra?.type === 'smart_lists_summary');
      assert.ok(darkSummary, 'Standalone Daily Summary rescheduled when switching to Dark theme');
      assert.strictEqual(darkSummary.channelId, 'taskly-sound-melody');
      assert.strictEqual(darkSummary.sound, 'taskly_melody.wav');

      // Now add a task whose original deadline passed, with a future snoozed reminder
      const pastTask = {
        id: 'snooze-preserve-1',
        title: 'Snoozed After Deadline',
        dueDate: '2020-01-01',
        time: '09:00 AM',
        reminder: true,
        completed: false
      };
      app.state.todos = [pastTask];
      const snoozeTarget = new Date(Date.now() + 10 * 60 * 1000);
      await app.TasklyNotifications.scheduleSnoozedTaskReminder(pastTask, snoozeTarget);

      scheduled.length = 0;
      await app.applyTheme('pet');
      await new Promise(r => setTimeout(r, 15));

      const rescheduledSnooze = scheduled.find(n => n.id === app.TasklyNotifications.getStableId('snooze-preserve-1', 'snoozed'));
      assert.ok(rescheduledSnooze, 'Snoozed reminder must be preserved across theme changes even after due date passed');
      assert.strictEqual(rescheduledSnooze.channelId, 'taskly-reminders-v3');
      assert.strictEqual(rescheduledSnooze.sound, 'taskly_meow.wav');
    } finally {
      app.TasklyNotifications.getPlugin = origPlugin;
    }
  });

  test('22. Update notification respects theme sound resolver and notification toggles under Pet, Dark, and muted settings', async () => {
    const { app } = h;
    const scheduled = [];
    global.window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        LocalNotifications: {
          checkPermissions: async () => ({ display: 'granted' }),
          schedule: async ({ notifications }) => { scheduled.push(...notifications); }
        }
      }
    };
    global.window.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
    localStorage.removeItem('taskly_last_notified_update_code');

    app.state.theme = 'pet';
    await app.TasklyNotifications.setMasterEnabled(true);
    await app.TasklyNotifications.setSoundEnabled(true);
    await app.TasklyUpdateManager.scheduleUpdateNotification({ versionName: '2.12.0', versionCode: 280, isLocalInstalled: false });
    assert.strictEqual(scheduled.length, 1);
    assert.strictEqual(scheduled[0].channelId, 'taskly-reminders-v3');
    assert.strictEqual(scheduled[0].sound, 'taskly_meow.wav');

    scheduled.length = 0;
    localStorage.removeItem('taskly_last_notified_update_code');
    app.state.theme = 'dark';
    await app.TasklyUpdateManager.scheduleUpdateNotification({ versionName: '2.12.0', versionCode: 280, isLocalInstalled: false });
    assert.strictEqual(scheduled.length, 1);
    assert.strictEqual(scheduled[0].channelId, 'taskly-sound-melody');
    assert.strictEqual(scheduled[0].sound, 'taskly_melody.wav');

    scheduled.length = 0;
    localStorage.removeItem('taskly_last_notified_update_code');
    await app.TasklyNotifications.setSoundEnabled(false);
    await app.TasklyUpdateManager.scheduleUpdateNotification({ versionName: '2.12.0', versionCode: 280, isLocalInstalled: false });
    assert.strictEqual(scheduled.length, 1);
    assert.strictEqual(scheduled[0].channelId, 'taskly-sound-silent');
    assert.strictEqual(scheduled[0].sound, undefined);

    scheduled.length = 0;
    localStorage.removeItem('taskly_last_notified_update_code');
    await app.TasklyNotifications.setMasterEnabled(false);
    await app.TasklyUpdateManager.scheduleUpdateNotification({ versionName: '2.12.0', versionCode: 280, isLocalInstalled: false });
    assert.strictEqual(scheduled.length, 0, 'Disabled notifications must not schedule update alerts');
  });

  test('23. SupabaseStorageAdapter duplicate POST retry converges for same user and rejects 409 for different user', async () => {
    const { SupabaseStorageAdapter } = require(path.join(ROOT_DIR, 'storage', 'taskStore.js'));
    const rows = new Map();

    const makeBuilder = (table) => {
      const filters = {};
      let mode = null;
      let insertData = null;
      let updateData = null;
      const builder = {
        select: () => { if (!mode) mode = 'select'; return builder; },
        insert: (d) => { mode = 'insert'; insertData = d; return builder; },
        update: (d) => { mode = 'update'; updateData = d; return builder; },
        eq: (k, v) => { filters[k] = v; return builder; },
        single: async () => {
          const res = await builder.maybeSingle();
          return res;
        },
        maybeSingle: async () => {
          if (mode === 'insert') {
            if (rows.has(insertData.id)) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
            const stored = Object.assign({}, insertData);
            rows.set(stored.id, stored);
            return { data: stored, error: null };
          }
          if (mode === 'select') {
            const row = rows.get(filters.id);
            if (!row) return { data: null, error: null };
            if (filters.user_id && row.user_id !== filters.user_id) return { data: null, error: null };
            return { data: Object.assign({}, row), error: null };
          }
          if (mode === 'update') {
            const row = rows.get(filters.id);
            if (!row || (filters.user_id && row.user_id !== filters.user_id)) return { data: null, error: null };
            Object.assign(row, updateData);
            return { data: Object.assign({}, row), error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (mode === 'update') {
            const row = rows.get(filters.id);
            if (!row || (filters.user_id && row.user_id !== filters.user_id)) {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
            Object.assign(row, updateData);
            return Promise.resolve({ data: [Object.assign({}, row)], error: null }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        }
      };
      return builder;
    };

    const adapter = new SupabaseStorageAdapter({ from: makeBuilder });

    // Initial insert by user-1
    const first = await adapter.createTask({ id: 'retry-uuid-1', title: 'Original' }, 'user-1');
    assert.strictEqual(first.id, 'retry-uuid-1');

    // Duplicate POST retry by SAME user-1 -> converges cleanly without error
    const retried = await adapter.createTask({ id: 'retry-uuid-1', title: 'Retried Title', completed: true, completedAt: '2026-12-03T18:00:00Z' }, 'user-1');
    assert.strictEqual(retried.title, 'Retried Title');
    assert.strictEqual(retried.completed, true);
    assert.strictEqual(rows.size, 1);

    // Duplicate POST attempt using same ID by DIFFERENT user-2 -> rejects with 409 conflict without mutating user-1 row
    await assert.rejects(
      () => adapter.createTask({ id: 'retry-uuid-1', title: 'Hijack' }, 'user-2'),
      (err) => err && err.statusCode === 409
    );
    assert.strictEqual(rows.get('retry-uuid-1').user_id, 'user-1');
    assert.strictEqual(rows.get('retry-uuid-1').title, 'Retried Title');
  });

  test('24. Transient offline update queues in TasklyTodoBackups and flushes cleanly on reconnect', async () => {
    const { app } = h;
    app.state.isPreviewSession = false;
    app.state.todos = [
      { id: 'upd-off-1', title: 'Before Transient Drop', dueDate: '2099-06-01', completed: false, inProgress: false, createdAt: '2026-12-01T10:00:00Z' }
    ];
    app.saveTodosLocally();

    // Transient TypeError: Failed to fetch while navigator.onLine is still true
    global.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    const edited = await app.updateTask('upd-off-1', { title: 'After Transient Drop', inProgress: true });
    assert.strictEqual(edited.title, 'After Transient Drop');
    assert.strictEqual(edited.inProgress, true);
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-reg-1').length, 1);

    // Reconnect and sync -> pending update flushes once and clears queue
    let patchBodyReceived = null;
    global.fetch = async (url, opts = {}) => {
      if (String(url).endsWith('/api/todos/upd-off-1') && opts.method === 'PATCH') {
        patchBodyReceived = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => Object.assign({ id: 'upd-off-1' }, patchBodyReceived) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [Object.assign({ id: 'upd-off-1', title: 'Before Transient Drop', completed: false }, patchBodyReceived || {})]
      };
    };

    await app.fetchTodos();
    assert.ok(patchBodyReceived, 'Pending offline edit must flush on reconnect');
    assert.strictEqual(patchBodyReceived.title, 'After Transient Drop');
    assert.strictEqual(patchBodyReceived.inProgress, true);
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-reg-1').length, 0);
  });
});
