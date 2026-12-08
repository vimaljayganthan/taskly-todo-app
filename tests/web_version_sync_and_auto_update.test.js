const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const PROD_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8'));
const PUBLIC_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'version-manifest.json'), 'utf8'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const SW_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
const VERCEL_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
const APP_JS_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

const mockStorage = new Map();
global.localStorage = {
  getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k),
  clear: () => mockStorage.clear()
};

function createMockElement(id = '', tag = 'div') {
  const attributes = {};
  const children = [];
  return {
    id,
    tagName: tag.toUpperCase(),
    children,
    className: '',
    scrollTop: 0,
    title: '',
    classList: {
      classes: new Set(),
      add(...cs) { cs.forEach(c => this.classes.add(c)); },
      remove(...cs) { cs.forEach(c => this.classes.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.classes.has(c)) this.classes.delete(c);
          else this.classes.add(c);
        } else if (force) this.classes.add(c);
        else this.classes.delete(c);
      },
      contains(c) { return this.classes.has(c); }
    },
    style: {},
    dataset: {},
    value: '',
    textContent: '',
    innerHTML: '',
    setAttribute(name, value) { attributes[name] = String(value); },
    getAttribute(name) { return attributes[name] || null; },
    removeAttribute(name) { delete attributes[name]; },
    appendChild(child) { children.push(child); return child; },
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

const mockElements = new Map();
function getMockElement(id) {
  if (!mockElements.has(id)) {
    mockElements.set(id, createMockElement(id));
  }
  return mockElements.get(id);
}

global.document = {
  body: createMockElement('body', 'body'),
  getElementById: (id) => getMockElement(id),
  querySelector: (sel) => {
    if (typeof sel === 'string' && (sel.startsWith('#') || sel.startsWith('.'))) {
      return getMockElement(sel.slice(1));
    }
    return null;
  },
  querySelectorAll: () => [],
  createElement: (tag) => createMockElement('', tag),
  addEventListener: () => {},
  removeEventListener: () => {}
};

global.window = {
  Capacitor: undefined,
  location: {
    protocol: 'https:',
    origin: 'https://taskly-todo-app-4z1c.vercel.app',
    hostname: 'taskly-todo-app-4z1c.vercel.app'
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  open: () => {}
};

const { TasklyUpdateManager } = require('../public/app.js');

describe('Taskly — Web Version Synchronization & Automatic Website Updates Suite', () => {
  beforeEach(() => {
    mockStorage.clear();
    mockElements.clear();
    global.window.Capacitor = undefined;
    delete global.window.__TASKLY_FORCE_ENV__;
    delete global.window.__TASKLY_PREVIEW_MODE__;
    global.window.location = {
      protocol: 'https:',
      origin: 'https://taskly-todo-app-4z1c.vercel.app',
      hostname: 'taskly-todo-app-4z1c.vercel.app'
    };
    TasklyUpdateManager.state.manifest = null;
    TasklyUpdateManager.state.latestVersionName = null;
    TasklyUpdateManager.state.latestVersionCode = null;
    TasklyUpdateManager.state.webVersionName = TasklyUpdateManager.config.webVersionName;
    TasklyUpdateManager.state.webVersionCode = TasklyUpdateManager.config.webVersionCode;
    TasklyUpdateManager.state.webDisplayBuild = TasklyUpdateManager.config.webDisplayBuild;
    TasklyUpdateManager.state.installedVersionName = null;
    TasklyUpdateManager.state.installedVersionCode = null;
    TasklyUpdateManager.state.updateStatus = 'idle';
  });

  describe('1. Manifest & Package Metadata Synchronization', () => {
    test('Both manifests are byte-identical and contain matching web-version metadata for v2.12.1 (Build 28.1)', () => {
      assert.deepStrictEqual(PROD_MANIFEST, PUBLIC_MANIFEST);
      assert.strictEqual(PROD_MANIFEST.webVersion, '2.12.1');
      assert.strictEqual(PROD_MANIFEST.webVersionCode, 281);
      assert.strictEqual(PROD_MANIFEST.webDisplayBuild, '28.1');
      assert.strictEqual(PROD_MANIFEST.latestVersion, '2.12.1');
      assert.strictEqual(PROD_MANIFEST.versionCode, 281);
      assert.strictEqual(PROD_MANIFEST.displayBuild, '28.1');
    });

    test('Release history, APK URLs, and SHA-256 values remain completely intact (28 releases)', () => {
      assert.strictEqual(PROD_MANIFEST.history.length, 28);
      assert.strictEqual(PROD_MANIFEST.apkDownloadUrl, 'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.12.1-b28.1/taskly-v2.12.1.apk');
      assert.match(PROD_MANIFEST.sha256, /^[0-9a-f]{64}$/);
      const b28 = PROD_MANIFEST.history.find(h => h.versionCode === 280);
      assert.ok(b28, 'Build 28 must remain in history');
      assert.strictEqual(b28.sha256, '0bb0343f75315e9fd9028de4bdb5e75eef6d5a0038150ecaf315391b409596d9');
      const b27 = PROD_MANIFEST.history.find(h => h.versionCode === 270);
      assert.ok(b27, 'Build 27 must remain in history');
      assert.strictEqual(b27.sha256, '553ff9a28c8ad80a966b541015ab2fb5087cefd7a84d40571889b157c8a47ece');
      const b25 = PROD_MANIFEST.history.find(h => h.versionCode === 250);
      assert.ok(b25, 'Build 25 must remain in history');
      assert.match(b25.sha256, /^[0-9a-f]{64}$/);
      const b24 = PROD_MANIFEST.history.find(h => h.versionCode === 240);
      assert.ok(b24, 'Build 24 must remain in history');
      assert.strictEqual(b24.sha256, '74e8e62dbbe17e93e5f93de3a4b4201334dd89d9f09ad62521d9696f1a69b776');
      const b23 = PROD_MANIFEST.history.find(h => h.versionCode === 230);
      assert.ok(b23, 'Build 23 must remain in history');
      assert.strictEqual(b23.sha256, '9e137c2d143f65b56b55d072d560608fa76c0abbc016d0bfd72b728f233bac88');
      const b22 = PROD_MANIFEST.history.find(h => h.versionCode === 220);
      assert.ok(b22, 'Build 22 must remain in history');
      assert.strictEqual(b22.sha256, '93a8c59e0c2c02367c5fa9599b20141952f6c0e46b3926a8e98736be4ed6a394');
      const b21 = PROD_MANIFEST.history.find(h => h.versionCode === 210);
      assert.ok(b21, 'Build 21 must remain in history');
      assert.strictEqual(b21.sha256, '6e953d24349586fb9fbd760df4b72ccf8b39c996ce148fe2ff4b7f76acbedb22');
      const b20 = PROD_MANIFEST.history.find(h => h.versionCode === 200);
      assert.ok(b20, 'Build 20 must remain in history');
      assert.strictEqual(b20.sha256, '44c99a777a8c5d137dc50c2cfbc75a57876ff17003fc22816761aa8c99d5756a');
      const b19 = PROD_MANIFEST.history.find(h => h.versionCode === 190);
      assert.ok(b19, 'Build 19 must remain in history');
      assert.strictEqual(b19.sha256, '1fdb13c73bb8f0fd82619fdbdc17de78bb95d8b9c7d99d9f65a9313e3317a334');
      const b18 = PROD_MANIFEST.history.find(h => h.versionCode === 180);
      assert.ok(b18, 'Build 18 must remain in history');
      assert.strictEqual(b18.sha256, 'b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f');
      const b16 = PROD_MANIFEST.history.find(h => h.versionCode === 160);
      assert.ok(b16, 'Build 16 must remain in history');
    });

    test('package.json version is updated to 2.12.1', () => {
      assert.strictEqual(PACKAGE_JSON.version, '2.12.1');
    });
  });

  describe('2. Manifest-Driven Production Web Version Synchronization', () => {
    test('Production web version follows the loaded manifest (v2.12.1 Build 28.1) and is not hardcoded to Build 16', async () => {
      global.fetch = async (url) => {
        if (url.startsWith('/version-manifest.json')) {
          return { ok: true, json: async () => PROD_MANIFEST };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      };

      await TasklyUpdateManager.loadInitialManifest();
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();

      assert.strictEqual(TasklyUpdateManager.state.webVersionName, '2.12.1');
      assert.strictEqual(TasklyUpdateManager.state.webVersionCode, 281);
      assert.strictEqual(TasklyUpdateManager.state.webDisplayBuild, '28.1');
      assert.strictEqual(TasklyUpdateManager.state.installedVersionName, null, 'Web must not set Android installedVersionName');
      assert.strictEqual(TasklyUpdateManager.state.installedVersionCode, null, 'Web must not set Android installedVersionCode');

      assert.strictEqual(getMockElement('label-installed-version').textContent, 'Web Version');
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(getMockElement('profile-version-badge').textContent, 'v2.12.1');

      // Source check: production_web branch does not hardcode '2.4.0' or 160
      const prodBranchMatch = APP_JS_SOURCE.match(/else if \(env === 'production_web'\) \{([\s\S]*?)\} else if \(env === 'untrusted_web'\)/);
      assert.ok(prodBranchMatch, 'production_web branch must exist in detectInstalledVersion');
      assert.doesNotMatch(prodBranchMatch[1], /webVersionName\s*=\s*['"]2\.4\.0['"]/, 'Must not hardcode webVersionName to 2.4.0');
      assert.doesNotMatch(prodBranchMatch[1], /webVersionCode\s*=\s*160\b/, 'Must not hardcode webVersionCode to 160');
    });

    test('Changing manifest version dynamically updates the web-version display (web* fields and fallback fields)', async () => {
      // 1. Manifest with explicit webVersion / webVersionCode / webDisplayBuild (e.g. a future patch)
      const futureManifestExplicit = {
        latestVersion: '2.12.1',
        versionCode: 281,
        displayBuild: '28.1',
        webVersion: '2.12.2',
        webVersionCode: 282,
        webDisplayBuild: '28.2',
        title: 'Taskly v2.12.1',
        history: [
          ...PROD_MANIFEST.history
        ]
      };

      TasklyUpdateManager.setCachedManifest(futureManifestExplicit);
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();

      assert.strictEqual(TasklyUpdateManager.state.webVersionName, '2.12.2');
      assert.strictEqual(TasklyUpdateManager.state.webVersionCode, 282);
      assert.strictEqual(TasklyUpdateManager.state.webDisplayBuild, '28.2');
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'v2.12.2 (Build 28.2)');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(getMockElement('profile-version-badge').textContent, 'v2.12.2');

      // 2. Manifest omitting web* fields falls back cleanly to latestVersion / versionCode / displayBuild
      const futureManifestFallback = {
        latestVersion: '2.13.0',
        versionCode: 290,
        displayBuild: '29',
        title: 'Taskly v2.13.0',
        history: [
          { version: '2.13.0', versionName: '2.13.0', versionCode: 290, displayBuild: '29', title: 'Taskly v2.13.0' },
          ...PROD_MANIFEST.history
        ]
      };

      TasklyUpdateManager.setCachedManifest(futureManifestFallback);
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();

      assert.strictEqual(TasklyUpdateManager.state.webVersionName, '2.13.0');
      assert.strictEqual(TasklyUpdateManager.state.webVersionCode, 290);
      assert.strictEqual(TasklyUpdateManager.state.webDisplayBuild, '29');
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'v2.13.0 (Build 29)');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'v2.13.0 (Build 29)');
    });
  });

  describe('3. Platform Independence — Android Native, Preview & Untrusted Domains', () => {
    test('Android installed version detection remains strictly independent via Capacitor plugins', async () => {
      global.window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          ApkInstaller: {
            getAppInfo: async () => ({ versionName: '2.5.0', versionCode: 180 })
          }
        }
      };

      TasklyUpdateManager.setCachedManifest(PROD_MANIFEST); // Manifest is v2.12.1 (281)
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();

      // Installed APK must stay v2.5.0 (180), NOT overwritten by manifest webVersion 2.12.1 (281)
      assert.strictEqual(TasklyUpdateManager.state.installedVersionName, '2.5.0');
      assert.strictEqual(TasklyUpdateManager.state.installedVersionCode, 180);
      assert.strictEqual(getMockElement('label-installed-version').textContent, 'Installed Version');
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'v2.5.0 (Build 18)');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(TasklyUpdateManager.isUpdateAvailable(180, 281), true);
    });

    test('Vercel preview and untrusted domains retain existing isolated behavior', async () => {
      // 1. Vercel preview
      global.window.location = { protocol: 'https:', origin: 'https://taskly-preview-abc.vercel.app', hostname: 'taskly-preview-abc.vercel.app' };
      assert.strictEqual(TasklyUpdateManager.detectDeploymentEnvironment(), 'vercel_preview');
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();
      assert.strictEqual(getMockElement('label-installed-version').textContent, 'Preview Build');
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'v2.12.1-preview (Build 28.1)');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(TasklyUpdateManager.state.installedVersionName, null);

      // 2. Untrusted custom domain
      global.window.location = { protocol: 'https:', origin: 'https://unknown-mirror.example.org', hostname: 'unknown-mirror.example.org' };
      assert.strictEqual(TasklyUpdateManager.detectDeploymentEnvironment(), 'untrusted_web');
      await TasklyUpdateManager.detectInstalledVersion();
      TasklyUpdateManager.renderUI();
      assert.strictEqual(TasklyUpdateManager.state.webVersionName, null);
      assert.strictEqual(TasklyUpdateManager.state.webVersionCode, null);
      assert.strictEqual(TasklyUpdateManager.state.webDisplayBuild, null);
      assert.strictEqual(getMockElement('val-installed-version').textContent, 'Untrusted / Unverified');
      assert.strictEqual(getMockElement('val-latest-version').textContent, 'Unavailable (Untrusted Domain)');
    });
  });

  describe('4. Service Worker Automatic Updates & Cache-Busting Consistency', () => {
    test('Service worker CACHE_NAME is incremented to taskly-pwa-v2.12.1 and matches HTML asset query versions', () => {
      assert.match(SW_JS, /const\s+CACHE_NAME\s*=\s*['"]taskly-pwa-v2\.12\.1['"]/);
      assert.ok(!SW_JS.includes("'taskly-pwa-v2.4.1'"), 'Obsolete CACHE_NAME taskly-pwa-v2.4.1 must be replaced');

      const cssLinkMatch = INDEX_HTML.match(/href="\/styles\.css\?v=([^"]+)"/);
      const jsScriptMatch = INDEX_HTML.match(/src="\/app\.js\?v=([^"]+)"/);
      assert.ok(cssLinkMatch, 'index.html must include versioned styles.css link');
      assert.ok(jsScriptMatch, 'index.html must include versioned app.js script');
      assert.strictEqual(cssLinkMatch[1], '2.12.1', 'styles.css cache-buster must match 2.12.1');
      assert.strictEqual(jsScriptMatch[1], '2.12.1', 'app.js cache-buster must match 2.12.1');
      assert.ok(SW_JS.includes(`'/styles.css?v=${cssLinkMatch[1]}'`), 'SW precache must match styles.css version');
      assert.ok(SW_JS.includes(`'/app.js?v=${jsScriptMatch[1]}'`), 'SW precache must match app.js version');
    });

    test('Service worker preserves network-first core delivery, offline fallback, exclusions, and immediate activation', () => {
      assert.ok(SW_JS.includes('self.skipWaiting()'), 'SW must activate immediately via skipWaiting()');
      assert.ok(SW_JS.includes('self.clients.claim()'), 'SW must claim clients immediately');
      assert.ok(SW_JS.includes("url.pathname.startsWith('/api/')"), 'SW must exclude /api/ endpoints');
      assert.ok(SW_JS.includes("url.hostname.includes('supabase.co')"), 'SW must exclude Supabase');
      assert.ok(SW_JS.includes("url.pathname.includes('-manifest.json')"), 'SW must exclude release manifests');
      assert.ok(SW_JS.includes("url.search.includes('code=')"), 'SW must exclude OAuth callbacks');
      assert.ok(SW_JS.includes("url.pathname === '/app.js'"), 'SW must use network-first for app.js');
      assert.ok(SW_JS.includes("url.pathname === '/styles.css'"), 'SW must use network-first for styles.css');
      assert.ok(SW_JS.includes("caches.match('/index.html')"), 'SW must keep offline fallback');
    });

    test('vercel.json serves /sw.js and /version-manifest.json with no-cache headers for immediate updates', () => {
      const headers = VERCEL_JSON.headers || [];
      const swRule = headers.find(h => h.source === '/sw.js');
      const manifestRule = headers.find(h => h.source === '/version-manifest.json');
      assert.ok(swRule, 'vercel.json must configure headers for /sw.js');
      assert.ok(manifestRule, 'vercel.json must configure headers for /version-manifest.json');
      assert.match(swRule.headers[0].value, /no-cache|max-age=0/i);
      assert.match(manifestRule.headers[0].value, /no-cache|max-age=0/i);
    });
  });
});
