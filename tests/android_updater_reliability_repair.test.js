const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PLUGIN_JAVA = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkInstallerPlugin.java'),
  'utf8'
);
const VALIDATOR_JAVA = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'java', 'com', 'taskly', 'app', 'ApkUpdaterValidator.java'),
  'utf8'
);
const BUILD_GRADLE = fs.readFileSync(
  path.join(ROOT_DIR, 'android', 'app', 'build.gradle'),
  'utf8'
);
const PROD_MANIFEST = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8')
);

function createMockDOM() {
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    return {
      id,
      textContent: '',
      innerHTML: '',
      value: '',
      disabled: false,
      style: {},
      children: [],
      options: [],
      dataset: {},
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: (c) => classes.has(c)
      },
      setAttribute() {},
      getAttribute() { return null; },
      removeAttribute() {},
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {}
    };
  };
  return {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {},
    removeEventListener() {},
    body: makeEl('body'),
    documentElement: makeEl('html')
  };
}

describe('Taskly Android In-App Updater Reliability & Validation Fix Suite', () => {
  let app;
  let TasklyUpdateManager;

  beforeEach(() => {
    global.document = createMockDOM();
    global.localStorage = {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
      clear() { this._map.clear(); }
    };
    global.window = {
      location: { protocol: 'https:', origin: 'https://localhost', hostname: 'localhost', href: 'https://localhost/' },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          ApkInstaller: {
            getAppInfo: async () => ({ versionName: '2.6.0', versionCode: 190 }),
            canRequestPackageInstalls: async () => ({ canInstall: true }),
            downloadAndInstall: async () => ({ status: 'installer_launched' }),
            cancelDownload: async () => ({ cancelled: true })
          }
        }
      }
    };
    delete require.cache[require.resolve('../public/app')];
    app = require('../public/app');
    TasklyUpdateManager = app.TasklyUpdateManager;
  });

  describe('1. Native Android Download, Redirect, Integrity & Archive Validation Safeguards', () => {
    test('ApkUpdaterValidator handles manual redirects (301/302/303/307/308), retries, HTML rejection, PK magic, and atomic staging', () => {
      assert.ok(VALIDATOR_JAVA.includes('setInstanceFollowRedirects(false)'), 'Must resolve redirects manually for cross-host safety');
      assert.ok(VALIDATOR_JAVA.includes('HTTP_SEE_OTHER'), 'Must support 303 See Other alongside 301/302/307/308');
      assert.ok(VALIDATOR_JAVA.includes('new URL(currentUrl, location.trim())'), 'Must safely resolve relative Location redirects');
      assert.ok(VALIDATOR_JAVA.includes('Accept-Encoding", "identity"'), 'Must disable transparent gzip so Content-Length stays exact');
      assert.ok(VALIDATOR_JAVA.includes('isTextOrHtmlContentType'), 'Must reject HTML/text/JSON responses before writing APK');
      assert.ok(VALIDATOR_JAVA.includes('ZIP_LOCAL_FILE_HEADER_MAGIC'), 'Must verify PK\\x03\\x04 ZIP/APK magic bytes');
      assert.ok(VALIDATOR_JAVA.includes('out.getFD().sync()'), 'Must fsync temp file before atomic rename');
      assert.ok(VALIDATOR_JAVA.includes('".part"'), 'Must stage download in temporary .part file before atomic rename');
      assert.ok(VALIDATOR_JAVA.includes('downloadedBytes != contentLength'), 'Must reject incomplete streams vs Content-Length');
      assert.ok(VALIDATOR_JAVA.includes('downloadedBytes != expectedFileSize'), 'Must reject incomplete streams vs manifest fileSizeBytes');
      assert.ok(VALIDATOR_JAVA.includes('MAX_DOWNLOAD_ATTEMPTS = 3'), 'Must retry transient network interruptions');
      assert.ok(VALIDATOR_JAVA.includes('new ZipFile(apkFile)'), 'Must structurally validate APK ZIP archive');
      assert.ok(VALIDATOR_JAVA.includes('extractJarCertificateFingerprints'), 'Must support JAR certificate extraction fallback');
    });

    test('ApkInstallerPlugin uses multi-flag cross-API getPackageArchiveInfo and never silently skips signature checks', () => {
      assert.ok(PLUGIN_JAVA.includes('PackageManager.GET_SIGNING_CERTIFICATES'), 'Must support API 28+ GET_SIGNING_CERTIFICATES');
      assert.ok(PLUGIN_JAVA.includes('PackageManager.PackageInfoFlags.of'), 'Must use API 33+ PackageInfoFlags overload');
      assert.ok(PLUGIN_JAVA.includes('inspectDownloadedApk'), 'Must use resilient multi-strategy archive inspection');
      assert.ok(PLUGIN_JAVA.includes('verifySigningCertificates'), 'Must strictly verify signing certificates with no silent bypass');
      assert.ok(PLUGIN_JAVA.includes('expectedVersionCode > 0 && archiveVersionCode != expectedVersionCode'), 'Must verify expectedVersionCode');
      assert.ok(PLUGIN_JAVA.includes('ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256'), 'Must pin production certificate identity');
    });

    test('build.gradle enables v1, v2, and v3 signing while preserving com.taskly.app and Build 21 identity', () => {
      assert.match(BUILD_GRADLE, /applicationId\s+["']com\.taskly\.app["']/);
      assert.match(BUILD_GRADLE, /enableV1Signing\s*=\s*true/);
      assert.match(BUILD_GRADLE, /enableV2Signing\s*=\s*true/);
      assert.match(BUILD_GRADLE, /enableV3Signing\s*=\s*true/);
    });
  });

  describe('2. JS Update Manager Integration & Error-State Retry', () => {
    test('startUpdate passes url, sha256, expectedPackageName, expectedVersionCode, expectedFileSize, and expectedCertSha256', async () => {
      let capturedArgs = null;
      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async (args) => {
        capturedArgs = args;
        return { status: 'installer_launched' };
      };

      TasklyUpdateManager.state.installedVersionCode = 190;
      TasklyUpdateManager.state.installedVersionName = '2.6.0';
      TasklyUpdateManager.setCachedManifest(PROD_MANIFEST);
      TasklyUpdateManager.state.updateStatus = 'update_available';

      await TasklyUpdateManager.startUpdate();

      assert.ok(capturedArgs, 'downloadAndInstall must be invoked');
      assert.strictEqual(capturedArgs.url, PROD_MANIFEST.apkDownloadUrl);
      assert.strictEqual(capturedArgs.sha256, PROD_MANIFEST.sha256);
      assert.strictEqual(capturedArgs.expectedPackageName, 'com.taskly.app');
      assert.strictEqual(capturedArgs.expectedVersionCode, PROD_MANIFEST.versionCode);
      assert.strictEqual(capturedArgs.expectedFileSize, PROD_MANIFEST.fileSizeBytes);
      assert.strictEqual(
        capturedArgs.expectedCertSha256,
        'D1:36:70:0B:CF:B2:85:28:FF:3B:83:56:60:4B:3F:06:8C:A6:2F:F7:80:EA:22:24:E1:DC:7E:CD:7A:3F:4F:CE'
      );
      assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'installing');
    });

    test('startUpdate allows one-tap retry directly from error state after transient failure', async () => {
      let calls = 0;
      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => {
        calls++;
        if (calls === 1) throw new Error('Download incomplete: Received 500000 of 19211455 expected bytes.');
        return { status: 'installer_launched' };
      };

      TasklyUpdateManager.state.installedVersionCode = 190;
      TasklyUpdateManager.setCachedManifest(PROD_MANIFEST);
      TasklyUpdateManager.state.updateStatus = 'update_available';

      await TasklyUpdateManager.startUpdate();
      assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'error');
      assert.ok(TasklyUpdateManager.state.errorMessage.includes('Download incomplete'));

      // Retry directly from error state
      await TasklyUpdateManager.startUpdate();
      assert.strictEqual(calls, 2);
      assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'installing');
    });

    test('startUpdate blocks insecure HTTP manifest URLs and malformed SHA-256 before invoking native plugin', async () => {
      let nativeCalled = false;
      global.window.Capacitor.Plugins.ApkInstaller.downloadAndInstall = async () => {
        nativeCalled = true;
        return { status: 'installer_launched' };
      };

      TasklyUpdateManager.state.installedVersionCode = 190;
      TasklyUpdateManager.state.manifest = { ...PROD_MANIFEST, apkDownloadUrl: 'http://evil.example.com/fake.apk' };
      TasklyUpdateManager.state.updateStatus = 'update_available';

      await TasklyUpdateManager.startUpdate();
      assert.strictEqual(nativeCalled, false);
      assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'error');
      assert.ok(TasklyUpdateManager.state.errorMessage.includes('valid HTTPS APK download URL'));

      // Malformed SHA-256
      TasklyUpdateManager.state.manifest = { ...PROD_MANIFEST, sha256: 'not-a-valid-sha' };
      TasklyUpdateManager.state.updateStatus = 'update_available';

      await TasklyUpdateManager.startUpdate();
      assert.strictEqual(nativeCalled, false);
      assert.strictEqual(TasklyUpdateManager.state.updateStatus, 'error');
      assert.ok(TasklyUpdateManager.state.errorMessage.includes('invalid SHA-256'));
    });
  });
});
