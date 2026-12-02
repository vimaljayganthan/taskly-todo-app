const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const SW_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
const MAIN_ACTIVITY_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'MainActivity.java'), 'utf8');
const DEVICE_COMPAT_JAVA = fs.readFileSync(path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'DeviceCompatPlugin.java'), 'utf8');

// Mock storage & DOM harness
const mockLocalStorage = new Map();
const mockSessionStorage = new Map();

global.localStorage = {
  getItem: (k) => (mockLocalStorage.has(k) ? mockLocalStorage.get(k) : null),
  setItem: (k, v) => mockLocalStorage.set(k, String(v)),
  removeItem: (k) => mockLocalStorage.delete(k),
  clear: () => mockLocalStorage.clear()
};

global.sessionStorage = {
  getItem: (k) => (mockSessionStorage.has(k) ? mockSessionStorage.get(k) : null),
  setItem: (k, v) => mockSessionStorage.set(k, String(v)),
  removeItem: (k) => mockSessionStorage.delete(k),
  clear: () => mockSessionStorage.clear()
};

function createClassList() {
  const classes = new Set();
  return {
    classes,
    add(...cs) { cs.forEach(c => classes.add(c)); },
    remove(...cs) { cs.forEach(c => classes.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (classes.has(c)) classes.delete(c);
        else classes.add(c);
      } else if (force) classes.add(c);
      else classes.delete(c);
    },
    contains(c) { return classes.has(c); }
  };
}

function createMockElement(id = '', tag = 'div', attrs = {}) {
  const attributes = { ...attrs };
  const children = [];
  return {
    id,
    tagName: tag.toUpperCase(),
    children,
    classList: createClassList(),
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    setAttribute(name, val) { attributes[name] = String(val); },
    getAttribute(name) { return attributes[name] !== undefined ? attributes[name] : null; },
    removeAttribute(name) { delete attributes[name]; },
    appendChild(child) { children.push(child); return child; },
    querySelector(sel) {
      if (sel === 'img') return children.find(c => c.tagName === 'IMG') || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.taskly-launch-scene') return children.filter(c => c.classList.contains('taskly-launch-scene'));
      if (sel === '.taskly-launch-dot') return children.filter(c => c.classList.contains('taskly-launch-dot'));
      return [];
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

const mockElements = new Map();
function setupLaunchDom() {
  mockElements.clear();
  const overlay = createMockElement('taskly-launch-animation', 'div', { 'aria-hidden': 'true' });
  for (let i = 1; i <= 5; i++) {
    const scene = createMockElement(`scene-${i}`, 'div', { 'data-scene': String(i) });
    scene.classList.add('taskly-launch-scene', `taskly-scene-${i}`);
    const img = createMockElement(`scene-img-${i}`, 'img', { src: `/assets/welcome/scene-${i}.webp` });
    scene.appendChild(img);
    overlay.appendChild(scene);

    const dot = createMockElement(`dot-${i}`, 'span', { 'data-dot': String(i) });
    dot.classList.add('taskly-launch-dot');
    overlay.appendChild(dot);
  }
  const caption = createMockElement('taskly-launch-caption', 'div');
  const fallback = createMockElement('taskly-launch-fallback', 'div');
  fallback.style.display = 'none';

  mockElements.set('taskly-launch-animation', overlay);
  mockElements.set('taskly-launch-caption', caption);
  mockElements.set('taskly-launch-fallback', fallback);
  return { overlay, caption, fallback };
}

global.document = {
  documentElement: createMockElement('html', 'html'),
  body: createMockElement('body', 'body'),
  getElementById(id) {
    if (!mockElements.has(id)) {
      mockElements.set(id, createMockElement(id));
    }
    return mockElements.get(id);
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => createMockElement('', tag),
  addEventListener: () => {},
  removeEventListener: () => {}
};

let mockNavType = 'navigate';
let mockReducedMotion = false;

global.performance = {
  getEntriesByType(type) {
    if (type === 'navigation') return [{ type: mockNavType }];
    return [];
  }
};

global.window = {
  Capacitor: undefined,
  location: {
    protocol: 'https:',
    origin: 'https://taskly-todo-app-4z1c.vercel.app',
    hostname: 'taskly-todo-app-4z1c.vercel.app',
    pathname: '/',
    search: '',
    hash: ''
  },
  history: {
    replaceState: () => {},
    pushState: () => {}
  },
  matchMedia: (query) => ({
    matches: query.includes('prefers-reduced-motion') ? mockReducedMotion : false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }),
  addEventListener: () => {},
  removeEventListener: () => {}
};
global.history = global.window.history;

const app = require('../public/app.js');
const { TasklyLaunchAnimation } = app;

describe('Taskly — Pet-Themed Welcome & App Launch Animation Suite', () => {
  beforeEach(() => {
    mockLocalStorage.clear();
    mockSessionStorage.clear();
    mockNavType = 'navigate';
    mockReducedMotion = false;
    global.window.Capacitor = undefined;
    setupLaunchDom();
    TasklyLaunchAnimation.resetForTests();
    // Reset auth state cleanly
    app.state.userToken = null;
    app.state.user.id = null;
    app.state.user.email = '';
    app.state.user.isEmailVerified = false;
    app.state.flow = 'onboarding';
    app.state.activeTab = 'home';
  });

  afterEach(() => {
    TasklyLaunchAnimation.abort();
  });

  function setAuthenticatedSession() {
    app.state.userToken = 'valid-jwt-token';
    app.state.user.id = 'user-123';
    app.state.user.email = 'user@taskly.app';
    app.state.user.isEmailVerified = true;
    app.state.flow = 'main';
    mockLocalStorage.set('taskly_user_token', 'valid-jwt-token');
    mockLocalStorage.set('taskly_onboarding_completed', 'true');
  }

  describe('1. Visual Assets, Exact 5-Scene Sequence & Offline Precache', () => {
    test('All 5 high-resolution Soft 3D Clay WebP illustration assets exist on disk, are optimized, and are precached in sw.js', () => {
      const expectedFiles = [
        'scene-1-welcome.webp',
        'scene-2-organize.webp',
        'scene-3-focus.webp',
        'scene-4-complete.webp',
        'scene-5-ready.webp'
      ];
      let totalBytes = 0;
      expectedFiles.forEach((file) => {
        const fullPath = path.join(ROOT_DIR, 'public', 'assets', 'welcome', file);
        assert.ok(fs.existsSync(fullPath), `Asset must exist: ${file}`);
        const stat = fs.statSync(fullPath);
        assert.ok(stat.size > 10000 && stat.size < 150000, `Asset ${file} must be optimized high-res WebP (${stat.size} bytes)`);
        totalBytes += stat.size;
        assert.ok(INDEX_HTML.includes(`/assets/welcome/${file}`), `index.html must reference ${file}`);
        assert.ok(SW_JS.includes(`/assets/welcome/${file}`), `sw.js must precache ${file} for offline launches`);
      });
      assert.ok(totalBytes < 500000, `Combined 5-scene high-res WebP assets should stay compact (<500KB, got ${totalBytes})`);
    });

    test('CSS enforces seamless borderless full-viewport ivory canvas, zero card frame/shadow, safe-area insets, and prefers-reduced-motion', () => {
      // Seamless edge-to-edge ivory background matching WebP (255, 250, 245) = #FFFAF5
      assert.match(STYLES_CSS, /\.taskly-launch-overlay\s*\{[\s\S]*?background:\s*#FFFAF5/i);
      assert.match(STYLES_CSS, /\.taskly-launch-overlay\s*\{[\s\S]*?inset:\s*0/);
      assert.match(STYLES_CSS, /\.taskly-launch-overlay\s*\{[\s\S]*?env\(safe-area-inset-top/);
      assert.match(STYLES_CSS, /\.taskly-launch-overlay\s*\{[\s\S]*?env\(safe-area-inset-bottom/);

      // Animation container must have ZERO border, ZERO box-shadow, ZERO outline, ZERO rounded card frame
      const cardMatch = STYLES_CSS.match(/\.taskly-launch-card\s*\{([^}]*)\}/);
      assert.ok(cardMatch, '.taskly-launch-card rule must exist');
      const cardBlock = cardMatch[1];
      assert.match(cardBlock, /aspect-ratio:\s*1\s*\/\s*1/);
      assert.match(cardBlock, /border:\s*none/i, 'Animation container must have border: none');
      assert.match(cardBlock, /outline:\s*none/i, 'Animation container must have outline: none');
      assert.match(cardBlock, /box-shadow:\s*none/i, 'Animation container must have box-shadow: none');
      assert.match(cardBlock, /border-radius:\s*0/i, 'Animation container must have border-radius: 0');
      assert.match(cardBlock, /background:\s*transparent/i, 'Animation container must have transparent background');
      assert.doesNotMatch(cardBlock, /border:\s*[1-9]/i, 'Must NOT contain any visible border stroke');
      assert.doesNotMatch(cardBlock, /box-shadow:\s*0\s+[1-9]/i, 'Must NOT contain any card drop shadow');

      // Illustration preserves proportions and smoothly feathers outer edges into viewport canvas
      const imgMatch = STYLES_CSS.match(/\.taskly-launch-img\s*\{([^}]*)\}/);
      assert.ok(imgMatch, '.taskly-launch-img rule must exist');
      assert.match(imgMatch[1], /object-fit:\s*contain/);
      assert.match(imgMatch[1], /border:\s*none/i);
      assert.match(imgMatch[1], /box-shadow:\s*none/i);
      assert.match(imgMatch[1], /mask-image:/i);

      // Responsive & reduced-motion media queries preserved
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.taskly-launch-stage/);
      assert.match(STYLES_CSS, /@media\s*\(min-width:\s*768px\)[\s\S]*?\.taskly-launch-stage/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.taskly-launch-stage/);
      assert.match(STYLES_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.taskly-launch-overlay/);
    });

    test('Native Android Java bridge implements reliable cold-launch detection in MainActivity and DeviceCompatPlugin', () => {
      assert.match(MAIN_ACTIVITY_JAVA, /savedInstanceState\s*==\s*null/, 'MainActivity must distinguish cold launch from savedInstanceState restore');
      assert.match(MAIN_ACTIVITY_JAVA, /Process\.myPid\(\)/, 'MainActivity must capture OS process PID');
      assert.match(MAIN_ACTIVITY_JAVA, /getLaunchInfo\(\)/, 'MainActivity must expose getLaunchInfo()');
      assert.match(MAIN_ACTIVITY_JAVA, /markLaunchConsumed\(/, 'MainActivity must expose markLaunchConsumed()');
      assert.match(DEVICE_COMPAT_JAVA, /@PluginMethod[\s\S]*?public void getLaunchContext\(PluginCall call\)/);
      assert.match(DEVICE_COMPAT_JAVA, /@PluginMethod[\s\S]*?public void consumeLaunchContext\(PluginCall call\)/);
    });

    test('Animation defines exact 5-scene smooth 3.25s choreography: Welcome -> Organize -> Focus -> Complete -> Ready', () => {
      assert.strictEqual(TasklyLaunchAnimation.TOTAL_DURATION_MS, 3250);
      assert.strictEqual(TasklyLaunchAnimation.SCENE_DURATION_MS, 650);
      assert.strictEqual(TasklyLaunchAnimation.TRANSITION_MS, 220);
      assert.deepStrictEqual(
        TasklyLaunchAnimation.SCENES.map(s => [s.id, s.name, s.startMs]),
        [
          [1, 'Welcome', 0],
          [2, 'Organize', 650],
          [3, 'Focus', 1300],
          [4, 'Complete', 1950],
          [5, 'Ready', 2600]
        ]
      );
    });
  });

  describe('2. Triggering Scenarios (All 12 Regression Requirements)', () => {
    test('Scenario 1: Fresh login with valid credentials triggers animation once and completes cleanly', () => {
      // Simulate user visited sign-in page first (not a fresh authenticated launch yet)
      TasklyLaunchAnimation.evaluateFreshLaunch();
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), false, 'Must NOT play before authentication succeeds');

      setAuthenticatedSession();
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), true, 'Must play after login succeeds');

      let completed = false;
      TasklyLaunchAnimation.play({ reason: 'login', onComplete: () => { completed = true; } });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);
      assert.strictEqual(TasklyLaunchAnimation.state.currentScene, 1);

      // Duplicate trigger during same launch must be blocked
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false);

      TasklyLaunchAnimation.finish();
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false);
      assert.strictEqual(TasklyLaunchAnimation.state.timers.length, 0, 'All timers must be cleaned up');
      assert.strictEqual(completed, true);
      assert.strictEqual(mockElements.get('taskly-launch-animation').getAttribute('aria-hidden'), 'true');
    });

    test('Scenario 2: Fresh login using Google OAuth PKCE callback triggers animation once and does not duplicate on restoreActiveRoute', async () => {
      app.setSupabaseClient({
        auth: {
          exchangeCodeForSession: async () => ({
            data: {
              session: {
                access_token: 'oauth-access-token',
                user: {
                  id: 'oauth-user-1',
                  email: 'catlover@gmail.com',
                  email_confirmed_at: '2026-12-01T00:00:00Z',
                  app_metadata: { provider: 'google' },
                  user_metadata: { full_name: 'Cat Lover', onboarding_completed: true }
                }
              }
            },
            error: null
          }),
          updateUser: async () => ({ data: {}, error: null })
        }
      });

      const isFresh = TasklyLaunchAnimation.evaluateFreshLaunch();
      assert.strictEqual(isFresh, true);

      await app.handleAuthDeepLink('https://taskly-todo-app-4z1c.vercel.app/?code=valid-oauth-code-123');
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true, 'OAuth login must trigger launch animation');
      assert.strictEqual(TasklyLaunchAnimation.state.lastReason, 'oauth_login');

      // Subsequent fresh_launch check after restoreActiveRoute must NOT trigger duplicate
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false, 'Must never trigger twice in same launch');
      TasklyLaunchAnimation.finish();
    });

    test('Scenario 3: Logout followed by login resets guard on sign-out and replays cleanly upon next login', () => {
      setAuthenticatedSession();
      TasklyLaunchAnimation.play({ reason: 'login' });
      TasklyLaunchAnimation.finish();
      assert.strictEqual(TasklyLaunchAnimation.state.hasPlayedInCurrentRuntime, true);

      // Logout
      app.syncAuthSignOut();
      assert.strictEqual(TasklyLaunchAnimation.state.hasPlayedInCurrentRuntime, false, 'Sign-out must reset per-runtime guard');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), false, 'Logged-out user must not see animation');

      // Re-login
      setAuthenticatedSession();
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), true, 'Re-login after logout must trigger animation');
      TasklyLaunchAnimation.play({ reason: 'login' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);
      TasklyLaunchAnimation.finish();
    });

    test('Scenario 4 & 5: Terminated or force-stopped Android app reopened plays animation via native launch bridge (even if sessionStorage persisted)', async () => {
      let consumedLaunchId = null;
      let nativeCtx = {
        launchId: '4021-1796118000000-1-uuid-a',
        pid: 4021,
        launchTimestampMs: 1796118000000,
        isColdLaunch: true,
        consumed: false,
        sequence: 1,
        platform: 'android'
      };
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          DeviceCompat: {
            getLaunchContext: async () => ({ ...nativeCtx }),
            consumeLaunchContext: async ({ launchId }) => {
              consumedLaunchId = launchId;
              nativeCtx.consumed = true;
              return { consumed: true, launchId };
            }
          }
        }
      };

      setAuthenticatedSession();
      // Even if OEM WebView kept sessionStorage from a prior run, native cold launch wins!
      mockSessionStorage.set('taskly_launch_session_active', '1');

      const isFreshTerminated = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isFreshTerminated, true, 'Terminated Android relaunch must be detected natively');
      assert.strictEqual(TasklyLaunchAnimation.state.launchSource, 'native_android');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), true);

      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);
      assert.strictEqual(consumedLaunchId, nativeCtx.launchId, 'Must consume native launchId immediately');
      assert.strictEqual(mockLocalStorage.get('taskly_last_consumed_native_launch_id'), nativeCtx.launchId);
      TasklyLaunchAnimation.finish();

      // WebView reload within same native launchId must NOT replay
      TasklyLaunchAnimation.resetForTests();
      const isFreshSameLaunch = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isFreshSameLaunch, false, 'Consumed native launchId must not replay on WebView reload');

      // Force-stop & relaunch produces a brand-new OS PID and fresh unconsumed launchId
      nativeCtx = {
        launchId: '5892-1796118999000-1-uuid-b',
        pid: 5892,
        launchTimestampMs: 1796118999000,
        isColdLaunch: true,
        consumed: false,
        sequence: 1,
        platform: 'android'
      };
      TasklyLaunchAnimation.resetForTests();
      const isFreshForceStop = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isFreshForceStop, true, 'Force-stopped Android relaunch with new PID must trigger animation');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), true);
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);
      assert.strictEqual(consumedLaunchId, '5892-1796118999000-1-uuid-b');
      TasklyLaunchAnimation.finish();
    });

    test('Scenario 6 (Android Resume & OS State Restore): Backgrounding/resuming or Activity restoration NEVER replays animation', async () => {
      let appStateCallback = null;
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          App: {
            addListener: (event, cb) => {
              if (event === 'appStateChange') appStateCallback = cb;
            }
          },
          DeviceCompat: {
            getLaunchContext: async () => ({
              launchId: '5892-restored',
              pid: 5892,
              isColdLaunch: false,
              consumed: false,
              sequence: 0,
              platform: 'android'
            }),
            consumeLaunchContext: async () => ({ consumed: true })
          }
        }
      };

      setAuthenticatedSession();
      TasklyLaunchAnimation.bindLifecycleListeners();
      assert.strictEqual(typeof appStateCallback, 'function');

      // OS Activity state restoration (savedInstanceState != null -> isColdLaunch: false) must NOT play
      const isFreshRestored = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isFreshRestored, false, 'Activity state restoration must NOT be treated as a cold launch');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false);

      // Background -> foreground resume via Capacitor App.appStateChange must NEVER play
      appStateCallback({ isActive: false });
      assert.strictEqual(TasklyLaunchAnimation.state.wasBackgrounded, true);
      appStateCallback({ isActive: true });
      assert.ok(TasklyLaunchAnimation.state.lastResumeAt > 0);
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false, 'Background resume must NEVER start animation');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('resume'), false);
    });

    test('Scenario 9 (PWA Cold Launch): PWA completely closed and reopened with active session triggers animation', async () => {
      setAuthenticatedSession();
      // Fresh PWA window has empty sessionStorage and navType === 'navigate'
      mockSessionStorage.clear();
      mockNavType = 'navigate';

      const isFresh = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isFresh, true);
      assert.strictEqual(TasklyLaunchAnimation.state.launchSource, 'web_pwa');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), true);
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);
      TasklyLaunchAnimation.finish();
    });

    test('Scenario 7: Ordinary dashboard navigation and modal actions NEVER trigger animation', () => {
      setAuthenticatedSession();
      TasklyLaunchAnimation.evaluateFreshLaunch();
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      TasklyLaunchAnimation.finish();

      app.showMainFlow('calendar');
      app.showMainFlow('progress');
      app.showMainFlow('profile');
      app.showMainFlow('home');

      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('navigation'), false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('modal'), false);
    });

    test('Scenario 8: Browser refresh does NOT trigger fresh-launch animation', () => {
      setAuthenticatedSession();

      // Case A: sessionStorage already active (standard browser refresh in same tab)
      mockSessionStorage.set('taskly_launch_session_active', '1');
      mockNavType = 'reload';
      const isFreshReload = TasklyLaunchAnimation.evaluateFreshLaunch();
      assert.strictEqual(isFreshReload, false, 'Browser refresh must not be classified as fresh launch');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false);

      // Case B: even if sessionStorage was empty, navType === 'reload' blocks fresh_launch
      TasklyLaunchAnimation.resetForTests();
      mockSessionStorage.clear();
      mockNavType = 'reload';
      assert.strictEqual(TasklyLaunchAnimation.evaluateFreshLaunch(), false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false);
    });

    test('Scenario 10 (Expired Session): Expired or invalid authentication session NEVER shows welcome animation and releases curtain cleanly', () => {
      // Simulate cached session curtain active before auth validation detects expiration
      setAuthenticatedSession();
      const overlay = mockElements.get('taskly-launch-animation');
      assert.strictEqual(TasklyLaunchAnimation.prepareLaunchCurtain(), true);
      assert.strictEqual(overlay.classList.contains('is-preparing'), true);

      // Auth validation fails / expires -> syncAuthSignOut releases curtain cleanly
      app.syncAuthSignOut();
      assert.strictEqual(TasklyLaunchAnimation.state.isPreparing, false);
      assert.strictEqual(overlay.classList.contains('is-preparing'), false);
      assert.strictEqual(overlay.getAttribute('aria-hidden'), 'true');

      const isFresh = TasklyLaunchAnimation.evaluateFreshLaunch();
      assert.strictEqual(isFresh, true);
      assert.strictEqual(app.isAuthenticated(), false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false, 'Expired session must NOT play animation');
      assert.strictEqual(TasklyLaunchAnimation.canPlay('login'), false, 'Invalid session must NOT play animation');
    });

    test('Scenario 10: Offline launch with valid cached authenticated session plays animation gracefully', () => {
      // Cached authenticated user offline (token present in state/localStorage)
      setAuthenticatedSession();
      const isFresh = TasklyLaunchAnimation.evaluateFreshLaunch();
      assert.strictEqual(isFresh, true);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), true);

      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);

      // Simulate missing/failed image asset gracefully activating fallback without crashing
      const overlay = mockElements.get('taskly-launch-animation');
      const scene1Img = overlay.children[0].children[0];
      assert.strictEqual(typeof scene1Img.onerror, 'function');
      scene1Img.onerror();
      assert.strictEqual(mockElements.get('taskly-launch-fallback').style.display, 'flex');

      TasklyLaunchAnimation.finish();
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false);
    });

    test('Scenario 11: Reduced-motion preference skips multi-scene animation without blocking dashboard', async () => {
      setAuthenticatedSession();
      mockReducedMotion = true;
      TasklyLaunchAnimation.evaluateFreshLaunch();

      let callbackRan = false;
      const res = await TasklyLaunchAnimation.play({
        reason: 'fresh_launch',
        onComplete: () => { callbackRan = true; }
      });

      assert.strictEqual(res.skippedReducedMotion, true);
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false);
      assert.strictEqual(TasklyLaunchAnimation.state.timers.length, 0);
      assert.strictEqual(callbackRan, true, 'Dashboard completion callback must run immediately');
    });

    test('Graceful failure when overlay DOM is missing does not block dashboard access', async () => {
      setAuthenticatedSession();
      mockElements.clear();
      TasklyLaunchAnimation.evaluateFreshLaunch();

      let callbackRan = false;
      const res = await TasklyLaunchAnimation.play({
        reason: 'fresh_launch',
        onComplete: () => { callbackRan = true; }
      });
      assert.strictEqual(res.missingDom, true);
      assert.strictEqual(callbackRan, true);
      assert.strictEqual(TasklyLaunchAnimation.state.timers.length, 0);
    });

    test('Scene progression activates Scenes 1 through 5 sequentially with accurate dots and captions, and cleans up all timers', () => {
      setAuthenticatedSession();
      TasklyLaunchAnimation.evaluateFreshLaunch();
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });

      const overlay = mockElements.get('taskly-launch-animation');
      const caption = mockElements.get('taskly-launch-caption');
      const scenes = overlay.querySelectorAll('.taskly-launch-scene');
      const dots = overlay.querySelectorAll('.taskly-launch-dot');

      // Scene 1 active immediately
      assert.strictEqual(TasklyLaunchAnimation.state.currentScene, 1);
      assert.strictEqual(scenes[0].classList.contains('is-active'), true);
      assert.strictEqual(dots[0].classList.contains('is-active'), true);
      assert.ok(caption.textContent.length > 0);

      // Step through Scenes 2 -> 5 and confirm active/previous/complete state transitions
      const elements = TasklyLaunchAnimation._getOverlayElements();
      for (let s = 2; s <= 5; s++) {
        TasklyLaunchAnimation._activateScene(s, elements);
        assert.strictEqual(TasklyLaunchAnimation.state.currentScene, s);
        assert.strictEqual(scenes[s - 1].classList.contains('is-active'), true, `Scene ${s} should be active`);
        assert.strictEqual(scenes[s - 2].classList.contains('is-previous'), true, `Scene ${s - 1} should be previous`);
        assert.strictEqual(dots[s - 1].classList.contains('is-active'), true, `Dot ${s} should be active`);
        assert.strictEqual(dots[s - 2].classList.contains('is-complete'), true, `Dot ${s - 1} should be complete`);
      }
      assert.strictEqual(caption.textContent, 'Ready!');

      // Back/forward browser navigation must also never trigger fresh_launch
      TasklyLaunchAnimation.finish();
      assert.strictEqual(TasklyLaunchAnimation.state.timers.length, 0);
      TasklyLaunchAnimation.resetForTests();
      mockSessionStorage.clear();
      mockNavType = 'back_forward';
      assert.strictEqual(TasklyLaunchAnimation.evaluateFreshLaunch(), false);
      assert.strictEqual(TasklyLaunchAnimation.canPlay('fresh_launch'), false);
    });
  });
});
