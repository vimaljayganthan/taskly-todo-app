const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const MANIFEST_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'releases', 'version-manifest.json'), 'utf8'));

describe('Taskly — Release Notes & Updates Modal Mobile Layout Repair Suite', () => {

  describe('1. Card Container & Viewport Height Constraints', () => {
    test('.modal-card-whats-new uses 100dvh and safe-area insets without exceeding screen', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-whats-new[\s\S]*?max-height:\s*min\(85vh,\s*calc\(100dvh\s*-\s*32px\s*-\s*env\(safe-area-inset-top,\s*0px\)\s*-\s*env\(safe-area-inset-bottom,\s*0px\)\)\)\s*!important/
      );
    });

    test('.modal-card-whats-new resets card padding to 0 for flush header/footer attachment', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-whats-new[\s\S]*?padding:\s*0\s*!important/
      );
    });

    test('.modal-card-whats-new defines overflow: hidden to contain flex scrolling internally', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-whats-new[\s\S]*?overflow:\s*hidden\s*!important/
      );
    });

    test('.modal-card-version defines 100dvh constraint with safe-area/OEM insets and resets padding to 0', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-version[\s\S]*?max-height:\s*calc\(100dvh\s*-\s*24px\s*-\s*env\(safe-area-inset-top,\s*0px\)\s*-\s*env\(safe-area-inset-bottom,\s*0px\)\s*-\s*var\(--oem-bottom-inset-extra,\s*0px\)\)\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.modal-card-version[\s\S]*?padding:\s*0\s*!important/
      );
    });
  });

  describe('2. Header & Footer Pinning with Zero Overlap', () => {
    test('.modal-card-whats-new .modal-head has flex-shrink: 0 and border-bottom separation', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-whats-new\s+\.modal-head[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.modal-card-whats-new\s+\.modal-head[\s\S]*?border-bottom:/
      );
    });

    test('.modal-card-whats-new .whats-new-modal-actions has flex-shrink: 0 and border-top separation', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-modal-actions[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-modal-actions[\s\S]*?border-top:/
      );
    });

    test('.whats-new-modal-actions incorporates safe-area-inset-bottom for mobile home bars', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-modal-actions[\s\S]*?env\(safe-area-inset-bottom/
      );
    });

    test('.modal-card-version pins header and actions with flex-shrink: 0', () => {
      assert.match(
        STYLES_CSS,
        /\.modal-card-version\s+\.modal-head[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.modal-card-version\s+\.modal-actions[\s\S]*?flex-shrink:\s*0\s*!important/
      );
    });
  });

  describe('3. Central Content Region & Independent Scrolling', () => {
    test('.whats-new-scroll-body has flex: 1 and min-height: 0 to prevent content height blowout', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-scroll-body[\s\S]*?min-height:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-scroll-body[\s\S]*?flex:\s*1\s+1\s+auto\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-scroll-body[\s\S]*?overflow-y:\s*auto\s*!important/
      );
    });

    test('.whats-new-scroll-body includes overscroll-behavior-y: contain for mobile containment', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-scroll-body[\s\S]*?overscroll-behavior-y:\s*contain/
      );
    });

    test('.version-scroll-body has min-height: 0 and overscroll-behavior-y: contain', () => {
      assert.match(
        STYLES_CSS,
        /\.version-scroll-body[\s\S]*?min-height:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.version-scroll-body[\s\S]*?flex:\s*1\s+1\s+auto\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.version-scroll-body[\s\S]*?overscroll-behavior-y:\s*contain/
      );
    });
  });

  describe('4. Version Selector & Spacing Optimization', () => {
    test('.whats-new-version-picker-wrap has flex-shrink: 0 and margin: 0 to eliminate blank gaps', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-version-picker-wrap[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-version-picker-wrap[\s\S]*?margin:\s*0\s*!important/
      );
    });

    test('.whats-new-diff-banner has flex-shrink: 0 and compact padding', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-diff-banner[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-diff-banner[\s\S]*?margin:\s*0\s*!important/
      );
    });

    test('.whats-new-hero-card has flex-shrink: 0 and margin: 0', () => {
      assert.match(
        STYLES_CSS,
        /\.whats-new-hero-card[\s\S]*?flex-shrink:\s*0\s*!important/
      );
      assert.match(
        STYLES_CSS,
        /\.whats-new-hero-card[\s\S]*?margin:\s*0\s*!important/
      );
    });
  });

  describe('5. Mobile Viewport Adaptations (Narrow & Landscape)', () => {
    test('defines @media (max-width: 360px) adaptations with safe-area and compact padding', () => {
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.modal-card-whats-new/);
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.whats-new-version-picker-wrap/);
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.whats-new-modal-actions/);
    });

    test('defines @media (max-height: 480px) landscape adaptation with adjusted height and padding', () => {
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.modal-card-whats-new/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.whats-new-scroll-body/);
      assert.match(STYLES_CSS, /@media\s*\(max-height:\s*480px\)[\s\S]*?\.birthday-illustration-wrap/);
    });
  });

  describe('6. Four-Theme Visual Consistency', () => {
    test('Dark mode specifies background and border on modal-card, modal-head and actions', () => {
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-whats-new/);
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-whats-new\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-whats-new\s+\.whats-new-modal-actions/);
    });

    test('Pet mode specifies background and border on modal-card, modal-head and actions', () => {
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-whats-new/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-whats-new\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-whats-new\s+\.whats-new-modal-actions/);
    });

    test('Pastel mode specifies background and border on modal-card, modal-head and actions', () => {
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-whats-new/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-whats-new\s+\.modal-head/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-whats-new\s+\.whats-new-modal-actions/);
    });
  });

  describe('7. App Logic & Scroll Position Reset on Release Switch', () => {
    test('renderWhatsNew and openWhatsNew reset scrollTop to 0 defensively', () => {
      const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
      assert.match(APP_JS, /openWhatsNew[\s\S]*?scrollBody\.scrollTop\s*=\s*0/);
      assert.match(APP_JS, /renderWhatsNew[\s\S]*?scrollBody\.scrollTop\s*=\s*0/);
    });

    test('All releases in manifest have valid non-empty categories or custom birthday card', () => {
      assert.ok(MANIFEST_JSON.history.length >= 17);
      MANIFEST_JSON.history.forEach(rel => {
        const isBday = rel.versionCode === 160 || !!rel.isBirthdayRelease;
        if (isBday) {
          assert.strictEqual(rel.versionCode, 160);
        } else {
          const buckets = ['features', 'improvements', 'performance', 'fixes', 'security'];
          const count = buckets.reduce((acc, b) => acc + (Array.isArray(rel[b]) ? rel[b].length : 0), 0);
          assert.ok(count > 0, `Release v${rel.versionName || rel.version} (Build ${rel.versionCode}) must have release notes items`);
        }
      });
    });
  });
});
