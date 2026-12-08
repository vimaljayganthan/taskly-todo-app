/**
 * Taskly Regression Suite — Fix 1 (Android Native Update Checker) & Fix 2 (Calendar Default Week Strip)
 */

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PROD_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

function createMockElement(id = '', tagName = 'div') {
  const attrs = {};
  const listeners = {};
  return {
    id,
    tagName: tagName.toUpperCase(),
    disabled: false,
    scrollTop: 0,
    value: '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    classList: {
      classes: new Set(),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.classes.has(c)) this.classes.delete(c);
          else this.classes.add(c);
        } else if (force) {
          this.classes.add(c);
        } else {
          this.classes.delete(c);
        }
      },
      contains(c) { return this.classes.has(c); }
    },
    setAttribute(name, val) { attrs[name] = String(val); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    removeAttribute(name) { delete attrs[name]; },
    querySelector(sel) {
      if (sel === '.version-scroll-body') return elements.get('version-scroll-body') || null;
      return null;
    },
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (listeners[evt]) listeners[evt] = listeners[evt].filter(cb => cb !== fn);
    },
    trigger(evt, data) {
      if (listeners[evt]) {
        for (const fn of listeners[evt]) fn(data);
      }
    }
  };
}

const elements = new Map();

function getEl(id, tag = 'div') {
  if (!elements.has(id)) {
    elements.set(id, createMockElement(id, tag));
  }
  return elements.get(id);
}

describe('Taskly Fixes — Android Native Update Checker & Calendar Default Week Strip', () => {
  let prevDocument;
  let prevWindow;
  let prevLocalStorage;
  let prevFetch;
  let storageMap;
  let clientApp;

  beforeEach(() => {
    elements.clear();
    storageMap = new Map();
    prevDocument = global.document;
    prevWindow = global.window;
    prevLocalStorage = global.localStorage;
    prevFetch = global.fetch;

    // Pre-create key UI elements so querySelector checks work cleanly
    getEl('version-actions-bar', 'div');
    getEl('version-scroll-body', 'div');

    global.document = {
      documentElement: getEl('html'),
      body: getEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: (sel) => {
        if (sel === '.version-scroll-body') return getEl('version-scroll-body');
        if (sel === '.version-actions-bar') return getEl('version-actions-bar');
        return null;
      },
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(`anon-${Math.random()}`, tag),
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    global.localStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
      clear: () => storageMap.clear()
    };

    global.window = {
      location: {
        origin: 'https://localhost',
        hostname: 'localhost',
        protocol: 'capacitor:',
        pathname: '/',
        search: '',
        hash: ''
      },
      history: {
        replaceState() {},
        pushState() {}
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          ApkInstaller: {
            getAppInfo: async () => ({ versionName: '2.12.1', versionCode: 281 }),
            canRequestPackageInstalls: async () => ({ canInstall: true }),
            downloadAndInstall: async () => {
              throw new Error('Must NOT auto-download or auto-install during update check');
            }
          }
        }
      },
      scrollTo: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    delete require.cache[require.resolve('../public/app.js')];
    clientApp = require('../public/app.js');
    clientApp.state.userToken = 'valid-token-for-unit-test';
    clientApp.state.user = { id: 'test-user', name: 'Tester', email: 't@taskly.app', isEmailVerified: true };
    clientApp.state.flow = 'main';
  });

  afterEach(() => {
    global.document = prevDocument;
    global.window = prevWindow;
    global.localStorage = prevLocalStorage;
    global.fetch = prevFetch;
  });

  describe('Fix 1 — Android Native Update Checker', () => {
    test('Primary endpoint succeeds with Build 28 == Build 28: displays You\'re up to date, valid timestamp (never "Never"), and skips fallback', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      const requestedUrls = [];
      let downloadTriggered = false;

      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => {
        downloadTriggered = true;
        return { status: 'installer_launched' };
      };

      global.fetch = async (url) => {
        requestedUrls.push(String(url));
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: true, json: async () => PROD_MANIFEST };
        }
        throw new Error(`Fallback must not be called when primary succeeds: ${url}`);
      };

      await mgr.openModal();

      assert.strictEqual(requestedUrls.length, 1);
      assert.ok(requestedUrls[0].startsWith(mgr.config.primaryManifestUrl));
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'primary');
      assert.ok(mgr.state.lastChecked instanceof Date && !isNaN(mgr.state.lastChecked.getTime()));
      assert.strictEqual(getEl('version-status-text').textContent, "You're up to date");
      assert.ok(!getEl('version-last-checked-label').textContent.includes('Never'), 'Must never display Never after successful check');
      assert.strictEqual(getEl('version-last-checked-label').textContent, 'Last checked: Just now');
      assert.strictEqual(getEl('btn-update-now').style.display, 'none');
      assert.strictEqual(getEl('label-check-updates').textContent, 'Check Again');
      assert.strictEqual(downloadTriggered, false, 'Update check must never trigger automatic download');
    });

    test('Primary endpoint times out cleanly -> falls back ONLY to trusted Vercel HTTPS endpoint and updates state + timestamp', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.config.requestTimeoutMs = 40;
      let primaryAborted = false;
      const requestedUrls = [];

      global.fetch = (url, opts = {}) => {
        const s = String(url);
        requestedUrls.push(s);
        if (s.startsWith(mgr.config.primaryManifestUrl)) {
          return new Promise(() => {
            if (opts.signal && typeof opts.signal.addEventListener === 'function') {
              opts.signal.addEventListener('abort', () => { primaryAborted = true; });
            }
          });
        }
        if (s.startsWith('https://taskly-todo-app-4z1c.vercel.app/version-manifest.json')) {
          return Promise.resolve({ ok: true, json: async () => PROD_MANIFEST });
        }
        return Promise.reject(new Error(`Unexpected URL: ${s}`));
      };

      await mgr.checkForUpdates(true);

      assert.strictEqual(requestedUrls.length, 2);
      assert.ok(requestedUrls[0].startsWith(mgr.config.primaryManifestUrl));
      assert.ok(requestedUrls[1].startsWith('https://taskly-todo-app-4z1c.vercel.app/version-manifest.json'));
      assert.strictEqual(primaryAborted, true, 'Timed out primary fetch should be aborted via AbortController');
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'fallback');
      assert.ok(mgr.state.lastChecked instanceof Date);
      assert.strictEqual(getEl('version-status-text').textContent, "You're up to date");
      assert.strictEqual(getEl('version-last-checked-label').textContent, 'Last checked: Just now');
    });

    test('Both primary and fallback fail -> sets "Couldn\'t check for updates", shows Retry Check, and does NOT record failed timestamp', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.config.requestTimeoutMs = 30;
      const priorSuccessDate = null;
      mgr.state.lastChecked = priorSuccessDate;

      global.fetch = async () => {
        throw new Error('net::ERR_NAME_NOT_RESOLVED');
      };

      await mgr.checkForUpdates(true);

      assert.strictEqual(mgr.state.updateStatus, 'error');
      assert.strictEqual(mgr.state.lastChecked, null, 'Failed check must NOT record lastChecked');
      assert.strictEqual(storageMap.has('taskly_last_update_check'), false, 'Failed check must NOT write localStorage timestamp');
      assert.strictEqual(getEl('version-status-text').textContent, "Couldn't check for updates");
      assert.strictEqual(getEl('version-error-title').textContent, "Couldn't check for updates");
      assert.strictEqual(getEl('version-error-banner').style.display, 'flex');
      assert.strictEqual(getEl('label-check-updates').textContent, 'Retry Check');
      assert.strictEqual(getEl('version-last-checked-label').textContent, 'Last checked: Never');
    });

    test('Retry recovers cleanly from connection failure and preserves prior successful timestamp during intermediate failure', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.config.requestTimeoutMs = 30;
      let shouldFail = true;

      global.fetch = async (url) => {
        if (shouldFail) throw new Error('Connection reset');
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: true, json: async () => PROD_MANIFEST };
        }
        throw new Error('Unexpected URL');
      };

      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'error');
      assert.strictEqual(getEl('label-check-updates').textContent, 'Retry Check');

      // Retry succeeds
      shouldFail = false;
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      const firstSuccessTimestamp = mgr.state.lastChecked.getTime();
      assert.strictEqual(getEl('version-last-checked-label').textContent, 'Last checked: Just now');

      // Subsequent failure preserves existing successful timestamp instead of overwriting or clearing it
      shouldFail = true;
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'error');
      assert.strictEqual(mgr.state.lastChecked.getTime(), firstSuccessTimestamp);
    });

    test('Primary HTTP 500 or malformed JSON falls back to trusted Vercel endpoint when fallback is valid', async () => {
      const mgr = clientApp.TasklyUpdateManager;

      // 1. Primary returns HTTP 500 -> fallback returns valid PROD_MANIFEST
      global.fetch = async (url) => {
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: false, status: 500, statusText: 'Internal Server Error' };
        }
        return { ok: true, json: async () => PROD_MANIFEST };
      };
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'fallback');

      // 2. Primary returns malformed payload -> fallback succeeds cleanly
      global.fetch = async (url) => {
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: true, json: async () => ({ invalid: true }) };
        }
        return { ok: true, json: async () => PROD_MANIFEST };
      };
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'fallback');
    });

    test('Rejects malformed and untrusted fallback manifests (wrong signing cert, wrong packageId, missing SHA-256, non-HTTPS URL)', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.state.installedVersionCode = 240;

      const badCases = [
        { label: 'malformed JSON', payload: { foo: 'bar' } },
        { label: 'pending-local-build', payload: { ...PROD_MANIFEST, versionCode: 260, sha256: 'pending-local-build' } },
        { label: 'wrong signingCertSha256', payload: { ...PROD_MANIFEST, versionCode: 260, signingCertSha256: 'f'.repeat(64) } },
        {
          label: 'wrong packageId',
          payload: {
            ...PROD_MANIFEST,
            versionCode: 260,
            internalReleaseMetadata: { ...PROD_MANIFEST.internalReleaseMetadata, packageId: 'com.evil.clone' }
          }
        },
        { label: 'insecure http downloadUrl', payload: { ...PROD_MANIFEST, versionCode: 260, apkDownloadUrl: 'http://evil.com/taskly.apk' } },
        { label: 'fallback missing fileSizeBytes', payload: { ...PROD_MANIFEST, versionCode: 260, fileSizeBytes: null } }
      ];

      for (const tc of badCases) {
        mgr.state.updateStatus = 'idle';
        mgr.state.lastChecked = null;
        mgr.state.manifest = null;

        global.fetch = async (url) => {
          if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
            throw new Error('Primary unavailable');
          }
          return { ok: true, json: async () => tc.payload };
        };

        await mgr.checkForUpdates(true);
        assert.strictEqual(mgr.state.updateStatus, 'error', `${tc.label} must result in error state`);
        assert.strictEqual(mgr.state.lastChecked, null, `${tc.label} must not record lastChecked`);
        assert.strictEqual(getEl('btn-update-now').style.display, 'none', `${tc.label} must never show Update Now`);
      }
    });

    test('Enforces identical strict validation on PRIMARY manifest and rejects conflicting packageId / signingCertSha256 without touching lastChecked or downloading', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.state.installedVersionCode = 240;

      let downloadCalled = false;
      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => {
        downloadCalled = true;
        return { status: 'installer_launched' };
      };

      const cloneWithout = (obj, keys) => {
        const copy = JSON.parse(JSON.stringify(obj));
        for (const k of keys) delete copy[k];
        return copy;
      };

      const noPkg = cloneWithout(PROD_MANIFEST, ['packageId']);
      delete noPkg.internalReleaseMetadata.packageId;

      const noCert = cloneWithout(PROD_MANIFEST, ['signingCertSha256']);
      delete noCert.internalReleaseMetadata.signingCertSha256;

      const primaryInvalidCases = [
        { label: '1. primary missing packageId', payload: { ...noPkg, versionCode: 260 } },
        { label: '2. primary missing signingCertSha256', payload: { ...noCert, versionCode: 260 } },
        { label: '3. primary missing fileSizeBytes', payload: { ...cloneWithout(PROD_MANIFEST, ['fileSizeBytes']), internalReleaseMetadata: { ...PROD_MANIFEST.internalReleaseMetadata, fileSizeBytes: undefined }, versionCode: 260 } },
        { label: '4. primary missing history', payload: { ...cloneWithout(PROD_MANIFEST, ['history']), versionCode: 260 } },
        {
          label: '5. primary conflicting top-level packageId (with valid internalReleaseMetadata.packageId)',
          payload: { ...PROD_MANIFEST, versionCode: 260, packageId: 'com.evil.spoof' }
        },
        {
          label: '6. primary conflicting internalReleaseMetadata.packageId (with valid top-level packageId)',
          payload: {
            ...PROD_MANIFEST,
            versionCode: 260,
            packageId: 'com.taskly.app',
            internalReleaseMetadata: { ...PROD_MANIFEST.internalReleaseMetadata, packageId: 'com.evil.spoof' }
          }
        },
        {
          label: '7. primary conflicting internalReleaseMetadata.signingCertSha256',
          payload: {
            ...PROD_MANIFEST,
            versionCode: 260,
            internalReleaseMetadata: { ...PROD_MANIFEST.internalReleaseMetadata, signingCertSha256: 'e'.repeat(64) }
          }
        }
      ];

      for (const tc of primaryInvalidCases) {
        const prevDate = new Date('2026-12-01T10:00:00Z');
        mgr.state.updateStatus = 'idle';
        mgr.state.lastChecked = prevDate;
        mgr.state.manifest = null;

        // Verify direct primary rejection falls back when fallback is valid
        let requested = [];
        global.fetch = async (url) => {
          const s = String(url);
          requested.push(s);
          if (s.startsWith(mgr.config.primaryManifestUrl)) {
            return { ok: true, json: async () => tc.payload };
          }
          return { ok: true, json: async () => PROD_MANIFEST };
        };
        await mgr.checkForUpdates(true);
        assert.strictEqual(requested.length, 2, `${tc.label}: rejected primary must trigger fallback rather than trusting primary`);
        assert.strictEqual(mgr.state.lastCheckSource, 'fallback', `${tc.label}: must not accept primary`);

        // Verify when primary (and fallback) return that invalid payload, check fails without updating lastChecked or downloading
        mgr.state.updateStatus = 'idle';
        mgr.state.lastChecked = prevDate;
        mgr.state.manifest = null;
        global.fetch = async () => ({ ok: true, json: async () => tc.payload });

        await mgr.checkForUpdates(true);
        assert.strictEqual(mgr.state.updateStatus, 'error', `${tc.label} must result in error state`);
        assert.strictEqual(mgr.state.lastChecked, prevDate, `${tc.label} must preserve prior lastChecked untouched`);
        assert.strictEqual(getEl('btn-update-now').style.display, 'none', `${tc.label} must not show Update Now`);
      }

      // Valid primary and valid fallback Build 28.1 manifests are both accepted accurately
      mgr.state.installedVersionCode = 281;
      mgr.state.installedVersionName = '2.12.1';
      mgr.state.lastChecked = null;
      global.fetch = async (url) => {
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: true, json: async () => PROD_MANIFEST };
        }
        throw new Error('Unexpected fallback');
      };
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'primary');
      assert.ok(mgr.state.lastChecked instanceof Date);

      global.fetch = async (url) => {
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          throw new Error('Primary offline');
        }
        return { ok: true, json: async () => PROD_MANIFEST };
      };
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(mgr.state.lastCheckSource, 'fallback');

      // Valid newer release (installed 240 < remote 250) produces update_available without auto-download
      mgr.state.installedVersionCode = 240;
      await mgr.checkForUpdates(true);
      assert.strictEqual(mgr.state.updateStatus, 'update_available');
      assert.strictEqual(downloadCalled, false, 'Validation checks must never auto-start download');
    });

    test('Production Build 28.1 / v2.12.1 (versionCode 281) reports Build 28.1 consistently as up_to_date, and local-ahead remains separated from older remote manifests', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      global.window.Capacitor.Plugins.ApkInstaller.getAppInfo = async () => ({ versionName: '2.12.1', versionCode: 281 });
      global.fetch = async () => ({ ok: true, json: async () => PROD_MANIFEST });

      await mgr.openModal();

      assert.strictEqual(mgr.formatBuildNumber(281), '28.1');
      assert.strictEqual(mgr.state.installedVersionName, '2.12.1');
      assert.strictEqual(mgr.state.installedVersionCode, 281);
      assert.strictEqual(getEl('profile-version-badge').textContent, 'v2.12.1');
      assert.strictEqual(getEl('val-installed-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(getEl('val-latest-version').textContent, 'v2.12.1 (Build 28.1)');
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(getEl('version-status-text').textContent, "You're up to date");
      assert.strictEqual(getEl('btn-update-now').style.display, 'none');

      const history = mgr.getReleaseHistory();
      assert.strictEqual(history[0].versionCode, 281);
      assert.strictEqual(history[0].buildLabel, 'Build 28.1');
      assert.strictEqual(mgr.getApprovedReleaseHistory()[0].versionCode, 281, 'Approved production history includes Build 28.1');

      // Also verify simulated ahead-of-manifest isolation (remote Build 28 when local is Build 28.1)
      const olderManifest = {
        ...PROD_MANIFEST,
        latestVersion: '2.12.0',
        versionCode: 280,
        displayBuild: '28',
        buildLabel: 'Build 28',
        history: PROD_MANIFEST.history.filter(h => Number(h.versionCode) <= 280)
      };
      mgr.state.manifest = null;
      mgr.state.latestVersionCode = null;
      mgr.setCachedManifest(olderManifest);
      assert.strictEqual(mgr.getApprovedReleaseHistory()[0].versionCode, 280, 'Approved history must follow simulated remote manifest');
      assert.strictEqual(mgr.getReleaseHistory()[0].versionCode, 281, 'Local installed ahead build remains visible in history');
    });

    test('Latest versionCode > installedVersionCode shows Update available + prominent Update Now without auto-installing', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      global.window.Capacitor.Plugins.ApkInstaller.getAppInfo = async () => ({ versionName: '2.9.0', versionCode: 240 });

      let autoDownloadCalled = false;
      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => {
        autoDownloadCalled = true;
        return { status: 'installer_launched' };
      };

      global.fetch = async (url) => {
        if (String(url).startsWith(mgr.config.primaryManifestUrl)) {
          return { ok: true, json: async () => PROD_MANIFEST };
        }
        throw new Error('Unexpected URL');
      };

      await mgr.openModal();

      assert.strictEqual(mgr.state.updateStatus, 'update_available');
      assert.strictEqual(getEl('version-status-text').textContent, 'Update available');
      assert.strictEqual(getEl('version-update-details-card').style.display, 'flex');
      assert.strictEqual(getEl('version-update-meta').textContent, 'v2.12.1 • Build 28.1');
      assert.strictEqual(getEl('btn-update-now').style.display, 'inline-flex');
      assert.strictEqual(autoDownloadCalled, false, 'Must wait for explicit user tap on Update Now');
    });

    test('Concurrency & modal close/reopen safety: coalesces parallel checks and clears checking state on completion', async () => {
      const mgr = clientApp.TasklyUpdateManager;
      global.window.Capacitor.Plugins.ApkInstaller.getAppInfo = async () => ({ versionName: '2.12.1', versionCode: 281 });
      let fetchCount = 0;
      let resolveFetch;

      global.fetch = () => {
        fetchCount++;
        return new Promise((resolve) => {
          resolveFetch = () => resolve({ ok: true, json: async () => PROD_MANIFEST });
        });
      };

      const p1 = mgr.openModal();
      await Promise.resolve();
      const p2 = mgr.checkForUpdates(true);
      mgr.closeModal();
      const p3 = mgr.openModal();

      // Wait microtasks so detectInstalledVersion reaches fetch once
      await new Promise(r => setTimeout(r, 15));
      assert.strictEqual(mgr.state.updateStatus, 'checking');
      assert.strictEqual(getEl('version-status-text').textContent, 'Checking for updates…');
      assert.strictEqual(getEl('btn-check-updates').disabled, true);
      assert.strictEqual(fetchCount, 1, 'Repeated/reopen checks must coalesce onto single active request');

      resolveFetch();
      await Promise.all([p1, p2, p3]);

      assert.strictEqual(fetchCount, 1);
      assert.strictEqual(mgr.state.updateStatus, 'up_to_date');
      assert.strictEqual(getEl('btn-check-updates').disabled, false);
      assert.strictEqual(getEl('version-status-text').textContent, "You're up to date");
    });

    test('All explicit UI states render cleanly (checking, update_available, up_to_date, downloading, installing, error)', () => {
      const mgr = clientApp.TasklyUpdateManager;
      mgr.state.manifest = PROD_MANIFEST;
      mgr.state.latestVersionName = PROD_MANIFEST.latestVersion;
      mgr.state.latestVersionCode = PROD_MANIFEST.versionCode;
      mgr.state.lastChecked = new Date();

      mgr.state.updateStatus = 'checking';
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, 'Checking for updates…');
      assert.strictEqual(getEl('btn-check-updates').disabled, true);

      mgr.state.updateStatus = 'update_available';
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, 'Update available');
      assert.strictEqual(getEl('btn-update-now').style.display, 'inline-flex');

      mgr.state.updateStatus = 'up_to_date';
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, "You're up to date");
      assert.strictEqual(getEl('version-last-checked-label').textContent, 'Last checked: Just now');

      mgr.state.updateStatus = 'downloading';
      mgr.state.downloadProgress = { downloadedBytes: 9622135, totalBytes: 19244271, percent: 50 };
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, 'Downloading (50%)');
      assert.strictEqual(getEl('version-progress-card').style.display, 'flex');

      mgr.state.updateStatus = 'installing';
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, 'Installing update…');
      assert.strictEqual(getEl('version-install-card').style.display, 'flex');

      mgr.state.updateStatus = 'error';
      mgr.state.errorMessage = 'Unable to connect to Taskly update server.';
      mgr.renderUI();
      assert.strictEqual(getEl('version-status-text').textContent, "Couldn't check for updates");
      assert.strictEqual(getEl('label-check-updates').textContent, 'Retry Check');
    });
  });

  describe('Fix 2 — Calendar Default Month View & Week Strip Preservation', () => {
    test('Default calendar state opens as Month View around today with "Week Strip" toggle button', () => {
      const d = new Date();
      const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      assert.strictEqual(clientApp.state.calendarViewMode, 'month', 'calendarViewMode must default to month');
      assert.strictEqual(clientApp.state.selectedDateStr, todayStr, 'Initial selected date must remain today');
      assert.match(INDEX_HTML, /id="calendar-weekdays"[^>]*style="display:\s*grid;"/);
      assert.match(INDEX_HTML, /id="btn-cal-view-label">Week Strip</);

      clientApp.renderCalendar();

      const daysContainer = getEl('calendar-days-container');
      const weekdaysRow = getEl('calendar-weekdays');
      const viewLabel = getEl('btn-cal-view-label');
      const stripDays = daysContainer.innerHTML.match(/class="cal-strip-day/g) || [];
      const monthCells = daysContainer.innerHTML.match(/class="cal-day-cell/g) || [];

      assert.strictEqual(stripDays.length, 0, 'Week strip days must not render in default month mode');
      assert.ok(monthCells.length >= 28, 'Month grid cells must render in default month mode');
      assert.strictEqual(weekdaysRow.style.display, 'grid', 'Month weekday header row must be visible in month mode');
      assert.strictEqual(viewLabel.textContent, 'Week Strip', 'Toggle button must display Week Strip when month is active');
      assert.ok(
        daysContainer.innerHTML.includes(`cal-day-cell selected is-today`),
        'Today must be selected and marked in the default month view'
      );
    });

    test('7-day strip calculates Monday-to-Sunday week around selectedDateStr when toggled to strip mode', () => {
      // Mid-to-late month date: Dec 20, 2026 (Sunday of Mon Dec 14 - Sun Dec 20)
      clientApp.state.calendarViewMode = 'strip';
      clientApp.state.selectedDateStr = '2026-12-20';
      clientApp.renderCalendar();

      const daysHtml = getEl('calendar-days-container').innerHTML;
      for (const expectedDate of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']) {
        assert.ok(daysHtml.includes(`data-date="${expectedDate}"`), `Strip must contain ${expectedDate}`);
      }
      assert.ok(!daysHtml.includes('data-date="2026-12-01"'), 'Strip must NOT stay pinned to week 1');
      assert.strictEqual(getEl('cal-month-display').textContent, 'December 2026');
    });

    test('Toggle switches Month View -> Week Strip -> Month View while preserving selectedDateStr and updating button labels', () => {
      clientApp.setupEventListeners();
      clientApp.selectCalendarDate('2026-12-17');

      assert.strictEqual(clientApp.state.calendarViewMode, 'month');
      assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Week Strip');

      // Click Week Strip
      getEl('btn-toggle-month-view').trigger('click');

      assert.strictEqual(clientApp.state.calendarViewMode, 'strip');
      assert.strictEqual(clientApp.state.selectedDateStr, '2026-12-17', 'Selected date must be preserved when switching to Week Strip');
      assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Month View');
      assert.strictEqual(getEl('calendar-weekdays').style.display, 'none');
      const stripHtml = getEl('calendar-days-container').innerHTML;
      assert.ok((stripHtml.match(/class="cal-strip-day /g) || []).length === 7, 'Week strip must render 7 days');
      assert.ok(stripHtml.includes('cal-strip-day selected') && stripHtml.includes('data-date="2026-12-17"'));

      // Select another date in Week Strip and return to Month View
      clientApp.selectCalendarDate('2026-12-24');
      getEl('btn-toggle-month-view').trigger('click');

      assert.strictEqual(clientApp.state.calendarViewMode, 'month');
      assert.strictEqual(clientApp.state.selectedDateStr, '2026-12-24', 'Selected date must be preserved when returning to Month View');
      assert.strictEqual(getEl('btn-cal-view-label').textContent, 'Week Strip');
      assert.strictEqual(getEl('calendar-weekdays').style.display, 'grid');
      const returnedMonthHtml = getEl('calendar-days-container').innerHTML;
      assert.ok(returnedMonthHtml.includes('cal-day-cell selected') && returnedMonthHtml.includes('data-date="2026-12-24"'));
    });

    test('Prev/Next navigation works in both month and strip views and preserves priority heatmap, counts, timeline, and add-task flow', () => {
      clientApp.setupEventListeners();
      clientApp.state.todos = [
        { id: 't1', title: 'Urgent Review', dueDate: '2026-11-30', time: '09:00', priority: 'High', category: 'Project', completed: false },
        { id: 't2', title: 'Team Sync', dueDate: '2026-11-30', time: '11:00', priority: 'Low', category: 'Work', completed: true }
      ];
      clientApp.selectCalendarDate('2026-11-30');

      // Month mode verifies heatmap, metric count, and timeline
      let monthHtml = getEl('calendar-days-container').innerHTML;
      assert.ok(monthHtml.includes('workload-high') && monthHtml.includes('#E83E9D'), 'Month mode must preserve High+Low Pink heatmap colors');
      assert.strictEqual(getEl('cal-metric-tasks-count').textContent, '1 / 2');
      assert.ok(getEl('calendar-task-list').innerHTML.includes('Urgent Review'));

      // Switch to Week Strip -> Weekly Next moves +7 days across month boundary (Nov 30 -> Dec 7)
      getEl('btn-toggle-month-view').trigger('click');
      assert.strictEqual(clientApp.state.calendarViewMode, 'strip');
      getEl('btn-cal-next').trigger('click');
      assert.strictEqual(clientApp.state.selectedDateStr, '2026-12-07');
      assert.strictEqual(getEl('cal-month-display').textContent, 'December 2026');
      const stripHtml = getEl('calendar-days-container').innerHTML;
      assert.ok(stripHtml.includes('data-date="2026-12-07"') && stripHtml.includes('data-date="2026-12-13"'));

      // Weekly Prev moves back -7 days (Dec 7 -> Nov 30)
      getEl('btn-cal-prev').trigger('click');
      assert.strictEqual(clientApp.state.selectedDateStr, '2026-11-30');
      assert.strictEqual(getEl('cal-month-display').textContent, 'November 2026');

      // Switch back to Month View -> Next / Prev navigates months
      getEl('btn-toggle-month-view').trigger('click');
      assert.strictEqual(clientApp.state.calendarViewMode, 'month');
      getEl('btn-cal-next').trigger('click');
      assert.strictEqual(getEl('cal-month-display').textContent, 'December 2026');
      assert.strictEqual(clientApp.state.selectedDateStr, '2026-12-01');
      getEl('btn-cal-prev').trigger('click');
      assert.strictEqual(getEl('cal-month-display').textContent, 'November 2026');

      // Floating Add button still prefills selectedDateStr
      const dateInput = getEl('add-due-date', 'input');
      getEl('btn-cal-add-fab').trigger('click');
      assert.strictEqual(dateInput.value, clientApp.state.selectedDateStr);
      assert.strictEqual(clientApp.state.activeTab, 'add');
    });
  });
});
