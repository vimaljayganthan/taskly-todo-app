'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { describe, test, beforeEach, afterEach } = require('node:test');

const ROOT_DIR = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');

function createMockElement(id, tag = 'div') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const el = {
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
    appendChild(child) {
      if (child) child.parentNode = this;
      this.children.push(child);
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
      const eventObj = Object.assign({ target: payload.target || el, stopPropagation: () => { } }, payload);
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

function createHarness() {
  const elements = new Map();
  const storage = new Map();
  const docListeners = new Map();
  let offline = false;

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
    querySelectorAll: (sel) => {
      if (sel === '.nav-tab' || sel === '.desktop-nav-link') return [];
      if (sel === '#progress-backup-filters .backup-filter-pill') return [];
      return [];
    },
    createElement: (tag) => createMockElement(`el-${Math.random().toString(36).slice(2, 7)}`, tag),
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
    removeEventListener: () => { }
  };

  const ls = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
    clear: () => { storage.clear(); }
  };

  const win = {
    location: { protocol: 'https:', origin: 'https://taskly-todo-app-4z1c.vercel.app', hostname: 'taskly-todo-app-4z1c.vercel.app', pathname: '/', search: '', hash: '' },
    history: { replaceState() { }, pushState() { } },
    scrollTo: () => { },
    matchMedia: () => ({ matches: true }),
    addEventListener: () => { },
    removeEventListener: () => { }
  };

  return {
    elements,
    storage,
    docListeners,
    getEl,
    doc,
    ls,
    win,
    setOffline: (val) => {
      offline = Boolean(val);
      Object.defineProperty(global, 'navigator', {
        configurable: true,
        value: { onLine: !offline }
      });
    }
  };
}

function createFakeSupabase({ initialTodos = [], initialTombstones = [] } = {}) {
  const todos = initialTodos.map(t => ({ ...t }));
  const tombstones = initialTombstones.map(t => ({ ...t }));
  const updates = [];

  return {
    getTodos: () => todos.map(t => ({ ...t })),
    getTombstones: () => tombstones.map(t => ({ ...t })),
    getUpdates: () => [...updates],
    async rpc(fnName, params = {}) {
      if (fnName === 'delete_todo_with_tombstone') {
        const cleanId = String(params.p_todo_id || '');
        for (let i = todos.length - 1; i >= 0; i--) {
          if (String(todos[i].id) === cleanId) {
            const uid = todos[i].user_id;
            todos.splice(i, 1);
            if (!tombstones.some(t => t.user_id === uid && String(t.todo_id) === cleanId)) {
              tombstones.push({ user_id: uid, todo_id: cleanId, deleted_at: new Date().toISOString() });
            }
          }
        }
        return { data: null, error: null };
      }
      return { data: null, error: { code: 'PGRST202', message: `Could not find function ${fnName}` } };
    },
    from(table) {
      let op = 'select';
      let payload = null;
      const filters = [];
      let isSingle = false;

      const builder = {
        select() { return builder; },
        eq(col, val) { filters.push(r => r[col] === val); return builder; },
        order() { return builder; },
        insert(p) { op = 'insert'; payload = Array.isArray(p) ? p : [p]; return builder; },
        update(p) { op = 'update'; payload = p; return builder; },
        upsert(p) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; return builder; },
        delete() { op = 'delete'; return builder; },
        single() { isSingle = true; return builder; },
        maybeSingle() { isSingle = true; return builder; },
        async then(resolve) {
          if (table === 'todo_tombstones') {
            if (op === 'upsert') {
              for (const item of payload) {
                if (!tombstones.some(t => t.user_id === item.user_id && t.todo_id === item.todo_id)) {
                  tombstones.push({ ...item });
                }
              }
              return resolve({ data: payload, error: null });
            }
            const out = tombstones.filter(r => filters.every(fn => fn(r)));
            return resolve({ data: out, error: null });
          }

          if (op === 'insert') {
            for (const row of payload) todos.push({ ...row });
            return resolve({ data: isSingle ? { ...payload[0] } : payload, error: null });
          }
          if (op === 'update') {
            const matched = todos.filter(r => filters.every(fn => fn(r)));
            for (const r of matched) {
              Object.assign(r, payload);
              updates.push({ id: r.id, patch: { ...payload } });
            }
            return resolve({ data: isSingle ? (matched[0] ? { ...matched[0] } : null) : matched.map(m => ({ ...m })), error: null });
          }
          if (op === 'delete') {
            for (let i = todos.length - 1; i >= 0; i--) {
              if (filters.every(fn => fn(todos[i]))) todos.splice(i, 1);
            }
            return resolve({ data: [], error: null });
          }
          const out = todos.filter(r => filters.every(fn => fn(r))).map(r => ({ ...r }));
          return resolve({ data: isSingle ? (out[0] || null) : out, error: null });
        }
      };
      return builder;
    }
  };
}

describe('Taskly Build 27 — Progress Section, Three-Dot Task Recovery & Lifecycle Suite', () => {
  let prevDocument;
  let prevWindow;
  let prevLocalStorage;
  let prevNavigator;
  let prevFetch;
  let h;
  let app;

  beforeEach(() => {
    prevDocument = global.document;
    prevWindow = global.window;
    prevLocalStorage = global.localStorage;
    prevNavigator = global.navigator;
    prevFetch = global.fetch;

    h = createHarness();
    global.document = h.doc;
    global.window = h.win;
    global.localStorage = h.ls;
    h.setOffline(false);
    global.fetch = async () => ({ ok: true, status: 200, json: async () => [] });

    delete require.cache[require.resolve('../public/app.js')];
    app = require('../public/app.js');
    app.state.user = { id: 'user-p27-1', name: 'Alex', email: 'alex@taskly.app', isEmailVerified: true };
    app.state.userToken = 'jwt-p27';
    app.state.flow = 'main';
    app.state.todos = [];
    app.state.todosLoaded = true;
  });

  afterEach(() => {
    global.document = prevDocument;
    global.window = prevWindow;
    global.localStorage = prevLocalStorage;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { configurable: true, value: prevNavigator });
    global.fetch = prevFetch;
  });

  test('Phase 2: removes Create Backup and Restore Backup buttons from Progress HTML while preserving internal TasklyTodoBackups', async () => {
    assert.ok(!INDEX_HTML.includes('id="btn-create-todo-backup"'), 'Create Backup button must be removed from UI');
    assert.ok(!INDEX_HTML.includes('id="btn-restore-todo-backup"'), 'Restore Backup button must be removed from UI');
    assert.ok(!INDEX_HTML.includes('id="backup-actions-bar"'), 'Obsolete backup actions bar must be removed');
    assert.ok(INDEX_HTML.includes('id="modal-restore-task-confirm"'), 'Restore task confirmation modal must exist');
    assert.ok(INDEX_HTML.includes('id="btn-confirm-restore-task"'), 'Confirmation Yes button must exist');
    assert.ok(INDEX_HTML.includes('id="btn-cancel-restore-task"'), 'Confirmation Cancel button must exist');

    // Internal backup & snapshot system continues working seamlessly
    app.state.todos = [{ id: 't-int-1', userId: 'user-p27-1', title: 'Internal Backup Still Works', completed: true, completedAt: '2026-12-06T12:00:00Z' }];
    const backup = await app.TasklyTodoBackups.createTodoBackup({ exportFile: async () => { } });
    assert.strictEqual(backup.ok, true);
    assert.strictEqual(backup.count, 1);
  });

  test('Phase 1 & 3: Progress renders individual tasks cleanly with single three-dot Restore menu option & confirmation Cancel makes zero changes', async () => {
    const sb = createFakeSupabase({
      initialTodos: [
        {
          id: 'task-completed-1',
          user_id: 'user-p27-1',
          title: 'Submit tax receipt',
          description: 'Upload PDF invoice',
          due_date: '2026-12-05',
          time: '09:00 AM',
          priority: 'High',
          category: 'Work',
          completed: true,
          completed_at: '2026-12-05T10:15:00.000Z',
          created_at: '2026-12-01T08:00:00.000Z',
          updated_at: '2026-12-05T10:15:00.000Z'
        },
        {
          id: 'task-completed-2',
          user_id: 'user-p27-1',
          title: 'Clean keyboard',
          completed: true,
          completed_at: '2026-12-04T15:00:00.000Z',
          created_at: '2026-12-02T08:00:00.000Z',
          updated_at: '2026-12-04T15:00:00.000Z'
        }
      ]
    });
    app.setSupabaseClient(sb);
    app.state.todosLoaded = false;

    app.setupEventListeners();
    app.showMainFlow('progress');
    // Allow background fetchTodos on first Progress open to finish
    await new Promise(r => setTimeout(r, 20));

    const listEl = h.getEl('progress-backup-list');
    assert.ok(listEl.innerHTML.includes('Submit tax receipt'));
    assert.ok(listEl.innerHTML.includes('Clean keyboard'));
    assert.ok(listEl.innerHTML.includes('data-backup-action="toggle-menu"'));
    // Strictly one action inside dropdown menu: Restore
    const menuItems = listEl.innerHTML.match(/class="backup-menu-item"/g) || [];
    assert.strictEqual(menuItems.length, 2, 'Each of 2 task cards has exactly 1 dropdown menu item (Restore)');
    assert.ok(!listEl.innerHTML.includes('btn-backup-delete'));

    // Click three-dot menu -> Restore opens confirmation dialog explaining Home incomplete return
    const restoreBtnTarget = {
      getAttribute: (k) => (k === 'data-backup-action' ? 'restore' : (k === 'data-todo-id' ? 'task-completed-1' : null)),
      parentNode: listEl
    };
    await listEl.trigger('click', { target: restoreBtnTarget });

    const confirmModal = h.getEl('modal-restore-task-confirm');
    const confirmMsg = h.getEl('restore-task-confirm-message');
    assert.strictEqual(confirmModal.classList.contains('active'), true);
    assert.ok(confirmMsg.textContent.includes('Submit tax receipt'));
    assert.ok(confirmMsg.textContent.toLowerCase().includes('home page'));
    assert.ok(confirmMsg.textContent.toLowerCase().includes('incomplete'));

    // Select Cancel -> modal closes, zero mutations anywhere
    await h.getEl('btn-cancel-restore-task').trigger('click');
    assert.strictEqual(confirmModal.classList.contains('active'), false);
    assert.strictEqual(app.state.todos.find(t => t.id === 'task-completed-1').completed, true);
    assert.strictEqual(sb.getUpdates().length, 0);
    assert.strictEqual(h.getEl('home-today-task-list').innerHTML.includes('Submit tax receipt'), false);
  });

  test('Phase 4: Confirming Yes restores only selected task as incomplete on Home, then re-completing removes from Home and updates Progress without duplicates across restart', async () => {
    const sb = createFakeSupabase({
      initialTodos: [
        {
          id: 'task-life-1',
          user_id: 'user-p27-1',
          title: 'Prepare Build 27 notes',
          description: 'Verify changelog',
          due_date: '2026-12-08',
          time: '11:00 AM',
          priority: 'High',
          category: 'Project',
          reminder: false,
          completed: true,
          completed_at: '2026-12-06T09:00:00.000Z',
          created_at: '2026-12-01T09:00:00.000Z',
          updated_at: '2026-12-06T09:00:00.000Z'
        },
        {
          id: 'task-other-done',
          user_id: 'user-p27-1',
          title: 'Untouched Completed Task',
          due_date: '2026-12-08',
          completed: true,
          completed_at: '2026-12-06T08:00:00.000Z',
          created_at: '2026-12-01T08:00:00.000Z',
          updated_at: '2026-12-06T08:00:00.000Z'
        }
      ]
    });
    app.setSupabaseClient(sb);
    app.setupEventListeners();
    await app.fetchTodos();

    // Open Restore confirmation and click Yes
    app.openRestoreTaskConfirm('task-life-1');
    await h.getEl('btn-confirm-restore-task').trigger('click');

    // Only task-life-1 is restored to incomplete; original ID & details preserved; zero duplicates
    assert.strictEqual(app.state.todos.length, 2);
    const restored = app.state.todos.find(t => t.id === 'task-life-1');
    const untouched = app.state.todos.find(t => t.id === 'task-other-done');
    assert.strictEqual(restored.completed, false);
    assert.strictEqual(restored.completedAt, null);
    assert.strictEqual(restored.title, 'Prepare Build 27 notes');
    assert.strictEqual(restored.description, 'Verify changelog');
    assert.strictEqual(restored.priority, 'High');
    assert.strictEqual(restored.category, 'Project');
    assert.strictEqual(untouched.completed, true, 'Other completed tasks must remain completed');

    // Home shows restored task as active; Progress reflects updated status without duplicating
    assert.ok(h.getEl('home-today-task-list').innerHTML.includes('Prepare Build 27 notes'));
    assert.ok(!h.getEl('home-today-task-list').innerHTML.includes('Untouched Completed Task'));
    assert.strictEqual(app.TasklyTodoBackups.getBackupSummary('all').counts.all, 2);
    assert.strictEqual(app.TasklyTodoBackups.getBackupSummary('completed').counts.completed, 1);

    // Supabase synced completed = false, completed_at = null
    const dbTaskAfterRestore = sb.getTodos().find(t => t.id === 'task-life-1');
    assert.strictEqual(dbTaskAfterRestore.completed, false);
    assert.strictEqual(dbTaskAfterRestore.completed_at, null);

    // User marks restored task completed again on Home
    await new Promise(r => setTimeout(r, 5));
    await app.handleToggleComplete('task-life-1');

    const recompleted = app.state.todos.find(t => t.id === 'task-life-1');
    assert.strictEqual(app.state.todos.length, 2, 'No duplicate records after re-completion');
    assert.strictEqual(recompleted.completed, true);
    assert.ok(recompleted.completedAt && recompleted.completedAt !== '2026-12-06T09:00:00.000Z', 'Updated completion date recorded');
    assert.ok(!h.getEl('home-today-task-list').innerHTML.includes('Prepare Build 27 notes'), 'Removed from active Home tasks cleanly');
    assert.strictEqual(app.TasklyTodoBackups.getBackupSummary('completed').counts.completed, 2);

    const dbTaskAfterRecomplete = sb.getTodos().find(t => t.id === 'task-life-1');
    assert.strictEqual(dbTaskAfterRecomplete.completed, true);
    assert.strictEqual(dbTaskAfterRecomplete.completed_at, recompleted.completedAt);

    // Simulated full app restart + Supabase sync retains exact 2 unique tasks & final completed state
    delete require.cache[require.resolve('../public/app.js')];
    const restarted = require('../public/app.js');
    restarted.state.user = { id: 'user-p27-1', name: 'Alex', email: 'alex@taskly.app', isEmailVerified: true };
    restarted.state.userToken = 'jwt-p27';
    restarted.setSupabaseClient(sb);
    restarted.loadTodosFromLocalCache('user-p27-1');
    assert.strictEqual(restarted.state.todos.length, 2);
    await restarted.fetchTodos();
    assert.strictEqual(restarted.state.todos.length, 2);
    assert.strictEqual(restarted.state.todos.find(t => t.id === 'task-life-1').completed, true);
    assert.strictEqual(restarted.state.todos.find(t => t.id === 'task-life-1').completedAt, recompleted.completedAt);
  });

  test('Phase 5: Offline individual task recovery queues safely and synchronizes upon reconnect without duplicates or cross-user leakage', async () => {
    const sb = createFakeSupabase({
      initialTodos: [
        {
          id: 'task-off-1',
          user_id: 'user-p27-1',
          title: 'Offline Recover Me',
          due_date: '2099-01-01',
          completed: true,
          completed_at: '2026-12-05T12:00:00.000Z',
          created_at: '2026-12-01T12:00:00.000Z'
        }
      ]
    });
    app.setSupabaseClient(sb);
    app.state.todos = [
      { id: 'task-off-1', userId: 'user-p27-1', title: 'Offline Recover Me', dueDate: '2099-01-01', completed: true, completedAt: '2026-12-05T12:00:00.000Z', createdAt: '2026-12-01T12:00:00.000Z' },
      { id: 'foreign-1', userId: 'other-user-99', title: 'Foreign Task Should Never Leak', completed: false }
    ];
    app.saveTodosLocally('user-p27-1');

    // Ownership isolation verified
    assert.strictEqual(app.state.todos.some(t => t.id === 'foreign-1'), false);

    // Go offline and restore task-off-1
    h.setOffline(true);
    const offlineRes = await app.restoreIndividualTask('task-off-1');
    assert.strictEqual(offlineRes.ok, true);
    assert.strictEqual(offlineRes.mode, 'offline_queued');
    assert.strictEqual(app.state.todos.find(t => t.id === 'task-off-1').completed, false);
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-p27-1').length, 1);

    // Reconnect and sync
    h.setOffline(false);
    await app.fetchTodos();
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-p27-1').length, 0);
    assert.strictEqual(app.state.todos.length, 1);
    assert.strictEqual(app.state.todos[0].completed, false);
    assert.strictEqual(sb.getTodos().find(t => t.id === 'task-off-1').completed, false);
    assert.strictEqual(sb.getTodos().find(t => t.id === 'task-off-1').completed_at, null);
  });

  test('Phase 6: Three-dot menu renders Restore and destructive Remove, and Cancel closes modal without deleting anything', async () => {
    assert.ok(INDEX_HTML.includes('id="modal-remove-task-confirm"'), 'Remove confirmation modal must exist in index.html');
    assert.ok(INDEX_HTML.includes('id="btn-cancel-remove-task"'), 'Cancel button must exist');
    assert.ok(INDEX_HTML.includes('id="btn-confirm-remove-task"'), 'Delete button must exist');
    assert.match(INDEX_HTML, /id="btn-confirm-remove-task"[^>]*class="btn-danger-compact"|class="btn-danger-compact"[^>]*id="btn-confirm-remove-task"/, 'Delete button uses red destructive btn-danger-compact');
    assert.ok(INDEX_HTML.includes('cannot be restored'), 'Dialog must warn task cannot be restored');

    const stylesCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
    assert.ok(stylesCss.includes('.backup-menu-item.backup-menu-item-danger'), 'Destructive red Remove styling must exist');
    assert.ok(stylesCss.includes('[data-theme="dark"] .backup-menu-item.backup-menu-item-danger'), 'Dark theme Remove styling must exist');

    app.state.todos = [
      { id: 'menu-1', userId: 'user-p27-1', title: 'Archived Alpha', completed: true, completedAt: '2026-12-06T09:00:00.000Z', createdAt: '2026-12-01T09:00:00.000Z' },
      { id: 'menu-2', userId: 'user-p27-1', title: 'Archived Beta', completed: true, completedAt: '2026-12-06T10:00:00.000Z', createdAt: '2026-12-01T10:00:00.000Z' }
    ];
    app.saveTodosLocally('user-p27-1');
    app.renderTodoBackupsSection();

    const listHtml = h.getEl('progress-backup-list').innerHTML;
    assert.ok(listHtml.includes('data-backup-action="restore"'), 'Three-dot menu includes Restore');
    assert.ok(listHtml.includes('data-backup-action="remove"'), 'Three-dot menu includes Remove');
    assert.ok(listHtml.includes('backup-menu-item-danger'), 'Remove uses destructive red class');
    assert.ok(listHtml.indexOf('data-backup-action="restore"') < listHtml.indexOf('data-backup-action="remove"'), 'Restore appears first, Remove second');

    // Open Remove confirmation and Cancel
    const opened = app.openRemoveTaskConfirm('menu-1');
    assert.strictEqual(opened, true);
    assert.strictEqual(h.getEl('modal-remove-task-confirm').classList.contains('active'), true);
    assert.ok(h.getEl('remove-task-confirm-message').textContent.includes('Archived Alpha'));

    app.closeRemoveTaskConfirm();
    assert.strictEqual(h.getEl('modal-remove-task-confirm').classList.contains('active'), false);
    assert.strictEqual(app.TasklyTodoBackups._pendingRemoveTaskId, null);
    assert.strictEqual(app.state.todos.length, 2, 'Cancelling Remove must leave all tasks intact');
    assert.strictEqual(app.TasklyTodoBackups.isTombstoned('menu-1', 'user-p27-1'), false);
  });

  test('Phase 7: Confirming Remove permanently deletes across local storage, backup snapshot, metadata, offline ops, Supabase, restart, sync, and backup restore while preserving sibling tasks', async () => {
    const sb = createFakeSupabase({
      initialTodos: [
        { id: 'perm-del-1', user_id: 'user-p27-1', title: 'Delete Forever', completed: true, completed_at: '2026-12-06T09:00:00.000Z', created_at: '2026-12-01T09:00:00.000Z' },
        { id: 'keep-2', user_id: 'user-p27-1', title: 'Keep Safe Task', completed: true, completed_at: '2026-12-06T11:00:00.000Z', created_at: '2026-12-01T11:00:00.000Z' }
      ]
    });
    app.setSupabaseClient(sb);
    app.state.todos = [
      { id: 'perm-del-1', userId: 'user-p27-1', title: 'Delete Forever', completed: true, completedAt: '2026-12-06T09:00:00.000Z', createdAt: '2026-12-01T09:00:00.000Z' },
      { id: 'keep-2', userId: 'user-p27-1', title: 'Keep Safe Task', completed: true, completedAt: '2026-12-06T11:00:00.000Z', createdAt: '2026-12-01T11:00:00.000Z' }
    ];
    app.saveTodosLocally('user-p27-1');

    // Create a verified local snapshot + exported backup JSON containing both tasks, plus stale pending/quarantined metadata
    let exportedJson = null;
    await app.TasklyTodoBackups.createTodoBackup({
      exportFile: async ({ content }) => { exportedJson = content; }
    });
    app.TasklyTodoBackups.enqueuePendingOp('perm-del-1', 'upsert', app.state.todos[0], 'user-p27-1');
    app.TasklyTodoBackups.quarantinePendingOp({ id: 'perm-del-1', op: 'upsert', payload: app.state.todos[0] }, { status: 409 }, 'user-p27-1');

    app.openRemoveTaskConfirm('perm-del-1');
    const delRes = await app.confirmRemoveTask();
    assert.strictEqual(delRes.ok, true);
    assert.strictEqual(delRes.mode, 'synced');

    // Removed from active state, Progress backups, cache, meta, snapshot (with valid SHA-256!), pending, quarantined, and Supabase
    assert.strictEqual(app.state.todos.length, 1);
    assert.strictEqual(app.state.todos[0].id, 'keep-2');
    assert.strictEqual(app.TasklyTodoBackups.getAllBackupRecords().some(r => r.id === 'perm-del-1'), false);
    assert.strictEqual(app.TasklyTodoBackups.readBackupMetaMap('user-p27-1')['perm-del-1'], undefined);
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-p27-1').some(op => op.id === 'perm-del-1'), false);
    assert.strictEqual(app.TasklyTodoBackups.readQuarantinedOps('user-p27-1').some(op => op.id === 'perm-del-1'), false);
    assert.strictEqual(app.TasklyTodoBackups.isTombstoned('perm-del-1', 'user-p27-1'), true);
    assert.strictEqual(app.TasklyTodoBackups.isPermanentlyRemoved('perm-del-1', 'user-p27-1'), true);
    assert.strictEqual(sb.getTodos().some(t => t.id === 'perm-del-1'), false);
    assert.strictEqual(sb.getTodos().some(t => t.id === 'keep-2'), true);
    assert.strictEqual(sb.getTombstones().some(t => t.todo_id === 'perm-del-1'), true);
    assert.strictEqual(h.getEl('backup-op-banner').style.display, 'block');
    assert.ok(h.getEl('backup-op-banner').classList.contains('is-success'));

    // Saved local snapshot remains integrity-valid with only keep-2
    const snapRaw = h.ls.getItem('taskly_todo_backup_snapshot_user-p27-1');
    const verifiedSnap = app.TasklyTodoBackups.validateBackupEnvelope(snapRaw);
    assert.strictEqual(verifiedSnap.records.length, 1);
    assert.strictEqual(verifiedSnap.records[0].id, 'keep-2');

    // Old backup file restore & explicit restoreIndividualTask must NOT resurrect perm-del-1
    const oldRestoreRes = await app.TasklyTodoBackups.restoreTodoBackup(exportedJson);
    assert.strictEqual(oldRestoreRes.ok, true);
    assert.strictEqual(app.state.todos.some(t => t.id === 'perm-del-1'), false, 'Old backup restore must never resurrect permanently deleted task');
    const indRestoreBlocked = await app.restoreIndividualTask('perm-del-1');
    assert.strictEqual(indRestoreBlocked.ok, false);
    assert.strictEqual(indRestoreBlocked.code, 'TODO_DELETED');

    // Existing unrelated task restore still works cleanly
    const siblingRestore = await app.restoreIndividualTask('keep-2');
    assert.strictEqual(siblingRestore.ok, true);
    assert.strictEqual(app.state.todos.find(t => t.id === 'keep-2').completed, false);

    // Full app restart + server sync does not resurrect perm-del-1
    delete require.cache[require.resolve('../public/app.js')];
    const restarted = require('../public/app.js');
    restarted.state.user = { id: 'user-p27-1', name: 'Alex', email: 'alex@taskly.app', isEmailVerified: true };
    restarted.state.userToken = 'jwt-p27';
    restarted.setSupabaseClient(sb);
    restarted.loadTodosFromLocalCache('user-p27-1');
    assert.strictEqual(restarted.state.todos.some(t => t.id === 'perm-del-1'), false);
    await restarted.fetchTodos();
    assert.strictEqual(restarted.state.todos.some(t => t.id === 'perm-del-1'), false);
    assert.strictEqual(restarted.state.todos.some(t => t.id === 'keep-2'), true);
  });

  test('Phase 8: Offline Remove queues safely, prevents duplicate delete requests, rolls back on server failure, and reconciles cleanly online', async () => {
    const sb = createFakeSupabase({
      initialTodos: [
        { id: 'off-del-1', user_id: 'user-p27-1', title: 'Offline Delete Me', completed: true, completed_at: '2026-12-06T09:00:00.000Z' },
        { id: 'err-del-2', user_id: 'user-p27-1', title: 'Rollback On Server Error', completed: true, completed_at: '2026-12-06T10:00:00.000Z' }
      ]
    });
    app.setSupabaseClient(sb);
    app.state.todos = [
      { id: 'off-del-1', userId: 'user-p27-1', title: 'Offline Delete Me', completed: true, completedAt: '2026-12-06T09:00:00.000Z' },
      { id: 'err-del-2', userId: 'user-p27-1', title: 'Rollback On Server Error', completed: true, completedAt: '2026-12-06T10:00:00.000Z' }
    ];
    app.saveTodosLocally('user-p27-1');

    // 1. Offline delete queues locally and reconciles on reconnect
    h.setOffline(true);
    const offRes = await app.removeIndividualTask('off-del-1');
    assert.strictEqual(offRes.ok, true);
    assert.strictEqual(offRes.mode, 'offline_queued');
    assert.strictEqual(app.state.todos.some(t => t.id === 'off-del-1'), false);
    assert.strictEqual(app.TasklyTodoBackups.readPendingOps('user-p27-1').some(op => op.op === 'delete' && op.id === 'off-del-1'), true);
    // Remote row still temporarily present until reconnect
    assert.strictEqual(sb.getTodos().some(t => t.id === 'off-del-1'), true);

    h.setOffline(false);
    await app.fetchTodos();
    assert.strictEqual(sb.getTodos().some(t => t.id === 'off-del-1'), false, 'Queued delete must clear remote row on reconnect');
    assert.strictEqual(sb.getTombstones().some(t => t.todo_id === 'off-del-1'), true, 'Queued delete must record server tombstone on reconnect');
    assert.strictEqual(app.state.todos.some(t => t.id === 'off-del-1'), false);

    // 2. Duplicate concurrent delete protection + graceful 500 server failure rollback with error banner
    let releaseServer;
    let fetchCalls = 0;
    app.setSupabaseClient(null);
    global.fetch = async (url, opts) => {
      if (String(url).includes('/api/todos/err-del-2') && opts?.method === 'DELETE') {
        fetchCalls++;
        await new Promise(r => { releaseServer = r; });
        return { ok: false, status: 500, json: async () => ({ error: 'Server error' }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const p1 = app.removeIndividualTask('err-del-2');
    await new Promise(r => setTimeout(r, 10));
    const dup = await app.removeIndividualTask('err-del-2');
    assert.strictEqual(dup.ok, false, 'Concurrent duplicate delete must be rejected cleanly');
    releaseServer();
    const failRes = await p1;
    assert.strictEqual(fetchCalls, 1);
    assert.strictEqual(failRes.ok, false);
    assert.strictEqual(app.state.todos.some(t => t.id === 'err-del-2'), true, 'Server 500 failure must roll back task cleanly');
    assert.ok(h.getEl('backup-op-banner').classList.contains('is-error'));
  });

  test('Phase 9: Smart Lists Page Summary fixes balanced 6-card grid, dark-theme contrast, postponed/cancelled reporting, and sync refresh', async () => {
    const stylesCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
    assert.match(stylesCss, /\.paper-stats-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(stylesCss, /@media \(min-width: 480px\)\s*\{\s*\.paper-stats-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    assert.ok(stylesCss.includes('[data-theme="dark"] .smart-paper-document'), 'Dark mode contrast rules on crisp paper document must exist');
    assert.match(stylesCss, /\.paper-carry-change-wrap\s*\{[^}]*gap:\s*10px/);
    assert.match(stylesCss, /\.paper-routine-title\s*\{[^}]*overflow-wrap:\s*anywhere/);

    const sm = app.SmartListsManager;
    const today = sm.getTodayYmd();

    // Empty dataset summary renders cleanly
    sm.state.routines = [];
    sm.state.completions = {};
    sm.state.reports = [];
    await sm.openSummaryModal(today);
    assert.strictEqual(h.getEl('summary-metric-total').textContent, '0');
    assert.strictEqual(h.getEl('summary-metric-postponed').textContent, '0');
    assert.strictEqual(h.getEl('summary-metric-cancelled').textContent, '0');
    assert.strictEqual(h.getEl('summary-metric-rate').textContent, '0%');
    assert.strictEqual(h.getEl('smart-summary-status-badge').textContent, 'No Routines');

    // Populated dataset including completed, postponed, and cancelled routines
    sm.state.routines = [
      { id: 'r-1', title: 'Hydrate 2L' },
      { id: 'r-2', title: 'Read 20 pages' },
      { id: 'r-3', title: 'Evening Stretch' }
    ];
    sm.state.completions = {
      [`r-1_${today}`]: { status: 'completed', completed: true },
      [`r-2_${today}`]: { status: 'postponed', completed: false, postponedToDate: sm.getNextDayYmd(today) },
      [`r-3_${today}`]: { status: 'cancelled', completed: false, cancellationReason: 'Travel' }
    };
    sm.state.reports = [];
    await sm.openSummaryModal(today);
    assert.strictEqual(h.getEl('summary-metric-total').textContent, '3');
    assert.strictEqual(h.getEl('summary-metric-completed').textContent, '1');
    assert.strictEqual(h.getEl('summary-metric-incomplete').textContent, '2');
    assert.strictEqual(h.getEl('summary-metric-postponed').textContent, '1');
    assert.strictEqual(h.getEl('summary-metric-cancelled').textContent, '1');
    assert.strictEqual(h.getEl('summary-metric-rate').textContent, '33%');
  });

  test('Phase 10: Progress Habit Streaks & Routine Consistency keeps only Done and Pending chips while preserving all other stats and internal 4-state logic', async () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');

    const rowMatch = indexHtml.match(/<div class="smart-breakdown-row progress-routine-breakdown-row" id="progress-routine-breakdown-row">([\s\S]*?)<\/div>/);
    assert.ok(rowMatch, '#progress-routine-breakdown-row must exist in Progress Habit card');
    assert.ok(rowMatch[1].includes('id="progress-routine-chip-completed"'));
    assert.ok(rowMatch[1].includes('id="progress-routine-chip-pending"'));
    assert.ok(!rowMatch[1].includes('progress-routine-chip-postponed'));
    assert.ok(!rowMatch[1].includes('progress-routine-chip-cancelled'));
    assert.ok(!rowMatch[1].includes('Postponed'));
    assert.ok(!rowMatch[1].includes('Cancelled'));

    assert.match(stylesCss, /#section-habit-analytics \.progress-routine-breakdown-row\s*\{[^}]*display:\s*flex/);
    assert.ok(stylesCss.includes('[data-theme="dark"] #section-habit-analytics .progress-routine-breakdown-row .chip-completed'));
    assert.ok(stylesCss.includes('[data-theme="dark"] #section-habit-analytics .progress-routine-breakdown-row .chip-pending'));

    const sm = app.SmartListsManager;
    const today = sm.getTodayYmd();
    sm.state.routines = [
      { id: 'pr-1', title: 'Done Routine' },
      { id: 'pr-2', title: 'Pending Routine' },
      { id: 'pr-3', title: 'Postponed Routine' },
      { id: 'pr-4', title: 'Cancelled Routine' }
    ];
    sm.state.completions = {
      [`pr-1_${today}`]: { status: 'completed', completed: true },
      [`pr-2_${today}`]: { status: 'pending', completed: false },
      [`pr-3_${today}`]: { status: 'postponed', completed: false, postponedToDate: sm.getNextDayYmd(today) },
      [`pr-4_${today}`]: { status: 'cancelled', completed: false, cancellationReason: 'Sick' }
    };
    sm.computeLocalStreaksAndStats(today);

    app.state.todos = [
      { id: 'pt-1', title: 'Task A', completed: true, dueDate: today, completedAt: new Date().toISOString(), createdAt: new Date().toISOString() },
      { id: 'pt-2', title: 'Task B', completed: false, dueDate: today, createdAt: new Date().toISOString() }
    ];
    app.renderAnalytics();

    assert.strictEqual(h.getEl('progress-routine-chip-completed').textContent, '✓ 1 Done');
    assert.strictEqual(h.getEl('progress-routine-chip-pending').textContent, '○ 1 Pending');
    assert.strictEqual(h.getEl('progress-habit-daily-rate').textContent, '33%'); // 1 completed out of 3 eligible (cancelled excluded)
    assert.strictEqual(sm.state.dailyStats.postponedCount, 1);
    assert.strictEqual(sm.state.dailyStats.cancelledCount, 1);
    assert.strictEqual(String(h.getEl('overview-completed-val').textContent), '1');
    assert.strictEqual(String(h.getEl('overview-pending-val').textContent), '1');
  });
});
