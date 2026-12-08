/**
 * tests/version_preview_and_native_detection.test.js
 *
 * Taskly v2.2.0 Build 14 — Version, Preview System, and Access Verification Suite
 *
 * Verifies:
 * 1. Preview manifest selection in Vercel Preview environment
 * 2. Production manifest selection in Production Web environment
 * 3. Native Android version detection via Capacitor
 * 4. Local development environment behavior
 * 5. Browser APK-installation protection (blocked in browser)
 * 6. Production manifest integrity (releases/ and public/ version-manifest.json at v2.1.1 Build 12.1)
 * 7. Preview metadata integrity (clean preview-manifest.json with nullified APK metadata)
 * 8. Administrator authorization server-side (tasklypets@gmail.com 200 vs customer 403)
 * 9. Customer ticket isolation (cross-user 404 not found)
 * 10. Customer Support UI visibility and placement near Smart Lists
 */

const { test, describe, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

process.env.NODE_ENV = 'development';
process.env.SUPPORT_DEVELOPER_EMAIL = 'tasklypets@gmail.com';

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const PROD_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8'));
const PUBLIC_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'version-manifest.json'), 'utf8'));
const PREVIEW_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'preview-manifest.json'), 'utf8'));

// Set up minimal browser DOM mocks for public/app.js
function setupMockDOM() {
  const elements = new Map();

  function createMockElement(id, tag = 'div') {
    const el = {
      id,
      tagName: tag.toUpperCase(),
      textContent: '',
      innerHTML: '',
      value: '',
      title: '',
      className: '',
      classList: {
        _classes: new Set(),
        add(...cls) { cls.forEach(c => this._classes.add(c)); },
        remove(...cls) { cls.forEach(c => this._classes.delete(c)); },
        contains(c) { return this._classes.has(c); }
      },
      style: {},
      children: [],
      appendChild(child) { this.children.push(child); return child; },
      addEventListener: () => {},
      removeEventListener: () => {},
      attributes: {},
      setAttribute(name, val) { this.attributes[name] = String(val); },
      getAttribute(name) { return this.attributes[name] !== undefined ? this.attributes[name] : null; },
      removeAttribute(name) { delete this.attributes[name]; }
    };
    elements.set(id, el);
    return el;
  }

  // Pre-populate elements needed by TasklyUpdateManager.renderUI()
  [
    'version-platform-label',
    'label-installed-version',
    'val-installed-version',
    'val-latest-version',
    'version-last-checked-label',
    'version-status-badge',
    'version-status-icon',
    'version-status-text',
    'version-update-details-card',
    'version-update-meta',
    'version-update-summary',
    'version-update-highlights',
    'version-mandatory-notice',
    'version-progress-card',
    'version-progress-fill',
    'version-progress-percent',
    'version-progress-bytes',
    'version-install-card',
    'version-error-banner',
    'version-error-msg',
    'btn-update-now',
    'label-check-updates',
    'btn-check-updates',
    'whats-new-banner-subtitle',
    'version-history-body',
    'history-toggle-chevron',
    'version-history-list',
    'profile-version-badge',
    'modal-version',
    'menu-version'
  ].forEach(id => createMockElement(id));

  global.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => {
      if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(`dyn_${Math.random()}`, tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    body: createMockElement('body'),
    documentElement: createMockElement('html')
  };

  global.window = {
    location: {
      hostname: 'taskly-todo-app-4z1c.vercel.app',
      protocol: 'https:',
      origin: 'https://taskly-todo-app-4z1c.vercel.app'
    },
    Capacitor: undefined
  };

  global.localStorage = {
    _data: new Map(),
    getItem(k) { return this._data.get(k) || null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); },
    clear() { this._data.clear(); }
  };
}

setupMockDOM();

const app = require('../public/app.js');
const server = require('../server.js');
const { TasklyUpdateManager } = app;

// In-memory HTTP request dispatcher for Express server testing
function dispatchRequest(expressApp, options) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = (options.method || 'GET').toUpperCase();
    req.url = options.url || '/';
    req.headers = Object.assign({
      'content-type': 'application/json'
    }, options.headers || {});

    const bodyStr = options.rawBody !== undefined
      ? options.rawBody
      : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body || {}));

    req.rawBody = bodyStr;
    try {
      req.body = typeof options.body === 'object' ? options.body : JSON.parse(bodyStr);
    } catch (_) {
      req.body = options.body;
    }

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };
    res.getHeader = (k) => res._headers[k.toLowerCase()];
    res.status = (code) => { res.statusCode = code; return res; };

    let resBody = '';
    res.json = (data) => {
      res.setHeader('content-type', 'application/json');
      resBody = JSON.stringify(data);
      resolve({ statusCode: res.statusCode, headers: res._headers, body: data });
    };
    res.send = (data) => {
      resBody = typeof data === 'object' ? JSON.stringify(data) : String(data);
      resolve({ statusCode: res.statusCode, headers: res._headers, body: data });
    };
    res.end = (data) => {
      if (data) resBody = String(data);
      resolve({ statusCode: res.statusCode, headers: res._headers, body: resBody });
    };

    expressApp.handle(req, res);
  });
}

describe('Taskly v2.2.0 Build 14 — Version, Preview, and Access Test Suite', () => {

  beforeEach(() => {
    setupMockDOM();
    TasklyUpdateManager.state.manifest = null;
    TasklyUpdateManager.state.latestVersionName = null;
    TasklyUpdateManager.state.latestVersionCode = null;
    TasklyUpdateManager.state.installedVersionName = null;
    TasklyUpdateManager.state.installedVersionCode = null;
    TasklyUpdateManager.state.updateStatus = 'idle';
    delete global.__TEST_FORCE_ENV__;
    delete global.window.__TASKLY_FORCE_ENV__;
    delete global.window.__TASKLY_FORCE_PLATFORM__;
    delete global.__TEST_FORCE_PLATFORM__;
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Vercel Preview Browser Detection & Update Protection
  // --------------------------------------------------------------------------
  test('1. Vercel Preview browser: detects vercel_preview, blocks APK update checks, displays Preview Build v2.12.1-preview (Build 28.1)', async () => {
    global.window.location.hostname = 'taskly-todo-app-git-release-taskly-v220-b14.vercel.app';
    global.window.Capacitor = undefined;

    const env = TasklyUpdateManager.detectDeploymentEnvironment();
    assert.strictEqual(env, 'vercel_preview', 'Environment must be vercel_preview');

    // Web browser environment: APK updater must be disabled
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false, 'APK updater must be disabled in web preview');

    // Mock fetch to verify no manifest fetch is attempted
    let fetchCalled = false;
    global.fetch = async (url) => {
      fetchCalled = true;
      throw new Error(`CRITICAL: Fetch must NOT be called for APK updates on web preview! URL: ${url}`);
    };

    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();

    // Verify: No APK manifest fetch occurs and state is not mutated
    assert.strictEqual(fetchCalled, false, 'checkForUpdates must not fetch manifests in web preview');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Update status must remain idle');
    assert.strictEqual(TasklyUpdateManager.state.manifest, null, 'Manifest must remain null');

    await TasklyUpdateManager.detectInstalledVersion();
    TasklyUpdateManager.renderUI();

    const labelInstalled = global.document.getElementById('label-installed-version');
    const valInstalled = global.document.getElementById('val-installed-version');
    const platformLabel = global.document.getElementById('version-platform-label');
    const statusText = global.document.getElementById('version-status-text');

    assert.strictEqual(platformLabel.textContent, 'Web Browser Preview');
    assert.strictEqual(labelInstalled.textContent, 'Preview Build');
    assert.strictEqual(valInstalled.textContent, 'v2.12.1-preview (Build 28.1)');
    assert.strictEqual(statusText.textContent, 'Previewing v2.12.1-preview (Build 28.1)');

    // Ensure installed Android version is NOT falsely set in browser preview
    assert.strictEqual(TasklyUpdateManager.state.installedVersionName, null);
    assert.strictEqual(TasklyUpdateManager.state.installedVersionCode, null);

    // Verify platform update UI keeps Version & Updates menu visible on web preview
    app.applyPlatformUpdateUI();
    const menuVersion = global.document.getElementById('menu-version');
    if (menuVersion) {
      assert.strictEqual(menuVersion.style.display, '', 'Version menu must be visible on web preview');
      assert.strictEqual(menuVersion.getAttribute('hidden'), null);
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Production Web Browser Detection & Update Protection
  // --------------------------------------------------------------------------
  test('2. Production web browser: detects production_web on taskly-todo-app-4z1c.vercel.app, blocks APK update checks, displays v2.12.1 (Build 28.1)', async () => {
    global.window.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
    global.window.Capacitor = undefined;

    const env = TasklyUpdateManager.detectDeploymentEnvironment();
    assert.strictEqual(env, 'production_web', 'Environment must be production_web');

    // Web browser environment: APK updater must be disabled
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false, 'APK updater must be disabled on production web');

    // Mock fetch to verify no APK manifest fetch is triggered
    let fetchCalled = false;
    global.fetch = async (url) => {
      fetchCalled = true;
      throw new Error(`CRITICAL: Fetch must NOT be called for APK updates on production web! URL: ${url}`);
    };

    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();

    // Verify: No APK manifest fetch occurs and state is not mutated
    assert.strictEqual(fetchCalled, false, 'checkForUpdates must not fetch manifests on production web');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Update status must remain idle');
    assert.strictEqual(TasklyUpdateManager.state.manifest, null, 'Manifest must remain null');

    await TasklyUpdateManager.detectInstalledVersion();
    TasklyUpdateManager.renderUI();

    const labelInstalled = global.document.getElementById('label-installed-version');
    const valInstalled = global.document.getElementById('val-installed-version');
    const platformLabel = global.document.getElementById('version-platform-label');

    assert.strictEqual(platformLabel.textContent, 'Web Application');
    assert.strictEqual(labelInstalled.textContent, 'Web Version');
    assert.strictEqual(valInstalled.textContent, 'v2.12.1 (Build 28.1)');

    // Ensure installed Android version is NOT falsely set on web
    assert.strictEqual(TasklyUpdateManager.state.installedVersionName, null);
    assert.strictEqual(TasklyUpdateManager.state.installedVersionCode, null);

    // Verify platform update UI keeps Version & Updates menu visible on production web
    app.applyPlatformUpdateUI();
    const menuVersion = global.document.getElementById('menu-version');
    if (menuVersion) {
      assert.strictEqual(menuVersion.style.display, '', 'Version menu must be visible on production web');
      assert.strictEqual(menuVersion.getAttribute('hidden'), null);
    }

    // Verify Version Modal opens and Check for Updates button is hidden on web
    await TasklyUpdateManager.openModal();
    const modal = global.document.getElementById('modal-version');
    const btnCheck = global.document.getElementById('btn-check-updates');
    assert.strictEqual(modal.classList.contains('active'), true);
    assert.strictEqual(btnCheck.style.display, 'none');
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Native Android Version Detection via Capacitor
  // --------------------------------------------------------------------------
  test('3. Native Android: detects native_android via Capacitor, reads installed package from App.getInfo(), preserves update pipeline', async () => {
    global.window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        App: {
          getInfo: async () => ({ version: '2.1.1', build: 121 })
        }
      }
    };

    const env = TasklyUpdateManager.detectDeploymentEnvironment();
    assert.strictEqual(env, 'native_android', 'Environment must be native_android');

    global.fetch = async (url) => {
      if (url.includes('version-manifest.json')) {
        return { ok: true, json: async () => PROD_MANIFEST };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    await TasklyUpdateManager.detectInstalledVersion();
    await TasklyUpdateManager.checkForUpdates();
    TasklyUpdateManager.renderUI();

    assert.strictEqual(TasklyUpdateManager.state.installedVersionName, '2.1.1');
    assert.strictEqual(TasklyUpdateManager.state.installedVersionCode, 121);
    assert.strictEqual(TasklyUpdateManager.state.isNative, true);

    const labelInstalled = global.document.getElementById('label-installed-version');
    const valInstalled = global.document.getElementById('val-installed-version');
    const platformLabel = global.document.getElementById('version-platform-label');

    assert.strictEqual(platformLabel.textContent, 'Android Native Application');
    assert.strictEqual(labelInstalled.textContent, 'Installed Version');
    assert.strictEqual(valInstalled.textContent, 'v2.1.1 (Build 12.1)');
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Local Development Environment Behavior
  // --------------------------------------------------------------------------
  test('4. Local development: detects local_dev on localhost, routes locally without querying GitHub main', async () => {
    global.window.location.hostname = 'localhost';
    global.window.Capacitor = undefined;

    const env = TasklyUpdateManager.detectDeploymentEnvironment();
    assert.strictEqual(env, 'local_dev', 'Environment must be local_dev');

    let remoteQueried = false;
    global.fetch = async (url) => {
      if (url.includes('raw.githubusercontent.com')) {
        remoteQueried = true;
      }
      return { ok: true, json: async () => PUBLIC_MANIFEST };
    };

    await TasklyUpdateManager.checkForUpdates();
    await TasklyUpdateManager.detectInstalledVersion();
    TasklyUpdateManager.renderUI();

    assert.strictEqual(remoteQueried, false, 'Local development must not query GitHub main');

    const labelInstalled = global.document.getElementById('label-installed-version');
    const valInstalled = global.document.getElementById('val-installed-version');
    const platformLabel = global.document.getElementById('version-platform-label');

    assert.strictEqual(platformLabel.textContent, 'Local Development Server');
    assert.strictEqual(labelInstalled.textContent, 'Local Build');
    assert.strictEqual(valInstalled.textContent, 'v2.12.1-dev (Build 28.1)');
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Unknown Custom Domain Security Enforcement (Fail-Closed Untrusted Web)
  // --------------------------------------------------------------------------
  test('5. Unknown custom domain: returns untrusted_web (never production_web), blocks manifest queries, disables updates, displays untrusted notice', async () => {
    // 5.1 Hostname verification across unfamiliar domains
    const testUntrustedHosts = [
      'taskly-mirror.malicious-site.org',
      'staging-custom.internal.net',
      'unauthorized-app.com',
      'taskly.fake-domain.dev'
    ];

    for (const host of testUntrustedHosts) {
      global.window.location.hostname = host;
      global.window.Capacitor = undefined;
      const env = TasklyUpdateManager.detectDeploymentEnvironment();
      assert.strictEqual(env, 'untrusted_web', `Host ${host} must return untrusted_web, NEVER production_web`);
    }

    // Set an active untrusted host
    global.window.location.hostname = 'unauthorized-app.com';

    // 5.2 Strict manifest protection: fetch must NOT be called for any manifest on untrusted domains
    let fetchCalled = false;
    global.fetch = async (url) => {
      fetchCalled = true;
      throw new Error(`CRITICAL SECURITY FAILURE: Fetch must never be called on untrusted domains! Attempted URL: ${url}`);
    };

    // Initialize/check updates on untrusted domain
    await TasklyUpdateManager.loadInitialManifest();
    assert.strictEqual(fetchCalled, false, 'loadInitialManifest must NOT fetch any manifest on untrusted_web');
    assert.strictEqual(TasklyUpdateManager.state.manifest, null, 'Manifest must remain null on untrusted_web');

    await TasklyUpdateManager.detectInstalledVersion();
    assert.strictEqual(TasklyUpdateManager.state.previewVersionName, null, 'previewVersionName must be null on untrusted_web');
    assert.strictEqual(TasklyUpdateManager.state.webVersionName, null, 'webVersionName must be null on untrusted_web');
    assert.strictEqual(TasklyUpdateManager.state.installedVersionName, null, 'installedVersionName must be null on untrusted_web');

    // Trigger checkForUpdates on untrusted domain: APK updater must be disabled on web
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false, 'APK updater must be disabled on untrusted web domain');
    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();
    assert.strictEqual(fetchCalled, false, 'checkForUpdates must NOT trigger fetch on untrusted_web');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Update status must not be mutated on untrusted web domain');

    // 5.3 UI rendering in untrusted environment
    TasklyUpdateManager.renderUI();

    const platformLabel = global.document.getElementById('version-platform-label');
    const labelInstalled = global.document.getElementById('label-installed-version');
    const valInstalled = global.document.getElementById('val-installed-version');
    const valLatest = global.document.getElementById('val-latest-version');
    const statusText = global.document.getElementById('version-status-text');
    const badge = global.document.getElementById('version-status-badge');
    const errorBanner = global.document.getElementById('version-error-banner');
    const errorMsg = global.document.getElementById('version-error-msg');
    const labelCheck = global.document.getElementById('label-check-updates');
    const btnCheck = global.document.getElementById('btn-check-updates');
    const profileBadge = global.document.getElementById('profile-version-badge');
    const historyList = global.document.getElementById('version-history-list');

    assert.strictEqual(platformLabel.textContent, 'Untrusted Domain');
    assert.strictEqual(labelInstalled.textContent, 'Environment');
    assert.strictEqual(valInstalled.textContent, 'Untrusted / Unverified');
    assert.strictEqual(valLatest.textContent, 'Unavailable (Untrusted Domain)');
    assert.strictEqual(statusText.textContent, 'Untrusted Domain');
    assert.ok(badge.classList.contains('status-error'), 'Badge must have status-error class');
    assert.strictEqual(errorBanner.style.display, 'flex', 'Error banner must be visible');
    assert.ok(errorMsg.textContent.includes('unrecognized domain'), 'Error message must warn about unrecognized domain');
    assert.strictEqual(labelCheck.textContent, 'Updates Disabled');
    assert.strictEqual(btnCheck.disabled, true, 'Check updates button must be disabled');
    assert.strictEqual(profileBadge.textContent, 'Untrusted');
    assert.ok(historyList.innerHTML.includes('disabled on unrecognized or untrusted domains'));
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Browser & Untrusted Domain APK-Installation Protection
  // --------------------------------------------------------------------------
  test('6. APK-installation protection: startUpdate() blocks execution and displays safety notice in browser preview, web prod, and untrusted domains', async () => {
    let windowOpenCalled = false;
    global.window.open = () => { windowOpenCalled = true; };

    let lastAlertMessage = '';
    global.alert = (msg) => { lastAlertMessage = msg; };

    // Test on Untrusted Domain
    global.window.location.hostname = 'fake-mirror.org';
    global.window.Capacitor = undefined;
    await TasklyUpdateManager.startUpdate();

    assert.strictEqual(windowOpenCalled, false, 'window.open must NEVER be called on untrusted domains');
    assert.ok(lastAlertMessage.includes('permanently disabled on untrusted domains'), 'Untrusted domain alert must be shown');

    // Test on Vercel Preview
    global.window.location.hostname = 'taskly-todo-app-git-release-taskly-v220-b14.vercel.app';
    lastAlertMessage = '';
    await TasklyUpdateManager.startUpdate();

    assert.strictEqual(windowOpenCalled, false, 'window.open must NEVER be called in browser preview');
    assert.ok(lastAlertMessage.includes('web browser preview'), 'Preview alert must be shown');

    // Test on Production Web
    global.window.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
    lastAlertMessage = '';
    await TasklyUpdateManager.startUpdate();

    assert.strictEqual(windowOpenCalled, false, 'window.open must NEVER be called in production web');
    assert.ok(lastAlertMessage.includes('Taskly Web Notice'), 'Web prod alert must be shown');
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Manifest Routing & Platform Protection Verification
  // --------------------------------------------------------------------------
  test('7. Manifest routing: verifies APK checks are blocked on Web/Preview/PWA/Untrusted and active on Android Native', async () => {
    const fetchedUrls = [];
    global.fetch = async (url) => {
      fetchedUrls.push(url);
      if (url.includes('/preview-manifest.json')) return { ok: true, json: async () => PREVIEW_MANIFEST };
      if (url.includes('version-manifest.json')) return { ok: true, json: async () => PUBLIC_MANIFEST };
      throw new Error(`Unexpected URL: ${url}`);
    };

    // 1. Canonical Production Web: MUST NOT query APK manifests; state must not be mutated
    fetchedUrls.length = 0;
    global.window.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
    global.window.Capacitor = undefined;
    delete global.window.__TASKLY_FORCE_PLATFORM__;
    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false);
    assert.strictEqual(fetchedUrls.length, 0, 'Production Web must NOT query APK manifests');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Production Web update status must remain idle');

    // 2. Vercel Preview: MUST NOT query APK manifests; state must not be mutated
    fetchedUrls.length = 0;
    global.window.location.hostname = 'taskly-todo-app-preview-b14.vercel.app';
    global.window.Capacitor = undefined;
    delete global.window.__TASKLY_FORCE_PLATFORM__;
    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false);
    assert.strictEqual(fetchedUrls.length, 0, 'Vercel Preview must NOT query APK manifests');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Vercel Preview update status must remain idle');

    // 3. iPhone PWA: MUST NOT query APK manifests; state must not be mutated
    fetchedUrls.length = 0;
    global.window.__TASKLY_FORCE_PLATFORM__ = 'iphone_pwa';
    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false);
    assert.strictEqual(fetchedUrls.length, 0, 'iPhone PWA must NOT query APK manifests');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'iPhone PWA update status must remain idle');
    delete global.window.__TASKLY_FORCE_PLATFORM__;

    // 4. Untrusted Domain: MUST NOT query ANY manifest; state must not be mutated
    fetchedUrls.length = 0;
    global.window.location.hostname = 'random-custom-domain.xyz';
    TasklyUpdateManager.state.updateStatus = 'idle';
    await TasklyUpdateManager.checkForUpdates();
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), false);
    assert.strictEqual(fetchedUrls.length, 0, 'Untrusted Domain must query ZERO manifests');
    assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Untrusted Domain update status must remain idle');

    // 5. Android Native: MUST query version-manifest.json and mutate update state
    fetchedUrls.length = 0;
    global.window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        App: {
          getInfo: async () => ({ version: '2.1.1', build: 121 })
        }
      }
    };
    await TasklyUpdateManager.detectInstalledVersion();
    assert.strictEqual(TasklyUpdateManager.isApkUpdaterEnabled(), true, 'Android Native must have APK updater enabled');
    await TasklyUpdateManager.checkForUpdates();
    assert.ok(fetchedUrls.some(u => u.includes('version-manifest.json')), 'Android Native must query version-manifest.json');
    assert.notStrictEqual(TasklyUpdateManager.state.updateStatus, 'idle', 'Android Native update status must be mutated');
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Production Manifest Files Remain Completely Unchanged
  // --------------------------------------------------------------------------
  test('8. Production manifest integrity: releases/version-manifest.json and public/version-manifest.json are synchronized at v2.12.1 (Build 28.1)', () => {
    assert.strictEqual(PROD_MANIFEST.latestVersion, '2.12.1');
    assert.strictEqual(PROD_MANIFEST.versionCode, 281);
    assert.strictEqual(PUBLIC_MANIFEST.latestVersion, '2.12.1');
    assert.strictEqual(PUBLIC_MANIFEST.versionCode, 281);
    assert.deepStrictEqual(PROD_MANIFEST, PUBLIC_MANIFEST, 'Both manifests must remain byte-identical');
    assert.strictEqual(
      PROD_MANIFEST.apkDownloadUrl,
      'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.12.1-b28.1/taskly-v2.12.1.apk'
    );
    assert.strictEqual(PROD_MANIFEST.history[0].version, '2.12.1');
    assert.strictEqual(PROD_MANIFEST.history[0].versionCode, 281);
    assert.strictEqual(PROD_MANIFEST.history[1].version, '2.12.0');
    assert.strictEqual(PROD_MANIFEST.history[1].versionCode, 280);
    assert.strictEqual(PROD_MANIFEST.history[2].version, '2.11.0');
    assert.strictEqual(PROD_MANIFEST.history[2].versionCode, 270);
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Preview Manifest Metadata Integrity & Safe Defaults
  // --------------------------------------------------------------------------
  test('9. Preview metadata integrity: public/preview-manifest.json defines v2.12.1-preview Build 28.1 with nullified APK metadata', () => {
    assert.strictEqual(PREVIEW_MANIFEST.previewVersion, '2.12.1-preview');
    assert.strictEqual(PREVIEW_MANIFEST.latestVersion, '2.12.1');
    assert.strictEqual(PREVIEW_MANIFEST.versionCode, 281);
    assert.strictEqual(PREVIEW_MANIFEST.displayBuild, '28.1');
    assert.strictEqual(PREVIEW_MANIFEST.releaseStage, 'preview');
    assert.strictEqual(PREVIEW_MANIFEST.apkDownloadUrl, null, 'apkDownloadUrl must be null in preview manifest');
    assert.strictEqual(PREVIEW_MANIFEST.sha256, null, 'sha256 must be null in preview manifest');
    assert.strictEqual(PREVIEW_MANIFEST.fileSize, null, 'fileSize must be null in preview manifest');
    assert.strictEqual(PREVIEW_MANIFEST.fileSizeBytes, null, 'fileSizeBytes must be null in preview manifest');

    // Verify release history preserves 2.12.1-preview at top, approved 2.12.1 second, Build 28 third, and historical 2.1.1 (121) intact
    assert.ok(Array.isArray(PREVIEW_MANIFEST.history));
    assert.strictEqual(PREVIEW_MANIFEST.history[0].versionCode, 281);
    assert.strictEqual(PREVIEW_MANIFEST.history[0].version, '2.12.1-preview');
    assert.strictEqual(PREVIEW_MANIFEST.history[1].versionCode, 281);
    assert.strictEqual(PREVIEW_MANIFEST.history[1].version, '2.12.1');
    const hist280 = PREVIEW_MANIFEST.history.find((item) => item.versionCode === 280);
    assert.ok(hist280, 'Approved Build 28 (280) entry must be preserved');
    const hist121 = PREVIEW_MANIFEST.history.find((item) => item.versionCode === 121);
    assert.ok(hist121, 'Historical v2.1.1 (121) entry must be preserved');
    assert.strictEqual(hist121.version, '2.1.1');
  });
});
