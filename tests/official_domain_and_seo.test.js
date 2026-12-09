const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { PassThrough } = require('node:stream');

const ROOT_DIR = path.resolve(__dirname, '..');
const OFFICIAL_WEB_URL = 'https://tasklyplanner.vercel.app';
const LEGACY_PROD_URL = 'https://taskly-todo-app-4z1c.vercel.app';

function dispatchExpressGet(expressApp, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const reqSocket = new PassThrough();
    reqSocket.writable = true;
    reqSocket.readable = true;
    reqSocket.push(null);

    const resSocket = new PassThrough({ highWaterMark: 2 * 1024 * 1024 });
    resSocket.writable = true;
    resSocket.readable = true;
    const chunks = [];
    resSocket.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    resSocket.resume();

    const req = new http.IncomingMessage(reqSocket);
    req.method = 'GET';
    req.url = urlPath;
    req.originalUrl = urlPath;
    req.headers = Object.entries(headers).reduce((acc, [k, v]) => {
      acc[k.toLowerCase()] = v;
      return acc;
    }, {});
    req.push(null);

    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket);
    res.on('finish', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const sep = raw.indexOf('\r\n\r\n');
      const body = sep !== -1 ? raw.slice(sep + 4) : raw;
      const outHeaders = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      resolve({ status: res.statusCode, headers: outHeaders, body });
    });

    expressApp.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

describe('Taskly — Official Domain & Google SEO Regression Suite', () => {
  const envSnapshot = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    APP_URL: process.env.APP_URL,
    SITE_URL: process.env.SITE_URL,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL
  };

  afterEach(() => {
    for (const [key, val] of Object.entries(envSnapshot)) {
      if (val !== undefined) process.env[key] = val;
      else delete process.env[key];
    }
  });

  test('1. /api/version and /api/config recognize both production hosts safely without trusting arbitrary Host headers', async () => {
    const expressApp = require(path.join(ROOT_DIR, 'server.js'));
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    process.env.VERCEL_ENV = 'production';
    process.env.APP_URL = LEGACY_PROD_URL;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskly-todo-app-4z1c.vercel.app';
    delete process.env.VERCEL_URL;

    // Official free domain request
    const verOfficial = await dispatchExpressGet(expressApp, '/api/version', { Host: 'tasklyplanner.vercel.app' });
    assert.strictEqual(verOfficial.status, 200);
    const officialMeta = JSON.parse(verOfficial.body);
    assert.strictEqual(officialMeta.versionName, '2.12.1');
    assert.strictEqual(officialMeta.versionCode, 281);
    assert.strictEqual(officialMeta.displayBuild, '28.1');
    assert.strictEqual(officialMeta.releaseChannel, 'production');
    assert.strictEqual(officialMeta.isPreview, false);
    assert.strictEqual(officialMeta.canonicalAppUrl, OFFICIAL_WEB_URL);

    const cfgOfficial = await dispatchExpressGet(expressApp, '/api/config', { Host: 'tasklyplanner.vercel.app' });
    assert.strictEqual(cfgOfficial.status, 200);
    const officialCfg = JSON.parse(cfgOfficial.body);
    assert.strictEqual(officialCfg.appUrl, OFFICIAL_WEB_URL);
    assert.strictEqual('serviceRoleKey' in officialCfg, false);

    // Legacy canonical production host stays supported
    const verLegacy = await dispatchExpressGet(expressApp, '/api/version', { Host: 'taskly-todo-app-4z1c.vercel.app' });
    assert.strictEqual(verLegacy.status, 200);
    const legacyMeta = JSON.parse(verLegacy.body);
    assert.strictEqual(legacyMeta.isPreview, false);
    assert.strictEqual(legacyMeta.releaseChannel, 'production');
    assert.strictEqual(legacyMeta.canonicalAppUrl, LEGACY_PROD_URL);

    const cfgLegacy = await dispatchExpressGet(expressApp, '/api/config', { Host: 'taskly-todo-app-4z1c.vercel.app' });
    assert.strictEqual(JSON.parse(cfgLegacy.body).appUrl, LEGACY_PROD_URL);

    // Arbitrary / spoofed Host header must NOT be reflected as canonicalAppUrl or appUrl
    const verEvil = await dispatchExpressGet(expressApp, '/api/version', { Host: 'evil-spoofed-host.com' });
    assert.strictEqual(JSON.parse(verEvil.body).canonicalAppUrl, LEGACY_PROD_URL);
    const cfgEvil = await dispatchExpressGet(expressApp, '/api/config', { Host: 'tasklyplanner.vercel.app:8443' });
    assert.strictEqual(JSON.parse(cfgEvil.body).appUrl, LEGACY_PROD_URL);

    // Preview deployment host remains classified as preview
    const verPreview = await dispatchExpressGet(expressApp, '/api/version', {
      Host: 'taskly-todo-app-4z1c-abc123-vimaljayganthans-projects.vercel.app'
    });
    const previewMeta = JSON.parse(verPreview.body);
    assert.strictEqual(previewMeta.isPreview, true);
    assert.strictEqual(previewMeta.releaseChannel, 'preview');
  });

  test('2. CORS allows official https://tasklyplanner.vercel.app origin while rejecting insecure or lookalike variants', async () => {
    const expressApp = require(path.join(ROOT_DIR, 'server.js'));
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    process.env.VERCEL_ENV = 'production';
    process.env.APP_URL = LEGACY_PROD_URL;

    for (const allowed of [OFFICIAL_WEB_URL, LEGACY_PROD_URL]) {
      const res = await dispatchExpressGet(expressApp, '/api/health', { Origin: allowed });
      assert.strictEqual(res.headers['access-control-allow-origin'], allowed);
      assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
    }

    const disallowed = [
      'http://tasklyplanner.vercel.app',
      'https://tasklyplanner.vercel.app:8443',
      'https://tasklyplanner.vercel.app.evil.com',
      'https://user:pass@tasklyplanner.vercel.app',
      'https://tasklyplanner.vercel.app/subpath'
    ];
    for (const origin of disallowed) {
      const res = await dispatchExpressGet(expressApp, '/api/health', { Origin: origin });
      assert.strictEqual(res.headers['access-control-allow-origin'], undefined, `Expected CORS rejection for ${origin}`);
    }
  });

  test('3. /, /robots.txt, and /sitemap.xml return HTTP 200 with valid SEO metadata, robots rules, and XML sitemap', async () => {
    const expressApp = require(path.join(ROOT_DIR, 'server.js'));

    const homeRes = await dispatchExpressGet(expressApp, '/', { Host: 'tasklyplanner.vercel.app' });
    assert.strictEqual(homeRes.status, 200);
    assert.ok(homeRes.body.includes('<title>Taskly — To-Do List &amp; Task Manager</title>'));
    assert.ok(homeRes.body.includes('<meta name="robots" content="index, follow'));
    const gscTag = '<meta name="google-site-verification" content="WGfp0HkqmrjEhujs8Tyw7bi5Hu3Y2wfO8Y7OZVgoKwQ" />';
    const gscMatches = homeRes.body.match(/<meta\s+name="google-site-verification"[^>]*>/g) || [];
    assert.strictEqual(gscMatches.length, 1, 'Expected exactly one google-site-verification meta tag');
    assert.ok(homeRes.body.includes(gscTag));
    const headEndIdx = homeRes.body.indexOf('</head>');
    assert.ok(headEndIdx > 0 && homeRes.body.indexOf(gscTag) < headEndIdx, 'Expected verification tag inside <head>');

    const androidIndexPath = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'assets', 'public', 'index.html');
    const iosIndexPath = path.join(ROOT_DIR, 'ios', 'App', 'App', 'public', 'index.html');
    if (fs.existsSync(androidIndexPath)) {
      assert.strictEqual(fs.readFileSync(androidIndexPath, 'utf8'), homeRes.body, 'Android Capacitor index.html mirror must match public/index.html');
    }
    if (fs.existsSync(iosIndexPath)) {
      assert.strictEqual(fs.readFileSync(iosIndexPath, 'utf8'), homeRes.body, 'iOS Capacitor index.html mirror must match public/index.html');
    }
    assert.ok(homeRes.body.includes(`<link rel="canonical" href="${OFFICIAL_WEB_URL}/">`));
    assert.ok(homeRes.body.includes(`<meta property="og:url" content="${OFFICIAL_WEB_URL}/">`));
    assert.ok(homeRes.body.includes(`<meta property="og:image" content="${OFFICIAL_WEB_URL}/icon-512.png">`));
    assert.ok(homeRes.body.includes('<meta name="twitter:card" content="summary_large_image">'));
    assert.ok(homeRes.body.includes(`<meta name="twitter:image" content="${OFFICIAL_WEB_URL}/icon-512.png">`));

    const ldMatch = homeRes.body.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/i);
    assert.ok(ldMatch, 'Expected WebSite JSON-LD script block in public/index.html');
    const jsonLd = JSON.parse(ldMatch[1]);
    assert.strictEqual(jsonLd['@context'], 'https://schema.org');
    assert.strictEqual(jsonLd['@type'], 'WebSite');
    assert.strictEqual(jsonLd.name, 'Taskly');
    assert.strictEqual(jsonLd.url, `${OFFICIAL_WEB_URL}/`);

    const robotsRes = await dispatchExpressGet(expressApp, '/robots.txt', { Host: 'tasklyplanner.vercel.app' });
    assert.strictEqual(robotsRes.status, 200);
    assert.ok(robotsRes.body.includes('User-agent: *'));
    assert.ok(robotsRes.body.includes('Allow: /'));
    assert.ok(robotsRes.body.includes('Disallow: /api/'));
    assert.ok(robotsRes.body.includes('Disallow: /auth/'));
    assert.ok(robotsRes.body.includes('Disallow: /releases/'));
    assert.ok(robotsRes.body.includes(`Sitemap: ${OFFICIAL_WEB_URL}/sitemap.xml`));

    const sitemapRes = await dispatchExpressGet(expressApp, '/sitemap.xml', { Host: 'tasklyplanner.vercel.app' });
    assert.strictEqual(sitemapRes.status, 200);
    assert.ok(sitemapRes.body.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(sitemapRes.body.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
    assert.ok(sitemapRes.body.includes(`<loc>${OFFICIAL_WEB_URL}/</loc>`));
    assert.ok(sitemapRes.body.includes('</urlset>'));
    assert.strictEqual(sitemapRes.body.includes('/api/'), false);
    assert.strictEqual(sitemapRes.body.includes('/auth/'), false);
    assert.strictEqual(sitemapRes.body.includes('/releases/'), false);
    assert.strictEqual(sitemapRes.body.includes('-manifest.json'), false);
  });

  test('4. Browser client treats tasklyplanner.vercel.app as production_web and preserves native Android endpoints', async () => {
    if (typeof global.localStorage === 'undefined') {
      const store = new Map();
      global.localStorage = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear()
      };
    }
    global.document = {
      documentElement: { classList: { add() {}, remove() {}, contains: () => false } },
      body: { classList: { add() {}, remove() {}, contains: () => false } },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    const clientApp = require(path.join(ROOT_DIR, 'public', 'app.js'));
    const origFetch = global.fetch;

    try {
      // Official domain browser check
      global.window = {
        location: {
          origin: OFFICIAL_WEB_URL,
          protocol: 'https:',
          hostname: 'tasklyplanner.vercel.app',
          port: ''
        }
      };
      clientApp.state.config = { appUrl: LEGACY_PROD_URL };

      assert.strictEqual(clientApp.TasklyUpdateManager.detectDeploymentEnvironment(), 'production_web');
      assert.strictEqual(clientApp.getOAuthRedirectUrl(), OFFICIAL_WEB_URL);
      assert.strictEqual(clientApp.getAuthRedirectUrl(), `${OFFICIAL_WEB_URL}/auth/confirmed`);

      const fetchedUrls = [];
      global.fetch = async (url) => {
        fetchedUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({
            versionName: '2.12.1',
            versionCode: 281,
            displayBuild: '28.1',
            latestVersion: '2.12.1',
            isPreview: false
          })
        };
      };
      clientApp.TasklyUpdateManager._lastWebSyncCheckAt = 0;
      const syncResult = await clientApp.TasklyUpdateManager.syncWebDeploymentVersion({ force: true });
      assert.strictEqual(syncResult.status, 'up_to_date');
      assert.ok(fetchedUrls[0].startsWith('/api/version?_cb='), `Expected /api/version fetch on official host, got ${fetchedUrls[0]}`);

      // Legacy canonical domain browser check stays production_web with its own origin
      global.window.location.origin = LEGACY_PROD_URL;
      global.window.location.hostname = 'taskly-todo-app-4z1c.vercel.app';
      assert.strictEqual(clientApp.TasklyUpdateManager.detectDeploymentEnvironment(), 'production_web');
      assert.strictEqual(clientApp.getOAuthRedirectUrl(), LEGACY_PROD_URL);
      assert.strictEqual(clientApp.getAuthRedirectUrl(), `${LEGACY_PROD_URL}/auth/confirmed`);

      // Native Android APK preserves original endpoint & fallback manifest URL
      global.window = {
        location: { origin: 'https://localhost', protocol: 'https:', hostname: 'localhost', port: '' },
        Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' }
      };
      clientApp.state.config = null;
      assert.strictEqual(clientApp.getApiBaseUrl(), LEGACY_PROD_URL);
      assert.strictEqual(clientApp.TasklyUpdateManager.config.fallbackManifestUrl, `${LEGACY_PROD_URL}/version-manifest.json`);
      assert.strictEqual(clientApp.getOAuthRedirectUrl(), 'com.taskly.app://auth/callback');
      assert.strictEqual(clientApp.getAuthRedirectUrl(), `${LEGACY_PROD_URL}/auth/confirmed`);
    } finally {
      global.fetch = origFetch;
    }
  });
});
