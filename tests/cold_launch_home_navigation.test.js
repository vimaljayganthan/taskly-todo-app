/**
 * Taskly Cold-Launch Navigation Regression Suite
 *
 * Verifies:
 * 1. Genuine cold launch (terminated process / new native launchId) plays welcome animation
 *    and navigates cleanly and directly to Home instead of restoring the previous tab.
 * 2. Background -> foreground resume (appStateChange / visibilitychange) does NOT replay
 *    welcome animation or redirect back to Home.
 * 3. Ordinary navigation, OS Activity recreation (isColdLaunch=false), and reloads preserve
 *    the active tab without redirecting or replaying animation.
 * 4. Authentication, user tasks, preferences, and local data remain completely preserved.
 * 5. Build 27 local metadata, update-checker fixes, and calendar default week strip remain intact.
 */

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

function makeEl(id = '', attrs = {}) {
  const classes = new Set();
  const attrMap = new Map(Object.entries(attrs));
  return {
    id,
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: [],
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return Boolean(force);
      },
      contains: (c) => classes.has(c)
    },
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    removeAttribute: (k) => attrMap.delete(k),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

describe('Taskly Cold-Launch Direct-to-Home Navigation Suite', () => {
  let prevDocument;
  let prevWindow;
  let prevLocalStorage;
  let prevSessionStorage;
  let prevHistory;
  let els;
  let localMap;
  let sessionMap;
  let appStateCallbacks;
  let docListeners;
  let visibilityState;
  let nativeCtx;
  let app;

  function el(id, attrs = {}) {
    if (!els.has(id)) {
      els.set(id, makeEl(id, attrs));
    }
    return els.get(id);
  }

  function loadFreshApp({ isNative = true } = {}) {
    delete require.cache[require.resolve('../public/app.js')];
    app = require('../public/app.js');
    app.TasklyLaunchAnimation.resetForTests();
    if (!isNative && global.window) {
      global.window.Capacitor = undefined;
    }
    return app;
  }

  function seedAuthenticatedLocalStorage(activeTab = 'calendar') {
    const userObj = {
      id: 'cold-user-1',
      email: 'cold.tester@taskly.app',
      name: 'Vimal',
      isEmailVerified: true,
      onboarded: true
    };
    const savedTodos = [
      { id: 't-101', title: 'Review Build 27', dueDate: '2026-12-03', priority: 'High', category: 'Work', completed: false }
    ];
    localMap.set('taskly_onboarding_completed', 'true');
    localMap.set('taskly_onboarding_cold-user-1', 'true');
    localMap.set('taskly_user_token', 'jwt-cold-launch-token');
    localMap.set('taskly_user', JSON.stringify(userObj));
    localMap.set('taskly_active_flow', 'main');
    localMap.set('taskly_active_tab', activeTab);
    localMap.set('taskly_theme', 'pet');
    localMap.set('taskly_todos_cache_cold-user-1', JSON.stringify(savedTodos));
  }

  beforeEach(() => {
    prevDocument = global.document;
    prevWindow = global.window;
    prevLocalStorage = global.localStorage;
    prevSessionStorage = global.sessionStorage;
    prevHistory = global.history;

    els = new Map();
    localMap = new Map();
    sessionMap = new Map();
    appStateCallbacks = [];
    docListeners = new Map();
    visibilityState = 'visible';

    nativeCtx = {
      launchId: '8801-1796205000000-1-cold',
      pid: 8801,
      launchTimestampMs: 1796205000000,
      isColdLaunch: true,
      consumed: false,
      sequence: 1,
      platform: 'android'
    };

    const htmlEl = el('html');
    const bodyEl = el('body');
    const scenes = [1, 2, 3, 4, 5].map(n => el(`launch-scene-${n}`, { 'data-scene': String(n) }));
    const dots = [1, 2, 3, 4, 5].map(n => el(`launch-dot-${n}`, { 'data-dot': String(n) }));
    const overlayEl = el('taskly-launch-animation');
    overlayEl.querySelectorAll = (sel) => {
      if (sel === '.taskly-launch-scene') return scenes;
      if (sel === '.taskly-launch-dot') return dots;
      return [];
    };

    ['onboarding-flow', 'main-flow', 'tab-home', 'tab-calendar', 'tab-progress', 'tab-profile', 'tab-add', 'tab-smart-lists',
      'screen-launch', 'screen-carousel', 'screen-profile-setup', 'screen-welcome'
    ].forEach(id => el(id));

    global.document = {
      documentElement: htmlEl,
      body: bodyEl,
      get visibilityState() { return visibilityState; },
      getElementById: (id) => els.get(id) || el(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (evt, fn) => {
        if (!docListeners.has(evt)) docListeners.set(evt, []);
        docListeners.get(evt).push(fn);
      },
      removeEventListener: () => {}
    };

    global.localStorage = {
      get length() { return localMap.size; },
      key: (i) => Array.from(localMap.keys())[i] || null,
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

    global.history = {
      replaceState() {},
      pushState() {}
    };

    global.window = {
      location: { protocol: 'https:', origin: 'https://localhost', hostname: 'localhost', pathname: '/', search: '', hash: '' },
      history: global.history,
      matchMedia: () => ({ matches: false }),
      scrollTo: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          SplashScreen: { hide: async () => {} },
          App: {
            addListener: (evt, fn) => {
              if (evt === 'appStateChange') appStateCallbacks.push(fn);
            }
          },
          DeviceCompat: {
            getLaunchContext: async () => ({ ...nativeCtx }),
            consumeLaunchContext: async ({ launchId }) => {
              nativeCtx.consumed = true;
              return { consumed: true, launchId };
            }
          }
        }
      }
    };
  });

  afterEach(() => {
    global.document = prevDocument;
    global.window = prevWindow;
    global.localStorage = prevLocalStorage;
    global.sessionStorage = prevSessionStorage;
    global.history = prevHistory;
  });

  test('Genuine cold launch after process termination plays welcome animation and lands directly on Home instead of previous tab', async () => {
    seedAuthenticatedLocalStorage('calendar');
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();
    app.loadTodosFromLocalCache(app.state.user.id);

    const isFresh = await app.TasklyLaunchAnimation.evaluateLaunchContext();
    assert.strictEqual(isFresh, true);
    assert.strictEqual(app.TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch(), true);

    // Pre-route sync step must prepare Home rather than the previously open Calendar tab
    app.initialRouteFastSync();
    assert.strictEqual(app.state.flow, 'main');
    assert.strictEqual(app.state.activeTab, 'home', 'initialRouteFastSync must NOT flash Calendar underneath launch gate');
    assert.strictEqual(el('tab-home').classList.contains('active'), true);
    assert.strictEqual(el('tab-calendar').classList.contains('active'), false);

    // Start cold-launch welcome animation
    app.TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
    assert.strictEqual(app.TasklyLaunchAnimation.state.isPlaying, true);
    assert.strictEqual(el('html').classList.contains('taskly-launch-gate-active'), true);

    // Route restoration during startup must also land on Home (not saved Calendar)
    app.restoreActiveRoute();
    assert.strictEqual(app.state.activeTab, 'home');
    assert.strictEqual(localMap.get('taskly_active_tab'), 'home');

    // Finish welcome animation cleanly -> reveals Home directly
    app.TasklyLaunchAnimation.finish();
    assert.strictEqual(app.TasklyLaunchAnimation.state.isPlaying, false);
    assert.strictEqual(el('html').classList.contains('taskly-launch-gate-active'), false);
    assert.strictEqual(app.state.flow, 'main');
    assert.strictEqual(app.state.activeTab, 'home');
    assert.strictEqual(el('tab-home').classList.contains('active'), true);
    assert.strictEqual(el('tab-calendar').classList.contains('active'), false);

    // Session & local data preserved
    assert.strictEqual(app.isAuthenticated(), true);
    assert.strictEqual(app.state.userToken, 'jwt-cold-launch-token');
    assert.strictEqual(app.state.theme, 'pet');
    assert.strictEqual(app.state.todos.length, 1);
    assert.strictEqual(app.state.todos[0].title, 'Review Build 27');
    assert.ok(localMap.get('taskly_todos_cache_cold-user-1').includes('Review Build 27'));
  });

  test('Cold-launch animation reveal guarantees transition to Home even if state.activeTab held a previous page', async () => {
    seedAuthenticatedLocalStorage('profile');
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();
    app.state.flow = 'main';
    app.state.activeTab = 'profile';

    const isFresh = await app.TasklyLaunchAnimation.evaluateLaunchContext();
    assert.strictEqual(isFresh, true);

    app.TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
    assert.strictEqual(app.TasklyLaunchAnimation.state.isPlaying, true);

    app.TasklyLaunchAnimation.finish();
    assert.strictEqual(app.state.activeTab, 'home', 'Completing fresh_launch animation must ensure Home is active');
    assert.strictEqual(el('tab-home').classList.contains('active'), true);
    assert.strictEqual(el('tab-profile').classList.contains('active'), false);
  });

  test('Background resume (appStateChange / visibilitychange) and ordinary in-app navigation stay on active tab without replaying animation', async () => {
    seedAuthenticatedLocalStorage('calendar');
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();
    app.TasklyLaunchAnimation.bindLifecycleListeners();

    await app.TasklyLaunchAnimation.evaluateLaunchContext();
    app.initialRouteFastSync();
    app.TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
    app.restoreActiveRoute();
    app.TasklyLaunchAnimation.finish();
    assert.strictEqual(app.state.activeTab, 'home');

    // Ordinary user navigation to Calendar and then Smart Lists
    app.showMainFlow('calendar');
    assert.strictEqual(app.state.activeTab, 'calendar');
    assert.strictEqual(localMap.get('taskly_active_tab'), 'calendar');
    app.showMainFlow('smart-lists');
    assert.strictEqual(app.state.activeTab, 'smart-lists');
    assert.strictEqual(app.TasklyLaunchAnimation.state.isPlaying, false);

    // Move app to background then resume to foreground
    assert.ok(appStateCallbacks.length > 0, 'Cap App listener must be registered');
    visibilityState = 'hidden';
    docListeners.get('visibilitychange')?.forEach(fn => fn());
    appStateCallbacks.forEach(cb => cb({ isActive: false }));

    visibilityState = 'visible';
    docListeners.get('visibilitychange')?.forEach(fn => fn());
    appStateCallbacks.forEach(cb => cb({ isActive: true }));

    assert.strictEqual(app.TasklyLaunchAnimation.state.isPlaying, false, 'Resume must NEVER replay launch animation');
    assert.strictEqual(app.TasklyLaunchAnimation.canPlay('fresh_launch'), false);
    assert.strictEqual(app.TasklyLaunchAnimation.canPlay('resume'), false);
    assert.strictEqual(app.state.activeTab, 'smart-lists', 'Resume must NOT redirect active tab back to Home');
  });

  test('OS Activity recreation (isColdLaunch=false) and consumed WebView reload do NOT play animation or override saved tab', async () => {
    seedAuthenticatedLocalStorage('profile');

    // 1. OS Activity restoration (e.g. configuration change)
    nativeCtx.isColdLaunch = false;
    nativeCtx.consumed = false;
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();

    const isFreshRestore = await app.TasklyLaunchAnimation.evaluateLaunchContext();
    assert.strictEqual(isFreshRestore, false);
    assert.strictEqual(app.TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch(), false);

    app.initialRouteFastSync();
    assert.strictEqual(app.state.activeTab, 'profile', 'Activity recreation should preserve active tab');
    app.restoreActiveRoute();
    assert.strictEqual(app.state.activeTab, 'profile');
    assert.strictEqual(app.TasklyLaunchAnimation.canPlay('fresh_launch'), false);

    // 2. Consumed reload in same native PID
    nativeCtx.isColdLaunch = true;
    nativeCtx.consumed = true;
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();
    const isFreshReload = await app.TasklyLaunchAnimation.evaluateLaunchContext();
    assert.strictEqual(isFreshReload, false);
    app.restoreActiveRoute();
    assert.strictEqual(app.state.activeTab, 'profile');
  });

  test('Signed-out genuine cold launch keeps authentication gate closed and routes to sign-in', async () => {
    localMap.set('taskly_onboarding_completed', 'true');
    localMap.set('taskly_active_tab', 'calendar');
    loadFreshApp({ isNative: true });
    app.loadStoredPreferences();

    await app.TasklyLaunchAnimation.evaluateLaunchContext();
    app.restoreActiveRoute();

    assert.strictEqual(app.isAuthenticated(), false);
    assert.strictEqual(app.state.flow, 'onboarding');
    assert.strictEqual(app.TasklyLaunchAnimation.canPlay('fresh_launch'), false);
  });

  test('Preserves Build 28.1 metadata, update-checker hardening, and restored calendar month default alongside cold-launch fix', () => {
    loadFreshApp({ isNative: true });
    assert.strictEqual(app.state.calendarViewMode, 'month');
    assert.strictEqual(app.TasklyUpdateManager.config.fallbackVersionName, '2.12.1');
    assert.strictEqual(app.TasklyUpdateManager.config.fallbackVersionCode, 281);
    assert.strictEqual(app.TasklyUpdateManager.config.fallbackManifestUrl, 'https://taskly-todo-app-4z1c.vercel.app/version-manifest.json');
  });
});
