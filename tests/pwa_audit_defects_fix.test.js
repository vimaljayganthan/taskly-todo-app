const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const APP_JS_PATH = path.join(ROOT_DIR, 'public', 'app.js');
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'public', 'index.html');

function createHarness() {
  const storage = new Map();
  global.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
    key: (idx) => Array.from(storage.keys())[idx] || null,
    get length() { return storage.size; }
  };

  const sessionMap = new Map();
  global.sessionStorage = {
    getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
    setItem: (k, v) => sessionMap.set(k, String(v)),
    removeItem: (k) => sessionMap.delete(k),
    clear: () => sessionMap.clear(),
    key: (idx) => Array.from(sessionMap.keys())[idx] || null,
    get length() { return sessionMap.size; }
  };

  const elements = new Map();
  const makeEl = (id = '', tag = 'div') => {
    const attrs = {};
    const children = [];
    const el = {
      id,
      tagName: tag.toUpperCase(),
      children,
      className: '',
      textContent: '',
      innerHTML: '',
      value: '',
      style: {},
      dataset: {},
      classList: {
        classes: new Set(),
        add(...c) { c.forEach((x) => this.classes.add(x)); },
        remove(...c) { c.forEach((x) => this.classes.delete(x)); },
        toggle(c, force) {
          if (force === undefined) {
            if (this.classes.has(c)) this.classes.delete(c);
            else this.classes.add(c);
          } else if (force) this.classes.add(c);
          else this.classes.delete(c);
        },
        contains(c) { return this.classes.has(c); }
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k] || null; },
      removeAttribute(k) { delete attrs[k]; },
      appendChild(ch) { children.push(ch); return ch; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {}
    };
    return el;
  };
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  global.document = {
    body: makeEl('body', 'body'),
    visibilityState: 'visible',
    activeElement: null,
    getElementById: (id) => getEl(id),
    createElement: (tag) => makeEl('', tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };

  Object.defineProperty(global, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true
  });

  const authCallbacks = [];
  let updateUserBehavior = async (payload) => ({
    data: { user: { id: 'u1', user_metadata: payload.data } },
    error: null
  });
  let currentSession = null;
  let updateUserCalls = 0;
  let getUserCalls = 0;
  const mockSupabaseClient = {
    auth: {
      getSession: async () => ({ data: { session: currentSession }, error: null }),
      getUser: async () => {
        getUserCalls += 1;
        return { data: { user: currentSession?.user || null }, error: null };
      },
      updateUser: async (payload) => {
        updateUserCalls += 1;
        return await updateUserBehavior(payload);
      },
      signOut: async () => {
        currentSession = null;
        return { error: null };
      },
      onAuthStateChange: (cb) => {
        authCallbacks.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      }
    },
    from: () => ({
      select() { return this; },
      eq() { return this; },
      is() { return this; },
      gte() { return this; },
      lte() { return this; },
      limit() { return this; },
      order() { return this; },
      single: async () => ({ data: null, error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
      then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); }
    })
  };

  global.window = {
    location: { protocol: 'https:', origin: 'https://taskly-todo-app-4z1c.vercel.app', hostname: 'taskly-todo-app-4z1c.vercel.app', href: 'https://taskly-todo-app-4z1c.vercel.app/', search: '', hash: '' },
    supabase: {
      createClient: () => mockSupabaseClient
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  delete require.cache[require.resolve(APP_JS_PATH)];
  const app = require(APP_JS_PATH);

  return {
    app,
    storage,
    authCallbacks,
    mockSupabaseClient,
    setCurrentSession(s) { currentSession = s; },
    setUpdateUserBehavior(fn) { updateUserBehavior = fn; },
    getCounts() { return { updateUserCalls, getUserCalls }; },
    resetCounts() { updateUserCalls = 0; getUserCalls = 0; }
  };
}

describe('Taskly PWA Audit Defects Fix Regression Suite', () => {
  let origWindow;
  let origDocument;
  let origLocalStorage;
  let origSessionStorage;
  let origFetch;
  let origNavigatorDesc;

  beforeEach(() => {
    origWindow = global.window;
    origDocument = global.document;
    origLocalStorage = global.localStorage;
    origSessionStorage = global.sessionStorage;
    origFetch = global.fetch;
    origNavigatorDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
  });

  afterEach(() => {
    global.window = origWindow;
    global.document = origDocument;
    global.localStorage = origLocalStorage;
    global.sessionStorage = origSessionStorage;
    global.fetch = origFetch;
    if (origNavigatorDesc) Object.defineProperty(global, 'navigator', origNavigatorDesc);
    else delete global.navigator;
  });

  describe('1. Authentication Synchronization Loop & Idempotency', () => {
    test('Missing onboarding_completed in user_metadata with local onboarding completed triggers updateUser at most once', async () => {
      const h = createHarness();
      const { app, storage } = h;
      storage.set('taskly_onboarding_completed', 'true');

      const fetchLog = [];
      global.fetch = async (url) => {
        fetchLog.push(String(url));
        if (String(url).includes('/api/config')) {
          return {
            ok: true,
            json: async () => ({
              supabaseUrl: 'https://unit-test.supabase.co',
              supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.test',
              appUrl: 'https://taskly-todo-app-4z1c.vercel.app'
            })
          };
        }
        return { ok: true, json: async () => ([]) };
      };

      const session = {
        access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSJ9.tok1',
        user: {
          id: 'u1',
          email: 'u1@taskly.test',
          email_confirmed_at: '2026-12-01T00:00:00Z',
          user_metadata: { name: 'User One' } // Notice: lacks onboarding_completed
        }
      };
      h.setCurrentSession(session);
      h.setUpdateUserBehavior(async () => ({
        // Simulate server still echoing metadata without onboarding_completed (worst-case loop trigger)
        data: { user: session.user },
        error: null
      }));

      await app.initSupabaseAuth();
      // Emit INITIAL_SESSION and repeated USER_UPDATED events just as Supabase client does
      for (let i = 0; i < 6; i++) {
        h.authCallbacks.forEach((cb) => cb(i === 0 ? 'INITIAL_SESSION' : 'USER_UPDATED', session));
      }
      await new Promise((r) => setTimeout(r, 30));

      assert.strictEqual(h.getCounts().updateUserCalls, 1, 'updateUser must run at most once for user u1');
      const smartListsUrls = fetchLog.filter((u) => u.includes('/api/smart-lists'));
      assert.strictEqual(
        smartListsUrls.filter((u) => u.includes('/api/smart-lists/streaks')).length,
        1,
        'Repeated USER_UPDATED callbacks must not duplicate Smart Lists streaks syncs: ' + JSON.stringify(smartListsUrls)
      );
      assert.strictEqual(
        smartListsUrls.filter((u) => u.includes('/api/smart-lists/settings')).length,
        1,
        'Repeated USER_UPDATED callbacks must not duplicate Smart Lists settings syncs'
      );
    });

    test('USER_UPDATED and repeated USER_UPDATED callbacks never re-trigger updateUser, fetchTodos, or SmartListsManager.syncAll', async () => {
      const h = createHarness();
      const { app, storage } = h;
      storage.set('taskly_onboarding_completed', 'true');

      let syncAllCalls = 0;
      const origSyncAll = app.SmartListsManager.syncAll.bind(app.SmartListsManager);
      app.SmartListsManager.syncAll = async () => {
        syncAllCalls += 1;
        return origSyncAll();
      };

      const todoFetchUrls = [];
      global.fetch = async (url) => {
        todoFetchUrls.push(String(url));
        if (String(url).includes('/api/config')) {
          return {
            ok: true,
            json: async () => ({
              supabaseUrl: 'https://unit-test.supabase.co',
              supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.test',
              appUrl: 'https://taskly-todo-app-4z1c.vercel.app'
            })
          };
        }
        return { ok: true, json: async () => ({ routines: [], completions: [], reports: [], settings: {} }) };
      };

      const session = {
        access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSJ9.tok-a',
        user: {
          id: 'u1',
          email: 'u1@taskly.test',
          email_confirmed_at: '2026-12-01T00:00:00Z',
          user_metadata: { name: 'Initial Name' }
        }
      };
      h.setCurrentSession(session);

      await app.initSupabaseAuth();
      await new Promise((r) => setTimeout(r, 20));
      const initialSyncCalls = syncAllCalls;
      assert.strictEqual(initialSyncCalls, 1, 'Expected exactly one initial SmartLists sync on startup');

      // Repeated USER_UPDATED events (e.g. metadata updateUser emitting back)
      for (let i = 0; i < 8; i++) {
        const updatedSession = {
          access_token: session.access_token,
          user: {
            ...session.user,
            user_metadata: { name: 'Updated Name ' + i, onboarding_completed: true }
          }
        };
        h.authCallbacks.forEach((cb) => cb('USER_UPDATED', updatedSession));
      }
      await new Promise((r) => setTimeout(r, 20));

      assert.strictEqual(h.getCounts().updateUserCalls, 1, 'USER_UPDATED must not re-trigger updateUser');
      assert.strictEqual(syncAllCalls, 1, 'Repeated USER_UPDATED events must not re-run SmartListsManager.syncAll');
      assert.strictEqual(app.state.user.name, 'Updated Name 7', 'Profile metadata should still update cleanly in memory');
    });

    test('Genuine subsequent sign-in, account switch, failed updateUser(), and legitimate TOKEN_REFRESHED behave cleanly', async () => {
      const h = createHarness();
      const { app, storage } = h;
      storage.set('taskly_onboarding_completed', 'true');

      let syncAllCalls = 0;
      app.SmartListsManager.syncAll = async () => { syncAllCalls += 1; };

      global.fetch = async (url) => {
        if (String(url).includes('/api/config')) {
          return {
            ok: true,
            json: async () => ({
              supabaseUrl: 'https://unit-test.supabase.co',
              supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.test',
              appUrl: 'https://taskly-todo-app-4z1c.vercel.app'
            })
          };
        }
        return { ok: true, json: async () => ({}) };
      };

      const loggedWarns = [];
      const origWarn = console.warn;
      console.warn = (...args) => loggedWarns.push(args.join(' '));

      try {
        const sessionA = {
          access_token: 'secret-token-user-a-initial',
          user: { id: 'user-a', email: 'a@taskly.test', email_confirmed_at: '2026-12-01T00:00:00Z', user_metadata: {} }
        };
        // Simulate updateUser failing loudly (both error object and rejection)
        h.setUpdateUserBehavior(async () => {
          throw new Error('Network failure updating metadata');
        });
        h.setCurrentSession(sessionA);

        await app.initSupabaseAuth();
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(h.getCounts().updateUserCalls, 1, 'Failed updateUser must not loop infinitely');
        assert.strictEqual(syncAllCalls, 1);

        // Legitimate TOKEN_REFRESHED for user-a: must update token without clearing session or restarting sync loop
        const refreshedA = {
          access_token: 'secret-token-user-a-refreshed',
          user: sessionA.user
        };
        h.authCallbacks.forEach((cb) => cb('TOKEN_REFRESHED', refreshedA));
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(app.state.userToken, 'secret-token-user-a-refreshed', 'Token refresh must update state.userToken');
        assert.strictEqual(storage.get('taskly_user_token'), 'secret-token-user-a-refreshed', 'Token refresh must update stored token');
        assert.strictEqual(syncAllCalls, 1, 'TOKEN_REFRESHED for same user must not restart syncAll');

        // Sign out and genuine subsequent sign-in for user-a MUST re-run initialization cleanly
        h.authCallbacks.forEach((cb) => cb('SIGNED_OUT', null));
        assert.strictEqual(app.isAuthenticated(), false);
        assert.strictEqual(app.state.__initialSessionSyncStarted, false);

        h.setUpdateUserBehavior(async () => ({ data: { user: sessionA.user }, error: null }));
        h.authCallbacks.forEach((cb) => cb('SIGNED_IN', {
          access_token: 'secret-token-user-a-second-login',
          user: sessionA.user
        }));
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(app.isAuthenticated(), true);
        assert.strictEqual(syncAllCalls, 2, 'Genuine sign-in after sign-out must run fresh sync');
        assert.strictEqual(h.getCounts().updateUserCalls, 2, 'Sign-out resets onboarding sync guard cleanly');

        // Account switch to user-b without prior sign-out
        const sessionB = {
          access_token: 'secret-token-user-b',
          user: { id: 'user-b', email: 'b@taskly.test', email_confirmed_at: '2026-12-01T00:00:00Z', user_metadata: { onboarding_completed: true, onboarded: true } }
        };
        h.authCallbacks.forEach((cb) => cb('SIGNED_IN', sessionB));
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(app.state.user.id, 'user-b');
        assert.strictEqual(syncAllCalls, 3, 'Account switch must initialize new user cleanly');

        // Confirm zero tokens leaked to warning logs
        const combinedLogs = loggedWarns.join('\n');
        assert.ok(!combinedLogs.includes('secret-token-user-a'));
        assert.ok(!combinedLogs.includes('secret-token-user-b'));
      } finally {
        console.warn = origWarn;
      }
    });
  });

  describe('2. Invalid SVG Height Fix (public/index.html:883)', () => {
    test('Productivity radar SVG removes invalid height="auto" attribute while preserving responsive styling and elements', () => {
      const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
      assert.ok(!/height\s*=\s*["']auto["']/i.test(html), 'No <svg> or element in index.html may carry invalid height="auto" presentation attribute');
      assert.match(html, /<svg\s+viewBox="0 0 340 240"\s+width="100%"\s+style="max-width:\s*320px;\s*height:\s*auto;\s*overflow:\s*visible;">/);
      assert.ok(html.includes('id="radar-polygon"'));
      assert.ok(html.includes('id="radar-points"'));
    });
  });

  describe('3. Prevent Unauthenticated Smart Lists Requests (/api/smart-lists/next-day)', () => {
    test('Signed-out initial load and post-signout never call /api/smart-lists/next-day', async () => {
      const h = createHarness();
      const { app } = h;
      const requestedUrls = [];
      global.fetch = async (url) => {
        requestedUrls.push(String(url));
        return { ok: true, json: async () => ({ routines: [] }) };
      };

      assert.strictEqual(app.isAuthenticated(), false);
      await app.SmartListsManager.init();
      await app.SmartListsManager.fetchTomorrowRoutines('2026-12-08');
      assert.strictEqual(requestedUrls.some((u) => u.includes('/api/smart-lists/next-day')), false, 'Signed-out startup must not call next-day API');
    });

    test('Successful sign-in and session restoration fetch next-day API once, sign-out stops requests, and 401 expires auth', async () => {
      const h = createHarness();
      const { app, storage } = h;
      const requestedUrls = [];
      let nextDayStatus = 200;

      global.fetch = async (url, opts = {}) => {
        requestedUrls.push({ url: String(url), auth: opts?.headers?.Authorization || null });
        if (String(url).includes('/api/smart-lists/next-day')) {
          if (nextDayStatus === 401) {
            return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
          }
          if (nextDayStatus === 500) {
            return { ok: false, status: 500, json: async () => ({ error: 'Server error' }) };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ routines: [{ routineId: 'r-next', title: 'Morning Walk', status: 'pending' }] })
          };
        }
        return { ok: true, status: 200, json: async () => ({ routines: [], completions: [], reports: [], settings: {} }) };
      };

      // Session restoration / sign-in without Supabase direct client (Web backend API mode)
      app.setSupabaseClient(null);
      app.SmartListsManager.state.routines = [{ id: 'r-next', title: 'Morning Walk' }];
      const session = {
        access_token: 'valid-web-jwt-token',
        user: { id: 'u-web', email: 'web@taskly.test', email_confirmed_at: '2026-12-01T00:00:00Z', user_metadata: { onboarding_completed: true, onboarded: true } }
      };
      app.syncAuthSession(session);
      await new Promise((r) => setTimeout(r, 25));

      const signInNextDayReqs = requestedUrls.filter((r) => r.url.includes('/api/smart-lists/next-day'));
      assert.strictEqual(signInNextDayReqs.length, 1, 'Sign-in must trigger next-day Smart Lists fetch once');
      assert.strictEqual(signInNextDayReqs[0].auth, 'Bearer valid-web-jwt-token');
      assert.strictEqual(app.SmartListsManager.state.tomorrowRoutines.length, 1);

      // Concurrent / repeated calls for same date deduplicate cleanly into one network call
      requestedUrls.length = 0;
      await Promise.all([
        app.SmartListsManager.fetchTomorrowRoutines('2026-12-08'),
        app.SmartListsManager.fetchTomorrowRoutines('2026-12-08'),
        app.SmartListsManager.fetchTomorrowRoutines('2026-12-08')
      ]);
      assert.strictEqual(
        requestedUrls.filter((r) => r.url.includes('/api/smart-lists/next-day')).length,
        1,
        'Concurrent/repeated next-day calls for same date must share one request'
      );

      // Non-401 error records tomorrowError and does NOT trigger fake success or logout
      nextDayStatus = 500;
      await app.SmartListsManager.fetchTomorrowRoutines('2026-12-08');
      assert.match(app.SmartListsManager.state.tomorrowError || '', /500/);
      assert.strictEqual(app.isAuthenticated(), true, 'HTTP 500 must not log user out');

      // HTTP 401 must handle auth expiry cleanly instead of treating 401 as success
      nextDayStatus = 401;
      const itemsOn401 = await app.SmartListsManager.fetchTomorrowRoutines('2026-12-08');
      assert.deepStrictEqual(itemsOn401, []);
      assert.strictEqual(app.isAuthenticated(), false, '401 must clear expired authentication state');
      assert.strictEqual(global.localStorage.getItem('taskly_user_token'), null);

      // Post-expiry / sign-out calls must send ZERO next-day requests
      requestedUrls.length = 0;
      await app.SmartListsManager.fetchTomorrowRoutines('2026-12-08');
      assert.strictEqual(requestedUrls.length, 0);
    });
  });
});
