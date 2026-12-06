/**
 * Taskly — Cross-Device Persistent Tombstone & Multi-User Deletion Security Suite
 *
 * Tests against real Express API handlers (`server.js`), `SupabaseStorageAdapter`,
 * `FileStorageAdapter`, `FirestoreStorageAdapter`, and client sync engine (`public/app.js`):
 *
 * 1. Device A deletes while Device B is offline -> server tombstone removes Device B's cached record on sync.
 * 2. Device B edits while Device A deletes -> Device B reconnects and flushes pending queue:
 *    - Stale PATCH receives 410 TODO_DELETED and NEVER falls back to POST /api/todos.
 *    - Stale direct Supabase update never falls back to .upsert()/.insert().
 *    - Deleted record stays deleted on server, Home, and Progress Backup across repeated syncs.
 * 3. Direct POST replay with a tombstoned todo ID for the same user returns 410 TODO_DELETED.
 * 4. Same user signs out offline and signs back in -> offline deletion queue & server tombstones converge without resurrection.
 * 5. Different user attempts to reuse the same todo ID:
 *    - Active ID owned by User A -> User B gets 409 conflict without overwriting User A's row.
 *    - Deleted ID tombstoned by User A -> User A's tombstone NEVER leaks to User B (`GET /api/todos/tombstones`), and User B remains isolated.
 * 6. Pre-migration schema compatibility: missing `todo_tombstones` table (42P01 / PGRST205) degrades safely without breaking CRUD, while PATCH->POST fallback stays disabled.
 * 7. Legitimate new todo creation (`op.isNew: true` / fresh UUID) & Progress backup retention remain intact.
 * 8. Local SQL migration `scripts/012_todo_tombstones.sql` verifies composite PK `(user_id, todo_id)`, RLS, and strict authenticated policies.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

process.env.NODE_ENV = 'development';

const ROOT_DIR = path.resolve(__dirname, '..');
const serverApp = require(path.join(ROOT_DIR, 'server.js'));
const {
  setStorage,
  resetStorage,
  FileStorageAdapter,
  SupabaseStorageAdapter,
  FirestoreStorageAdapter
} = require(path.join(ROOT_DIR, 'storage', 'taskStore.js'));

const APP_JS_PATH = path.join(ROOT_DIR, 'public', 'app.js');
const MIGRATION_012_PATH = path.join(ROOT_DIR, 'scripts', '012_todo_tombstones.sql');

function mockHttpRequest(appInstance, options) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = (options.method || 'GET').toUpperCase();
    req.url = options.url || '/';
    const normalizedHeaders = { 'content-type': 'application/json' };
    for (const [k, v] of Object.entries(options.headers || {})) {
      normalizedHeaders[String(k).toLowerCase()] = v;
    }
    req.headers = normalizedHeaders;
    req.body = options.body;

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };
    res.getHeader = (k) => res._headers[k.toLowerCase()];
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (data) => {
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: data });
    };
    res.send = (data) => {
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: data });
    };
    res.end = (data) => {
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res._headers, body: data || '' });
    };

    appInstance.handle(req, res, reject);
  });
}

function createMultiTableSupabaseMock({ missingTombstoneTable = false } = {}) {
  const todosTable = new Map();
  const tombstonesTable = new Map(); // composite key `${user_id}::${todo_id}`

  const from = (tableName) => {
    const filters = [];
    let mode = 'select';
    let payload = null;
    let orderCol = null;
    let orderAsc = true;

    const execute = async () => {
      if (tableName === 'todo_tombstones') {
        if (missingTombstoneTable) {
          return {
            data: null,
            error: { code: 'PGRST205', message: "Could not find the table 'public.todo_tombstones' in the schema cache" }
          };
        }
        if (mode === 'upsert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const stored = [];
          for (const item of items) {
            const key = `${item.user_id}::${item.todo_id}`;
            const rec = Object.assign({}, item);
            tombstonesTable.set(key, rec);
            stored.push(rec);
          }
          return { data: stored, error: null };
        }
        if (mode === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const stored = [];
          for (const item of items) {
            const key = `${item.user_id}::${item.todo_id}`;
            if (tombstonesTable.has(key)) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
            const rec = Object.assign({}, item);
            tombstonesTable.set(key, rec);
            stored.push(rec);
          }
          return { data: stored, error: null };
        }
        const rows = Array.from(tombstonesTable.values()).filter(r =>
          filters.every(f => r[f.col] === f.val)
        );
        return { data: rows, error: null };
      }

      // Default: 'todos' table
      if (mode === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        for (const item of items) {
          if (todosTable.has(item.id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "todos_pkey"' } };
          }
          const copy = Object.assign({}, item);
          todosTable.set(item.id, copy);
          inserted.push(copy);
        }
        return { data: inserted, error: null };
      }
      if (mode === 'upsert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const upserted = [];
        for (const item of items) {
          const copy = Object.assign({}, todosTable.get(item.id) || {}, item);
          todosTable.set(item.id, copy);
          upserted.push(copy);
        }
        return { data: upserted, error: null };
      }
      if (mode === 'update') {
        const updated = [];
        for (const [id, row] of todosTable.entries()) {
          if (filters.every(f => row[f.col] === f.val)) {
            const next = Object.assign({}, row, payload);
            todosTable.set(id, next);
            updated.push(next);
          }
        }
        return { data: updated, error: null };
      }
      if (mode === 'delete') {
        const deleted = [];
        for (const [id, row] of Array.from(todosTable.entries())) {
          if (filters.every(f => row[f.col] === f.val)) {
            todosTable.delete(id);
            deleted.push(row);
          }
        }
        return { data: deleted, error: null };
      }

      let rows = Array.from(todosTable.values()).filter(r => filters.every(f => r[f.col] === f.val));
      if (orderCol) {
        rows.sort((a, b) => {
          const va = a[orderCol] || '';
          const vb = b[orderCol] || '';
          return orderAsc ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1);
        });
      }
      return { data: rows, error: null };
    };

    const builder = {
      select: () => builder,
      insert: (d) => { mode = 'insert'; payload = d; return builder; },
      upsert: (d) => { mode = 'upsert'; payload = d; return builder; },
      update: (d) => { mode = 'update'; payload = d; return builder; },
      delete: () => { mode = 'delete'; return builder; },
      eq: (col, val) => { filters.push({ col, val }); return builder; },
      order: (col, opts) => { orderCol = col; orderAsc = opts?.ascending ?? true; return builder; },
      single: async () => {
        const res = await execute();
        return { data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: res.error };
      },
      maybeSingle: async () => {
        const res = await execute();
        return { data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: res.error };
      },
      then: (resolve, reject) => execute().then(resolve, reject)
    };
    return builder;
  };

  return { client: { from }, todosTable, tombstonesTable };
}

function createClientDevice({ apiFetch }) {
  const localMap = new Map();
  const sessionMap = new Map();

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
  global.navigator = { onLine: true };
  global.window = {
    location: { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/' },
    navigator: global.navigator,
    addEventListener: () => {},
    scrollTo: () => {},
    Capacitor: null
  };
  global.location = global.window.location;
  global.document = undefined;
  global.alert = () => {};
  global.fetch = apiFetch;

  delete require.cache[require.resolve(APP_JS_PATH)];
  const app = require(APP_JS_PATH);

  return {
    app,
    localMap,
    setOffline: (offline) => {
      global.navigator.onLine = !offline;
      global.window.navigator.onLine = !offline;
    },
    restartInPlace: () => {
      global.localStorage = {
        getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
        setItem: (k, v) => localMap.set(k, String(v)),
        removeItem: (k) => localMap.delete(k),
        clear: () => localMap.clear()
      };
      delete require.cache[require.resolve(APP_JS_PATH)];
      return require(APP_JS_PATH);
    }
  };
}

describe('Cross-Device Persistent Tombstones & Multi-User Security Suite', () => {
  const userAId = 'user-tomb-a-1111';
  const userBId = 'user-tomb-b-2222';
  const tokA = `mock-user:${userAId}:alice@taskly.app`;
  const tokB = `mock-user:${userBId}:bob@taskly.app`;

  let origFetch;

  beforeEach(() => {
    process.env.NODE_ENV = 'development';
    origFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = origFetch;
    resetStorage();
  });

  test('1 & 2 & 3. Device A deletes while Device B is offline & edits: stale PATCH gets 410, NEVER falls back to POST, and removes deleted todo cleanly on reconnect', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    const apiCalls = [];
    const bridgeFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      apiCalls.push(`${method} ${parsedPath}`);
      const headers = Object.assign({}, opts.headers || {});
      const body = opts.body ? JSON.parse(opts.body) : undefined;
      const res = await mockHttpRequest(serverApp, { method, url: parsedPath, headers, body });
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => res.body
      };
    };

    // Seed initial task owned by User A on server
    const created = await mockHttpRequest(serverApp, {
      method: 'POST',
      url: '/api/todos',
      headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'cross-dev-todo-1', title: 'Shared Account Task', dueDate: '2099-05-01' }
    });
    assert.strictEqual(created.status, 201);

    // Device B syncs and receives the task, then goes offline and edits it
    const devB = createClientDevice({ apiFetch: bridgeFetch });
    devB.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    devB.app.state.userToken = tokA;
    await devB.app.fetchTodos();
    assert.strictEqual(devB.app.state.todos.length, 1);

    devB.setOffline(true);
    await devB.app.updateTask('cross-dev-todo-1', { title: 'Offline Edit On Device B', completed: true });
    assert.strictEqual(devB.app.TasklyTodoBackups.readPendingOps(userAId).length, 1);
    assert.strictEqual(devB.app.TasklyTodoBackups.readPendingOps(userAId)[0].isNew, false);

    // Device A deletes the task on the server while Device B is offline
    const delRes = await mockHttpRequest(serverApp, {
      method: 'DELETE',
      url: '/api/todos/cross-dev-todo-1',
      headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(db.todosTable.size, 0);
    assert.strictEqual(db.tombstonesTable.has(`${userAId}::cross-dev-todo-1`), true);

    // Device B reconnects and flushes pending queue via fetchTodos()
    apiCalls.length = 0;
    devB.setOffline(false);
    await devB.app.fetchTodos();

    // Must send PATCH (which gets 410), MUST NEVER issue POST /api/todos to resurrect it!
    assert.ok(apiCalls.some(c => c.startsWith('PATCH /api/todos/cross-dev-todo-1')));
    assert.strictEqual(apiCalls.some(c => c.startsWith('POST /api/todos')), false, 'Stale offline PATCH must NEVER fall back to POST');
    assert.strictEqual(db.todosTable.size, 0, 'Deleted todo must stay deleted on server');
    assert.strictEqual(devB.app.state.todos.length, 0, 'Deleted todo must be retired from Device B state & Progress backups');
    assert.strictEqual(devB.app.TasklyTodoBackups.readPendingOps(userAId).length, 0, 'Pending queue must be cleared');

    // Even if a rogue client directly replays POST /api/todos with the tombstoned ID, server rejects with 410
    const replayPost = await mockHttpRequest(serverApp, {
      method: 'POST',
      url: '/api/todos',
      headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'cross-dev-todo-1', title: 'Rogue Resurrect Attempt' }
    });
    assert.strictEqual(replayPost.status, 410);
    assert.strictEqual(replayPost.body.code, 'TODO_DELETED');
    assert.strictEqual(db.todosTable.size, 0);
  });

  test('2b. Direct Supabase client flushPendingOps never resurrects a remotely deleted todo via .upsert()', async () => {
    const db = createMultiTableSupabaseMock();
    db.todosTable.set('sb-direct-1', {
      id: 'sb-direct-1',
      user_id: userAId,
      title: 'Direct Todo',
      completed: false,
      created_at: '2026-12-01T10:00:00Z'
    });

    const dev = createClientDevice({ apiFetch: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
    dev.app.setSupabaseClient(db.client);
    dev.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    dev.app.state.userToken = 'tok-direct-a';
    await dev.app.fetchTodos();
    assert.strictEqual(dev.app.state.todos.length, 1);

    // Offline edit on Device B (non-new update)
    dev.setOffline(true);
    await dev.app.handleToggleComplete('sb-direct-1');
    assert.strictEqual(dev.app.TasklyTodoBackups.readPendingOps(userAId).length, 1);

    // Device A deletes directly via SupabaseStorageAdapter (creates tombstone + removes row)
    const adapterA = new SupabaseStorageAdapter(db.client);
    assert.strictEqual(await adapterA.deleteTask('sb-direct-1', userAId), true);

    // Device B reconnects and syncs -> must see tombstone / empty update and stay empty
    dev.setOffline(false);
    await dev.app.fetchTodos();
    assert.strictEqual(db.todosTable.size, 0);
    assert.strictEqual(dev.app.state.todos.length, 0);
    assert.strictEqual(dev.app.TasklyTodoBackups.readPendingOps(userAId).length, 0);
  });

  test('4. Same user deletes/edits offline, signs out, restarts, signs back in online -> server tombstones and queued ops converge cleanly', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    const bridgeFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      const res = await mockHttpRequest(serverApp, {
        method,
        url: parsedPath,
        headers: opts.headers || {},
        body: opts.body ? JSON.parse(opts.body) : undefined
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    };

    // Two existing server todos for User A
    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'signout-del-1', title: 'Delete Offline Before Signout' }
    });
    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'signout-edit-2', title: 'Other Device Will Delete This' }
    });

    const devB = createClientDevice({ apiFetch: bridgeFetch });
    devB.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    devB.app.state.userToken = tokA;
    await devB.app.fetchTodos();
    assert.strictEqual(devB.app.state.todos.length, 2);

    // Offline: Device B deletes #1 and edits #2, then signs out
    devB.setOffline(true);
    await devB.app.handleDeleteTask(null, 'signout-del-1');
    await devB.app.updateTask('signout-edit-2', { title: 'Stale Offline Edit Before Signout' });
    devB.app.syncAuthSignOut();

    // While Device B is signed out & offline, Device A deletes #2 on server
    await mockHttpRequest(serverApp, {
      method: 'DELETE', url: '/api/todos/signout-edit-2', headers: { Authorization: `Bearer ${tokA}` }
    });

    // Simulate process restart on Device B, then reconnect & sign back in as User A
    devB.setOffline(false);
    const restartedApp = devB.restartInPlace();
    restartedApp.syncAuthSession({
      access_token: tokA,
      user: { id: userAId, email: 'alice@taskly.app', email_confirmed_at: '2026-01-01T00:00:00Z' }
    });
    await restartedApp.fetchTodos();

    // Both deletions converged: #1 deleted on server by Device B's queued DELETE, #2 NOT resurrected by Device B's stale edit
    assert.strictEqual(db.todosTable.size, 0);
    assert.strictEqual(restartedApp.state.todos.length, 0);
    assert.strictEqual(restartedApp.TasklyTodoBackups.readPendingOps(userAId).length, 0);
  });

  test('5. Different user reusing the same todo ID is strictly isolated (409 on active collision; zero tombstone leakage after User A delete)', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    // User A creates task with ID 'reuse-todo-id'
    const resA = await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'reuse-todo-id', title: 'Alice Original' }
    });
    assert.strictEqual(resA.status, 201);

    // User B tries to create / overwrite with 'reuse-todo-id' while Alice's row is active -> 409 Conflict
    const hijackRes = await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokB}` },
      body: { id: 'reuse-todo-id', title: 'Bob Hijack Attempt' }
    });
    assert.strictEqual(hijackRes.status, 409);
    assert.strictEqual(db.todosTable.get('reuse-todo-id').user_id, userAId);

    // User A deletes 'reuse-todo-id' -> tombstone is strictly scoped to (userAId, 'reuse-todo-id')
    const delA = await mockHttpRequest(serverApp, {
      method: 'DELETE', url: '/api/todos/reuse-todo-id', headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.strictEqual(delA.status, 200);

    // User B's tombstone list must NEVER see Alice's tombstone
    const bobTombstones = await mockHttpRequest(serverApp, {
      method: 'GET', url: '/api/todos/tombstones', headers: { Authorization: `Bearer ${tokB}` }
    });
    assert.strictEqual(bobTombstones.status, 200);
    assert.deepStrictEqual(bobTombstones.body.tombstones, []);

    // Alice's tombstone list contains only her tombstone and rejects her own replay (410)
    const aliceTombstones = await mockHttpRequest(serverApp, {
      method: 'GET', url: '/api/todos/tombstones', headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.strictEqual(aliceTombstones.status, 200);
    assert.strictEqual(aliceTombstones.body.tombstones.length, 1);
    assert.strictEqual(aliceTombstones.body.tombstones[0].id, 'reuse-todo-id');

    const aliceReplay = await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'reuse-todo-id', title: 'Alice Replay' }
    });
    assert.strictEqual(aliceReplay.status, 410);

    // User B creating their OWN isolated todo with 'reuse-todo-id' is NOT blocked by Alice's personal tombstone
    const bobCreate = await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokB}` },
      body: { id: 'reuse-todo-id', title: 'Bob Independent Todo' }
    });
    assert.strictEqual(bobCreate.status, 201);
    assert.strictEqual(bobCreate.body.user_id, userBId);

    // Alice's GET /api/todos must NEVER see Bob's task
    const aliceGet = await mockHttpRequest(serverApp, {
      method: 'GET', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.strictEqual(aliceGet.status, 200);
    assert.strictEqual(aliceGet.body.length, 0);
  });

  test('6 & 7. Pre-migration missing todo_tombstones degrades safely while offline PATCH still avoids POST resurrection; FileStorage & Firestore enforce tombstones; legitimate creates & Progress backups work', async () => {
    // 6a. Pre-migration Supabase (missing todo_tombstones -> PGRST205) still blocks client PATCH->POST fallback
    const preMigDb = createMultiTableSupabaseMock({ missingTombstoneTable: true });
    setStorage(new SupabaseStorageAdapter(preMigDb.client), 'supabase');

    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'premig-task-1', title: 'Pre Migration Task' }
    });

    const calls = [];
    const bridgeFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      calls.push(`${method} ${parsedPath}`);
      const res = await mockHttpRequest(serverApp, {
        method,
        url: parsedPath,
        headers: opts.headers || {},
        body: opts.body ? JSON.parse(opts.body) : undefined
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    };

    const dev = createClientDevice({ apiFetch: bridgeFetch });
    dev.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    dev.app.state.userToken = tokA;
    await dev.app.fetchTodos();

    // Legitimate new offline todo creation DOES use POST and succeeds!
    dev.setOffline(true);
    dev.app.state.todos.unshift({
      id: 'brand-new-offline-todo',
      title: 'Legitimate New Offline Todo',
      dueDate: '2099-08-01',
      completed: false,
      createdAt: '2026-12-04T01:00:00Z'
    });
    dev.app.TasklyTodoBackups.enqueuePendingOp('brand-new-offline-todo', 'upsert', dev.app.state.todos[0], userAId, { isNew: true });
    await dev.app.updateTask('premig-task-1', { title: 'Edited Offline' });

    // Server deletes premig-task-1 before reconnect
    await mockHttpRequest(serverApp, {
      method: 'DELETE', url: '/api/todos/premig-task-1', headers: { Authorization: `Bearer ${tokA}` }
    });

    calls.length = 0;
    dev.setOffline(false);
    await dev.app.fetchTodos();

    // New offline todo was legitimately created via POST; deleted premig-task-1 stayed deleted!
    assert.strictEqual(calls.includes('POST /api/todos'), true);
    assert.strictEqual(dev.app.state.todos.length, 1);
    assert.strictEqual(dev.app.state.todos[0].id, 'brand-new-offline-todo');
    assert.strictEqual(dev.app.TasklyTodoBackups.getBackupSummary('all').counts.all, 1);

    // 6b. FileStorageAdapter enforces user-scoped tombstones locally across restarts
    const tmpFile = path.join(os.tmpdir(), `taskly-file-tomb-${Date.now()}.json`);
    try {
      const f1 = new FileStorageAdapter(tmpFile);
      await f1.createTask({ id: 'file-tomb-1', title: 'Alpha' }, userAId);
      assert.strictEqual(await f1.deleteTask('file-tomb-1', userAId), true);

      const f2 = new FileStorageAdapter(tmpFile);
      await assert.rejects(
        () => f2.createTask({ id: 'file-tomb-1', title: 'Resurrect' }, userAId),
        (err) => err && err.statusCode === 410 && err.code === 'TODO_DELETED'
      );
      // Isolated for userB
      const userBCreated = await f2.createTask({ id: 'file-tomb-1', title: 'Bob Copy' }, userBId);
      assert.strictEqual(userBCreated.user_id, userBId);
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      if (fs.existsSync(`${tmpFile}.tombstones.json`)) fs.unlinkSync(`${tmpFile}.tombstones.json`);
    }

    // 6c. FirestoreStorageAdapter isolates tombstones per user
    const collections = new Map();
    const getCol = (name) => {
      if (!collections.has(name)) collections.set(name, new Map());
      const store = collections.get(name);
      return {
        path: name,
        doc: (docId) => ({
          get: async () => ({ exists: store.has(docId), data: () => store.get(docId) }),
          set: async (data) => { store.set(docId, Object.assign({ id: docId }, data)); },
          delete: async () => { store.delete(docId); }
        }),
        where: (field, _op, val) => ({
          get: async () => {
            const docs = [];
            for (const [id, data] of store.entries()) {
              if (data[field] === val) docs.push({ id, ref: { _col: name, _id: id }, data: () => data });
            }
            return { empty: docs.length === 0, size: docs.length, docs };
          }
        })
      };
    };
    const fsAdapter = new FirestoreStorageAdapter({ collection: getCol });
    await fsAdapter.createTask({ id: 'fs-tomb-1', title: 'Firestore Item' }, userAId);
    assert.strictEqual(await fsAdapter.deleteTask('fs-tomb-1', userAId), true);
    await assert.rejects(
      () => fsAdapter.createTask({ id: 'fs-tomb-1', title: 'Resurrect FS' }, userAId),
      (err) => err && err.statusCode === 410 && err.code === 'TODO_DELETED'
    );
    const fsUserB = await fsAdapter.createTask({ id: 'fs-tomb-1', title: 'Bob FS Item' }, userBId);
    assert.strictEqual(fsUserB.user_id, userBId);
  });

  test('8. Local SQL migration scripts/012_todo_tombstones.sql enforces composite PK, RLS, atomic RPCs, and restricts authenticated to SELECT-only', () => {
    const sql = fs.readFileSync(MIGRATION_012_PATH, 'utf8');
    const strippedSql = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    assert.match(strippedSql, /CREATE TABLE IF NOT EXISTS public\.todo_tombstones/);
    assert.match(strippedSql, /PRIMARY KEY\s*\(\s*user_id\s*,\s*todo_id\s*\)/);
    assert.match(strippedSql, /REFERENCES\s+auth\.users\(id\)\s+ON DELETE CASCADE/);
    assert.match(strippedSql, /ALTER TABLE public\.todo_tombstones ENABLE ROW LEVEL SECURITY/);
    assert.match(strippedSql, /ALTER TABLE public\.todo_tombstones NO FORCE ROW LEVEL SECURITY/);
    assert.match(strippedSql, /CREATE POLICY "todo_tombstones_select_authenticated" ON public\.todo_tombstones[\s\S]*?FOR SELECT[\s\S]*?TO authenticated[\s\S]*?USING\s*\(\s*auth\.uid\(\)\s*=\s*user_id\s*\)/i);
    assert.match(strippedSql, /REVOKE ALL ON TABLE public\.todo_tombstones FROM PUBLIC/);
    assert.match(strippedSql, /REVOKE ALL ON TABLE public\.todo_tombstones FROM anon/);
    assert.match(strippedSql, /REVOKE INSERT,\s*UPDATE,\s*DELETE ON TABLE public\.todo_tombstones FROM authenticated/);
    assert.match(strippedSql, /REVOKE REFERENCES,\s*TRIGGER,\s*TRUNCATE ON TABLE public\.todo_tombstones FROM authenticated/);
    assert.match(strippedSql, /DROP POLICY IF EXISTS "todo_tombstones_insert_authenticated" ON public\.todo_tombstones/);
    assert.match(strippedSql, /DROP POLICY IF EXISTS "todo_tombstones_update_authenticated" ON public\.todo_tombstones/);
    assert.match(strippedSql, /DROP POLICY IF EXISTS "todo_tombstones_delete_authenticated" ON public\.todo_tombstones/);
    assert.doesNotMatch(strippedSql, /CREATE POLICY[^;]*\bFOR\s+(INSERT|UPDATE|DELETE|ALL)\b/i);
    assert.match(strippedSql, /GRANT SELECT\s+ON TABLE public\.todo_tombstones\s+TO authenticated/s);

    // Atomic SECURITY DEFINER RPCs + verified postgres ownership & BYPASSRLS safeguards
    assert.match(strippedSql, /CREATE OR REPLACE FUNCTION public\.delete_todo_with_tombstone\(p_todo_id TEXT\)/);
    assert.match(strippedSql, /CREATE OR REPLACE FUNCTION public\.clear_completed_todos_with_tombstones\(\)/);
    assert.match(strippedSql, /SECURITY DEFINER/);
    assert.match(strippedSql, /SET search_path\s*=\s*pg_catalog,\s*pg_temp/i);
    assert.match(strippedSql, /COALESCE\(auth\.role\(\),\s*''\)\s*<>\s*'authenticated'/);
    assert.match(strippedSql, /ALTER FUNCTION public\.delete_todo_with_tombstone\(TEXT\) OWNER TO postgres;/i);
    assert.match(strippedSql, /ALTER FUNCTION public\.clear_completed_todos_with_tombstones\(\) OWNER TO postgres;/i);
    assert.match(strippedSql, /r\.rolbypassrls/i);
    assert.match(strippedSql, /REVOKE ALL ON FUNCTION public\.delete_todo_with_tombstone\(TEXT\) FROM PUBLIC/i);
    assert.match(strippedSql, /REVOKE ALL ON FUNCTION public\.delete_todo_with_tombstone\(TEXT\) FROM anon/i);
    assert.match(strippedSql, /GRANT EXECUTE ON FUNCTION public\.delete_todo_with_tombstone\(TEXT\) TO authenticated/);
    assert.match(strippedSql, /REVOKE ALL ON FUNCTION public\.clear_completed_todos_with_tombstones\(\) FROM PUBLIC/i);
    assert.match(strippedSql, /REVOKE ALL ON FUNCTION public\.clear_completed_todos_with_tombstones\(\) FROM anon/i);
    assert.match(strippedSql, /GRANT EXECUTE ON FUNCTION public\.clear_completed_todos_with_tombstones\(\) TO authenticated/);

    // Static ACL & privilege inspection checks (PUBLIC checked via aclexplode/acldefault, never has_function_privilege('public', ...))
    assert.doesNotMatch(strippedSql, /has_function_privilege\s*\(\s*'public'/i);
    assert.match(strippedSql, /pg_catalog\.aclexplode\s*\(\s*COALESCE\(\s*v_fn\.proacl\s*,\s*pg_catalog\.acldefault\(\s*'f'\s*,\s*v_fn\.proowner\s*\)\s*\)\s*\)/is);
    assert.match(strippedSql, /acl\.grantee\s*=\s*0/i);
    assert.match(strippedSql, /acl\.privilege_type\s*=\s*'EXECUTE'/i);
    assert.match(strippedSql, /pg_catalog\.has_function_privilege\('anon',\s*v_fn\.oid,\s*'EXECUTE'\)/i);
    assert.match(strippedSql, /pg_catalog\.has_function_privilege\('authenticated',\s*v_fn\.oid,\s*'EXECUTE'\)/i);
  });

  test('9. High 1 — Supabase atomic deletion RPC & fail-closed tombstone verification on DB/network/RLS errors', async () => {
    const db = createMultiTableSupabaseMock();
    const rpcCalls = [];
    db.client.rpc = async (fnName, params = {}) => {
      rpcCalls.push({ fnName, params });
      if (fnName === 'delete_todo_with_tombstone') {
        const row = db.todosTable.get(params.p_todo_id);
        if (!row || row.user_id !== userAId) return { data: false, error: null };
        db.todosTable.delete(params.p_todo_id);
        db.tombstonesTable.set(`${userAId}::${params.p_todo_id}`, {
          user_id: userAId,
          todo_id: params.p_todo_id,
          deleted_at: new Date().toISOString()
        });
        return { data: true, error: null };
      }
      if (fnName === 'clear_completed_todos_with_tombstones') {
        let cleared = 0;
        for (const [id, row] of Array.from(db.todosTable.entries())) {
          if (row.user_id === userAId && row.completed === true) {
            db.todosTable.delete(id);
            db.tombstonesTable.set(`${userAId}::${id}`, {
              user_id: userAId,
              todo_id: id,
              deleted_at: new Date().toISOString()
            });
            cleared++;
          }
        }
        return { data: cleared, error: null };
      }
      return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fnName}` } };
    };

    const adapter = new SupabaseStorageAdapter(db.client);
    await adapter.createTask({ id: 'atomic-todo-1', title: 'Atomic Single' }, userAId);
    await adapter.createTask({ id: 'atomic-comp-1', title: 'Atomic Completed', completed: true }, userAId);

    // Single atomic RPC deletion
    assert.strictEqual(await adapter.deleteTask('atomic-todo-1', userAId), true);
    assert.strictEqual(rpcCalls.some(c => c.fnName === 'delete_todo_with_tombstone' && c.params.p_todo_id === 'atomic-todo-1'), true);
    assert.strictEqual(db.todosTable.has('atomic-todo-1'), false);
    assert.strictEqual(db.tombstonesTable.has(`${userAId}::atomic-todo-1`), true);

    // Bulk atomic RPC clearCompleted
    assert.strictEqual(await adapter.clearCompleted(userAId), 1);
    assert.strictEqual(rpcCalls.some(c => c.fnName === 'clear_completed_todos_with_tombstones'), true);
    assert.strictEqual(db.todosTable.has('atomic-comp-1'), false);
    assert.strictEqual(db.tombstonesTable.has(`${userAId}::atomic-comp-1`), true);

    // Transient RPC failure fails closed (does NOT silently delete or fall back when table/RPC failure occurs)
    db.client.rpc = async () => ({ data: null, error: { code: '08006', message: 'connection failure' } });
    await adapter.createTask({ id: 'fail-closed-del', title: 'Stay Intact On Err' }, userAId);
    await assert.rejects(() => adapter.deleteTask('fail-closed-del', userAId));
    assert.strictEqual(db.todosTable.has('fail-closed-del'), true);

    // Fail-closed on transient tombstone read error inside createTask()
    const flakyClient = {
      from: (tableName) => {
        if (tableName === 'todo_tombstones') {
          const errRes = { data: null, error: { code: '42501', message: 'permission denied for table todo_tombstones' } };
          const chain = {
            select: () => chain,
            upsert: async () => errRes,
            eq: () => chain,
            then: (resolve) => resolve(errRes)
          };
          return chain;
        }
        return db.client.from(tableName);
      }
    };
    const failClosedAdapter = new SupabaseStorageAdapter(flakyClient);
    await assert.rejects(
      () => failClosedAdapter.createTask({ id: 'blocked-when-tombstone-errors', title: 'Should Not Create' }, userAId),
      (err) => err && err.statusCode === 503
    );
    assert.strictEqual(db.todosTable.has('blocked-when-tombstone-errors'), false);
  });

  test('10. High 1 — FirestoreStorageAdapter fails closed on tombstone verification/write errors and deletes atomically via batch()', async () => {
    const collections = new Map();
    const getStore = (name) => {
      if (!collections.has(name)) collections.set(name, new Map());
      return collections.get(name);
    };
    let injectTombstoneReadError = false;
    let injectTombstoneWriteError = false;
    let batchCommits = 0;

    const firestoreMock = {
      collection: (name) => {
        const store = getStore(name);
        return {
          path: name,
          doc: (docId) => ({
            _col: name,
            _id: docId,
            get: async () => {
              if (name === 'todos_tombstones' && injectTombstoneReadError) {
                throw new Error('Firestore 14 UNAVAILABLE: transient lookup error');
              }
              return { exists: store.has(docId), data: () => store.get(docId) };
            },
            set: async (data) => {
              if (name === 'todos_tombstones' && injectTombstoneWriteError) {
                throw new Error('Firestore PERMISSION_DENIED on tombstone write');
              }
              store.set(docId, Object.assign({ id: docId }, data));
            },
            delete: async () => { store.delete(docId); }
          }),
          where: (field, _op, val) => ({
            get: async () => {
              const docs = [];
              for (const [id, data] of store.entries()) {
                if (data[field] === val) docs.push({ id, ref: { _col: name, _id: id }, data: () => data });
              }
              return { empty: docs.length === 0, size: docs.length, docs };
            }
          })
        };
      },
      batch: () => {
        const ops = [];
        return {
          delete: (ref) => ops.push({ type: 'delete', ref }),
          set: (ref, data) => ops.push({ type: 'set', ref, data }),
          commit: async () => {
            batchCommits++;
            for (const op of ops) {
              const s = getStore(op.ref._col);
              if (op.type === 'delete') s.delete(op.ref._id);
              if (op.type === 'set') s.set(op.ref._id, Object.assign({ id: op.ref._id }, op.data));
            }
          }
        };
      }
    };

    const fsAdapter = new FirestoreStorageAdapter(firestoreMock);
    await fsAdapter.createTask({ id: 'fs-atomic-1', title: 'Firestore Atomic' }, userAId);
    assert.strictEqual(await fsAdapter.deleteTask('fs-atomic-1', userAId), true);
    assert.strictEqual(batchCommits, 1);
    assert.strictEqual(getStore('todos').has('fs-atomic-1'), false);
    assert.strictEqual(getStore('todos_tombstones').has(`${userAId}__fs-atomic-1`), true);

    // Tombstone lookup failure blocks task creation (fail-closed)
    injectTombstoneReadError = true;
    await assert.rejects(
      () => fsAdapter.createTask({ id: 'fs-blocked-on-err', title: 'Should Fail' }, userAId),
      (err) => err && err.statusCode === 503
    );
    assert.strictEqual(getStore('todos').has('fs-blocked-on-err'), false);

    // Tombstone write failure propagates instead of returning null
    injectTombstoneReadError = false;
    injectTombstoneWriteError = true;
    await assert.rejects(
      () => fsAdapter.recordTombstone('fs-write-err', userAId),
      (err) => err && err.statusCode === 503
    );
  });

  test('11. High 2 — fetchTodos reads local tombstones AFTER awaiting server tombstones so a mid-fetch deletion is never resurrected', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'mid-fetch-del-1', title: 'Delete During Fetch' }
    });
    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'mid-fetch-keep-2', title: 'Keep During Fetch' }
    });

    let releaseTombstonesFetch;
    const tombstonesFetchPaused = new Promise((resolve) => {
      releaseTombstonesFetch = resolve;
    });
    let tombstonesRequestStarted;
    const tombstonesRequestStartedPromise = new Promise((resolve) => {
      tombstonesRequestStarted = resolve;
    });

    const bridgeFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'GET' && parsedPath === '/api/todos/tombstones') {
        tombstonesRequestStarted();
        await tombstonesFetchPaused;
        return { ok: true, status: 200, json: async () => ({ tombstones: [] }) };
      }
      const res = await mockHttpRequest(serverApp, {
        method,
        url: parsedPath,
        headers: opts.headers || {},
        body: opts.body ? JSON.parse(opts.body) : undefined
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    };

    const dev = createClientDevice({ apiFetch: bridgeFetch });
    dev.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    dev.app.state.userToken = tokA;

    const fetchPromise = dev.app.fetchTodos();
    await tombstonesRequestStartedPromise;

    // Simulate user deleting mid-fetch-del-1 locally while GET /api/todos/tombstones is suspended
    dev.app.state.todos = [
      { id: 'mid-fetch-del-1', title: 'Delete During Fetch' },
      { id: 'mid-fetch-keep-2', title: 'Keep During Fetch' }
    ];
    const delPromise = dev.app.permanentlyDeleteTodoRecord('mid-fetch-del-1', { notify: false });
    await delPromise;

    // Now resume the stale tombstone response ({ tombstones: [] })
    releaseTombstonesFetch();
    await fetchPromise;

    assert.strictEqual(dev.app.state.todos.some(t => t.id === 'mid-fetch-del-1'), false);
    assert.strictEqual(dev.app.state.todos.some(t => t.id === 'mid-fetch-keep-2'), true);
    const cached = JSON.parse(dev.localMap.get(`taskly_todos_cache_${userAId}`) || '[]');
    assert.strictEqual(cached.some(t => t.id === 'mid-fetch-del-1'), false);
    assert.strictEqual(dev.app.TasklyTodoBackups.isTombstoned('mid-fetch-del-1', userAId), true);
  });

  test('12. Medium 3 — handleAddTask offline catch re-checks tombstone after concurrent delete and never enqueues isNew upsert', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    let rejectPostAsOffline;
    let postStartedResolve;
    const postStartedPromise = new Promise((resolve) => { postStartedResolve = resolve; });

    const bridgeFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'POST' && parsedPath === '/api/todos') {
        postStartedResolve(JSON.parse(opts.body));
        await new Promise((_, reject) => { rejectPostAsOffline = reject; });
      }
      const res = await mockHttpRequest(serverApp, {
        method,
        url: parsedPath,
        headers: opts.headers || {},
        body: opts.body ? JSON.parse(opts.body) : undefined
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    };

    const dev = createClientDevice({ apiFetch: bridgeFetch });
    const inputs = {
      'add-title': { value: 'Offline Race Task' },
      'add-desc': { value: '' },
      'add-due-date': { value: '2099-09-01' },
      'add-time': { value: '09:00' },
      'add-reminder': { checked: false },
      'add-task-category': { value: 'Personal' },
      'input-new-custom-category': { value: '', offsetParent: null }
    };
    global.document = {
      getElementById: (id) => inputs[id] || null,
      querySelector: () => null,
      querySelectorAll: () => []
    };

    dev.app.state.user = { id: userAId, email: 'alice@taskly.app', name: 'Alice' };
    dev.app.state.userToken = tokA;

    const addPromise = dev.app.handleAddTask({ preventDefault: () => {} });
    const postedBody = await postStartedPromise;
    const tempId = postedBody.id;
    assert.ok(tempId);

    // User deletes the optimistic task while POST is in flight; DELETE waits for createPromise before completing
    const deletePromise = dev.app.permanentlyDeleteTodoRecord(tempId, { notify: false });
    assert.strictEqual(dev.app.TasklyTodoBackups.isTombstoned(tempId, userAId), true);

    // Network drops offline so POST rejects with TypeError('Failed to fetch')
    rejectPostAsOffline(new TypeError('Failed to fetch'));
    await addPromise;
    await deletePromise;

    assert.strictEqual(dev.app.TasklyTodoBackups.isTombstoned(tempId, userAId), true);
    const pending = dev.app.TasklyTodoBackups.readPendingOps(userAId);
    assert.strictEqual(pending.some(op => String(op.id) === String(tempId) && op.op === 'upsert'), false);
    assert.strictEqual(dev.app.state.todos.some(t => String(t.id) === String(tempId)), false);
    const cached = JSON.parse(dev.localMap.get(`taskly_todos_cache_${userAId}`) || '[]');
    assert.strictEqual(cached.some(t => String(t.id) === String(tempId)), false);
  });

  test('13. Medium 4 — HTTP 409 conflicted isNew op is quarantined with error state, stops retrying, and preserves valid queue entries', async () => {
    const db = createMultiTableSupabaseMock();
    setStorage(new SupabaseStorageAdapter(db.client), 'supabase');

    // User A owns 'foreign-collision-id' and 'alice-valid-id'
    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` },
      body: { id: 'foreign-collision-id', title: 'Alice Original Owner' }
    });

    // User B already has one valid synced task
    await mockHttpRequest(serverApp, {
      method: 'POST', url: '/api/todos', headers: { Authorization: `Bearer ${tokB}` },
      body: { id: 'bob-existing-valid', title: 'Bob Valid Existing' }
    });

    const bobCalls = [];
    const bobFetch = async (url, opts = {}) => {
      const parsedPath = String(url).replace(/^https?:\/\/[^/]+/, '');
      const method = (opts.method || 'GET').toUpperCase();
      bobCalls.push(`${method} ${parsedPath}:${opts.body ? JSON.parse(opts.body).id : ''}`);
      const res = await mockHttpRequest(serverApp, {
        method,
        url: parsedPath,
        headers: opts.headers || {},
        body: opts.body ? JSON.parse(opts.body) : undefined
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    };

    const devB = createClientDevice({ apiFetch: bobFetch });
    devB.app.state.user = { id: userBId, email: 'bob@taskly.app', name: 'Bob' };
    devB.app.state.userToken = tokB;

    // Bob goes offline and queues 3 ops: (1) valid edit, (2) conflicted isNew ID owned by Alice, (3) valid new task
    devB.setOffline(true);
    devB.app.TasklyTodoBackups.enqueuePendingOp(
      'bob-existing-valid',
      'upsert',
      { id: 'bob-existing-valid', title: 'Bob Valid Updated Offline', completed: false, createdAt: '2026-12-04T01:00:00Z' },
      userBId
    );
    devB.app.TasklyTodoBackups.enqueuePendingOp(
      'foreign-collision-id',
      'upsert',
      { id: 'foreign-collision-id', title: 'Bob Conflicted Create', completed: false, createdAt: '2026-12-04T01:01:00Z' },
      userBId,
      { isNew: true }
    );
    devB.app.TasklyTodoBackups.enqueuePendingOp(
      'bob-valid-new-2',
      'upsert',
      { id: 'bob-valid-new-2', title: 'Bob Valid New Task', completed: false, createdAt: '2026-12-04T01:02:00Z' },
      userBId,
      { isNew: true }
    );

    // Reconnect and flush
    devB.setOffline(false);
    bobCalls.length = 0;
    const firstFlush = await devB.app.TasklyTodoBackups.flushPendingOps(userBId);
    assert.strictEqual(firstFlush.flushed, 2);
    assert.strictEqual(firstFlush.remaining, 0);
    assert.strictEqual(firstFlush.quarantined, 1);

    // Verify conflicted op was quarantined with clear 409 metadata and NOT left in pendingOps
    assert.strictEqual(devB.app.TasklyTodoBackups.readPendingOps(userBId).length, 0);
    const quarantined = devB.app.TasklyTodoBackups.readQuarantinedOps(userBId);
    assert.strictEqual(quarantined.length, 1);
    assert.strictEqual(quarantined[0].id, 'foreign-collision-id');
    assert.strictEqual(quarantined[0].status, 409);
    assert.ok(quarantined[0].error);
    assert.strictEqual(devB.app.state.lastSyncConflict.id, 'foreign-collision-id');
    assert.strictEqual(devB.app.state.lastSyncConflict.status, 409);

    // Second flush must NOT retry the conflicted op
    bobCalls.length = 0;
    const secondFlush = await devB.app.TasklyTodoBackups.flushPendingOps(userBId);
    assert.strictEqual(secondFlush.remaining, 0);
    assert.strictEqual(bobCalls.length, 0);

    // Valid tasks sync cleanly on fetchTodos without resurrecting or losing Bob's valid tasks
    await devB.app.fetchTodos();
    const bobIds = devB.app.state.todos.map(t => t.id).sort();
    assert.deepStrictEqual(bobIds, ['bob-existing-valid', 'bob-valid-new-2']);
    assert.strictEqual(devB.app.state.todos.find(t => t.id === 'bob-existing-valid').title, 'Bob Valid Updated Offline');
    // Alice's row stays intact
    const aliceGet = await mockHttpRequest(serverApp, {
      method: 'GET', url: '/api/todos', headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.strictEqual(aliceGet.body.find(t => t.id === 'foreign-collision-id').title, 'Alice Original Owner');
  });

  test('14. Final security hardening of 012_todo_tombstones.sql: staging lock, schema/PK/FK/index/RLS/privilege/RPC verification, tenant isolation & idempotency', () => {
    const raw012 = fs.readFileSync(MIGRATION_012_PATH, 'utf8');
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const sql012 = stripSqlComments(raw012);

    // 1. Static staging protection & documentation checks
    assert.match(raw012, /dhuxdiqtxdogsmdbgpzd/);
    assert.match(raw012, /liucmamlownxfshnaxtc/);
    assert.match(raw012, /operator assertions? within the[\s\S]*NOT authoritatively prove/i);
    assert.doesNotMatch(raw012, /(postgres:\/\/|postgresql:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sbp_)/i);
    assert.match(sql012, /\bBEGIN;\s*SET LOCAL taskly\.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';/i);

    // 2. Table, PK, FK, Index, Policy, ACL & RPC return-type guards
    assert.match(sql012, /Primary key on public\.todo_tombstones expected validated \(user_id, todo_id\)/);
    assert.match(sql012, /c\.confdeltype = 'c'[\s\S]*fn\.nspname = 'auth'[\s\S]*ft\.relname = 'users'[\s\S]*fa\.attname = 'id'/);
    assert.match(sql012, /am\.amname[\s\S]*JOIN pg_catalog\.pg_am am ON am\.oid = c\.relam[\s\S]*c\.relname = 'idx_todo_tombstones_user_deleted_at'[\s\S]*v_idx_am IS DISTINCT FROM 'btree'[\s\S]*v_idx_unique IS DISTINCT FROM FALSE/);
    assert.match(sql012, /v_rls_enabled IS DISTINCT FROM TRUE OR v_rls_forced IS DISTINCT FROM FALSE/);
    assert.match(sql012, /v_policy_count IS DISTINCT FROM 1 OR v_unexpected_policies IS NOT NULL/);
    assert.match(sql012, /v_auth_privs IS DISTINCT FROM ARRAY\['SELECT'\]::TEXT\[\][\s\S]*v_grantable_cnt > 0[\s\S]*v_forbidden_auth_cnt > 0[\s\S]*v_unauth_cnt > 0/);
    assert.match(sql012, /BOOL_OR\(r\.rolname = 'authenticated' AND acl\.privilege_type = 'EXECUTE'\)[\s\S]*acl\.grantee <> v_fn\.proowner[\s\S]*COALESCE\(r\.rolname, ''\) <> 'authenticated'[\s\S]*IF v_unexpected_fn_grantees IS NOT NULL[\s\S]*IF NOT v_auth_has_direct_execute/);
    assert.match(sql012, /v_expected_ret := 'boolean'::regtype[\s\S]*v_expected_ret := 'integer'::regtype/);

    // Static ordering check: PUBLIC/anon/service_role revocations and authenticated EXECUTE grants execute after function creation + OWNER TO postgres and before final ACL verification
    const createFnEnd = sql012.lastIndexOf('ALTER FUNCTION public.clear_completed_todos_with_tombstones() OWNER TO postgres;');
    const finalAclCheckStart = sql012.indexOf('FOREACH v_sig IN ARRAY v_expected_sigs LOOP');
    assert.ok(createFnEnd > -1 && finalAclCheckStart > createFnEnd, 'Expected OWNER TO postgres statements before final ACL verification');
    const grantRevokeBlock = sql012.slice(createFnEnd, finalAclCheckStart);
    for (const sig of [
      'public\\.delete_todo_with_tombstone\\(TEXT\\)',
      'public\\.clear_completed_todos_with_tombstones\\(\\)'
    ]) {
      assert.match(grantRevokeBlock, new RegExp(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC;`, 'i'));
      assert.match(grantRevokeBlock, new RegExp(`REVOKE ALL ON FUNCTION ${sig} FROM anon;`, 'i'));
      assert.match(grantRevokeBlock, new RegExp(`REVOKE EXECUTE ON FUNCTION ${sig} FROM service_role;`, 'i'));
      assert.match(grantRevokeBlock, new RegExp(`GRANT EXECUTE ON FUNCTION ${sig} TO authenticated;`, 'i'));
    }

    // Table privilege lockdown ordering check: REVOKE ALL PRIVILEGES precedes GRANT SELECT TO authenticated
    assert.match(
      sql012,
      /REVOKE ALL PRIVILEGES ON TABLE public\.todo_tombstones FROM authenticated;\s*GRANT SELECT\s+ON TABLE public\.todo_tombstones\s+TO authenticated;/is
    );
    assert.match(sql012, /privilege_type <> 'SELECT'/);

    // 3. Deterministic simulation of Migration 012 checks + atomic RPC execution
    const EXPECTED_REF = 'dhuxdiqtxdogsmdbgpzd';
    const FORBIDDEN_PROD = 'liucmamlownxfshnaxtc';
    const clean = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

    const simulateMigration012 = (state) => {
      const next = structuredClone(state);
      // Staging operator assertion & env guard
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

      // Table & columns
      if (!next.tableExists) {
        next.tableExists = true;
        next.tableRelkind = 'r';
        next.columns = {
          user_id: { udt: 'uuid', nullable: 'NO', defaultValue: null },
          todo_id: { udt: 'text', nullable: 'NO', defaultValue: null },
          deleted_at: { udt: 'timestamptz', nullable: 'NO', defaultValue: 'now()' }
        };
        next.pk = { validated: true, cols: ['user_id', 'todo_id'] };
        next.fk = { name: 'fk_todo_tombstones_user', contype: 'f', validated: true, deltype: 'c', localCols: ['user_id'], target: 'auth.users(id)' };
      }
      if (next.tableRelkind !== 'r') throw new Error('BAD_RELKIND');

      const expectedCols = [
        ['user_id', 'uuid', 'NO', null],
        ['todo_id', 'text', 'NO', null],
        ['deleted_at', 'timestamptz', 'NO', 'now()']
      ];
      for (const [colName, expUdt, expNullable, expDef] of expectedCols) {
        const col = next.columns?.[colName];
        const defNorm = col?.defaultValue == null
          ? null
          : String(col.defaultValue).replace(/\s*::\s*(uuid|text|timestamptz|timestamp with time zone)\s*/gi, '').trim().toLowerCase();
        if (!col || col.udt !== expUdt || col.nullable !== expNullable
            || (expDef === null && defNorm !== null && defNorm !== 'null')
            || (expDef !== null && defNorm !== expDef)) {
          throw new Error(`COLUMN_CONFLICT:${colName}`);
        }
      }
      if (!next.pk || next.pk.validated !== true || (next.pk.cols || []).join(',') !== 'user_id,todo_id') {
        throw new Error('PK_CONFLICT');
      }
      if (!next.fk || next.fk.name !== 'fk_todo_tombstones_user' || next.fk.contype !== 'f'
          || next.fk.validated !== true || next.fk.deltype !== 'c'
          || (next.fk.localCols || []).join(',') !== 'user_id' || next.fk.target !== 'auth.users(id)') {
        throw new Error('FK_CONFLICT');
      }

      // Index
      const idx = next.index;
      if (!idx || idx.table !== 'todo_tombstones' || idx.am !== 'btree'
          || !idx.valid || !idx.ready || idx.unique || idx.primary
          || idx.hasExpr || idx.hasPred || idx.nkeyatts !== 2 || idx.natts !== 2
          || (idx.cols || []).join(',') !== 'user_id,deleted_at'
          || (idx.descFlags || []).join(',') !== 'false,true') {
        throw new Error('INDEX_CONFLICT');
      }

      // RLS & Policy
      if (next.rlsEnabled !== true || next.rlsForced !== false) {
        throw new Error('RLS_STATE_CONFLICT');
      }
      const pols = next.policies || [];
      if (pols.length !== 1 || pols[0].name !== 'todo_tombstones_select_authenticated') {
        throw new Error('POLICY_CONFLICT');
      }
      const p = pols[0];
      const qNorm = String(p.qual || '').toLowerCase().replace(/["\s]/g, '');
      if (p.permissive !== 'PERMISSIVE' || p.cmd !== 'SELECT'
          || (p.roles || []).join(',') !== 'authenticated'
          || !/^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$/.test(qNorm)
          || p.withCheck != null) {
        throw new Error('POLICY_DEF_CONFLICT');
      }

      // Table ACLs (simulate REVOKE ALL PRIVILEGES + GRANT SELECT when pre-existing/default privs present)
      const acl = next.tableAcl || {};
      if (acl.applyRevokeAllThenSelect) {
        acl.authenticated = ['SELECT'];
      }
      if ((acl.authenticated || []).slice().sort().join(',') !== 'SELECT'
          || (acl.grantableCount || 0) > 0
          || (acl.unauthCount || 0) > 0) {
        throw new Error('TABLE_PRIVILEGE_CONFLICT');
      }

      // RPC creation/revocation simulation + fail-closed verification
      const reqRpcs = [
        ['public.delete_todo_with_tombstone(text)', 'boolean', 1],
        ['public.clear_completed_todos_with_tombstones()', 'integer', 0]
      ];
      for (const [sig, retType, nargs] of reqRpcs) {
        const fn = next.rpcs?.[sig];
        if (!fn) throw new Error(`MISSING_RPC:${sig}`);
        if (fn.applySupabaseDefaultGrants) {
          // Simulate Supabase default function privileges on creation, followed by Migration 012 REVOKE/GRANT sequence
          const afterRevokes = new Set(['postgres', 'PUBLIC', 'anon', 'authenticated', 'service_role']);
          afterRevokes.delete('PUBLIC');
          afterRevokes.delete('anon');
          afterRevokes.delete('service_role');
          afterRevokes.add('authenticated');
          fn.proaclGrantees = Array.from(afterRevokes);
          fn.publicExec = false;
          fn.anonExec = false;
          fn.authExec = true;
        }
        if (fn.prokind !== 'f' || fn.nargs !== nargs || fn.rettype !== retType) {
          throw new Error(`RPC_SIGNATURE_CONFLICT:${sig}`);
        }
        if (fn.owner !== 'postgres') throw new Error(`RPC_OWNER_CONFLICT:${sig}`);
        if (fn.ownerBypassRls !== true) throw new Error(`RPC_BYPASSRLS_MISSING:${sig}`);
        if (fn.secdef !== true) throw new Error(`RPC_SECDEF_MISSING:${sig}`);
        if (String(fn.searchPath || '').replace(/\s+/g, '') !== 'search_path=pg_catalog,pg_temp') {
          throw new Error(`RPC_SEARCH_PATH_CONFLICT:${sig}`);
        }
        if (fn.publicExec || fn.anonExec) {
          throw new Error(`RPC_PRIVILEGE_CONFLICT:${sig}`);
        }
        const explicitGrantees = fn.proaclGrantees || [];
        const unexpectedGrantees = explicitGrantees.filter((g) => g !== fn.owner && g !== 'authenticated');
        if (unexpectedGrantees.length > 0) {
          throw new Error(`RPC_UNEXPECTED_GRANTEE:${sig}:${unexpectedGrantees.join(',')}`);
        }
        if (!explicitGrantees.includes('authenticated')) {
          throw new Error(`RPC_AUTH_DIRECT_GRANT_MISSING:${sig}`);
        }
        if (!fn.authExec) {
          throw new Error(`RPC_PRIVILEGE_CONFLICT:${sig}`);
        }
      }

      next.reloadedSchema = true;
      return next;
    };

    const validState = () => ({
      settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd' },
      tableExists: true,
      tableRelkind: 'r',
      columns: {
        user_id: { udt: 'uuid', nullable: 'NO', defaultValue: null },
        todo_id: { udt: 'text', nullable: 'NO', defaultValue: null },
        deleted_at: { udt: 'timestamptz', nullable: 'NO', defaultValue: 'now()' }
      },
      pk: { validated: true, cols: ['user_id', 'todo_id'] },
      fk: { name: 'fk_todo_tombstones_user', contype: 'f', validated: true, deltype: 'c', localCols: ['user_id'], target: 'auth.users(id)' },
      index: {
        table: 'todo_tombstones',
        am: 'btree',
        valid: true,
        ready: true,
        unique: false,
        primary: false,
        hasExpr: false,
        hasPred: false,
        nkeyatts: 2,
        natts: 2,
        cols: ['user_id', 'deleted_at'],
        descFlags: [false, true]
      },
      rlsEnabled: true,
      rlsForced: false,
      policies: [
        { name: 'todo_tombstones_select_authenticated', permissive: 'PERMISSIVE', cmd: 'SELECT', roles: ['authenticated'], qual: '(auth.uid() = user_id)', withCheck: null }
      ],
      tableAcl: { authenticated: ['SELECT'], grantableCount: 0, unauthCount: 0 },
      rpcs: {
        'public.delete_todo_with_tombstone(text)': {
          prokind: 'f', nargs: 1, rettype: 'boolean', owner: 'postgres', ownerBypassRls: true, secdef: true,
          searchPath: 'search_path=pg_catalog, pg_temp', publicExec: false, anonExec: false, authExec: true,
          proaclGrantees: ['postgres', 'authenticated']
        },
        'public.clear_completed_todos_with_tombstones()': {
          prokind: 'f', nargs: 0, rettype: 'integer', owner: 'postgres', ownerBypassRls: true, secdef: true,
          searchPath: 'search_path=pg_catalog, pg_temp', publicExec: false, anonExec: false, authExec: true,
          proaclGrantees: ['postgres', 'authenticated']
        }
      }
    });

    // Wrong staging assertions
    assert.throws(() => simulateMigration012({ ...validState(), settings: {} }), /MISSING_PROJECT_ASSERTION/);
    assert.throws(() => simulateMigration012({ ...validState(), settings: { 'taskly.target_project_ref': 'liucmamlownxfshnaxtc' } }), /FORBIDDEN_PRODUCTION_REF/);
    assert.throws(() => simulateMigration012({ ...validState(), settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'supabase.project_ref': 'wrong' } }), /PROJECT_ASSERTION_MISMATCH/);
    assert.throws(() => simulateMigration012({ ...validState(), settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'taskly.env': 'production' } }), /ENV_LOCK_REJECTED/);

    // Conflicting table schema, PK, and FK
    const badCol = validState();
    badCol.columns.todo_id.udt = 'uuid';
    assert.throws(() => simulateMigration012(badCol), /COLUMN_CONFLICT:todo_id/);

    const badDefault = validState();
    badDefault.columns.deleted_at.defaultValue = null;
    assert.throws(() => simulateMigration012(badDefault), /COLUMN_CONFLICT:deleted_at/);

    const swappedPk = validState();
    swappedPk.pk.cols = ['todo_id', 'user_id'];
    assert.throws(() => simulateMigration012(swappedPk), /PK_CONFLICT/);

    const nonCascadeFk = validState();
    nonCascadeFk.fk.deltype = 'r';
    assert.throws(() => simulateMigration012(nonCascadeFk), /FK_CONFLICT/);

    // Unexpected additional RLS policy (permissive or restrictive) & FORCE RLS
    const extraPolicy = validState();
    extraPolicy.policies.push({ name: 'extra_restrictive', permissive: 'RESTRICTIVE', cmd: 'SELECT', roles: ['authenticated'], qual: 'false', withCheck: null });
    assert.throws(() => simulateMigration012(extraPolicy), /POLICY_CONFLICT/);

    const forcedRls = validState();
    forcedRls.rlsForced = true;
    assert.throws(() => simulateMigration012(forcedRls), /RLS_STATE_CONFLICT/);

    // Conflicting same-name index (non-btree, unique, wrong sort direction)
    const hashIdx = validState();
    hashIdx.index.am = 'hash';
    assert.throws(() => simulateMigration012(hashIdx), /INDEX_CONFLICT/);

    const uniqueIdx = validState();
    uniqueIdx.index.unique = true;
    assert.throws(() => simulateMigration012(uniqueIdx), /INDEX_CONFLICT/);

    const ascIdx = validState();
    ascIdx.index.descFlags = [false, false];
    assert.throws(() => simulateMigration012(ascIdx), /INDEX_CONFLICT/);

    // Incorrect table & function privileges (including PostgreSQL 17 MAINTAIN)
    const maintainPriv = validState();
    maintainPriv.tableAcl.authenticated = ['MAINTAIN', 'SELECT'];
    assert.throws(() => simulateMigration012(maintainPriv), /TABLE_PRIVILEGE_CONFLICT/);

    const revokeAllClearsMaintain = validState();
    revokeAllClearsMaintain.tableAcl.authenticated = ['INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'];
    revokeAllClearsMaintain.tableAcl.applyRevokeAllThenSelect = true;
    const revokeAllResult = simulateMigration012(revokeAllClearsMaintain);
    assert.deepStrictEqual(revokeAllResult.tableAcl.authenticated, ['SELECT']);

    const insertPriv = validState();
    insertPriv.tableAcl.authenticated = ['INSERT', 'SELECT'];
    assert.throws(() => simulateMigration012(insertPriv), /TABLE_PRIVILEGE_CONFLICT/);

    const anonTablePriv = validState();
    anonTablePriv.tableAcl.unauthCount = 1;
    assert.throws(() => simulateMigration012(anonTablePriv), /TABLE_PRIVILEGE_CONFLICT/);

    const anonRpcPriv = validState();
    anonRpcPriv.rpcs['public.delete_todo_with_tombstone(text)'].anonExec = true;
    assert.throws(() => simulateMigration012(anonRpcPriv), /RPC_PRIVILEGE_CONFLICT/);

    const publicRpcPriv = validState();
    publicRpcPriv.rpcs['public.clear_completed_todos_with_tombstones()'].publicExec = true;
    assert.throws(() => simulateMigration012(publicRpcPriv), /RPC_PRIVILEGE_CONFLICT/);

    // Unexpected explicit role grants & inherited-only authenticated EXECUTE in proacl
    const unexpectedRoleRpc = validState();
    unexpectedRoleRpc.rpcs['public.delete_todo_with_tombstone(text)'].proaclGrantees = ['postgres', 'authenticated', 'service_role'];
    assert.throws(() => simulateMigration012(unexpectedRoleRpc), /RPC_UNEXPECTED_GRANTEE:public\.delete_todo_with_tombstone\(text\):service_role/);

    const serviceRoleClearRpc = validState();
    serviceRoleClearRpc.rpcs['public.clear_completed_todos_with_tombstones()'].proaclGrantees = ['postgres', 'authenticated', 'service_role'];
    assert.throws(() => simulateMigration012(serviceRoleClearRpc), /RPC_UNEXPECTED_GRANTEE:public\.clear_completed_todos_with_tombstones\(\):service_role/);

    const customRoleRpc = validState();
    customRoleRpc.rpcs['public.delete_todo_with_tombstone(text)'].proaclGrantees = ['postgres', 'authenticated', 'custom_reporter_role'];
    assert.throws(() => simulateMigration012(customRoleRpc), /RPC_UNEXPECTED_GRANTEE:public\.delete_todo_with_tombstone\(text\):custom_reporter_role/);

    // Supabase default grants on creation are stripped cleanly for service_role/PUBLIC/anon leaving owner + authenticated only
    const supabaseDefaultsState = validState();
    supabaseDefaultsState.rpcs['public.delete_todo_with_tombstone(text)'].applySupabaseDefaultGrants = true;
    supabaseDefaultsState.rpcs['public.clear_completed_todos_with_tombstones()'].applySupabaseDefaultGrants = true;
    const supabaseDefaultsResult = simulateMigration012(supabaseDefaultsState);
    assert.deepStrictEqual(
      supabaseDefaultsResult.rpcs['public.delete_todo_with_tombstone(text)'].proaclGrantees,
      ['postgres', 'authenticated']
    );
    assert.deepStrictEqual(
      supabaseDefaultsResult.rpcs['public.clear_completed_todos_with_tombstones()'].proaclGrantees,
      ['postgres', 'authenticated']
    );

    const parentRoleInheritedRpc = validState();
    parentRoleInheritedRpc.rpcs['public.clear_completed_todos_with_tombstones()'].proaclGrantees = ['postgres', 'parent_role'];
    parentRoleInheritedRpc.rpcs['public.clear_completed_todos_with_tombstones()'].authExec = true;
    assert.throws(() => simulateMigration012(parentRoleInheritedRpc), /RPC_UNEXPECTED_GRANTEE:public\.clear_completed_todos_with_tombstones\(\):parent_role/);

    const inheritedOnlyNoDirectGrant = validState();
    inheritedOnlyNoDirectGrant.rpcs['public.delete_todo_with_tombstone(text)'].proaclGrantees = ['postgres'];
    inheritedOnlyNoDirectGrant.rpcs['public.delete_todo_with_tombstone(text)'].authExec = true;
    assert.throws(() => simulateMigration012(inheritedOnlyNoDirectGrant), /RPC_AUTH_DIRECT_GRANT_MISSING:public\.delete_todo_with_tombstone\(text\)/);

    // RPC ownership, BYPASSRLS & search_path conflicts
    const badOwner = validState();
    badOwner.rpcs['public.delete_todo_with_tombstone(text)'].owner = 'authenticated';
    assert.throws(() => simulateMigration012(badOwner), /RPC_OWNER_CONFLICT/);

    const badSearchPath = validState();
    badSearchPath.rpcs['public.clear_completed_todos_with_tombstones()'].searchPath = 'search_path=public';
    assert.throws(() => simulateMigration012(badSearchPath), /RPC_SEARCH_PATH_CONFLICT/);

    const noBypassRls = validState();
    noBypassRls.rpcs['public.delete_todo_with_tombstone(text)'].ownerBypassRls = false;
    assert.throws(() => simulateMigration012(noBypassRls), /RPC_BYPASSRLS_MISSING/);

    // Idempotent re-execution (initial creation + repeat run)
    const freshState = validState();
    freshState.tableExists = false;
    const run1 = simulateMigration012(freshState);
    assert.strictEqual(run1.reloadedSchema, true);
    const run2 = simulateMigration012(run1);
    assert.strictEqual(run2.reloadedSchema, true);

    // 4. Faithful model of RPC user isolation, repeated deletion, and clear_completed_todos_with_tombstones()
    const todos = [
      { id: 't-a-1', user_id: userAId, completed: false },
      { id: 't-a-done-1', user_id: userAId, completed: true },
      { id: 't-a-done-2', user_id: userAId, completed: true },
      { id: 't-b-1', user_id: userBId, completed: true }
    ];
    const tombstones = new Map();
    const callDeleteRpc = (callerUid, callerRole, pTodoId, nowIso) => {
      if (!callerUid || callerRole !== 'authenticated') throw new Error('42501');
      if (!pTodoId || !pTodoId.trim()) return false;
      const idx = todos.findIndex((r) => r.id === pTodoId && r.user_id === callerUid);
      if (idx === -1) return false;
      todos.splice(idx, 1);
      tombstones.set(`${callerUid}::${pTodoId}`, { user_id: callerUid, todo_id: pTodoId, deleted_at: nowIso });
      return true;
    };
    const callClearCompletedRpc = (callerUid, callerRole, nowIso) => {
      if (!callerUid || callerRole !== 'authenticated') throw new Error('42501');
      let count = 0;
      for (let i = todos.length - 1; i >= 0; i--) {
        if (todos[i].user_id === callerUid && todos[i].completed === true) {
          const id = todos[i].id;
          todos.splice(i, 1);
          tombstones.set(`${callerUid}::${id}`, { user_id: callerUid, todo_id: id, deleted_at: nowIso });
          count++;
        }
      }
      return count;
    };

    // User A cannot delete or tombstone User B's todo
    assert.strictEqual(callDeleteRpc(userAId, 'authenticated', 't-b-1', '2026-12-04T10:00:00Z'), false);
    assert.ok(todos.some((r) => r.id === 't-b-1' && r.user_id === userBId));
    assert.strictEqual(tombstones.has(`${userAId}::t-b-1`), false);
    assert.strictEqual(tombstones.has(`${userBId}::t-b-1`), false);

    // User A single delete + repeated delete returns true then false cleanly without losing tombstone
    assert.strictEqual(callDeleteRpc(userAId, 'authenticated', 't-a-1', '2026-12-04T10:01:00Z'), true);
    assert.strictEqual(callDeleteRpc(userAId, 'authenticated', 't-a-1', '2026-12-04T10:02:00Z'), false);
    assert.strictEqual(tombstones.get(`${userAId}::t-a-1`).deleted_at, '2026-12-04T10:01:00Z');

    // User A clear_completed deletes only Alice's completed rows and creates tombstones without touching Bob's
    assert.strictEqual(callClearCompletedRpc(userAId, 'authenticated', '2026-12-04T10:03:00Z'), 2);
    assert.strictEqual(tombstones.has(`${userAId}::t-a-done-1`), true);
    assert.strictEqual(tombstones.has(`${userAId}::t-a-done-2`), true);
    assert.ok(todos.some((r) => r.id === 't-b-1' && r.user_id === userBId));
    assert.strictEqual(callClearCompletedRpc(userAId, 'authenticated', '2026-12-04T10:04:00Z'), 0);
  });
});
