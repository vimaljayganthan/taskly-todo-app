const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT_DIR = path.join(__dirname, '..');
const VersionService = require(path.join(ROOT_DIR, 'services', 'versionService.js'));

const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const PUBLIC_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'version-manifest.json'), 'utf8'));
const RELEASE_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8'));
const PREVIEW_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'preview-manifest.json'), 'utf8'));
const VERCEL_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
const PWA_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'manifest.json'), 'utf8'));
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const SW_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
const APP_JS_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

function extractTagContentById(html, id) {
  const re = new RegExp(`id=["']${id}["'][^>]*>([^<]*)<`, 'i');
  const match = html.match(re);
  return match ? match[1].trim() : null;
}

describe('Taskly Production Deployment, Version Consistency & PWA Auto-Sync Audit', () => {
  describe('1. Centralized Version Consistency & Build 28 Preservation', () => {
    test('VersionService exposes consistent Build 28.1 metadata for production and preview without secrets', () => {
      assert.strictEqual(PACKAGE_JSON.version, '2.12.1');
      assert.strictEqual(PUBLIC_MANIFEST.latestVersion, '2.12.1');
      assert.strictEqual(PUBLIC_MANIFEST.versionCode, 281);
      assert.strictEqual(RELEASE_MANIFEST.latestVersion, '2.12.1');
      assert.strictEqual(RELEASE_MANIFEST.versionCode, 281);

      assert.strictEqual(VersionService.getPackageVersion(), '2.12.1');

      const prodMeta = VersionService.getVersionMetadata({
        vercelEnv: 'production',
        appUrl: 'https://taskly-todo-app-4z1c.vercel.app'
      });
      assert.strictEqual(prodMeta.versionName, '2.12.1');
      assert.strictEqual(prodMeta.versionCode, 281);
      assert.strictEqual(prodMeta.displayBuild, '28.1');
      assert.strictEqual(prodMeta.releaseChannel, 'production');
      assert.strictEqual(prodMeta.isPreview, false);
      assert.strictEqual(prodMeta.latestApproved.versionName, '2.12.1');
      assert.strictEqual(prodMeta.latestApproved.versionCode, 281);
      assert.strictEqual(prodMeta.latestApproved.displayBuild, '28.1');
      assert.strictEqual(prodMeta.canonicalAppUrl, 'https://taskly-todo-app-4z1c.vercel.app');

      const previewMeta = VersionService.getVersionMetadata({
        vercelEnv: 'preview',
        isPreview: true,
        appUrl: 'https://taskly-todo-app-4z1c.vercel.app'
      });
      assert.strictEqual(previewMeta.versionName, '2.12.1-preview');
      assert.strictEqual(previewMeta.versionCode, 281);
      assert.strictEqual(previewMeta.displayBuild, '28.1');
      assert.strictEqual(previewMeta.releaseChannel, 'preview');
      assert.strictEqual(previewMeta.isPreview, true);
      assert.strictEqual(previewMeta.apkDownloadUrl, null);
      assert.strictEqual(previewMeta.latestApproved.versionName, '2.12.1');
      assert.strictEqual(previewMeta.latestApproved.versionCode, 281);

      const serialized = JSON.stringify({ prodMeta, previewMeta });
      assert.ok(!serialized.includes('SUPABASE_SERVICE_ROLE_KEY'));
      assert.ok(!serialized.includes('CRON_SECRET'));
      assert.ok(!serialized.includes('signingCertSha256'));
    });

    test('public/preview-manifest.json and public/index.html fallback spans reflect Build 28.1 with zero stale Build 12/14/16 text', () => {
      assert.strictEqual(PREVIEW_MANIFEST.previewVersion, '2.12.1-preview');
      assert.strictEqual(PREVIEW_MANIFEST.latestVersion, '2.12.1');
      assert.strictEqual(PREVIEW_MANIFEST.versionCode, 281);
      assert.strictEqual(PREVIEW_MANIFEST.displayBuild, '28.1');
      assert.strictEqual(PREVIEW_MANIFEST.apkDownloadUrl, null);
      assert.strictEqual(PREVIEW_MANIFEST.sha256, null);

      const nonPreviewApproved = PREVIEW_MANIFEST.history.find((item) => item.releaseStage !== 'preview');
      assert.ok(nonPreviewApproved, 'Preview manifest history must contain an approved baseline release');
      assert.strictEqual(nonPreviewApproved.versionName || nonPreviewApproved.version, '2.12.1');
      assert.strictEqual(nonPreviewApproved.versionCode, 281);
      assert.strictEqual(nonPreviewApproved.displayBuild, '28.1');

      assert.strictEqual(extractTagContentById(INDEX_HTML, 'val-installed-version'), 'v2.12.1 (Build 28.1)');
      assert.strictEqual(extractTagContentById(INDEX_HTML, 'val-latest-version'), 'v2.12.1 (Build 28.1)');
      assert.strictEqual(extractTagContentById(INDEX_HTML, 'whats-new-hero-version-pill'), 'Version 2.12.1 (Build 28.1)');
      assert.strictEqual(extractTagContentById(INDEX_HTML, 'announcement-installed-version'), 'v2.12.1 (Build 28.1)');
      assert.strictEqual(extractTagContentById(INDEX_HTML, 'announcement-available-version'), 'v2.12.1 (Build 28.1)');
      assert.ok(!extractTagContentById(INDEX_HTML, 'whats-new-banner-subtitle').includes('Build 16'));
      assert.ok(!extractTagContentById(INDEX_HTML, 'whats-new-banner-subtitle').includes('v2.4.0'));
    });
  });

  describe('2. Vercel Cache Headers, PWA Manifest & Live Express /api/version Endpoint', () => {
    test('vercel.json enforces revalidation headers across HTML, core assets, SW, and all version/release manifests', () => {
      const headerMap = new Map();
      for (const rule of VERCEL_JSON.headers || []) {
        const ccHeader = (rule.headers || []).find((h) => h.key.toLowerCase() === 'cache-control');
        if (ccHeader) headerMap.set(rule.source, ccHeader.value);
      }

      for (const noStorePath of ['/sw.js', '/version-manifest.json', '/preview-manifest.json', '/release-history.json']) {
        const cc = headerMap.get(noStorePath);
        assert.ok(cc, `vercel.json missing header rule for ${noStorePath}`);
        assert.ok(cc.includes('no-cache') && cc.includes('no-store') && cc.includes('must-revalidate'), `${noStorePath} header must disable stale caching: ${cc}`);
      }

      for (const revalPath of ['/(index.html)?', '/app.js', '/styles.css', '/manifest.webmanifest', '/manifest.json']) {
        const cc = headerMap.get(revalPath);
        assert.ok(cc, `vercel.json missing header rule for ${revalPath}`);
        assert.ok(cc.includes('max-age=0') && cc.includes('must-revalidate'), `${revalPath} header must require revalidation: ${cc}`);
      }

      assert.strictEqual(PWA_MANIFEST.start_url, '/');
      assert.strictEqual(PWA_MANIFEST.scope, '/');
      assert.strictEqual(PWA_MANIFEST.display, 'standalone');
      assert.ok(APP_JS_SOURCE.includes("const CANONICAL_PRODUCTION_URL = 'https://taskly-todo-app-4z1c.vercel.app'"));
    });

    test('Express server serves /api/version and static cache headers accurately across production and preview hosts', async () => {
      const expressApp = require(path.join(ROOT_DIR, 'server.js'));
      const { PassThrough } = require('stream');

      const requestPath = (urlPath, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
        const reqSocket = new PassThrough();
        reqSocket.writable = true;
        reqSocket.readable = true;
        reqSocket.push(null);

        const resSocket = new PassThrough({ highWaterMark: 4 * 1024 * 1024 });
        resSocket.writable = true;
        resSocket.readable = true;
        const rawOut = [];
        resSocket.on('data', (chunk) => rawOut.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
        resSocket.resume();

        const req = new http.IncomingMessage(reqSocket);
        req.method = method;
        req.url = urlPath;
        req.originalUrl = urlPath;
        req.headers = Object.keys(headers).reduce((acc, k) => {
          acc[k.toLowerCase()] = headers[k];
          return acc;
        }, {});
        req.push(null);

        const res = new http.ServerResponse(req);
        res.assignSocket(resSocket);
        res.on('finish', () => {
          const serializedHeaders = {};
          for (const [k, v] of Object.entries(res.getHeaders())) {
            serializedHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
          }
          const fullText = Buffer.concat(rawOut).toString('utf8');
          const headerSepIdx = fullText.indexOf('\r\n\r\n');
          const body = headerSepIdx !== -1 ? fullText.slice(headerSepIdx + 4) : fullText;
          resolve({ status: res.statusCode, headers: serializedHeaders, body });
        });

        expressApp.handle(req, res, (err) => {
          if (err) reject(err);
        });
      });

      const apiProd = await requestPath('/api/version', { Host: 'taskly-todo-app-4z1c.vercel.app' });
      assert.strictEqual(apiProd.status, 200);
      assert.ok((apiProd.headers['cache-control'] || '').includes('no-store'));
      const prodJson = JSON.parse(apiProd.body);
      assert.strictEqual(prodJson.versionName, '2.12.1');
      assert.strictEqual(prodJson.versionCode, 281);
      assert.strictEqual(prodJson.displayBuild, '28.1');
      assert.strictEqual(prodJson.latestApproved.versionName, '2.12.1');

      const apiPreview = await requestPath('/api/version', { Host: 'taskly-git-feature.vercel.app' });
      assert.strictEqual(apiPreview.status, 200);
      const previewJson = JSON.parse(apiPreview.body);
      assert.strictEqual(previewJson.releaseChannel, 'preview');
      assert.strictEqual(previewJson.isPreview, true);
      assert.strictEqual(previewJson.apkDownloadUrl, null);

      for (const noStoreStatic of ['/sw.js', '/version-manifest.json', '/preview-manifest.json', '/release-history.json']) {
        const resp = await requestPath(noStoreStatic, {}, 'HEAD');
        assert.strictEqual(resp.status, 200, `Expected 200 for ${noStoreStatic}`);
        assert.ok((resp.headers['cache-control'] || '').includes('no-store'), `${noStoreStatic} must serve no-store`);
      }

      for (const revalStatic of ['/index.html', '/app.js', '/manifest.json']) {
        const resp = await requestPath(revalStatic, {}, 'HEAD');
        assert.strictEqual(resp.status, 200, `Expected 200 for ${revalStatic}`);
        assert.ok((resp.headers['cache-control'] || '').includes('max-age=0'), `${revalStatic} must serve max-age=0`);
      }
    });
  });

  describe('3. Service Worker Failed-Deploy & Offline Resilience', () => {
    function createSwHarness({ fetchImpl }) {
      const listeners = {};
      const store = new Map();

      function keyFor(reqOrUrl) {
        if (typeof reqOrUrl === 'string') return new URL(reqOrUrl, 'https://taskly-todo-app-4z1c.vercel.app').pathname + new URL(reqOrUrl, 'https://taskly-todo-app-4z1c.vercel.app').search;
        if (reqOrUrl && reqOrUrl.url) {
          const u = new URL(reqOrUrl.url, 'https://taskly-todo-app-4z1c.vercel.app');
          return u.pathname + u.search;
        }
        return String(reqOrUrl);
      }

      const makeBasicResponse = (body, status = 200) => ({
        status,
        type: 'basic',
        ok: status >= 200 && status < 300,
        text: async () => body,
        clone() { return makeBasicResponse(body, status); }
      });

      const fakeCache = {
        async put(req, res) { store.set(keyFor(req), res); },
        async addAll(urls) {
          for (const u of urls) {
            store.set(keyFor(u), makeBasicResponse('precached:' + u, 200));
          }
        },
        async match(req, opts = {}) {
          const k = keyFor(req);
          if (store.has(k)) return store.get(k);
          if (opts.ignoreSearch) {
            const noSearch = k.split('?')[0];
            if (store.has(noSearch)) return store.get(noSearch);
          }
          return undefined;
        }
      };

      const cachesObj = {
        async open() { return fakeCache; },
        async keys() { return ['taskly-pwa-v2.12.0']; },
        async delete() { return true; },
        async match(req, opts) { return fakeCache.match(req, opts); }
      };

      const context = {
        URL,
        Response,
        Request: class FakeRequest { constructor(u) { this.url = u; } },
        caches: cachesObj,
        fetch: fetchImpl,
        self: {
          location: { origin: 'https://taskly-todo-app-4z1c.vercel.app' },
          addEventListener(name, fn) { listeners[name] = fn; },
          skipWaiting: () => Promise.resolve(),
          clients: { claim: () => Promise.resolve() }
        },
        console
      };
      context.self.caches = cachesObj;
      vm.runInNewContext(SW_JS, context);
      return { listeners, store };
    }

    test('sw.js serves cached known-good shell when deployment returns 500 or network fails, and bypasses API/manifests', async () => {
      let mode = 'ok';
      const makeSwRes = (body, status = 200) => ({
        status,
        type: 'basic',
        ok: status >= 200 && status < 300,
        text: async () => body,
        clone() { return makeSwRes(body, status); }
      });

      const { listeners } = createSwHarness({
        fetchImpl: async (req) => {
          if (mode === 'ok') {
            return makeSwRes('<html>good-v2.12.0</html>', 200);
          }
          if (mode === 'deploy_500') {
            return makeSwRes('Internal Server Error', 500);
          }
          throw new Error('Network offline');
        }
      });

      const dispatchFetch = (urlStr, navMode = 'navigate') => {
        let respondedWith = null;
        const waits = [];
        listeners.fetch({
          request: { method: 'GET', url: urlStr, mode: navMode },
          respondWith(p) { respondedWith = p; },
          waitUntil(p) { waits.push(p); }
        });
        return { respondedWith, waits };
      };

      // 1. Prime cache with healthy 200 deploy
      const r1 = dispatchFetch('https://taskly-todo-app-4z1c.vercel.app/index.html');
      const res1 = await r1.respondedWith;
      await Promise.all(r1.waits);
      assert.strictEqual(res1.status, 200);
      assert.strictEqual(await res1.text(), '<html>good-v2.12.0</html>');

      // 2. Simulate failed/partial deploy returning HTTP 500 -> must fall back to cached known-good shell
      mode = 'deploy_500';
      const r2 = dispatchFetch('https://taskly-todo-app-4z1c.vercel.app/index.html');
      const res2 = await r2.respondedWith;
      assert.strictEqual(res2.status, 200);
      assert.strictEqual(await res2.text(), '<html>good-v2.12.0</html>');

      // 3. Simulate offline failure -> must still serve cached shell
      mode = 'offline';
      const r3 = dispatchFetch('https://taskly-todo-app-4z1c.vercel.app/');
      const res3 = await r3.respondedWith;
      assert.strictEqual(res3.status, 200);

      // 4. Bypass checks for /api/version, /sw.js, /preview-manifest.json, /release-history.json
      for (const bypassUrl of [
        'https://taskly-todo-app-4z1c.vercel.app/api/version',
        'https://taskly-todo-app-4z1c.vercel.app/sw.js',
        'https://taskly-todo-app-4z1c.vercel.app/preview-manifest.json',
        'https://taskly-todo-app-4z1c.vercel.app/release-history.json'
      ]) {
        const rb = dispatchFetch(bypassUrl, 'cors');
        assert.strictEqual(rb.respondedWith, null, `${bypassUrl} must bypass SW interception`);
      }
    });
  });

  describe('4. Frontend Web Sync Lifecycle & Data-Safe Controllerchange Deferral', () => {
    let originalWindow;
    let originalNavigatorDescriptor;
    let originalFetch;
    let originalLocalStorage;
    let originalDocument;

    beforeEach(() => {
      originalWindow = global.window;
      originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(global, 'navigator');
      originalFetch = global.fetch;
      originalLocalStorage = global.localStorage;
      originalDocument = global.document;
    });

    afterEach(() => {
      global.window = originalWindow;
      if (originalNavigatorDescriptor) {
        Object.defineProperty(global, 'navigator', originalNavigatorDescriptor);
      } else {
        delete global.navigator;
      }
      global.fetch = originalFetch;
      global.localStorage = originalLocalStorage;
      global.document = originalDocument;
    });

    function setupMinimalAppEnv(hostname) {
      const storage = new Map();
      global.localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
        clear: () => storage.clear()
      };
      const domMap = new Map();
      const makeEl = (id) => ({
        id,
        textContent: '',
        innerHTML: '',
        className: '',
        style: {},
        title: '',
        value: '',
        tagName: 'DIV',
        children: [],
        classList: { classes: new Set(), add(...c) { c.forEach(x => this.classes.add(x)); }, remove(...c) { c.forEach(x => this.classes.delete(x)); }, contains(c) { return this.classes.has(c); } },
        setAttribute() {},
        getAttribute() { return null; },
        removeAttribute() {},
        appendChild(ch) { this.children.push(ch); return ch; },
        querySelector() { return null; },
        addEventListener() {}
      });
      for (const id of ['label-installed-version', 'val-installed-version', 'val-latest-version', 'version-status-text', 'version-status-badge', 'version-status-icon', 'profile-version-badge', 'whats-new-banner-subtitle']) {
        domMap.set(id, makeEl(id));
      }
      global.document = {
        body: makeEl('body'),
        visibilityState: 'visible',
        activeElement: null,
        getElementById: (id) => domMap.get(id) || null,
        createElement: (tag) => makeEl(tag),
        querySelectorAll: () => [],
        addEventListener: () => {}
      };
      global.window = {
        location: { protocol: 'https:', origin: `https://${hostname}`, hostname },
        addEventListener: () => {}
      };
      delete require.cache[require.resolve(path.join(ROOT_DIR, 'public', 'app.js'))];
      return { app: require(path.join(ROOT_DIR, 'public', 'app.js')), storage, domMap };
    }

    test('syncWebDeploymentVersion checks /api/version, triggers SW update, notifies once, and preserves offline data', async () => {
      const { app, storage } = setupMinimalAppEnv('taskly-todo-app-4z1c.vercel.app');
      const { TasklyUpdateManager } = app;
      storage.set('taskly_tasks', JSON.stringify([{ id: 't1', title: 'Keep safe' }]));

      let swUpdateCalls = 0;
      let fetchedUrl = null;
      const mockNavigator = {
        onLine: true,
        serviceWorker: {
          getRegistration: async () => ({ update: async () => { swUpdateCalls += 1; } })
        }
      };
      Object.defineProperty(global, 'navigator', {
        value: mockNavigator,
        configurable: true,
        writable: true
      });
      global.fetch = async (url) => {
        fetchedUrl = url;
        return {
          ok: true,
          json: async () => ({
            versionName: '2.13.0',
            versionCode: 290,
            displayBuild: '29',
            releaseChannel: 'production'
          })
        };
      };

      const res1 = await TasklyUpdateManager.syncWebDeploymentVersion({ force: true });
      assert.ok(fetchedUrl.startsWith('/api/version'));
      assert.strictEqual(res1.status, 'update_available');
      assert.strictEqual(res1.remoteVersionCode, 290);
      assert.strictEqual(swUpdateCalls, 1);
      assert.strictEqual(storage.get('taskly_last_notified_web_version_code'), '290');
      assert.strictEqual(JSON.parse(storage.get('taskly_tasks'))[0].id, 't1');

      // Second forced check keeps notification suppressed for same versionCode
      const res2 = await TasklyUpdateManager.syncWebDeploymentVersion({ force: true });
      assert.strictEqual(res2.status, 'update_available');
      assert.strictEqual(storage.get('taskly_last_notified_web_version_code'), '290');

      // Offline graceful preservation
      mockNavigator.onLine = false;
      const offlineRes = await TasklyUpdateManager.syncWebDeploymentVersion({ force: true });
      assert.strictEqual(offlineRes.status, 'offline');
      assert.strictEqual(offlineRes.preserved, true);
      assert.strictEqual(JSON.parse(storage.get('taskly_tasks'))[0].id, 't1');
    });

    test('registerServiceWorker controllerchange listener guards active task, backup queue, and Smart Lists sync state before reload', () => {
      assert.ok(APP_JS_SOURCE.includes('hasActiveUserOrSyncWork'));
      assert.ok(APP_JS_SOURCE.includes('__inFlightCreatePromises'));
      assert.ok(APP_JS_SOURCE.includes('__inFlightToggleTasks'));
      assert.ok(APP_JS_SOURCE.includes('TasklyTodoBackups?.backupOpState?.active'));
      assert.ok(APP_JS_SOURCE.includes('SmartListsManager?.state?.isUpdatingStatus'));
      assert.ok(APP_JS_SOURCE.includes("sessionStorage.setItem('taskly_sw_reload_ts'"));
    });
  });
});
