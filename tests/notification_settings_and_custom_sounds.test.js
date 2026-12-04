/**
 * Taskly - Notification Settings & Automatic Theme-Dependent Sound Suite
 *
 * Verifies:
 * 1. Profile screen menu order & Notification Settings position 4; removal of manual Choose Notification Sound section.
 * 2. Both required theme audio files (taskly_meow.wav, taskly_melody.wav) in res/raw and public/assets/sounds with valid RIFF headers.
 * 3. Settings persistence in localStorage, default values, and stale manual sound preference cleanup.
 * 4. Master toggle behavior: stops Android notifications and cancels pending when OFF, restores when ON.
 * 5. Automatic theme-to-sound resolution:
 *    - Pet Theme -> Cat Meow (taskly_meow.wav, taskly-reminders-v3)
 *    - Every other theme (light, day, dark, pastel) -> Calm Melody (taskly_melody.wav, taskly-sound-melody)
 *    - Silent channel when sound switch is OFF (taskly-sound-silent)
 * 6. Android native channel creation (taskly-reminders-v3, taskly-sound-melody, taskly-sound-silent).
 * 7. All 4 theme CSS selectors and responsive rules for Notification Settings modal.
 * 8. Single active HTML5 audio instance cleanup via stopActiveAudio().
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Mock Storage Environment
const mockStorage = new Map();
global.localStorage = {
  getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k),
  clear: () => mockStorage.clear()
};

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT_DIR, 'public', 'styles.css'), 'utf8');
const app = require(path.join(ROOT_DIR, 'public', 'app.js'));

describe('Taskly Notification Settings & Automatic Theme Sounds Test Suite', () => {

  const THEME_SOUNDS = [
    { theme: 'pet', id: 'cat_meow', file: 'taskly_meow.wav', channelId: 'taskly-reminders-v3' },
    { theme: 'light', id: 'calm_melody', file: 'taskly_melody.wav', channelId: 'taskly-sound-melody' },
    { theme: 'day', id: 'calm_melody', file: 'taskly_melody.wav', channelId: 'taskly-sound-melody' },
    { theme: 'dark', id: 'calm_melody', file: 'taskly_melody.wav', channelId: 'taskly-sound-melody' },
    { theme: 'pastel', id: 'calm_melody', file: 'taskly_melody.wav', channelId: 'taskly-sound-melody' }
  ];

  describe('1. Profile Screen & Notification Settings Modal Structure', () => {
    test('Notifications button exists in public/index.html with id="menu-notifications"', () => {
      assert.match(INDEX_HTML, /id="menu-notifications"/, 'Expected #menu-notifications in index.html');
      assert.match(INDEX_HTML, /id="profile-notifications-badge"/, 'Expected #profile-notifications-badge');
      const labelMatch = INDEX_HTML.match(/id="menu-notifications"[\s\S]*?<span class="menu-item-label">([\s\S]*?)<\/span>/);
      assert.ok(labelMatch, 'Expected #menu-notifications with menu-item-label');
      assert.strictEqual(labelMatch[1].trim(), 'Notification Settings', 'Menu item label must be "Notification Settings"');
    });

    test('Profile menu items appear in the exact refined grouped order with Notification Settings at position 4', () => {
      const menuListMatch = INDEX_HTML.match(/<div class="profile-menu-list">([\s\S]*?)<\/div>\s*<!-- Bottom Log Out/);
      assert.ok(menuListMatch, 'Expected profile-menu-list in index.html');

      const menuListHtml = menuListMatch[1];
      const buttonMatches = [...menuListHtml.matchAll(/<button[^>]*class="profile-menu-item[^"]*"[^>]*id="([^"]+)"/g)];
      const menuIds = buttonMatches.map(m => m[1]);

      assert.strictEqual(menuIds.length, 10, 'Expected all 10 profile menu items');
      assert.strictEqual(menuIds[0], 'menu-track-tasks');
      assert.strictEqual(menuIds[1], 'menu-appointments');
      assert.strictEqual(menuIds[2], 'menu-progress');
      assert.strictEqual(menuIds[3], 'menu-notifications');
      assert.strictEqual(menuIds[4], 'btn-toggle-theme');
      assert.strictEqual(menuIds[5], 'menu-change-password');
      assert.strictEqual(menuIds[6], 'menu-faq');
      assert.strictEqual(menuIds[7], 'menu-about');
      assert.strictEqual(menuIds[8], 'menu-version');
      assert.strictEqual(menuIds[9], 'menu-smart-lists');
    });

    test('Notification Settings modal preserves toggles, removes manual Choose Notification Sound section, and shows read-only theme sound banner', () => {
      assert.match(INDEX_HTML, /id="modal-notification-settings"/, 'Expected #modal-notification-settings');
      assert.match(INDEX_HTML, /id="btn-close-notification-settings"/, 'Expected close button');
      assert.match(INDEX_HTML, /id="toggle-master-notifications"/, 'Expected master toggle');
      assert.match(INDEX_HTML, /id="toggle-notification-sound"/, 'Expected sound toggle');
      assert.match(INDEX_HTML, /id="notif-auto-sound-info"/, 'Expected read-only automatic theme sound info banner');
      assert.match(INDEX_HTML, /id="notif-auto-sound-name"/, 'Expected automatic sound name element');
      assert.match(INDEX_HTML, /id="btn-notification-settings-done"/, 'Expected Done button');
      assert.match(INDEX_HTML, /id="notif-permission-warning"/, 'Expected permission warning banner');

      assert.doesNotMatch(INDEX_HTML, /id="section-sound-selection"/, 'Choose Notification Sound section must be removed');
      assert.doesNotMatch(INDEX_HTML, /Choose Notification Sound/, 'Choose Notification Sound heading must be removed');
      assert.doesNotMatch(INDEX_HTML, /id="sound-options-list"/, 'Manual sound options container must be removed');
    });
  });

  describe('2. Bundled Theme Audio Resource Verification', () => {
    for (const file of ['taskly_meow.wav', 'taskly_melody.wav']) {
      test(`Raw Android audio exists with valid RIFF/WAVE header: ${file}`, () => {
        const filePath = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'res', 'raw', file);
        assert.ok(fs.existsSync(filePath), `Missing ${file} in res/raw/`);
        const stats = fs.statSync(filePath);
        assert.ok(stats.size > 1000, `${file} must not be empty (size: ${stats.size} bytes)`);

        const fd = fs.openSync(filePath, 'r');
        const buffer = Buffer.alloc(12);
        fs.readSync(fd, buffer, 0, 12, 0);
        fs.closeSync(fd);
        assert.strictEqual(buffer.toString('utf8', 0, 4), 'RIFF', 'Must have RIFF header');
        assert.strictEqual(buffer.toString('utf8', 8, 12), 'WAVE', 'Must have WAVE header');
      });

      test(`Web public asset audio exists: ${file}`, () => {
        const filePath = path.join(ROOT_DIR, 'public', 'assets', 'sounds', file);
        assert.ok(fs.existsSync(filePath), `Missing ${file} in public/assets/sounds/`);
        const stats = fs.statSync(filePath);
        assert.ok(stats.size > 1000, `${file} must not be empty`);
      });
    }
  });

  describe('3. Notification Settings Persistence, Automatic Theme Resolution & Stale Preference Cleanup', () => {
    const origTheme = app.state.theme;

    beforeEach(() => {
      mockStorage.clear();
      app.state.theme = 'light';
    });

    afterEach(() => {
      mockStorage.clear();
      app.state.theme = origTheme;
    });

    test('Default settings use masterEnabled=true, soundEnabled=true, and resolve Calm Melody on default light theme', () => {
      const settings = app.TasklyNotifications.getSettings();
      assert.strictEqual(settings.masterEnabled, true);
      assert.strictEqual(settings.soundEnabled, true);
      assert.strictEqual(settings.resolvedSoundId, 'calm_melody');
      assert.strictEqual(settings.soundFile, 'taskly_melody.wav');
      assert.strictEqual(settings.channelId, 'taskly-sound-melody');
    });

    test('Pet theme resolves Cat Meow while all other themes resolve Calm Melody', () => {
      for (const entry of THEME_SOUNDS) {
        const resolved = app.TasklyNotifications.resolveSoundForTheme(entry.theme);
        assert.strictEqual(resolved.id, entry.id, `Theme "${entry.theme}" should resolve ${entry.id}`);
        assert.strictEqual(resolved.file, entry.file, `Theme "${entry.theme}" should resolve ${entry.file}`);
        assert.strictEqual(resolved.channelId, entry.channelId, `Theme "${entry.theme}" should resolve ${entry.channelId}`);
      }
    });

    test('Stale manual sound preference in localStorage is ignored and cleared', () => {
      localStorage.setItem(app.TasklyNotifications.STORAGE_KEY_SELECTED_SOUND, 'water_drop');
      app.state.theme = 'dark';
      const cfg = app.TasklyNotifications.getActiveChannelConfig();
      assert.strictEqual(cfg.soundId, 'calm_melody');
      assert.strictEqual(cfg.sound, 'taskly_melody.wav');
      assert.strictEqual(localStorage.getItem(app.TasklyNotifications.STORAGE_KEY_SELECTED_SOUND), null);
    });

    test('setMasterEnabled(false) persists and updates getSettings()', async () => {
      await app.TasklyNotifications.setMasterEnabled(false);
      assert.strictEqual(app.TasklyNotifications.areNotificationsEnabled(), false);
      assert.strictEqual(app.TasklyNotifications.getSettings().masterEnabled, false);
      assert.strictEqual(localStorage.getItem(app.TasklyNotifications.STORAGE_KEY_MASTER), 'false');

      await app.TasklyNotifications.setMasterEnabled(true);
      assert.strictEqual(app.TasklyNotifications.areNotificationsEnabled(), true);
    });

    test('setSoundEnabled(false) persists and updates getSettings()', async () => {
      await app.TasklyNotifications.setSoundEnabled(false);
      assert.strictEqual(app.TasklyNotifications.isSoundEnabled(), false);
      assert.strictEqual(app.TasklyNotifications.getSettings().soundEnabled, false);
      assert.strictEqual(localStorage.getItem(app.TasklyNotifications.STORAGE_KEY_SOUND_ENABLED), 'false');

      await app.TasklyNotifications.setSoundEnabled(true);
      assert.strictEqual(app.TasklyNotifications.isSoundEnabled(), true);
    });
  });

  describe('4. Master Notification Toggle Scheduling Control', () => {
    let mockScheduled = [];
    let mockCancelled = [];
    const origGetPlugin = app.TasklyNotifications.getPlugin;
    const origTheme = app.state.theme;

    beforeEach(() => {
      mockScheduled = [];
      mockCancelled = [];
      app.state.theme = 'light';
      app.TasklyNotifications.getPlugin = () => ({
        async schedule({ notifications }) {
          mockScheduled.push(...notifications);
          return { notifications };
        },
        async cancel({ notifications }) {
          mockCancelled.push(...notifications);
          const cancelIds = new Set(notifications.map(n => n.id));
          mockScheduled = mockScheduled.filter(n => !cancelIds.has(n.id));
          return { notifications };
        }
      });
      app.TasklyNotifications.saveScheduledRegistry([]);
      mockStorage.clear();
    });

    afterEach(() => {
      app.TasklyNotifications.getPlugin = origGetPlugin;
      app.state.theme = origTheme;
      mockStorage.clear();
    });

    test('When master notifications is OFF, scheduleTaskDeadlines schedules ZERO notifications', async () => {
      await app.TasklyNotifications.setMasterEnabled(false);

      const futureDate = new Date(Date.now() + (2 * 60 * 60 * 1000));
      const ymd = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`;

      const task = {
        id: 'task-master-off-1',
        title: 'Master Off Task',
        dueDate: ymd,
        time: '11:59 PM',
        reminder: true,
        completed: false
      };

      await app.TasklyNotifications.scheduleTaskDeadlines(task);
      assert.strictEqual(mockScheduled.length, 0, 'No notifications scheduled when master switch is OFF');
    });

    test('When master notifications is OFF, notifyImmediate does not schedule native notifications', async () => {
      await app.TasklyNotifications.setMasterEnabled(false);

      await app.TasklyNotifications.notifyImmediate({
        title: 'Immediate Test',
        description: 'Should not schedule natively',
        type: 'task_created'
      });

      assert.strictEqual(mockScheduled.length, 0, 'No immediate native notification dispatched when master switch is OFF');
    });

    test('Toggling master notifications to OFF cancels existing active schedules', async () => {
      await app.TasklyNotifications.setMasterEnabled(true);

      const futureDate = new Date(Date.now() + (2 * 60 * 60 * 1000));
      const ymd = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`;

      const task = {
        id: 'task-active-cancel-1',
        title: 'Active Task to Cancel',
        dueDate: ymd,
        time: '11:59 PM',
        reminder: true,
        completed: false
      };

      await app.TasklyNotifications.scheduleTaskDeadlines(task);
      assert.strictEqual(mockScheduled.length, 3);

      await app.TasklyNotifications.setMasterEnabled(false);
      assert.ok(mockCancelled.length >= 3, 'Cancelled previous schedules');
      assert.strictEqual(app.TasklyNotifications.getScheduledRegistry().length, 0);
    });
  });

  describe('5. Theme-Dependent Sound Channels & Silent Channel Routing', () => {
    let mockScheduled = [];
    const origGetPlugin = app.TasklyNotifications.getPlugin;
    const origTheme = app.state.theme;

    beforeEach(() => {
      mockScheduled = [];
      app.state.theme = 'light';
      app.TasklyNotifications.getPlugin = () => ({
        async schedule({ notifications }) {
          mockScheduled.push(...notifications);
          return { notifications };
        },
        async cancel() { return { notifications: [] }; }
      });
      app.TasklyNotifications.saveScheduledRegistry([]);
      mockStorage.clear();
    });

    afterEach(() => {
      app.TasklyNotifications.getPlugin = origGetPlugin;
      app.state.theme = origTheme;
      mockStorage.clear();
    });

    test('When sound is enabled, each theme routes to its automatic sound and channel', async () => {
      await app.TasklyNotifications.setMasterEnabled(true);
      await app.TasklyNotifications.setSoundEnabled(true);

      for (const item of THEME_SOUNDS) {
        mockScheduled = [];
        app.state.theme = item.theme;

        const config = app.TasklyNotifications.getActiveChannelConfig();
        assert.strictEqual(config.enabled, true);
        assert.strictEqual(config.channelId, item.channelId, `Expected channel ${item.channelId} for theme ${item.theme}`);
        assert.strictEqual(config.sound, item.file, `Expected sound ${item.file} for theme ${item.theme}`);

        await app.TasklyNotifications.notifyImmediate({
          title: `Testing ${item.theme}`,
          description: 'Theme sound channel verification',
          type: 'brand'
        });

        assert.strictEqual(mockScheduled.length, 1);
        assert.strictEqual(mockScheduled[0].channelId, item.channelId);
        assert.strictEqual(mockScheduled[0].sound, item.file);
      }
    });

    test('When notification sound switch is OFF, notifications route to taskly-sound-silent without sound regardless of theme', async () => {
      await app.TasklyNotifications.setMasterEnabled(true);
      await app.TasklyNotifications.setSoundEnabled(false);

      for (const theme of ['pet', 'light', 'dark', 'pastel']) {
        mockScheduled = [];
        app.state.theme = theme;
        const config = app.TasklyNotifications.getActiveChannelConfig();
        assert.strictEqual(config.enabled, true);
        assert.strictEqual(config.channelId, 'taskly-sound-silent');
        assert.strictEqual(config.sound, undefined);

        await app.TasklyNotifications.notifyImmediate({
          title: 'Silent Test',
          description: 'Should deliver via silent channel',
          type: 'brand'
        });

        assert.strictEqual(mockScheduled.length, 1);
        assert.strictEqual(mockScheduled[0].channelId, 'taskly-sound-silent');
        assert.strictEqual(mockScheduled[0].sound, undefined);
      }
    });
  });

  describe('6. Android Native Channel Creation in init()', () => {
    let createdChannels = [];
    const origGetPlugin = app.TasklyNotifications.getPlugin;

    beforeEach(() => {
      createdChannels = [];
      app.TasklyNotifications.getPlugin = () => ({
        async createChannel(channel) {
          createdChannels.push(channel);
        },
        async deleteChannel() {},
        async removeAllDeliveredNotifications() {},
        async registerActionTypes() {},
        async checkPermissions() { return { display: 'granted' }; },
        addListener() {}
      });
    });

    afterEach(() => {
      app.TasklyNotifications.getPlugin = origGetPlugin;
    });

    test('createAllChannels creates Cat Meow, Calm Melody, and Silent channels', async () => {
      const mockPlugin = app.TasklyNotifications.getPlugin();
      await app.TasklyNotifications.createAllChannels(mockPlugin);

      assert.strictEqual(createdChannels.length, 3, 'Must create Cat Meow, Calm Melody, and Silent channels');

      const catChannel = createdChannels.find(c => c.id === 'taskly-reminders-v3');
      assert.ok(catChannel, 'Expected taskly-reminders-v3 channel');
      assert.strictEqual(catChannel.sound, 'taskly_meow.wav');
      assert.strictEqual(catChannel.importance, 5);

      const melodyChannel = createdChannels.find(c => c.id === 'taskly-sound-melody');
      assert.ok(melodyChannel, 'Expected taskly-sound-melody channel');
      assert.strictEqual(melodyChannel.sound, 'taskly_melody.wav');
      assert.strictEqual(melodyChannel.importance, 5);

      const silentChannel = createdChannels.find(c => c.id === 'taskly-sound-silent');
      assert.ok(silentChannel, 'Expected taskly-sound-silent channel');
      assert.strictEqual(silentChannel.sound, undefined);
      assert.strictEqual(silentChannel.importance, 3);
      assert.strictEqual(silentChannel.vibration, true);
    });
  });

  describe('7. CSS Theme Support & Cleanup Verification', () => {
    test('public/styles.css styles Notification Settings modal and removes obsolete manual sound card selectors', () => {
      assert.match(STYLES_CSS, /\.modal-card-notification-settings/);
      assert.match(STYLES_CSS, /\.notif-setting-card/);
      assert.doesNotMatch(STYLES_CSS, /\.sound-option-card/);
      assert.doesNotMatch(STYLES_CSS, /\.btn-sound-preview/);
      assert.doesNotMatch(STYLES_CSS, /\.sound-radio-pill/);
    });

    test('All 4 themes are styled for Notification Settings', () => {
      assert.match(STYLES_CSS, /\[data-theme="light"\]\s+\.modal-card-notification-settings/);
      assert.match(STYLES_CSS, /\[data-theme="dark"\]\s+\.modal-card-notification-settings/);
      assert.match(STYLES_CSS, /\[data-theme="pet"\]\s+\.modal-card-notification-settings/);
      assert.match(STYLES_CSS, /\[data-theme="pastel"\]\s+\.modal-card-notification-settings/);
    });

    test('Responsive rules exist for Notification Settings on small screens', () => {
      assert.match(STYLES_CSS, /@media\s*\(max-width:\s*360px\)[\s\S]*?\.modal-card-notification-settings/);
    });
  });

  describe('8. Single-Instance Audio Playback Safety', () => {
    test('stopActiveAudio pauses and resets any currently playing audio without overlaps', () => {
      let pauseCount = 0;
      const fakeAudio = {
        currentTime: 1.5,
        pause() { pauseCount += 1; }
      };
      app.TasklyNotifications._activeAudio = fakeAudio;
      app.TasklyNotifications._activeAudioSoundId = 'calm_melody';

      app.TasklyNotifications.stopActiveAudio();
      assert.strictEqual(pauseCount, 1);
      assert.strictEqual(fakeAudio.currentTime, 0);
      assert.strictEqual(app.TasklyNotifications._activeAudio, null);
      assert.strictEqual(app.TasklyNotifications._activeAudioSoundId, null);
    });
  });

});
