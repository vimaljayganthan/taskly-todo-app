const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
const PROD_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8'));
const PUBLIC_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'version-manifest.json'), 'utf8'));

// Minimal DOM & storage harness
const mockStorage = new Map();
global.localStorage = {
  getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k),
  clear: () => mockStorage.clear()
};

function createMockElement(id = '', tag = 'div') {
  const attributes = {};
  const listeners = {};
  const children = [];
  return {
    id,
    tagName: tag.toUpperCase(),
    children,
    scrollTop: 99,
    className: '',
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
    querySelector(sel) {
      if (sel === '.version-scroll-body') return getMockElement('version-scroll-body');
      if (sel === '.whats-new-scroll-body') return getMockElement('whats-new-scroll-body');
      return null;
    },
    addEventListener(event, fn) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
    },
    removeEventListener() {}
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
    if (typeof sel === 'string') {
      if (sel.startsWith('#') || sel.startsWith('.')) return getMockElement(sel.slice(1));
    }
    return null;
  },
  querySelectorAll: () => [],
  createElement: (tag) => createMockElement('', tag),
  addEventListener: () => {},
  removeEventListener: () => {}
};

global.window = {
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    Plugins: {
      App: { getInfo: async () => ({ version: '2.4.0', build: 160 }) }
    }
  },
  location: { protocol: 'capacitor:', origin: 'capacitor://localhost', hostname: 'localhost' },
  addEventListener: () => {},
  removeEventListener: () => {},
  open: () => {}
};

const { TasklyUpdateManager } = require('../public/app.js');
const releaseManager = require('../scripts/release-manager.js');

function collectText(el) {
  if (!el) return '';
  let out = el.textContent || '';
  if (Array.isArray(el.children)) {
    for (const child of el.children) {
      out += '\n' + collectText(child);
    }
  }
  return out;
}

function assertCleanUserFacingText(text, label) {
  assert.doesNotMatch(text, /(^|\n)\s*#{1,6}\s+/, `${label} must not contain raw Markdown headings`);
  assert.doesNotMatch(text, /\*\*[^*]+\*\*/, `${label} must not contain Markdown bold syntax`);
  assert.doesNotMatch(text, /`[^`]+`/, `${label} must not contain Markdown inline code backticks`);
  assert.doesNotMatch(text, /\bSHA-?256\b/i, `${label} must not expose SHA-256 checksum metadata`);
  assert.doesNotMatch(text, /\bcom\.taskly\.app\b/i, `${label} must not expose Android package ID`);
  assert.doesNotMatch(text, /\btaskly\.jks\b/i, `${label} must not expose keystore name`);
  assert.doesNotMatch(text, /\bProduction Keystore\b/i, `${label} must not expose signing keystore info`);
  assert.doesNotMatch(text, /\bAPK Signature Scheme\b/i, `${label} must not expose APK signature scheme`);
  assert.doesNotMatch(text, /\bRelease Identity\b/i, `${label} must not expose Release Identity block`);
  assert.doesNotMatch(text, /\bQuality Verification\b/i, `${label} must not expose Quality Verification block`);
  assert.doesNotMatch(text, /\bautomated tests?\s+passed\b/i, `${label} must not expose automated test counts`);
  assert.doesNotMatch(text, /\btaskly-v\d+\.\d+\.\d+(?:-b\d+)?\.apk\b/i, `${label} must not expose APK filename`);
  assert.doesNotMatch(text, /\b[a-f0-9]{64}\b/i, `${label} must not expose 64-char hex checksum`);
}

describe('Taskly Android Update Screen — Build 19 Repair Regression Suite', () => {
  beforeEach(() => {
    mockStorage.clear();
    mockElements.clear();
    global.window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        App: { getInfo: async () => ({ version: '2.4.0', build: 160 }) }
      }
    };
    TasklyUpdateManager.state.installedVersionName = '2.4.0';
    TasklyUpdateManager.state.installedVersionCode = 160;
    TasklyUpdateManager.state.latestVersionName = null;
    TasklyUpdateManager.state.latestVersionCode = null;
    TasklyUpdateManager.state.manifest = null;
    TasklyUpdateManager.state.updateStatus = 'idle';
    TasklyUpdateManager.state.errorMessage = null;
    TasklyUpdateManager.state.historyExpanded = false;
  });

  describe('1. Release-Notes Data Separation & Build 18 Content Integrity', () => {
    test('releases/version-manifest.json and public/version-manifest.json remain byte-identical', () => {
      assert.deepStrictEqual(PROD_MANIFEST, PUBLIC_MANIFEST);
    });

    test('Build 18 history entry uses exact approved user-facing content and preserves APK metadata separately', () => {
      const b18 = PROD_MANIFEST.history.find(h => h.versionCode === 180);
      assert.ok(b18, 'Build 18 must exist in manifest history');
      assert.strictEqual(b18.version, '2.5.0');
      assert.strictEqual(b18.versionName, '2.5.0');
      assert.strictEqual(b18.displayBuild, '18');
      assert.strictEqual(b18.buildLabel, 'Build 18');
      assert.strictEqual(b18.releaseDate, '2026-11-29');
      assert.strictEqual(b18.title, 'Taskly v2.5.0 — Release Notes & Mobile Layout Fix');
      assert.strictEqual(b18.summary, 'A smoother and more reliable update experience across mobile devices.');
      assert.strictEqual(b18.releaseNotes, 'A smoother and more reliable update experience across mobile devices.');
      assert.deepStrictEqual(b18.highlights, [
        'Improved the Release Notes and Updates screen on mobile.',
        'Fixed content clipping on compact screens.',
        'Improved scrolling and modal responsiveness.',
        'Fixed release history navigation.'
      ]);
      // Preserved Build 18 APK identity & download info
      assert.strictEqual(b18.apkFileName, 'taskly-v2.5.0.apk');
      assert.strictEqual(b18.fileSize, '18.0 MB');
      assert.strictEqual(b18.fileSizeBytes, 18834568);
      assert.strictEqual(b18.sha256, 'b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f');
      assert.strictEqual(b18.downloadUrl, 'https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.5.0-b18/taskly-v2.5.0.apk');
      // Internal metadata cleanly isolated
      assert.ok(b18.internalReleaseMetadata, 'Build 18 must have separate internalReleaseMetadata object');
      assert.strictEqual(b18.internalReleaseMetadata.packageId, 'com.taskly.app');
      assert.strictEqual(b18.internalReleaseMetadata.sha256, 'b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f');
      assert.deepStrictEqual(b18.security, [], 'Build 18 security bucket must not hold internal QA report items');
    });

    test('Top-level manifest maintains clean separation of releaseNotes, structured highlights, and internalReleaseMetadata', () => {
      assertCleanUserFacingText(PROD_MANIFEST.releaseNotes, 'Top-level releaseNotes');
      assert.ok(Array.isArray(PROD_MANIFEST.features), 'Top-level features array must exist');
      assert.ok(Array.isArray(PROD_MANIFEST.improvements), 'Top-level improvements array must exist');
      assert.ok(Array.isArray(PROD_MANIFEST.fixes), 'Top-level fixes array must exist');
      assert.ok(PROD_MANIFEST.internalReleaseMetadata && typeof PROD_MANIFEST.internalReleaseMetadata === 'object', 'internalReleaseMetadata must be separated');
    });

    test('All history entries have clean plain-text user-facing summaries with zero raw Markdown headings', () => {
      PROD_MANIFEST.history.forEach((rel) => {
        if (rel.summary) {
          assert.doesNotMatch(rel.summary, /(^|\n)\s*#{1,6}\s+/, `v${rel.version} summary must not contain raw Markdown headings`);
          assert.doesNotMatch(rel.summary, /\*\*[^*]+\*\*/, `v${rel.version} summary must not contain Markdown bold markers`);
        }
      });
    });

    test('scripts/release-manager.js rejects polluted releaseNotes containing Markdown or internal metadata', () => {
      const os = require('os');
      const tmpApk = path.join(os.tmpdir(), `taskly-ci-validation-${Date.now()}.apk`);
      fs.writeFileSync(tmpApk, 'placeholder');
      try {
        assert.throws(() => {
          releaseManager.prepareRelease({
            version: '9.9.9',
            build: 999,
            title: 'Test Polluted Release',
            notes: '# Heading\n\n### Release Identity\n- **SHA-256:** `abc`',
            apk: tmpApk
          });
        }, /must contain concise, plain-text user-facing summary only/);
      } finally {
        if (fs.existsSync(tmpApk)) fs.unlinkSync(tmpApk);
      }
    });
  });

  describe('2. Rendering Contract — Zero Raw Markdown or Internal Metadata in UI', () => {
    test('Update Available card renders clean title, version badge, summary, and structured What\'s New items', () => {
      TasklyUpdateManager.state.manifest = PROD_MANIFEST;
      TasklyUpdateManager.state.latestVersionName = PROD_MANIFEST.latestVersion;
      TasklyUpdateManager.state.latestVersionCode = PROD_MANIFEST.versionCode;
      TasklyUpdateManager.state.updateStatus = 'update_available';

      TasklyUpdateManager.renderUI();

      const cardUpdate = getMockElement('version-update-details-card');
      const title = getMockElement('version-update-title');
      const meta = getMockElement('version-update-meta');
      const summary = getMockElement('version-update-summary');
      const highlights = getMockElement('version-update-highlights');
      const securityNote = getMockElement('version-security-note-text');

      assert.strictEqual(cardUpdate.style.display, 'flex');
      assert.ok(title.textContent.length > 0, 'Update card must display a clear title');
      assert.match(meta.textContent, /^v\d+\.\d+\.\d+\s*•\s*Build\s+\d+/, 'Meta badge must show clean version & build');
      assert.doesNotMatch(meta.textContent, /MB|\.apk/i, 'Meta badge must not clutter UI with APK file size or filename');
      assertCleanUserFacingText(title.textContent, 'Update card title');
      assertCleanUserFacingText(summary.textContent, 'Update card summary');
      assert.ok(highlights.children.length >= 3, 'Update card must render structured What\'s New bullets');
      highlights.children.forEach((li, i) => {
        assertCleanUserFacingText(li.textContent, `Update highlight #${i + 1}`);
      });
      assertCleanUserFacingText(securityNote.textContent, 'Version footer security note');
    });

    test('Defensive contract blocks polluted legacy Markdown and internalReleaseMetadata from leaking into UI', () => {
      const pollutedManifest = {
        latestVersion: '2.5.0',
        versionCode: 180,
        displayBuild: '18',
        title: 'Taskly v2.5.0 — Release Notes & Mobile Layout Fix',
        releaseNotes: '# Taskly v2.5.0 (Build 18)\n\nA smoother and more reliable update experience across mobile devices.\n\n### Quality Verification\n- 1,226 automated tests passed.\n\n### Release Identity\n- **Package ID:** `com.taskly.app`\n- **File Name:** `taskly-v2.5.0.apk`\n- **SHA-256:** `b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f`\n- **Signature:** Production Keystore (`taskly.jks`, APK Signature Scheme v2)',
        internalReleaseMetadata: {
          packageId: 'com.taskly.app',
          apkFileName: 'taskly-v2.5.0.apk',
          sha256: 'b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f',
          keystore: 'taskly.jks'
        },
        history: [
          {
            version: '2.5.0',
            versionCode: 180,
            title: 'Taskly v2.5.0 — Release Notes & Mobile Layout Fix',
            summary: '# Taskly v2.5.0 (Build 18)\n\nA smoother and more reliable update experience across mobile devices.\n\n### Release Identity\n- **Package ID:** `com.taskly.app`',
            features: [
              'Improved the Release Notes and Updates screen on mobile.',
              '1,226 automated tests passed in the reported regression run.'
            ],
            fixes: [
              'Fixed content clipping on compact screens.'
            ],
            security: [
              'SHA-256: b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f'
            ],
            internalReleaseMetadata: {
              packageId: 'com.taskly.app',
              sha256: 'b361f8cc9abae1665ffe16a424379ea2521fb468bce9235809a9727223008b9f'
            }
          }
        ]
      };

      TasklyUpdateManager.state.manifest = pollutedManifest;
      TasklyUpdateManager.state.latestVersionName = '2.5.0';
      TasklyUpdateManager.state.latestVersionCode = 180;
      TasklyUpdateManager.state.updateStatus = 'update_available';
      TasklyUpdateManager.state.historyExpanded = true;

      TasklyUpdateManager.renderUI();
      TasklyUpdateManager.renderWhatsNew(180);
      TasklyUpdateManager.showUpdateAnnouncement(pollutedManifest.history[0], true);

      const updateSummary = getMockElement('version-update-summary').textContent;
      const updateHighlights = collectText(getMockElement('version-update-highlights'));
      const historyText = collectText(getMockElement('version-history-list'));
      const whatsNewSummary = getMockElement('whats-new-hero-summary').textContent;
      const whatsNewCategories = collectText(getMockElement('whats-new-categories-container'));
      const announcementList = collectText(getMockElement('announcement-highlights-list'));

      assert.strictEqual(updateSummary, 'A smoother and more reliable update experience across mobile devices.');
      assertCleanUserFacingText(updateSummary, 'Defensive update summary');
      assertCleanUserFacingText(updateHighlights, 'Defensive update highlights');
      assertCleanUserFacingText(historyText, 'Defensive history timeline');
      assertCleanUserFacingText(whatsNewSummary, 'Defensive What\'s New summary');
      assertCleanUserFacingText(whatsNewCategories, 'Defensive What\'s New categories');
      assertCleanUserFacingText(announcementList, 'Defensive announcement list');
    });

    test('All Android update modal states (up_to_date, update_available, downloading, error) toggle visibility cleanly', () => {
      TasklyUpdateManager.state.manifest = PROD_MANIFEST;
      TasklyUpdateManager.state.latestVersionName = PROD_MANIFEST.latestVersion;
      TasklyUpdateManager.state.latestVersionCode = PROD_MANIFEST.versionCode;

      // 1. Up-to-date
      TasklyUpdateManager.state.updateStatus = 'up_to_date';
      TasklyUpdateManager.renderUI();
      assert.strictEqual(getMockElement('version-update-details-card').style.display, 'none');
      assert.strictEqual(getMockElement('btn-update-now').style.display, 'none');
      assert.strictEqual(getMockElement('btn-check-updates').style.display, 'inline-flex');
      assert.strictEqual(getMockElement('version-error-banner').style.display, 'none');

      // 2. Update available
      TasklyUpdateManager.state.updateStatus = 'update_available';
      TasklyUpdateManager.renderUI();
      assert.strictEqual(getMockElement('version-update-details-card').style.display, 'flex');
      assert.strictEqual(getMockElement('btn-update-now').style.display, 'inline-flex');
      assert.strictEqual(getMockElement('btn-check-updates').style.display, 'inline-flex');

      // 3. Downloading
      TasklyUpdateManager.state.updateStatus = 'downloading';
      TasklyUpdateManager.state.downloadProgress = { downloadedBytes: 9437184, totalBytes: 18874368, percent: 50 };
      TasklyUpdateManager.renderUI();
      assert.strictEqual(getMockElement('version-progress-card').style.display, 'flex');
      assert.strictEqual(getMockElement('version-progress-percent').textContent, '50%');

      // 4. Error
      TasklyUpdateManager.state.updateStatus = 'error';
      TasklyUpdateManager.state.errorMessage = 'Unable to connect to Taskly update server.';
      TasklyUpdateManager.renderUI();
      assert.strictEqual(getMockElement('version-error-banner').style.display, 'flex');
      assert.strictEqual(getMockElement('label-check-updates').textContent, 'Retry Check');
    });
  });

  describe('3. Version Modal Scroll Behavior & Anti-Clipping Layout Contract', () => {
    test('#modal-version.modal-backdrop prevents outer scroll conflict and accounts for safe-area and OEM nav insets', () => {
      assert.match(STYLES_CSS, /#modal-version\.modal-backdrop[\s\S]*?overflow:\s*hidden\s*!important/);
      assert.match(STYLES_CSS, /#modal-version\.modal-backdrop[\s\S]*?env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*var\(--oem-bottom-inset-extra,\s*0px\)/);
    });

    test('.version-scroll-body enforces min-height: 0, touch-action: pan-y, bottom scroll clearance, and non-shrinking children', () => {
      assert.match(STYLES_CSS, /\.version-scroll-body[\s\S]*?flex:\s*1\s+1\s+auto\s*!important/);
      assert.match(STYLES_CSS, /\.version-scroll-body[\s\S]*?min-height:\s*0\s*!important/);
      assert.match(STYLES_CSS, /\.version-scroll-body[\s\S]*?overflow-y:\s*auto\s*!important/);
      assert.match(STYLES_CSS, /\.version-scroll-body[\s\S]*?touch-action:\s*pan-y/);
      assert.match(STYLES_CSS, /\.version-scroll-body[\s\S]*?scroll-padding-bottom:\s*24px/);
      assert.match(STYLES_CSS, /\.version-scroll-body\s*>\s*\*[\s\S]*?flex-shrink:\s*0\s*!important/);
    });

    test('.modal-card-version pins footer with safe-area + OEM insets and defines responsive rules for compact & landscape screens', () => {
      assert.match(STYLES_CSS, /\.modal-card-version\s+\.modal-actions[\s\S]*?flex-shrink:\s*0\s*!important/);
      assert.match(STYLES_CSS, /\.modal-card-version\s+\.modal-actions[\s\S]*?env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*var\(--oem-bottom-inset-extra,\s*0px\)/);
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.modal-card-version/);
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.version-scroll-body/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.modal-card-version/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.version-scroll-body/);
    });

    test('All 4 themes (Light/Day, Dark, Pet, Pastel) style .modal-card-version header, footer, and version badge', () => {
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-version\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-version\s+\.modal-actions/);
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.update-version-badge/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-version\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-version\s+\.modal-actions/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.update-version-badge/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-version\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-version\s+\.modal-actions/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.update-version-badge/);
    });

    test('openModal resets .version-scroll-body scrollTop to 0', async () => {
      const scrollBody = getMockElement('version-scroll-body');
      scrollBody.scrollTop = 250;
      TasklyUpdateManager.state.lastChecked = new Date();
      await TasklyUpdateManager.openModal();
      assert.strictEqual(scrollBody.scrollTop, 0, 'openModal must reset scroll position to top');
    });

    test('public/index.html contains structured update card hierarchy and whats-new-banner-main wrapper', () => {
      assert.ok(INDEX_HTML.includes('class="update-version-badge" id="version-update-meta"'));
      assert.ok(INDEX_HTML.includes('class="update-release-date" id="version-update-date"'));
      assert.ok(INDEX_HTML.includes('class="whats-new-banner-main"'));
      assert.match(APP_JS, /if\s*\(num\s*===\s*190\)\s*return\s*'19'/);
    });
  });
});
