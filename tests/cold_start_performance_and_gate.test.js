const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
const MAIN_ACTIVITY = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'MainActivity.java'),
  'utf8'
);
const DEVICE_COMPAT = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'DeviceCompatPlugin.java'),
  'utf8'
);
const CAPACITOR_CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'capacitor.config.json'), 'utf8')
);

function makeEl(id, attrs = {}) {
  const classes = new Set();
  const attrMap = new Map(Object.entries(attrs));
  return {
    id,
    textContent: '',
    innerHTML: '',
    style: {},
    children: [],
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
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
    getAttribute: (k) => attrMap.has(k) ? attrMap.get(k) : null,
    removeAttribute: (k) => attrMap.delete(k),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
}

describe('Taskly Build 22 — Cold-Start Zero-Flash Gate, Performance & Lifecycle Repair Suite', () => {
  let app;
  let TasklyLaunchAnimation;
  let htmlEl;
  let overlayEl;
  let localMap;
  let sessionMap;
  let splashHideCount;

  beforeEach(() => {
    localMap = new Map();
    sessionMap = new Map();
    splashHideCount = 0;

    htmlEl = makeEl('html');
    const scenes = [1, 2, 3, 4, 5].map(n => makeEl(`scene-${n}`, { 'data-scene': String(n) }));
    const dots = [1, 2, 3, 4, 5].map(n => makeEl(`dot-${n}`, { 'data-dot': String(n) }));
    overlayEl = makeEl('taskly-launch-animation');
    overlayEl.querySelectorAll = (sel) => {
      if (sel === '.taskly-launch-scene') return scenes;
      if (sel === '.taskly-launch-dot') return dots;
      return [];
    };
    const els = new Map([
      ['taskly-launch-animation', overlayEl],
      ['taskly-launch-caption', makeEl('taskly-launch-caption')],
      ['taskly-launch-fallback', makeEl('taskly-launch-fallback')]
    ]);

    global.document = {
      documentElement: htmlEl,
      body: makeEl('body'),
      getElementById: (id) => els.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    };
    global.localStorage = {
      get length() { return localMap.size; },
      key: (i) => Array.from(localMap.keys())[i] || null,
      getItem: (k) => localMap.has(k) ? localMap.get(k) : null,
      setItem: (k, v) => localMap.set(k, String(v)),
      removeItem: (k) => localMap.delete(k),
      clear: () => localMap.clear()
    };
    global.sessionStorage = {
      getItem: (k) => sessionMap.has(k) ? sessionMap.get(k) : null,
      setItem: (k, v) => sessionMap.set(k, String(v)),
      removeItem: (k) => sessionMap.delete(k),
      clear: () => sessionMap.clear()
    };
    global.window = {
      location: { protocol: 'https:', origin: 'https://localhost', hostname: 'localhost', pathname: '/', search: '', hash: '' },
      matchMedia: () => ({ matches: false }),
      addEventListener: () => {},
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          SplashScreen: {
            hide: async () => { splashHideCount++; }
          },
          DeviceCompat: {
            getLaunchContext: async () => ({
              launchId: '5001-1796200000000-1-cold',
              pid: 5001,
              launchTimestampMs: 1796200000000,
              activityCreateElapsedMs: 10000,
              webViewReadyElapsedMs: 10180,
              elapsedSinceActivityCreateMs: 220,
              webViewInitDurationMs: 180,
              isColdLaunch: true,
              consumed: false,
              sequence: 1,
              platform: 'android'
            }),
            consumeLaunchContext: async ({ launchId }) => ({ consumed: true, launchId })
          }
        }
      }
    };

    delete require.cache[require.resolve('../public/app')];
    app = require('../public/app');
    TasklyLaunchAnimation = app.TasklyLaunchAnimation;
    TasklyLaunchAnimation.resetForTests();
    splashHideCount = 0;
  });

  describe('1. Zero-Flash First-Frame Gate & Native Surface Configuration', () => {
    test('index.html preloads Scene 1 with fetchpriority=high, loads fonts non-blocking, and installs synchronous first-frame gate', () => {
      assert.match(INDEX_HTML, /<link\s+rel="preload"\s+as="image"\s+href="\/assets\/welcome\/scene-1-welcome\.webp"/);
      assert.match(INDEX_HTML, /fonts\.googleapis\.com[\s\S]*media="print"\s+onload="this\.media='all'"/);
      assert.ok(INDEX_HTML.includes('taskly-launch-gate-active'), 'Must install synchronous first-frame gate in <head>');
      assert.ok(INDEX_HTML.includes('prefers-reduced-motion: reduce'), 'Inline gate must respect reduced motion');
    });

    test('styles.css strictly hides #main-flow underneath html.taskly-launch-gate-active and uses zero-dip crossfades', () => {
      assert.match(STYLES_CSS, /html\.taskly-launch-gate-active\s+#main-flow[\s\S]*visibility:\s*hidden\s*!important/);
      assert.match(STYLES_CSS, /html\.taskly-launch-gate-active\s+#taskly-launch-animation[\s\S]*display:\s*flex\s*!important/);
      assert.match(STYLES_CSS, /\.taskly-launch-scene\.is-previous\s*\{[\s\S]*opacity:\s*1;/);
      assert.match(STYLES_CSS, /\.taskly-launch-scene\s*\{[\s\S]*transition:\s*opacity\s+220ms/);
    });

    test('capacitor.config.json removes arbitrary 1800ms splash delay and aligns #FFFAF5 background', () => {
      assert.strictEqual(CAPACITOR_CONFIG.plugins.SplashScreen.launchShowDuration, 0);
      assert.strictEqual(CAPACITOR_CONFIG.plugins.SplashScreen.launchAutoHide, false);
      assert.strictEqual(CAPACITOR_CONFIG.plugins.SplashScreen.backgroundColor, '#FFFAF5');
    });

    test('MainActivity and DeviceCompatPlugin paint #FFFAF5 launch background and report native startup timings', () => {
      assert.ok(MAIN_ACTIVITY.includes('#FFFAF5'), 'MainActivity must paint ivory launch background');
      assert.ok(MAIN_ACTIVITY.includes('SystemClock.elapsedRealtime()'), 'MainActivity must capture monotonic timestamps');
      assert.ok(DEVICE_COMPAT.includes('elapsedSinceActivityCreateMs'), 'DeviceCompatPlugin must expose native elapsed startup timing');
      assert.ok(DEVICE_COMPAT.includes('webViewInitDurationMs'), 'DeviceCompatPlugin must expose WebView init duration');
    });
  });

  describe('2. Lifecycle, Gate Release, Deferred Work & Telemetry', () => {
    test('Launch gate stays engaged throughout all 5 scenes and releases only on finish/exit, flushing deferred work', async () => {
      app.state.userToken = 'valid-jwt';
      app.state.user.id = 'u-1';
      app.state.user.isEmailVerified = true;
      app.state.flow = 'main';

      const isCold = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isCold, true);
      assert.strictEqual(TasklyLaunchAnimation.state.metrics.webViewInitDurationMs, 180);

      let deferredRan = false;
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      TasklyLaunchAnimation.runAfterAnimation(() => { deferredRan = true; });

      assert.strictEqual(htmlEl.classList.contains('taskly-launch-gate-active'), true, 'Gate must hide dashboard while playing');
      assert.strictEqual(deferredRan, false, 'Deferred non-essential widgets must wait until after animation');
      assert.strictEqual(splashHideCount, 1, 'Native splash must hide immediately once Scene 1 activates');

      TasklyLaunchAnimation.finish();
      assert.strictEqual(htmlEl.classList.contains('taskly-launch-gate-active'), false, 'Gate must release when animation finishes');
      assert.strictEqual(deferredRan, true, 'Deferred startup queue must execute once animation completes');

      const metrics = TasklyLaunchAnimation.getPerformanceMetrics();
      assert.strictEqual(metrics.sceneDurationMs, 650);
      assert.strictEqual(metrics.totalDurationMs, 3250);
      assert.ok(metrics.firstAnimationFrameMs !== null);
      assert.ok(metrics.animationCompleteMs !== null);
    });

    test('Signed-out / expired session immediately aborts animation and releases launch gate without exposing dashboard', () => {
      htmlEl.classList.add('taskly-launch-gate-active');
      app.state.userToken = 'expired-jwt';
      app.state.user.id = 'u-1';
      app.state.user.isEmailVerified = true;
      app.state.flow = 'main';

      TasklyLaunchAnimation.state.isFreshLaunchSession = true;
      TasklyLaunchAnimation.state.launchEvaluated = true;
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, true);

      // Session invalidated during concurrent auth check
      app.syncAuthSignOut();
      assert.strictEqual(TasklyLaunchAnimation.state.isPlaying, false);
      assert.strictEqual(htmlEl.classList.contains('taskly-launch-gate-active'), false, 'Gate must release so sign-in screen shows immediately');
    });

    test('Activity recreation / rotation (isColdLaunch=false) and consumed WebView reload never replay animation', async () => {
      // 1. Activity recreation / rotation
      global.window.Capacitor.Plugins.DeviceCompat.getLaunchContext = async () => ({
        launchId: '5001-restored',
        pid: 5001,
        isColdLaunch: false,
        consumed: false,
        sequence: 0,
        platform: 'android'
      });
      const isColdRecreated = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isColdRecreated, false);

      // 2. WebView reload after launchId already consumed
      TasklyLaunchAnimation.resetForTests();
      global.window.Capacitor.Plugins.DeviceCompat.getLaunchContext = async () => ({
        launchId: '5001-1796200000000-1-cold',
        pid: 5001,
        isColdLaunch: true,
        consumed: true,
        sequence: 1,
        platform: 'android'
      });
      const isColdReload = await TasklyLaunchAnimation.evaluateLaunchContext();
      assert.strictEqual(isColdReload, false);
    });

    test('Supabase public config caching avoids blocking remote fetch on returning cold launches', () => {
      assert.ok(APP_JS.includes('taskly_supabase_config_cache'), 'Must cache public Supabase config for instant returning launches');
      assert.ok(APP_JS.includes('fetchConfigWithTimeout'), 'Must bound /api/config fetch with AbortController timeout for offline resilience');
    });
  });
});
