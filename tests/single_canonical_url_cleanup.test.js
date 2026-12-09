const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { PassThrough } = require('node:stream');

const ROOT_DIR = path.resolve(__dirname, '..');
const DUPLICATE_DOMAINS = [
  'taskly-todo-app-pi.vercel.app',
  'taskly-todo-rho.vercel.app'
];
const OFFICIAL_WEB_URL = 'https://tasklyplanner.vercel.app';
const CANONICAL_URL = 'https://taskly-todo-app-4z1c.vercel.app';

const SCAN_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.mjs', '.cjs', '.json', '.webmanifest',
  '.md', '.txt', '.yml', '.yaml', '.sql', '.xml', '.example',
  '.java', '.kt', '.swift', '.plist', '.pbxproj'
]);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.gradle',
  'build',
  'captures',
  'reports'
]);

function collectFiles(dir, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, results);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SCAN_EXTENSIONS.has(ext) || entry.name.startsWith('.env') || entry.name === 'Dockerfile') {
        results.push(fullPath);
      }
    }
  }
  return results;
}

function dispatchExpressGet(expressApp, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const reqSocket = new PassThrough();
    reqSocket.writable = true;
    reqSocket.readable = true;
    reqSocket.push(null);

    const resSocket = new PassThrough({ highWaterMark: 1024 * 1024 });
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

describe('Taskly — Single Canonical URL Cleanup Verification Suite', () => {
  test('1. Repository runtime, config, test, and root doc files contain zero duplicate Vercel URLs', () => {
    const files = collectFiles(ROOT_DIR);
    const selfPath = path.resolve(__filename);
    const matches = [];

    for (const filePath of files) {
      if (path.resolve(filePath) === selfPath) continue;
      const content = fs.readFileSync(filePath, 'utf8');
      for (const dup of DUPLICATE_DOMAINS) {
        if (content.includes(dup)) {
          matches.push(`${path.relative(ROOT_DIR, filePath)} -> ${dup}`);
        }
      }
    }

    assert.deepStrictEqual(matches, [], `Unexpected duplicate Vercel URLs found: ${matches.join(', ')}`);
  });

  test('2. HTML canonical link, Open Graph metadata, and confirmation link point strictly to official web URL', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const confirmedHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'auth', 'confirmed.html'), 'utf8');

    assert.ok(indexHtml.includes(`<link rel="canonical" href="${OFFICIAL_WEB_URL}/">`));
    assert.ok(indexHtml.includes(`<meta property="og:url" content="${OFFICIAL_WEB_URL}/">`));
    assert.ok(indexHtml.includes(`<meta property="og:image" content="${OFFICIAL_WEB_URL}/icon-512.png">`));

    assert.ok(confirmedHtml.includes(`<link rel="canonical" href="${OFFICIAL_WEB_URL}/auth/confirmed">`));
    assert.ok(confirmedHtml.includes(`<meta property="og:url" content="${OFFICIAL_WEB_URL}/auth/confirmed">`));
    assert.ok(confirmedHtml.includes(`href="${OFFICIAL_WEB_URL}/#profile-setup"`));
  });

  test('3. PWA manifests and service worker registration preserve canonical origin and Build 28 integrity', () => {
    const manifestWeb = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'manifest.webmanifest'), 'utf8'));
    const manifestJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'manifest.json'), 'utf8'));
    const versionManifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'version-manifest.json'), 'utf8'));
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

    assert.strictEqual(manifestWeb.start_url, '/');
    assert.strictEqual(manifestWeb.scope, '/');
    assert.deepStrictEqual(manifestWeb, manifestJson);
    assert.ok(appJs.includes(`const CANONICAL_PRODUCTION_URL = '${CANONICAL_URL}';`));
    assert.ok(appJs.includes("navigator.serviceWorker.register('/sw.js', { scope: '/' })"));
    assert.strictEqual(versionManifest.latestVersion, '2.12.1');
    assert.strictEqual(versionManifest.versionCode, 281);
  });

  test('4. Express CORS restricts access to canonical origin, verified team previews, Capacitor, and non-prod localhost', async () => {
    const expressApp = require(path.join(ROOT_DIR, 'server.js'));
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevVercelUrl = process.env.VERCEL_URL;
    const prevAppUrl = process.env.APP_URL;

    try {
      process.env.NODE_ENV = 'production';
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'production';
      process.env.APP_URL = CANONICAL_URL;
      delete process.env.VERCEL_URL;

      const acceptedProdOrigins = [
        CANONICAL_URL,
        'https://taskly-todo-app-4z1c-2t7dwnje5-vimaljayganthans-projects.vercel.app',
        'https://taskly-todo-app-4z1c-git-fix-p-824abd-vimaljayganthans-projects.vercel.app',
        'https://taskly-todo-app-4z1c-vimaljayganthans-projects.vercel.app',
        'capacitor://localhost',
        'ionic://localhost'
      ];

      for (const origin of acceptedProdOrigins) {
        const res = await dispatchExpressGet(expressApp, '/api/health', { Origin: origin });
        assert.strictEqual(res.headers['access-control-allow-origin'], origin, `Expected CORS allow for ${origin}`);
        assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
      }

      const rejectedOrigins = [
        'https://taskly-todo-app-pi.vercel.app',
        'https://taskly-todo-rho.vercel.app',
        'https://taskly-todo-nt88mijl0-vimaljayganthans-projects.vercel.app',
        'https://taskly-todo-am1rsmu8p-vimaljayganthans-projects.vercel.app',
        'https://taskly-todo-app-4z1c-evil.vercel.app',
        'https://taskly-todo-app-4z1c-fake-team.vercel.app',
        'https://unrelated-project-vimaljayganthans-projects.vercel.app',
        'https://taskly-todo-app-4z1c.vercel.app.evil.com',
        'https://taskly-todo-app-4z1c-2t7dwnje5-vimaljayganthans-projects.vercel.app.evil.com',
        'https://taskly-todo-app-4z1c.vercel.app:8443',
        'https://taskly-todo-app-4z1c-2t7dwnje5-vimaljayganthans-projects.vercel.app:3000',
        'http://taskly-todo-app-4z1c.vercel.app',
        'http://taskly-todo-app-4z1c-2t7dwnje5-vimaljayganthans-projects.vercel.app',
        'https://user:pass@taskly-todo-app-4z1c.vercel.app',
        'https://taskly-todo-app-4z1c.vercel.app/subpath',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'not-a-valid-origin',
        'null'
      ];

      for (const badOrigin of rejectedOrigins) {
        const badRes = await dispatchExpressGet(expressApp, '/api/health', { Origin: badOrigin });
        assert.strictEqual(
          badRes.headers['access-control-allow-origin'],
          undefined,
          `Origin ${badOrigin} must not be allowed by CORS`
        );
      }

      // Non-production localhost / loopback development origins remain permitted
      process.env.NODE_ENV = 'development';
      delete process.env.VERCEL;
      delete process.env.VERCEL_ENV;
      delete process.env.APP_URL;

      for (const devOrigin of ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://[::1]:3000']) {
        const devRes = await dispatchExpressGet(expressApp, '/api/health', { Origin: devOrigin });
        assert.strictEqual(devRes.headers['access-control-allow-origin'], devOrigin, `Expected dev allow for ${devOrigin}`);
      }
    } finally {
      if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv; else delete process.env.NODE_ENV;
      if (prevVercel !== undefined) process.env.VERCEL = prevVercel; else delete process.env.VERCEL;
      if (prevVercelEnv !== undefined) process.env.VERCEL_ENV = prevVercelEnv; else delete process.env.VERCEL_ENV;
      if (prevVercelUrl !== undefined) process.env.VERCEL_URL = prevVercelUrl; else delete process.env.VERCEL_URL;
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl; else delete process.env.APP_URL;
    }
  });

  test('5. /api/version returns canonicalAppUrl matching primary production URL in production env', async () => {
    const expressApp = require(path.join(ROOT_DIR, 'server.js'));
    const prevVercel = process.env.VERCEL;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevAppUrl = process.env.APP_URL;
    const prevProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;

    try {
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'production';
      process.env.APP_URL = CANONICAL_URL;
      process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskly-todo-app-4z1c.vercel.app';

      const res = await dispatchExpressGet(expressApp, '/api/version', {
        Host: 'taskly-todo-app-4z1c.vercel.app'
      });
      assert.strictEqual(res.status, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.canonicalAppUrl, CANONICAL_URL);
      assert.strictEqual(data.versionName, '2.12.1');
      assert.strictEqual(data.versionCode, 281);
      assert.strictEqual(data.releaseChannel, 'production');
    } finally {
      if (prevVercel !== undefined) process.env.VERCEL = prevVercel; else delete process.env.VERCEL;
      if (prevVercelEnv !== undefined) process.env.VERCEL_ENV = prevVercelEnv; else delete process.env.VERCEL_ENV;
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl; else delete process.env.APP_URL;
      if (prevProdUrl !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = prevProdUrl; else delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    }
  });
});
