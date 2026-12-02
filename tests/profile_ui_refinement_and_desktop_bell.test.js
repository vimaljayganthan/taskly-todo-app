const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

describe('Taskly — Profile Page UI Refinement & Single Desktop Notification Bell Suite', () => {
  describe('1. Exact Grouped Profile Menu Order & Structure', () => {
    test('Profile header (name, email, View profile) stays at top above the grouped menu', () => {
      const headerIdx = INDEX_HTML.indexOf('class="profile-user-header"');
      const menuIdx = INDEX_HTML.indexOf('class="profile-menu-list"');
      const logoutIdx = INDEX_HTML.indexOf('id="btn-logout"');
      assert.ok(headerIdx !== -1 && menuIdx !== -1 && logoutIdx !== -1);
      assert.ok(headerIdx < menuIdx, 'Profile header must precede profile menu list');
      assert.ok(menuIdx < logoutIdx, 'Profile menu list must precede Log out button');
    });

    test('Profile menu defines the 3 logical groups and exact 10-item order with final 4 items locked', () => {
      const menuListMatch = INDEX_HTML.match(/<div class="profile-menu-list">([\s\S]*?)<\/div>\s*<!-- Bottom Log Out/);
      assert.ok(menuListMatch, 'Expected .profile-menu-list container');
      const menuHtml = menuListMatch[1];

      const groupTitles = [...menuHtml.matchAll(/<div class="profile-menu-group-title"[^>]*>([\s\S]*?)<\/div>/g)]
        .map(m => m[1].replace(/&amp;/g, '&').trim());
      assert.deepStrictEqual(groupTitles, [
        'Account & Productivity',
        'Preferences & Security',
        'Information & Additional Features'
      ]);

      const items = [...menuHtml.matchAll(/<button[^>]*class="profile-menu-item[^"]*"[^>]*id="([^"]+)"[\s\S]*?<span class="menu-item-label">([\s\S]*?)<\/span>/g)]
        .map(m => ({ id: m[1], label: m[2].trim() }));

      assert.deepStrictEqual(items, [
        { id: 'menu-track-tasks', label: 'Track Tasks' },
        { id: 'menu-appointments', label: 'Appointments' },
        { id: 'menu-progress', label: 'Progress' },
        { id: 'menu-notifications', label: 'Notification Settings' },
        { id: 'btn-toggle-theme', label: 'Theme' },
        { id: 'menu-change-password', label: 'Change Password' },
        { id: 'menu-faq', label: 'FAQs' },
        { id: 'menu-about', label: 'About Taskly' },
        { id: 'menu-version', label: 'Version' },
        { id: 'menu-smart-lists', label: 'Smart Lists' }
      ]);

      // Final four items strictly verified
      assert.deepStrictEqual(items.slice(-4).map(i => i.label), [
        'FAQs',
        'About Taskly',
        'Version',
        'Smart Lists'
      ]);
    });

    test('No duplicate menu IDs exist in #tab-profile', () => {
      const profileMatch = INDEX_HTML.match(/<section id="tab-profile"[\s\S]*?<\/section>/);
      assert.ok(profileMatch);
      const ids = [...profileMatch[0].matchAll(/class="profile-menu-item[^"]*"[^>]*id="([^"]+)"/g)].map(m => m[1]);
      assert.strictEqual(ids.length, 10);
      assert.strictEqual(new Set(ids).size, 10, 'Every profile menu item ID must be unique');
    });
  });

  describe('2. Single Desktop Notification Bell & Preserved Mobile Interface', () => {
    test('Desktop header retains #btn-desktop-notifications beside theme and Add Task buttons', () => {
      const headerMatch = INDEX_HTML.match(/<div class="desktop-header-right">([\s\S]*?)<\/div>/);
      assert.ok(headerMatch, 'Expected .desktop-header-right');
      const headerHtml = headerMatch[1];
      assert.ok(headerHtml.includes('id="btn-desktop-notifications"'), 'Desktop header notification bell must remain');
      assert.ok(headerHtml.includes('id="btn-desktop-theme"'), 'Desktop theme button must remain');
      assert.ok(headerHtml.includes('id="btn-desktop-add-task"'), 'Desktop Add Task button must remain');
      assert.ok(APP_JS.includes("document.getElementById('btn-desktop-notifications')"), 'Desktop header bell handler must remain wired');
    });

    test('Desktop/tablet CSS hides duplicate floating bells (.dash-header .btn-header-notif & #tab-profile .profile-top-bar) while preserving mobile markup', () => {
      assert.ok(INDEX_HTML.includes('id="btn-home-notifications"'), 'Mobile home notification bell markup must remain intact');
      assert.ok(INDEX_HTML.includes('id="btn-profile-notifications"'), 'Mobile profile notification bell markup must remain intact');
      assert.match(
        STYLES_CSS,
        /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.dash-header\s+\.btn-header-notif,\s*#tab-profile\s+\.profile-top-bar\s*\{\s*display:\s*none\s*!important;\s*\}/
      );
    });

    test('Visual hierarchy CSS defines consistent group spacing, dividers, and responsive desktop card sizing', () => {
      assert.ok(STYLES_CSS.includes('.profile-menu-group + .profile-menu-group'));
      assert.ok(STYLES_CSS.includes('.profile-menu-group-title'));
      assert.ok(STYLES_CSS.includes('.profile-menu-group-items'));
      assert.ok(STYLES_CSS.includes('#tab-profile .profile-drawer-card'));
    });
  });
});
