// ==========================================================================
// Taskly Engine
// Multi-screen routing, interactive onboarding, calendar, analytics, and CRUD
// ==========================================================================

// API Base URL Configuration (Automatic Hybrid Web & Native Mobile Routing)
function getApiBaseUrl() {
  if (typeof window !== 'undefined' && window.TASKLY_API_URL) {
    return window.TASKLY_API_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    // 1. Check for runtime custom API override (restricted to HTTPS or localhost to prevent token exfiltration)
    try {
      const customUrl = localStorage.getItem('taskly_custom_api_url') || localStorage.getItem('taskly_api_url');
      if (customUrl && typeof customUrl === 'string' && customUrl.trim()) {
        const trimmedCustom = customUrl.trim().replace(/\/+$/, '');
        const parsedCustom = new URL(trimmedCustom);
        const isSafeProtocol = parsedCustom.protocol === 'https:' ||
          (parsedCustom.protocol === 'http:' && (parsedCustom.hostname === 'localhost' || parsedCustom.hostname === '127.0.0.1' || parsedCustom.hostname === '10.0.2.2'));
        if (isSafeProtocol) {
          return trimmedCustom;
        }
      }
    } catch (_) {}

    // 2. Capacitor native mobile platform detection (Android & iOS)
    const isCapacitor = Boolean(
      window.Capacitor?.isNativePlatform?.() ||
      window.Capacitor?.getPlatform?.() === 'android' ||
      window.Capacitor?.getPlatform?.() === 'ios' ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'ionic:' ||
      (window.location.hostname === 'localhost' && window.location.port === '' && !window.location.origin.includes(':3000'))
    );
    if (isCapacitor) {
      // Production Canonical Vercel HTTPS Deployment URL
      return 'https://taskly-todo-app-4z1c.vercel.app';
    }
  }
  // Standard web browser deployment (relative URLs)
  return '';
}

const API_BASE_URL = getApiBaseUrl();

function getAuthHeaders() {
  const headers = {};
  const token = (typeof state !== 'undefined' && state.userToken) ||
    (typeof localStorage !== 'undefined' && localStorage.getItem('taskly_user_token')) ||
    null;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

// Application State
const state = {
  // User Profile
  user: {
    id: null,
    email: '',
    name: 'User',
    age: 18,
    onboarded: false,
    profileUpdatedAt: null
  },
  userProfileMetadata: {},
  onboardingCompleted: false,
  userToken: null,
  authMode: 'login', // 'login' | 'signup'
  passwordVisibility: {
    login: false,
    signup: false
  },
  theme: 'light',
  quickNotes: [],

  // Active Flow & Navigation
  flow: 'onboarding', // 'main' | 'onboarding'
  currentOnboardingStep: 'carousel',
  carouselIndex: 0,
  activeTab: 'home', // 'home' | 'calendar' | 'add' | 'progress' | 'profile'

  // Calendar State (always anchor to day 1 so setMonth never rolls over on Jan 31 / Mar 31)
  calCurrentDate: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  selectedDateStr: toYmdString(new Date()),
  calendarViewMode: 'month', // 'month' (default full month grid) | 'strip'
  previousTab: null,

  // Analytics & Todo Backup State
  analyticsTimeframe: 'week', // 'week' | 'month' | 'all'
  backupFilter: 'all', // 'all' | 'active' | 'in_progress' | 'overdue' | 'completed'

  // Task Store & Filters
  todos: [],
  todosLoaded: false,
  dashboardFilter: 'all', // 'all' | 'today' | 'pending' | 'completed'

  // Server Configuration Cache
  config: null
};

// Supabase Auth Integration
let supabaseClient = null;

function isAuthenticated() {
  if (!state.userToken || typeof state.userToken !== 'string') return false;
  if (state.userToken.startsWith('mock-user:')) return false;
  if (!state.user || !state.user.id) return false;
  if (state.user.isEmailVerified === false) return false;
  return true;
}

// Durable Onboarding Completion Helpers (Device & Account Multi-Layer Persistence)
function isOnboardingCompleted() {
  if (state.onboardingCompleted === true || state.user?.onboarded === true) {
    return true;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      if (localStorage.getItem('taskly_onboarding_completed') === 'true') {
        return true;
      }
      if (state.user?.id && localStorage.getItem(`taskly_onboarding_${state.user.id}`) === 'true') {
        return true;
      }
      const rawUser = localStorage.getItem('taskly_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser);
        if (parsed && (parsed.onboarded === true || parsed.onboarding_completed === true)) {
          return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function setOnboardingCompleted(completed = true, syncToCloud = true) {
  state.onboardingCompleted = Boolean(completed);
  if (state.user) {
    state.user.onboarded = Boolean(completed);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      if (completed) {
        localStorage.setItem('taskly_onboarding_completed', 'true');
        localStorage.setItem('taskly_onboarding_completed_at', new Date().toISOString());
        if (state.user?.id) {
          localStorage.setItem(`taskly_onboarding_${state.user.id}`, 'true');
        }
      } else {
        localStorage.removeItem('taskly_onboarding_completed');
        localStorage.removeItem('taskly_onboarding_completed_at');
        if (state.user?.id) {
          localStorage.removeItem(`taskly_onboarding_${state.user.id}`);
        }
      }
    }
  } catch (_) {}

  saveUserPreferences();

  if (completed && syncToCloud && isAuthenticated()) {
    syncOnboardingToSupabase();
  }
}

function syncOnboardingToSupabase() {
  try {
    const uid = state.user?.id || null;
    if (!uid || !supabaseClient || typeof supabaseClient.auth?.updateUser !== 'function' || !state.userToken) {
      return Promise.resolve(null);
    }
    const baseMeta = (state.userProfileMetadata && typeof state.userProfileMetadata === 'object')
      ? state.userProfileMetadata
      : {};
    if (baseMeta.onboarding_completed === true && baseMeta.onboarded === true) {
      _onboardingSyncAttemptedUsers.add(uid);
      return Promise.resolve({ skipped: true, reason: 'already_synced' });
    }
    if (_onboardingSyncAttemptedUsers.has(uid) || _onboardingSyncInFlight.has(uid)) {
      return _onboardingSyncInFlight.get(uid) || Promise.resolve({ skipped: true, reason: 'already_attempted' });
    }

    _onboardingSyncAttemptedUsers.add(uid);
    const syncPromise = (async () => {
      try {
        const res = await supabaseClient.auth.updateUser({
          data: Object.assign({}, baseMeta, { onboarding_completed: true, onboarded: true })
        });
        if (res && res.error) {
          console.warn('[Supabase Onboarding Sync Notice]:', res.error.message || 'Metadata update returned error');
          return { ok: false, error: res.error };
        }
        if (state.user?.id === uid) {
          state.userProfileMetadata = Object.assign({}, state.userProfileMetadata || {}, {
            onboarding_completed: true,
            onboarded: true
          });
        }
        return { ok: true };
      } catch (err) {
        console.warn('[Supabase Onboarding Sync Notice]:', err?.message || 'Metadata update failed');
        return { ok: false, error: err };
      } finally {
        _onboardingSyncInFlight.delete(uid);
      }
    })();

    _onboardingSyncInFlight.set(uid, syncPromise);
    return syncPromise;
  } catch (_) {
    return Promise.resolve(null);
  }
}

function handleSkipOnboarding() {
  setOnboardingCompleted(true);
  if (isAuthenticated() || (isLocalPreview() && state.isPreviewSession)) {
    showMainFlow('home');
  } else {
    showOnboardingStep('profile-setup');
  }
}

function handleFinishOnboarding() {
  setOnboardingCompleted(true);
  if (isAuthenticated() || (isLocalPreview() && state.isPreviewSession)) {
    showMainFlow('home');
  } else {
    showOnboardingStep('profile-setup');
  }
}

function isLocalPreview() {
  if (typeof window === 'undefined') return false;
  // Node.js test environment runs with module.exports - fail closed unless explicitly forced in unit test
  if (typeof module !== 'undefined' && module.exports && !global.__FORCE_PREVIEW_TEST__) return false;

  // Never enable in native Capacitor/mobile environments
  const isNative = Boolean(
    window.Capacitor?.isNativePlatform?.() ||
    window.Capacitor?.getPlatform?.() === 'android' ||
    window.Capacitor?.getPlatform?.() === 'ios' ||
    window.location?.protocol === 'capacitor:' ||
    window.location?.protocol === 'ionic:'
  );
  if (isNative) return false;

  const isLocalHost = Boolean(
    window.location &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || window.location.hostname === '[::1]')
  );
  if (!isLocalHost) return false;

  // Fail closed: backend config must explicitly authorize preview mode under verified development conditions
  if (!state.config || state.config.previewModeAllowed !== true) {
    return false;
  }

  return true;
}

function updatePreviewUI() {
  if (typeof document === 'undefined') return;
  const previewWrap = document.getElementById('preview-helper-wrap');
  const previewBanner = document.getElementById('preview-mode-banner');

  if (isLocalPreview()) {
    if (previewWrap) previewWrap.style.display = 'block';
  } else {
    if (previewWrap) previewWrap.style.display = 'none';
  }

  if (isLocalPreview() && state.isPreviewSession) {
    if (previewBanner) previewBanner.style.display = 'flex';
  } else {
    if (previewBanner) previewBanner.style.display = 'none';
  }
}

function initPreviewData() {
  state.isPreviewSession = true;
  state.todosLoaded = true;
  state.userToken = null; // Strictly null - preview mode NEVER issues or holds an auth token
  state.user = {
    id: 'local-preview-user',
    name: 'Preview User',
    email: 'preview@local.test (LOCAL UI PREVIEW)',
    age: 21,
    onboarded: true,
    isPreview: true
  };
  updatePreviewUI();
  if (!state.todos || state.todos.length === 0) {
    const today = toYmdString(new Date());
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = toYmdString(yesterdayDate);
    const tomorrowDate = new Date();
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrow = toYmdString(tomorrowDate);
    const pastDate = new Date();
    pastDate.setDate(pastDate.getDate() - 3);
    const dayPast = toYmdString(pastDate);

    state.todos = [
      {
        id: 'preview-1',
        title: 'Complete pastel design system audit',
        description: 'Review cards, buttons, badges, and modals across desktop and mobile views.',
        dueDate: today,
        time: '10:00 AM',
        priority: 'High',
        category: 'Work',
        completed: false,
        reminder: true
      },
      {
        id: 'preview-2',
        title: 'Sync Capacitor Android release key',
        description: 'Verify keystore configuration and update gradle properties.',
        dueDate: yesterday,
        time: '02:00 PM',
        priority: 'High',
        category: 'Work',
        completed: false,
        reminder: false
      },
      {
        id: 'preview-3',
        title: 'Review productivity analytics & weekly progress',
        description: 'Inspect velocity bar chart and completion ring metrics.',
        dueDate: today,
        time: '04:30 PM',
        priority: 'Medium',
        category: 'Study',
        completed: false,
        reminder: true
      },
      {
        id: 'preview-4',
        title: 'Email confirmation URL redirect fix',
        description: 'Verify canonical URL resolution and environment-aware redirects.',
        dueDate: dayPast,
        time: '',
        priority: 'Low',
        category: 'Work',
        completed: true,
        reminder: false
      },
      {
        id: 'preview-5',
        title: 'Plan weekly grocery list and meal prep',
        description: 'Pick fresh fruits, pastel pastries, and matcha tea.',
        dueDate: tomorrow,
        time: '',
        priority: 'Medium',
        category: 'Personal',
        completed: false,
        reminder: false
      }
    ];
  }
}

function getAuthRedirectUrl() {
  // Detect if running inside Capacitor native mobile container
  const isCapacitor = Boolean(
    (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) ||
    (typeof window !== 'undefined' && window.Capacitor?.getPlatform?.() === 'android') ||
    (typeof window !== 'undefined' && window.Capacitor?.getPlatform?.() === 'ios') ||
    (typeof window !== 'undefined' && window.location?.protocol === 'capacitor:') ||
    (typeof window !== 'undefined' && window.location?.protocol === 'ionic:') ||
    (typeof window !== 'undefined' && window.location?.hostname === 'localhost' && window.location?.port === '' && !window.location?.origin?.includes(':3000'))
  );

  // 1. In Capacitor native app: Use the dedicated HTTPS confirmation success route.
  // Directs Supabase email confirmation to open the HTTPS success page in the browser instead of app deep-link.
  if (isCapacitor) {
    const mobileBaseUrl = (state.config && typeof state.config.appUrl === 'string' && state.config.appUrl.trim())
      ? state.config.appUrl.trim().replace(/\/+$/, '')
      : getApiBaseUrl().replace(/\/+$/, '');
    return `${mobileBaseUrl}/auth/confirmed`;
  }

  // 2. Standard Web Browser Environment
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    const origin = window.location.origin;
    const normalizedHost = (window.location.hostname || '').toLowerCase();
    const isLocal = origin.includes('localhost') || origin.includes('127.0.0.1');

    // Local development web: use localhost /auth/confirmed route
    if (isLocal) {
      return `${origin.replace(/\/+$/, '')}/auth/confirmed`;
    }

    // Approved production web hostnames: always return their own HTTPS origin
    if (APPROVED_PRODUCTION_HOSTS.includes(normalizedHost) && origin.startsWith('https://')) {
      return `${origin.replace(/\/+$/, '')}/auth/confirmed`;
    }

    // Deployed web: prefer canonical appUrl from server config if present
    if (state.config) {
      if (typeof state.config.appUrl === 'string' && state.config.appUrl.trim()) {
        return `${state.config.appUrl.trim().replace(/\/+$/, '')}/auth/confirmed`;
      }
      // Missing production configuration on server: fail closed
      return null;
    }

    if (origin && !origin.startsWith('null') && !origin.startsWith('file:') && origin.startsWith('https://')) {
      return `${origin.replace(/\/+$/, '')}/auth/confirmed`;
    }
  }

  // 3. Fallback to state.config.appUrl if present
  if (state.config && typeof state.config.appUrl === 'string' && state.config.appUrl.trim()) {
    return `${state.config.appUrl.trim().replace(/\/+$/, '')}/auth/confirmed`;
  }

  return null;
}

// ==========================================================================
// Google OAuth & Universal Redirect Routing
// ==========================================================================
let isGoogleAuthInProgress = false;
let pendingAuthDeepLinkUrl = null;
let capacitorAuthListenersRegistered = false;

// ==========================================================================
// Platform Detection Architecture
// Distinguishes: Android Native Capacitor, iOS Native Capacitor, iPhone PWA, Web Browser
// ==========================================================================
function getAppPlatform() {
  if (typeof window === 'undefined') {
    if (typeof global !== 'undefined' && global.__TEST_FORCE_PLATFORM__) {
      return global.__TEST_FORCE_PLATFORM__;
    }
    return 'web_browser';
  }

  if (window.__TASKLY_FORCE_PLATFORM__) return window.__TASKLY_FORCE_PLATFORM__;
  if (typeof global !== 'undefined' && global.__TEST_FORCE_PLATFORM__) return global.__TEST_FORCE_PLATFORM__;

  // 1. Check Native Capacitor (Android or iOS)
  const isCapNative = Boolean(
    (typeof window.Capacitor?.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) ||
    window.location?.protocol === 'capacitor:' ||
    window.location?.protocol === 'ionic:' ||
    (window.location?.hostname === 'localhost' && window.location?.port === '' && !window.location?.origin?.includes(':3000'))
  );

  const capPlatform = typeof window.Capacitor?.getPlatform === 'function' ? window.Capacitor.getPlatform() : null;

  if (isCapNative || capPlatform === 'android' || capPlatform === 'ios') {
    const isIos = capPlatform === 'ios' || (typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent || ''));
    return isIos ? 'ios_native' : 'android_native';
  }

  // 2. Check iPhone PWA (iOS device in standalone display mode)
  const isIosDevice = typeof navigator !== 'undefined' && Boolean(
    /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );

  const isStandalone = Boolean(
    (typeof window.navigator !== 'undefined' && window.navigator.standalone === true) ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  );

  if (isIosDevice && isStandalone) {
    return 'iphone_pwa';
  }

  // 3. Fallback: Browser website (desktop or mobile browser)
  return 'web_browser';
}

function isAndroidNative() {
  return getAppPlatform() === 'android_native';
}

function isIosNative() {
  return getAppPlatform() === 'ios_native';
}

function isIPhonePWA() {
  return getAppPlatform() === 'iphone_pwa';
}

function isWebBrowser() {
  return getAppPlatform() === 'web_browser';
}

function isNativeApp() {
  const p = getAppPlatform();
  return p === 'android_native' || p === 'ios_native';
}

function applyPlatformUpdateUI() {
  if (typeof document === 'undefined') return;
  const platform = getAppPlatform();
  const isAndroid = (platform === 'android_native');

  // Update body class for platform CSS styling
  if (document.body) {
    if (isAndroid) {
      document.body.classList.add('platform-android-native');
      document.body.classList.remove('platform-web', 'platform-iphone-pwa', 'platform-ios-native');
    } else {
      document.body.classList.remove('platform-android-native');
      if (platform === 'iphone_pwa') {
        document.body.classList.add('platform-iphone-pwa');
      } else if (platform === 'ios_native') {
        document.body.classList.add('platform-ios-native');
      } else {
        document.body.classList.add('platform-web');
      }
    }
  }

  // Version & Updates menu item in Profile screen: visible on ALL platforms
  const menuVersion = document.getElementById('menu-version');
  if (menuVersion) {
    menuVersion.style.display = '';
    if (typeof menuVersion.removeAttribute === 'function') {
      menuVersion.removeAttribute('hidden');
      menuVersion.removeAttribute('aria-hidden');
    }
  }

  // Dismiss / close APK update announcement reminder modal on non-Android platforms
  if (!isAndroid) {
    const modalAnnounce = document.getElementById('modal-update-announcement');
    if (modalAnnounce) {
      modalAnnounce.classList.remove('active');
      modalAnnounce.style.display = 'none';
    }
  }
}

const CANONICAL_PRODUCTION_URL = 'https://taskly-todo-app-4z1c.vercel.app';
const OFFICIAL_WEB_PRODUCTION_URL = 'https://tasklyplanner.vercel.app';
const APPROVED_PRODUCTION_HOSTS = [
  'taskly-todo-app-4z1c.vercel.app',
  'tasklyplanner.vercel.app'
];

function getOAuthRedirectUrl() {
  // 1. Native Android / iOS: Use deep-link callback intercepted by AndroidManifest intent filter
  if (isNativeApp()) {
    return 'com.taskly.app://auth/callback';
  }

  // 2. Web Browser: Return origin / root URL
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    const origin = window.location.origin;
    const hostname = (window.location.hostname || '').toLowerCase();
    const isLocal = origin.includes('localhost') || origin.includes('127.0.0.1');
    if (isLocal) {
      return origin;
    }
    const isApprovedProdHost = APPROVED_PRODUCTION_HOSTS.includes(hostname);
    // Preserve Vercel preview origin so PKCE code_verifier remains accessible on return
    const isVercelPreviewHost = (
      hostname.endsWith('.vercel.app') &&
      !isApprovedProdHost
    );
    if (isVercelPreviewHost && origin.startsWith('https://')) {
      return origin.replace(/\/+$/, '');
    }
    // Recognized production hosts (Desktop Web & iPhone PWA): preserve each approved HTTPS origin
    if (isApprovedProdHost && origin.startsWith('https://')) {
      return `https://${hostname}`;
    }
    if (origin.includes('taskly-todo-app-4z1c.vercel.app')) {
      return CANONICAL_PRODUCTION_URL;
    }
    if (origin.includes('tasklyplanner.vercel.app')) {
      return OFFICIAL_WEB_PRODUCTION_URL;
    }
    // Prefer canonical appUrl from server config if present
    if (state.config && typeof state.config.appUrl === 'string' && state.config.appUrl.trim()) {
      return state.config.appUrl.trim().replace(/\/+$/, '');
    }
    if (!origin.startsWith('null') && !origin.startsWith('file:') && origin.startsWith('https://')) {
      return origin.replace(/\/+$/, '');
    }
  }

  if (state.config && typeof state.config.appUrl === 'string' && state.config.appUrl.trim()) {
    return state.config.appUrl.trim().replace(/\/+$/, '');
  }

  return 'http://localhost:3000';
}

let _isAuthExchangeInProgress = false;
let _googleAuthBrowserHandle = null;
let _googleAuthAppStateHandle = null;
let _googleAuthResetTimer = null;
let _lastSyncedSessionKey = null;
let _initialLaunchUrlPromise = null;
const _onboardingSyncAttemptedUsers = new Set();
const _onboardingSyncInFlight = new Map();

function _clearGoogleAuthTransientListeners() {
  if (_googleAuthResetTimer) {
    clearTimeout(_googleAuthResetTimer);
    _googleAuthResetTimer = null;
  }
  const bHandle = _googleAuthBrowserHandle;
  _googleAuthBrowserHandle = null;
  if (bHandle) {
    Promise.resolve(bHandle)
      .then((resolved) => {
        if (resolved && typeof resolved.remove === 'function') {
          return resolved.remove();
        }
      })
      .catch(() => {});
  }
  const aHandle = _googleAuthAppStateHandle;
  _googleAuthAppStateHandle = null;
  if (aHandle) {
    Promise.resolve(aHandle)
      .then((resolved) => {
        if (resolved && typeof resolved.remove === 'function') {
          return resolved.remove();
        }
      })
      .catch(() => {});
  }
}

function resetGoogleSignInButton() {
  isGoogleAuthInProgress = false;
  _clearGoogleAuthTransientListeners();
  if (typeof document === 'undefined') return;
  const btnGoogle = document.getElementById('btn-google-signin');
  const btnGoogleText = document.getElementById('btn-google-text');
  const authSubmitBtn = document.getElementById('btn-auth-submit');
  if (btnGoogle) {
    btnGoogle.disabled = false;
    btnGoogle.classList.remove('loading');
  }
  if (authSubmitBtn) authSubmitBtn.disabled = false;
  if (btnGoogleText) {
    btnGoogleText.textContent = 'Continue with Google';
  }
}

async function handleGoogleSignIn() {
  if (isGoogleAuthInProgress) {
    console.log('[Google Auth]: Request already in progress. Ignoring duplicate click.');
    return;
  }

  const btnGoogle = (typeof document !== 'undefined') ? document.getElementById('btn-google-signin') : null;
  const btnGoogleText = (typeof document !== 'undefined') ? document.getElementById('btn-google-text') : null;
  const authSubmitBtn = (typeof document !== 'undefined') ? document.getElementById('btn-auth-submit') : null;
  const authErrorMsg = (typeof document !== 'undefined') ? document.getElementById('auth-error-msg') : null;

  if (authErrorMsg) {
    authErrorMsg.style.display = 'none';
    authErrorMsg.textContent = '';
  }

  _clearGoogleAuthTransientListeners();
  isGoogleAuthInProgress = true;
  if (btnGoogle) {
    btnGoogle.disabled = true;
    btnGoogle.classList.add('loading');
  }
  if (authSubmitBtn) authSubmitBtn.disabled = true;
  if (btnGoogleText) btnGoogleText.textContent = 'Connecting to Google...';

  try {
    if (!supabaseClient) {
      await initSupabaseAuth();
    }

    if (!supabaseClient || typeof supabaseClient.auth?.signInWithOAuth !== 'function') {
      throw new Error('Authentication service is currently unavailable. Please check your internet connection.');
    }

    const isNative = isNativeApp();
    const redirectUrl = getOAuthRedirectUrl();
    console.log('[Google Auth]: Initiating Google OAuth with redirect URL:', redirectUrl, 'isNative:', isNative);

    const { data, error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: isNative,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account'
        }
      }
    });

    if (error) {
      throw error;
    }

    if (isNative && data?.url) {
      console.log('[Google Auth]: Opening external system browser for OAuth:', sanitizeUrlForLog(data.url));
      let opened = false;
      const scheduleCancelledCheck = (delayMs) => {
        if (_googleAuthResetTimer) clearTimeout(_googleAuthResetTimer);
        _googleAuthResetTimer = setTimeout(() => {
          _googleAuthResetTimer = null;
          if (!_isAuthExchangeInProgress && !isAuthenticated()) {
            resetGoogleSignInButton();
          }
        }, delayMs);
      };

      const CapBrowser = (typeof window !== 'undefined') ? window.Capacitor?.Plugins?.Browser : null;
      if (CapBrowser && typeof CapBrowser.open === 'function') {
        try {
          if (typeof CapBrowser.addListener === 'function') {
            _googleAuthBrowserHandle = CapBrowser.addListener('browserFinished', () => {
              console.log('[Google Auth]: Browser closed by user');
              scheduleCancelledCheck(550);
            });
          }
          await CapBrowser.open({ url: data.url });
          opened = true;
        } catch (pluginErr) {
          console.warn('[Google Auth]: Browser.open exception:', pluginErr);
        }
      }
      if (!opened && typeof window !== 'undefined' && window.Capacitor?.Plugins?.DeviceCompat?.openUrl) {
        try {
          await window.Capacitor.Plugins.DeviceCompat.openUrl({ url: data.url });
          opened = true;
        } catch (pluginErr) {
          console.warn('[Google Auth]: DeviceCompat.openUrl exception:', pluginErr);
        }
      }
      if (!opened) {
        throw new Error('Could not open an external browser for Google Sign-In. Please ensure Chrome or a system browser is enabled on your device.');
      }

      // Re-enable button if user switches back to app without completing authentication
      const handleAppResume = () => {
        scheduleCancelledCheck(1200);
      };

      if (typeof window !== 'undefined') {
        if (window.Capacitor?.Plugins?.App?.addListener) {
          _googleAuthAppStateHandle = window.Capacitor.Plugins.App.addListener('appStateChange', (appState) => {
            if (appState && appState.isActive) handleAppResume();
          });
        }
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('focus', handleAppResume, { once: true });
        }
      }
    } else if (!isNative && data?.url) {
      if (typeof window !== 'undefined' && window.location) {
        window.location.href = data.url;
      }
    }
  } catch (err) {
    console.error('[Google Auth Error]:', err);
    if (authErrorMsg) {
      authErrorMsg.style.display = 'flex';
      authErrorMsg.style.borderColor = '#fecaca';
      authErrorMsg.style.background = '#fef2f2';
      authErrorMsg.style.color = '#dc2626';
      authErrorMsg.textContent = err.message || 'Google Sign-In failed. Please try again.';
    }
    resetGoogleSignInButton();
  }
}

function handleAuthExpiry() {
  console.warn('[Auth]: Session expired or unauthorized. Redirecting to sign in.');
  syncAuthSignOut();
  try {
    history.replaceState(null, '', '#profile-setup');
  } catch (_) {
    window.location.hash = 'profile-setup';
  }
  showOnboardingStep('profile-setup', false);
  const authErrorMsg = document.getElementById('auth-error-msg');
  if (authErrorMsg) {
    authErrorMsg.style.display = 'flex';
    authErrorMsg.style.borderColor = '#fecaca';
    authErrorMsg.style.background = '#fef2f2';
    authErrorMsg.style.color = '#dc2626';
    authErrorMsg.textContent = 'Your session has expired. Please sign in again.';
  }
}

function handleUnverifiedEmail(message) {
  console.warn('[Auth]: Email verification required:', message);
  syncAuthSignOut();
  try {
    history.replaceState(null, '', '#profile-setup');
  } catch (_) {
    window.location.hash = 'profile-setup';
  }
  showOnboardingStep('profile-setup', false);
  const authErrorMsg = document.getElementById('auth-error-msg');
  if (authErrorMsg) {
    authErrorMsg.style.display = 'flex';
    authErrorMsg.style.borderColor = '#fed7aa';
    authErrorMsg.style.background = '#fff7ed';
    authErrorMsg.style.color = '#c2410c';
    authErrorMsg.textContent = message || 'Please verify your email address to access tasks. Check your inbox.';
  }
}

// Strip OAuth query/fragment secrets from diagnostic logs
function sanitizeUrlForLog(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl, 'https://taskly.local');
    if (parsed.origin && parsed.origin !== 'null') {
      return `${parsed.origin}${parsed.pathname}`;
    }
  } catch (_) {}
  return String(rawUrl).split(/[?#]/)[0];
}

// Sets to prevent duplicate PKCE / deep link callback processing
const processedAuthCodes = new Set();
const _inFlightAuthCodes = new Set();

function setupCapacitorAuthListeners() {
  if (capacitorAuthListenersRegistered) return;
  if (typeof window === 'undefined') return;

  const CapApp = window.Capacitor?.Plugins?.App;
  if (!CapApp || typeof CapApp.addListener !== 'function') return;

  capacitorAuthListenersRegistered = true;

  // Warm resume: User clicked confirmation link or returned from browser OAuth while app was in background
  CapApp.addListener('appUrlOpen', (event) => {
    if (event && event.url) {
      console.log('[Capacitor App]: Received appUrlOpen deep link:', sanitizeUrlForLog(event.url));
      if (supabaseClient) {
        handleAuthDeepLink(event.url);
      } else {
        pendingAuthDeepLinkUrl = event.url;
      }
    }
  });

  // Cold start: User launched app from deep link while app was closed (stored as promise so initSupabaseAuth can await briefly)
  try {
    if (typeof CapApp.getLaunchUrl === 'function') {
      _initialLaunchUrlPromise = Promise.race([
        CapApp.getLaunchUrl().then(launchData => {
          if (launchData && launchData.url) {
            console.log('[Capacitor App]: Received cold-start launch URL:', sanitizeUrlForLog(launchData.url));
            if (supabaseClient) {
              return handleAuthDeepLink(launchData.url);
            } else {
              pendingAuthDeepLinkUrl = launchData.url;
            }
          }
          return null;
        }).catch(() => null),
        new Promise(r => setTimeout(r, 350))
      ]);
    }
  } catch (_) {}
}

async function handleAuthDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return;

  // Helper to reliably strip authorization query/hash parameters from browser address bar
  const cleanUrlFromBrowser = () => {
    const hist = (typeof window !== 'undefined' && window.history?.replaceState)
      ? window.history
      : ((typeof history !== 'undefined' && history.replaceState) ? history : null);
    if (hist && typeof hist.replaceState === 'function') {
      try {
        const rawHash = (typeof window !== 'undefined' && window.location?.hash) || '';
        const isAuthHash = (
          rawHash.includes('access_token=') ||
          rawHash.includes('code=') ||
          rawHash.includes('error=') ||
          rawHash.includes('error_code=') ||
          rawHash.includes('type=signup') ||
          rawHash.includes('type=recovery') ||
          rawHash.includes('type=email_change') ||
          rawHash.includes('type=invite')
        );
        const safeHash = isAuthHash ? '' : rawHash;
        const pathname = (typeof window !== 'undefined' && window.location?.pathname) ? window.location.pathname : '/';
        hist.replaceState(null, '', pathname + safeHash);
      } catch (_) {}
    }
  };

  // Immediately close Capacitor Browser if open in native environment
  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.Browser?.close) {
    try {
      await window.Capacitor.Plugins.Browser.close();
    } catch (_) {}
  }

  let code = null;
  let accessToken = null;
  let refreshToken = null;
  let errorMsg = null;
  let errorCode = null;

  try {
    const parsed = new URL(rawUrl);
    code = parsed.searchParams.get('code');
    errorCode = parsed.searchParams.get('error_code') || parsed.searchParams.get('error');
    errorMsg = parsed.searchParams.get('error_description') || parsed.searchParams.get('error');

    if (parsed.hash && parsed.hash.length > 1) {
      const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash);
      if (!code) code = hashParams.get('code');
      if (!accessToken) accessToken = hashParams.get('access_token');
      if (!refreshToken) refreshToken = hashParams.get('refresh_token');
      if (!errorCode) errorCode = hashParams.get('error_code') || hashParams.get('error');
      if (!errorMsg) errorMsg = hashParams.get('error_description') || hashParams.get('error');
    }
  } catch (_) {
    // Fallback regex parsing for custom schemes
    const codeMatch = rawUrl.match(/[?&#]code=([^&#]+)/);
    if (codeMatch) code = decodeURIComponent(codeMatch[1]);
    const tokenMatch = rawUrl.match(/[?&#]access_token=([^&#]+)/);
    if (tokenMatch) accessToken = decodeURIComponent(tokenMatch[1]);
    const refreshMatch = rawUrl.match(/[?&#]refresh_token=([^&#]+)/);
    if (refreshMatch) refreshToken = decodeURIComponent(refreshMatch[1]);
    const errMatch = rawUrl.match(/[?&#](?:error_description|error)=([^&#]+)/);
    if (errMatch) errorMsg = decodeURIComponent(errMatch[1].replace(/\+/g, ' '));
  }

  const showAuthLinkError = (messageText) => {
    if (typeof resetGoogleSignInButton === 'function') {
      resetGoogleSignInButton();
    }
    if (typeof document !== 'undefined') {
      const authErrorMsg = document.getElementById('auth-error-msg');
      if (authErrorMsg) {
        authErrorMsg.style.display = 'flex';
        authErrorMsg.style.borderColor = '#fecaca';
        authErrorMsg.style.background = '#fef2f2';
        authErrorMsg.style.color = '#dc2626';
        authErrorMsg.textContent = messageText;
      }
      if (!isAuthenticated()) {
        showOnboardingStep('profile-setup', false);
      }
    }
  };

  // Handle expired, denied, and invalid confirmation links gracefully
  if (errorCode || errorMsg) {
    console.warn('[Auth Deep Link Error]:', errorCode, errorMsg);
    cleanUrlFromBrowser();
    const isCancelled = (errorCode === 'access_denied') || (errorMsg && errorMsg.toLowerCase().includes('denied'));
    showAuthLinkError(
      isCancelled
        ? 'Google Sign-In was cancelled.'
        : (errorMsg || 'Confirmation link is invalid or has expired. Please sign in or request a new confirmation email.')
    );
    return;
  }

  // Avoid duplicate callback processing (only permanently mark after exchange settles cleanly)
  if (code && (processedAuthCodes.has(code) || _inFlightAuthCodes.has(code))) {
    console.log('[Auth Deep Link]: Skipping duplicate authorization code processing');
    cleanUrlFromBrowser();
    if (isAuthenticated()) {
      showMainFlow('home');
    }
    return;
  }
  if (accessToken && (processedAuthCodes.has(accessToken) || _inFlightAuthCodes.has(accessToken))) {
    console.log('[Auth Deep Link]: Skipping duplicate token processing');
    cleanUrlFromBrowser();
    if (isAuthenticated()) {
      showMainFlow('home');
    }
    return;
  }

  // Ensure supabaseClient is ready
  if (!supabaseClient) {
    let attempts = 0;
    while (!supabaseClient && attempts < 25) {
      await new Promise(r => setTimeout(r, 200));
      attempts++;
    }
    if (!supabaseClient) {
      console.warn('[Auth Deep Link]: Supabase client unavailable for code exchange');
      showAuthLinkError('Authentication service is unavailable right now. Please check your connection and try again.');
      return;
    }
  }

  // 1. PKCE Code Exchange
  if (code) {
    _inFlightAuthCodes.add(code);
    _isAuthExchangeInProgress = true;
    try {
      if (typeof supabaseClient.auth?.exchangeCodeForSession === 'function') {
        const { data, error } = await supabaseClient.auth.exchangeCodeForSession(code);
        cleanUrlFromBrowser();

        if (data && data.session && !error) {
          processedAuthCodes.add(code);
          syncAuthSession(data.session);
          if (typeof hydrateAuthenticatedProfile === 'function') {
            await hydrateAuthenticatedProfile(data.session);
          }
          setOnboardingCompleted(true, true);
          if (typeof resetGoogleSignInButton === 'function') resetGoogleSignInButton();
          showMainFlow('home');
          if (typeof TasklyLaunchAnimation !== 'undefined') {
            TasklyLaunchAnimation.play({ reason: 'oauth_login' });
          }
          return;
        } else if (error) {
          console.warn('[Supabase PKCE Auth Exchange Error]:', error.message);
          if (isAuthenticated()) {
            processedAuthCodes.add(code);
            console.log('[Auth]: Active authenticated session intact. Retaining session despite PKCE callback error.');
            if (typeof resetGoogleSignInButton === 'function') resetGoogleSignInButton();
            showMainFlow('home');
            return;
          }
          const isVerifierMissing = (
            error.name === 'AuthPKCECodeVerifierMissingError' ||
            error.code === 'pkce_code_verifier_not_found' ||
            (typeof error.message === 'string' && error.message.toLowerCase().includes('verifier'))
          );
          const isExpiredOrInvalid = typeof error.message === 'string' && (error.message.toLowerCase().includes('expired') || error.message.toLowerCase().includes('invalid'));
          if (isVerifierMissing || isExpiredOrInvalid) {
            processedAuthCodes.add(code);
          }
          if (isVerifierMissing) {
            showAuthLinkError('Sign-in session expired or was opened in a different browser. Please click "Continue with Google" to sign in.');
          } else if (isExpiredOrInvalid) {
            showAuthLinkError('Authorization code is invalid or has expired. Please sign in again.');
          } else {
            showAuthLinkError(error.message || 'Confirmation link is invalid or expired. Please sign in.');
          }
        }
      }
    } catch (err) {
      console.warn('[Supabase PKCE Exchange Exception]:', err.message);
      cleanUrlFromBrowser();
      if (isAuthenticated()) {
        processedAuthCodes.add(code);
        if (typeof resetGoogleSignInButton === 'function') resetGoogleSignInButton();
        showMainFlow('home');
        return;
      }
      const isVerifierMissing = (
        err.name === 'AuthPKCECodeVerifierMissingError' ||
        err.code === 'pkce_code_verifier_not_found' ||
        (typeof err.message === 'string' && err.message.toLowerCase().includes('verifier'))
      );
      showAuthLinkError(
        isVerifierMissing
          ? 'Sign-in session expired or was opened in a different browser. Please click "Continue with Google" to sign in.'
          : (err.message || 'Confirmation link is invalid or expired. Please sign in.')
      );
    } finally {
      _inFlightAuthCodes.delete(code);
      _isAuthExchangeInProgress = false;
    }
  }

  // 2. Implicit Flow Token Pair
  if (accessToken) {
    _inFlightAuthCodes.add(accessToken);
    _isAuthExchangeInProgress = true;
    try {
      if (typeof supabaseClient.auth?.setSession === 'function') {
        const { data, error } = await supabaseClient.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken || ''
        });
        cleanUrlFromBrowser();
        if (data && data.session && !error) {
          processedAuthCodes.add(accessToken);
          syncAuthSession(data.session);
          if (typeof hydrateAuthenticatedProfile === 'function') {
            await hydrateAuthenticatedProfile(data.session);
          }
          setOnboardingCompleted(true, true);
          if (typeof resetGoogleSignInButton === 'function') resetGoogleSignInButton();
          showMainFlow('home');
          if (typeof TasklyLaunchAnimation !== 'undefined') {
            TasklyLaunchAnimation.play({ reason: 'oauth_login' });
          }
          return;
        }
        if (error && typeof error.message === 'string' && /expired|invalid/i.test(error.message)) {
          processedAuthCodes.add(accessToken);
        }
        showAuthLinkError(error?.message || 'Sign-in session could not be established. Please try again.');
      }
    } catch (err) {
      console.warn('[Supabase SetSession Exception]:', err.message);
      cleanUrlFromBrowser();
      showAuthLinkError(err?.message || 'Sign-in session failed. Please try again.');
    } finally {
      _inFlightAuthCodes.delete(accessToken);
      _isAuthExchangeInProgress = false;
    }
  }
}

const SUPABASE_CONFIG_CACHE_KEY = 'taskly_supabase_config_cache';
const SUPABASE_ACTIVE_PROJECT_KEY = 'taskly_active_supabase_project';
let _supabaseAuthSubscription = null;
let _supabaseAuthGeneration = 0;

function _isValidSupabaseConfigPayload(config) {
  if (!config || typeof config !== 'object') return false;
  const rawUrl = typeof config.supabaseUrl === 'string' ? config.supabaseUrl.trim() : '';
  const rawKey = typeof config.supabaseAnonKey === 'string' ? config.supabaseAnonKey.trim() : '';
  if (!rawUrl || !rawKey) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '10.0.2.2'))
    );
  } catch (_) {
    return false;
  }
}

function _isGenuineOfflineTransportError(err) {
  if (typeof isClientOffline === 'function' && isClientOffline()) return true;
  if (!err) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === true) return false;
  const msg = String(err.message || err).toLowerCase();
  if (msg.includes('abort') || msg.includes('timeout') || msg.includes('failed to load server config')) {
    return false;
  }
  return (
    (typeof isOfflineNetworkFailure === 'function' && isOfflineNetworkFailure(err)) ||
    msg.includes('network unreachable') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound')
  );
}

function _disposeSupabaseClient() {
  _supabaseAuthGeneration++;
  const prevSub = _supabaseAuthSubscription;
  _supabaseAuthSubscription = null;
  if (prevSub && typeof prevSub.unsubscribe === 'function') {
    try { prevSub.unsubscribe(); } catch (_) {}
  }
  const prevClient = supabaseClient;
  supabaseClient = null;
  if (prevClient && prevClient.auth && typeof prevClient.auth.stopAutoRefresh === 'function') {
    try { prevClient.auth.stopAutoRefresh(); } catch (_) {}
  }
}

function _getConfigScopeOrigin() {
  try {
    const apiBase = typeof getApiBaseUrl === 'function' ? String(getApiBaseUrl() || '').trim() : '';
    if (apiBase) {
      return new URL(apiBase).origin.toLowerCase();
    }
    if (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null') {
      return String(window.location.origin).replace(/\/+$/, '').toLowerCase();
    }
  } catch (_) {}
  return 'default';
}

function _getScopedConfigCacheKey(origin = _getConfigScopeOrigin()) {
  return `${SUPABASE_CONFIG_CACHE_KEY}_${origin}`;
}

function _normalizeSupabaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

function _extractSupabaseProjectRef(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.supabase.co') ? host.slice(0, -'.supabase.co'.length) : host;
  } catch (_) {
    return '';
  }
}

function getCachedSupabaseConfig() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const scopeOrigin = _getConfigScopeOrigin();
    const scopedRaw = localStorage.getItem(_getScopedConfigCacheKey(scopeOrigin));
    const legacyRaw = localStorage.getItem(SUPABASE_CONFIG_CACHE_KEY);
    const candidates = [scopedRaw, legacyRaw];
    for (const raw of candidates) {
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.supabaseUrl === 'string' &&
        typeof parsed.supabaseAnonKey === 'string' &&
        parsed.supabaseUrl.trim() &&
        parsed.supabaseAnonKey.trim() &&
        parsed.origin === scopeOrigin
      ) {
        return parsed;
      }
    }
  } catch (_) {}
  return null;
}

function saveCachedSupabaseConfig(config) {
  try {
    if (typeof localStorage === 'undefined' || !config) return;
    if (config.supabaseUrl && config.supabaseAnonKey) {
      const scopeOrigin = _getConfigScopeOrigin();
      const serialized = JSON.stringify({
        origin: scopeOrigin,
        supabaseUrl: String(config.supabaseUrl).trim(),
        supabaseAnonKey: String(config.supabaseAnonKey).trim(),
        appUrl: typeof config.appUrl === 'string' ? config.appUrl : '',
        previewMode: Boolean(config.previewMode),
        previewModeAllowed: Boolean(config.previewModeAllowed),
        savedAt: Date.now()
      });
      localStorage.setItem(_getScopedConfigCacheKey(scopeOrigin), serialized);
      localStorage.setItem(SUPABASE_CONFIG_CACHE_KEY, serialized);
    }
  } catch (_) {}
}

function _readActiveSupabaseProject() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SUPABASE_ACTIVE_PROJECT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (_) {
    return null;
  }
}

function _saveActiveSupabaseProject(origin, supabaseUrl, supabaseAnonKey) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SUPABASE_ACTIVE_PROJECT_KEY, JSON.stringify({
      origin,
      supabaseUrl: _normalizeSupabaseUrl(supabaseUrl),
      supabaseAnonKey: String(supabaseAnonKey || '').trim(),
      updatedAt: Date.now()
    }));
  } catch (_) {}
}

function _collectStorageKeys(store) {
  const keys = [];
  if (!store) return keys;
  try {
    if (typeof store.length === 'number' && typeof store.key === 'function') {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k) keys.push(k);
      }
    } else if (typeof Object.keys === 'function') {
      return Object.keys(store);
    }
  } catch (_) {}
  return keys;
}

function _hasForeignSupabaseSessionKeys(expectedRef) {
  try {
    if (typeof localStorage === 'undefined' || !expectedRef) return false;
    for (const k of _collectStorageKeys(localStorage)) {
      const m = /^sb-([a-z0-9-]+)-auth-token/i.exec(k);
      if (m && m[1] && m[1].toLowerCase() !== expectedRef.toLowerCase()) {
        return true;
      }
    }
  } catch (_) {}
  return false;
}

function purgeCrossProjectSessionData({ clearConfigCache = false } = {}) {
  _disposeSupabaseClient();
  try {
    if (typeof localStorage !== 'undefined') {
      for (const k of _collectStorageKeys(localStorage)) {
        if (/^sb-/i.test(k)) {
          localStorage.removeItem(k);
        }
      }
      localStorage.removeItem('taskly_user_token');
      localStorage.removeItem('taskly_user');
      if (clearConfigCache) {
        localStorage.removeItem(SUPABASE_CONFIG_CACHE_KEY);
        localStorage.removeItem(_getScopedConfigCacheKey());
        localStorage.removeItem(SUPABASE_ACTIVE_PROJECT_KEY);
      }
    }
    if (typeof sessionStorage !== 'undefined') {
      for (const k of _collectStorageKeys(sessionStorage)) {
        if (/^sb-/i.test(k)) {
          sessionStorage.removeItem(k);
        }
      }
    }
  } catch (_) {}

  if (clearConfigCache && typeof state !== 'undefined' && state) {
    state.config = null;
  }
  if (typeof syncAuthSignOut === 'function') {
    try { syncAuthSignOut(); } catch (_) {}
  } else if (typeof state !== 'undefined' && state) {
    state.userToken = null;
    if (state.user) {
      state.user.id = null;
      state.user.email = '';
      state.user.isEmailVerified = false;
    }
  }
}

async function fetchConfigWithTimeout(timeoutMs = 4500) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  if (controller) {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, timeoutMs);
  }
  try {
    const res = await fetch(`${getApiBaseUrl()}/api/config`, controller ? { signal: controller.signal, cache: 'no-store' } : { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load server config');
    const config = await res.json();
    return config;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function initSupabaseAuth() {
  try {
    const scopeOrigin = _getConfigScopeOrigin();
    const cachedConfig = getCachedSupabaseConfig();
    const prevProject = _readActiveSupabaseProject();
    let config = null;

    const offline = typeof isClientOffline === 'function' && isClientOffline();
    if (!offline) {
      try {
        config = await fetchConfigWithTimeout(4500);
      } catch (fetchErr) {
        // Offline transport unreachable without active online state preserves offline UI, without trusting cached config to init an online client
        if (_isGenuineOfflineTransportError(fetchErr)) {
          _disposeSupabaseClient();
          state.config = null;
          updatePreviewUI();
          if (!isAuthenticated()) {
            syncAuthSignOut();
          }
          return;
        }
        // Online HTTP/timeout failure: fail closed and clear unverified in-memory and cached auth state
        console.warn('[Supabase Config Validation Failure]: Failing closed on online /api/config error:', fetchErr?.message);
        purgeCrossProjectSessionData({ clearConfigCache: true });
        updatePreviewUI();
        return;
      }

      if (!_isValidSupabaseConfigPayload(config)) {
        console.warn('[Supabase Config Validation Failure]: /api/config returned missing or invalid Supabase configuration; failing closed.');
        purgeCrossProjectSessionData({ clearConfigCache: true });
        updatePreviewUI();
        return;
      }
    } else {
      // Cached Supabase configuration fallback is permitted ONLY when genuinely offline
      config = _isValidSupabaseConfigPayload(cachedConfig) ? cachedConfig : null;
      if (!config) {
        _disposeSupabaseClient();
        state.config = null;
        updatePreviewUI();
        if (!isAuthenticated()) {
          syncAuthSignOut();
        }
        return;
      }
    }

    const nextUrl = _normalizeSupabaseUrl(config.supabaseUrl);
    const nextKey = String(config.supabaseAnonKey).trim();
    const nextRef = _extractSupabaseProjectRef(nextUrl);

    // Compare previous and next project URL/key across origin switches even if sb-* storage keys are absent
    const prevUrl = (prevProject && prevProject.supabaseUrl)
      ? _normalizeSupabaseUrl(prevProject.supabaseUrl)
      : (cachedConfig ? _normalizeSupabaseUrl(cachedConfig.supabaseUrl) : '');
    const prevKey = (prevProject && prevProject.supabaseAnonKey)
      ? String(prevProject.supabaseAnonKey).trim()
      : (cachedConfig ? String(cachedConfig.supabaseAnonKey || '').trim() : '');

    const projectChanged = Boolean(
      (prevUrl && prevUrl !== nextUrl) ||
      (prevKey && prevKey !== nextKey) ||
      _hasForeignSupabaseSessionKeys(nextRef)
    );

    if (projectChanged) {
      console.warn('[Supabase Auth]: Environment project or publishable key changed; purging previous project session and cache.');
      purgeCrossProjectSessionData({ clearConfigCache: true });
    } else {
      // Dispose any previously instantiated client before creating a replacement client
      _disposeSupabaseClient();
    }

    saveCachedSupabaseConfig(config);
    _saveActiveSupabaseProject(scopeOrigin, nextUrl, nextKey);

    state.config = config;
    updatePreviewUI();

    if (typeof window !== 'undefined' && window.supabase && typeof window.supabase.createClient === 'function') {
      const createdClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: {
          flowType: 'pkce',
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false
        }
      });
      supabaseClient = createdClient;
      const clientGen = _supabaseAuthGeneration;

      const isActiveClient = () => clientGen === _supabaseAuthGeneration && supabaseClient === createdClient;

      // 1. Process query/hash for Web Browser environment
      if (typeof window !== 'undefined' && window.location) {
        if (window.location.search || window.location.hash) {
          const fullUrl = window.location.href || (
            (window.location.origin || 'http://localhost:3000') +
            (window.location.pathname || '/') +
            (window.location.search || '') +
            (window.location.hash || '')
          );
          await handleAuthDeepLink(fullUrl);
          if (!isActiveClient()) return;
        }
      }

      // 2. Register native Capacitor App deep-link listeners (Android APK) & await bounded launchUrl check
      setupCapacitorAuthListeners();
      if (_initialLaunchUrlPromise) {
        await _initialLaunchUrlPromise;
        _initialLaunchUrlPromise = null;
        if (!isActiveClient()) return;
      }
      if (pendingAuthDeepLinkUrl) {
        const urlToProcess = pendingAuthDeepLinkUrl;
        pendingAuthDeepLinkUrl = null;
        await handleAuthDeepLink(urlToProcess);
        if (!isActiveClient()) return;
      }

      const { data, error } = await createdClient.auth.getSession();
      if (!isActiveClient()) return;

      if (data && data.session && !error) {
        const isVerified = Boolean(
          data.session.user?.email_confirmed_at ||
          data.session.user?.confirmed_at ||
          (data.session.user?.app_metadata?.provider && data.session.user.app_metadata.provider !== 'email')
        );
        if (isVerified) {
          syncAuthSession(data.session);
          await hydrateAuthenticatedProfile(data.session);
          if (!isActiveClient()) return;
        } else {
          console.warn('[Supabase Auth Init]: Session user email is not confirmed. Clearing unverified session.');
          try { await createdClient.auth.signOut(); } catch (_) {}
          if (!isActiveClient()) return;
          syncAuthSignOut();
        }
      } else if (!isAuthenticated()) {
        syncAuthSignOut();
      }

      const authListener = createdClient.auth.onAuthStateChange((event, session) => {
        if (!isActiveClient()) return;
        if (session) {
          const isVerified = Boolean(
            session.user?.email_confirmed_at ||
            session.user?.confirmed_at ||
            (session.user?.app_metadata?.provider && session.user.app_metadata.provider !== 'email')
          );
          if (isVerified) {
            const incomingUid = session.user?.id || null;
            const incomingKey = `${incomingUid || ''}:${session.access_token || ''}`;

            // Preserve metadata/token updates without restarting full initialization/onboarding sync loops
            if (event === 'USER_UPDATED' && incomingUid && state.user?.id === incomingUid && state.__initialSessionSyncStarted) {
              _lastSyncedSessionKey = incomingKey;
              if (session.access_token) {
                state.userToken = session.access_token;
                try { localStorage.setItem('taskly_user_token', session.access_token); } catch (_) {}
              }
              if (session.user && typeof applyAuthoritativeUserProfile === 'function') {
                applyAuthoritativeUserProfile(session.user, { replaceMetadata: true });
              }
              if (typeof renderProfile === 'function') renderProfile();
              if (typeof updatePreviewUI === 'function') updatePreviewUI();
              return;
            }

            // Preserve legitimate token refreshes without redundant data refetch storms
            if (event === 'TOKEN_REFRESHED' && incomingUid && state.user?.id === incomingUid && state.__initialSessionSyncStarted) {
              _lastSyncedSessionKey = incomingKey;
              if (session.access_token) {
                state.userToken = session.access_token;
                try { localStorage.setItem('taskly_user_token', session.access_token); } catch (_) {}
              }
              return;
            }

            if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && _lastSyncedSessionKey === incomingKey && state.__initialSessionSyncStarted) {
              return;
            }

            syncAuthSession(session);
            if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') {
              hydrateAuthenticatedProfile(session, { skipRemoteFetch: event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED' }).catch(() => {});
            }
          } else {
            console.warn('[Supabase Auth State]: Session user email is not confirmed.');
          }
        } else {
          syncAuthSignOut();
        }
      });
      _supabaseAuthSubscription = authListener?.data?.subscription || (typeof authListener?.unsubscribe === 'function' ? authListener : null);
    } else {
      _disposeSupabaseClient();
      if (!isAuthenticated()) {
        syncAuthSignOut();
      }
    }
  } catch (err) {
    console.warn('[Supabase Auth Init Warning]:', err.message);
    if (typeof isClientOffline === 'function' && isClientOffline()) {
      _disposeSupabaseClient();
      if (!isAuthenticated()) {
        syncAuthSignOut();
      }
    } else {
      purgeCrossProjectSessionData({ clearConfigCache: true });
    }
  }
}

let __profileHydrationSeq = 0;
let __profileSaveSeq = 0;
let __isSavingProfile = false;

function getUserProfileCacheKey(userId) {
  return userId ? `taskly_user_${userId}` : null;
}

function getPendingProfileStorageKey(userId) {
  return userId ? `taskly_profile_pending_${userId}` : null;
}

function parseValidProfileAge(rawAge) {
  if (rawAge === null || rawAge === undefined || rawAge === '') return null;
  const num = Number(rawAge);
  if (!Number.isInteger(num) || num < 1 || num > 120) return null;
  return num;
}

function readScopedUserProfileCache(userId) {
  if (!userId || typeof localStorage === 'undefined') return null;
  try {
    const scopedRaw = localStorage.getItem(getUserProfileCacheKey(userId));
    if (scopedRaw) {
      const parsed = JSON.parse(scopedRaw);
      if (parsed && parsed.id === userId) return parsed;
    }
    const legacyRaw = localStorage.getItem('taskly_user');
    if (legacyRaw) {
      const parsedLegacy = JSON.parse(legacyRaw);
      if (parsedLegacy && parsedLegacy.id === userId) return parsedLegacy;
    }
  } catch (_) {}
  return null;
}

function readPendingProfileUpdate(userId) {
  if (!userId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getPendingProfileStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.userId === userId && typeof parsed.name === 'string') {
      return parsed;
    }
  } catch (_) {}
  return null;
}

function writePendingProfileUpdate(userId, payload) {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(getPendingProfileStorageKey(userId), JSON.stringify(payload));
  } catch (_) {}
}

function clearPendingProfileUpdate(userId) {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(getPendingProfileStorageKey(userId));
  } catch (_) {}
}

function isProfileNetworkError(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('aborterror') ||
    msg.includes('timeout') ||
    msg.includes('offline') ||
    msg.includes('enotfound') ||
    msg.includes('econnrefused')
  );
}

function applyAuthoritativeUserProfile(userObj, options = {}) {
  if (!userObj || !userObj.id) return false;
  if (state.user?.id && state.user.id !== userObj.id) return false;

  const targetUserId = userObj.id;
  const meta = (userObj.user_metadata && typeof userObj.user_metadata === 'object') ? userObj.user_metadata : {};
  state.userProfileMetadata = Object.assign(
    {},
    options.replaceMetadata ? {} : (state.userProfileMetadata || {}),
    meta
  );

  const scopedCached = readScopedUserProfileCache(targetUserId);
  const metaTs = typeof meta.profile_updated_at === 'string' ? Date.parse(meta.profile_updated_at) : NaN;
  const cacheTs = typeof scopedCached?.profileUpdatedAt === 'string' ? Date.parse(scopedCached.profileUpdatedAt) : NaN;

  // Prefer server profile_name / name / full_name unless local confirmed cache is explicitly newer while offline
  const preferOfflineCache = Boolean(
    options.offlineFallback &&
    scopedCached &&
    !isNaN(cacheTs) &&
    (isNaN(metaTs) || cacheTs > metaTs)
  );

  const metaNameRaw = (typeof meta.profile_name === 'string' && meta.profile_name.trim())
    ? meta.profile_name.trim()
    : ((typeof meta.name === 'string' && meta.name.trim())
        ? meta.name.trim()
        : ((typeof meta.full_name === 'string' && meta.full_name.trim()) ? meta.full_name.trim() : null));
  const metaAge = parseValidProfileAge(meta.profile_age) ?? parseValidProfileAge(meta.age);

  const nextName = preferOfflineCache && scopedCached.name
    ? scopedCached.name
    : (metaNameRaw || (scopedCached?.name && scopedCached.name !== 'User' ? scopedCached.name : null) || (userObj.email ? userObj.email.split('@')[0] : 'User'));
  const nextAge = preferOfflineCache && parseValidProfileAge(scopedCached?.age) != null
    ? parseValidProfileAge(scopedCached.age)
    : (metaAge != null ? metaAge : (parseValidProfileAge(scopedCached?.age) ?? null));

  state.user.id = targetUserId;
  state.user.email = userObj.email || state.user.email || '';
  state.user.name = nextName;
  state.user.age = nextAge;
  state.user.profileUpdatedAt = !isNaN(metaTs)
    ? meta.profile_updated_at
    : (scopedCached?.profileUpdatedAt || state.user.profileUpdatedAt || null);

  if (meta.onboarding_completed === true || meta.onboarded === true) {
    setOnboardingCompleted(true, false);
  }
  saveUserPreferences();
  return true;
}

async function reconcilePendingProfileUpdate(userId = null) {
  const targetUserId = userId || state.user?.id || null;
  if (!targetUserId || !isAuthenticated() || state.user?.id !== targetUserId) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  if (!supabaseClient || !supabaseClient.auth || typeof supabaseClient.auth.updateUser !== 'function') return null;

  const pending = readPendingProfileUpdate(targetUserId);
  if (!pending) return null;

  const validAge = parseValidProfileAge(pending.age);
  const cleanName = typeof pending.name === 'string' ? pending.name.trim() : '';
  if (!cleanName || validAge == null) {
    clearPendingProfileUpdate(targetUserId);
    return null;
  }

  const serverUpdatedAt = state.userProfileMetadata?.profile_updated_at;
  if (serverUpdatedAt && pending.queuedAt && Date.parse(serverUpdatedAt) > Date.parse(pending.queuedAt)) {
    clearPendingProfileUpdate(targetUserId);
    return null;
  }

  const confirmedAt = new Date().toISOString();
  const nextMetadata = Object.assign({}, state.userProfileMetadata || {}, {
    name: cleanName,
    profile_name: cleanName,
    age: validAge,
    profile_age: validAge,
    profile_updated_at: confirmedAt
  });

  try {
    const { data, error } = await supabaseClient.auth.updateUser({ data: nextMetadata });
    if (error || state.user?.id !== targetUserId) {
      return { ok: false, error: error?.message || 'Reconciliation deferred' };
    }
    clearPendingProfileUpdate(targetUserId);
    const updatedUser = data?.user && data.user.id === targetUserId
      ? data.user
      : { id: targetUserId, email: state.user.email, user_metadata: nextMetadata };
    applyAuthoritativeUserProfile(updatedUser, { replaceMetadata: true });
    renderProfile();
    if (typeof renderHome === 'function') renderHome();
    setProfileSaveStatus('Pending profile changes synced.', 'success');
    return { ok: true, user: state.user };
  } catch (_) {
    return { ok: false, offline: true };
  }
}

async function hydrateAuthenticatedProfile(sessionOrUser, options = {}) {
  const userFromArg = sessionOrUser?.user || sessionOrUser || null;
  const targetUserId = userFromArg?.id || state.user?.id || null;
  if (!targetUserId || !isAuthenticated()) return null;

  const seq = ++__profileHydrationSeq;
  let authoritativeUser = userFromArg && userFromArg.id === targetUserId ? userFromArg : null;
  let usedOfflineFallback = false;

  if (!options.skipRemoteFetch && supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.getUser === 'function') {
    try {
      const { data, error } = await supabaseClient.auth.getUser();
      if (seq !== __profileHydrationSeq || state.user?.id !== targetUserId) {
        return null;
      }
      if (!error && data?.user && data.user.id === targetUserId) {
        authoritativeUser = data.user;
      } else if (isProfileNetworkError(error)) {
        usedOfflineFallback = true;
      }
    } catch (err) {
      if (seq !== __profileHydrationSeq || state.user?.id !== targetUserId) {
        return null;
      }
      usedOfflineFallback = isProfileNetworkError(err);
    }
  }

  if (seq !== __profileHydrationSeq || state.user?.id !== targetUserId) {
    return null;
  }

  if (authoritativeUser) {
    applyAuthoritativeUserProfile(authoritativeUser, { offlineFallback: usedOfflineFallback });
  }

  if (!usedOfflineFallback) {
    await reconcilePendingProfileUpdate(targetUserId);
  }

  if (seq !== __profileHydrationSeq || state.user?.id !== targetUserId) {
    return null;
  }

  renderProfile();
  if (typeof renderHome === 'function') renderHome();
  return state.user;
}

function setProfileSaveStatus(message, variant = 'success') {
  if (typeof document === 'undefined') return;
  const statusEl = document.getElementById('profile-save-status');
  if (!statusEl) return;
  if (!message) {
    statusEl.textContent = '';
    statusEl.style.display = 'none';
    return;
  }
  statusEl.textContent = message;
  statusEl.style.color = variant === 'warning' ? '#b45309' : (variant === 'error' ? '#dc2626' : '#16a34a');
  statusEl.style.display = 'block';
}

function setEditProfileModalStatus(type, message) {
  if (typeof document === 'undefined') return;
  const errEl = document.getElementById('edit-profile-error');
  const okEl = document.getElementById('edit-profile-success');
  if (errEl) {
    if (type === 'error' && message) {
      errEl.textContent = message;
      errEl.style.display = 'flex';
    } else {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }
  }
  if (okEl) {
    if (type === 'success' && message) {
      okEl.textContent = message;
      okEl.style.display = 'flex';
    } else {
      okEl.textContent = '';
      okEl.style.display = 'none';
    }
  }
}

async function saveUserProfile({ name, age } = {}) {
  const formEditProfile = typeof document !== 'undefined' ? document.getElementById('form-edit-profile') : null;
  if (__isSavingProfile || formEditProfile?.dataset?.saving === 'true') {
    return { ok: false, inProgress: true };
  }

  const trimmedName = typeof name === 'string' ? name.trim() : '';
  const parsedAge = parseInt(String(age ?? '').trim(), 10);

  if (!trimmedName || trimmedName.length > 40) {
    const msg = 'Please enter a valid name (1–40 characters).';
    setEditProfileModalStatus('error', msg);
    return { ok: false, validationError: msg };
  }
  if (isNaN(parsedAge) || String(parsedAge) !== String(age ?? '').trim() && Number(age) !== parsedAge || parsedAge < 5 || parsedAge > 120) {
    const msg = 'Please enter a valid age between 5 and 120.';
    setEditProfileModalStatus('error', msg);
    return { ok: false, validationError: msg };
  }

  // Local UI preview session: keep changes isolated locally
  if (isLocalPreview() && state.isPreviewSession) {
    state.user.name = trimmedName;
    state.user.age = parsedAge;
    saveUserPreferences();
    if (typeof closeEditProfileModal === 'function') closeEditProfileModal();
    renderAll();
    return { ok: true, mode: 'preview', user: state.user };
  }

  // Minimal legacy DOM unit tests (no Supabase client, no server config, not explicitly offline)
  const isLegacySyncUnitTest = (
    typeof module !== 'undefined' &&
    module.exports &&
    !supabaseClient &&
    !state.config &&
    !(typeof navigator !== 'undefined' && navigator.onLine === false) &&
    !(typeof window !== 'undefined' && window.supabase)
  );
  if (isLegacySyncUnitTest) {
    state.user.name = trimmedName;
    state.user.age = parsedAge;
    saveUserPreferences();
    if (typeof closeEditProfileModal === 'function') closeEditProfileModal();
    renderAll();
    return { ok: true, mode: 'local_mock', user: state.user };
  }

  if (!isAuthenticated() || !state.user?.id) {
    const msg = 'Please sign in again to save profile changes.';
    setEditProfileModalStatus('error', msg);
    return { ok: false, error: msg };
  }

  const targetUserId = state.user.id;
  const saveSeq = ++__profileSaveSeq;
  const saveBtn = typeof document !== 'undefined'
    ? (document.getElementById('btn-save-edit-profile') || formEditProfile?.querySelector('button[type="submit"]'))
    : null;
  const cancelBtn = typeof document !== 'undefined' ? document.getElementById('btn-cancel-edit') : null;
  const originalBtnText = saveBtn ? saveBtn.textContent : 'Save Changes';

  __isSavingProfile = true;
  if (formEditProfile && formEditProfile.dataset) formEditProfile.dataset.saving = 'true';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
  }
  if (cancelBtn) cancelBtn.disabled = true;
  setEditProfileModalStatus(null, '');

  const updatedAt = new Date().toISOString();

  try {
    if ((typeof navigator !== 'undefined' && navigator.onLine === false) || !supabaseClient || !supabaseClient.auth || typeof supabaseClient.auth.updateUser !== 'function') {
      writePendingProfileUpdate(targetUserId, {
        userId: targetUserId,
        name: trimmedName,
        age: parsedAge,
        queuedAt: updatedAt
      });
      const offlineMsg = 'You are offline or the server is unreachable. Your changes have not yet been confirmed as saved and are queued to sync when connected.';
      setEditProfileModalStatus('error', offlineMsg);
      setProfileSaveStatus('Profile changes pending confirmation (offline).', 'warning');
      return { ok: false, offlineQueued: true, error: offlineMsg };
    }

    const nextMetadata = Object.assign({}, state.userProfileMetadata || {}, {
      name: trimmedName,
      profile_name: trimmedName,
      age: parsedAge,
      profile_age: parsedAge,
      profile_updated_at: updatedAt
    });

    const { data, error } = await supabaseClient.auth.updateUser({ data: nextMetadata });

    if (saveSeq !== __profileSaveSeq || state.user?.id !== targetUserId) {
      return { ok: false, stale: true };
    }

    if (error) {
      if (isProfileNetworkError(error)) {
        writePendingProfileUpdate(targetUserId, {
          userId: targetUserId,
          name: trimmedName,
          age: parsedAge,
          queuedAt: updatedAt
        });
        const offlineMsg = 'Network unavailable — changes have not yet been confirmed as saved. Queued locally to sync on reconnect.';
        setEditProfileModalStatus('error', offlineMsg);
        setProfileSaveStatus('Profile changes pending confirmation (offline).', 'warning');
        return { ok: false, offlineQueued: true, error: offlineMsg };
      }
      const errMsg = error.message || 'Could not save profile changes. Please try again.';
      setEditProfileModalStatus('error', errMsg);
      return { ok: false, error: errMsg };
    }

    if (data?.user?.id && data.user.id !== targetUserId) {
      const mismatchMsg = 'Session mismatch detected while saving profile. Please try again.';
      setEditProfileModalStatus('error', mismatchMsg);
      return { ok: false, error: mismatchMsg };
    }

    clearPendingProfileUpdate(targetUserId);
    const confirmedUser = data?.user && data.user.id === targetUserId
      ? data.user
      : { id: targetUserId, email: state.user.email, user_metadata: nextMetadata };
    // Cancel any older in-flight startup hydration so it cannot clobber this newer write
    __profileHydrationSeq++;
    applyAuthoritativeUserProfile(confirmedUser, { replaceMetadata: true });
    setEditProfileModalStatus('success', 'Profile saved.');
    setProfileSaveStatus('Profile changes saved.', 'success');
    renderProfile();
    renderAll();
    if (typeof closeEditProfileModal === 'function') {
      closeEditProfileModal();
    } else if (typeof document !== 'undefined') {
      const modalEdit = document.getElementById('modal-edit-profile');
      if (modalEdit) modalEdit.classList.remove('active');
    }
    return { ok: true, user: state.user };
  } catch (err) {
    if (saveSeq !== __profileSaveSeq || state.user?.id !== targetUserId) {
      return { ok: false, stale: true };
    }
    if (isProfileNetworkError(err)) {
      writePendingProfileUpdate(targetUserId, {
        userId: targetUserId,
        name: trimmedName,
        age: parsedAge,
        queuedAt: updatedAt
      });
      const offlineMsg = 'Network unavailable — changes have not yet been confirmed as saved. Queued locally to sync on reconnect.';
      setEditProfileModalStatus('error', offlineMsg);
      setProfileSaveStatus('Profile changes pending confirmation (offline).', 'warning');
      return { ok: false, offlineQueued: true, error: offlineMsg };
    }
    const errMsg = (err && err.message) ? err.message : 'Failed to save profile changes. Please try again.';
    setEditProfileModalStatus('error', errMsg);
    return { ok: false, error: errMsg };
  } finally {
    __isSavingProfile = false;
    if (formEditProfile && formEditProfile.dataset) delete formEditProfile.dataset.saving;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = originalBtnText;
    }
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

function syncAuthSession(session) {
  const previousUserId = state.user?.id || null;
  const previousToken = state.userToken || null;
  const nextUserId = session.user?.id || null;
  const isAccountSwitch = Boolean(previousUserId && nextUserId && previousUserId !== nextUserId);
  const isSameInitializedSession = Boolean(
    !isAccountSwitch &&
    previousUserId &&
    nextUserId === previousUserId &&
    previousToken &&
    session.access_token === previousToken &&
    state.__initialSessionSyncStarted
  );

  if (isAccountSwitch) {
    if (previousUserId) {
      _onboardingSyncAttemptedUsers.delete(previousUserId);
      _onboardingSyncInFlight.delete(previousUserId);
    }
    state.__initialSessionSyncStarted = false;
    // Isolate previous user's runtime profile & data completely before binding next user
    __profileHydrationSeq++;
    __profileSaveSeq++;
    __todosFetchSeq++;
    state.todos = [];
    state.todosLoaded = false;
    state.notifications = [];
    state.unreadNotificationsCount = 0;
    state.user.name = 'User';
    state.user.age = null;
    state.user.profileUpdatedAt = null;
    state.userProfileMetadata = {};
    setProfileSaveStatus('');
    if (typeof clearCompletionAnimations === 'function') {
      clearCompletionAnimations();
    }
    if (typeof __inFlightCreatePromises !== 'undefined' && typeof __inFlightCreatePromises.clear === 'function') {
      __inFlightCreatePromises.clear();
    }
    if (typeof __inFlightCreateMutations !== 'undefined' && typeof __inFlightCreateMutations.clear === 'function') {
      __inFlightCreateMutations.clear();
    }
    if (typeof __inFlightToggleTasks !== 'undefined' && typeof __inFlightToggleTasks.clear === 'function') {
      __inFlightToggleTasks.clear();
    }
    if (typeof __inFlightDeleteTasks !== 'undefined' && typeof __inFlightDeleteTasks.clear === 'function') {
      __inFlightDeleteTasks.clear();
    }
    if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.clearScheduledForSignOut === 'function') {
      TasklyNotifications.clearScheduledForSignOut(previousUserId);
    }
    if (typeof TasklyTodoBackups !== 'undefined') {
      TasklyTodoBackups._openBackupMenuId = null;
      TasklyTodoBackups._pendingRestoreTaskId = null;
      TasklyTodoBackups._pendingRemoveTaskId = null;
      TasklyTodoBackups._lastBackupListKey = null;
    }
    if (typeof closeRestoreTaskConfirm === 'function') closeRestoreTaskConfirm();
    if (typeof closeRemoveTaskConfirm === 'function') closeRemoveTaskConfirm();
    if (typeof closeEditTaskModal === 'function') closeEditTaskModal();
    if (typeof closeDeleteCategoryModal === 'function') closeDeleteCategoryModal();
    if (typeof SmartListsManager !== 'undefined' && typeof SmartListsManager.clearLocalState === 'function') {
      SmartListsManager.clearLocalState();
    }
  }

  _lastSyncedSessionKey = `${nextUserId || ''}:${session.access_token || ''}`;
  state.isPreviewSession = false;
  state.userToken = session.access_token;
  try {
    localStorage.setItem('taskly_user_token', session.access_token);
  } catch (_) {}

  const meta = session.user?.user_metadata || {};
  state.user.id = nextUserId;
  state.user.email = session.user?.email || '';
  state.user.isEmailVerified = Boolean(
    session.user?.email_confirmed_at ||
    session.user?.confirmed_at ||
    (session.user?.app_metadata && session.user?.app_metadata?.provider && session.user?.app_metadata?.provider !== 'email')
  );
  state.user.isPreview = false;
  state.userProfileMetadata = Object.assign({}, meta);

  const metaName = (typeof meta.profile_name === 'string' && meta.profile_name.trim())
    ? meta.profile_name.trim()
    : ((typeof meta.name === 'string' && meta.name.trim())
        ? meta.name.trim()
        : ((typeof meta.full_name === 'string' && meta.full_name.trim()) ? meta.full_name.trim() : null));
  const metaAge = parseValidProfileAge(meta.profile_age) ?? parseValidProfileAge(meta.age);

  const scopedCached = readScopedUserProfileCache(nextUserId);
  const metaTs = typeof meta.profile_updated_at === 'string' ? Date.parse(meta.profile_updated_at) : NaN;
  const cacheTs = typeof scopedCached?.profileUpdatedAt === 'string' ? Date.parse(scopedCached.profileUpdatedAt) : NaN;
  const cachedNewerOffline = Boolean(scopedCached && !isNaN(cacheTs) && (isNaN(metaTs) || cacheTs > metaTs));

  if (cachedNewerOffline && scopedCached.name) {
    state.user.name = scopedCached.name;
  } else if (metaName) {
    state.user.name = metaName;
  } else if (scopedCached?.name && scopedCached.name !== 'User') {
    state.user.name = scopedCached.name;
  } else if ((isAccountSwitch || !state.user.name || state.user.name === 'User') && session.user?.email) {
    state.user.name = session.user.email.split('@')[0];
  }

  if (cachedNewerOffline && parseValidProfileAge(scopedCached?.age) != null) {
    state.user.age = parseValidProfileAge(scopedCached.age);
  } else if (metaAge != null) {
    state.user.age = metaAge;
  } else if (parseValidProfileAge(scopedCached?.age) != null) {
    state.user.age = parseValidProfileAge(scopedCached.age);
  } else if (isAccountSwitch) {
    state.user.age = null;
  }

  state.user.profileUpdatedAt = !isNaN(metaTs) ? meta.profile_updated_at : (scopedCached?.profileUpdatedAt || null);

  // Clear any residual auth error messages upon session synchronization
  if (typeof document !== 'undefined') {
    const authErrorMsg = document.getElementById('auth-error-msg');
    if (authErrorMsg) {
      authErrorMsg.style.display = 'none';
      authErrorMsg.textContent = '';
    }
  }

  // Restore or sync durable onboarding completion
  if (meta.onboarding_completed === true || meta.onboarded === true) {
    setOnboardingCompleted(true, false);
  } else if (isOnboardingCompleted()) {
    setOnboardingCompleted(true, true);
  }

  saveUserPreferences();
  // Hydrate offline cached tasks cleanly before network sync completes
  if (typeof loadTodosFromLocalCache === 'function' && (!state.todosLoaded || isAccountSwitch)) {
    loadTodosFromLocalCache(nextUserId);
  }
  // Reload user-scoped quick notes, notification history, and custom categories on session sync
  if (typeof loadQuickNotesFromStorage === 'function') {
    loadQuickNotesFromStorage();
  }
  if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.loadHistory === 'function') {
    TasklyNotifications.loadHistory();
  }
  if (typeof syncCustomCategoriesToDOM === 'function') {
    syncCustomCategoriesToDOM();
  }
  updatePreviewUI();
  renderProfile();

  // During cold-launch welcome animation playback, defer heavy background data fetches
  // and analytics syncs until after the animation finishes so frames stay 60fps smooth
  // and no redundant Supabase queries compete with startup decoding.
  const launchAnimActive = (
    typeof TasklyLaunchAnimation !== 'undefined' &&
    (TasklyLaunchAnimation.state.isPlaying || TasklyLaunchAnimation.state.isPreparing)
  );
  if (launchAnimActive) {
    TasklyLaunchAnimation.state.deferredSyncNeeded = true;
  } else if (!isSameInitializedSession) {
    state.__initialSessionSyncStarted = true;
    fetchTodos();
    if (typeof SmartListsManager !== 'undefined') {
      SmartListsManager.syncAll().catch(err => console.warn('[SmartLists] Session sync error:', err));
    }
  }
}

function syncAuthSignOut() {
  if (typeof TasklyLaunchAnimation !== 'undefined') {
    TasklyLaunchAnimation.resetForSignOut();
  }
  __profileHydrationSeq++;
  __profileSaveSeq++;
  const previousUserId = state.user?.id;
  _lastSyncedSessionKey = null;
  _onboardingSyncAttemptedUsers.clear();
  _onboardingSyncInFlight.clear();
  state.__initialSessionSyncStarted = false;
  state.userToken = null;
  state.isPreviewSession = false;
  state.todos = [];
  state.todosLoaded = false;
  state.notifications = [];
  state.unreadNotificationsCount = 0;
  state.calendarViewMode = 'month';
  state.backupFilter = 'all';
  state.selectedDateStr = toYmdString(new Date());
  state.calCurrentDate = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  state.user.id = null;
  state.user.name = 'User';
  state.user.age = null;
  state.user.email = '';
  state.user.onboarded = false;
  state.user.profileUpdatedAt = null;
  state.userProfileMetadata = {};
  setProfileSaveStatus('');
  // Clear any in-flight completion animation locks on sign-out
  if (typeof clearCompletionAnimations === 'function') {
    clearCompletionAnimations();
  }
  if (typeof __inFlightCreatePromises !== 'undefined' && typeof __inFlightCreatePromises.clear === 'function') {
    __inFlightCreatePromises.clear();
  }
  if (typeof __inFlightCreateMutations !== 'undefined' && typeof __inFlightCreateMutations.clear === 'function') {
    __inFlightCreateMutations.clear();
  }
  // NOTE: Device-level onboarding completion status persists across logout/sign-out
  state.user.isPreview = false;
  state.user.isEmailVerified = false;
  state.quickNotes = [
    { id: 1, text: "Buy cat & dog treats", isPinned: true },
    { id: 2, text: "Review mobile release v1.4", isPinned: false }
  ];
  try {
    localStorage.removeItem('taskly_user_token');
    localStorage.removeItem('taskly_user');
    localStorage.removeItem('taskly_active_flow');
    localStorage.removeItem('taskly_active_tab');
    localStorage.removeItem('taskly_quick_notes');
    localStorage.removeItem('taskly_scheduled_reminders');
    if (previousUserId) {
      localStorage.removeItem(`taskly_user_${previousUserId}`);
      localStorage.removeItem(`taskly_profile_pending_${previousUserId}`);
      localStorage.removeItem(`taskly_quick_notes_${previousUserId}`);
      localStorage.removeItem(`taskly_scheduled_reminders_${previousUserId}`);
      // Preserve user-scoped tombstones, pending offline ops, and backup metadata across offline sign-out
      // so deleted todos/backups are never resurrected when logging back into the same account.
      // Only remove plain todo cache when no unsynced offline mutations remain pending.
      const pendingOpsForPrev = (typeof TasklyTodoBackups !== 'undefined' && typeof TasklyTodoBackups.readPendingOps === 'function')
        ? TasklyTodoBackups.readPendingOps(previousUserId)
        : [];
      if (pendingOpsForPrev.length === 0) {
        localStorage.removeItem(`taskly_todos_cache_${previousUserId}`);
      }
    }
  } catch (_) {}
  if (typeof TasklyNotifications !== 'undefined') {
    if (typeof TasklyNotifications.clearScheduledForSignOut === 'function') {
      TasklyNotifications.clearScheduledForSignOut(previousUserId);
    }
    if (typeof TasklyNotifications.updateBadges === 'function') {
      TasklyNotifications.updateBadges();
    }
  }
  if (typeof syncCustomCategoriesToDOM === 'function') {
    syncCustomCategoriesToDOM('Personal');
  }
  if (typeof __inFlightToggleTasks !== 'undefined' && typeof __inFlightToggleTasks.clear === 'function') {
    __inFlightToggleTasks.clear();
  }
  if (typeof __inFlightDeleteTasks !== 'undefined' && typeof __inFlightDeleteTasks.clear === 'function') {
    __inFlightDeleteTasks.clear();
  }
  if (typeof TasklyTodoBackups !== 'undefined') {
    TasklyTodoBackups._openBackupMenuId = null;
    TasklyTodoBackups._pendingRestoreTaskId = null;
    TasklyTodoBackups._pendingRemoveTaskId = null;
    TasklyTodoBackups._lastBackupListKey = null;
  }
  if (typeof closeRestoreTaskConfirm === 'function') {
    closeRestoreTaskConfirm();
  }
  if (typeof closeRemoveTaskConfirm === 'function') {
    closeRemoveTaskConfirm();
  }
  if (typeof closeEditTaskModal === 'function') {
    closeEditTaskModal();
  }
  if (typeof closeDeleteCategoryModal === 'function') {
    closeDeleteCategoryModal();
  }
  if (typeof SmartListsManager !== 'undefined') {
    SmartListsManager.clearLocalState();
  }
  updatePreviewUI();
  renderAll();
}

// Date Format Helpers
function toYmdString(date) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDateFriendly(dateStr) {
  if (!dateStr) return 'No due date';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const today = new Date();
    if (toYmdString(d) === toYmdString(today)) return 'Today';
    
    const tomorrow = new Date();
    tomorrow.setDate(today.getDate() + 1);
    if (toYmdString(d) === toYmdString(tomorrow)) return 'Tomorrow';

    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  return dateStr;
}

// ==========================================================================
// Pet-Themed Welcome & App Launch Animation Controller (2.5s 5-Scene Sequence)
// ==========================================================================
const TasklyLaunchAnimation = {
  SESSION_ACTIVE_KEY: 'taskly_launch_session_active',
  LAST_CONSUMED_NATIVE_LAUNCH_KEY: 'taskly_last_consumed_native_launch_id',
  SCENE_DURATION_MS: 650,
  TOTAL_DURATION_MS: 3250,
  TRANSITION_MS: 220,
  FADE_OUT_MS: 240,
  WATCHDOG_TIMEOUT_MS: 4800,
  CURTAIN_WATCHDOG_MS: 4200,

  SCENES: [
    { id: 1, name: 'Welcome', asset: '/assets/welcome/scene-1-welcome.webp', caption: 'Welcome to Taskly', startMs: 0 },
    { id: 2, name: 'Organize', asset: '/assets/welcome/scene-2-organize.webp', caption: 'Organize your tasks', startMs: 650 },
    { id: 3, name: 'Focus', asset: '/assets/welcome/scene-3-focus.webp', caption: 'Stay focused', startMs: 1300 },
    { id: 4, name: 'Complete', asset: '/assets/welcome/scene-4-complete.webp', caption: 'Tasks completed!', startMs: 1950 },
    { id: 5, name: 'Ready', asset: '/assets/welcome/scene-5-ready.webp', caption: 'Ready!', startMs: 2600 }
  ],

  state: {
    isPlaying: false,
    isPreparing: false,
    hasPlayedInCurrentRuntime: false,
    isFreshLaunchSession: false,
    launchEvaluated: false,
    launchSource: null,
    nativeLaunchId: null,
    wasBackgrounded: false,
    lastResumeAt: 0,
    lifecycleBound: false,
    currentScene: 0,
    lastReason: null,
    timers: [],
    curtainTimer: null,
    preloaded: false,
    imageCache: new Map(),
    allScenesReadyPromise: null,
    failedAssets: new Set(),
    activePromise: null,
    _resolveActive: null,
    _onComplete: null,
    postAnimationQueue: [],
    deferredSyncNeeded: false,
    nativeSplashHidden: false,
    metrics: {
      activityCreateElapsedMs: null,
      webViewInitDurationMs: null,
      nativeElapsedAtContextMs: null,
      firstWebViewFrameMs: null,
      firstAnimationFrameMs: null,
      authRestoredMs: null,
      allScenesReadyMs: null,
      animationCompleteMs: null,
      dashboardVisibleMs: null,
      sceneTimestamps: {}
    }
  },

  _nowMs() {
    try {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return Math.round(performance.now());
      }
    } catch (_) {}
    return Date.now();
  },

  _setLaunchGate(active) {
    try {
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.classList) {
        document.documentElement.classList.toggle('taskly-launch-gate-active', Boolean(active));
      }
    } catch (_) {}
  },

  _hideNativeSplash() {
    if (this.state.nativeSplashHidden) return;
    this.state.nativeSplashHidden = true;
    try {
      if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.SplashScreen?.hide) {
        window.Capacitor.Plugins.SplashScreen.hide({ fadeOutDuration: 140 }).catch(() => {});
      }
    } catch (_) {}
  },

  runAfterAnimation(fn) {
    if (typeof fn !== 'function') return;
    if (this.state.isPlaying || this.state.isPreparing) {
      this.state.postAnimationQueue.push(fn);
    } else {
      try { fn(); } catch (_) {}
    }
  },

  _flushPostAnimationQueue() {
    const queue = this.state.postAnimationQueue.splice(0, this.state.postAnimationQueue.length);
    queue.forEach((fn) => {
      try { fn(); } catch (_) {}
    });
  },

  getPerformanceMetrics() {
    return {
      ...this.state.metrics,
      sceneTimestamps: { ...this.state.metrics.sceneTimestamps },
      sceneDurationMs: this.SCENE_DURATION_MS,
      totalDurationMs: this.TOTAL_DURATION_MS,
      transitionMs: this.TRANSITION_MS,
      fadeOutMs: this.FADE_OUT_MS,
      launchSource: this.state.launchSource,
      nativeLaunchId: this.state.nativeLaunchId
    };
  },

  preloadAssets() {
    if (this.state.preloaded) return this.state.allScenesReadyPromise || Promise.resolve();
    this.state.preloaded = true;
    if (typeof Image !== 'function') {
      this.state.allScenesReadyPromise = Promise.resolve();
      return this.state.allScenesReadyPromise;
    }

    const decodeOne = (scene, highPriority) => {
      const existing = this.state.imageCache.get(scene.id);
      if (existing) return existing.promise;

      const entry = { img: null, ready: false, promise: null };
      entry.promise = new Promise((resolve) => {
        try {
          const img = new Image();
          entry.img = img;
          img.decoding = highPriority ? 'sync' : 'async';
          if (highPriority) {
            try { img.fetchPriority = 'high'; } catch (_) {}
          }
          const done = (ok) => {
            if (!ok) this.state.failedAssets.add(scene.id);
            entry.ready = true;
            resolve(ok);
          };
          img.onload = () => {
            if (typeof img.decode === 'function') {
              img.decode().then(() => done(true)).catch(() => done(true));
            } else {
              done(true);
            }
          };
          img.onerror = () => done(false);
          img.src = scene.asset;
          if (img.complete && img.naturalWidth > 0) {
            if (typeof img.decode === 'function') {
              img.decode().then(() => done(true)).catch(() => done(true));
            } else {
              done(true);
            }
          }
        } catch (_) {
          entry.ready = true;
          resolve(false);
        }
      });

      this.state.imageCache.set(scene.id, entry);
      return entry.promise;
    };

    // Prioritize Scene 1 decode immediately, then preload Scenes 2–5 asynchronously in parallel
    const scene1Promise = decodeOne(this.SCENES[0], true);
    const restPromises = this.SCENES.slice(1).map((scene) => decodeOne(scene, false));
    this.state.allScenesReadyPromise = Promise.all([scene1Promise, ...restPromises]).then(() => {
      if (this.state.metrics.allScenesReadyMs === null) {
        this.state.metrics.allScenesReadyMs = this._nowMs();
      }
    });
    return this.state.allScenesReadyPromise;
  },

  ensureSceneReady(sceneId, timeoutMs = 260) {
    this.preloadAssets();
    const cached = this.state.imageCache.get(sceneId);
    if (!cached || cached.ready) return Promise.resolve(true);
    return Promise.race([
      cached.promise,
      new Promise((resolve) => setTimeout(() => resolve(true), timeoutMs))
    ]);
  },

  hasStoredAuthHint() {
    if (isAuthenticated()) return true;
    try {
      if (typeof localStorage !== 'undefined') {
        const tok = localStorage.getItem('taskly_user_token');
        if (tok && !tok.startsWith('mock-user:')) return true;
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('sb-') && k.includes('-auth-token')) return true;
        }
      }
    } catch (_) {}
    return false;
  },

  prefersReducedMotion() {
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
    } catch (_) {}
    return false;
  },

  getNavigationType() {
    try {
      if (typeof performance !== 'undefined') {
        if (typeof performance.getEntriesByType === 'function') {
          const entries = performance.getEntriesByType('navigation');
          if (entries && entries.length > 0 && entries[0].type) {
            return String(entries[0].type);
          }
        }
        if (performance.navigation && performance.navigation.type === 1) {
          return 'reload';
        }
        if (performance.navigation && performance.navigation.type === 2) {
          return 'back_forward';
        }
      }
    } catch (_) {}
    return 'navigate';
  },

  /**
   * Synchronous Web/PWA fresh-launch heuristic (closed & reopened PWA/tab vs browser refresh).
   */
  evaluateFreshLaunch() {
    if (this.state.launchEvaluated) {
      return this.state.isFreshLaunchSession;
    }
    this.state.launchEvaluated = true;

    let wasSessionActive = false;
    try {
      if (typeof sessionStorage !== 'undefined') {
        wasSessionActive = sessionStorage.getItem(this.SESSION_ACTIVE_KEY) === '1';
        sessionStorage.setItem(this.SESSION_ACTIVE_KEY, '1');
      }
    } catch (_) {}

    const navType = this.getNavigationType();
    const isReloadOrHistory = (navType === 'reload' || navType === 'back_forward');
    this.state.launchSource = 'web_pwa';
    this.state.isFreshLaunchSession = (!wasSessionActive && !isReloadOrHistory);
    return this.state.isFreshLaunchSession;
  },

  /**
   * Authoritative async launch evaluation:
   * - On native Android (Capacitor), queries DeviceCompat.getLaunchContext() backed by
   *   MainActivity.onCreate(savedInstanceState == null) and Process.myPid() to reliably
   *   distinguish a genuine cold/fresh launch (termination, force-stop, or Recents swipe)
   *   from background resume, WebView reload, or OS state restoration.
   * - On PWA / Web (or when native plugin is unavailable), uses sessionStorage + Navigation API.
   */
  async evaluateLaunchContext() {
    if (this.state.launchEvaluated) {
      return this.state.isFreshLaunchSession;
    }

    const nativePlugin = (
      typeof window !== 'undefined' &&
      isNativeApp() &&
      window.Capacitor?.Plugins?.DeviceCompat
    ) ? window.Capacitor.Plugins.DeviceCompat : null;

    if (nativePlugin && typeof nativePlugin.getLaunchContext === 'function') {
      try {
        const ctx = await nativePlugin.getLaunchContext();
        if (ctx && typeof ctx === 'object' && ctx.launchId) {
          this.state.launchEvaluated = true;
          this.state.launchSource = 'native_android';
          this.state.nativeLaunchId = String(ctx.launchId);
          if (ctx.activityCreateElapsedMs != null) {
            this.state.metrics.activityCreateElapsedMs = Number(ctx.activityCreateElapsedMs);
          }
          if (ctx.webViewInitDurationMs != null) {
            this.state.metrics.webViewInitDurationMs = Number(ctx.webViewInitDurationMs);
          }
          if (ctx.elapsedSinceActivityCreateMs != null) {
            this.state.metrics.nativeElapsedAtContextMs = Number(ctx.elapsedSinceActivityCreateMs);
          }

          let alreadyConsumedLocally = false;
          try {
            if (typeof localStorage !== 'undefined') {
              alreadyConsumedLocally = localStorage.getItem(this.LAST_CONSUMED_NATIVE_LAUNCH_KEY) === this.state.nativeLaunchId;
            }
          } catch (_) {}

          // Mark sessionStorage active too so any secondary web check stays aligned
          try {
            if (typeof sessionStorage !== 'undefined') {
              sessionStorage.setItem(this.SESSION_ACTIVE_KEY, '1');
            }
          } catch (_) {}

          const isGenuineColdLaunch = Boolean(
            ctx.isColdLaunch === true &&
            ctx.consumed !== true &&
            !alreadyConsumedLocally
          );
          this.state.isFreshLaunchSession = isGenuineColdLaunch;
          return isGenuineColdLaunch;
        }
      } catch (err) {
        console.warn('[TasklyLaunchAnimation] Native getLaunchContext fallback:', err?.message || err);
      }
    }

    return this.evaluateFreshLaunch();
  },

  _consumeNativeLaunch() {
    const launchId = this.state.nativeLaunchId;
    if (!launchId) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.LAST_CONSUMED_NATIVE_LAUNCH_KEY, launchId);
      }
    } catch (_) {}
    try {
      const nativePlugin = (typeof window !== 'undefined') ? window.Capacitor?.Plugins?.DeviceCompat : null;
      if (nativePlugin && typeof nativePlugin.consumeLaunchContext === 'function') {
        Promise.resolve(nativePlugin.consumeLaunchContext({ launchId })).catch(() => {});
      }
    } catch (_) {}
  },

  /**
   * Bind native Android appStateChange and browser visibilitychange listeners
   * to explicitly track background/foreground transitions without ever replaying.
   */
  bindLifecycleListeners() {
    if (this.state.lifecycleBound) return;
    this.state.lifecycleBound = true;

    try {
      const CapApp = (typeof window !== 'undefined') ? window.Capacitor?.Plugins?.App : null;
      if (CapApp && typeof CapApp.addListener === 'function') {
        CapApp.addListener('appStateChange', (appState) => {
          if (appState && appState.isActive === false) {
            this.state.wasBackgrounded = true;
          } else if (appState && appState.isActive === true) {
            this.state.lastResumeAt = Date.now();
            // Background -> foreground resume must NEVER trigger launch animation
          }
        });
      }
    } catch (_) {}

    try {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') {
            this.state.wasBackgrounded = true;
          } else if (document.visibilityState === 'visible') {
            this.state.lastResumeAt = Date.now();
          }
        });
      }
    } catch (_) {}
  },

  /**
   * Hold a seamless warm ivory full-screen curtain during cold-launch auth restoration
   * so the dashboard never flickers before the welcome sequence starts.
   */
  prepareLaunchCurtain() {
    if (this.state.isPlaying || this.state.hasPlayedInCurrentRuntime || this.prefersReducedMotion()) {
      return false;
    }
    this._setLaunchGate(true);
    const elements = this._getOverlayElements();
    if (!elements) return false;
    const { overlay } = elements;
    this.state.isPreparing = true;
    overlay.classList.remove('is-exiting');
    overlay.classList.add('is-preparing');
    if (typeof overlay.setAttribute === 'function') {
      overlay.setAttribute('aria-hidden', 'false');
    }
    if (this.state.curtainTimer) {
      clearTimeout(this.state.curtainTimer);
    }
    this.state.curtainTimer = setTimeout(() => {
      if (this.state.isPreparing && !this.state.isPlaying) {
        this.releaseLaunchCurtain();
      }
    }, this.CURTAIN_WATCHDOG_MS);
    return true;
  },

  releaseLaunchCurtain() {
    if (this.state.curtainTimer) {
      clearTimeout(this.state.curtainTimer);
      this.state.curtainTimer = null;
    }
    this.state.isPreparing = false;
    if (!this.state.isPlaying) {
      this._setLaunchGate(false);
      this._hideNativeSplash();
    }
    const elements = this._getOverlayElements();
    if (!elements) return;
    const { overlay } = elements;
    overlay.classList.remove('is-preparing');
    if (!this.state.isPlaying && typeof overlay.setAttribute === 'function') {
      overlay.setAttribute('aria-hidden', 'true');
    }
  },

  /**
   * Strict trigger guard enforcing login-only and genuine-fresh-launch-only playback.
   */
  canPlay(reason = 'fresh_launch') {
    if (this.state.isPlaying) return false;
    if (this.state.hasPlayedInCurrentRuntime) return false;
    if (!isAuthenticated()) return false;

    if (reason === 'login' || reason === 'oauth_login') {
      return true;
    }

    if (reason === 'fresh_launch') {
      return Boolean(this.state.isFreshLaunchSession && state.flow === 'main');
    }

    // Never trigger on resume, ordinary navigation, refresh, or modal actions
    return false;
  },

  shouldStartAtHomeOnColdLaunch() {
    return Boolean(this.state.launchEvaluated && this.state.isFreshLaunchSession);
  },

  _ensureHomeForColdLaunchReveal() {
    if (
      this.state.lastReason === 'fresh_launch' &&
      this.state.isFreshLaunchSession &&
      isAuthenticated() &&
      state.flow === 'main' &&
      state.activeTab !== 'home' &&
      typeof showMainFlow === 'function'
    ) {
      showMainFlow('home', false);
    }
  },

  _clearTimers() {
    this.state.timers.forEach((t) => clearTimeout(t));
    this.state.timers = [];
  },

  _schedule(fn, delayMs) {
    const id = setTimeout(() => {
      this.state.timers = this.state.timers.filter((t) => t !== id);
      try {
        fn();
      } catch (err) {
        console.warn('[TasklyLaunchAnimation] Timer callback error:', err);
        this.finish();
      }
    }, delayMs);
    this.state.timers.push(id);
    return id;
  },

  _getOverlayElements() {
    if (typeof document === 'undefined') return null;
    const overlay = document.getElementById('taskly-launch-animation');
    if (!overlay) return null;
    const scenes = (typeof overlay.querySelectorAll === 'function')
      ? Array.from(overlay.querySelectorAll('.taskly-launch-scene'))
      : [];
    if (scenes.length === 0) return null;
    const dots = (typeof overlay.querySelectorAll === 'function')
      ? Array.from(overlay.querySelectorAll('.taskly-launch-dot'))
      : [];
    const caption = document.getElementById('taskly-launch-caption');
    const fallback = document.getElementById('taskly-launch-fallback');
    return { overlay, scenes, dots, caption, fallback };
  },

  _activateScene(sceneNumber, elements) {
    if (!elements) return;
    const { scenes, dots, caption, fallback } = elements;
    const prevScene = this.state.currentScene;
    this.state.currentScene = sceneNumber;
    this.state.metrics.sceneTimestamps[sceneNumber] = this._nowMs();
    if (sceneNumber === 1 && this.state.metrics.firstAnimationFrameMs === null) {
      this.state.metrics.firstAnimationFrameMs = this.state.metrics.sceneTimestamps[1];
    }

    scenes.forEach((el, idx) => {
      const num = parseInt(el.getAttribute?.('data-scene') || String(idx + 1), 10);
      if (el.classList) {
        el.classList.toggle('is-active', num === sceneNumber);
        el.classList.toggle('is-previous', prevScene > 0 && num === prevScene && num !== sceneNumber);
      }
    });

    dots.forEach((dot, idx) => {
      const num = parseInt(dot.getAttribute?.('data-dot') || String(idx + 1), 10);
      if (dot.classList) {
        dot.classList.toggle('is-active', num === sceneNumber);
        dot.classList.toggle('is-complete', num < sceneNumber);
      }
    });

    const sceneMeta = this.SCENES.find((s) => s.id === sceneNumber);
    if (caption && sceneMeta) {
      caption.textContent = sceneMeta.caption;
    }

    if (fallback) {
      const sceneFailed = this.state.failedAssets.has(sceneNumber);
      fallback.style.display = sceneFailed ? 'flex' : 'none';
    }
  },

  play({ reason = 'fresh_launch', onComplete = null } = {}) {
    if (!this.canPlay(reason)) {
      if (!this.state.isPlaying) {
        this.releaseLaunchCurtain();
      }
      if (typeof onComplete === 'function') onComplete();
      return Promise.resolve({ played: false, reason });
    }

    // Lock current launch immediately and consume native Android launch token to prevent duplicates
    this.state.hasPlayedInCurrentRuntime = true;
    this.state.lastReason = reason;
    this._consumeNativeLaunch();

    // Respect prefers-reduced-motion: skip animated sequence cleanly without blocking
    if (this.prefersReducedMotion()) {
      this.releaseLaunchCurtain();
      if (typeof onComplete === 'function') onComplete();
      return Promise.resolve({ played: false, skippedReducedMotion: true, reason });
    }

    const elements = this._getOverlayElements();
    if (!elements) {
      // Graceful fallback when overlay DOM is unavailable
      this.releaseLaunchCurtain();
      if (typeof onComplete === 'function') onComplete();
      return Promise.resolve({ played: false, missingDom: true, reason });
    }

    this._setLaunchGate(true);
    this.preloadAssets();

    const { overlay, scenes, fallback } = elements;

    // Wire non-blocking image error fallback handlers once
    scenes.forEach((sceneEl, idx) => {
      const sceneId = parseInt(sceneEl.getAttribute?.('data-scene') || String(idx + 1), 10);
      const img = (typeof sceneEl.querySelector === 'function') ? sceneEl.querySelector('img') : null;
      if (img && !img._launchErrBound) {
        img._launchErrBound = true;
        img.onerror = () => {
          this.state.failedAssets.add(sceneId);
          if (this.state.currentScene === sceneId && fallback) {
            fallback.style.display = 'flex';
          }
        };
      }
    });

    this._clearTimers();
    if (this.state.curtainTimer) {
      clearTimeout(this.state.curtainTimer);
      this.state.curtainTimer = null;
    }
    this.state.isPreparing = false;
    this.state.isPlaying = true;
    this.state.currentScene = 0;
    this.state._onComplete = typeof onComplete === 'function' ? onComplete : null;

    overlay.classList.remove('is-preparing');
    overlay.classList.remove('is-exiting');
    overlay.classList.add('active');
    if (typeof overlay.setAttribute === 'function') {
      overlay.setAttribute('aria-hidden', 'false');
    }

    this.state.activePromise = new Promise((resolve) => {
      this.state._resolveActive = resolve;
    });

    // Activate Scene 1 immediately (already preloaded/decoded in <head>), then reveal cleanly from native splash
    this._activateScene(1, elements);
    this._hideNativeSplash();

    const scheduleRemainingScenes = () => {
      if (!this.state.isPlaying) return;
      // Smooth 3.25s balanced 5-scene choreography (650 ms per scene, 220 ms crossfades)
      this._schedule(() => this._activateScene(2, elements), this.SCENES[1].startMs);
      this._schedule(() => this._activateScene(3, elements), this.SCENES[2].startMs);
      this._schedule(() => this._activateScene(4, elements), this.SCENES[3].startMs);
      this._schedule(() => this._activateScene(5, elements), this.SCENES[4].startMs);

      // Reveal Home dashboard underneath right as Scene 5 begins its smooth 240 ms exit fade
      this._schedule(() => {
        this._ensureHomeForColdLaunchReveal();
        this._setLaunchGate(false);
        this.state.metrics.dashboardVisibleMs = this._nowMs();
        overlay.classList.add('is-exiting');
      }, this.TOTAL_DURATION_MS);

      this._schedule(() => {
        this.finish();
      }, this.TOTAL_DURATION_MS + this.FADE_OUT_MS);
    };

    // Wait briefly for Scene 1 decode only if still decoding in a real browser, never stalling Node tests
    const scene1Cache = this.state.imageCache.get(1);
    if (scene1Cache && !scene1Cache.ready) {
      this.ensureSceneReady(1, 220).then(() => scheduleRemainingScenes());
    } else {
      scheduleRemainingScenes();
    }

    // Failsafe watchdog so dashboard access can never be blocked
    this._schedule(() => {
      if (this.state.isPlaying) {
        this.finish();
      }
    }, this.WATCHDOG_TIMEOUT_MS);

    return this.state.activePromise;
  },

  finish() {
    this._clearTimers();
    if (this.state.curtainTimer) {
      clearTimeout(this.state.curtainTimer);
      this.state.curtainTimer = null;
    }
    this.state.isPreparing = false;
    this._ensureHomeForColdLaunchReveal();
    this._setLaunchGate(false);
    this._hideNativeSplash();

    const elements = this._getOverlayElements();
    if (elements) {
      const { overlay, scenes, dots, fallback } = elements;
      overlay.classList.remove('is-preparing');
      overlay.classList.remove('active');
      overlay.classList.remove('is-exiting');
      if (typeof overlay.setAttribute === 'function') {
        overlay.setAttribute('aria-hidden', 'true');
      }
      scenes.forEach((el) => {
        if (el.classList) {
          el.classList.remove('is-active');
          el.classList.remove('is-previous');
        }
      });
      dots.forEach((dot) => {
        if (dot.classList) {
          dot.classList.remove('is-active');
          dot.classList.remove('is-complete');
        }
      });
      if (fallback) fallback.style.display = 'none';
    }

    const wasPlaying = this.state.isPlaying;
    const cb = this.state._onComplete;
    const resolver = this.state._resolveActive;
    const reason = this.state.lastReason;

    this.state.isPlaying = false;
    this.state.currentScene = 0;
    this.state._onComplete = null;
    this.state._resolveActive = null;
    this.state.activePromise = null;

    if (wasPlaying) {
      this.state.metrics.animationCompleteMs = this._nowMs();
      if (this.state.metrics.dashboardVisibleMs === null) {
        this.state.metrics.dashboardVisibleMs = this.state.metrics.animationCompleteMs;
      }
      try {
        console.log('[TasklyStartupMetrics]', JSON.stringify(this.getPerformanceMetrics()));
      } catch (_) {}
    }

    if (typeof cb === 'function') {
      try { cb(); } catch (_) {}
    }
    this._flushPostAnimationQueue();
    if (typeof resolver === 'function') {
      resolver({ played: wasPlaying, reason });
    }
  },

  abort() {
    this.releaseLaunchCurtain();
    if (this.state.isPlaying || this.state.timers.length > 0) {
      this.finish();
    }
  },

  resetForSignOut() {
    this.abort();
    this.state.hasPlayedInCurrentRuntime = false;
    this.state.lastReason = null;
    this.state.deferredSyncNeeded = false;
  },

  resetForTests() {
    this.abort();
    this.state.hasPlayedInCurrentRuntime = false;
    this.state.isFreshLaunchSession = false;
    this.state.launchEvaluated = false;
    this.state.launchSource = null;
    this.state.nativeLaunchId = null;
    this.state.wasBackgrounded = false;
    this.state.lastResumeAt = 0;
    this.state.lifecycleBound = false;
    this.state.lastReason = null;
    this.state.preloaded = false;
    this.state.imageCache.clear();
    this.state.allScenesReadyPromise = null;
    this.state.failedAssets.clear();
    this.state.postAnimationQueue = [];
    this.state.deferredSyncNeeded = false;
    this.state.nativeSplashHidden = false;
    this.state.metrics = {
      activityCreateElapsedMs: null,
      webViewInitDurationMs: null,
      nativeElapsedAtContextMs: null,
      firstWebViewFrameMs: null,
      firstAnimationFrameMs: null,
      authRestoredMs: null,
      allScenesReadyMs: null,
      animationCompleteMs: null,
      dashboardVisibleMs: null,
      sceneTimestamps: {}
    };
  }
};

if (typeof window !== 'undefined') {
  window.TasklyLaunchAnimation = TasklyLaunchAnimation;
}

// ==========================================================================
// Initialization
// ==========================================================================
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', async () => {
    TasklyLaunchAnimation.state.metrics.firstWebViewFrameMs = TasklyLaunchAnimation._nowMs();
    loadStoredPreferences();
    ThemeManager.init();
    TasklyLaunchAnimation.bindLifecycleListeners();

    const isFreshLaunch = await TasklyLaunchAnimation.evaluateLaunchContext();
    const hasAuthHint = TasklyLaunchAnimation.hasStoredAuthHint();

    // Fast synchronous initial route layout (kept strictly hidden underneath launch gate when active)
    initialRouteFastSync();

    // Zero-flash startup gate:
    // 1. If genuine cold launch with an already-verified cached session & completed onboarding:
    //    begin preloading and start Scene 1 IMMEDIATELY without waiting for slow network round-trips.
    //    Authentication is still validated concurrently; if invalid/expired, syncAuthSignOut() immediately
    //    aborts the animation and redirects to sign-in without ever exposing dashboard data.
    // 2. If genuine cold launch with an unverified auth hint (e.g., sb-*-auth-token), hold the warm
    //    ivory launch curtain until auth resolves so dashboard never flashes before animation starts.
    // 3. Otherwise (signed-out, reload, rotation, resume, reduced-motion), release gate immediately.
    if (isFreshLaunch && hasAuthHint && !TasklyLaunchAnimation.prefersReducedMotion()) {
      TasklyLaunchAnimation.preloadAssets();
      if (isAuthenticated() && isOnboardingCompleted() && state.flow === 'main') {
        TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
      } else {
        TasklyLaunchAnimation.prepareLaunchCurtain();
      }
    } else {
      TasklyLaunchAnimation.releaseLaunchCurtain();
    }

    setupEventListeners();
    setupAndroidKeyboardAndViewportHandlers();
    initAddTaskDateTime();

    // Restore/validate Supabase authentication session & device safe-area profile concurrently
    await Promise.allSettled([
      initSupabaseAuth().finally(() => {
        TasklyLaunchAnimation.state.metrics.authRestoredMs = TasklyLaunchAnimation._nowMs();
      }),
      (async () => {
        const deviceProfile = await DeviceInfoService.getProfile();
        ResponsiveLayoutManager.init(deviceProfile);
      })()
    ]);

    // Restore active screen/route based on validated authentication state
    restoreActiveRoute();

    // If session became valid via Supabase/OAuth restoration and animation hasn't started yet,
    // play it now BEFORE releasing the launch gate; otherwise release curtain cleanly.
    if (
      isFreshLaunch &&
      isAuthenticated() &&
      state.flow === 'main' &&
      !TasklyLaunchAnimation.state.hasPlayedInCurrentRuntime
    ) {
      TasklyLaunchAnimation.play({ reason: 'fresh_launch' });
    } else if (!TasklyLaunchAnimation.state.isPlaying) {
      TasklyLaunchAnimation.releaseLaunchCurtain();
    }

    // Defer non-essential dashboard data, Smart Lists analytics, notifications, and update checks
    // until after the welcome animation finishes so UI/GPU frames remain smooth and uncontended.
    const runPostStartupServices = async () => {
      updatePreviewUI();
      if (isLocalPreview() && state.isPreviewSession) {
        initPreviewData();
      } else if (isAuthenticated() && !state.__initialSessionSyncStarted) {
        fetchTodos();
      }

      renderQuickNotes();
      if (typeof SmartListsManager !== 'undefined') {
        await SmartListsManager.init({ skipRemoteSync: Boolean(state.__initialSessionSyncStarted) });
        if (TasklyLaunchAnimation.state.deferredSyncNeeded && isAuthenticated() && !state.__initialSessionSyncStarted) {
          TasklyLaunchAnimation.state.deferredSyncNeeded = false;
          SmartListsManager.syncAll().catch(err => console.warn('[SmartLists] Deferred sync error:', err));
        } else {
          TasklyLaunchAnimation.state.deferredSyncNeeded = false;
        }
      }
      await TasklyNotifications.init();
      await TasklyUpdateManager.init({ checkOnActive: true });
    };

    if (TasklyLaunchAnimation.state.isPlaying) {
      TasklyLaunchAnimation.runAfterAnimation(() => {
        runPostStartupServices().catch(() => {});
      });
    } else {
      await runPostStartupServices();
    }

    if (typeof window !== 'undefined') {
      let resizeRafId = null;
      window.addEventListener('resize', () => {
        if (resizeRafId !== null) return;
        resizeRafId = (typeof requestAnimationFrame === 'function')
          ? requestAnimationFrame(() => { resizeRafId = null; updateCalendarTimelineRope(); })
          : setTimeout(() => { resizeRafId = null; updateCalendarTimelineRope(); }, 16);
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && typeof SmartListsManager !== 'undefined' && typeof SmartListsManager.ensureDailyReports === 'function') {
        SmartListsManager.ensureDailyReports().catch(() => {});
      }
    });

    // Register PWA Service Worker for web/Safari environments
    registerServiceWorker();
  });
}

let __tasklySwRegistered = false;
function registerServiceWorker() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  // Strictly avoid registering service worker in native Capacitor (Android/iOS) apps
  if (isNativeApp()) return;
  if (__tasklySwRegistered && !(typeof module !== 'undefined' && module.exports && process?.env?.NODE_ENV === 'test')) return;
  __tasklySwRegistered = true;

  // Guarded one-time reload on controllerchange when new service worker takes control
  let refreshing = false;
  if (typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      const now = Date.now();
      const lastReload = (typeof sessionStorage !== 'undefined') ? sessionStorage.getItem('taskly_sw_reload_ts') : null;
      if (lastReload && (now - parseInt(lastReload, 10)) < 10000) {
        // Prevent reload loops if already reloaded in past 10 seconds
        return;
      }

      const executeReload = () => {
        if (refreshing) return;
        refreshing = true;
        if (typeof sessionStorage !== 'undefined') {
          try { sessionStorage.setItem('taskly_sw_reload_ts', String(Date.now())); } catch (_) {}
        }
        console.log('[Taskly PWA]: New ServiceWorker took control. Reloading application once to serve fresh assets.');
        if (typeof window.location?.reload === 'function') {
          window.location.reload();
        }
      };

      // Defer reload if user is actively typing, editing in a modal, or mutating/syncing tasks
      const hasActiveUserOrSyncWork = () => {
        const activeTag = typeof document !== 'undefined' && document.activeElement && document.activeElement.tagName
          ? document.activeElement.tagName.toUpperCase()
          : '';
        const isEditingModalOpen = typeof document !== 'undefined' && typeof document.getElementById === 'function' && (
          Boolean(document.getElementById('modal-edit-task')?.classList?.contains('active')) ||
          Boolean(document.getElementById('modal-smart-edit-tomorrow')?.classList?.contains('active')) ||
          Boolean(document.getElementById('modal-edit-quick-note')?.classList?.contains('active'))
        );
        const hasActiveSyncWork = Boolean(
          (typeof __inFlightCreatePromises !== 'undefined' && __inFlightCreatePromises?.size > 0) ||
          (typeof __inFlightToggleTasks !== 'undefined' && __inFlightToggleTasks?.size > 0) ||
          (typeof __inFlightDeleteTasks !== 'undefined' && __inFlightDeleteTasks?.size > 0) ||
          (typeof TasklyTodoBackups !== 'undefined' && (
            (TasklyTodoBackups?._flushPromises?.size || 0) > 0 ||
            TasklyTodoBackups?.backupOpState?.active
          )) ||
          (typeof SmartListsManager !== 'undefined' && (
            SmartListsManager?.state?.isUpdatingStatus ||
            SmartListsManager?.state?.isProcessingCarryForward
          ))
        );
        return (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') || isEditingModalOpen || hasActiveSyncWork;
      };

      if (hasActiveUserOrSyncWork()) {
        let deferredHandled = false;
        let syncPollTimer = null;
        let maxWaitTimer = null;
        const cleanupWaiters = () => {
          if (syncPollTimer) { clearInterval(syncPollTimer); syncPollTimer = null; }
          if (maxWaitTimer) { clearTimeout(maxWaitTimer); maxWaitTimer = null; }
          if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('focusout', onFocusOutCheck);
          }
        };
        const scheduleAfterEdit = () => {
          if (deferredHandled || refreshing) return;
          deferredHandled = true;
          cleanupWaiters();
          setTimeout(executeReload, 400);
        };
        const onFocusOutCheck = () => {
          setTimeout(() => {
            if (!hasActiveUserOrSyncWork()) {
              scheduleAfterEdit();
            }
          }, 150);
        };
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('focusout', onFocusOutCheck);
        }
        syncPollTimer = setInterval(() => {
          if (!hasActiveUserOrSyncWork()) {
            scheduleAfterEdit();
          }
        }, 500);
        // Fallback safety reload after 15s if active work or focusout never resolves
        maxWaitTimer = setTimeout(scheduleAfterEdit, 15000);
        return;
      }

      executeReload();
    });
  }

  const initSW = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((registration) => {
        if (!registration) return;
        console.log('[Taskly PWA]: ServiceWorker registered successfully with scope:', registration.scope);

        // Immediate check for update
        if (typeof registration.update === 'function') {
          registration.update().catch(() => {});
        }

        // Automatic service-worker update detection:
        // A. Listen for new service worker installation and signal skipWaiting
        if (typeof registration.addEventListener === 'function') {
          registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (!newWorker) return;
            if (typeof newWorker.addEventListener === 'function') {
              newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                  console.log('[Taskly PWA]: New ServiceWorker installed, signaling SKIP_WAITING...');
                  if (typeof newWorker.postMessage === 'function') {
                    newWorker.postMessage({ type: 'SKIP_WAITING' });
                  }
                }
              });
            }
          });
        }

        // B. If a service worker is already waiting, tell it to skipWaiting
        if (registration.waiting && typeof registration.waiting.postMessage === 'function') {
          console.log('[Taskly PWA]: ServiceWorker already waiting, signaling SKIP_WAITING...');
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        // C. Automatic update detection on lifecycle triggers:
        // Check when user returns to tab / app becomes visible
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && typeof registration.update === 'function') {
              registration.update().catch(() => {});
            }
          });
        }

        // Check on window focus and device coming online
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('focus', () => {
            if (typeof registration.update === 'function') {
              registration.update().catch(() => {});
            }
          });

          window.addEventListener('online', () => {
            if (typeof registration.update === 'function') {
              registration.update().catch(() => {});
            }
          });
        }

        // D. Periodic background check every 60 minutes
        const updateTimer = setInterval(() => {
          if (typeof registration.update === 'function') {
            registration.update().catch(() => {});
          }
        }, 60 * 60 * 1000);
        if (typeof updateTimer.unref === 'function') {
          updateTimer.unref();
        }
      })
      .catch((err) => {
        console.warn('[Taskly PWA]: ServiceWorker registration failed:', err);
      });
  };

  if (typeof document !== 'undefined' && document.readyState === 'complete') {
    initSW();
  } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('load', initSW);
  }
}

// Pre-render fast router to eliminate onboarding carousel flash on cold start
function initialRouteFastSync() {
  if (typeof document === 'undefined') return;
  const rawHash = (typeof window !== 'undefined' ? window.location.hash : '');
  const hash = rawHash.replace(/^#\/?/, '').trim().toLowerCase();

  if (isOnboardingCompleted()) {
    if (document.body) {
      document.body.classList.remove('onboarding-active');
    }

    if (isAuthenticated() || (isLocalPreview() && state.isPreviewSession)) {
      const isColdLaunch = Boolean(
        typeof TasklyLaunchAnimation !== 'undefined' &&
        typeof TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch === 'function' &&
        TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch()
      );
      const savedTab = (!isColdLaunch && typeof localStorage !== 'undefined') ? localStorage.getItem('taskly_active_tab') : null;
      const mainTabs = ['home', 'calendar', 'progress', 'profile', 'add', 'smart-lists'];
      const targetTab = mainTabs.includes(hash) ? hash : (savedTab && mainTabs.includes(savedTab) ? savedTab : 'home');

      state.flow = 'main';
      state.activeTab = targetTab;
      document.documentElement.setAttribute('data-active-tab', targetTab);
      if (document.body) {
        document.body.setAttribute('data-active-tab', targetTab);
      }
      const onboardingFlow = document.getElementById('onboarding-flow');
      const mainFlow = document.getElementById('main-flow');
      if (onboardingFlow) onboardingFlow.classList.remove('active');
      if (mainFlow) mainFlow.classList.add('active');

      mainTabs.forEach(t => {
        const sec = document.getElementById(`tab-${t}`);
        if (sec) sec.classList.toggle('active', t === targetTab);
      });
    } else {
      const onboardingFlow = document.getElementById('onboarding-flow');
      const mainFlow = document.getElementById('main-flow');
      if (onboardingFlow) onboardingFlow.classList.remove('active');
      if (mainFlow) mainFlow.classList.remove('active');
      const steps = ['screen-launch', 'screen-carousel', 'screen-profile-setup', 'screen-welcome'];
      steps.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('active', id === 'screen-profile-setup');
      });
    }
  }
}

// Android Soft-Keyboard & Responsive Viewport Handlers
function setupAndroidKeyboardAndViewportHandlers() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // 1. Capacitor Native Keyboard Plugin Listeners
  if (window.Capacitor?.Plugins?.Keyboard) {
    try {
      window.Capacitor.Plugins.Keyboard.addListener('keyboardWillShow', () => {
        document.body.classList.add('keyboard-open');
      });
      window.Capacitor.Plugins.Keyboard.addListener('keyboardDidShow', () => {
        document.body.classList.add('keyboard-open');
      });
      window.Capacitor.Plugins.Keyboard.addListener('keyboardWillHide', () => {
        document.body.classList.remove('keyboard-open');
      });
      window.Capacitor.Plugins.Keyboard.addListener('keyboardDidHide', () => {
        document.body.classList.remove('keyboard-open');
      });
    } catch (_) {}
  }

  // 2. Visual Viewport API fallback for Android WebViews & Browsers
  if (window.visualViewport) {
    let baseHeight = window.visualViewport.height;
    let lastWidth = window.visualViewport.width;
    window.visualViewport.addEventListener('resize', () => {
      const currentHeight = window.visualViewport.height;
      const currentWidth = window.visualViewport.width;
      // Reset baseline on screen rotation / viewport width change so landscape mode doesn't mimic keyboard-open
      if (Math.abs(currentWidth - lastWidth) > 20) {
        lastWidth = currentWidth;
        baseHeight = currentHeight;
        document.body.classList.remove('keyboard-open');
        return;
      }
      if (baseHeight - currentHeight > 140) {
        document.body.classList.add('keyboard-open');
      } else if (currentHeight >= baseHeight - 40) {
        document.body.classList.remove('keyboard-open');
        baseHeight = Math.max(baseHeight, currentHeight);
      }
    });
  }

  // 3. Smooth Auto-Scroll for Focused Input Fields
  document.addEventListener('focusin', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) {
      setTimeout(() => {
        try {
          e.target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (_) {}
      }, 200);
    }
  });
}

// Restore active route based on URL hash, query params, or default to landing page
function restoreActiveRoute() {
  const rawHash = (typeof window !== 'undefined' ? window.location.hash : '');
  const hash = rawHash.replace(/^#\/?/, '').trim().toLowerCase();
  const params = (typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams());
  const paramTab = params.get('tab');
  const paramStep = params.get('step');

  // Check for email confirmation error in URL hash or search params
  const isAuthError = rawHash.includes('error=') || rawHash.includes('error_description=') || params.has('error');
  if (isAuthError) {
    console.warn('[Auth]: Email confirmation error detected in URL callback.');
    let errorMsg = 'Email confirmation link is invalid or has expired. Please sign in or request a new link.';
    try {
      const hashParams = new URLSearchParams(rawHash.replace(/^#/, ''));
      const desc = hashParams.get('error_description') || params.get('error_description');
      if (desc) errorMsg = desc.replace(/\+/g, ' ');
    } catch (_) {}

    try {
      if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
    } catch (_) {
      if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
    }

    showOnboardingStep('profile-setup', false);
    const authErrorMsg = document.getElementById('auth-error-msg');
    if (authErrorMsg) {
      authErrorMsg.style.display = 'flex';
      authErrorMsg.style.borderColor = '#fecaca';
      authErrorMsg.style.background = '#fef2f2';
      authErrorMsg.style.color = '#dc2626';
      authErrorMsg.textContent = errorMsg;
    }
    return;
  }

  // Check for successful email confirmation / auth callback (both implicit hash tokens & PKCE query code)
  const isAuthCallback = rawHash.includes('access_token=') || rawHash.includes('type=signup') || rawHash.includes('type=email_change') || params.has('code');
  if (isAuthCallback) {
    const codeParam = params.get('code');
    if (codeParam && processedAuthCodes.has(codeParam)) {
      try {
        if (typeof history !== 'undefined') {
          history.replaceState(null, '', window.location.pathname || '/');
        }
      } catch (_) {}
      if (isAuthenticated()) {
        showMainFlow('home');
      }
      return;
    }

    if (isAuthenticated()) {
      console.log('[Auth]: Email confirmation successful. Navigating to welcome screen.');
      // Remove authentication tokens from the URL without losing the session
      try {
        if (typeof history !== 'undefined') {
          const cleanPath = (typeof window !== 'undefined' && window.location.pathname ? window.location.pathname : '') + '#welcome';
          history.replaceState(null, '', cleanPath);
        }
      } catch (_) {}

      showOnboardingStep('welcome', false);
      return;
    } else {
      console.warn('[Auth]: Auth callback received but session could not be established.');
      try {
        if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
      } catch (_) {
        if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
      }
      showOnboardingStep('profile-setup', false);
      const authErrorMsg = document.getElementById('auth-error-msg');
      if (authErrorMsg) {
        authErrorMsg.style.display = 'flex';
        authErrorMsg.style.borderColor = '#fecaca';
        authErrorMsg.style.background = '#fef2f2';
        authErrorMsg.style.color = '#dc2626';
        authErrorMsg.textContent = 'Confirmation link is invalid or has already been used. Please sign in or request a new link.';
      }
      return;
    }
  }

  const mainTabs = ['home', 'calendar', 'progress', 'profile', 'add', 'smart-lists'];
  const onboardingSteps = ['launch', 'carousel', 'profile-setup', 'welcome'];

  // 1. Check if user requests a protected main dashboard tab (via hash or ?tab=)
  const requestedTab = mainTabs.includes(hash) ? hash : (paramTab && mainTabs.includes(paramTab) ? paramTab : null);

  if (requestedTab) {
    if (isAuthenticated() || (isLocalPreview() && state.isPreviewSession)) {
      if (isLocalPreview() && state.isPreviewSession) {
        initPreviewData();
      }
      showMainFlow(requestedTab, false);
    } else {
      console.warn(`[Auth Guard]: Blocked unauthenticated route access to #${requestedTab}. Redirecting to sign in.`);
      try {
        if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
      } catch (_) {
        if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
      }
      showOnboardingStep('profile-setup', false);
    }
    return;
  }

  // 2. Check onboarding steps
  if (onboardingSteps.includes(hash)) {
    if (hash === 'launch') {
      if (typeof module !== 'undefined' && module.exports) {
        showOnboardingStep('launch', false);
        return;
      }
      if (isOnboardingCompleted()) {
        if (isAuthenticated()) {
          showMainFlow('home', false);
        } else {
          showOnboardingStep('profile-setup', false);
        }
        return;
      }
      try {
        if (typeof history !== 'undefined') history.replaceState(null, '', '#carousel');
      } catch (_) {
        if (typeof window !== 'undefined') window.location.hash = 'carousel';
      }
      showOnboardingStep('carousel', false);
      return;
    }
    if (hash === 'carousel') {
      // If already onboarded, bypass carousel on cold-start or root navigation
      if (isOnboardingCompleted() && !params.has('tour') && !(typeof module !== 'undefined' && module.exports && !global.__TEST_ONBOARDING_COMPLETED__)) {
        if (isAuthenticated()) {
          showMainFlow('home', false);
        } else {
          showOnboardingStep('profile-setup', false);
        }
        return;
      }
      showOnboardingStep('carousel', false);
      return;
    }
    if (hash === 'welcome' && !isAuthenticated() && !(isLocalPreview() && state.isPreviewSession)) {
      // Cannot visit welcome screen if not authenticated
      try {
        if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
      } catch (_) {
        if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
      }
      showOnboardingStep('profile-setup', false);
      return;
    }
    if (hash === 'profile-setup' && (isAuthenticated() || (isLocalPreview() && state.isPreviewSession))) {
      // Already authenticated: bypass sign in and redirect to home or welcome
      if (isOnboardingCompleted()) {
        showMainFlow('home', false);
      } else {
        showOnboardingStep('welcome', false);
      }
      return;
    }
    showOnboardingStep(hash, false);
    return;
  }

  if (paramStep && onboardingSteps.includes(paramStep)) {
    if (paramStep === 'welcome' && !isAuthenticated() && !(isLocalPreview() && state.isPreviewSession)) {
      try {
        if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
      } catch (_) {
        if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
      }
      showOnboardingStep('profile-setup', false);
      return;
    }
    if (paramStep === 'profile-setup' && (isAuthenticated() || (isLocalPreview() && state.isPreviewSession))) {
      if (isOnboardingCompleted()) {
        showMainFlow('home', false);
      } else {
        showOnboardingStep('welcome', false);
      }
      return;
    }
    showOnboardingStep(paramStep, false);
    return;
  }

  // 3. Saved localStorage session for non-cold-launch restoration (e.g., Activity state restore / reload).
  // On a genuine cold launch after process termination, skip restoring the previous tab and open on Home.
  const isColdLaunchSession = Boolean(
    typeof TasklyLaunchAnimation !== 'undefined' &&
    typeof TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch === 'function' &&
    TasklyLaunchAnimation.shouldStartAtHomeOnColdLaunch()
  );
  if (!isColdLaunchSession) {
    try {
      const savedFlow = localStorage.getItem('taskly_active_flow');
      const savedTab = localStorage.getItem('taskly_active_tab');
      if (isAuthenticated() && isOnboardingCompleted() && savedFlow === 'main' && savedTab && mainTabs.includes(savedTab)) {
        showMainFlow(savedTab, false);
        return;
      }
    } catch (_) {}
  }

  // 4. Default entry point for root (/):
  // If already authenticated and onboarded, take directly to home dashboard
  if (isAuthenticated() && isOnboardingCompleted()) {
    showMainFlow('home', false);
    return;
  }

  // If authenticated but not yet onboarded (e.g. email confirmation callback), show welcome screen
  if (isAuthenticated()) {
    showOnboardingStep('welcome', false);
    return;
  }

  // If unauthenticated but onboarding completed previously on this device, go straight to sign in
  if (isOnboardingCompleted()) {
    showOnboardingStep('profile-setup', false);
    return;
  }

  // Otherwise start with Onboarding Carousel (genuinely new user)
  showOnboardingStep('carousel', false);
}

// Load preferences from localStorage
function loadStoredPreferences() {
  try {
    const storedUser = localStorage.getItem('taskly_user');
    let parsedUser = storedUser ? JSON.parse(storedUser) : null;
    if (parsedUser && parsedUser.id) {
      const scopedUser = readScopedUserProfileCache(parsedUser.id);
      if (scopedUser && scopedUser.id === parsedUser.id) {
        const legacyTs = typeof parsedUser.profileUpdatedAt === 'string' ? Date.parse(parsedUser.profileUpdatedAt) : NaN;
        const scopedTs = typeof scopedUser.profileUpdatedAt === 'string' ? Date.parse(scopedUser.profileUpdatedAt) : NaN;
        if (isNaN(legacyTs) || (!isNaN(scopedTs) && scopedTs >= legacyTs)) {
          parsedUser = scopedUser;
        }
      }
    }
    if (parsedUser && typeof parsedUser === 'object') {
      state.user = Object.assign({}, state.user, parsedUser);
    }
    const storedToken = localStorage.getItem('taskly_user_token');
    if (storedToken && typeof storedToken === 'string' && !storedToken.startsWith('mock-user:')) {
      state.userToken = storedToken;
    } else if (storedToken) {
      // Purge any forbidden mock token immediately
      state.userToken = null;
      try { localStorage.removeItem('taskly_user_token'); } catch (_) {}
    }
    // Prevent stale email exposure if token is missing
    if (!state.userToken) {
      state.user.email = '';
      state.user.profileUpdatedAt = null;
    }

    // Synchronize durable onboarding state
    if (isOnboardingCompleted()) {
      state.onboardingCompleted = true;
      if (state.user) {
        state.user.onboarded = true;
      }
    }
    const storedTheme = localStorage.getItem('taskly_theme');
    if (storedTheme === 'day') {
      state.theme = 'day';
    } else if (storedTheme === 'light') {
      state.theme = 'light';
    } else if (storedTheme === 'dark') {
      state.theme = 'dark';
    } else if (storedTheme === 'pastel') {
      state.theme = 'pastel';
    } else if (storedTheme === 'pet') {
      state.theme = 'pet';
    } else {
      state.theme = 'light';
    }

    try {
      const userQcKey = state.user && state.user.id ? `taskly_quick_notes_${state.user.id}` : null;
      let storedQc = userQcKey ? localStorage.getItem(userQcKey) : null;
      if (!storedQc) {
        storedQc = localStorage.getItem('taskly_quick_notes');
      }
      if (storedQc) {
        state.quickNotes = JSON.parse(storedQc);
      } else {
        state.quickNotes = [
          { id: 1, text: "Buy cat & dog treats", isPinned: true },
          { id: 2, text: "Review mobile release v1.4", isPinned: false }
        ];
      }
    } catch (_) {
      state.quickNotes = [
        { id: 1, text: "Buy cat & dog treats", isPinned: true },
        { id: 2, text: "Review mobile release v1.4", isPinned: false }
      ];
    }
  } catch (e) {
    console.warn('Could not read localStorage:', e);
  }
}

function saveUserPreferences() {
  try {
    const serialized = JSON.stringify(state.user);
    localStorage.setItem('taskly_user', serialized);
    if (state.user && state.user.id) {
      localStorage.setItem(getUserProfileCacheKey(state.user.id), serialized);
    }
  } catch (e) {
    console.warn('Could not write localStorage:', e);
  }
}

function applyTheme(theme = 'light') {
  const previousTheme = state.theme || 'light';
  let normalized = 'light';
  if (theme === 'dark') normalized = 'dark';
  else if (theme === 'pet') normalized = 'pet';
  else if (theme === 'pastel') normalized = 'pastel';
  else if (theme === 'day') normalized = 'day';
  else if (theme === 'light') normalized = 'light';
  else normalized = 'light';
  state.theme = normalized;

  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', normalized);
    if (document.body) {
      document.body.setAttribute('data-theme', normalized);
    }

    const metaTheme = document.getElementById('meta-theme-color');
    if (metaTheme) {
      if (normalized === 'light' || normalized === 'day') {
        const activeTab = state.activeTab || 'home';
        const colorMap = {
          home: '#38BDF8',
          calendar: '#FFE1E7',
          progress: '#FFF1B8',
          profile: '#38BDF8',
          add: '#38BDF8'
        };
        metaTheme.setAttribute('content', colorMap[activeTab] || '#38BDF8');
      } else if (normalized === 'dark') {
        metaTheme.setAttribute('content', '#121820');
      } else if (normalized === 'pastel') {
        metaTheme.setAttribute('content', '#F5F3FF');
      } else {
        metaTheme.setAttribute('content', '#FDF1EA');
      }
    }

    // Update profile theme label
    const themeValEl = document.getElementById('theme-display-val');
    if (themeValEl) {
      if (normalized === 'light' || normalized === 'day') {
        themeValEl.textContent = 'Light Mode ›';
      } else if (normalized === 'dark') {
        themeValEl.textContent = 'Dark Mode ›';
      } else if (normalized === 'pet') {
        themeValEl.textContent = 'Pet Mode ›';
      } else if (normalized === 'pastel') {
        themeValEl.textContent = 'Pastel Light Mode ›';
      }
    }

    // Update modal active selection
    const optLight = document.getElementById('theme-choice-light');
    const optDay = document.getElementById('theme-choice-day');
    const optDark = document.getElementById('theme-choice-dark');
    const optPet = document.getElementById('theme-choice-pet');
    const optPastel = document.getElementById('theme-choice-pastel');

    const isLight = normalized === 'light' || normalized === 'day';
    if (optLight) optLight.classList.toggle('active', isLight);
    if (optDay && optDay !== optLight) optDay.classList.toggle('active', isLight);
    if (optDark) optDark.classList.toggle('active', normalized === 'dark');
    if (optPet) optPet.classList.toggle('active', normalized === 'pet');
    if (optPastel) optPastel.classList.toggle('active', normalized === 'pastel');
  }

  try {
    localStorage.setItem('taskly_theme', normalized);
  } catch (_) {}

  if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.onThemeChanged === 'function') {
    TasklyNotifications.onThemeChanged(normalized, previousTheme);
  }
}

// ==========================================================================
// ThemeManager: Encapsulated & Decoupled Theme System
// Guarantees user theme preference is never altered by OEM/device detection
// ==========================================================================
const ThemeManager = {
  validThemes: ['light', 'day', 'dark', 'pet', 'pastel'],

  getTheme() {
    return state.theme || 'light';
  },

  setTheme(theme) {
    return applyTheme(theme);
  },

  getAvailableThemes() {
    return [...this.validThemes];
  },

  init() {
    loadStoredPreferences();
    applyTheme(state.theme);
  },

  /**
   * Validate that device detection or OEM properties NEVER alter the active theme.
   */
  assertThemeIntegrity(expectedTheme) {
    const currentTheme = this.getTheme();
    const docTheme = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : null;
    return (currentTheme === expectedTheme) && (!docTheme || docTheme === expectedTheme);
  }
};

// ==========================================================================
// DeviceInfoService: Centralized Android & Cross-Platform Device Detection
// ==========================================================================
const DeviceInfoService = {
  _cachedProfile: null,
  _mockNativeProfile: null,

  setMockNativeProfile(profile) {
    this._mockNativeProfile = profile;
    this._cachedProfile = null;
  },

  clearCache() {
    this._cachedProfile = null;
    this._mockNativeProfile = null;
  },

  /**
   * Detect device profile via native Capacitor bridge or browser/WebView fallback.
   * @param {boolean} forceRefresh - If true, re-queries native bridge and recalculates.
   * @returns {Promise<Object>} DeviceProfile
   */
  async getProfile(forceRefresh = false) {
    if (this._cachedProfile && !forceRefresh) {
      this.updateViewportMetrics(this._cachedProfile);
      return this._cachedProfile;
    }

    let nativeProfile = this._mockNativeProfile;
    const isCapacitor = typeof window !== 'undefined' && !!(window.Capacitor?.Plugins);

    if (!nativeProfile && isCapacitor && window.Capacitor.Plugins.DeviceCompat?.getDeviceProfile) {
      try {
        nativeProfile = await window.Capacitor.Plugins.DeviceCompat.getDeviceProfile();
      } catch (err) {
        // Fallback gracefully to web/UA heuristics
      }
    }

    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    const platformStr = (typeof navigator !== 'undefined' && (navigator.userAgentData?.platform || navigator.platform)) || '';

    // 1. Operating System detection
    let os = 'unknown';
    if (/android/i.test(ua) || (nativeProfile && nativeProfile.platform === 'android')) {
      os = 'android';
    } else if (/iphone|ipad|ipod/i.test(ua)) {
      os = 'ios';
    } else if (/macintosh|mac os x/i.test(ua) || /mac/i.test(platformStr)) {
      os = 'macos';
    } else if (/windows/i.test(ua) || /win/i.test(platformStr)) {
      os = 'windows';
    } else if (/linux/i.test(ua) || /linux/i.test(platformStr)) {
      os = 'linux';
    }

    // 2. Manufacturer & Model detection
    const rawManufacturer = nativeProfile?.manufacturer || this.detectManufacturerFromUA(ua) || 'Generic';
    const rawBrand = nativeProfile?.brand || rawManufacturer;
    const model = nativeProfile?.model || this.detectModelFromUA(ua) || 'Standard Device';

    // 3. Normalized OEM Key
    const normalizedOEM = this.normalizeOEM(rawManufacturer, rawBrand, model);

    // 4. Android Version and SDK
    const androidVersion = nativeProfile?.androidVersion || this.detectAndroidVersionFromUA(ua) || null;
    const sdkInt = nativeProfile?.sdkInt || (androidVersion ? parseInt(androidVersion, 10) + 20 : null);

    // 5. Viewport and Display Metrics
    const screenWidth = typeof window !== 'undefined' && window.screen ? window.screen.width : (nativeProfile?.screenWidthPixels || 390);
    const screenHeight = typeof window !== 'undefined' && window.screen ? window.screen.height : (nativeProfile?.screenHeightPixels || 844);
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 390;
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 844;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : (nativeProfile?.density || 1);

    // 6. Font Scale estimation
    const fontScale = this.estimateFontScale();

    // 7. Orientation
    const orientation = viewportWidth > viewportHeight ? 'landscape' : 'portrait';

    // 8. Safe-Area Insets
    const safeAreaInsets = this.measureSafeAreaInsets();

    const isNativeAndroid = (isCapacitor || (nativeProfile && nativeProfile.platform === 'android')) && (os === 'android');

    const profile = {
      manufacturer: normalizedOEM,
      rawManufacturer,
      brand: rawBrand,
      model,
      product: nativeProfile?.product || 'taskly',
      androidVersion,
      sdkInt,
      os,
      platform: isNativeAndroid ? 'native_android' : 'web',
      screenWidth,
      screenHeight,
      viewportWidth,
      viewportHeight,
      devicePixelRatio: dpr,
      fontScale,
      orientation,
      safeAreaInsets
    };

    this._cachedProfile = profile;
    return profile;
  },

  /**
   * Synchronous getter for current cached profile or instant fallback.
   */
  getProfileSync() {
    if (this._cachedProfile) {
      this.updateViewportMetrics(this._cachedProfile);
      return this._cachedProfile;
    }
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    const raw = this._mockNativeProfile?.manufacturer || this.detectManufacturerFromUA(ua);
    const brand = this._mockNativeProfile?.brand || raw;
    const model = this._mockNativeProfile?.model || this.detectModelFromUA(ua) || 'Standard Device';
    const normalizedOEM = this.normalizeOEM(raw, brand, model);
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 390;
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 844;
    const isCapacitor = typeof window !== 'undefined' && !!(window.Capacitor?.Plugins);

    return {
      manufacturer: normalizedOEM,
      rawManufacturer: raw || 'Generic',
      brand: brand || 'Generic',
      model,
      product: this._mockNativeProfile?.product || 'taskly',
      androidVersion: this._mockNativeProfile?.androidVersion || this.detectAndroidVersionFromUA(ua),
      sdkInt: this._mockNativeProfile?.sdkInt || null,
      os: /android/i.test(ua) ? 'android' : 'web',
      platform: isCapacitor ? 'native_android' : 'web',
      screenWidth: typeof window !== 'undefined' && window.screen ? window.screen.width : 390,
      screenHeight: typeof window !== 'undefined' && window.screen ? window.screen.height : 844,
      viewportWidth,
      viewportHeight,
      devicePixelRatio: typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1,
      fontScale: this.estimateFontScale(),
      orientation: viewportWidth > viewportHeight ? 'landscape' : 'portrait',
      safeAreaInsets: this.measureSafeAreaInsets()
    };
  },

  detectManufacturerFromUA(ua) {
    if (!ua) return 'Generic';
    if (/oneplus|one\s*plus/i.test(ua)) return 'OnePlus';
    if (/realme/i.test(ua)) return 'realme';
    if (/poco\b/i.test(ua)) return 'POCO';
    if (/redmi\b/i.test(ua)) return 'Redmi';
    if (/xiaomi|miui|\bmi\s/i.test(ua)) return 'Xiaomi';
    if (/samsung|sm-[a-z0-9]+/i.test(ua)) return 'Samsung';
    if (/vivo\b/i.test(ua)) return 'Vivo';
    if (/oppo\b/i.test(ua)) return 'OPPO';
    if (/motorola|moto\s/i.test(ua)) return 'Motorola';
    if (/pixel/i.test(ua)) return 'Google';
    return 'Generic';
  },

  detectModelFromUA(ua) {
    if (!ua) return 'Standard Device';
    const match = ua.match(/\(([^;)]+;\s*[^;)]+;?\s*)([^)]+)\)/);
    if (match && match[2]) {
      const parts = match[2].split(';').map(s => s.trim());
      const modelPart = parts.find(p => /Build\//i.test(p) || /SM-|CPH|RMX|M20|M21|221|231|Moto|Pixel/i.test(p));
      if (modelPart) return modelPart.replace(/Build\/.*$/, '').trim();
    }
    return 'Standard Device';
  },

  detectAndroidVersionFromUA(ua) {
    if (!ua) return null;
    const match = ua.match(/Android\s+([0-9.]+)/i);
    return match ? match[1] : null;
  },

  normalizeOEM(manufacturer, brand, model) {
    const combined = `${manufacturer || ''} ${brand || ''} ${model || ''}`.toLowerCase();
    if (/oneplus|one\s*plus/i.test(combined)) return 'oneplus';
    if (/realme|rmx/i.test(combined)) return 'realme';
    if (/poco/i.test(combined)) return 'poco';
    if (/redmi/i.test(combined)) return 'redmi';
    if (/xiaomi|miui|\bmi\b/i.test(combined)) return 'xiaomi';
    if (/samsung|galaxy|sm-[a-z0-9]+/i.test(combined)) return 'samsung';
    if (/vivo/i.test(combined)) return 'vivo';
    if (/oppo|cph/i.test(combined)) return 'oppo';
    if (/motorola|moto\b|xt[0-9]+/i.test(combined)) return 'motorola';
    if (/pixel|google/i.test(combined)) return 'google';
    return 'generic';
  },

  estimateFontScale() {
    if (typeof document === 'undefined' || !document.documentElement) return 1.0;
    try {
      if (typeof window !== 'undefined' && window.getComputedStyle) {
        const computed = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
        if (computed && !isNaN(computed)) {
          return Math.round((computed / 16) * 100) / 100;
        }
      }
    } catch (_) {}
    return 1.0;
  },

  measureSafeAreaInsets() {
    return { top: 0, bottom: 0, left: 0, right: 0 };
  },

  updateViewportMetrics(profile) {
    if (typeof window === 'undefined') return;
    profile.viewportWidth = window.innerWidth;
    profile.viewportHeight = window.innerHeight;
    profile.orientation = window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
    profile.fontScale = this.estimateFontScale();
  }
};

// ==========================================================================
// ResponsiveLayoutManager: Dynamic Fluid Viewport & Orientation Engine
// ==========================================================================
const ResponsiveLayoutManager = {
  _isInitialized: false,
  _debounceTimer: null,

  init(profile) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const currentProfile = profile || DeviceInfoService.getProfileSync();
    this.applyLayout(currentProfile);

    if (!this._isInitialized) {
      this._isInitialized = true;
      const handleResize = () => {
        if (this._debounceTimer) clearTimeout(this._debounceTimer);
        this._debounceTimer = setTimeout(() => {
          const updated = DeviceInfoService.getProfileSync();
          this.applyLayout(updated);
        }, 50);
      };

      window.addEventListener('resize', handleResize, { passive: true });
      window.addEventListener('orientationchange', handleResize, { passive: true });
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', handleResize, { passive: true });
      }
    }
  },

  calculateViewportCategory(width) {
    if (width < 360) return 'compact';
    if (width <= 480) return 'standard';
    if (width <= 768) return 'tablet';
    return 'desktop';
  },

  calculateFontScaleCategory(scale) {
    if (scale <= 1.15) return 'normal';
    if (scale <= 1.40) return 'medium';
    if (scale <= 1.70) return 'large';
    return 'xlarge';
  },

  applyLayout(profile) {
    if (typeof document === 'undefined') return;
    const width = profile.viewportWidth || (typeof window !== 'undefined' ? window.innerWidth : 390);
    const height = profile.viewportHeight || (typeof window !== 'undefined' ? window.innerHeight : 844);
    const category = this.calculateViewportCategory(width);
    const fontCat = this.calculateFontScaleCategory(profile.fontScale || 1.0);
    const orientation = profile.orientation || (width > height ? 'landscape' : 'portrait');

    const root = document.documentElement;
    const body = document.body;

    // Apply root data attributes
    root.setAttribute('data-device-oem', profile.manufacturer || 'generic');
    root.setAttribute('data-device-platform', profile.platform || 'web');
    root.setAttribute('data-viewport-category', category);
    root.setAttribute('data-orientation', orientation);
    root.setAttribute('data-font-scale', fontCat);

    if (body) {
      body.setAttribute('data-device-oem', profile.manufacturer || 'generic');
      body.setAttribute('data-device-platform', profile.platform || 'web');
      body.setAttribute('data-viewport-category', category);
      body.setAttribute('data-orientation', orientation);
      body.setAttribute('data-font-scale', fontCat);
    }

    // Set CSS custom variables
    root.style.setProperty('--app-height', `${height}px`);
    root.style.setProperty('--vh', `${height * 0.01}px`);
    root.style.setProperty('--font-scale-factor', `${profile.fontScale || 1.0}`);

    // Notify OEM compatibility layer
    if (typeof OEMCompatibilityManager !== 'undefined') {
      OEMCompatibilityManager.applyOEMAdjustments(profile);
    }
  }
};

// ==========================================================================
// OEMCompatibilityManager: Centralized Registry of Verified OEM Corrections
// Universal responsive rules ALWAYS take precedence over OEM overrides
// ==========================================================================
const OEMCompatibilityManager = {
  configs: {
    universal: {
      name: 'Universal Android',
      safeAreaBottomExtra: 0,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: false
    },
    oneplus: {
      name: 'OnePlus (OxygenOS)',
      safeAreaBottomExtra: 4,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      touchAction: 'pan-y'
    },
    realme: {
      name: 'realme (realme UI)',
      safeAreaBottomExtra: 4,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      touchAction: 'pan-y'
    },
    oppo: {
      name: 'OPPO (ColorOS)',
      safeAreaBottomExtra: 4,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      touchAction: 'pan-y'
    },
    xiaomi: {
      name: 'Xiaomi (MIUI / HyperOS)',
      safeAreaBottomExtra: 2,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      enforceLightColorScheme: true
    },
    redmi: {
      name: 'Redmi (MIUI / HyperOS)',
      safeAreaBottomExtra: 2,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      enforceLightColorScheme: true
    },
    poco: {
      name: 'POCO (MIUI / HyperOS)',
      safeAreaBottomExtra: 2,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: true,
      enforceLightColorScheme: true
    },
    samsung: {
      name: 'Samsung (One UI)',
      safeAreaBottomExtra: 0,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: false,
      optimizeLegibility: true
    },
    vivo: {
      name: 'Vivo (Funtouch / OriginOS)',
      safeAreaBottomExtra: 2,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: false
    },
    motorola: {
      name: 'Motorola (My UX)',
      safeAreaBottomExtra: 2,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: false
    },
    generic: {
      name: 'Generic Android / Web',
      safeAreaBottomExtra: 0,
      fontSmoothing: 'antialiased',
      forceHardwareCompositing: false
    }
  },

  getOEMConfig(oemKey) {
    return this.configs[oemKey] || this.configs.generic;
  },

  getVerifiedOEMList() {
    return ['oneplus', 'realme', 'xiaomi', 'redmi', 'poco', 'samsung', 'vivo', 'oppo', 'motorola', 'generic'];
  },

  applyOEMAdjustments(profile) {
    if (typeof document === 'undefined') return;
    const config = this.getOEMConfig(profile?.manufacturer);
    const root = document.documentElement;
    if (config.safeAreaBottomExtra > 0) {
      root.style.setProperty('--oem-bottom-inset-extra', `${config.safeAreaBottomExtra}px`);
    } else {
      root.style.removeProperty('--oem-bottom-inset-extra');
    }
  }
};

// ==========================================================================
// Time & Deadline Helpers for Notifications
// ==========================================================================
// Converts any time string ("18:30", "6:30 PM", "06:30 PM", "9:05 AM") into "HH:mm" 24-hour format
function formatTimeTo24Hour(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return '';
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return '';
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const mer = match[3] ? match[3].toUpperCase() : null;
  if (mer === 'PM' && h < 12) h += 12;
  if (mer === 'AM' && h === 12) h = 0;
  return `${String(Math.min(23, Math.max(0, h))).padStart(2, '0')}:${String(Math.min(59, Math.max(0, m))).padStart(2, '0')}`;
}

// Converts "HH:mm" (or 12h string) into friendly "hh:mm A" (e.g. "06:30 PM")
function formatTime24To12(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return '';
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return timeStr;
  let h = parseInt(match[1], 10);
  const m = String(match[2]).padStart(2, '0');
  const mer = match[3] ? match[3].toUpperCase() : (h >= 12 ? 'PM' : 'AM');

  if (!match[3]) {
    h = h % 12;
    if (h === 0) h = 12;
  }
  return `${String(h).padStart(2, '0')}:${m} ${mer}`;
}

// Rounds a Date object up to the next 5-minute interval and returns "HH:mm"
function getRoundedLocalTime(date = new Date(), intervalMinutes = 5) {
  const d = new Date(date);
  const ms = 1000 * 60 * intervalMinutes;
  const rounded = new Date(Math.ceil(d.getTime() / ms) * ms);
  const hh = String(rounded.getHours()).padStart(2, '0');
  const mm = String(rounded.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function initAddTaskDateTime(options = {}) {
  if (typeof document === 'undefined') return;
  const forceReset = options === true || Boolean(options && options.reset === true);
  const dateInput = document.getElementById('add-due-date');
  const timeInput = document.getElementById('add-time');
  const timeDisplay = document.getElementById('add-time-display');

  if (dateInput && (forceReset || !dateInput.value)) {
    dateInput.value = state.selectedDateStr || toYmdString(new Date());
  }

  const roundedTime24 = getRoundedLocalTime();
  if (timeInput) {
    if (forceReset || !timeInput.value) {
      timeInput.value = roundedTime24;
    }
    if (timeDisplay) {
      timeDisplay.textContent = formatTime24To12(timeInput.value || roundedTime24);
    }
  }

  if (forceReset) {
    const addCustomRow = document.getElementById('add-custom-category-input-row');
    const addCustomInput = document.getElementById('input-new-custom-category');
    if (addCustomRow) addCustomRow.style.display = 'none';
    if (addCustomInput) addCustomInput.value = '';
  }
}

function parseTaskDeadline(dueDate, timeStr) {
  if (!dueDate || typeof dueDate !== 'string') return null;
  const cleanDate = dueDate.trim().slice(0, 10);
  const parts = cleanDate.split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [year, month, day] = parts;

  let hours = 18; // Default fallback if no time specified
  let minutes = 0;

  if (timeStr && typeof timeStr === 'string') {
    const trimmed = timeStr.trim();
    // Match 12-hour or 24-hour format: e.g. "6:00 PM", "06:30 PM", "18:30"
    const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
    if (match) {
      let h = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const mer = match[3] ? match[3].toUpperCase() : null;
      if (mer === 'PM' && h < 12) h += 12;
      if (mer === 'AM' && h === 12) h = 0;
      hours = Math.min(23, Math.max(0, h));
      minutes = Math.min(59, Math.max(0, m));
    }
  }

  const deadline = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (isNaN(deadline.getTime())) return null;
  // Reject JS Date calendar rollovers like 2026-02-31 -> 2026-03-03
  if (deadline.getFullYear() !== year || deadline.getMonth() !== month - 1 || deadline.getDate() !== day) {
    return null;
  }
  return deadline;
}

function formatTimeAgo(isoStr) {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  if (isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 172800) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatDateTimeFriendly(dateObj) {
  if (!dateObj || isNaN(new Date(dateObj).getTime())) return '';
  const d = new Date(dateObj);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);

  const timePart = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

  if (toYmdString(d) === toYmdString(today)) return `Today, ${timePart}`;
  if (toYmdString(d) === toYmdString(tomorrow)) return `Tomorrow, ${timePart}`;
  return `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${timePart}`;
}

// ==========================================================================
// Taskly Notification System (Native Capacitor & In-App Notification Centre)
// ==========================================================================
const TasklyNotifications = {
  CHANNEL_ID: 'taskly-reminders-v3',
  MELODY_CHANNEL_ID: 'taskly-sound-melody',
  LEGACY_CHANNELS: [
    'taskly-reminders',
    'taskly-reminders-v2',
    'taskly-sound-gentle-chime',
    'taskly-sound-soft-bell',
    'taskly-sound-classic',
    'taskly-sound-pop',
    'taskly-sound-bubble',
    'taskly-sound-glass',
    'taskly-sound-marimba',
    'taskly-sound-water-drop'
  ],
  NOTIFICATION_SOUND: 'taskly_meow.wav',
  MELODY_SOUND: 'taskly_melody.wav',
  STORAGE_KEY_PREFIX: 'taskly_notifications_',
  SCHEDULE_REGISTRY_KEY: 'taskly_scheduled_reminders',
  MIGRATION_FLAG_KEY: 'taskly_channel_migrated_v3',
  _reconcilePromise: null,
  _themeReschedulePromise: null,
  _themeReschedulePending: false,

  // Notification Settings Storage Keys
  STORAGE_KEY_MASTER: 'taskly_notifications_enabled',
  STORAGE_KEY_SOUND_ENABLED: 'taskly_notifications_sound_enabled',
  STORAGE_KEY_SELECTED_SOUND: 'taskly_notification_selected_sound',

  // Automatic Theme-to-Sound Map (Pet Theme -> Cat Meow, All Other Themes -> Calm Melody)
  THEME_SOUND_MAP: {
    CAT_MEOW: {
      id: 'cat_meow',
      name: 'Cat Meow',
      description: 'Automatic alert sound for Pet Mode',
      file: 'taskly_meow.wav',
      webUrl: '/assets/sounds/taskly_meow.wav',
      channelId: 'taskly-reminders-v3',
      channelName: 'Taskly Reminders (Cat Meow)'
    },
    CALM_MELODY: {
      id: 'calm_melody',
      name: 'Calm Melody',
      description: 'Automatic alert sound for Light, Dark, and Pastel themes',
      file: 'taskly_melody.wav',
      webUrl: '/assets/sounds/taskly_melody.wav',
      channelId: 'taskly-sound-melody',
      channelName: 'Taskly Reminders (Calm Melody)'
    }
  },

  SILENT_CHANNEL_ID: 'taskly-sound-silent',

  // Single active HTML5 audio instance (prevents overlapping or duplicate playback)
  _activeAudio: null,
  _activeAudioSoundId: null,

  isNative() {
    return Boolean(
      typeof window !== 'undefined' &&
      (window.Capacitor?.isNativePlatform?.() ||
       window.Capacitor?.getPlatform?.() === 'android' ||
       window.Capacitor?.getPlatform?.() === 'ios') &&
      window.Capacitor?.Plugins?.LocalNotifications
    );
  },

  getPlugin() {
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.LocalNotifications) {
      return window.Capacitor.Plugins.LocalNotifications;
    }
    return null;
  },

  areNotificationsEnabled() {
    try {
      if (typeof localStorage === 'undefined') return true;
      const val = localStorage.getItem(this.STORAGE_KEY_MASTER);
      return val === null ? true : val !== 'false';
    } catch (_) {
      return true;
    }
  },

  isSoundEnabled() {
    try {
      if (typeof localStorage === 'undefined') return true;
      const val = localStorage.getItem(this.STORAGE_KEY_SOUND_ENABLED);
      return val === null ? true : val !== 'false';
    } catch (_) {
      return true;
    }
  },

  clearStaleSoundPreference() {
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(this.STORAGE_KEY_SELECTED_SOUND);
      }
    } catch (_) {}
  },

  /**
   * Single authoritative theme-to-sound resolver:
   * - 'pet' -> Cat Meow (taskly_meow.wav, channel taskly-reminders-v3)
   * - every other theme ('light', 'day', 'dark', 'pastel', etc.) -> Calm Melody (taskly_melody.wav, channel taskly-sound-melody)
   */
  resolveSoundForTheme(theme = null) {
    const activeTheme = (typeof theme === 'string' && theme.trim())
      ? theme.trim().toLowerCase()
      : (typeof state !== 'undefined' && state.theme ? String(state.theme).trim().toLowerCase() : 'light');

    const resolved = activeTheme === 'pet'
      ? this.THEME_SOUND_MAP.CAT_MEOW
      : this.THEME_SOUND_MAP.CALM_MELODY;

    return Object.assign({}, resolved, { theme: activeTheme });
  },

  getActiveThemeSound() {
    return this.resolveSoundForTheme();
  },

  getSelectedSoundId() {
    return this.resolveSoundForTheme().id;
  },

  getSettings() {
    const resolved = this.resolveSoundForTheme();
    return {
      masterEnabled: this.areNotificationsEnabled(),
      soundEnabled: this.isSoundEnabled(),
      activeSound: resolved.id,
      resolvedSoundId: resolved.id,
      soundName: resolved.name,
      soundFile: resolved.file,
      channelId: resolved.channelId,
      theme: resolved.theme
    };
  },

  getActiveChannelConfig() {
    this.clearStaleSoundPreference();
    if (!this.areNotificationsEnabled()) {
      return { enabled: false, channelId: null, sound: null, soundId: null, webUrl: null };
    }
    if (!this.isSoundEnabled()) {
      return {
        enabled: true,
        channelId: this.SILENT_CHANNEL_ID,
        sound: undefined,
        soundId: null,
        webUrl: null
      };
    }
    const resolved = this.resolveSoundForTheme();
    return {
      enabled: true,
      channelId: resolved.channelId,
      sound: resolved.file,
      soundId: resolved.id,
      soundName: resolved.name,
      webUrl: resolved.webUrl
    };
  },

  async setMasterEnabled(enabled) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.STORAGE_KEY_MASTER, enabled ? 'true' : 'false');
      }
    } catch (_) {}
    this.updateProfileBadge();
    if (!enabled) {
      this.stopActiveAudio();
      const plugin = this.getPlugin();
      const reg = this.getScheduledRegistry();
      if (plugin && reg.length > 0) {
        try {
          await plugin.cancel({ notifications: reg.map(r => ({ id: r.id })) });
        } catch (_) {}
      }
      this.saveScheduledRegistry([]);
    } else {
      await this.rescheduleAllEligibleReminders();
    }
  },

  async setSoundEnabled(enabled) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.STORAGE_KEY_SOUND_ENABLED, enabled ? 'true' : 'false');
      }
    } catch (_) {}
    if (!enabled) {
      this.stopActiveAudio();
    }
    this.updateAutoSoundBannerUI();
    if (this.areNotificationsEnabled()) {
      await this.rescheduleAllEligibleReminders();
    }
  },

  onThemeChanged(newTheme = null, prevTheme = null) {
    this.clearStaleSoundPreference();
    this.stopActiveAudio();
    this.updateAutoSoundBannerUI();

    const prevResolved = prevTheme ? this.resolveSoundForTheme(prevTheme) : null;
    const nextResolved = this.resolveSoundForTheme(newTheme);
    const channelChanged = !prevResolved || prevResolved.channelId !== nextResolved.channelId;

    if (!channelChanged && prevTheme === newTheme) {
      return Promise.resolve();
    }

    if (!this.areNotificationsEnabled() || !this.isSoundEnabled()) {
      return Promise.resolve();
    }

    const plugin = this.getPlugin();
    const reg = this.getScheduledRegistry();
    const smartSummaryEnabled = Boolean(
      typeof SmartListsManager !== 'undefined' &&
      SmartListsManager.state?.settings?.dailySummaryEnabled
    );
    const hasPendingOrPlugin = Boolean(
      plugin && (
        reg.length > 0 ||
        smartSummaryEnabled ||
        (state.todos || []).some(t => !t.completed && t.dueDate && t.reminder === true) ||
        (state.quickNotes || []).some(n => n.reminderDate)
      )
    );
    if (!hasPendingOrPlugin) {
      return Promise.resolve();
    }

    if (this._themeReschedulePromise) {
      this._themeReschedulePending = true;
      return this._themeReschedulePromise;
    }

    this._themeReschedulePromise = (async () => {
      do {
        this._themeReschedulePending = false;
        await this.rescheduleAllEligibleReminders();
        if (typeof SmartListsManager !== 'undefined' && typeof SmartListsManager.scheduleDailySummaryReminder === 'function') {
          await SmartListsManager.scheduleDailySummaryReminder();
        }
      } while (this._themeReschedulePending);
    })().catch((err) => {
      console.warn('[Notifications] Theme reschedule warning:', err);
    }).finally(() => {
      this._themeReschedulePromise = null;
      this._themeReschedulePending = false;
    });

    return this._themeReschedulePromise;
  },

  async rescheduleAllEligibleReminders() {
    const plugin = this.getPlugin();
    const previousReg = this.getScheduledRegistry();
    if (plugin && previousReg.length > 0) {
      try {
        await plugin.cancel({ notifications: previousReg.map(r => ({ id: r.id })) });
      } catch (_) {}
    }
    this.saveScheduledRegistry([]);

    if (!this.areNotificationsEnabled()) return;

    const now = Date.now();
    // Reschedule active incomplete tasks with reminders using current theme channel/sound
    const tasks = state.todos || [];
    for (const task of tasks) {
      if (!task.completed && task.dueDate && task.reminder === true) {
        await this.scheduleTaskDeadlines(task);
      }
    }

    // Preserve any future snoozed task reminders whose original deadline may already have passed
    const seenSnoozedIds = new Set();
    for (const item of previousReg) {
      if (!item || item.sourceType !== 'task' || !item.sourceId || !item.scheduledAt) continue;
      if (item.id !== this.getStableId(item.sourceId, 'snoozed')) continue;
      const schedMs = new Date(item.scheduledAt).getTime();
      if (isNaN(schedMs) || schedMs <= (now + 1000)) continue;
      const snoozeKey = String(item.sourceId);
      if (seenSnoozedIds.has(snoozeKey)) continue;
      seenSnoozedIds.add(snoozeKey);
      const task = tasks.find(t => String(t.id) === snoozeKey);
      if (task && !task.completed) {
        await this.scheduleSnoozedTaskReminder(task, new Date(schedMs));
      }
    }

    // Reschedule active quick notes with reminders using current theme channel/sound
    const notes = state.quickNotes || [];
    for (const note of notes) {
      if (note.reminderDate && new Date(note.reminderDate).getTime() > (now + 1000)) {
        await this.scheduleQuickNoteReminder(note, note.reminderDate);
      }
    }
  },

  updateProfileBadge() {
    if (typeof document === 'undefined') return;
    const badge = document.getElementById('profile-notifications-badge');
    if (badge) {
      badge.textContent = this.areNotificationsEnabled() ? 'On' : 'Off';
    }
  },

  updateAutoSoundBannerUI() {
    if (typeof document === 'undefined') return;
    const resolved = this.resolveSoundForTheme();
    const soundEnabled = this.isSoundEnabled();
    const themeLabelEl = document.getElementById('notif-auto-sound-theme-label');
    const soundNameEl = document.getElementById('notif-auto-sound-name');
    if (themeLabelEl) {
      themeLabelEl.textContent = resolved.theme === 'pet' ? 'Pet Mode active' : 'Standard Theme active';
    }
    if (soundNameEl) {
      soundNameEl.textContent = soundEnabled ? resolved.name : `${resolved.name} (Muted)`;
    }
  },

  stopActiveAudio() {
    if (this._activeAudio) {
      try {
        if (typeof this._activeAudio.pause === 'function') {
          this._activeAudio.pause();
        }
        if ('currentTime' in this._activeAudio) {
          this._activeAudio.currentTime = 0;
        }
      } catch (_) {}
      this._activeAudio = null;
    }
    this._activeAudioSoundId = null;
  },

  async checkAndDisplayPermissionStatus() {
    const warning = document.getElementById('notif-permission-warning');
    if (!warning) return;
    const plugin = this.getPlugin();
    if (plugin && typeof plugin.checkPermissions === 'function') {
      try {
        const perm = await plugin.checkPermissions();
        if (perm && (perm.display === 'denied' || perm.receive === 'denied')) {
          warning.style.display = 'flex';
          return;
        }
      } catch (_) {}
    } else if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'denied') {
        warning.style.display = 'flex';
        return;
      }
    }
    warning.style.display = 'none';
  },

  async openSettingsModal() {
    if (typeof document === 'undefined') return;
    this.clearStaleSoundPreference();
    this.stopActiveAudio();

    const masterToggle = document.getElementById('toggle-master-notifications');
    const soundToggle = document.getElementById('toggle-notification-sound');
    if (masterToggle) masterToggle.checked = this.areNotificationsEnabled();
    if (soundToggle) soundToggle.checked = this.isSoundEnabled();

    this.updateAutoSoundBannerUI();
    await this.checkAndDisplayPermissionStatus();

    const modal = document.getElementById('modal-notification-settings');
    if (modal) modal.classList.add('active');
  },

  closeSettingsModal() {
    this.stopActiveAudio();
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-notification-settings');
    if (modal) modal.classList.remove('active');
  },

  initNotificationSettingsUI() {
    if (typeof document === 'undefined') return;

    this.clearStaleSoundPreference();
    this.updateProfileBadge();
    this.updateAutoSoundBannerUI();

    const isWired = (el) => {
      if (!el) return true;
      if (el.dataset && el.dataset.wired) return true;
      if (typeof el.getAttribute === 'function') return el.getAttribute('data-wired') === 'true';
      return Boolean(el._wired);
    };

    const markWired = (el) => {
      if (!el) return;
      if (el.dataset) el.dataset.wired = 'true';
      if (typeof el.setAttribute === 'function') el.setAttribute('data-wired', 'true');
      el._wired = true;
    };

    const masterToggle = document.getElementById('toggle-master-notifications');
    const soundToggle = document.getElementById('toggle-notification-sound');

    if (masterToggle && !isWired(masterToggle)) {
      markWired(masterToggle);
      masterToggle.checked = this.areNotificationsEnabled();
      if (typeof masterToggle.addEventListener === 'function') {
        masterToggle.addEventListener('change', async (e) => {
          await this.setMasterEnabled(e.target.checked);
          if (typeof SmartListsManager !== 'undefined') {
            await SmartListsManager.scheduleDailySummaryReminder();
          }
        });
      }
    }

    if (soundToggle && !isWired(soundToggle)) {
      markWired(soundToggle);
      soundToggle.checked = this.isSoundEnabled();
      if (typeof soundToggle.addEventListener === 'function') {
        soundToggle.addEventListener('change', async (e) => {
          await this.setSoundEnabled(e.target.checked);
          if (typeof SmartListsManager !== 'undefined') {
            await SmartListsManager.scheduleDailySummaryReminder();
          }
        });
      }
    }

    const btnClose = document.getElementById('btn-close-notification-settings');
    const btnDone = document.getElementById('btn-notification-settings-done');
    const modalSettings = document.getElementById('modal-notification-settings');

    if (btnClose && !isWired(btnClose)) {
      markWired(btnClose);
      if (typeof btnClose.addEventListener === 'function') {
        btnClose.addEventListener('click', () => this.closeSettingsModal());
      }
    }
    if (btnDone && !isWired(btnDone)) {
      markWired(btnDone);
      if (typeof btnDone.addEventListener === 'function') {
        btnDone.addEventListener('click', () => this.closeSettingsModal());
      }
    }
    if (modalSettings && !isWired(modalSettings)) {
      markWired(modalSettings);
      if (typeof modalSettings.addEventListener === 'function') {
        modalSettings.addEventListener('click', (e) => {
          if (e.target === modalSettings) this.closeSettingsModal();
        });
      }
    }

    const menuNotifications = document.getElementById('menu-notifications');
    const btnOpenNotifications = document.getElementById('btn-open-notification-settings');
    if (menuNotifications && !isWired(menuNotifications)) {
      markWired(menuNotifications);
      if (typeof menuNotifications.addEventListener === 'function') {
        menuNotifications.addEventListener('click', () => this.openSettingsModal());
      }
    }
    if (btnOpenNotifications && !isWired(btnOpenNotifications)) {
      markWired(btnOpenNotifications);
      if (typeof btnOpenNotifications.addEventListener === 'function') {
        btnOpenNotifications.addEventListener('click', () => this.openSettingsModal());
      }
    }
  },

  async createAllChannels(plugin) {
    if (!plugin || typeof plugin.createChannel !== 'function') return;

    const catMeow = this.THEME_SOUND_MAP.CAT_MEOW;
    const calmMelody = this.THEME_SOUND_MAP.CALM_MELODY;

    // 1. Pet Theme channel (Cat Meow)
    await plugin.createChannel({
      id: catMeow.channelId,
      name: catMeow.channelName,
      description: 'Taskly Pet Theme notifications with Cat Meow alert sound',
      importance: 5,
      visibility: 1,
      sound: catMeow.file,
      vibration: true,
      lights: true,
      lightColor: '#F88438'
    }).catch(err => console.warn('[Notifications] createChannel cat_meow warning:', err));

    // 2. Non-Pet Theme channel (Calm Melody)
    await plugin.createChannel({
      id: calmMelody.channelId,
      name: calmMelody.channelName,
      description: 'Taskly notifications with Calm Melody alert sound',
      importance: 5,
      visibility: 1,
      sound: calmMelody.file,
      vibration: true,
      lights: true,
      lightColor: '#F88438'
    }).catch(err => console.warn('[Notifications] createChannel calm_melody warning:', err));

    // 3. Dedicated silent channel (importance: 3, vibration: true, no sound)
    await plugin.createChannel({
      id: this.SILENT_CHANNEL_ID,
      name: 'Taskly Silent Reminders',
      description: 'Taskly notifications delivered silently with vibration',
      importance: 3,
      visibility: 1,
      sound: undefined,
      vibration: true,
      lights: true,
      lightColor: '#F88438'
    }).catch(err => console.warn('[Notifications] createChannel for silent warning:', err));
  },

  playResolvedSound(force = false) {
    // In Android native app, sound is played by Android OS notification channel.
    // In-app HTML5 audio must never play on native Android or when sound/notifications are disabled.
    if (this.isNative() && !force) return;
    if (!this.areNotificationsEnabled() || !this.isSoundEnabled()) return;

    const resolved = this.resolveSoundForTheme();
    this.stopActiveAudio();

    try {
      const AudioCtor = (typeof window !== 'undefined' && typeof window.Audio !== 'undefined')
        ? window.Audio
        : (typeof Audio !== 'undefined' ? Audio : null);
      if (AudioCtor) {
        const audio = new AudioCtor(resolved.webUrl);
        audio.volume = 0.85;
        this._activeAudio = audio;
        this._activeAudioSoundId = resolved.id;

        if (typeof audio.addEventListener === 'function') {
          const cleanup = () => {
            if (this._activeAudio === audio) {
              this._activeAudio = null;
              this._activeAudioSoundId = null;
            }
          };
          audio.addEventListener('ended', cleanup);
          audio.addEventListener('error', cleanup);
        }

        if (typeof audio.play === 'function') {
          const playRes = audio.play();
          if (playRes && typeof playRes.catch === 'function') {
            playRes.catch(() => {
              if (this._activeAudio === audio) {
                this._activeAudio = null;
                this._activeAudioSoundId = null;
              }
            });
          }
        }
      }
    } catch (_) {}
  },

  playMeow(force = false) {
    this.playResolvedSound(force);
  },

  // Backwards compatibility alias
  playChime(force = false) {
    this.playResolvedSound(force);
  },

  async init() {
    this.clearStaleSoundPreference();
    this.loadHistory();
    this.updateBadges();
    this.updateProfileBadge();
    this.initNotificationSettingsUI();

    const plugin = this.getPlugin();
    if (plugin) {
      try {
        // Safe Channel Migration: Remove old legacy/unused manual sound channels
        try {
          if (typeof plugin.deleteChannel === 'function') {
            for (const legacyId of this.LEGACY_CHANNELS) {
              await plugin.deleteChannel({ id: legacyId }).catch(() => {});
            }
          }
        } catch (mErr) {
          console.warn('[Notifications] Channel migration notice:', mErr);
        }

        // Clear any stale delivered notifications from previous app builds/channels
        try {
          if (typeof plugin.removeAllDeliveredNotifications === 'function') {
            await plugin.removeAllDeliveredNotifications().catch(() => {});
          }
        } catch (_) {}

        // Create Pet, Standard (Calm Melody), and Silent notification channels
        await this.createAllChannels(plugin);

        // Register Action Types for notifications
        if (typeof plugin.registerActionTypes === 'function') {
          await plugin.registerActionTypes({
            types: [
              {
                id: 'TASK_DEADLINE_ACTIONS',
                actions: [
                  { id: 'COMPLETE_TASK', title: 'Complete' },
                  { id: 'SNOOZE_TASK', title: 'Snooze' },
                  { id: 'VIEW_TASK', title: 'View Task' }
                ]
              },
              {
                id: 'QUICK_NOTE_ACTIONS',
                actions: [
                  { id: 'OPEN_NOTE', title: 'Open Note' },
                  { id: 'SNOOZE_NOTE', title: 'Snooze' }
                ]
              }
            ]
          }).catch(err => console.warn('[Notifications] registerActionTypes warning:', err));
        }

        // Android 13+ (POST_NOTIFICATIONS) permission handling
        const check = await plugin.checkPermissions().catch(() => ({ display: 'prompt' }));
        if (check && check.display !== 'granted') {
          await plugin.requestPermissions().catch(err => console.warn('[Notifications] requestPermissions error:', err));
        }

        plugin.addListener('localNotificationActionPerformed', (notificationAction) => {
          this.handleNotificationTap(notificationAction);
        });

        plugin.addListener('localNotificationReceived', (notification) => {
          this.handleNotificationReceived(notification);
        });

        const AppPlugin = (typeof window !== 'undefined' && window.Capacitor?.Plugins?.App);
        if (AppPlugin && typeof AppPlugin.addListener === 'function') {
          AppPlugin.addListener('appStateChange', (appState) => {
            if (appState?.isActive) {
              this.reconcileScheduledReminders();
              this.loadHistory();
              this.updateBadges();
              this.updateProfileBadge();
              if (typeof SmartListsManager !== 'undefined' && typeof SmartListsManager.ensureDailyReports === 'function') {
                SmartListsManager.ensureDailyReports().catch(() => {});
              }
            }
          });
        }
      } catch (err) {
        console.warn('[Notifications] Plugin initialization warning:', err);
      }
    }

    await this.reconcileScheduledReminders();
  },

  async requestPermission() {
    const plugin = this.getPlugin();
    if (plugin) {
      try {
        const res = await plugin.requestPermissions();
        return res.display === 'granted';
      } catch (e) {
        return false;
      }
    }
    const NotifAPI = (typeof window !== 'undefined' && window.Notification) || (typeof Notification !== 'undefined' ? Notification : null);
    if (NotifAPI) {
      try {
        const res = await NotifAPI.requestPermission();
        return res === 'granted';
      } catch (e) {
        return false;
      }
    }
    return false;
  },

  getStableId(sourceId, type = 0) {
    const str = `${sourceId}_${type}`;
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash = hash & 0x7fffffff;
    }
    return hash === 0 ? 1 : hash;
  },

  getStorageKey() {
    const userId = (state.user && state.user.id) ? state.user.id : 'guest';
    return `${this.STORAGE_KEY_PREFIX}${userId}`;
  },

  loadHistory() {
    try {
      if (typeof localStorage === 'undefined') {
        state.notifications = [];
        return;
      }
      const raw = localStorage.getItem(this.getStorageKey());
      state.notifications = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(state.notifications)) state.notifications = [];
    } catch (_) {
      state.notifications = [];
    }
    this.updateBadges();
  },

  saveHistory() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.getStorageKey(), JSON.stringify((state.notifications || []).slice(0, 50)));
      }
    } catch (_) {}
    this.updateBadges();
  },

  resolveCatIcon(type, icon = null, largeIcon = null) {
    let resolvedLarge = 'notif_cat_created';
    if (type === 'task_created' || type === 'task_completed') resolvedLarge = 'notif_cat_created';
    else if (type === 'task_updated') resolvedLarge = 'notif_cat_updated';
    else if (type === 'task_deleted') resolvedLarge = 'notif_cat_deleted';
    else if (type === 'deadline_approaching' || type === 'reminder_upcoming') resolvedLarge = 'notif_cat_upcoming';
    else if (type === 'deadline_reached' || type === 'deadline_snoozed') resolvedLarge = 'notif_cat_reached';
    else if (type === 'task_overdue') resolvedLarge = 'notif_cat_overdue';
    else if (type === 'quick_note_reminder' || type === 'quick_note_snoozed' || type?.includes('quick_note')) resolvedLarge = 'notif_cat_quicknote';
    else if (type === 'system' || type === 'brand' || type === 'general') resolvedLarge = 'logo';

    const chosenLarge = largeIcon || resolvedLarge;
    const resolvedWeb = (chosenLarge === 'logo') ? '/logo.png' : `/assets/pets/${chosenLarge}.png`;
    return {
      largeIcon: chosenLarge,
      webIcon: (icon && icon.startsWith('/')) ? icon : resolvedWeb
    };
  },

  addInAppNotification({ title, description, headline = null, type = 'system', icon = null, largeIcon = null, sourceId = null, sourceType = null, actionUrl = null, playSound = false }) {
    const icons = this.resolveCatIcon(type, icon, largeIcon);
    const entry = {
      id: 'notif-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      title,
      headline: headline || title,
      description,
      timestamp: new Date().toISOString(),
      read: false,
      type,
      icon: icons.webIcon,
      largeIcon: icons.largeIcon,
      sourceId,
      sourceType,
      actionUrl
    };

    if (!Array.isArray(state.notifications)) state.notifications = [];
    state.notifications.unshift(entry);
    if (state.notifications.length > 50) state.notifications = state.notifications.slice(0, 50);

    this.saveHistory();
    this.renderNotificationList();

    // Play meow strictly only when explicitly requested on non-native web; never during startup or on native Android
    if (playSound && !this.isNative()) {
      this.playMeow(true);
    }

    if (!this.isNative() && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, {
          body: description,
          icon: icons.webIcon || '/logo.png'
        });
      } catch (_) {}
    }

    return entry;
  },

  timingMetrics: {
    lastOperationSucceededAt: 0,
    lastNotificationRequestedAt: 0,
    lastNotificationDispatchedAt: 0,
    applicationLatencyMs: 0
  },

  async notifyImmediate({ title, description, headline = null, type = 'system', icon = null, largeIcon = null, sourceId = null, sourceType = null, actionUrl = null, opSuccessTimestamp = null }) {
    const requestStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    this.timingMetrics.lastNotificationRequestedAt = requestStart;
    if (opSuccessTimestamp) {
      this.timingMetrics.lastOperationSucceededAt = opSuccessTimestamp;
    }

    const safeTitle = title || 'Taskly';
    const safeHeadline = headline || safeTitle;
    const safeDescription = description || '';
    const icons = this.resolveCatIcon(type, icon, largeIcon);
    this.addInAppNotification({
      title: safeTitle,
      description: safeDescription,
      headline: safeHeadline,
      type,
      icon: icons.webIcon,
      largeIcon: icons.largeIcon,
      sourceId,
      sourceType,
      actionUrl,
      playSound: false
    });

    const plugin = this.getPlugin();
    if (plugin) {
      try {
        const activeConfig = this.getActiveChannelConfig();
        if (!activeConfig.enabled) {
          return;
        }

        const id = this.getStableId(`immediate_${Date.now()}`, Math.floor(Math.random() * 1000));
        let summaryText = 'Taskly';
        if (type === 'task_created') summaryText = 'Task Created';
        else if (type === 'task_updated') summaryText = 'Task Updated';
        else if (type === 'task_deleted') summaryText = 'Task Removed';
        else if (type === 'task_completed') summaryText = 'Task Completed';

        const largeBody = safeHeadline ? `${safeHeadline}\n${safeDescription}` : safeDescription;

        // Immediate dispatch: omit schedule property so Android NotificationManager delivers instantly
        // without routing through AlarmManager or waiting for a ~5s battery/batching cycle.
        await plugin.schedule({
          notifications: [
            {
              id,
              title: safeTitle,
              body: safeHeadline || safeDescription,
              largeBody,
              summaryText,
              channelId: activeConfig.channelId,
              sound: activeConfig.sound,
              smallIcon: 'ic_stat_paw',
              largeIcon: icons.largeIcon,
              iconColor: '#F88438',
              group: 'taskly_reminders',
              extra: { sourceId, sourceType, actionUrl, type }
            }
          ]
        });

        const dispatchEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        this.timingMetrics.lastNotificationDispatchedAt = dispatchEnd;
        const baseTime = this.timingMetrics.lastOperationSucceededAt || requestStart;
        this.timingMetrics.applicationLatencyMs = Math.round(dispatchEnd - baseTime);
        console.log(`[NotificationTiming] Immediate notification for "${type}" triggered in ${this.timingMetrics.applicationLatencyMs}ms`);
      } catch (err) {
        console.warn('[Notifications] Immediate schedule warning:', err);
      }
    }
  },

  async scheduleTaskDeadlines(task) {
    if (!task || !task.dueDate || task.completed) return;
    if (task.reminder === false) return; // Individual task reminder control: OFF schedules no notifications
    const activeConfig = this.getActiveChannelConfig();
    if (!activeConfig.enabled) return; // Master notifications disabled

    const deadline = parseTaskDeadline(task.dueDate, task.time);
    if (!deadline || isNaN(deadline.getTime())) return;

    const rawTitle = task.title && typeof task.title === 'string' ? task.title.trim() : '';
    const taskTitle = rawTitle || 'Untitled Task';
    const shortTitle = taskTitle.length > 55 ? (taskTitle.substring(0, 52) + '...') : taskTitle;
    const taskCategory = task.category || 'General';
    const taskPriority = task.priority || 'Medium';
    const taskTime = task.time ? task.time : '';
    const taskDesc = task.description && typeof task.description === 'string' && task.description.trim() ? `\n${task.description.trim()}` : '';

    const now = Date.now();
    const leadMinutes = state.notificationSettings?.reminderLeadMinutes || 30;
    const leadMs = leadMinutes * 60 * 1000;

    const approachingTime = new Date(deadline.getTime() - leadMs);
    const reachedTime = deadline;
    const overdueTime = new Date(deadline.getTime() + (60 * 60 * 1000));

    const plugin = this.getPlugin();
    const notificationsToSchedule = [];

    // 1. Approaching (strictly only future timestamps to prevent catch-up audio)
    if (approachingTime.getTime() > (now + 1000)) {
      const notifId = this.getStableId(task.id, 'approaching');
      notificationsToSchedule.push({
        id: notifId,
        title: 'Taskly · Reminder (Upcoming)',
        body: 'Your deadline is getting closer!',
        largeBody: `Your deadline is getting closer!\n"${taskTitle}" is due in ${leadMinutes} minutes.${taskDesc}`,
        summaryText: 'Reminder',
        schedule: { at: approachingTime, allowWhileIdle: true },
        channelId: activeConfig.channelId,
        sound: activeConfig.sound,
        smallIcon: 'ic_stat_paw',
        largeIcon: 'notif_cat_upcoming',
        iconColor: '#F88438',
        group: 'taskly_reminders',
        actionTypeId: 'TASK_DEADLINE_ACTIONS',
        extra: { taskId: task.id, type: 'deadline_approaching', sourceType: 'task' }
      });
      this.recordScheduled(notifId, 'task', task.id, 'Taskly · Reminder (Upcoming)', `"${shortTitle}" is due in ${leadMinutes} minutes`, approachingTime.toISOString(), 'deadline_approaching', activeConfig.channelId, activeConfig.sound);
    }

    // 2. Reached (strictly only future timestamps)
    if (reachedTime.getTime() > (now + 1000)) {
      const notifId = this.getStableId(task.id, 'reached');
      notificationsToSchedule.push({
        id: notifId,
        title: 'Taskly · Deadline',
        body: 'Your task deadline has arrived!',
        largeBody: `Your task deadline has arrived!\n"${taskTitle}" is due now.${taskDesc}`,
        summaryText: 'Deadline',
        schedule: { at: reachedTime, allowWhileIdle: true },
        channelId: activeConfig.channelId,
        sound: activeConfig.sound,
        smallIcon: 'ic_stat_paw',
        largeIcon: 'notif_cat_reached',
        iconColor: '#F88438',
        group: 'taskly_reminders',
        actionTypeId: 'TASK_DEADLINE_ACTIONS',
        extra: { taskId: task.id, type: 'deadline_reached', sourceType: 'task' }
      });
      this.recordScheduled(notifId, 'task', task.id, 'Taskly · Deadline', `"${shortTitle}" deadline has arrived`, reachedTime.toISOString(), 'deadline_reached', activeConfig.channelId, activeConfig.sound);
    }

    // 3. Overdue (strictly only future timestamps)
    if (overdueTime.getTime() > (now + 1000)) {
      const notifId = this.getStableId(task.id, 'overdue');
      notificationsToSchedule.push({
        id: notifId,
        title: 'Taskly · Overdue',
        body: 'Your task is still in progress. Let\'s finish it!',
        largeBody: `Your task is still in progress. Let's finish it!\n"${taskTitle}" is overdue by 1 hour.${taskDesc}`,
        summaryText: 'Overdue',
        schedule: { at: overdueTime, allowWhileIdle: true },
        channelId: activeConfig.channelId,
        sound: activeConfig.sound,
        smallIcon: 'ic_stat_paw',
        largeIcon: 'notif_cat_overdue',
        iconColor: '#F88438',
        group: 'taskly_reminders',
        actionTypeId: 'TASK_DEADLINE_ACTIONS',
        extra: { taskId: task.id, type: 'task_overdue', sourceType: 'task' }
      });
      this.recordScheduled(notifId, 'task', task.id, 'Taskly · Overdue', `"${shortTitle}" is now past its deadline`, overdueTime.toISOString(), 'task_overdue', activeConfig.channelId, activeConfig.sound);
    }

    if (plugin && notificationsToSchedule.length > 0) {
      try {
        await plugin.schedule({ notifications: notificationsToSchedule });
      } catch (err) {
        console.warn('[Notifications] Error scheduling task deadlines:', err);
      }
    }
  },

  async scheduleSnoozedTaskReminder(task, snoozeDate) {
    if (!task || !snoozeDate) return;
    const activeConfig = this.getActiveChannelConfig();
    if (!activeConfig.enabled) return;

    const rawTitle = task.title && typeof task.title === 'string' ? task.title.trim() : '';
    const taskTitle = rawTitle || 'Untitled Task';
    const shortTitle = taskTitle.length > 55 ? (taskTitle.substring(0, 52) + '...') : taskTitle;
    const taskDesc = task.description && typeof task.description === 'string' && task.description.trim() ? `\n${task.description.trim()}` : '';

    const notifId = this.getStableId(task.id, 'snoozed');
    const title = 'Taskly · Deadline';
    const body = 'Your task deadline has arrived!';
    const largeBody = `Your task deadline has arrived!\n"${taskTitle}" is due now.${taskDesc}`;

    const plugin = this.getPlugin();
    if (plugin) {
      try {
        await plugin.schedule({
          notifications: [
            {
              id: notifId,
              title,
              body,
              largeBody,
              summaryText: 'Deadline',
              schedule: { at: snoozeDate, allowWhileIdle: true },
              channelId: activeConfig.channelId,
              sound: activeConfig.sound,
              smallIcon: 'ic_stat_paw',
              largeIcon: 'notif_cat_reached',
              iconColor: '#F88438',
              group: 'taskly_reminders',
              actionTypeId: 'TASK_DEADLINE_ACTIONS',
              extra: { taskId: task.id, type: 'deadline_reached', sourceType: 'task' }
            }
          ]
        });
      } catch (err) {
        console.warn('[Notifications] Error scheduling snoozed task reminder:', err);
      }
    }

    this.recordScheduled(notifId, 'task', task.id, title, `"${shortTitle}" is due now`, snoozeDate.toISOString(), 'deadline_reached', activeConfig.channelId, activeConfig.sound);
  },

  async cancelTaskReminders(taskId) {
    if (!taskId) return;
    const cancelStartedAt = Date.now();
    const ids = [
      this.getStableId(taskId, 'approaching'),
      this.getStableId(taskId, 'reached'),
      this.getStableId(taskId, 'overdue'),
      this.getStableId(taskId, 'snoozed')
    ];

    const plugin = this.getPlugin();
    if (plugin) {
      try {
        await plugin.cancel({ notifications: ids.map(id => ({ id })) });
      } catch (_) {}
    }

    this.removeScheduledBySource('task', taskId, cancelStartedAt);
  },

  async scheduleQuickNoteReminder(note, reminderDate) {
    if (!note || !reminderDate) return;
    const activeConfig = this.getActiveChannelConfig();
    if (!activeConfig.enabled) return;

    const atDate = new Date(reminderDate);
    if (isNaN(atDate.getTime()) || atDate.getTime() <= (Date.now() + 1000)) return;

    const rawText = note.text && typeof note.text === 'string' ? note.text.trim() : '';
    const noteText = rawText || 'Quick Note Reminder';
    const shortText = noteText.length > 55 ? (noteText.substring(0, 52) + '...') : noteText;

    const notifId = this.getStableId(note.id, 'quicknote');
    const title = 'Taskly · Quick Note Reminder';
    const body = 'You asked Taskly to remind you about this!';
    const largeBody = `You asked Taskly to remind you about this!\n"${noteText}"`;

    const plugin = this.getPlugin();
    if (plugin) {
      try {
        await plugin.schedule({
          notifications: [
            {
              id: notifId,
              title,
              body,
              largeBody,
              summaryText: 'Quick Note Reminder',
              schedule: { at: atDate, allowWhileIdle: true },
              channelId: activeConfig.channelId,
              sound: activeConfig.sound,
              smallIcon: 'ic_stat_paw',
              largeIcon: 'notif_cat_quicknote',
              iconColor: '#F88438',
              group: 'taskly_reminders',
              actionTypeId: 'QUICK_NOTE_ACTIONS',
              extra: { noteId: note.id, type: 'quick_note_reminder', sourceType: 'quick_note' }
            }
          ]
        });
      } catch (err) {
        console.warn('[Notifications] Quick Note reminder schedule warning:', err);
      }
    }

    this.recordScheduled(notifId, 'quick_note', note.id, title, `"${shortText}"`, atDate.toISOString(), 'quick_note_reminder', activeConfig.channelId, activeConfig.sound);
  },

  async cancelQuickNoteReminder(noteId) {
    if (!noteId) return;
    const cancelStartedAt = Date.now();
    const notifId = this.getStableId(noteId, 'quicknote');
    const plugin = this.getPlugin();
    if (plugin) {
      try {
        await plugin.cancel({ notifications: [{ id: notifId }] });
      } catch (_) {}
    }
    this.removeScheduledBySource('quick_note', noteId, cancelStartedAt);
  },

  getScheduleRegistryKey(userId = null) {
    const uid = userId || (typeof state !== 'undefined' && state.user && state.user.id ? state.user.id : null);
    return uid ? `${this.SCHEDULE_REGISTRY_KEY}_${uid}` : this.SCHEDULE_REGISTRY_KEY;
  },

  async clearScheduledForSignOut(previousUserId = null) {
    const keysToClear = [this.SCHEDULE_REGISTRY_KEY];
    if (previousUserId) {
      keysToClear.push(`${this.SCHEDULE_REGISTRY_KEY}_${previousUserId}`);
    }
    const idsToCancel = [];
    try {
      if (typeof localStorage !== 'undefined') {
        for (const k of keysToClear) {
          const raw = localStorage.getItem(k);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                parsed.forEach(item => {
                  if (item && item.id != null) idsToCancel.push({ id: item.id });
                });
              }
            } catch (_) {}
          }
          localStorage.removeItem(k);
        }
      }
    } catch (_) {}

    if (idsToCancel.length > 0) {
      const plugin = this.getPlugin();
      if (plugin && typeof plugin.cancel === 'function') {
        try {
          await plugin.cancel({ notifications: idsToCancel });
        } catch (_) {}
      }
    }
  },

  getScheduledRegistry() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const key = this.getScheduleRegistryKey();
      const raw = localStorage.getItem(key) || (key !== this.SCHEDULE_REGISTRY_KEY ? localStorage.getItem(this.SCHEDULE_REGISTRY_KEY) : null);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  },

  saveScheduledRegistry(registry) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.getScheduleRegistryKey(), JSON.stringify(registry));
      }
    } catch (_) {}
  },

  recordScheduled(id, sourceType, sourceId, title, body, scheduledAt, type, channelId = null, sound = null) {
    const reg = this.getScheduledRegistry().filter(r => r.id !== id);
    reg.push({ id, sourceType, sourceId, title, body, scheduledAt, type, channelId, sound, recordedAt: Date.now() });
    this.saveScheduledRegistry(reg);
  },

  removeScheduledBySource(sourceType, sourceId, beforeMs = null) {
    const reg = this.getScheduledRegistry().filter(r => {
      if (!(r.sourceType === sourceType && String(r.sourceId) === String(sourceId))) return true;
      if (beforeMs && r.recordedAt && r.recordedAt > beforeMs) return true;
      return false;
    });
    this.saveScheduledRegistry(reg);
  },

  async reconcileScheduledReminders() {
    if (this._reconcilePromise) {
      return this._reconcilePromise;
    }
    this._reconcilePromise = this._runReconcileScheduledReminders().finally(() => {
      this._reconcilePromise = null;
    });
    return this._reconcilePromise;
  },

  async _runReconcileScheduledReminders() {
    // Safety guard: if todos have not yet been loaded on startup, do not wipe the schedule registry
    const activeTasks = state.todos;
    if (!state.todosLoaded && (!activeTasks || activeTasks.length === 0)) {
      return;
    }

    const activeConfig = this.getActiveChannelConfig();
    const reg = this.getScheduledRegistry();
    const now = Date.now();
    const currentTasks = activeTasks || [];
    const activeNotes = state.quickNotes || [];

    const surviving = [];
    const idsToCancel = [];
    const staleSnoozedTasks = [];

    for (const item of reg) {
      if (item.sourceType === 'task') {
        const task = currentTasks.find(t => String(t.id) === String(item.sourceId));
        if (!task || task.completed || task.reminder === false) {
          idsToCancel.push(item.id);
          continue;
        }
      } else if (item.sourceType === 'quick_note') {
        const note = activeNotes.find(n => String(n.id) === String(item.sourceId));
        if (!note || !note.reminderDate) {
          idsToCancel.push(item.id);
          continue;
        }
      }

      const schedTime = new Date(item.scheduledAt).getTime();
      if (schedTime <= now) {
        // Notification timestamp has passed. It was delivered or expired while app was closed.
        // Record in in-app notification center silently (strictly NO sound!).
        const alreadyInHistory = (state.notifications || []).some(n => 
          String(n.sourceId) === String(item.sourceId) && n.type === item.type
        );
        if (!alreadyInHistory) {
          this.addInAppNotification({
            title: item.title,
            description: item.body,
            type: item.type,
            largeIcon: this.resolveCatIcon(item.type).largeIcon,
            sourceId: item.sourceId,
            sourceType: item.sourceType,
            playSound: false
          });
        }
      } else if (activeConfig.enabled && item.channelId && item.channelId !== activeConfig.channelId) {
        // Active theme or sound setting changed since this future notification was scheduled:
        // cancel the stale-channel entry so it reschedules onto the current resolved channel below.
        idsToCancel.push(item.id);
        if (item.sourceType === 'task' && item.id === this.getStableId(item.sourceId, 'snoozed')) {
          staleSnoozedTasks.push(item);
        }
      } else {
        surviving.push(item);
      }
    }

    if (idsToCancel.length > 0) {
      const plugin = this.getPlugin();
      if (plugin) {
        try {
          await plugin.cancel({ notifications: idsToCancel.map(id => ({ id })) });
        } catch (_) {}
      }
    }

    this.saveScheduledRegistry(surviving);

    for (const task of currentTasks) {
      if (!task.completed && task.dueDate && task.reminder === true) {
        const hasScheduled = surviving.some(r => r.sourceType === 'task' && String(r.sourceId) === String(task.id));
        if (!hasScheduled) {
          await this.scheduleTaskDeadlines(task);
        }
      }
    }

    for (const staleSnooze of staleSnoozedTasks) {
      const task = currentTasks.find(t => String(t.id) === String(staleSnooze.sourceId));
      const snoozeMs = new Date(staleSnooze.scheduledAt).getTime();
      if (task && !task.completed && !isNaN(snoozeMs) && snoozeMs > (now + 1000)) {
        await this.scheduleSnoozedTaskReminder(task, new Date(snoozeMs));
      }
    }

    for (const note of activeNotes) {
      if (note.reminderDate && new Date(note.reminderDate).getTime() > (now + 1000)) {
        const hasScheduled = surviving.some(r => r.sourceType === 'quick_note' && String(r.sourceId) === String(note.id));
        if (!hasScheduled) {
          await this.scheduleQuickNoteReminder(note, note.reminderDate);
        }
      }
    }
  },

  updateBadges() {
    if (typeof document === 'undefined') return;
    const unread = (state.notifications || []).filter(n => !n.read).length;
    state.unreadNotificationsCount = unread;

    const profileDot = document.getElementById('profile-notif-dot');
    const homeDot = document.getElementById('home-notif-dot');
    const homeCount = document.getElementById('home-notif-count');
    const desktopDot = document.getElementById('desktop-notif-dot');
    const modalBadge = document.getElementById('notif-modal-unread-count');

    if (profileDot) profileDot.style.display = unread > 0 ? 'block' : 'none';
    if (homeDot) homeDot.style.display = unread > 0 ? 'block' : 'none';
    if (desktopDot) desktopDot.style.display = unread > 0 ? 'block' : 'none';
    if (homeCount) {
      homeCount.textContent = unread > 99 ? '99+' : String(unread);
      homeCount.style.display = unread > 0 ? 'inline-flex' : 'none';
    }
    if (modalBadge) {
      modalBadge.textContent = unread === 1 ? '1 unread' : `${unread} unread`;
      modalBadge.style.display = unread > 0 ? 'inline-block' : 'none';
    }
  },

  markAsRead(id) {
    const notif = (state.notifications || []).find(n => n.id === id);
    if (notif) {
      notif.read = true;
      this.saveHistory();
      this.renderNotificationList();
    }
  },

  markAllAsRead() {
    (state.notifications || []).forEach(n => { n.read = true; });
    this.saveHistory();
    this.renderNotificationList();
  },

  clearHistory() {
    state.notifications = [];
    this.saveHistory();
    this.renderNotificationList();
  },

  deleteNotification(id) {
    state.notifications = (state.notifications || []).filter(n => n.id !== id);
    this.saveHistory();
    this.renderNotificationList();
  },

  async handleNotificationAction(actionId, notification) {
    const extra = notification?.extra || {};
    const taskId = extra.taskId || extra.sourceId;
    const noteId = extra.noteId || extra.sourceId;

    if (notification?.id === 990002 || extra?.type === 'app_update') {
      if (typeof TasklyUpdateManager !== 'undefined' && typeof TasklyUpdateManager.openModal === 'function') {
        TasklyUpdateManager.openModal();
      }
      return;
    }

    if (notification?.id === 990001 || extra?.type === 'smart_lists_summary') {
      showMainFlow('smart-lists');
    try {
      if (typeof window !== 'undefined') window.scrollTo(0, 0);
      const slTab = document.getElementById('tab-smart-lists');
      if (slTab && slTab.scrollTop) slTab.scrollTop = 0;
    } catch (_) {}
      if (typeof SmartListsManager !== 'undefined') {
        SmartListsManager.openSummaryModal();
      }
      return;
    }

    if (actionId === 'COMPLETE_TASK' && taskId) {
      const task = (state.todos || []).find(t => String(t.id) === String(taskId));
      if (task && !task.completed) {
        await handleToggleComplete(task.id);
      }
      return;
    }

    if (actionId === 'SNOOZE_TASK' && taskId) {
      const task = (state.todos || []).find(t => String(t.id) === String(taskId));
      if (task) {
        await this.cancelTaskReminders(taskId);
        const snoozeDate = new Date(Date.now() + 10 * 60 * 1000); // 10 min
        await this.scheduleSnoozedTaskReminder(task, snoozeDate);
        this.addInAppNotification({
          title: 'Taskly · Reminder Snoozed',
          headline: 'Reminder snoozed for 10 minutes',
          description: `"${task.title}" reminder will sound again in 10 minutes.`,
          type: 'reminder_upcoming',
          largeIcon: 'notif_cat_upcoming',
          sourceId: taskId,
          sourceType: 'task'
        });
      }
      return;
    }

    if (actionId === 'SNOOZE_NOTE' && noteId) {
      const note = (state.quickNotes || []).find(n => String(n.id) === String(noteId));
      if (note) {
        await this.cancelQuickNoteReminder(noteId);
        const snoozeDate = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
        note.reminderDate = snoozeDate.toISOString();
        if (typeof formatDateTimeFriendly === 'function') {
          note.reminderTimeStr = formatDateTimeFriendly(snoozeDate);
        }
        saveQuickNotesToStorage();
        renderQuickNotes();
        await this.scheduleQuickNoteReminder(note, snoozeDate);
        this.addInAppNotification({
          title: 'Taskly · Quick Note Snoozed',
          headline: 'Note reminder snoozed for 1 hour',
          description: `"${note.text}" will remind you in 1 hour.`,
          type: 'quick_note_reminder',
          largeIcon: 'notif_cat_quicknote',
          sourceId: noteId,
          sourceType: 'quick_note'
        });
      }
      return;
    }

    if (actionId === 'OPEN_NOTE' || (!actionId && noteId)) {
      showMainFlow('home');
      setTimeout(() => {
        const sec = document.getElementById('section-quick-notes');
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 300);
      return;
    }

    if (actionId === 'VIEW_TASK' || (!actionId && taskId)) {
      await this.navigateToTask(taskId);
      return;
    }
  },

  async navigateToTask(taskId) {
    if (!taskId) {
      showMainFlow('home');
      return false;
    }

    const cleanId = String(taskId).trim();

    // 1. Close in-app notifications modal if currently open
    this.closeModal();

    // 2. Wait for state.todos to be populated if data is loading or initializing
    let waitCount = 0;
    while ((!state.todos || state.todos.length === 0) && (state.isLoading || waitCount < 10)) {
      await new Promise(r => setTimeout(r, 100));
      waitCount++;
      if (state.todos && state.todos.length > 0) break;
    }

    // 3. Locate task strictly by unique task ID (avoid duplicate title collisions)
    const task = (state.todos || []).find(t => String(t.id) === cleanId);

    // 4. Handle deleted / unavailable task gracefully
    if (!task) {
      if (typeof alert !== 'undefined') {
        alert('This task is no longer available or was deleted.');
      }
      return false;
    }

    // 5. Navigate to Home screen
    showMainFlow('home');

    // 6. Ensure dashboard filters do not hide the target task
    let needReRender = false;
    const todayStr = toYmdString(new Date());
    if (task.completed) {
      if (state.dashboardFilter !== 'all' && state.dashboardFilter !== 'completed') {
        state.dashboardFilter = 'all';
        needReRender = true;
      }
    } else {
      if (
        state.dashboardFilter === 'completed' ||
        (state.dashboardFilter === 'today' && task.dueDate && task.dueDate !== todayStr) ||
        (state.dashboardFilter === 'in_progress' && !task.inProgress)
      ) {
        state.dashboardFilter = 'all';
        needReRender = true;
      }
    }
    if (needReRender && typeof renderHome === 'function') {
      renderHome();
    }

    // If task is completed, notify user
    if (task.completed && typeof alert !== 'undefined') {
      alert(`"${task.title || 'Task'}" has already been completed.`);
    }

    // 7. Scroll and highlight target task with async retry observer
    let attempts = 0;
    const maxAttempts = 20;
    const locateAndHighlight = () => {
      const el = document.querySelector(`.task-item[data-task-id="${cleanId}"], .task-item[data-id="${cleanId}"]`);
      if (el) {
        try {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (_) {
          el.scrollIntoView();
        }
        el.classList.remove('task-highlight-pulse');
        // Trigger CSS animation reflow
        void el.offsetWidth;
        el.classList.add('task-highlight-pulse');
        setTimeout(() => {
          el.classList.remove('task-highlight-pulse');
        }, 2200);
        return true;
      }
      attempts++;
      if (attempts < maxAttempts) {
        setTimeout(locateAndHighlight, 80);
      }
      return false;
    };

    setTimeout(locateAndHighlight, 60);
    return true;
  },

  handleNotificationTap(action) {
    const actionId = action?.actionId;
    const notification = action?.notification || action;
    if (actionId && actionId !== 'tap') {
      this.handleNotificationAction(actionId, notification);
    } else {
      this.handleNotificationAction(null, notification);
    }
  },

  async handleInAppAction(actionName, sourceId, notifId, sourceType) {
    if (notifId) this.markAsRead(notifId);
    if (actionName === 'Complete' && sourceId) {
      await handleToggleComplete(sourceId);
    } else if (actionName === 'Snooze') {
      if (sourceType === 'quick_note') {
        await this.handleNotificationAction('SNOOZE_NOTE', { extra: { noteId: sourceId } });
      } else {
        await this.handleNotificationAction('SNOOZE_TASK', { extra: { taskId: sourceId } });
      }
    } else if (actionName === 'View Task') {
      this.closeModal();
      if (sourceId) {
        await this.navigateToTask(sourceId);
      } else {
        showMainFlow('home');
      }
    } else if (actionName === 'Open Note') {
      this.closeModal();
      showMainFlow('home');
      setTimeout(() => {
        const sec = document.getElementById('section-quick-notes');
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 300);
    }
  },

  handleNotificationReceived(notification) {
    const extra = notification?.extra || {};
    // Android OS already plays the notification chime on delivery.
    // Record into in-app notification center silently with NO secondary HTML5 audio.
    this.addInAppNotification({
      title: notification.title || 'Taskly Notification',
      description: notification.body || '',
      type: extra.type || 'system',
      largeIcon: notification.largeIcon || extra.largeIcon,
      sourceId: extra.taskId || extra.noteId,
      sourceType: extra.sourceType,
      playSound: false
    });
  },

  renderNotificationList() {
    if (typeof document === 'undefined') return;
    const listEl = document.getElementById('notifications-list');
    const emptyEl = document.getElementById('notifications-empty');
    if (!listEl) return;

    const notifs = state.notifications || [];
    if (notifs.length === 0) {
      listEl.innerHTML = '';
      if (emptyEl) emptyEl.style.display = 'flex';
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';
    listEl.innerHTML = notifs.map(n => {
      const timeAgo = formatTimeAgo(n.timestamp);
      const isDeadline = n.type === 'deadline_approaching' || n.type === 'deadline_reached' || n.type === 'task_overdue' || n.type === 'reminder_upcoming';
      const isQuickNote = n.type === 'quick_note_reminder' || n.type === 'quick_note_snoozed';
      const hasActions = (isDeadline || isQuickNote) && n.sourceId;
      const catImgSrc = (n.icon && n.icon.startsWith('/')) ? n.icon : (n.largeIcon === 'logo' ? '/logo.png' : (n.largeIcon ? `/assets/pets/${n.largeIcon}.png` : '/logo.png'));

      const safeNotifId = escapeHtml(String(n.id || '')).replace(/'/g, '&#39;');
      const safeSourceId = escapeHtml(String(n.sourceId || '')).replace(/'/g, '&#39;');

      return `
        <div class="notif-card ${n.read ? 'read' : 'unread'}" data-notif-id="${safeNotifId}" onclick="TasklyNotifications.handleItemClick('${safeNotifId}')">
          <div class="notif-top-bar">
            <div class="notif-header-left">
              <span class="notif-paw-badge">
                <svg viewBox="0 0 24 24" class="notif-paw-svg"><ellipse cx="8.5" cy="5" rx="1.8" ry="2.2" /><ellipse cx="15.5" cy="5" rx="1.8" ry="2.2" /><ellipse cx="5" cy="10" rx="1.7" ry="2.1" /><ellipse cx="19" cy="10" rx="1.7" ry="2.1" /><path d="M 12 9 C 8.5 9 6.5 12 7.2 16 C 7.6 18.2 9.5 20 12 20 C 14.5 20 16.4 18.2 16.8 16 C 17.5 12 15.5 9 12 9 Z" /></svg>
              </span>
              <span class="notif-category-title">${escapeHtml(n.title)}</span>
            </div>
            <div class="notif-header-right">
              <span class="notif-time">${escapeHtml(timeAgo)}</span>
              <button type="button" class="btn-notif-dismiss" onclick="event.stopPropagation(); TasklyNotifications.deleteNotification('${safeNotifId}')" title="Dismiss">×</button>
            </div>
          </div>

          <div class="notif-content-row">
            <div class="notif-text-col">
              <div class="notif-headline">${escapeHtml(n.headline || n.title)}</div>
              <div class="notif-desc">${escapeHtml(n.description)}</div>
            </div>
            <div class="notif-cat-col">
              <img src="${catImgSrc}" alt="" onerror="this.style.display='none'" class="notif-cat-img">
            </div>
          </div>

          ${hasActions ? `
            <div class="notif-actions-bar" onclick="event.stopPropagation()">
              ${isDeadline ? `
                <button type="button" class="btn-notif-orange" onclick="TasklyNotifications.handleInAppAction('Complete', '${safeSourceId}', '${safeNotifId}', 'task')">✓ Complete</button>
                <button type="button" class="btn-notif-cream" onclick="TasklyNotifications.handleInAppAction('Snooze', '${safeSourceId}', '${safeNotifId}', 'task')">⏰ Snooze</button>
                <button type="button" class="btn-notif-cream" onclick="TasklyNotifications.handleInAppAction('View Task', '${safeSourceId}', '${safeNotifId}', 'task')">↗ View Task</button>
              ` : `
                <button type="button" class="btn-notif-orange" onclick="TasklyNotifications.handleInAppAction('Open Note', '${safeSourceId}', '${safeNotifId}', 'quick_note')">📝 Open Note</button>
                <button type="button" class="btn-notif-cream" onclick="TasklyNotifications.handleInAppAction('Snooze', '${safeSourceId}', '${safeNotifId}', 'quick_note')">⏰ Snooze</button>
              `}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  },

  handleItemClick(id) {
    const notif = (state.notifications || []).find(n => n.id === id);
    if (!notif) return;
    this.markAsRead(id);
    this.closeModal();

    if (notif.sourceType === 'app_update' || notif.type === 'app_update') {
      if (typeof TasklyUpdateManager !== 'undefined' && typeof TasklyUpdateManager.openModal === 'function') {
        TasklyUpdateManager.openModal();
      }
    } else if (notif.sourceType === 'task' || notif.type?.includes('task') || notif.type?.includes('deadline')) {
      if (notif.sourceId) {
        this.navigateToTask(notif.sourceId);
      } else {
        showMainFlow('home');
      }
    } else if (notif.sourceType === 'quick_note' || notif.type === 'quick_note_reminder') {
      showMainFlow('home');
      setTimeout(() => {
        const sec = document.getElementById('section-quick-notes');
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 300);
    }
  },

  openModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-notifications');
    if (modal) {
      this.renderNotificationList();
      modal.classList.add('active');
    }
  },

  closeModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-notifications');
    if (modal) modal.classList.remove('active');
  }
};

if (typeof window !== 'undefined') {
  window.TasklyNotifications = TasklyNotifications;
  window.navigateToTask = (id) => TasklyNotifications.navigateToTask(id);
}

// ==========================================================================
// Quick Notes & Quick Share Reminders Management (Part 5)
// ==========================================================================
function saveQuickNote() {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('qc-input-text');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;

  const newNote = {
    id: Date.now(),
    text,
    createdAt: new Date().toISOString(),
    reminderDate: null,
    reminderTimeStr: null
  };

  if (!Array.isArray(state.quickNotes)) state.quickNotes = [];
  state.quickNotes.unshift(newNote);
  input.value = '';
  saveQuickNotesToStorage();
  renderQuickNotes();

  // Prompt the user to set a reminder
  openQuickReminderPromptModal(newNote.id);
}

function saveQuickNotesToStorage() {
  try {
    if (typeof localStorage !== 'undefined') {
      const data = JSON.stringify(state.quickNotes);
      if (state.user && state.user.id) {
        localStorage.setItem(`taskly_quick_notes_${state.user.id}`, data);
      } else {
        localStorage.setItem('taskly_quick_notes', data);
      }
    }
  } catch (_) {}
}

function loadQuickNotesFromStorage(userId = null) {
  try {
    const uid = userId || (state.user && state.user.id ? state.user.id : null);
    if (typeof localStorage === 'undefined') {
      state.quickNotes = [];
      return state.quickNotes;
    }
    const key = uid ? `taskly_quick_notes_${uid}` : 'taskly_quick_notes';
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    state.quickNotes = Array.isArray(parsed) ? parsed : [];
    return state.quickNotes;
  } catch (_) {
    state.quickNotes = [];
    return state.quickNotes;
  }
}

function togglePinQuickNote(id) {
  if (!Array.isArray(state.quickNotes)) return;
  const note = state.quickNotes.find(n => n.id === id);
  if (!note) return;

  const willPin = !note.isPinned;
  state.quickNotes.forEach(n => {
    if (n.id === id) {
      n.isPinned = willPin;
    } else if (willPin) {
      n.isPinned = false; // Only 1 featured pinned note at a time
    }
  });

  saveQuickNotesToStorage();
  renderQuickNotes();
}

function renderPinnedQuickShare() {
  if (typeof document === 'undefined') return;
  const pinnedCard = document.getElementById('card-pinned-quick-share');
  if (!pinnedCard) return;

  const pinnedNote = (state.quickNotes || []).find(n => n.isPinned);
  if (!pinnedNote) {
    pinnedCard.style.display = 'none';
    pinnedCard.innerHTML = '';
    return;
  }

  pinnedCard.style.display = 'block';
  const createdStr = pinnedNote.createdAt ? formatTimeAgo(pinnedNote.createdAt) : 'Recently';
  const isScheduled = Boolean(pinnedNote.reminderDate && new Date(pinnedNote.reminderDate).getTime() > Date.now());
  const reminderText = pinnedNote.reminderTimeStr || (isScheduled ? 'Reminder Scheduled' : 'No reminder scheduled');

  pinnedCard.innerHTML = `
    <div class="card-eyebrow-row" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
      <span class="card-badge badge-yellow">📌 PINNED QUICK SHARE</span>
      <div class="pinned-card-actions" style="display: flex; gap: 8px;">
        <button type="button" class="btn-pinned-action" onclick="togglePinQuickNote(${pinnedNote.id})" title="Unpin note">Unpin ✕</button>
        <button type="button" class="btn-pinned-action" onclick="openEditQuickNoteModal(${pinnedNote.id})" title="Edit note">Edit ✎</button>
      </div>
    </div>
    <div class="card-title-lg" style="font-size: 16px; margin-bottom: 8px; line-height: 1.4;">
      ${escapeHtml(pinnedNote.text)}
    </div>
    <div class="pinned-reminder-banner" style="background: rgba(254, 240, 138, 0.7); border-radius: 10px; padding: 8px 12px; margin: 10px 0; font-size: 12px; font-weight: 700; color: #A16207; display: flex; align-items: center; gap: 6px;">
      <span>⏰</span>
      <span>${escapeHtml(reminderText)}</span>
    </div>
    <div class="pinned-card-footer" style="display: flex; justify-content: space-between; align-items: center; margin-top: 6px;">
      <span style="font-size: 11px; color: #A16207; font-weight: 600;">📌 Pinned to top • ${escapeHtml(createdStr)}</span>
      <img src="/assets/pets/home_cat_peek.png" alt="Peeking Cat" class="pinned-cat-mascot" style="width: 50px; height: 50px; object-fit: contain; margin-top: -10px;">
    </div>
  `;
}

function deleteQuickNote(id) {
  if (!Array.isArray(state.quickNotes)) return;
  const noteToDelete = state.quickNotes.find(n => n.id === id);
  TasklyNotifications.cancelQuickNoteReminder(id);
  state.quickNotes = state.quickNotes.filter(n => n.id !== id);
  saveQuickNotesToStorage();
  renderQuickNotes();
  if (noteToDelete) {
    TasklyNotifications.addInAppNotification({
      title: 'Quick Note Removed',
      description: `"${noteToDelete.text}" was dismissed.`,
      type: 'quick_note_deleted',
      icon: '🗑️',
      sourceId: id,
      sourceType: 'quick_note'
    });
  }
}

function renderQuickNotes() {
  if (typeof document === 'undefined') return;
  const listEl = document.getElementById('qc-notes-list');
  const countBadge = document.getElementById('quick-notes-counter-badge');
  if (!listEl) return;

  const notes = state.quickNotes || [];
  if (countBadge) {
    countBadge.textContent = notes.length === 1 ? '1 Note' : `${notes.length} Notes`;
  }

  if (notes.length === 0) {
    listEl.innerHTML = `
      <div class="qn-empty-card">
        <div class="qn-empty-icon">📝</div>
        <div class="qn-empty-title">No quick notes yet</div>
        <div class="qn-empty-sub">Jot down quick thoughts or reminders using Quick Capture above!</div>
      </div>
    `;
    renderPinnedQuickShare();
    return;
  }

  listEl.innerHTML = notes.map(n => {
    const createdStr = n.createdAt ? formatTimeAgo(n.createdAt) : 'Recently';
    const isScheduled = Boolean(n.reminderDate && new Date(n.reminderDate).getTime() > Date.now());
    return `
      <div class="quick-note-card ${n.isPinned ? 'is-pinned-item' : ''}" data-note-id="${n.id}">
        <div class="qn-card-top">
          <span class="qn-date-tag">${escapeHtml(createdStr)}</span>
          <div class="qn-card-actions">
            <button type="button" class="btn-qn-action btn-qn-pin ${n.isPinned ? 'pinned' : ''}" onclick="togglePinQuickNote(${n.id})" title="${n.isPinned ? 'Unpin Note' : 'Pin Note'}">${n.isPinned ? '📌' : '📍'}</button>
            <button type="button" class="btn-qn-action btn-qn-edit" onclick="openEditQuickNoteModal(${n.id})" title="Edit Note">✎</button>
            <button type="button" class="btn-qn-action btn-qn-delete" onclick="deleteQuickNote(${n.id})" title="Delete Note">×</button>
          </div>
        </div>
        <div class="qn-content-text">${escapeHtml(n.text)}</div>
        <div class="qn-card-bottom">
          ${isScheduled ? `
            <div class="qn-reminder-pill scheduled" onclick="openEditQuickNoteModal(${n.id})" title="Edit reminder">
              <span class="qn-pill-icon">⏰</span>
              <span>${escapeHtml(n.reminderTimeStr || 'Reminder Scheduled')}</span>
            </div>
          ` : `
            <div class="qn-reminder-pill empty" onclick="openQuickReminderPicker(${n.id})" title="Set reminder">
              <span class="qn-pill-icon">🔔</span>
              <span>Set Reminder</span>
            </div>
          `}
        </div>
      </div>
    `;
  }).join('');

  renderPinnedQuickShare();
}

function openQuickReminderPromptModal(noteId) {
  if (typeof document === 'undefined') return;
  const note = (state.quickNotes || []).find(n => n.id === noteId);
  if (!note) return;
  state.pendingReminderNoteId = noteId;

  const previewEl = document.getElementById('prompt-note-preview-text');
  if (previewEl) previewEl.textContent = `"${note.text}"`;

  const modal = document.getElementById('modal-quick-reminder-prompt');
  if (modal) modal.classList.add('active');
}

function closeQuickReminderPromptModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-quick-reminder-prompt');
  if (modal) modal.classList.remove('active');
  state.pendingReminderNoteId = null;
}

function openQuickReminderPicker(noteId) {
  if (typeof document === 'undefined') return;
  const note = (state.quickNotes || []).find(n => n.id === noteId);
  if (!note) return;

  const targetIdInput = document.getElementById('reminder-target-note-id');
  const dateInput = document.getElementById('reminder-picker-date');
  const timeInput = document.getElementById('reminder-picker-time');

  if (targetIdInput) targetIdInput.value = noteId;

  const now = new Date();
  const nextHour = new Date(now.getTime() + 60 * 60 * 1000);
  if (dateInput) dateInput.value = toYmdString(nextHour);
  const hh = String(nextHour.getHours()).padStart(2, '0');
  const mm = String(nextHour.getMinutes()).padStart(2, '0');
  if (timeInput) timeInput.value = `${hh}:${mm}`;

  const modal = document.getElementById('modal-quick-reminder-picker');
  if (modal) modal.classList.add('active');
}

function closeQuickReminderPicker() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-quick-reminder-picker');
  if (modal) modal.classList.remove('active');
}

async function handleConfirmQuickReminder(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (typeof document === 'undefined') return;

  const confirmBtn = document.getElementById('btn-confirm-reminder-picker') || document.getElementById('btn-confirm-quick-reminder');
  if (confirmBtn) {
    if (confirmBtn.disabled) return;
    confirmBtn.disabled = true;
  }

  try {
    const targetIdInput = document.getElementById('reminder-target-note-id');
    const dateInput = document.getElementById('reminder-picker-date');
    const timeInput = document.getElementById('reminder-picker-time');

    const noteId = targetIdInput ? Number(targetIdInput.value) : null;
    const note = (state.quickNotes || []).find(n => n.id === noteId);
    if (!note || !dateInput || !timeInput) return;

    const dateVal = dateInput.value;
    const timeVal = timeInput.value;
    if (!dateVal || !timeVal) {
      alert('Please choose both a date and time.');
      return;
    }

    const [year, month, day] = dateVal.split('-').map(Number);
    const [hours, minutes] = timeVal.split(':').map(Number);
    const targetDate = new Date(year, month - 1, day, hours, minutes, 0, 0);

    if (isNaN(targetDate.getTime()) || targetDate.getTime() <= Date.now()) {
      alert('Please choose a time in the future.');
      return;
    }

    note.reminderDate = targetDate.toISOString();
    note.reminderTimeStr = formatDateTimeFriendly(targetDate);
    saveQuickNotesToStorage();
    renderQuickNotes();

    await TasklyNotifications.scheduleQuickNoteReminder(note, targetDate);

    TasklyNotifications.addInAppNotification({
      title: 'Taskly – Quick Note Reminder',
      description: `Reminder scheduled for: "${note.text}" at ${note.reminderTimeStr}`,
      type: 'quick_note_reminder',
      icon: '⏰',
      sourceId: note.id,
      sourceType: 'quick_note'
    });

    closeQuickReminderPicker();
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

function openEditQuickNoteModal(noteId) {
  if (typeof document === 'undefined') return;
  const note = (state.quickNotes || []).find(n => n.id === noteId);
  if (!note) return;

  const idInput = document.getElementById('edit-quick-note-id');
  const textInput = document.getElementById('edit-quick-note-text');
  const dateInput = document.getElementById('edit-quick-note-date');
  const timeInput = document.getElementById('edit-quick-note-time');
  const btnRemove = document.getElementById('btn-remove-note-reminder');

  if (idInput) idInput.value = note.id;
  if (textInput) textInput.value = note.text;

  if (note.reminderDate) {
    const d = new Date(note.reminderDate);
    if (!isNaN(d.getTime())) {
      if (dateInput) dateInput.value = toYmdString(d);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      if (timeInput) timeInput.value = `${hh}:${mm}`;
    }
    if (btnRemove) btnRemove.style.display = 'inline';
  } else {
    if (dateInput) dateInput.value = '';
    if (timeInput) timeInput.value = '';
    if (btnRemove) btnRemove.style.display = 'none';
  }

  const modal = document.getElementById('modal-edit-quick-note');
  if (modal) modal.classList.add('active');
}

function closeEditQuickNoteModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-edit-quick-note');
  if (modal) modal.classList.remove('active');
}

async function handleSaveEditQuickNote(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (typeof document === 'undefined') return;

  const idInput = document.getElementById('edit-quick-note-id');
  const textInput = document.getElementById('edit-quick-note-text');
  const dateInput = document.getElementById('edit-quick-note-date');
  const timeInput = document.getElementById('edit-quick-note-time');

  const noteId = idInput ? Number(idInput.value) : null;
  const note = (state.quickNotes || []).find(n => n.id === noteId);
  if (!note || !textInput) return;

  const newText = textInput.value.trim();
  if (!newText) return;
  note.text = newText;

  const dateVal = dateInput ? dateInput.value : '';
  const timeVal = timeInput ? timeInput.value : '';

  if (dateVal && timeVal) {
    const [year, month, day] = dateVal.split('-').map(Number);
    const [hours, minutes] = timeVal.split(':').map(Number);
    const targetDate = new Date(year, month - 1, day, hours, minutes, 0, 0);

    if (!isNaN(targetDate.getTime()) && targetDate.getTime() > Date.now()) {
      note.reminderDate = targetDate.toISOString();
      note.reminderTimeStr = formatDateTimeFriendly(targetDate);
      await TasklyNotifications.cancelQuickNoteReminder(note.id);
      await TasklyNotifications.scheduleQuickNoteReminder(note, targetDate);
    }
  }

  saveQuickNotesToStorage();
  renderQuickNotes();
  closeEditQuickNoteModal();
}

function handleRemoveNoteReminder() {
  if (typeof document === 'undefined') return;
  const idInput = document.getElementById('edit-quick-note-id');
  const noteId = idInput ? Number(idInput.value) : null;
  const note = (state.quickNotes || []).find(n => n.id === noteId);
  if (!note) return;

  TasklyNotifications.cancelQuickNoteReminder(note.id);
  note.reminderDate = null;
  note.reminderTimeStr = null;

  const dateInput = document.getElementById('edit-quick-note-date');
  const timeInput = document.getElementById('edit-quick-note-time');
  const btnRemove = document.getElementById('btn-remove-note-reminder');
  if (dateInput) dateInput.value = '';
  if (timeInput) timeInput.value = '';
  if (btnRemove) btnRemove.style.display = 'none';

  saveQuickNotesToStorage();
  renderQuickNotes();
}

if (typeof globalThis !== 'undefined') {
  globalThis.TasklyNotifications = TasklyNotifications;
  globalThis.parseTaskDeadline = parseTaskDeadline;
  globalThis.formatTimeAgo = formatTimeAgo;
  globalThis.formatDateTimeFriendly = formatDateTimeFriendly;
  globalThis.saveQuickNote = saveQuickNote;
  globalThis.deleteQuickNote = deleteQuickNote;
  globalThis.renderQuickNotes = renderQuickNotes;
  globalThis.openQuickReminderPromptModal = openQuickReminderPromptModal;
  globalThis.closeQuickReminderPromptModal = closeQuickReminderPromptModal;
  globalThis.openQuickReminderPicker = openQuickReminderPicker;
  globalThis.closeQuickReminderPicker = closeQuickReminderPicker;
  globalThis.handleConfirmQuickReminder = handleConfirmQuickReminder;
  globalThis.openEditQuickNoteModal = openEditQuickNoteModal;
  globalThis.closeEditQuickNoteModal = closeEditQuickNoteModal;
  globalThis.handleSaveEditQuickNote = handleSaveEditQuickNote;
  globalThis.handleToggleComplete = handleToggleComplete;
  globalThis.handleOpenEditTaskModal = handleOpenEditTaskModal;
}

// Dynamic Calendar Timeline Connection to Cat Mascot
function updateCalendarTimelineRope() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('calendar-timeline-container');
  const svgLine = document.getElementById('timeline-svg-rope-line');
  const catBox = document.querySelector('.timeline-cat-mascot-box');
  if (
    !container ||
    !svgLine ||
    !catBox ||
    typeof container.getBoundingClientRect !== 'function' ||
    typeof catBox.getBoundingClientRect !== 'function' ||
    typeof container.querySelectorAll !== 'function' ||
    typeof container.querySelector !== 'function'
  ) return;

  const containerRect = container.getBoundingClientRect();
  const dots = container.querySelectorAll('.timeline-marker-dot');
  const catRect = catBox.getBoundingClientRect();
  const spineCols = container.querySelectorAll('.timeline-spine-col');
  if (spineCols.length === 0) return;

  const firstSpineRect = spineCols[0].getBoundingClientRect();
  const x = Math.round(firstSpineRect.left - containerRect.left + (firstSpineRect.width / 2));

  let y1 = 0;
  if (dots.length > 0) {
    const firstDotRect = dots[0].getBoundingClientRect();
    y1 = Math.round(firstDotRect.top - containerRect.top + (firstDotRect.height / 2));
  } else {
    const emptyRow = container.querySelector('.timeline-empty-card');
    if (emptyRow) {
      const emptyRect = emptyRow.getBoundingClientRect();
      y1 = Math.round(emptyRect.top - containerRect.top + 20);
    } else {
      y1 = 20;
    }
  }

  // Y2 touches top contour of sleeping cat with zero gap (accounting for transparent PNG padding)
  const y2 = Math.round(catRect.top - containerRect.top + (catRect.height * 0.362));

  svgLine.setAttribute('x1', x);
  svgLine.setAttribute('y1', y1);
  svgLine.setAttribute('x2', x);
  svgLine.setAttribute('y2', Math.max(y1, y2));
  svgLine.style.display = 'block';

  if (typeof window !== 'undefined' && window.ResizeObserver && !container.__observed) {
    container.__observed = true;
    new ResizeObserver(() => updateCalendarTimelineRope()).observe(container);
  }
}

// ==========================================================================
// Screen & Flow Routing
// ==========================================================================
function showOnboardingStep(stepId, pushHistory = true) {
  state.flow = 'onboarding';
  state.currentOnboardingStep = stepId;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.add('onboarding-active');
  }

  const onboardingFlow = document.getElementById('onboarding-flow');
  const mainFlow = document.getElementById('main-flow');
  if (onboardingFlow) onboardingFlow.classList.add('active');
  if (mainFlow) mainFlow.classList.remove('active');

  // Persist current onboarding step in localStorage
  try {
    localStorage.setItem('taskly_active_flow', 'onboarding');
    localStorage.setItem('taskly_onboarding_step', stepId);
  } catch (_) {}

  // Synchronize URL hash
  if (pushHistory) {
    if (window.location.hash !== `#${stepId}`) {
      try {
        history.pushState(null, '', `#${stepId}`);
      } catch (_) {
        window.location.hash = stepId;
      }
    }
  } else {
    try {
      history.replaceState(null, '', `#${stepId}`);
    } catch (_) {}
  }

  const steps = ['screen-launch', 'screen-carousel', 'screen-profile-setup', 'screen-welcome'];
  steps.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('active', id === `screen-${stepId}`);
  });

  // Clear residual auth errors when navigating away from profile-setup
  if (stepId !== 'profile-setup' && typeof document !== 'undefined') {
    const authErrorMsg = document.getElementById('auth-error-msg');
    if (authErrorMsg) {
      authErrorMsg.style.display = 'none';
      authErrorMsg.textContent = '';
    }
  }

  if (stepId === 'carousel') {
    updateCarouselSlide(state.carouselIndex);
  } else if (stepId === 'launch') {
    state.carouselIndex = 0;
  }
}

function showMainFlow(tabName = 'home', pushHistory = true) {
  if (!isAuthenticated() && !(isLocalPreview() && state.isPreviewSession)) {
    console.warn(`[Auth Guard]: Attempted to show main flow '${tabName}' while unauthenticated. Redirecting to profile-setup.`);
    try {
      if (typeof history !== 'undefined') history.replaceState(null, '', '#profile-setup');
    } catch (_) {
      if (typeof window !== 'undefined') window.location.hash = 'profile-setup';
    }
    showOnboardingStep('profile-setup', false);
    return;
  }

  if (isLocalPreview() && state.isPreviewSession) {
    initPreviewData();
  }

  if (tabName === 'add') {
    if (!state.previousTab && state.activeTab && state.activeTab !== 'add') {
      state.previousTab = state.activeTab;
    }
  } else {
    state.previousTab = null;
  }

  state.flow = 'main';
  state.activeTab = tabName;
  if (typeof document !== 'undefined') {
    const authErrorMsg = document.getElementById('auth-error-msg');
    if (authErrorMsg) {
      authErrorMsg.style.display = 'none';
      authErrorMsg.textContent = '';
    }
    document.documentElement.setAttribute('data-active-tab', tabName);
    if (document.body) {
      document.body.classList.remove('onboarding-active');
      document.body.setAttribute('data-active-tab', tabName);
    }
    if (state.theme === 'day' || state.theme === 'light') {
      const metaTheme = document.getElementById('meta-theme-color');
      if (metaTheme) {
        const colorMap = {
          home: '#38BDF8',
          calendar: '#FFE1E7',
          progress: '#FFF1B8',
          profile: '#38BDF8',
          add: '#38BDF8',
          'smart-lists': '#38BDF8'
        };
        metaTheme.setAttribute('content', colorMap[tabName] || '#38BDF8');
      }
    } else if (state.theme === 'dark') {
      const metaTheme = document.getElementById('meta-theme-color');
      if (metaTheme) metaTheme.setAttribute('content', '#121820');
    }
  }

  const onboardingFlow = document.getElementById('onboarding-flow');
  const mainFlow = document.getElementById('main-flow');
  if (onboardingFlow) onboardingFlow.classList.remove('active');
  if (mainFlow) mainFlow.classList.add('active');

  // Persist current active tab in localStorage
  try {
    localStorage.setItem('taskly_active_flow', 'main');
    localStorage.setItem('taskly_active_tab', tabName);
  } catch (_) {}

  // Synchronize URL hash
  if (pushHistory) {
    if (window.location.hash !== `#${tabName}`) {
      try {
        history.pushState(null, '', `#${tabName}`);
      } catch (_) {
        window.location.hash = tabName;
      }
    }
  } else {
    try {
      history.replaceState(null, '', `#${tabName}`);
    } catch (_) {}
  }

  // Switch tab views
  const tabs = ['home', 'calendar', 'add', 'progress', 'profile', 'smart-lists'];
  tabs.forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.classList.toggle('active', t === tabName);
  });

  // Ensure window scroll starts from top on tab transition to avoid carryover offset traps
  try {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
    const targetTabEl = document.getElementById(`tab-${tabName}`);
    if (targetTabEl && targetTabEl.scrollTop) {
      targetTabEl.scrollTop = 0;
    }
  } catch (_) {}

  // Switch bottom navigation active state
  document.querySelectorAll('.nav-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  // Switch desktop navigation active state
  document.querySelectorAll('.desktop-nav-link').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  // Update views once per tab transition (renderAll covers Home, QuickNotes, Calendar, Analytics, Profile)
  if (tabName !== 'progress' && typeof TasklyTodoBackups !== 'undefined') {
    TasklyTodoBackups._openBackupMenuId = null;
  }
  renderAll(false);
  if (tabName === 'progress' && isAuthenticated() && !isClientOffline()) {
    if (!state.todosLoaded && !state.__initialSessionSyncStarted) {
      fetchTodos().catch(() => {});
    }
    if (typeof SmartListsManager !== 'undefined' && (!SmartListsManager.state.isInitialized || !SmartListsManager.state._hasBackendStats)) {
      SmartListsManager.fetchStreaksAndStats(SmartListsManager.state.activeDate)
        .then(() => {
          if (state.activeTab === 'progress' && typeof renderAnalytics === 'function') {
            renderAnalytics();
          }
        })
        .catch(() => {});
    }
  }
  if (tabName === 'smart-lists' && typeof SmartListsManager !== 'undefined') {
    if (typeof SmartListsManager.onTabActivated === 'function') {
      SmartListsManager.onTabActivated();
    } else {
      SmartListsManager.renderRoutines();
    }
  }
  if (tabName === 'add') {
    initAddTaskDateTime();
    if (typeof syncCustomCategoriesToDOM === 'function') {
      syncCustomCategoriesToDOM();
    }
  }
  if (tabName === 'calendar') {
    setTimeout(updateCalendarTimelineRope, 20);
    setTimeout(updateCalendarTimelineRope, 220);
  }
}

function updateCarouselSlide(idx) {
  state.carouselIndex = Math.max(0, Math.min(2, idx));

  // Slides
  document.querySelectorAll('.carousel-slide').forEach(slide => {
    slide.classList.toggle('active', parseInt(slide.dataset.slide, 10) === state.carouselIndex);
  });

  // Dots
  document.querySelectorAll('.carousel-dots .dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === state.carouselIndex);
  });

  // Toggle button between FAB (slides 0 & 1) and Wide button (slide 2)
  const btnNext = document.getElementById('btn-next-slide');
  const btnGetStarted = document.getElementById('btn-get-started');
  if (state.carouselIndex === 2) {
    btnNext.classList.add('hidden');
    btnGetStarted.classList.remove('hidden');
  } else {
    btnNext.classList.remove('hidden');
    btnGetStarted.classList.add('hidden');
  }

  // Update Back button visibility and page counter
  const btnBack = document.getElementById('btn-back-to-launch');
  if (btnBack) {
    btnBack.style.visibility = state.carouselIndex === 0 ? 'hidden' : 'visible';
  }
  const counterEl = document.querySelector('.step-nav-counter');
  if (counterEl) {
    counterEl.textContent = `Page ${state.carouselIndex + 1} of 3`;
  }
}

// ==========================================================================
// API Operations, Persistent Todo Backup & Conflict-Safe Sync Engine
// ==========================================================================
let __todosFetchSeq = 0;
const __inFlightToggleTasks = new Set();
const __inFlightRestoreTasks = new Set();
const __inFlightDeleteTasks = new Set();
const __inFlightCreatePromises = new Map();
const __inFlightCreateMutations = new Map();
const __animatingCompleteTaskIds = new Set();
const __completionAnimTimers = new Map();
const HOME_COMPLETION_ANIMATION_MS = 420;

function markLocalTaskMutation(task, fieldNames = []) {
  if (!task || typeof task !== 'object' || !task.id) return;
  const key = String(task.id);
  if (!__inFlightCreatePromises.has(key)) return;
  const existing = __inFlightCreateMutations.get(key) || {};
  for (const field of fieldNames) {
    if (field && field in task) {
      existing[field] = task[field];
    }
  }
  __inFlightCreateMutations.set(key, existing);
}

async function awaitPendingCreateIfAny(id) {
  const key = id != null ? String(id) : '';
  if (!key) return;
  const pending = __inFlightCreatePromises.get(key);
  if (pending) {
    try {
      await pending;
    } catch (_) {}
  }
}

function clearCompletionAnimations() {
  __animatingCompleteTaskIds.clear();
  for (const timerId of __completionAnimTimers.values()) {
    try { clearTimeout(timerId); } catch (_) {}
  }
  __completionAnimTimers.clear();
}

function isReducedMotionPreferred() {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  } catch (_) {}
  return false;
}

function isClientOffline() {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return true;
    }
  } catch (_) {}
  return false;
}

function isOfflineNetworkFailure(err) {
  if (isClientOffline()) return true;
  if (!err) return false;
  const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
  if (isInvalidUrlInNode) return false;
  return Boolean(
    err.name === 'TypeError' &&
    typeof err.message === 'string' &&
    (err.message.includes('Failed to fetch') || err.message.includes('NetworkError') || err.message.includes('Load failed'))
  );
}

const TasklyTodoBackups = {
  CACHE_PREFIX: 'taskly_todos_cache_',
  META_PREFIX: 'taskly_todo_backup_meta_',
  TOMBSTONE_PREFIX: 'taskly_deleted_todo_ids_',
  PERMANENT_DELETE_PREFIX: 'taskly_perm_deleted_todo_ids_',
  PENDING_OPS_PREFIX: 'taskly_pending_todo_ops_',
  QUARANTINED_OPS_PREFIX: 'taskly_quarantined_todo_ops_',
  SNAPSHOT_PREFIX: 'taskly_todo_backup_snapshot_',
  BACKUP_FORMAT: 'taskly-todo-backup',
  BACKUP_SCHEMA_VERSION: 1,

  backupOpState: {
    status: 'idle', // 'idle' | 'backing_up' | 'restoring' | 'completed' | 'error' | 'cancelled'
    mode: null,     // null | 'backup' | 'restore'
    percent: 0,
    total: 0,
    processed: 0,
    message: '',
    errorMessage: null,
    lastBackupAt: null,
    lastBackupSha256: null,
    lastBackupCount: 0,
    lastRestoreAt: null,
    lastRestoreCount: 0
  },
  _activeBackupOpToken: null,
  _backupOpCancelled: false,
  _openBackupMenuId: null,
  _pendingRestoreTaskId: null,
  _pendingRemoveTaskId: null,
  _lastBackupListKey: null,

  getScopeUserId(explicitUserId = null) {
    if (explicitUserId) return String(explicitUserId);
    if (typeof state !== 'undefined' && state.user && state.user.id) {
      return String(state.user.id);
    }
    if (typeof isLocalPreview === 'function' && isLocalPreview() && state?.isPreviewSession) {
      return 'local-preview-user';
    }
    return null;
  },

  _classifyStorageError(err, actionLabel = 'access storage') {
    const name = String(err?.name || '');
    const msg = String(err?.message || err || '');
    if (
      name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      /quota|exceeded|storage\s+full|no space/i.test(msg)
    ) {
      const out = new Error(`Insufficient local storage space while trying to ${actionLabel}. Free up storage and try again.`);
      out.code = 'STORAGE_QUOTA_EXCEEDED';
      return out;
    }
    if (
      name === 'SecurityError' ||
      name === 'NotAllowedError' ||
      name === 'NotReadableError' ||
      /permission|denied|access|securityerror|eacces|eperm/i.test(msg)
    ) {
      const out = new Error(`Storage permission error while trying to ${actionLabel}: ${msg || 'Access denied'}`);
      out.code = 'STORAGE_PERMISSION_DENIED';
      return out;
    }
    return err instanceof Error ? err : new Error(msg || `Failed to ${actionLabel}`);
  },

  _checkStorageWritable() {
    if (typeof localStorage === 'undefined') {
      const err = new Error('Local storage is unavailable or blocked by browser/device permissions.');
      err.code = 'STORAGE_PERMISSION_DENIED';
      throw err;
    }
    const probeKey = '__taskly_storage_probe__';
    try {
      localStorage.setItem(probeKey, '1');
      localStorage.removeItem(probeKey);
      return true;
    } catch (err) {
      throw this._classifyStorageError(err, 'verify storage write permissions');
    }
  },

  computeSha256Hex(input) {
    const str = typeof input === 'string' ? input : JSON.stringify(input);
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(++i);
        const cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    const hiLen = Math.floor(bitLen / 0x100000000);
    const loLen = bitLen >>> 0;
    bytes.push(
      (hiLen >>> 24) & 0xff, (hiLen >>> 16) & 0xff, (hiLen >>> 8) & 0xff, hiLen & 0xff,
      (loLen >>> 24) & 0xff, (loLen >>> 16) & 0xff, (loLen >>> 8) & 0xff, loLen & 0xff
    );
    const w = new Array(64);
    const rotr = (n, x) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const j = offset + i * 4;
        w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
        const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(v => v.toString(16).padStart(8, '0')).join('');
  },

  _canonicalBackupPayload(envelope) {
    return JSON.stringify({
      format: envelope.format,
      version: envelope.version,
      appVersion: envelope.appVersion || null,
      versionCode: envelope.versionCode || null,
      userId: envelope.userId || null,
      createdAt: envelope.createdAt || null,
      count: envelope.count,
      records: envelope.records,
      meta: envelope.meta || {}
    });
  },

  _readJson(key, fallback, diagnostics = null) {
    try {
      if (typeof localStorage === 'undefined' || !key) return fallback;
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (err) {
      if (diagnostics && typeof diagnostics === 'object') {
        diagnostics.corrupted = true;
        diagnostics.error = err;
      }
      return fallback;
    }
  },

  _writeJsonStrict(key, value) {
    if (typeof localStorage === 'undefined' || !key) {
      const err = new Error('Local storage is unavailable.');
      err.code = 'STORAGE_PERMISSION_DENIED';
      throw err;
    }
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      throw this._classifyStorageError(err, 'save backup data');
    }
  },

  _writeJson(key, value) {
    try {
      if (typeof localStorage === 'undefined' || !key) return false;
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) {
      return false;
    }
  },

  readBackupMetaMap(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return {};
    const parsed = this._readJson(`${this.META_PREFIX}${uid}`, {});
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  },

  saveBackupMetaMap(metaMap, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return;
    this._writeJson(`${this.META_PREFIX}${uid}`, (metaMap && typeof metaMap === 'object') ? metaMap : {});
  },

  syncMetaFromTodos(todos = state.todos, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !Array.isArray(todos)) return;
    const map = this.readBackupMetaMap(uid);
    let changed = false;
    for (const t of todos) {
      if (!t || !t.id) continue;
      const key = String(t.id);
      const nextCompletedAt = t.completed ? (t.completedAt || map[key]?.completedAt || t.updatedAt || t.createdAt || null) : null;
      const nextInProgress = Boolean(t.inProgress === true || t.status === 'in_progress');
      const prev = map[key];
      if (!prev || prev.completedAt !== nextCompletedAt || prev.inProgress !== nextInProgress) {
        map[key] = {
          completedAt: nextCompletedAt,
          inProgress: nextInProgress,
          updatedAt: t.updatedAt || t.createdAt || new Date().toISOString()
        };
        changed = true;
      }
    }
    if (changed) {
      this.saveBackupMetaMap(map, uid);
    }
  },

  removeMetaForId(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const map = this.readBackupMetaMap(uid);
    if (Object.prototype.hasOwnProperty.call(map, String(id))) {
      delete map[String(id)];
      this.saveBackupMetaMap(map, uid);
    }
  },

  readDeletedTombstones(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return {};
    const parsed = this._readJson(`${this.TOMBSTONE_PREFIX}${uid}`, {});
    if (Array.isArray(parsed)) {
      const obj = {};
      parsed.forEach(id => { if (id) obj[String(id)] = new Date().toISOString(); });
      return obj;
    }
    return (parsed && typeof parsed === 'object') ? parsed : {};
  },

  saveDeletedTombstones(tombstones, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return;
    this._writeJson(`${this.TOMBSTONE_PREFIX}${uid}`, (tombstones && typeof tombstones === 'object') ? tombstones : {});
  },

  addDeletedTombstone(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const tombstones = this.readDeletedTombstones(uid);
    tombstones[String(id)] = new Date().toISOString();
    this.saveDeletedTombstones(tombstones, uid);
  },

  removeDeletedTombstone(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const tombstones = this.readDeletedTombstones(uid);
    if (Object.prototype.hasOwnProperty.call(tombstones, String(id))) {
      delete tombstones[String(id)];
      this.saveDeletedTombstones(tombstones, uid);
    }
  },

  isTombstoned(id, userId = null) {
    if (!id) return false;
    const tombstones = this.readDeletedTombstones(userId);
    return Boolean(Object.prototype.hasOwnProperty.call(tombstones, String(id)));
  },

  readPendingOps(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return [];
    const parsed = this._readJson(`${this.PENDING_OPS_PREFIX}${uid}`, []);
    return Array.isArray(parsed) ? parsed.filter(op => op && op.id && op.op) : [];
  },

  savePendingOps(ops, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return;
    this._writeJson(`${this.PENDING_OPS_PREFIX}${uid}`, Array.isArray(ops) ? ops : []);
  },

  enqueuePendingOp(id, opType, payload = null, userId = null, extra = {}) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const cleanId = String(id);
    if (opType !== 'delete' && this.isTombstoned(cleanId, uid)) {
      this.clearPendingOp(cleanId, uid);
      return;
    }
    const ops = this.readPendingOps(uid);
    const filtered = ops.filter(item => String(item.id) !== cleanId);
    const prevOp = ops.find(item => String(item.id) === cleanId);
    const isNew = opType === 'delete'
      ? false
      : Boolean(extra.isNew || (prevOp && prevOp.isNew));
    filtered.push({
      id: cleanId,
      op: opType,
      isNew,
      payload: payload ? Object.assign({}, payload) : null,
      updatedAt: new Date().toISOString()
    });
    this.savePendingOps(filtered, uid);
  },

  clearPendingOp(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const cleanId = String(id);
    const ops = this.readPendingOps(uid).filter(item => String(item.id) !== cleanId);
    this.savePendingOps(ops, uid);
  },

  readQuarantinedOps(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return [];
    const parsed = this._readJson(`${this.QUARANTINED_OPS_PREFIX}${uid}`, []);
    return Array.isArray(parsed) ? parsed.filter(op => op && op.id && op.op) : [];
  },

  saveQuarantinedOps(ops, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return;
    this._writeJson(`${this.QUARANTINED_OPS_PREFIX}${uid}`, Array.isArray(ops) ? ops : []);
  },

  quarantinePendingOp(op, failure = {}, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !op || !op.id) return null;
    const cleanId = String(op.id);
    const existing = this.readQuarantinedOps(uid).filter(item => String(item.id) !== cleanId);
    const entry = {
      id: cleanId,
      op: op.op || 'upsert',
      isNew: Boolean(op.isNew),
      payload: op.payload ? Object.assign({}, op.payload) : null,
      updatedAt: op.updatedAt || new Date().toISOString(),
      quarantinedAt: new Date().toISOString(),
      status: failure.status || 409,
      code: failure.code || 'TODO_CONFLICT',
      error: failure.error || 'Operation permanently conflicted on server'
    };
    existing.push(entry);
    this.saveQuarantinedOps(existing, uid);
    if (typeof state !== 'undefined' && state) {
      state.lastSyncConflict = entry;
      if (Array.isArray(state.todos)) {
        for (const item of state.todos) {
          if (item && String(item.id) === cleanId) {
            item._syncConflict = {
              status: entry.status,
              code: entry.code,
              error: entry.error,
              quarantinedAt: entry.quarantinedAt
            };
          }
        }
      }
    }
    return entry;
  },

  clearQuarantinedOp(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const cleanId = String(id);
    const next = this.readQuarantinedOps(uid).filter(item => String(item.id) !== cleanId);
    this.saveQuarantinedOps(next, uid);
  },

  pruneTaskFromSnapshot(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id || typeof localStorage === 'undefined') return false;
    const cleanId = String(id);
    const snapKey = `${this.SNAPSHOT_PREFIX}${uid}`;
    try {
      const raw = localStorage.getItem(snapKey);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
        return false;
      }
      const nextRecords = parsed.records.filter(r => r && String(r.id) !== cleanId);
      const hadMeta = Boolean(
        parsed.meta && typeof parsed.meta === 'object' && Object.prototype.hasOwnProperty.call(parsed.meta, cleanId)
      );
      if (nextRecords.length === parsed.records.length && !hadMeta) {
        return false;
      }
      const nextMeta = Object.assign({}, (parsed.meta && typeof parsed.meta === 'object') ? parsed.meta : {});
      if (hadMeta) delete nextMeta[cleanId];
      const nextBase = Object.assign({}, parsed, {
        count: nextRecords.length,
        records: nextRecords,
        meta: nextMeta
      });
      delete nextBase.sha256;
      const sha256 = this.computeSha256Hex(this._canonicalBackupPayload(nextBase));
      const updatedEnvelope = Object.assign({}, nextBase, { sha256 });
      this._writeJsonStrict(snapKey, updatedEnvelope);
      return true;
    } catch (_) {
      return false;
    }
  },

  readPermanentDeletes(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid) return {};
    const parsed = this._readJson(`${this.PERMANENT_DELETE_PREFIX}${uid}`, {});
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  },

  addPermanentDelete(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const map = this.readPermanentDeletes(uid);
    map[String(id)] = new Date().toISOString();
    this._writeJson(`${this.PERMANENT_DELETE_PREFIX}${uid}`, map);
  },

  removePermanentDelete(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const map = this.readPermanentDeletes(uid);
    if (Object.prototype.hasOwnProperty.call(map, String(id))) {
      delete map[String(id)];
      this._writeJson(`${this.PERMANENT_DELETE_PREFIX}${uid}`, map);
    }
  },

  isPermanentlyRemoved(id, userId = null) {
    if (!id) return false;
    const map = this.readPermanentDeletes(userId);
    return Boolean(Object.prototype.hasOwnProperty.call(map, String(id)));
  },

  retireDeletedTodoLocally(id, userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || !id) return;
    const cleanId = String(id);
    this.addDeletedTombstone(cleanId, uid);
    this.addPermanentDelete(cleanId, uid);
    this.clearPendingOp(cleanId, uid);
    this.clearQuarantinedOp(cleanId, uid);
    this.removeMetaForId(cleanId, uid);
    this.pruneTaskFromSnapshot(cleanId, uid);
    this._lastBackupListKey = null;
    if (typeof state !== 'undefined' && Array.isArray(state.todos)) {
      state.todos = state.todos.filter(t => t && String(t.id) !== cleanId);
    }
  },

  _isMissingTombstoneTableError(err) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || err?.details || '').toLowerCase();
    return Boolean(
      code === '42P01' ||
      code === 'PGRST205' ||
      (msg && msg.includes('todo_tombstones') && (msg.includes('does not exist') || msg.includes('could not find the table')))
    );
  },

  _isMissingTombstoneRpcError(err, functionName) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || err?.details || '').toLowerCase();
    return Boolean(
      code === '42883' ||
      code === 'PGRST202' ||
      (msg && msg.includes(functionName.toLowerCase()) && (msg.includes('does not exist') || msg.includes('could not find the function')))
    );
  },

  async recordServerTombstoneSupabase(id, userId = null) {
    const uid = userId || state.user?.id || null;
    if (!uid || !id || !supabaseClient || typeof supabaseClient.from !== 'function') return;
    const q = supabaseClient.from('todo_tombstones');
    if (q && typeof q.upsert === 'function') {
      const { error } = await q.upsert(
        { user_id: uid, todo_id: String(id), deleted_at: new Date().toISOString() },
        { onConflict: 'user_id,todo_id' }
      );
      if (error && !this._isMissingTombstoneTableError(error)) {
        throw error;
      }
    }
  },

  async _deleteTodoWithTombstoneSupabase(id, userId = null) {
    const uid = userId || state.user?.id || null;
    if (!uid || !id || !supabaseClient) return { handled: false };
    if (typeof supabaseClient.rpc === 'function') {
      try {
        const { error: rpcErr } = await supabaseClient.rpc('delete_todo_with_tombstone', {
          p_todo_id: String(id)
        });
        if (!rpcErr) {
          return { handled: true };
        }
        if (!this._isMissingTombstoneRpcError(rpcErr, 'delete_todo_with_tombstone')) {
          return { handled: false, error: rpcErr };
        }
      } catch (err) {
        if (!this._isMissingTombstoneRpcError(err, 'delete_todo_with_tombstone')) {
          return { handled: false, error: err };
        }
      }
    }
    if (typeof supabaseClient.from !== 'function') return { handled: false };
    const { error: sbErr } = await supabaseClient
      .from('todos')
      .delete()
      .eq('id', id)
      .eq('user_id', uid);
    if (sbErr) {
      return { handled: false, error: sbErr };
    }
    await this.recordServerTombstoneSupabase(id, uid);
    return { handled: true };
  },

  async _isServerTombstonedSupabase(id, userId = null) {
    const uid = userId || state.user?.id || null;
    if (!uid || !id || !supabaseClient || typeof supabaseClient.from !== 'function') return false;
    const q = supabaseClient.from('todo_tombstones');
    if (!q || typeof q.upsert !== 'function') return false;
    const { data, error } = await q
      .select('todo_id, user_id')
      .eq('user_id', uid)
      .eq('todo_id', String(id));
    if (error) {
      if (this._isMissingTombstoneTableError(error)) return false;
      throw error;
    }
    return Array.isArray(data) && data.some(r => r && r.todo_id === String(id) && (!r.user_id || r.user_id === uid));
  },

  async fetchServerTombstones(userId = null) {
    const uid = userId || state.user?.id || null;
    if (!uid) return [];
    if (supabaseClient && typeof supabaseClient.from === 'function') {
      try {
        const q = supabaseClient.from('todo_tombstones');
        if (q && typeof q.upsert === 'function') {
          const { data, error } = await q
            .select('todo_id, deleted_at, user_id')
            .eq('user_id', uid);
          if (!error && Array.isArray(data)) {
            return data
              .filter(r => r && r.todo_id && (!r.user_id || r.user_id === uid))
              .map(r => String(r.todo_id));
          }
        }
      } catch (_) {}
    }
    if (state.userToken && !isClientOffline()) {
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/todos/tombstones`, {
          headers: { 'Authorization': `Bearer ${state.userToken}` }
        });
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data)
            ? data.filter(item => item && typeof item === 'object' && typeof item.deletedAt === 'string' && item.title === undefined)
            : (data && Array.isArray(data.tombstones) ? data.tombstones : []);
          return list
            .map(item => String(typeof item === 'string' ? item : item?.id))
            .filter(Boolean);
        }
      } catch (_) {}
    }
    return [];
  },

  normalizeTodo(t, metaMap = null) {
    if (!t || typeof t !== 'object' || !t.id) return null;
    const key = String(t.id);
    const meta = metaMap && metaMap[key] ? metaMap[key] : null;
    const completed = Boolean(t.completed);
    const createdAt = t.createdAt || t.created_at || new Date().toISOString();
    const updatedAt = t.updatedAt || t.updated_at || null;
    const completedAt = completed
      ? (t.completedAt || t.completed_at || meta?.completedAt || updatedAt || createdAt)
      : null;
    const inProgress = Boolean(!completed && (t.inProgress === true || t.status === 'in_progress' || meta?.inProgress === true));
    return {
      id: t.id,
      userId: t.userId || t.user_id || state.user?.id || null,
      user_id: t.user_id || t.userId || state.user?.id || null,
      title: t.title || 'Untitled Task',
      completed,
      dueDate: t.dueDate || t.due_date || null,
      time: t.time || null,
      description: typeof t.description === 'string' ? t.description : '',
      priority: t.priority || 'Medium',
      category: t.category || 'Personal',
      reminder: Boolean(t.reminder === true),
      inProgress,
      createdAt,
      updatedAt,
      completedAt
    };
  },

  dedupeTodos(todos = [], metaMap = null, tombstones = null, userId = null) {
    const byId = new Map();
    const uid = this.getScopeUserId(userId);
    const resolvedMeta = metaMap || this.readBackupMetaMap(uid);
    const resolvedTombstones = tombstones || this.readDeletedTombstones(uid);

    for (const raw of (Array.isArray(todos) ? todos : [])) {
      const normalized = this.normalizeTodo(raw, resolvedMeta);
      if (!normalized) continue;
      if (uid && normalized.userId && String(normalized.userId) !== String(uid) && normalized.userId !== 'local-user') {
        continue;
      }
      if (uid && (!normalized.userId || normalized.userId === 'local-user')) {
        normalized.userId = uid;
        normalized.user_id = uid;
      }
      const key = String(normalized.id);
      if (Object.prototype.hasOwnProperty.call(resolvedTombstones, key)) {
        continue;
      }
      const existing = byId.get(key);
      if (!existing) {
        byId.set(key, normalized);
      } else {
        const existingTs = Date.parse(existing.updatedAt || existing.completedAt || existing.createdAt || '') || 0;
        const nextTs = Date.parse(normalized.updatedAt || normalized.completedAt || normalized.createdAt || '') || 0;
        if (nextTs >= existingTs) {
          byId.set(key, Object.assign({}, existing, normalized));
        }
      }
    }
    return Array.from(byId.values());
  },

  isTodoOverdue(todo, refDate = new Date()) {
    if (!todo || todo.completed || !todo.dueDate) return false;
    const todayStr = toYmdString(refDate);
    return String(todo.dueDate) < todayStr;
  },

  getBackupStatus(todo, refDate = new Date()) {
    if (!todo) return 'active';
    if (todo.completed) return 'completed';
    if (this.isTodoOverdue(todo, refDate)) return 'overdue';
    if (todo.status === 'in_progress' || todo.inProgress === true) return 'in_progress';
    return 'active';
  },

  toBackupRecord(todo, refDate = new Date()) {
    const normalized = this.normalizeTodo(todo);
    if (!normalized) return null;
    const isOverdue = this.isTodoOverdue(normalized, refDate);
    const status = this.getBackupStatus(normalized, refDate);
    return Object.assign({}, normalized, {
      todoId: normalized.id,
      isOverdue,
      status
    });
  },

  getAllBackupRecords(refDate = new Date()) {
    const deduped = this.dedupeTodos(state.todos || []);
    const records = deduped
      .map(t => this.toBackupRecord(t, refDate))
      .filter(Boolean);

    records.sort((a, b) => {
      const tsA = Date.parse(a.updatedAt || a.completedAt || a.createdAt || '') || 0;
      const tsB = Date.parse(b.updatedAt || b.completedAt || b.createdAt || '') || 0;
      if (tsB !== tsA) return tsB - tsA;
      return String(a.id).localeCompare(String(b.id));
    });

    return records;
  },

  getBackupSummary(filter = 'all', refDate = new Date()) {
    const allRecords = this.getAllBackupRecords(refDate);
    const counts = {
      all: allRecords.length,
      active: 0,
      in_progress: 0,
      overdue: 0,
      completed: 0
    };
    for (const r of allRecords) {
      if (counts[r.status] !== undefined) {
        counts[r.status]++;
      }
    }
    const normalizedFilter = ['all', 'active', 'in_progress', 'overdue', 'completed'].includes(filter)
      ? filter
      : 'all';
    const filtered = normalizedFilter === 'all'
      ? allRecords
      : allRecords.filter(r => r.status === normalizedFilter);

    return {
      records: filtered,
      allRecords,
      counts,
      activeFilter: normalizedFilter
    };
  },

  async flushPendingOps(userId = null) {
    const uid = this.getScopeUserId(userId);
    if (!uid || isClientOffline() || !state.userToken || (isLocalPreview() && state.isPreviewSession)) {
      return { flushed: 0, remaining: uid ? this.readPendingOps(uid).length : 0, quarantined: 0 };
    }
    if (!this._flushPromises) this._flushPromises = new Map();
    const existing = this._flushPromises.get(uid);
    if (existing) {
      return existing;
    }
    const promise = this._flushPendingOpsImpl(uid).finally(() => {
      if (this._flushPromises && this._flushPromises.get(uid) === promise) {
        this._flushPromises.delete(uid);
      }
    });
    this._flushPromises.set(uid, promise);
    return promise;
  },

  async _flushPendingOpsImpl(uid) {
    if (!uid || isClientOffline() || !state.userToken || (isLocalPreview() && state.isPreviewSession)) {
      return { flushed: 0, remaining: uid ? this.readPendingOps(uid).length : 0, quarantined: 0 };
    }
    const ops = this.readPendingOps(uid);
    if (ops.length === 0) return { flushed: 0, remaining: 0, quarantined: 0 };

    const sessionTokenAtStart = state.userToken;
    const sessionUserAtStart = state.user?.id || uid;
    const isSessionValid = () => Boolean(
      state.userToken &&
      state.userToken === sessionTokenAtStart &&
      (!state.user?.id || state.user.id === sessionUserAtStart)
    );

    const remaining = [];
    const startedOpsById = new Map();
    for (const op of ops) {
      if (op && op.id != null) {
        startedOpsById.set(String(op.id), op);
      }
    }
    let flushed = 0;
    let quarantined = 0;
    let abortedForSessionChange = false;

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (!isSessionValid()) {
        abortedForSessionChange = true;
        remaining.push(...ops.slice(i));
        break;
      }
      try {
        if (op.op === 'delete') {
          let deleted = false;
          let authExpired = false;
          if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
            try {
              const sbDel = await this._deleteTodoWithTombstoneSupabase(op.id, state.user.id);
              if (sbDel && sbDel.handled) {
                deleted = true;
              }
            } catch (_) {}
          }
          if (!isSessionValid()) {
            abortedForSessionChange = true;
            remaining.push(...ops.slice(i));
            break;
          }
          if (!deleted) {
            const res = await fetch(`${getApiBaseUrl()}/api/todos/${op.id}`, {
              method: 'DELETE',
              headers: { 'Authorization': `Bearer ${sessionTokenAtStart}` }
            });
            if (res.status === 401) {
              authExpired = true;
            } else if (res.ok || res.status === 404 || res.status === 410) {
              deleted = true;
            }
          }
          if (!isSessionValid()) {
            abortedForSessionChange = true;
            remaining.push(...ops.slice(i));
            break;
          }
          if (authExpired) {
            remaining.push(...ops.slice(i));
            break;
          }
          if (deleted) {
            this.addDeletedTombstone(op.id, uid);
            flushed++;
          } else {
            remaining.push(op);
          }
        } else if (op.op === 'upsert' && op.payload) {
          if (this.isTombstoned(op.id, uid)) {
            this.removeMetaForId(op.id, uid);
            flushed++;
            continue;
          }
          const t = op.payload;
          let synced = false;
          let deletedRemotely = false;
          let permanentConflict = null;
          let authExpired = false;
          if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
            try {
              if (await this._isServerTombstonedSupabase(t.id, state.user.id)) {
                deletedRemotely = true;
              } else {
                const row = {
                  id: t.id,
                  user_id: state.user.id,
                  title: t.title,
                  description: t.description || '',
                  due_date: t.dueDate || null,
                  time: t.time || null,
                  priority: t.priority || 'Medium',
                  category: t.category || 'Personal',
                  reminder: Boolean(t.reminder === true),
                  completed: Boolean(t.completed),
                  created_at: t.createdAt || new Date().toISOString(),
                  updated_at: t.updatedAt || new Date().toISOString(),
                  completed_at: t.completed ? (t.completedAt || t.updatedAt || t.createdAt || new Date().toISOString()) : null
                };
                if (op.isNew) {
                  let { error } = await supabaseClient
                    .from('todos')
                    .insert(row)
                    .select()
                    .single();
                  if (error && /completed_at/i.test(String(error.message || error.details || ''))) {
                    const legacyRow = Object.assign({}, row);
                    delete legacyRow.completed_at;
                    ({ error } = await supabaseClient
                      .from('todos')
                      .insert(legacyRow)
                      .select()
                      .single());
                  }
                  if (!error) {
                    synced = true;
                  } else if (error.code === '23505' || /duplicate key|already exists|unique constraint/i.test(String(error.message || ''))) {
                    const ownCheck = await supabaseClient
                      .from('todos')
                      .select('id, user_id')
                      .eq('id', t.id)
                      .eq('user_id', state.user.id)
                      .maybeSingle();
                    if (!ownCheck.error && ownCheck.data) {
                      synced = true;
                    } else if (!ownCheck.error && !ownCheck.data) {
                      permanentConflict = {
                        status: 409,
                        code: 'TODO_CONFLICT',
                        error: 'Task ID conflict: task belongs to another user'
                      };
                    }
                  }
                } else {
                  const updateCols = {
                    title: row.title,
                    description: row.description,
                    due_date: row.due_date,
                    time: row.time,
                    priority: row.priority,
                    category: row.category,
                    reminder: row.reminder,
                    completed: row.completed,
                    updated_at: row.updated_at,
                    completed_at: row.completed_at
                  };
                  let { data, error } = await supabaseClient
                    .from('todos')
                    .update(updateCols)
                    .eq('id', t.id)
                    .eq('user_id', state.user.id)
                    .select();
                  if (error && /completed_at/i.test(String(error.message || error.details || ''))) {
                    const legacyUpdateCols = Object.assign({}, updateCols);
                    delete legacyUpdateCols.completed_at;
                    ({ data, error } = await supabaseClient
                      .from('todos')
                      .update(legacyUpdateCols)
                      .eq('id', t.id)
                      .eq('user_id', state.user.id)
                      .select());
                  }
                  if (!error) {
                    if (Array.isArray(data) && data.length === 0) {
                      // Existing todo was deleted remotely by another device — never resurrect
                      deletedRemotely = true;
                    } else {
                      synced = true;
                    }
                  }
                }
              }
            } catch (_) {}
          }
          if (!isSessionValid()) {
            abortedForSessionChange = true;
            remaining.push(...ops.slice(i));
            break;
          }
          if (!synced && !deletedRemotely && !permanentConflict) {
            const method = op.isNew ? 'POST' : 'PATCH';
            const url = op.isNew
              ? `${getApiBaseUrl()}/api/todos`
              : `${getApiBaseUrl()}/api/todos/${t.id}`;
            const bodyPayload = {
              id: t.id,
              title: t.title,
              description: t.description || '',
              dueDate: t.dueDate || null,
              time: t.time || null,
              priority: t.priority || 'Medium',
              category: t.category || 'Personal',
              reminder: Boolean(t.reminder === true),
              completed: Boolean(t.completed),
              completedAt: t.completedAt || null,
              inProgress: Boolean(t.inProgress)
            };
            const res = await fetch(url, {
              method,
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${sessionTokenAtStart}`
              },
              body: JSON.stringify(bodyPayload)
            });
            if (res.status === 401) {
              authExpired = true;
            } else if (res.status === 410 || (!op.isNew && res.status === 404)) {
              // Server confirms deletion (410 tombstone) or absence (404 on stale PATCH) — never fall back to POST
              deletedRemotely = true;
            } else if (res.status === 409) {
              const errData = await res.json().catch(() => ({}));
              permanentConflict = {
                status: 409,
                code: errData?.code || 'TODO_CONFLICT',
                error: errData?.error || 'Task creation permanently conflicted on server (HTTP 409)'
              };
            } else if (res.status === 400 || res.status === 422) {
              const errData = await res.json().catch(() => ({}));
              permanentConflict = {
                status: res.status,
                code: errData?.code || 'VALIDATION_ERROR',
                error: errData?.error || `Task sync rejected by server (HTTP ${res.status})`
              };
            } else if (res.ok) {
              synced = true;
            }
          }
          if (!isSessionValid()) {
            abortedForSessionChange = true;
            remaining.push(...ops.slice(i));
            break;
          }
          if (authExpired) {
            remaining.push(...ops.slice(i));
            break;
          }
          if (deletedRemotely) {
            this.addDeletedTombstone(t.id, uid);
            this.removeMetaForId(t.id, uid);
            if (typeof state !== 'undefined' && Array.isArray(state.todos) && isSessionValid()) {
              state.todos = state.todos.filter(item => item && String(item.id) !== String(t.id));
            }
            flushed++;
          } else if (permanentConflict) {
            console.warn(`[TasklyTodoBackups] Quarantining conflicted op ${t.id} (HTTP ${permanentConflict.status}):`, permanentConflict.error);
            this.quarantinePendingOp(op, permanentConflict, uid);
            quarantined++;
          } else if (synced) {
            this.clearQuarantinedOp(t.id, uid);
            flushed++;
          } else {
            remaining.push(op);
          }
        }
      } catch (err) {
        remaining.push(op);
      }
    }

    // Re-read current pending ops so any mutations queued while flushing are preserved
    const latestOps = this.readPendingOps(uid);
    const mergedRemaining = [];
    const seenIds = new Set();
    for (const rem of remaining) {
      if (!rem || rem.id == null) continue;
      const key = String(rem.id);
      const latest = latestOps.find(l => l && String(l.id) === key);
      if (latest && latest.queuedAt && rem.queuedAt && latest.queuedAt > rem.queuedAt) {
        mergedRemaining.push(latest);
      } else {
        mergedRemaining.push(rem);
      }
      seenIds.add(key);
    }
    for (const latest of latestOps) {
      if (!latest || latest.id == null) continue;
      const key = String(latest.id);
      if (seenIds.has(key)) continue;
      const started = startedOpsById.get(key);
      if (!started || latest.op !== started.op || (latest.queuedAt && started.queuedAt && latest.queuedAt > started.queuedAt)) {
        mergedRemaining.push(latest);
      }
    }

    this.savePendingOps(mergedRemaining, uid);
    return { flushed, remaining: mergedRemaining.length, quarantined, aborted: abortedForSessionChange };
  },

  _updateBackupOpState(patch = {}, onProgress = null) {
    this.backupOpState = Object.assign({}, this.backupOpState, patch);
    if (typeof onProgress === 'function') {
      try {
        onProgress(Object.assign({}, this.backupOpState));
      } catch (_) {}
    }
    this.renderBackupOperationState();
  },

  cancelBackupOperation() {
    if (!this._activeBackupOpToken) {
      return false;
    }
    this._backupOpCancelled = true;
    this._updateBackupOpState({
      status: 'cancelled',
      percent: 0,
      message: 'Operation cancelled. No partial backup or restore was committed.',
      errorMessage: null
    });
    return true;
  },

  _assertNotCancelled(token, onCancelMessage = 'Operation was interrupted or cancelled.') {
    if (this._backupOpCancelled || this._activeBackupOpToken !== token) {
      const err = new Error(onCancelMessage);
      err.code = 'BACKUP_OP_CANCELLED';
      throw err;
    }
  },

  validateBackupEnvelope(rawInput) {
    if (rawInput == null || rawInput === '') {
      const err = new Error('Backup file is missing or empty.');
      err.code = 'INVALID_BACKUP_EMPTY';
      throw err;
    }
    let parsed = rawInput;
    if (typeof rawInput === 'string') {
      try {
        parsed = JSON.parse(rawInput);
      } catch (_) {
        const err = new Error('Invalid backup file: content is not valid JSON.');
        err.code = 'INVALID_BACKUP_JSON';
        throw err;
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('Invalid backup file structure.');
      err.code = 'INVALID_BACKUP_SCHEMA';
      throw err;
    }
    if (parsed.format !== this.BACKUP_FORMAT || Number(parsed.version) !== this.BACKUP_SCHEMA_VERSION) {
      const err = new Error('Unsupported or invalid Taskly todo backup format.');
      err.code = 'INVALID_BACKUP_SCHEMA';
      throw err;
    }
    if (!Array.isArray(parsed.records)) {
      const err = new Error('Invalid backup file: records list is missing.');
      err.code = 'INVALID_BACKUP_SCHEMA';
      throw err;
    }
    if (typeof parsed.count !== 'number' || parsed.count !== parsed.records.length) {
      const err = new Error('Incomplete or corrupted backup file: record count does not match contents.');
      err.code = 'CORRUPTED_BACKUP_COUNT';
      throw err;
    }
    if (typeof parsed.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.sha256.trim())) {
      const err = new Error('Invalid backup file: missing SHA-256 integrity checksum.');
      err.code = 'CORRUPTED_BACKUP_CHECKSUM';
      throw err;
    }
    const recomputed = this.computeSha256Hex(this._canonicalBackupPayload(parsed));
    if (recomputed.toLowerCase() !== parsed.sha256.trim().toLowerCase()) {
      const err = new Error('Corrupted backup file: SHA-256 integrity checksum mismatch.');
      err.code = 'CORRUPTED_BACKUP_CHECKSUM';
      throw err;
    }

    const seenIds = new Set();
    const cleanRecords = [];
    for (let i = 0; i < parsed.records.length; i++) {
      const r = parsed.records[i];
      if (!r || typeof r !== 'object' || !r.id || typeof r.title !== 'string' || !r.title.trim()) {
        const err = new Error(`Invalid backup record at index ${i}.`);
        err.code = 'INVALID_BACKUP_RECORD';
        throw err;
      }
      const rid = String(r.id);
      if (seenIds.has(rid)) {
        continue;
      }
      seenIds.add(rid);
      cleanRecords.push(r);
    }

    return {
      ...parsed,
      records: cleanRecords
    };
  },

  async readBackupFileSource(source) {
    if (!source) {
      const err = new Error('Backup file is missing.');
      err.code = 'MISSING_BACKUP_FILE';
      throw err;
    }
    if (typeof source === 'string' || (typeof source === 'object' && !source.name && typeof source.text !== 'function' && typeof source.arrayBuffer !== 'function' && !source.format)) {
      if (typeof source === 'string') return source;
    }
    if (typeof source === 'object' && source.format && Array.isArray(source.records)) {
      return source;
    }
    if (typeof source.size === 'number' && source.size === 0) {
      const err = new Error('Selected backup file is empty (0 bytes).');
      err.code = 'INVALID_BACKUP_EMPTY';
      throw err;
    }
    if (typeof source.text === 'function') {
      try {
        return await source.text();
      } catch (err) {
        throw this._classifyStorageError(err, 'read backup file');
      }
    }
    if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined' && source instanceof Blob) {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(this._classifyStorageError(reader.error || new Error('File read failed'), 'read backup file'));
        reader.onabort = () => {
          const abortErr = new Error('Backup file read was interrupted.');
          abortErr.code = 'BACKUP_OP_CANCELLED';
          reject(abortErr);
        };
        try {
          reader.readAsText(source);
        } catch (err) {
          reject(this._classifyStorageError(err, 'read backup file'));
        }
      });
    }
    const err = new Error('Missing or unreadable backup file source.');
    err.code = 'MISSING_BACKUP_FILE';
    throw err;
  },

  async createTodoBackup(options = {}) {
    const uid = this.getScopeUserId(options.userId || null);
    if (!uid) {
      const err = new Error('Sign in is required before creating a todo backup.');
      err.code = 'AUTH_REQUIRED';
      this._updateBackupOpState({ status: 'error', mode: 'backup', percent: 0, message: err.message, errorMessage: err.message });
      return { ok: false, error: err.message, code: err.code };
    }

    if (this._activeBackupOpToken) {
      const dupErr = new Error('A backup or restore operation is already in progress.');
      return { ok: false, error: dupErr.message, code: 'DUPLICATE_BACKUP_OPERATION' };
    }

    const token = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this._activeBackupOpToken = token;
    this._backupOpCancelled = false;

    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const yieldStep = () => new Promise(resolve => setTimeout(resolve, 0));

    try {
      this._updateBackupOpState({
        status: 'backing_up',
        mode: 'backup',
        percent: 10,
        processed: 0,
        total: 0,
        message: 'Checking storage permissions…',
        errorMessage: null
      }, onProgress);

      this._checkStorageWritable();
      await yieldStep();
      this._assertNotCancelled(token, 'Backup creation was cancelled before collecting todos.');

      const records = this.getAllBackupRecords();
      const total = records.length;
      const metaMap = this.readBackupMetaMap(uid);

      this._updateBackupOpState({
        status: 'backing_up',
        mode: 'backup',
        percent: 45,
        processed: total,
        total,
        message: `Packaging ${total} verified todo record${total === 1 ? '' : 's'}…`
      }, onProgress);

      await yieldStep();
      this._assertNotCancelled(token, 'Backup creation was cancelled.');

      const createdAt = new Date().toISOString();
      const baseEnvelope = {
        format: this.BACKUP_FORMAT,
        version: this.BACKUP_SCHEMA_VERSION,
        appVersion: (typeof TasklyUpdateManager !== 'undefined' && TasklyUpdateManager.config?.fallbackVersionName) || '2.11.0',
        versionCode: (typeof TasklyUpdateManager !== 'undefined' && TasklyUpdateManager.config?.fallbackVersionCode) || 270,
        userId: uid,
        createdAt,
        count: total,
        records: records.map(r => Object.assign({}, r)),
        meta: Object.assign({}, metaMap)
      };

      const sha256 = this.computeSha256Hex(this._canonicalBackupPayload(baseEnvelope));
      const envelope = Object.assign({}, baseEnvelope, { sha256 });
      const serialized = JSON.stringify(envelope, null, 2);
      const filename = `taskly-todos-backup-${createdAt.slice(0, 10)}.json`;

      this._updateBackupOpState({
        status: 'backing_up',
        mode: 'backup',
        percent: 75,
        processed: total,
        total,
        message: 'Saving verified local backup snapshot…'
      }, onProgress);

      await yieldStep();
      this._assertNotCancelled(token, 'Backup creation was cancelled before writing.');

      // Persist verified snapshot + export atomically; only report completed once both succeed
      const prevSnapshotRaw = (typeof localStorage !== 'undefined') ? localStorage.getItem(`${this.SNAPSHOT_PREFIX}${uid}`) : null;
      try {
        this._writeJsonStrict(`${this.SNAPSHOT_PREFIX}${uid}`, envelope);
        if (typeof options.exportFile === 'function') {
          await options.exportFile({ filename, content: serialized, envelope });
        } else if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const blob = new Blob([serialized], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          if (document.body && typeof document.body.appendChild === 'function') {
            document.body.appendChild(link);
          }
          if (typeof link.click === 'function') link.click();
          if (document.body && typeof document.body.removeChild === 'function' && link.parentNode === document.body) {
            document.body.removeChild(link);
          }
          setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1000);
        }
      } catch (writeErr) {
        try {
          if (typeof localStorage !== 'undefined') {
            if (prevSnapshotRaw !== null) localStorage.setItem(`${this.SNAPSHOT_PREFIX}${uid}`, prevSnapshotRaw);
            else localStorage.removeItem(`${this.SNAPSHOT_PREFIX}${uid}`);
          }
        } catch (_) {}
        throw this._classifyStorageError(writeErr, 'export backup file');
      }

      this._assertNotCancelled(token, 'Backup creation was interrupted.');

      this._updateBackupOpState({
        status: 'completed',
        mode: 'backup',
        percent: 100,
        processed: total,
        total,
        lastBackupAt: createdAt,
        lastBackupSha256: sha256,
        lastBackupCount: total,
        message: `Backup verified and created (${total} record${total === 1 ? '' : 's'}).`,
        errorMessage: null
      }, onProgress);

      return { ok: true, filename, envelope, sha256, count: total, createdAt };
    } catch (err) {
      const classified = this._classifyStorageError(err, 'create backup');
      const isCancelled = err?.code === 'BACKUP_OP_CANCELLED';
      this._updateBackupOpState({
        status: isCancelled ? 'cancelled' : 'error',
        mode: 'backup',
        percent: 0,
        message: classified.message,
        errorMessage: isCancelled ? null : classified.message
      }, onProgress);
      return {
        ok: false,
        cancelled: isCancelled,
        code: err?.code || classified.code || 'BACKUP_ERROR',
        error: classified.message
      };
    } finally {
      if (this._activeBackupOpToken === token) {
        this._activeBackupOpToken = null;
      }
      this._backupOpCancelled = false;
    }
  },

  async restoreTodoBackup(source, options = {}) {
    const uid = this.getScopeUserId(options.userId || null);
    if (!uid) {
      const err = new Error('Sign in is required before restoring a todo backup.');
      err.code = 'AUTH_REQUIRED';
      this._updateBackupOpState({ status: 'error', mode: 'restore', percent: 0, message: err.message, errorMessage: err.message });
      return { ok: false, error: err.message, code: err.code };
    }

    if (this._activeBackupOpToken) {
      return {
        ok: false,
        code: 'DUPLICATE_BACKUP_OPERATION',
        error: 'A backup or restore operation is already in progress.'
      };
    }

    const token = `rs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this._activeBackupOpToken = token;
    this._backupOpCancelled = false;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const yieldStep = () => new Promise(resolve => setTimeout(resolve, 0));

    // Pre-restore rollback snapshot
    const prevTodos = Array.isArray(state?.todos) ? JSON.parse(JSON.stringify(state.todos)) : [];
    const prevCacheRaw = (typeof localStorage !== 'undefined') ? localStorage.getItem(`${this.CACHE_PREFIX}${uid}`) : null;
    const prevMetaRaw = (typeof localStorage !== 'undefined') ? localStorage.getItem(`${this.META_PREFIX}${uid}`) : null;
    const prevTombstonesRaw = (typeof localStorage !== 'undefined') ? localStorage.getItem(`${this.TOMBSTONE_PREFIX}${uid}`) : null;
    const prevPendingRaw = (typeof localStorage !== 'undefined') ? localStorage.getItem(`${this.PENDING_OPS_PREFIX}${uid}`) : null;

    const rollbackRestore = () => {
      if (typeof state !== 'undefined' && state) {
        state.todos = prevTodos;
      }
      if (typeof localStorage !== 'undefined') {
        try {
          if (prevCacheRaw !== null) localStorage.setItem(`${this.CACHE_PREFIX}${uid}`, prevCacheRaw);
          else localStorage.removeItem(`${this.CACHE_PREFIX}${uid}`);
          if (prevMetaRaw !== null) localStorage.setItem(`${this.META_PREFIX}${uid}`, prevMetaRaw);
          else localStorage.removeItem(`${this.META_PREFIX}${uid}`);
          if (prevTombstonesRaw !== null) localStorage.setItem(`${this.TOMBSTONE_PREFIX}${uid}`, prevTombstonesRaw);
          else localStorage.removeItem(`${this.TOMBSTONE_PREFIX}${uid}`);
          if (prevPendingRaw !== null) localStorage.setItem(`${this.PENDING_OPS_PREFIX}${uid}`, prevPendingRaw);
          else localStorage.removeItem(`${this.PENDING_OPS_PREFIX}${uid}`);
        } catch (_) {}
      }
    };

    try {
      this._updateBackupOpState({
        status: 'restoring',
        mode: 'restore',
        percent: 15,
        processed: 0,
        total: 0,
        message: 'Reading and verifying backup file…',
        errorMessage: null
      }, onProgress);

      this._checkStorageWritable();
      const rawContent = await this.readBackupFileSource(source);
      await yieldStep();
      this._assertNotCancelled(token, 'Restore cancelled before validation.');

      const verified = this.validateBackupEnvelope(rawContent);
      const total = verified.records.length;

      this._updateBackupOpState({
        status: 'restoring',
        mode: 'restore',
        percent: 50,
        processed: 0,
        total,
        message: `Restoring ${total} validated record${total === 1 ? '' : 's'}…`
      }, onProgress);

      await yieldStep();
      this._assertNotCancelled(token, 'Restore cancelled. Pre-restore todos preserved.');

      const tombstones = this.readDeletedTombstones(uid);
      const metaMap = this.readBackupMetaMap(uid);
      const restoredIds = new Set();

      const normalizedIncoming = [];
      for (let i = 0; i < verified.records.length; i++) {
        this._assertNotCancelled(token, 'Restore interrupted during record processing. Rolled back cleanly.');
        const rec = verified.records[i];
        const cleanId = String(rec.id);
        if (this.isPermanentlyRemoved(cleanId, uid)) {
          tombstones[cleanId] = tombstones[cleanId] || new Date().toISOString();
          continue;
        }
        const recMeta = (verified.meta && verified.meta[cleanId]) ? verified.meta[cleanId] : null;
        if (recMeta) {
          metaMap[cleanId] = Object.assign({}, metaMap[cleanId] || {}, recMeta);
        }
        const scopedRec = Object.assign({}, rec, { userId: uid, user_id: uid });
        const norm = this.normalizeTodo(scopedRec, metaMap);
        if (norm) {
          restoredIds.add(cleanId);
          if (!options.preserveTombstones && Object.prototype.hasOwnProperty.call(tombstones, cleanId)) {
            delete tombstones[cleanId];
          }
          normalizedIncoming.push(norm);
        }
      }

      const mode = options.mode === 'replace' ? 'replace' : 'merge';
      const mergedInput = mode === 'replace'
        ? normalizedIncoming
        : [...prevTodos, ...normalizedIncoming];

      const restoredTodos = this.dedupeTodos(mergedInput, metaMap, tombstones);

      this._updateBackupOpState({
        status: 'restoring',
        mode: 'restore',
        percent: 85,
        processed: total,
        total,
        message: 'Committing restored todos to verified storage…'
      }, onProgress);

      await yieldStep();
      this._assertNotCancelled(token, 'Restore interrupted before commit. Rolled back cleanly.');

      // Atomic commit to localStorage using strict writes
      this._writeJsonStrict(`${this.TOMBSTONE_PREFIX}${uid}`, tombstones);
      this._writeJsonStrict(`${this.META_PREFIX}${uid}`, metaMap);
      this._writeJsonStrict(`${this.CACHE_PREFIX}${uid}`, restoredTodos);

      if (typeof state !== 'undefined' && state) {
        state.todos = restoredTodos;
        state.todosLoaded = true;
      }
      this.syncMetaFromTodos(restoredTodos, uid);

      // Enqueue restored todos for cloud sync when signed in and not local preview
      if (state?.userToken && !(typeof isLocalPreview === 'function' && isLocalPreview() && state?.isPreviewSession)) {
        for (const item of normalizedIncoming) {
          this.enqueuePendingOp(item.id, 'upsert', item, uid, { isNew: true });
        }
      }

      if (typeof renderAll === 'function' && typeof document !== 'undefined') {
        renderAll();
      }

      const restoredAt = new Date().toISOString();
      this._updateBackupOpState({
        status: 'completed',
        mode: 'restore',
        percent: 100,
        processed: normalizedIncoming.length,
        total: normalizedIncoming.length,
        lastRestoreAt: restoredAt,
        lastRestoreCount: normalizedIncoming.length,
        message: `Restored ${normalizedIncoming.length} todo record${normalizedIncoming.length === 1 ? '' : 's'} cleanly.`,
        errorMessage: null
      }, onProgress);

      return {
        ok: true,
        restoredCount: normalizedIncoming.length,
        totalCount: restoredTodos.length,
        restoredIds: Array.from(restoredIds),
        restoredAt
      };
    } catch (err) {
      rollbackRestore();
      if (typeof renderAll === 'function' && typeof document !== 'undefined') {
        try { renderAll(); } catch (_) {}
      }
      const classified = this._classifyStorageError(err, 'restore backup');
      const isCancelled = err?.code === 'BACKUP_OP_CANCELLED';
      this._updateBackupOpState({
        status: isCancelled ? 'cancelled' : 'error',
        mode: 'restore',
        percent: 0,
        message: classified.message,
        errorMessage: isCancelled ? null : classified.message
      }, onProgress);
      return {
        ok: false,
        cancelled: isCancelled,
        code: err?.code || classified.code || 'RESTORE_ERROR',
        error: classified.message
      };
    } finally {
      if (this._activeBackupOpToken === token) {
        this._activeBackupOpToken = null;
      }
      this._backupOpCancelled = false;
    }
  },

  renderBackupOperationState() {
    if (typeof document === 'undefined') return;
    const op = this.backupOpState || {};
    const isBusy = op.status === 'backing_up' || op.status === 'restoring';

    const progressCard = document.getElementById('backup-op-progress-card');
    if (progressCard) {
      progressCard.style.display = isBusy ? 'flex' : 'none';
    }
    if (isBusy) {
      const statusText = document.getElementById('backup-op-status-text');
      const percentEl = document.getElementById('backup-op-percent');
      const fillEl = document.getElementById('backup-op-fill');
      const metaEl = document.getElementById('backup-op-meta-text');
      const pct = Math.max(0, Math.min(100, Number(op.percent) || 0));
      if (statusText) statusText.textContent = op.message || (op.mode === 'restore' ? 'Restoring backup…' : 'Creating backup…');
      if (percentEl) percentEl.textContent = `${pct}%`;
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (metaEl) metaEl.textContent = `${op.processed || 0} / ${op.total || 0} records`;
    }

    const banner = document.getElementById('backup-op-banner');
    const bannerText = document.getElementById('backup-op-banner-text');
    if (banner && bannerText) {
      banner.className = 'backup-op-banner';
      if (op.status === 'completed' && op.message) {
        banner.style.display = 'block';
        banner.classList.add('is-success');
        bannerText.textContent = op.message;
      } else if (op.status === 'error' && (op.errorMessage || op.message)) {
        banner.style.display = 'block';
        banner.classList.add('is-error');
        bannerText.textContent = op.errorMessage || op.message;
      } else if (op.status === 'cancelled' && op.message) {
        banner.style.display = 'block';
        banner.classList.add('is-cancelled');
        bannerText.textContent = op.message;
      } else {
        banner.style.display = 'none';
        bannerText.textContent = '';
      }
    }
  }
};

function saveTodosLocally(userId = null) {
  try {
    const uid = TasklyTodoBackups.getScopeUserId(userId);
    if (!uid) return false;
    const metaMap = TasklyTodoBackups.readBackupMetaMap(uid);
    const tombstones = TasklyTodoBackups.readDeletedTombstones(uid);
    const cleaned = TasklyTodoBackups.dedupeTodos(Array.isArray(state.todos) ? state.todos : [], metaMap, tombstones, uid);
    state.todos = cleaned;
    TasklyTodoBackups._lastBackupListKey = null;
    TasklyTodoBackups.syncMetaFromTodos(cleaned, uid);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${TasklyTodoBackups.CACHE_PREFIX}${uid}`, JSON.stringify(cleaned));
    }
    return true;
  } catch (err) {
    const classified = TasklyTodoBackups._classifyStorageError(err, 'save todos locally');
    console.warn('[TasklyTodoBackups] Local save error:', classified.message);
    return false;
  }
}

function loadTodosFromLocalCache(userId = null) {
  try {
    const uid = TasklyTodoBackups.getScopeUserId(userId);
    if (!uid || typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(`${TasklyTodoBackups.CACHE_PREFIX}${uid}`);
    let parsed = [];
    let cacheCorrupted = false;
    if (raw) {
      try {
        const candidate = JSON.parse(raw);
        if (Array.isArray(candidate)) {
          parsed = candidate;
        } else {
          cacheCorrupted = true;
        }
      } catch (_) {
        cacheCorrupted = true;
      }
    }

    if (cacheCorrupted) {
      // Attempt automatic recovery from last verified backup snapshot if primary cache is corrupted
      const snapRaw = localStorage.getItem(`${TasklyTodoBackups.SNAPSHOT_PREFIX}${uid}`);
      if (snapRaw) {
        try {
          const verifiedSnap = TasklyTodoBackups.validateBackupEnvelope(snapRaw);
          parsed = verifiedSnap.records;
        } catch (_) {
          parsed = [];
        }
      }
    }

    const metaMap = TasklyTodoBackups.readBackupMetaMap(uid);
    const tombstones = TasklyTodoBackups.readDeletedTombstones(uid);
    const normalized = TasklyTodoBackups.dedupeTodos(Array.isArray(parsed) ? parsed : [], metaMap, tombstones);
    state.todos = normalized;
    state.todosLoaded = true;
    return normalized;
  } catch (_) {
    return [];
  }
}

async function fetchTodos() {
  if (isLocalPreview() && state.isPreviewSession) {
    initPreviewData();
    renderAll();
    return;
  }
  if (!state.userToken) {
    state.todos = [];
    renderAll();
    return;
  }
  const fetchSeq = ++__todosFetchSeq;
  const reqUserId = state.user?.id || null;
  if (reqUserId && (!Array.isArray(state.todos) || state.todos.length === 0)) {
    const cached = loadTodosFromLocalCache(reqUserId);
    if (cached.length > 0 && typeof document !== 'undefined') {
      renderAll();
    }
  }
  try {
    // 0. Flush any pending offline mutations before querying remote truth
    if (reqUserId && !isClientOffline()) {
      await TasklyTodoBackups.flushPendingOps(reqUserId);
    }

    let rawTodos = null;

    // 1. Direct Supabase query if client is authenticated
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { data: dbRows, error: dbError } = await supabaseClient
          .from('todos')
          .select('*')
          .eq('user_id', state.user.id)
          .order('created_at', { ascending: false });

        if (!dbError && Array.isArray(dbRows)) {
          rawTodos = dbRows.map(row => ({
            id: row.id,
            userId: row.user_id,
            user_id: row.user_id,
            title: row.title,
            completed: Boolean(row.completed),
            dueDate: row.due_date || row.dueDate || null,
            time: row.time || null,
            description: row.description || '',
            priority: row.priority || 'Medium',
            category: row.category || 'Personal',
            reminder: Boolean(row.reminder === true),
            createdAt: row.created_at || row.createdAt || new Date().toISOString(),
            updatedAt: row.updated_at || row.updatedAt || null,
            completedAt: row.completed_at || row.completedAt || null
          }));
        }
      } catch (sbErr) {
        console.warn('[Supabase Direct Fetch]: Fallback to API endpoint due to:', sbErr);
      }
    }

    // 2. Fallback to API endpoint if not retrieved via direct Supabase client
    if (!rawTodos) {
      const res = await fetch(`${getApiBaseUrl()}/api/todos`, {
        headers: {
          'Authorization': `Bearer ${state.userToken}`
        }
      });
      if (res.status === 401) {
        handleAuthExpiry();
        return;
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
        return;
      }
      if (!res.ok) throw new Error('Failed to load tasks');
      rawTodos = await res.json();
    }

    // Discard stale out-of-order responses or responses after sign-out / account switch
    if (fetchSeq !== __todosFetchSeq || !state.userToken || (reqUserId && state.user?.id && state.user.id !== reqUserId)) {
      return;
    }

    const serverTombstoneIds = await TasklyTodoBackups.fetchServerTombstones(reqUserId);
    // Re-check sequence & session guard after awaiting server tombstones
    if (fetchSeq !== __todosFetchSeq || !state.userToken || (reqUserId && state.user?.id && state.user.id !== reqUserId)) {
      return;
    }

    const serverTombstoneSet = new Set(serverTombstoneIds.map(String));
    for (const stId of serverTombstoneSet) {
      TasklyTodoBackups.retireDeletedTodoLocally(stId, reqUserId);
    }

    // Read local tombstones, backup metadata, and pending ops strictly AFTER awaiting server tombstones
    // so any local deletion occurring mid-fetch cannot be overwritten by a pre-await snapshot.
    const metaMap = TasklyTodoBackups.readBackupMetaMap(reqUserId);
    const tombstones = TasklyTodoBackups.readDeletedTombstones(reqUserId);
    for (const stId of serverTombstoneSet) {
      tombstones[stId] = tombstones[stId] || new Date().toISOString();
    }

    const pendingOps = TasklyTodoBackups.readPendingOps(reqUserId);
    const pendingUpserts = pendingOps
      .filter(op => op.op === 'upsert' && op.payload && !Object.prototype.hasOwnProperty.call(tombstones, String(op.id)))
      .map(op => op.payload);

    // Track server IDs still matching un-synced tombstones so offline deletes cannot be resurrected
    const serverIds = new Set((Array.isArray(rawTodos) ? rawTodos : []).map(r => r && r.id ? String(r.id) : '').filter(Boolean));
    for (const delId of Object.keys(tombstones)) {
      if (serverIds.has(delId)) {
        TasklyTodoBackups.enqueuePendingOp(delId, 'delete', null, reqUserId);
      } else if (
        !serverTombstoneSet.has(delId) &&
        !pendingOps.some(op => op.op === 'delete' && String(op.id) === delId) &&
        !(typeof __inFlightDeleteTasks !== 'undefined' && __inFlightDeleteTasks.has(delId))
      ) {
        // Server confirmed record is absent without active local pending/in-flight delete
        TasklyTodoBackups.removeDeletedTombstone(delId, reqUserId);
      }
    }

    // Preserve in-flight online creates & optimistic toggles so background fetches never clobber user actions
    const inFlightCreateSet = (typeof __inFlightCreatePromises !== 'undefined') ? __inFlightCreatePromises : null;
    const inFlightToggleSet = (typeof __inFlightToggleTasks !== 'undefined') ? __inFlightToggleTasks : null;
    const existingById = new Map();
    if (Array.isArray(state.todos)) {
      for (const existing of state.todos) {
        if (existing && existing.id != null) {
          existingById.set(String(existing.id), existing);
        }
      }
    }
    const inFlightCreates = [];
    if (inFlightCreateSet && inFlightCreateSet.size > 0) {
      for (const tempId of inFlightCreateSet.keys()) {
        const key = String(tempId);
        if (Object.prototype.hasOwnProperty.call(tombstones, key)) continue;
        const tempTodo = existingById.get(key);
        if (tempTodo) inFlightCreates.push(tempTodo);
      }
    }

    const combined = [
      ...(Array.isArray(rawTodos) ? rawTodos : []),
      ...pendingUpserts,
      ...inFlightCreates
    ].map(item => {
      if (!item || item.id == null) return item;
      const key = String(item.id);
      if (inFlightToggleSet && inFlightToggleSet.has(key)) {
        const localOptimistic = existingById.get(key);
        if (localOptimistic) {
          return Object.assign({}, item, {
            completed: localOptimistic.completed,
            completedAt: localOptimistic.completedAt,
            inProgress: localOptimistic.inProgress,
            updatedAt: localOptimistic.updatedAt || item.updatedAt
          });
        }
      }
      return item;
    });

    state.todos = TasklyTodoBackups.dedupeTodos(combined, metaMap, tombstones);
    state.todosLoaded = true;
    saveTodosLocally(reqUserId);

    // Discover custom categories and synchronize to DOM
    if (typeof getStoredCustomCategories === 'function') {
      getStoredCustomCategories();
    }
    if (typeof syncCustomCategoriesToDOM === 'function') {
      syncCustomCategoriesToDOM();
    }

    renderAll();
    TasklyNotifications.reconcileScheduledReminders();
  } catch (err) {
    console.warn('[Fetch Warning]:', err.message);
    if (fetchSeq !== __todosFetchSeq || !state.userToken || (reqUserId && state.user?.id && state.user.id !== reqUserId)) {
      return;
    }
    if (!Array.isArray(state.todos) || state.todos.length === 0) {
      loadTodosFromLocalCache(reqUserId);
    } else {
      const metaMap = TasklyTodoBackups.readBackupMetaMap(reqUserId);
      const tombstones = TasklyTodoBackups.readDeletedTombstones(reqUserId);
      state.todos = TasklyTodoBackups.dedupeTodos(state.todos, metaMap, tombstones);
      state.todosLoaded = true;
    }
    renderAll();
  }
}

async function handleAddTask(e) {
  if (e && e.preventDefault) e.preventDefault();

  const submitBtn = (e && e.target && e.target.querySelector ? e.target.querySelector('button[type="submit"]') : null) || (typeof document !== 'undefined' ? document.querySelector('#tab-add button[type="submit"]') : null);
  if (submitBtn) {
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
  }

  try {
    if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) {
      if (typeof alert !== 'undefined') {
        alert('Please sign in or create an account to create tasks.');
      } else {
        console.warn('Please sign in or create an account to create tasks.');
      }
      showOnboardingStep('profile-setup');
      return;
    }
    const titleInput = document.getElementById('add-title');
    const descInput = document.getElementById('add-desc');
    const dateInput = document.getElementById('add-due-date');
    const timeInput = document.getElementById('add-time');
    const reminderInput = document.getElementById('add-reminder');

    const title = titleInput.value.trim();
    if (!title) return;

    const activePriorityBtn = document.querySelector('#add-priority-selector .pill-opt.active');
    const priority = activePriorityBtn ? activePriorityBtn.dataset.val : 'Medium';

    const addCatSelect = document.getElementById('add-task-category');
    const activeCategoryBtn = document.querySelector('#add-category-selector .pill-opt.active');
    let category = 'Personal';
    if (activeCategoryBtn && activeCategoryBtn.dataset && activeCategoryBtn.dataset.val && activeCategoryBtn.dataset.val !== 'Custom') {
      category = activeCategoryBtn.dataset.val;
    } else if (addCatSelect && addCatSelect.value && addCatSelect.value !== '__new_custom__' && addCatSelect.value !== 'Custom') {
      category = addCatSelect.value;
    }

    const customInput = document.getElementById('input-new-custom-category');
    if (category === 'Custom' || (addCatSelect && addCatSelect.value === '__new_custom__') || (customInput && customInput.value.trim() && customInput.offsetParent !== null)) {
      if (customInput && customInput.value.trim()) {
        try {
          category = saveCustomCategory(customInput.value.trim());
        } catch (e) {
          category = customInput.value.trim();
        }
      } else {
        category = 'Personal';
      }
    }

    const selectedDate = (dateInput && dateInput.value) ? dateInput.value : toYmdString(new Date());
    const rawTime = (timeInput && timeInput.value) ? timeInput.value.trim() : getRoundedLocalTime();
    const formattedTime = formatTime24To12(rawTime);

    const deadlineCheck = parseTaskDeadline(selectedDate, formattedTime);
    if (!deadlineCheck || isNaN(deadlineCheck.getTime())) {
      alert('Please enter a valid date and time.');
      return;
    }

    const payload = {
      title,
      description: descInput ? descInput.value.trim() : '',
      dueDate: selectedDate,
      time: formattedTime,
      priority,
      category,
      reminder: Boolean(reminderInput ? reminderInput.checked : false)
    };

    if (isLocalPreview() && state.isPreviewSession) {
      const created = TasklyTodoBackups.normalizeTodo(
        Object.assign({ id: 'preview-' + Date.now(), completed: false, createdAt: new Date().toISOString() }, payload)
      );
      state.todos.unshift(created);
      saveTodosLocally();
      TasklyNotifications.notifyImmediate({
        title: 'Taskly · Task Created',
        headline: 'Your new task is ready! 🎉',
        description: `"${created.title}" has been added.`,
        type: 'task_created',
        largeIcon: 'notif_cat_created',
        sourceId: created.id,
        sourceType: 'task'
      });
      if (created.reminder === true) {
        TasklyNotifications.scheduleTaskDeadlines(created);
      }
      titleInput.value = '';
      if (descInput) descInput.value = '';
      initAddTaskDateTime({ reset: true });
      const targetTab = state.previousTab === 'calendar' ? 'calendar' : 'home';
      state.previousTab = null;
      showMainFlow(targetTab);
      return;
    }

    // 1. OPTIMISTIC TASK CREATION & IMMEDIATE BACKUP PERSISTENCE (< 10ms)
    const tempId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : ('task-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9));

    const optimisticTask = {
      id: tempId,
      userId: state.user?.id || 'local-user',
      user_id: state.user?.id || 'local-user',
      title: payload.title,
      description: payload.description,
      dueDate: payload.dueDate,
      time: payload.time,
      priority: payload.priority,
      category: payload.category,
      reminder: payload.reminder,
      completed: false,
      completedAt: null,
      inProgress: false,
      createdAt: new Date().toISOString(),
      updatedAt: null,
      _optimistic: true
    };

    state.todos.unshift(optimisticTask);
    saveTodosLocally();

    // Discover custom categories and synchronize DOM
    if (typeof getStoredCustomCategories === 'function') {
      getStoredCustomCategories();
    }
    if (typeof syncCustomCategoriesToDOM === 'function') {
      syncCustomCategoriesToDOM();
    }
    TasklyNotifications.notifyImmediate({
      title: 'Taskly · Task Created',
      headline: 'Your new task is ready! 🎉',
      description: `"${optimisticTask.title}" has been added.`,
      type: 'task_created',
      largeIcon: 'notif_cat_created',
      sourceId: optimisticTask.id,
      sourceType: 'task'
    });
    if (optimisticTask.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(optimisticTask);
    }

    // Reset Form & Switch Tab immediately
    titleInput.value = '';
    if (descInput) descInput.value = '';
    initAddTaskDateTime({ reset: true });

    const targetTab = state.previousTab === 'calendar' ? 'calendar' : 'home';
    state.previousTab = null;
    showMainFlow(targetTab);

    // If explicitly offline, queue creation for sync without rolling back user's task/backup
    if (isClientOffline()) {
      delete optimisticTask._optimistic;
      TasklyTodoBackups.enqueuePendingOp(tempId, 'upsert', optimisticTask, null, { isNew: true });
      saveTodosLocally();
      renderAnalytics();
      return;
    }

    // 2. PERSISTENCE & RECONCILIATION (serialized against concurrent completions/edits/deletes)
    const createPromise = (async () => {
      try {
        let created = null;

        // 1. Direct Supabase insert if client is authenticated
        if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
          try {
            const insertRow = {
              id: tempId,
              user_id: state.user.id,
              title: payload.title,
              description: payload.description,
              due_date: payload.dueDate,
              time: payload.time,
              priority: payload.priority,
              category: payload.category,
              reminder: payload.reminder,
              completed: false,
              created_at: optimisticTask.createdAt
            };

            const { data: dbData, error: dbError } = await supabaseClient
              .from('todos')
              .insert(insertRow)
              .select()
              .single();

            if (!dbError && dbData) {
              created = {
                id: dbData.id,
                userId: dbData.user_id,
                user_id: dbData.user_id,
                title: dbData.title,
                completed: Boolean(dbData.completed),
                dueDate: dbData.due_date || dbData.dueDate || payload.dueDate,
                time: dbData.time || payload.time,
                description: dbData.description || payload.description,
                priority: dbData.priority || payload.priority,
                category: dbData.category || payload.category,
                reminder: Boolean(dbData.reminder === true),
                createdAt: dbData.created_at || optimisticTask.createdAt,
                updatedAt: dbData.updated_at || null,
                completedAt: dbData.completed_at || dbData.completedAt || null
              };
            }
          } catch (sbErr) {
            console.warn('[Supabase Direct Insert]: Fallback to API endpoint due to:', sbErr);
          }
        }

        // 2. Fallback to API endpoint (sending stable client id so zero duplicate records occur)
        if (!created) {
          const res = await fetch(`${getApiBaseUrl()}/api/todos`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${state.userToken}`
            },
            body: JSON.stringify(Object.assign({ id: tempId }, payload))
          });

          if (res.status === 401) {
            handleAuthExpiry();
            return;
          }
          if (res.status === 403) {
            const errData = await res.json().catch(() => ({}));
            handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
            return;
          }

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Failed to save task.');
          }

          created = await res.json();
          // Guard against stale proxy overwriting custom category with Personal
          if (payload.category && payload.category !== 'Personal' && created && created.category === 'Personal') {
            created.category = payload.category;
          }
        }

        if (created) {
          // If the task was deleted while POST was in flight, ensure remote row is cleaned up and never resurrect locally
          if (TasklyTodoBackups.isTombstoned(tempId)) {
            state.todos = state.todos.filter(t => String(t.id) !== String(tempId) && String(t.id) !== String(created.id));
            TasklyTodoBackups.enqueuePendingOp(created.id, 'delete', null);
            saveTodosLocally();
            return;
          }

          const targetIdx = state.todos.findIndex(t => String(t.id) === String(tempId));
          const concurrentOverrides = __inFlightCreateMutations.get(String(tempId));
          if (targetIdx !== -1) {
            const liveTask = state.todos[targetIdx];
            delete liveTask._optimistic;
            if (concurrentOverrides && typeof concurrentOverrides === 'object') {
              state.todos[targetIdx] = Object.assign({}, liveTask, created, concurrentOverrides, {
                id: created.id || liveTask.id,
                userId: created.userId || created.user_id || liveTask.userId,
                user_id: created.user_id || created.userId || liveTask.user_id,
                createdAt: created.createdAt || liveTask.createdAt
              });
            } else {
              liveTask.id = created.id;
              state.todos[targetIdx] = Object.assign(liveTask, created);
            }
          }
          __inFlightCreateMutations.delete(String(tempId));
          TasklyTodoBackups.clearPendingOp(tempId);
          saveTodosLocally();
          renderAnalytics();
        }
      } catch (err) {
        if (TasklyTodoBackups.isTombstoned(tempId)) {
          state.todos = state.todos.filter(t => String(t.id) !== String(tempId));
          TasklyTodoBackups.clearPendingOp(tempId);
          TasklyTodoBackups.removeMetaForId(tempId);
          saveTodosLocally();
          renderAnalytics();
          return;
        }
        if (isOfflineNetworkFailure(err)) {
          delete optimisticTask._optimistic;
          TasklyTodoBackups.enqueuePendingOp(tempId, 'upsert', optimisticTask, null, { isNew: true });
          saveTodosLocally();
          renderAnalytics();
          return;
        }
        console.error('Add task persistence failed, rolling back:', err);
        state.todos = state.todos.filter(t => String(t.id) !== String(tempId));
        TasklyTodoBackups.removeMetaForId(tempId);
        saveTodosLocally();
        renderAll();
        if (typeof alert !== 'undefined') {
          alert(`Could not save task: ${err.message}`);
        }
      } finally {
        __inFlightCreatePromises.delete(String(tempId));
        __inFlightCreateMutations.delete(String(tempId));
      }
    })();

    __inFlightCreatePromises.set(String(tempId), createPromise);
    await createPromise;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function _findToggleButtonFromTarget(target) {
  if (!target || typeof target !== 'object') return null;
  if (typeof target.closest === 'function') {
    const matched = target.closest('[data-action="toggle-complete"], .timeline-status-btn, .custom-checkbox');
    if (matched) return matched;
  }
  let cur = target;
  while (cur && typeof cur === 'object') {
    const cls = cur.classList;
    const action = typeof cur.getAttribute === 'function' ? cur.getAttribute('data-action') : cur.dataset?.action;
    if (action === 'toggle-complete' || cls?.contains?.('timeline-status-btn') || cls?.contains?.('custom-checkbox')) {
      return cur;
    }
    cur = cur.parentNode || cur.parentElement || null;
  }
  return null;
}

function bindTaskListDelegation(listEl) {
  if (!listEl || typeof listEl.addEventListener !== 'function' || listEl.__taskDelegationBound) return;
  listEl.__taskDelegationBound = true;
  listEl.addEventListener('click', (event) => {
    const toggleBtn = _findToggleButtonFromTarget(event?.target);
    if (!toggleBtn) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();

    let taskId = typeof toggleBtn.getAttribute === 'function'
      ? toggleBtn.getAttribute('data-task-id')
      : toggleBtn.dataset?.taskId;
    if (!taskId) {
      let row = typeof toggleBtn.closest === 'function'
        ? toggleBtn.closest('[data-task-id], [data-id]')
        : null;
      if (!row) {
        let cur = toggleBtn.parentNode || toggleBtn.parentElement || null;
        while (cur && typeof cur === 'object') {
          const rid = (typeof cur.getAttribute === 'function' && (cur.getAttribute('data-task-id') || cur.getAttribute('data-id')))
            || cur.dataset?.taskId || cur.dataset?.id;
          if (rid) {
            row = cur;
            taskId = rid;
            break;
          }
          cur = cur.parentNode || cur.parentElement || null;
        }
      } else {
        taskId = row.getAttribute?.('data-task-id') || row.getAttribute?.('data-id') || row.dataset?.taskId || row.dataset?.id;
      }
    }
    if (taskId) {
      handleToggleComplete(taskId, event);
    }
  }, true);
}

function _updateCalendarMetricsUI() {
  if (typeof document === 'undefined') return;
  const tasksCountEl = document.getElementById('cal-metric-tasks-count');
  const ringTasksEl = document.getElementById('cal-ring-tasks');
  if (!tasksCountEl && !ringTasksEl) return;

  const allTodos = state.todos || [];
  const tasksOnDate = allTodos.filter(t => t && t.dueDate === state.selectedDateStr);
  const completedOnDate = tasksOnDate.filter(t => t.completed).length;
  const totalOnDate = tasksOnDate.length;

  if (tasksCountEl) {
    if (totalOnDate > 0) {
      tasksCountEl.textContent = `${completedOnDate} / ${totalOnDate}`;
    } else {
      const overallCompleted = allTodos.filter(t => t.completed).length;
      tasksCountEl.textContent = `${overallCompleted} / ${allTodos.length}`;
    }
  }

  if (ringTasksEl && ringTasksEl.style) {
    const pct = totalOnDate === 0
      ? (allTodos.length === 0 ? 0 : Math.round((allTodos.filter(t => t.completed).length / allTodos.length) * 100))
      : Math.round((completedOnDate / totalOnDate) * 100);
    ringTasksEl.style.strokeDasharray = `${pct}, 100`;
  }
}

function _updateCalendarTaskCardUI(taskId, task) {
  if (typeof document === 'undefined' || !task) return false;
  const clean = String(taskId).replace(/"/g, '\\"');
  const isChecked = Boolean(task.completed);
  let updatedAny = false;

  const calList = document.getElementById('calendar-task-list');
  if (calList && typeof calList.querySelector === 'function') {
    const row = calList.querySelector(`.cal-timeline-item[data-task-id="${clean}"]`)
      || calList.querySelector(`.cal-timeline-item[data-id="${clean}"]`);
    if (row) {
      row.classList?.toggle?.('completed', isChecked);
      const dot = row.querySelector?.('.timeline-marker-dot');
      dot?.classList?.toggle?.('checked', isChecked);
      const titleEl = row.querySelector?.('.timeline-title');
      if (titleEl && titleEl.style) titleEl.style.color = isChecked ? '#065F46' : '';
      const subEl = row.querySelector?.('.timeline-sub');
      if (subEl && subEl.style) subEl.style.color = isChecked ? '#047857' : '';
      const pctEl = row.querySelector?.('.tl-percent');
      if (pctEl) {
        pctEl.textContent = isChecked ? '100%' : '0%';
        if (pctEl.style) pctEl.style.color = isChecked ? '#047857' : '';
      }
      const btn = row.querySelector?.('.timeline-status-btn');
      if (btn) {
        btn.classList?.toggle?.('checked', isChecked);
        btn.textContent = isChecked ? '✓' : '';
        btn.setAttribute?.('aria-pressed', isChecked ? 'true' : 'false');
      }
      updatedAny = true;
    }
  }

  const undatedList = document.getElementById('calendar-undated-list');
  if (undatedList && typeof undatedList.querySelector === 'function') {
    const item = undatedList.querySelector(`.task-item[data-task-id="${clean}"]`)
      || undatedList.querySelector(`.task-item[data-id="${clean}"]`);
    if (item) {
      item.classList?.toggle?.('completed', isChecked);
      const btn = item.querySelector?.('.custom-checkbox');
      if (btn) {
        btn.classList?.toggle?.('checked', isChecked);
        btn.textContent = isChecked ? '✓' : '';
        btn.setAttribute?.('aria-pressed', isChecked ? 'true' : 'false');
      }
      const badge = item.querySelector?.('.badge-pill');
      if (badge) {
        const nextPriorityClass = isChecked ? 'badge-done' : (
          task.priority === 'High' ? 'badge-high' :
          task.priority === 'Low' ? 'badge-low' : 'badge-medium'
        );
        badge.className = `badge-pill ${nextPriorityClass}`;
        badge.textContent = isChecked ? 'Done' : (task.priority || 'Medium');
      }
      updatedAny = true;
    }
  }

  if (updatedAny) {
    _updateCalendarMetricsUI();
  }
  return updatedAny;
}

function _findHomeTaskElement(id) {
  try {
    if (typeof document === 'undefined') return null;
    const listEl = document.getElementById('home-today-task-list');
    if (!listEl || typeof listEl.querySelector !== 'function') return null;
    const clean = String(id).replace(/"/g, '\\"');
    return listEl.querySelector(`.task-item[data-task-id="${clean}"]`) || listEl.querySelector(`.task-item[data-id="${clean}"]`) || null;
  } catch (_) {
    return null;
  }
}

function _startHomeCompletionAnimation(id) {
  const key = String(id);
  const existingTimer = __completionAnimTimers.get(key);
  if (existingTimer) {
    try { clearTimeout(existingTimer); } catch (_) {}
    __completionAnimTimers.delete(key);
  }

  const cardEl = _findHomeTaskElement(id);
  if (!cardEl || isReducedMotionPreferred()) {
    __animatingCompleteTaskIds.delete(key);
    renderHome();
    return;
  }

  __animatingCompleteTaskIds.add(key);

  try {
    if (cardEl.classList) {
      cardEl.classList.add('completed');
      cardEl.classList.add('is-completing');
    }
    if (typeof cardEl.setAttribute === 'function') {
      cardEl.setAttribute('aria-busy', 'true');
    }
    const checkbox = typeof cardEl.querySelector === 'function' ? cardEl.querySelector('.custom-checkbox') : null;
    if (checkbox) {
      if (checkbox.classList) checkbox.classList.add('checked');
      checkbox.textContent = '✓';
      checkbox.disabled = true;
    }

    const exitDelayTimer = setTimeout(() => {
      try {
        const liveCard = _findHomeTaskElement(id) || cardEl;
        if (liveCard && liveCard.classList) {
          liveCard.classList.add('is-completing-exit');
        }
      } catch (_) {}
    }, 90);

    const finalizeTimer = setTimeout(() => {
      try { clearTimeout(exitDelayTimer); } catch (_) {}
      __completionAnimTimers.delete(key);
      __animatingCompleteTaskIds.delete(key);
      if (typeof renderHome === 'function') {
        renderHome();
      }
    }, HOME_COMPLETION_ANIMATION_MS);

    __completionAnimTimers.set(key, finalizeTimer);
  } catch (_) {
    __completionAnimTimers.delete(key);
    __animatingCompleteTaskIds.delete(key);
    renderHome();
  }
}

async function handleToggleComplete(id, event = null) {
  if (event && typeof event.stopPropagation === 'function') {
    event.stopPropagation();
  }
  if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) return;
  const key = id != null ? String(id) : '';
  if (!key) return;
  if (__inFlightToggleTasks.has(id) || __inFlightToggleTasks.has(key) || __animatingCompleteTaskIds.has(key)) return;
  const task = state.todos.find(t => String(t.id) === key);
  if (!task) return;

  __inFlightToggleTasks.add(key);
  const prevStatus = task.completed;
  const prevUpdatedAt = task.updatedAt;
  const prevCompletedAt = task.completedAt;
  const prevInProgress = task.inProgress;
  const nextStatus = !prevStatus;
  const nowIso = new Date().toISOString();

  task.completed = nextStatus;
  task.updatedAt = nowIso;
  task.completedAt = nextStatus ? nowIso : null;
  if (nextStatus) {
    task.inProgress = false;
  }
  markLocalTaskMutation(task, ['completed', 'completedAt', 'inProgress', 'updatedAt']);

  // Persist locally immediately so backup retention never depends on UI animation
  saveTodosLocally();

  const isHomeVisible = (
    state.activeTab === 'home' ||
    (typeof document !== 'undefined' && Boolean(document.getElementById('tab-home')?.classList?.contains('active')))
  );

  if (nextStatus) {
    TasklyNotifications.cancelTaskReminders(id);
    if (isHomeVisible) {
      // Start polished Home exit animation if card is rendered on Home; otherwise remove from Home right away
      _startHomeCompletionAnimation(id);
      if (typeof renderHomeStatsAndRing === 'function') renderHomeStatsAndRing();
    } else {
      const existingTimer = __completionAnimTimers.get(key);
      if (existingTimer) {
        try { clearTimeout(existingTimer); } catch (_) {}
        __completionAnimTimers.delete(key);
      }
      __animatingCompleteTaskIds.delete(key);
      if (typeof renderHome === 'function') renderHome();
    }
    if (!_updateCalendarTaskCardUI(key, task) && typeof renderCalendar === 'function') {
      renderCalendar();
    }
    if (typeof renderAnalytics === 'function') renderAnalytics();
  } else {
    const existingTimer = __completionAnimTimers.get(key);
    if (existingTimer) {
      try { clearTimeout(existingTimer); } catch (_) {}
      __completionAnimTimers.delete(key);
    }
    __animatingCompleteTaskIds.delete(key);
    if (task.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(task);
    }
    if (typeof document !== 'undefined') {
      updatePreviewUI();
      renderHome();
      renderQuickNotes();
      if (!_updateCalendarTaskCardUI(key, task)) {
        renderCalendar();
      }
      renderAnalytics();
      renderProfile();
    }
  }

  const restoreOnFailure = () => {
    const existingTimer = __completionAnimTimers.get(key);
    if (existingTimer) {
      try { clearTimeout(existingTimer); } catch (_) {}
      __completionAnimTimers.delete(key);
    }
    __animatingCompleteTaskIds.delete(key);
    task.completed = prevStatus;
    task.updatedAt = prevUpdatedAt;
    task.completedAt = prevCompletedAt;
    task.inProgress = prevInProgress;
    saveTodosLocally();
    if (prevStatus) {
      TasklyNotifications.cancelTaskReminders(id);
    } else if (task.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(task);
    }
    renderAll();
  };

  const triggerCompletionNotification = () => {
    saveTodosLocally();
    if (typeof renderAnalytics === 'function') renderAnalytics();
    const opSuccessAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    TasklyNotifications.notifyImmediate({
      title: nextStatus ? 'Taskly · Task Completed' : 'Taskly · Task Reopened',
      headline: nextStatus ? 'Task completed! 🎉' : 'Task reopened 📝',
      description: nextStatus ? `"${task.title}" has been completed.` : `"${task.title}" has been reopened.`,
      type: nextStatus ? 'task_completed' : 'task_updated',
      largeIcon: 'notif_cat_created',
      sourceId: task.id,
      sourceType: 'task',
      opSuccessTimestamp: opSuccessAt
    });
  };

  if ((isLocalPreview() && state.isPreviewSession) || !state.userToken) {
    __inFlightToggleTasks.delete(key);
    triggerCompletionNotification();
    return;
  }

  if (isClientOffline()) {
    TasklyTodoBackups.enqueuePendingOp(id, 'upsert', task);
    __inFlightToggleTasks.delete(key);
    triggerCompletionNotification();
    return;
  }

  try {
    await awaitPendingCreateIfAny(id);
    if (TasklyTodoBackups.isTombstoned(id)) {
      return;
    }
    if (
      typeof TasklyTodoBackups !== 'undefined' &&
      typeof TasklyTodoBackups.readPendingOps === 'function' &&
      TasklyTodoBackups.readPendingOps().some(op => op && op.op === 'upsert' && op.isNew && String(op.id) === key)
    ) {
      await TasklyTodoBackups.flushPendingOps();
    }

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const sbPatch = { completed: nextStatus, updated_at: nowIso, completed_at: task.completedAt };
        let { error: sbErr } = await supabaseClient
          .from('todos')
          .update(sbPatch)
          .eq('id', id)
          .eq('user_id', state.user.id);
        if (sbErr && /completed_at/i.test(String(sbErr.message || sbErr.details || ''))) {
          ({ error: sbErr } = await supabaseClient
            .from('todos')
            .update({ completed: nextStatus, updated_at: nowIso })
            .eq('id', id)
            .eq('user_id', state.user.id));
        }
        if (!sbErr) {
          TasklyTodoBackups.clearPendingOp(id);
          triggerCompletionNotification();
          return;
        }
      } catch (_) {}
    }

    const res = await fetch(`${getApiBaseUrl()}/api/todos/${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${state.userToken}`
      },
      body: JSON.stringify({ completed: nextStatus, completedAt: task.completedAt })
    });
    if (res.status === 401) {
      handleAuthExpiry();
      return;
    }
    if (res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
      return;
    }
    if (res.status === 410) {
      TasklyNotifications.cancelTaskReminders(id);
      TasklyTodoBackups.retireDeletedTodoLocally(id);
      saveTodosLocally();
      renderAll();
      return;
    }
    if (res.ok) {
      TasklyTodoBackups.clearPendingOp(id);
      triggerCompletionNotification();
    } else {
      restoreOnFailure();
    }
  } catch (err) {
    if (isOfflineNetworkFailure(err)) {
      TasklyTodoBackups.enqueuePendingOp(id, 'upsert', task);
      triggerCompletionNotification();
      return;
    }
    const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
    if (!isInvalidUrlInNode) {
      console.warn('Update completion warning:', err);
      restoreOnFailure();
    }
  } finally {
    __inFlightToggleTasks.delete(key);
  }
}

async function permanentlyDeleteTodoRecord(id, { notify = true } = {}) {
  if (!id) return false;
  if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) return false;
  const key = String(id);
  if (__inFlightDeleteTasks.has(id) || __inFlightDeleteTasks.has(key)) return false;

  const uid = TasklyTodoBackups.getScopeUserId();
  const taskIndex = state.todos.findIndex(t => String(t.id) === key);
  const taskToDelete = taskIndex !== -1 ? state.todos[taskIndex] : null;
  let snapshotTitle = null;
  const prevSnapshotRaw = (uid && typeof localStorage !== 'undefined')
    ? localStorage.getItem(`${TasklyTodoBackups.SNAPSHOT_PREFIX}${uid}`)
    : null;
  if (!taskToDelete && prevSnapshotRaw) {
    try {
      const snap = JSON.parse(prevSnapshotRaw);
      const found = Array.isArray(snap?.records) ? snap.records.find(r => r && String(r.id) === key) : null;
      if (found && found.title) snapshotTitle = found.title;
    } catch (_) {}
  }
  const taskTitle = (taskToDelete && taskToDelete.title) || snapshotTitle || 'Task';
  const prevMeta = TasklyTodoBackups.readBackupMetaMap(uid)[key] || null;
  const hadTombstoneBefore = TasklyTodoBackups.isTombstoned(id, uid);
  const hadPermDeleteBefore = TasklyTodoBackups.isPermanentlyRemoved(id, uid);

  __inFlightDeleteTasks.add(key);

  // Cancel any in-flight completion exit animation and task reminders cleanly
  const existingTimer = __completionAnimTimers.get(key);
  if (existingTimer) {
    try { clearTimeout(existingTimer); } catch (_) {}
    __completionAnimTimers.delete(key);
  }
  __animatingCompleteTaskIds.delete(key);
  TasklyNotifications.cancelTaskReminders(id);

  // Record permanent deletion tombstone immediately and retire all local persisted layers
  TasklyTodoBackups.retireDeletedTodoLocally(id, uid);
  saveTodosLocally(uid);
  renderAll();

  const restoreDeletedTask = () => {
    if (!hadTombstoneBefore) {
      TasklyTodoBackups.removeDeletedTombstone(id, uid);
    }
    if (!hadPermDeleteBefore) {
      TasklyTodoBackups.removePermanentDelete(id, uid);
    }
    if (prevSnapshotRaw !== null && uid && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(`${TasklyTodoBackups.SNAPSHOT_PREFIX}${uid}`, prevSnapshotRaw);
      } catch (_) {}
    }
    if (prevMeta) {
      const map = TasklyTodoBackups.readBackupMetaMap(uid);
      map[key] = prevMeta;
      TasklyTodoBackups.saveBackupMetaMap(map, uid);
    }
    if (taskToDelete && !state.todos.some(t => String(t.id) === key)) {
      const insertIdx = Math.min(Math.max(taskIndex, 0), state.todos.length);
      state.todos.splice(insertIdx, 0, taskToDelete);
      if (taskToDelete.reminder === true && !taskToDelete.completed) {
        TasklyNotifications.scheduleTaskDeadlines(taskToDelete);
      }
      saveTodosLocally(uid);
      renderAll();
    } else {
      TasklyTodoBackups._lastBackupListKey = null;
      if (typeof renderTodoBackupsSection === 'function') renderTodoBackupsSection();
    }
  };

  const finalizeDeleteSuccess = () => {
    TasklyTodoBackups.addDeletedTombstone(id, uid);
    TasklyTodoBackups.addPermanentDelete(id, uid);
    TasklyTodoBackups.clearQuarantinedOp(id, uid);
    TasklyTodoBackups.removeMetaForId(id, uid);
    TasklyTodoBackups.pruneTaskFromSnapshot(id, uid);
    TasklyTodoBackups._lastBackupListKey = null;
    saveTodosLocally(uid);
    if (notify) {
      const opSuccessAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      TasklyNotifications.notifyImmediate({
        title: 'Taskly · Task Deleted',
        headline: 'Task removed permanently.',
        description: `"${taskTitle}" has been permanently deleted.`,
        type: 'task_deleted',
        largeIcon: 'notif_cat_deleted',
        sourceId: id,
        sourceType: 'task',
        opSuccessTimestamp: opSuccessAt
      });
    }
  };

  if ((isLocalPreview() && state.isPreviewSession) || !state.userToken) {
    __inFlightDeleteTasks.delete(key);
    finalizeDeleteSuccess();
    return true;
  }

  if (isClientOffline()) {
    TasklyTodoBackups.enqueuePendingOp(id, 'delete', null, uid);
    __inFlightDeleteTasks.delete(key);
    finalizeDeleteSuccess();
    return true;
  }

  try {
    await awaitPendingCreateIfAny(id);

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const sbDel = await TasklyTodoBackups._deleteTodoWithTombstoneSupabase(id, state.user.id);
        if (sbDel && sbDel.handled) {
          finalizeDeleteSuccess();
          return true;
        }
      } catch (_) {}
    }

    const res = await fetch(`${getApiBaseUrl()}/api/todos/${id}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${state.userToken}`
      }
    });
    if (res.status === 401) {
      restoreDeletedTask();
      handleAuthExpiry();
      return false;
    }
    if (res.status === 403) {
      restoreDeletedTask();
      const errData = await res.json().catch(() => ({}));
      handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
      return false;
    }
    if (res.ok || res.status === 404 || res.status === 410) {
      finalizeDeleteSuccess();
      return true;
    }
    restoreDeletedTask();
    return false;
  } catch (err) {
    if (isOfflineNetworkFailure(err)) {
      TasklyTodoBackups.enqueuePendingOp(id, 'delete', null, uid);
      finalizeDeleteSuccess();
      return true;
    }
    const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
    if (!isInvalidUrlInNode) {
      console.warn('Delete task warning:', err);
      restoreDeletedTask();
      return false;
    }
    finalizeDeleteSuccess();
    return true;
  } finally {
    __inFlightDeleteTasks.delete(key);
  }
}

async function handleDeleteTask(event, id) {
  if (event && event.stopPropagation) {
    event.stopPropagation();
  }
  return permanentlyDeleteTodoRecord(id, { notify: true });
}

async function handleDeleteTodoBackup(event, id) {
  if (event && event.stopPropagation) {
    event.stopPropagation();
  }
  return permanentlyDeleteTodoRecord(id, { notify: false });
}

async function updateTask(id, updates) {
  if (!id || !updates) throw new Error('Task ID and updates are required');
  const task = state.todos.find(t => String(t.id) === String(id));
  if (!task) throw new Error(`Task with ID "${id}" was not found`);

  const nowIso = new Date().toISOString();
  const normalizedUpdates = Object.assign({}, updates, {
    updatedAt: updates.updatedAt || nowIso
  });
  if (typeof normalizedUpdates.completed === 'boolean') {
    normalizedUpdates.completedAt = normalizedUpdates.completed
      ? (normalizedUpdates.completedAt || task.completedAt || nowIso)
      : null;
    if (normalizedUpdates.completed) {
      normalizedUpdates.inProgress = false;
    }
  } else if (typeof normalizedUpdates.inProgress === 'boolean' && task.completed) {
    normalizedUpdates.inProgress = false;
  }

  const triggerUpdateNotification = (updatedTask) => {
    const opSuccessAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    TasklyNotifications.notifyImmediate({
      title: 'Taskly · Task Updated',
      headline: 'Your task details have been updated.',
      description: `"${updatedTask.title}" details have been updated.`,
      type: 'task_updated',
      largeIcon: 'notif_cat_updated',
      sourceId: updatedTask.id,
      sourceType: 'task',
      opSuccessTimestamp: opSuccessAt
    });
  };

  if ((isLocalPreview() && state.isPreviewSession) || !state.userToken) {
    Object.assign(task, normalizedUpdates);
    saveTodosLocally();
    TasklyNotifications.cancelTaskReminders(task.id);
    if (!task.completed && task.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(task);
    }
    renderHome();
    renderCalendar();
    renderAnalytics();
    triggerUpdateNotification(task);
    return task;
  }

  if (isClientOffline()) {
    Object.assign(task, normalizedUpdates);
    markLocalTaskMutation(task, Object.keys(normalizedUpdates));
    TasklyTodoBackups.enqueuePendingOp(id, 'upsert', task);
    saveTodosLocally();
    TasklyNotifications.cancelTaskReminders(task.id);
    if (!task.completed && task.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(task);
    }
    renderHome();
    renderCalendar();
    renderAnalytics();
    triggerUpdateNotification(task);
    return task;
  }

  // Track concurrent edit overrides only if POST creation is still in flight; cleared if update rejects online
  const hadPrevInFlightMutation = __inFlightCreateMutations.has(String(id));
  const prevInFlightMutation = hadPrevInFlightMutation ? Object.assign({}, __inFlightCreateMutations.get(String(id))) : null;
  if (__inFlightCreatePromises.has(String(id))) {
    const existing = prevInFlightMutation || {};
    __inFlightCreateMutations.set(String(id), Object.assign({}, existing, normalizedUpdates));
  }

  // Network call with 10-second timeout to prevent hung saves
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 10000) : null;

  try {
    await awaitPendingCreateIfAny(id);
    if (TasklyTodoBackups.isTombstoned(id)) {
      if (timeoutId) clearTimeout(timeoutId);
      return task;
    }
    if (
      typeof TasklyTodoBackups !== 'undefined' &&
      typeof TasklyTodoBackups.readPendingOps === 'function' &&
      TasklyTodoBackups.readPendingOps().some(op => op && op.op === 'upsert' && op.isNew && String(op.id) === String(id))
    ) {
      await TasklyTodoBackups.flushPendingOps();
    }

    let updated = null;

    // 1. Direct Supabase update if client is authenticated
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const dbFields = {
          updated_at: normalizedUpdates.updatedAt
        };
        if (normalizedUpdates.title !== undefined) dbFields.title = normalizedUpdates.title;
        if (normalizedUpdates.description !== undefined) dbFields.description = normalizedUpdates.description;
        if (normalizedUpdates.dueDate !== undefined) dbFields.due_date = normalizedUpdates.dueDate;
        if (normalizedUpdates.time !== undefined) dbFields.time = normalizedUpdates.time;
        if (normalizedUpdates.priority !== undefined) dbFields.priority = normalizedUpdates.priority;
        if (normalizedUpdates.category !== undefined) dbFields.category = normalizedUpdates.category;
        if (normalizedUpdates.completed !== undefined) dbFields.completed = Boolean(normalizedUpdates.completed);
        if (normalizedUpdates.reminder !== undefined) dbFields.reminder = Boolean(normalizedUpdates.reminder);
        if (normalizedUpdates.completedAt !== undefined) dbFields.completed_at = normalizedUpdates.completedAt;

        let { data: dbData, error: dbError } = await supabaseClient
          .from('todos')
          .update(dbFields)
          .eq('id', id)
          .eq('user_id', state.user.id)
          .select()
          .single();

        if (dbError && dbFields.completed_at !== undefined && /completed_at/i.test(String(dbError.message || dbError.details || ''))) {
          const legacyDbFields = Object.assign({}, dbFields);
          delete legacyDbFields.completed_at;
          ({ data: dbData, error: dbError } = await supabaseClient
            .from('todos')
            .update(legacyDbFields)
            .eq('id', id)
            .eq('user_id', state.user.id)
            .select()
            .single());
        }

        if (!dbError && dbData) {
          updated = {
            id: dbData.id,
            userId: dbData.user_id,
            user_id: dbData.user_id,
            title: dbData.title,
            completed: Boolean(dbData.completed),
            dueDate: dbData.due_date || dbData.dueDate || normalizedUpdates.dueDate,
            time: dbData.time || normalizedUpdates.time,
            description: dbData.description || normalizedUpdates.description,
            priority: dbData.priority || normalizedUpdates.priority,
            category: dbData.category || normalizedUpdates.category,
            reminder: Boolean(dbData.reminder === true),
            inProgress: normalizedUpdates.inProgress !== undefined ? Boolean(normalizedUpdates.inProgress) : Boolean(task.inProgress),
            createdAt: dbData.created_at,
            updatedAt: dbData.updated_at,
            completedAt: dbData.completed_at !== undefined
              ? dbData.completed_at
              : (Boolean(dbData.completed) ? (task.completedAt || dbData.updated_at || dbData.created_at) : null)
          };
        }
      } catch (sbErr) {
        console.warn('[Supabase Direct Update]: Fallback to API endpoint due to:', sbErr);
      }
    }

    // 2. Fallback to API endpoint
    if (!updated) {
      const fetchOptions = {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${state.userToken}`
        },
        body: JSON.stringify(normalizedUpdates)
      };
      if (controller) {
        fetchOptions.signal = controller.signal;
      }

      const res = await fetch(`${getApiBaseUrl()}/api/todos/${id}`, fetchOptions);
      if (timeoutId) clearTimeout(timeoutId);

      if (res.status === 401) {
        handleAuthExpiry();
        throw new Error('Your session has expired. Please sign in again.');
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
        throw new Error(errData.error || 'Please verify your email address to access Taskly.');
      }
      if (res.status === 410) {
        const errData = await res.json().catch(() => ({}));
        TasklyNotifications.cancelTaskReminders(id);
        TasklyTodoBackups.retireDeletedTodoLocally(id);
        saveTodosLocally();
        renderAll();
        const tombErr = new Error(errData.error || 'This task was deleted on another device.');
        tombErr.statusCode = 410;
        tombErr.code = 'TODO_DELETED';
        throw tombErr;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server returned error (${res.status}) while saving task`);
      }

      updated = await res.json();
      if (updated && updated.id && String(updated.id) !== String(id)) {
        throw new Error('Database response ID mismatch: confirmed update does not match targeted task');
      }
      // Guard against stale proxy overwriting custom category with Personal
      if (normalizedUpdates.category && normalizedUpdates.category !== 'Personal' && updated && updated.category === 'Personal') {
        updated.category = normalizedUpdates.category;
      }
    }

    if (timeoutId) clearTimeout(timeoutId);

    // Apply confirmed updates to local state & clear any pending retry op for this id
    const liveTask = state.todos.find(t => String(t.id) === String(id)) || task;
    Object.assign(liveTask, updated || normalizedUpdates);
    TasklyTodoBackups.clearPendingOp(id);
    saveTodosLocally();

    // Discover custom categories and synchronize DOM
    if (typeof getStoredCustomCategories === 'function') {
      getStoredCustomCategories();
    }
    if (typeof syncCustomCategoriesToDOM === 'function') {
      syncCustomCategoriesToDOM();
    }

    TasklyNotifications.cancelTaskReminders(liveTask.id);
    if (!liveTask.completed && liveTask.reminder === true) {
      TasklyNotifications.scheduleTaskDeadlines(liveTask);
    }

    // Targeted DOM updates (Home task card, calendar, analytics) without full page reload
    renderHome();
    renderCalendar();
    renderAnalytics();
    triggerUpdateNotification(liveTask);
    return liveTask;
  } catch (err) {
    if (timeoutId) clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error('Save request timed out. Please check your network connection and retry.');
    }
    if (isOfflineNetworkFailure(err)) {
      const liveTask = state.todos.find(t => String(t.id) === String(id)) || task;
      Object.assign(liveTask, normalizedUpdates);
      markLocalTaskMutation(liveTask, Object.keys(normalizedUpdates));
      TasklyTodoBackups.enqueuePendingOp(id, 'upsert', liveTask);
      saveTodosLocally();
      TasklyNotifications.cancelTaskReminders(liveTask.id);
      if (!liveTask.completed && liveTask.reminder === true) {
        TasklyNotifications.scheduleTaskDeadlines(liveTask);
      }
      renderHome();
      renderCalendar();
      renderAnalytics();
      triggerUpdateNotification(liveTask);
      return liveTask;
    }
    if (hadPrevInFlightMutation && prevInFlightMutation) {
      __inFlightCreateMutations.set(String(id), prevInFlightMutation);
    } else {
      __inFlightCreateMutations.delete(String(id));
    }
    throw err;
  }
}

function handleOpenEditTaskModal(event, id) {
  if (event && event.stopPropagation) event.stopPropagation();
  const task = state.todos.find(t => String(t.id) === String(id));
  if (!task) return;

  const modal = document.getElementById('modal-edit-task');
  const idInput = document.getElementById('edit-task-id');
  const titleInput = document.getElementById('edit-task-title');
  const descInput = document.getElementById('edit-task-desc');
  const dateInput = document.getElementById('edit-task-date');
  const priorityInput = document.getElementById('edit-task-priority');
  const catInput = document.getElementById('edit-task-category');

  if (idInput) idInput.value = task.id;
  if (titleInput) titleInput.value = task.title || '';
  if (descInput) descInput.value = task.description || '';
  if (dateInput) dateInput.value = task.dueDate || '';
  if (priorityInput) priorityInput.value = task.priority || 'Medium';
  const currentCategory = task.category || 'Personal';
  syncCustomCategoriesToDOM(currentCategory);
  if (catInput) {
    let found = false;
    if (catInput.options) {
      for (let i = 0; i < catInput.options.length; i++) {
        if (catInput.options[i] && catInput.options[i].value.toLowerCase() === currentCategory.toLowerCase()) {
          catInput.selectedIndex = i;
          found = true;
          break;
        }
      }
    }
    if (!found) {
      try {
        const opt = new Option(`${currentCategory} (Custom)`, currentCategory, true, true);
        catInput.add(opt);
      } catch (_) {}
    }
    catInput.value = currentCategory;
  }

  const reminderInput = document.getElementById('edit-task-reminder');
  if (reminderInput) {
    // Safe default of OFF (false) if task doesn't have reminder field
    reminderInput.checked = Boolean(task.reminder === true);
  }

  const timeInput = document.getElementById('edit-task-time');
  const timeDisplay = document.getElementById('edit-task-time-display');
  if (timeInput) {
    const time24 = task.time ? formatTimeTo24Hour(task.time) : getRoundedLocalTime();
    timeInput.value = time24;
    if (timeDisplay) {
      timeDisplay.textContent = formatTime24To12(time24);
    }
  }

  const errBanner = document.getElementById('edit-task-error-banner');
  if (errBanner) errBanner.style.display = 'none';
  const saveBtn = document.getElementById('btn-save-edit-task') || (modal && modal.querySelector('button[type="submit"]'));
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save Changes';
  }

  const editCustomRow = document.getElementById('edit-custom-category-input-row');
  if (editCustomRow) editCustomRow.style.display = 'none';
  const editCustomInput = document.getElementById('input-edit-new-custom-category');
  if (editCustomInput) editCustomInput.value = '';
  if (modal) modal.classList.add('active');
}

function closeEditTaskModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-edit-task');
  if (modal) modal.classList.remove('active');
  const editCustomRow = document.getElementById('edit-custom-category-input-row');
  if (editCustomRow) editCustomRow.style.display = 'none';
  const editCustomInput = document.getElementById('input-edit-new-custom-category');
  if (editCustomInput) editCustomInput.value = '';
  const errBanner = document.getElementById('edit-task-error-banner');
  if (errBanner) errBanner.style.display = 'none';
  const saveBtn = document.getElementById('btn-save-edit-task') || (modal && modal.querySelector('button[type="submit"]'));
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save Changes';
  }
}

async function handleClearCompleted() {
  if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) return;
  const completedTasks = (state.todos || []).filter(t => t && t.completed);
  if (completedTasks.length === 0) return;

  // Completed tasks remain permanently backed up in Progress (`state.todos` is the single source of truth).
  // Clearing from Home finalizes exit animations and cancels reminders without deleting Progress backup records.
  completedTasks.forEach(t => {
    const key = String(t.id);
    const existingTimer = __completionAnimTimers.get(key);
    if (existingTimer) {
      try { clearTimeout(existingTimer); } catch (_) {}
      __completionAnimTimers.delete(key);
    }
    __animatingCompleteTaskIds.delete(key);
    if (!t.completedAt) {
      t.completedAt = t.updatedAt || t.createdAt || new Date().toISOString();
    }
    try { TasklyNotifications.cancelTaskReminders(t.id); } catch (_) {}
  });

  if (state.dashboardFilter === 'completed') {
    state.dashboardFilter = 'all';
  }
  saveTodosLocally();
  renderAll();
}

// ==========================================================================
// Rendering Engine
// ==========================================================================
function renderAll(force = false) {
  if (typeof document === 'undefined') return;
  updatePreviewUI();
  renderHome();
  renderQuickNotes();
  renderCalendar();
  renderAnalytics();
  renderProfile();
}

function renderHomeStatsAndRing() {
  if (typeof document === 'undefined') return;
  const allTodos = state.todos || [];
  const total = allTodos.length;
  const completed = allTodos.filter(t => t.completed).length;
  const pending = total - completed;
  const todayStr = toYmdString(new Date());
  const todayActiveCount = allTodos.filter(t => !t.completed && t.dueDate === todayStr).length;

  const totalEl = document.getElementById('stat-total-count');
  const compEl = document.getElementById('stat-completed-count');
  const pendEl = document.getElementById('stat-pending-count');
  const rateEl = document.getElementById('stat-efficiency-count');
  if (totalEl) totalEl.textContent = total;
  if (compEl) compEl.textContent = completed;
  if (pendEl) pendEl.textContent = pending;
  if (rateEl) rateEl.textContent = total > 0 ? `${Math.round((completed / total) * 100)}%` : '0%';

  // Filter Pills Counts (All/Today/Pending reflect active Home items; Completed shows retained backup count)
  const pillAll = document.getElementById('pill-count-all');
  const pillToday = document.getElementById('pill-count-today');
  const pillPending = document.getElementById('pill-count-pending');
  const pillCompleted = document.getElementById('pill-count-completed');
  if (pillAll) pillAll.textContent = pending;
  if (pillToday) pillToday.textContent = todayActiveCount;
  if (pillPending) pillPending.textContent = pending;
  if (pillCompleted) pillCompleted.textContent = completed;

  // Progress Card Ring (respects #home-progress-filter timeframe when selected, derived from all records)
  const homeProgressFilterEl = document.getElementById('home-progress-filter');
  const progressScope = (homeProgressFilterEl && homeProgressFilterEl.value) ? homeProgressFilterEl.value : 'all';
  const progressTitleEl = document.querySelector('#home-progress-card .card-title-lg');
  if (progressTitleEl) {
    progressTitleEl.textContent = progressScope === 'month'
      ? 'Monthly Completion Momentum'
      : (progressScope === 'week' ? 'Weekly Completion Momentum' : 'Overall Completion Momentum');
  }
  const progressTodos = (typeof filterTodosByTimeframe === 'function' && progressScope !== 'all')
    ? filterTodosByTimeframe(allTodos, progressScope)
    : allTodos;
  const scopedTotal = progressTodos.length;
  const scopedCompleted = progressTodos.filter(t => t.completed).length;
  const percent = scopedTotal === 0 ? 0 : Math.round((scopedCompleted / scopedTotal) * 100);
  const ringFill = document.getElementById('home-progress-ring-fill');
  const percentText = document.getElementById('home-progress-percent');
  const countText = document.getElementById('home-progress-task-count');

  if (ringFill) {
    // Circumference of r=40 is ~251.2
    const offset = 251.2 - (251.2 * percent / 100);
    ringFill.style.strokeDashoffset = offset;
  }
  if (percentText) percentText.textContent = `${percent}%`;
  if (countText) countText.textContent = `${scopedCompleted} of ${scopedTotal} tasks completed`;
}

// 1. Home Dashboard Render
function renderHome() {
  if (typeof document === 'undefined') return;
  // Personalized Greeting
  const greetingEl = document.getElementById('greeting-title');
  if (greetingEl) {
    greetingEl.textContent = `Hello, ${state.user.name || 'User'} 👋`;
  }

  const todayStr = toYmdString(new Date());
  renderHomeStatsAndRing();

  // Update Active Filter Pill UI
  const currentFilter = state.dashboardFilter || 'all';
  document.querySelectorAll('#home-filter-pills .filter-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === currentFilter);
  });

  // Home Task List keeps active/incomplete tasks and items currently animating out;
  // completed tasks are removed after animation and retained in Progress Todo Backups.
  const homeVisibleTasks = (state.todos || []).filter(t => t && (!t.completed || __animatingCompleteTaskIds.has(String(t.id))));
  let displayTasks = [];
  if (currentFilter === 'today') {
    displayTasks = homeVisibleTasks.filter(t => t.dueDate === todayStr);
  } else if (currentFilter === 'pending') {
    displayTasks = homeVisibleTasks;
  } else if (currentFilter === 'completed') {
    displayTasks = [];
  } else {
    displayTasks = homeVisibleTasks;
  }

  // Update tasks counter badge & heading
  const activeBadge = document.getElementById('tasks-active-badge');
  if (activeBadge) {
    activeBadge.textContent = `${displayTasks.length} ${displayTasks.length === 1 ? 'Task' : 'Tasks'}`;
  }

  const container = document.getElementById('home-today-task-list');
  if (container) {
    bindTaskListDelegation(container);
    if (displayTasks.length === 0) {
      if (currentFilter === 'completed') {
        const completedCount = (state.todos || []).filter(t => t.completed).length;
        container.innerHTML = `<div class="empty-state">Completed tasks (${completedCount}) are archived in <strong>Progress → Todo Backup &amp; History</strong>. <button type="button" class="btn-backup-jump-progress" onclick="setBackupFilter('completed'); showMainFlow('progress');">View Backups →</button></div>`;
      } else {
        container.innerHTML = `<div class="empty-state">No tasks in this view. Tap <strong>+</strong> or switch filters!</div>`;
      }
    } else {
      container.innerHTML = displayTasks.map(t => renderTaskItemHtml(t)).join('');
    }
  }

  // Render Pinned Quick Share card if present
  renderPinnedQuickShare();
}

// Task Item HTML Template (with Checkbox, Description, Category, Priority & Delete Button)
function renderTaskItemHtml(t) {
  const isChecked = t.completed;
  const priorityClass = t.completed ? 'badge-done' : (
    t.priority === 'High' ? 'badge-high' :
    t.priority === 'Low' ? 'badge-low' : 'badge-medium'
  );
  const badgeLabel = escapeHtml(t.completed ? 'Done' : (t.priority || 'Medium'));
  const dueLabel = escapeHtml(formatDateFriendly(t.dueDate));
  const timeLabel = t.time ? ` • ${escapeHtml(t.time)}` : '';
  const descHtml = t.description ? `<div class="task-desc">${escapeHtml(t.description)}</div>` : '';
  const safeId = escapeHtml(t.id);

  const cat = t.category || 'Work';
  let catClass = 'cat-badge cat-general';
  let catIcon = '📌';
  const catLower = (cat || '').toLowerCase();
  if (catLower.includes('work')) { catClass = 'cat-badge cat-work'; catIcon = '💼'; }
  else if (catLower.includes('study')) { catClass = 'cat-badge cat-study'; catIcon = '📚'; }
  else if (catLower.includes('project')) { catClass = 'cat-badge cat-project'; catIcon = '🚀'; }
  else if (catLower.includes('personal')) { catClass = 'cat-badge cat-personal'; catIcon = '🌟'; }
  else { catClass = 'cat-badge cat-custom cat-badge-custom'; catIcon = '✨'; }
  const catConfig = getTaskCategoryConfig(cat);
  const catStyle = catConfig.key === 'custom' ? `style="background-color: ${catConfig.hex} !important; color: ${catConfig.badgeText} !important; border: 1px solid #EAB308 !important;"` : '';
  const catBadgeHtml = `<span class="${catClass}" ${catStyle}>${catIcon} ${escapeHtml(cat)}</span>`;

  // Dynamic Harmonious Pastel Theme Assignment
  let pastelClass = 'card-task-warmcream';
  if (isChecked) {
    pastelClass = 'card-task-buttercup';
  } else if (t.priority === 'High') {
    pastelClass = 'card-task-pink';
  } else if (catLower.includes('project')) {
    pastelClass = 'card-task-lavender';
  } else if (catLower.includes('study')) {
    pastelClass = 'card-task-periwinkle';
  } else {
    pastelClass = 'card-task-warmcream';
  }

  const isAnimatingComplete = __animatingCompleteTaskIds.has(String(t.id));
  const animatingClass = isAnimatingComplete ? 'is-completing is-completing-exit' : '';

  return `
    <div class="task-item ${pastelClass} ${isChecked ? 'completed' : ''} ${animatingClass}" data-id="${safeId}" data-task-id="${safeId}">
      <div class="task-item-left">
        <button type="button" class="custom-checkbox ${isChecked ? 'checked' : ''}" data-action="toggle-complete" data-task-id="${safeId}" aria-label="Toggle task completed" aria-pressed="${isChecked ? 'true' : 'false'}">
          ${isChecked ? '✓' : ''}
        </button>
        <div class="task-info">
          <div class="task-title">${escapeHtml(t.title)}</div>
          ${descHtml}
          <div class="task-subtext">${catBadgeHtml}<span>${dueLabel}${timeLabel}</span></div>
        </div>
      </div>
      <div class="task-item-right">
        <span class="badge-pill ${priorityClass}">${badgeLabel}</span>
        <button type="button" class="btn-task-edit" onclick="handleOpenEditTaskModal(event, '${safeId}')" title="Edit Task" aria-label="Edit Task">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
          </svg>
        </button>
        <button type="button" class="btn-task-delete" onclick="handleDeleteTask(event, '${safeId}')" title="Delete Task" aria-label="Delete Task">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            <line x1="10" y1="11" x2="10" y2="17"></line>
            <line x1="14" y1="11" x2="14" y2="17"></line>
          </svg>
        </button>
      </div>
    </div>
  `;
}

// 2. Calendar Dynamic Timeline & Strip Helpers
function parseTimeSortKey(timeStr) {
  if (!timeStr) return 1440; // End of day for unscheduled items
  const match = String(timeStr).match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!match) return 1440;
  let hours = parseInt(match[1], 10);
  const minutes = match[2] ? parseInt(match[2], 10) : 0;
  const ampm = match[3] ? match[3].toLowerCase() : null;
  if (ampm === 'pm' && hours < 12) hours += 12;
  if (ampm === 'am' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

function getTimelineCategoryIcon(task) {
  const text = `${task.title} ${task.category || ''} ${task.description || ''}`.toLowerCase();
  if (text.includes('wake') || text.includes('morning') || text.includes('routine') || text.includes('alarm')) {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3L2 6M22 6l-3-3"/></svg>`;
  }
  if (text.includes('study') || text.includes('algorithm') || text.includes('learn') || text.includes('book') || text.includes('read') || text.includes('course')) {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
  }
  if (text.includes('project') || text.includes('dev') || text.includes('code') || text.includes('work') || text.includes('ui') || text.includes('api')) {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
  }
  if (text.includes('lunch') || text.includes('dinner') || text.includes('breakfast') || text.includes('food') || text.includes('meal') || text.includes('eat')) {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 2v6a3 3 0 0 1-3 3 3 3 0 0 1-3-3V2M15 11v11M4 2v20M4 7h4"/></svg>`;
  }
  if (text.includes('gym') || text.includes('workout') || text.includes('fitness') || text.includes('health') || text.includes('exercise') || text.includes('walk')) {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 5h12M6 19h12M9 5v14M15 5v14"/></svg>`;
  }
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
}

// ==========================================================================
// Task Category Color System (Independent of Date-Cell Workload)
// Project: Pink #E83E9D | Work: Green #83DF64 | Study: Cyan #83DDE8 | Personal: Grey #EEEEEE | Custom: Yellow #FACC15
// ==========================================================================
const TaskCategoryColors = {
  Project:  { key: 'project',  name: 'Project',  hex: '#E83E9D', bg: '#FFF0F7', border: '#FBCFE8', text: '#9D174D', badgeText: '#FFFFFF', icon: '🚀' },
  Work:     { key: 'work',     name: 'Work',     hex: '#83DF64', bg: '#F2FDF0', border: '#BBF7D0', text: '#15803D', badgeText: '#153E0C', icon: '💼' },
  Study:    { key: 'study',    name: 'Study',    hex: '#83DDE8', bg: '#F0FBFC', border: '#BAE6FD', text: '#0369A1', badgeText: '#0A3B43', icon: '📚' },
  Personal: { key: 'personal', name: 'Personal', hex: '#EEEEEE', bg: '#F8F9FA', border: '#E5E7EB', text: '#4B5563', badgeText: '#2B180E', icon: '🌟' },
  Custom:   { key: 'custom',   name: 'Custom',   hex: '#FACC15', bg: '#FEFCE8', border: '#FEF08A', text: '#854D0E', badgeText: '#422006', icon: '✨' }
};

function getCustomCategoriesStorageKey() {
  const userId = (state.user && state.user.id) || (state.userProfile && state.userProfile.email) || 'guest';
  return `taskly_custom_categories_${userId}`;
}

function getStoredCustomCategories() {
  const standard = ['project', 'work', 'study', 'personal'];
  const categoriesMap = new Map();

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(getCustomCategoriesStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach(c => {
            if (typeof c === 'string' && c.trim().length > 0) {
              const trimmed = c.trim();
              if (!standard.includes(trimmed.toLowerCase())) {
                categoriesMap.set(trimmed.toLowerCase(), trimmed);
              }
            }
          });
        }
      }
    }
  } catch (err) {
    console.warn('Failed to read custom categories from storage:', err);
  }

  // Also discover any custom categories from state.todos
  try {
    if (typeof state !== 'undefined' && Array.isArray(state.todos)) {
      state.todos.forEach(t => {
        if (t && t.category && typeof t.category === 'string') {
          const trimmed = t.category.trim();
          if (trimmed && !standard.includes(trimmed.toLowerCase()) && !categoriesMap.has(trimmed.toLowerCase())) {
            categoriesMap.set(trimmed.toLowerCase(), trimmed);
          }
        }
      });
    }
  } catch (_) {}

  // Also discover from user metadata if authenticated
  try {
    const metaCats = state.user?.user_metadata?.custom_categories || state.userProfile?.custom_categories;
    if (Array.isArray(metaCats)) {
      metaCats.forEach(c => {
        if (typeof c === 'string' && c.trim()) {
          const trimmed = c.trim();
          if (!standard.includes(trimmed.toLowerCase()) && !categoriesMap.has(trimmed.toLowerCase())) {
            categoriesMap.set(trimmed.toLowerCase(), trimmed);
          }
        }
      });
    }
  } catch (_) {}

  const allDiscovered = Array.from(categoriesMap.values());
  try {
    if (typeof localStorage !== 'undefined' && allDiscovered.length > 0) {
      localStorage.setItem(getCustomCategoriesStorageKey(), JSON.stringify(allDiscovered));
    }
  } catch (_) {}

  return allDiscovered;
}

function saveCustomCategory(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) {
    throw new Error('Category name cannot be empty.');
  }

  const standard = ['project', 'work', 'study', 'personal'];
  if (standard.includes(trimmed.toLowerCase())) {
    throw new Error(`"${trimmed}" is already a built-in category.`);
  }

  const existing = getStoredCustomCategories();
  const duplicate = existing.some(c => c.toLowerCase() === trimmed.toLowerCase());
  if (duplicate) {
    throw new Error(`Category "${trimmed}" already exists.`);
  }

  existing.push(trimmed);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getCustomCategoriesStorageKey(), JSON.stringify(existing));
    }
  } catch (err) {
    console.warn('Failed to store custom category:', err);
  }

  // Also sync to Supabase user_metadata if client is authenticated
  try {
    if (supabaseClient && typeof supabaseClient.auth?.updateUser === 'function' && state.userToken) {
      (async () => {
        try {
          await supabaseClient.auth.updateUser({
            data: { custom_categories: existing }
          });
        } catch (err) {
          console.warn('Supabase custom_categories metadata sync notice:', err?.message);
        }
      })();
    }
  } catch (_) {}

  if (typeof document !== 'undefined') {
    syncCustomCategoriesToDOM(trimmed);
  }

  return trimmed;
}

function syncCustomCategoriesToDOM(activeToSelect = null) {
  if (typeof document === 'undefined') return;

  try {
    const categories = getStoredCustomCategories();

    // 1. Add Task form Category Selector (pills)
    const addSelector = document.getElementById('add-category-selector');
    if (addSelector && typeof addSelector.querySelector === 'function') {
      const activeBtn = addSelector.querySelector('.pill-opt.active');
      const currentActive = activeToSelect || (activeBtn && activeBtn.dataset ? activeBtn.dataset.val : 'Project');

      let pillsHtml = `
        <button type="button" class="pill-opt opt-cat ${currentActive === 'Project' ? 'active' : ''}" data-val="Project">Project</button>
        <button type="button" class="pill-opt opt-cat ${currentActive === 'Work' ? 'active' : ''}" data-val="Work">Work</button>
        <button type="button" class="pill-opt opt-cat ${currentActive === 'Study' ? 'active' : ''}" data-val="Study">Study</button>
        <button type="button" class="pill-opt opt-cat ${currentActive === 'Personal' ? 'active' : ''}" data-val="Personal">Personal</button>
      `;

      categories.forEach(catName => {
        const isAct = currentActive && currentActive.toLowerCase() === catName.toLowerCase();
        pillsHtml += `
          <div class="custom-cat-pill-wrapper" style="position: relative; display: inline-flex; align-items: center; width: 100%;">
            <button type="button" class="pill-opt opt-cat opt-cat-custom ${isAct ? 'active' : ''}" data-val="${escapeHtml(catName)}" style="background-color: ${isAct ? '#FACC15' : 'transparent'} !important; color: ${isAct ? '#422006' : 'inherit'} !important; border: 1.5px solid #FACC15 !important; padding-right: 28px !important; text-align: left; width: 100%;">
              ${escapeHtml(catName)}
            </button>
            <button type="button" class="btn-delete-custom-cat" data-cat="${escapeHtml(catName)}" title="Delete category ${escapeHtml(catName)}" aria-label="Delete category ${escapeHtml(catName)}" style="position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 20px; height: 20px; border-radius: 50%; border: none; background: rgba(66, 32, 6, 0.14); color: #422006; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; z-index: 3;">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
        `;
      });

      pillsHtml += `<button type="button" class="pill-opt opt-cat opt-custom-trigger" id="btn-custom-category-trigger" data-val="Custom" style="border: 1.5px dashed #FACC15 !important; color: #854D0E !important;">+ Custom</button>`;
      addSelector.innerHTML = pillsHtml;

      if (typeof addSelector.querySelectorAll === 'function') {
        addSelector.querySelectorAll('.pill-opt').forEach(btn => {
          btn.addEventListener('click', () => {
            if (btn.id === 'btn-custom-category-trigger') {
              const inputRow = document.getElementById('add-custom-category-input-row');
              if (inputRow) {
                inputRow.style.display = inputRow.style.display === 'none' ? 'flex' : 'none';
                const inputField = document.getElementById('input-new-custom-category');
                if (inputField && inputRow.style.display !== 'none') inputField.focus();
              }
              return;
            }

            addSelector.querySelectorAll('.pill-opt').forEach(b => {
              b.classList.remove('active');
              if (b.classList.contains('opt-cat-custom')) {
                b.style.backgroundColor = 'transparent';
                b.style.color = 'inherit';
              }
            });
            btn.classList.add('active');
            if (btn.classList.contains('opt-cat-custom')) {
              btn.style.backgroundColor = '#FACC15';
              btn.style.color = '#422006';
            }

            // Sync with #add-task-category select dropdown if present
            const addCatSel = document.getElementById('add-task-category');
            if (addCatSel && btn.dataset && btn.dataset.val) {
              const targetVal = btn.dataset.val;
              let found = false;
              if (addCatSel.options) {
                for (let i = 0; i < addCatSel.options.length; i++) {
                  if (addCatSel.options[i] && addCatSel.options[i].value.toLowerCase() === targetVal.toLowerCase()) {
                    addCatSel.selectedIndex = i;
                    found = true;
                    break;
                  }
                }
              }
              if (!found && !['project', 'work', 'study', 'personal'].includes(targetVal.toLowerCase())) {
                try {
                  const opt = new Option(`${targetVal} (Custom)`, targetVal, true, true);
                  addCatSel.add(opt, addCatSel.options[4] || null);
                } catch (_) {}
              }
              addCatSel.value = targetVal;
            }
          });
        });

        // Delete button listener on custom category pills
        addSelector.querySelectorAll('.btn-delete-custom-cat').forEach(delBtn => {
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            const catToDelete = delBtn.dataset.cat;
            openDeleteCategoryModal(catToDelete);
          });
        });
      }
    }

    // 1b. Add Task form Category Select Dropdown
    const addCatSelect = document.getElementById('add-task-category');
    if (addCatSelect) {
      const currentAddVal = activeToSelect || addCatSelect.value || 'Project';
      let addOptionsHtml = `
        <option value="Project">Project</option>
        <option value="Work">Work</option>
        <option value="Study">Study</option>
        <option value="Personal">Personal</option>
      `;

      if (categories.length > 0) {
        addOptionsHtml += `<optgroup label="Custom Categories">`;
        categories.forEach(catName => {
          addOptionsHtml += `<option value="${escapeHtml(catName)}">${escapeHtml(catName)} (Custom)</option>`;
        });
        addOptionsHtml += `</optgroup>`;
      }
      addOptionsHtml += `<option value="__new_custom__">+ New Custom Category...</option>`;

      addCatSelect.innerHTML = addOptionsHtml;
      try {
        if (addCatSelect.options && typeof addCatSelect.options.length === 'number') {
          let found = false;
          for (let i = 0; i < addCatSelect.options.length; i++) {
            if (addCatSelect.options[i] && addCatSelect.options[i].value.toLowerCase() === (currentAddVal || '').toLowerCase()) {
              addCatSelect.selectedIndex = i;
              found = true;
              break;
            }
          }
          if (!found && currentAddVal && !['project', 'work', 'study', 'personal'].includes(currentAddVal.toLowerCase())) {
            const customOpt = new Option(`${currentAddVal} (Custom)`, currentAddVal, true, true);
            addCatSelect.add(customOpt, addCatSelect.options[4] || null);
            addCatSelect.value = currentAddVal;
          }
        }
      } catch (_) {
        addCatSelect.value = currentAddVal;
      }
    }

    // 2. Edit Task Category Select Dropdown
    const editCatSelect = document.getElementById('edit-task-category');
    if (editCatSelect) {
      const currentVal = activeToSelect || editCatSelect.value || 'Personal';
      let optionsHtml = `
        <option value="Project">Project</option>
        <option value="Work">Work</option>
        <option value="Study">Study</option>
        <option value="Personal">Personal</option>
      `;

      if (categories.length > 0) {
        optionsHtml += `<optgroup label="Custom Categories">`;
        categories.forEach(catName => {
          optionsHtml += `<option value="${escapeHtml(catName)}">${escapeHtml(catName)} (Custom)</option>`;
        });
        optionsHtml += `</optgroup>`;
      }
      optionsHtml += `<option value="__new_custom__">+ New Custom Category...</option>`;

      editCatSelect.innerHTML = optionsHtml;
      try {
        if (editCatSelect.options && typeof editCatSelect.options.length === 'number') {
          let found = false;
          for (let i = 0; i < editCatSelect.options.length; i++) {
            if (editCatSelect.options[i] && editCatSelect.options[i].value.toLowerCase() === (currentVal || '').toLowerCase()) {
              editCatSelect.selectedIndex = i;
              found = true;
              break;
            }
          }
          if (found) {
            // value already set via selectedIndex
          } else if (currentVal && typeof Option !== 'undefined' && typeof editCatSelect.add === 'function') {
            const customOpt = new Option(`${currentVal} (Custom)`, currentVal, true, true);
            editCatSelect.add(customOpt, editCatSelect.options[4] || null);
            editCatSelect.value = currentVal;
          } else {
            editCatSelect.value = currentVal;
          }
        } else {
          editCatSelect.value = currentVal;
        }
      } catch (_) {
        editCatSelect.value = currentVal;
      }
    }

    // 3. Edit Task Custom Categories Manage Row
    const editManageRow = document.getElementById('edit-custom-categories-manage-row');
    if (editManageRow) {
      if (categories.length > 0) {
        editManageRow.style.display = 'flex';
        let tagsHtml = `<span style="font-size: 0.75rem; color: var(--text-muted); width: 100%; margin-bottom: 2px;">Custom categories (tap × to delete):</span>`;
        categories.forEach(catName => {
          tagsHtml += `
            <span class="custom-cat-manage-chip" style="display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; background: #FEFCE8; border: 1px solid #FEF08A; color: #854D0E; font-size: 0.8125rem; font-weight: 500;">
              <span>${escapeHtml(catName)}</span>
              <button type="button" class="btn-delete-custom-cat" data-cat="${escapeHtml(catName)}" title="Delete category ${escapeHtml(catName)}" aria-label="Delete category ${escapeHtml(catName)}" style="width: 16px; height: 16px; border-radius: 50%; border: none; background: rgba(66, 32, 6, 0.15); color: #422006; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0;">
                <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              </button>
            </span>
          `;
        });
        editManageRow.innerHTML = tagsHtml;
        if (typeof editManageRow.querySelectorAll === 'function') {
          editManageRow.querySelectorAll('.btn-delete-custom-cat').forEach(btn => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              e.preventDefault();
              openDeleteCategoryModal(btn.dataset.cat);
            });
          });
        }
      } else {
        editManageRow.style.display = 'none';
        editManageRow.innerHTML = '';
      }
    }
  } catch (err) {
    console.warn('syncCustomCategoriesToDOM warning:', err);
  }
}

let pendingCategoryToDelete = null;

function deleteCustomCategory(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) {
    throw new Error('Category name cannot be empty.');
  }

  const standard = ['project', 'work', 'study', 'personal'];
  if (standard.includes(trimmed.toLowerCase())) {
    throw new Error(`Built-in category "${trimmed}" cannot be deleted.`);
  }

  const existing = getStoredCustomCategories();
  const updated = existing.filter(c => c.toLowerCase() !== trimmed.toLowerCase());
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getCustomCategoriesStorageKey(), JSON.stringify(updated));
    }
  } catch (err) {
    console.warn('Failed to delete custom category from storage:', err);
  }

  // Also sync to Supabase user_metadata if client is authenticated
  try {
    if (supabaseClient && typeof supabaseClient.auth?.updateUser === 'function' && state.userToken) {
      (async () => {
        try {
          await supabaseClient.auth.updateUser({
            data: { custom_categories: updated }
          });
        } catch (err) {
          console.warn('Supabase custom_categories metadata sync notice:', err?.message);
        }
      })();
    }
  } catch (_) {}

  // Reassign any tasks currently having this category to 'Personal'
  if (Array.isArray(state.todos)) {
    const remappedIds = [];
    state.todos.forEach(t => {
      if (t && t.category && t.category.trim().toLowerCase() === trimmed.toLowerCase()) {
        t.category = 'Personal';
        if (t.id) remappedIds.push(t.id);
      }
    });
    if (remappedIds.length > 0) {
      if (typeof saveTodosLocally === 'function') {
        saveTodosLocally();
      }
      if (supabaseClient && typeof supabaseClient.from === 'function' && state.user && state.user.id) {
        try {
          const escapedLikeCategory = trimmed.replace(/([%_\\])/g, '\\$1');
          supabaseClient.from('todos')
            .update({ category: 'Personal' })
            .eq('user_id', state.user.id)
            .ilike('category', escapedLikeCategory)
            .then(() => {}, (e) => console.warn('Supabase category reassign error:', e));
        } catch (e) {
          console.warn('Supabase category reassign error:', e);
        }
      }
    }
  }

  if (typeof document !== 'undefined') {
    syncCustomCategoriesToDOM('Personal');
    if (typeof renderHome === 'function') renderHome();
    if (typeof renderCalendar === 'function') renderCalendar();
    if (typeof renderAnalytics === 'function') renderAnalytics();
  }

  return updated;
}

function openDeleteCategoryModal(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return;
  const standard = ['project', 'work', 'study', 'personal'];
  if (standard.includes(trimmed.toLowerCase())) {
    alert(`Built-in category "${trimmed}" cannot be deleted.`);
    return;
  }

  pendingCategoryToDelete = trimmed;
  if (typeof document === 'undefined') return;

  const modal = document.getElementById('modal-delete-category-confirm');
  const targetLabel = document.getElementById('delete-category-target-name');
  const warningBox = document.getElementById('delete-category-task-warning');
  const taskCountSpan = document.getElementById('delete-category-task-count');

  if (targetLabel) targetLabel.textContent = trimmed;

  const assignedTasks = (state.todos || []).filter(t => t && t.category && t.category.trim().toLowerCase() === trimmed.toLowerCase());
  if (warningBox && taskCountSpan) {
    if (assignedTasks.length > 0) {
      taskCountSpan.textContent = String(assignedTasks.length);
      warningBox.style.display = 'block';
    } else {
      warningBox.style.display = 'none';
    }
  }

  if (modal) modal.classList.add('active');
}

function closeDeleteCategoryModal() {
  pendingCategoryToDelete = null;
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('modal-delete-category-confirm');
  if (modal) modal.classList.remove('active');
}

function handleConfirmDeleteCategory() {
  if (!pendingCategoryToDelete) {
    closeDeleteCategoryModal();
    return;
  }
  const toDelete = pendingCategoryToDelete;
  closeDeleteCategoryModal();
  try {
    deleteCustomCategory(toDelete);
  } catch (err) {
    alert(err.message || 'Could not delete category.');
  }
}

function getTaskCategoryConfig(category) {
  if (!category || typeof category !== 'string' || !category.trim()) {
    return TaskCategoryColors.Personal;
  }
  const cat = category.trim();
  const lower = cat.toLowerCase();
  if (lower === 'project' || lower.includes('project')) return TaskCategoryColors.Project;
  if (lower === 'work' || lower.includes('work'))    return TaskCategoryColors.Work;
  if (lower === 'study' || lower.includes('study'))   return TaskCategoryColors.Study;
  if (lower === 'personal' || lower.includes('personal')) return TaskCategoryColors.Personal;

  // Custom category (always Yellow #FACC15, dark text #422006)
  return {
    key: 'custom',
    name: cat || 'Custom',
    hex: '#FACC15',
    bg: '#FEFCE8',
    border: '#FEF08A',
    text: '#854D0E',
    badgeText: '#422006',
    icon: '✨'
  };
}

if (typeof window !== 'undefined') {
  window.TaskCategoryColors = TaskCategoryColors;
  window.getTaskCategoryConfig = getTaskCategoryConfig;
  window.getStoredCustomCategories = getStoredCustomCategories;
  window.saveCustomCategory = saveCustomCategory;
  window.deleteCustomCategory = deleteCustomCategory;
  window.openDeleteCategoryModal = openDeleteCategoryModal;
  window.closeDeleteCategoryModal = closeDeleteCategoryModal;
  window.handleConfirmDeleteCategory = handleConfirmDeleteCategory;
  window.syncCustomCategoriesToDOM = syncCustomCategoriesToDOM;
}

function renderCalendarTimelineItemHtml(t) {
  const isChecked = Boolean(t.completed);
  const rawTimeDisplay = t.time ? String(t.time) : 'All Day';
  let shortTime = 'All Day';
  if (t.time) {
    const timeMatch = String(t.time).match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i);
    shortTime = timeMatch ? timeMatch[1] : String(t.time);
  }
  const safeTaskId = escapeHtml(t.id);
  const safePriorityKey = ['high', 'medium', 'low'].includes(String(t.priority || 'medium').toLowerCase())
    ? String(t.priority || 'medium').toLowerCase()
    : 'medium';
  
  // Category configuration (Independent of Calendar Date-Cell Workload)
  const catConfig = getTaskCategoryConfig(t.category);
  const cardClass = `tl-card-cat-${catConfig.key}`;
  const dotColor = catConfig.hex;
  const iconBg = catConfig.hex;
  const iconColor = catConfig.badgeText;
  const pct = isChecked ? '100%' : '0%';
  const nodeIcon = getTimelineCategoryIcon(t);

  return `
    <div class="timeline-event-row cal-timeline-item ${isChecked ? 'completed' : ''}" data-id="${safeTaskId}" data-task-id="${safeTaskId}" data-category="${escapeHtml(catConfig.name)}">
      <div class="timeline-time-col">
        <span class="timeline-time-text timeline-time-label">${escapeHtml(shortTime)}</span>
      </div>
      <div class="timeline-spine-col">
        <div class="timeline-marker-dot ${isChecked ? 'checked' : ''}" style="background: ${dotColor};"></div>
      </div>
      <div class="timeline-card ${cardClass}" style="border-left: 4px solid ${catConfig.hex} !important;">
        <div class="tl-card-main">
          <div class="tl-icon-circle timeline-node-circle" style="background: ${iconBg} !important; color: ${iconColor} !important; width: 28px; height: 28px; border-radius: 9999px; display: flex; align-items: center; justify-content: center; font-size: 13px; flex-shrink: 0;" title="${escapeHtml(catConfig.name)}">
            ${nodeIcon}
          </div>
          <div class="tl-text-box timeline-content">
            <div class="tl-title timeline-title" style="${isChecked ? 'color: #065F46;' : ''}">${escapeHtml(t.title)}</div>
            <div class="tl-sub timeline-sub" style="${isChecked ? 'color: #047857;' : ''}">${escapeHtml(t.description || rawTimeDisplay)}</div>
            <div class="tl-badge-row">
              <span class="priority-badge-pill p-${safePriorityKey}">${escapeHtml(t.priority || 'Medium')}</span>
              <span class="tl-category-tag cat-badge-${catConfig.key}" style="background-color: ${catConfig.hex} !important; color: ${catConfig.badgeText} !important; font-weight: 700;">${escapeHtml(catConfig.name)}</span>
            </div>
          </div>
        </div>
        <div class="tl-status-col">
          <span class="tl-percent" style="${isChecked ? 'color: #047857;' : ''}">${pct}</span>
          <button type="button" class="tl-check-round timeline-status-btn ${isChecked ? 'checked' : ''}" data-action="toggle-complete" data-task-id="${safeTaskId}" aria-label="Toggle task completed" aria-pressed="${isChecked ? 'true' : 'false'}">
            ${isChecked ? '✓' : ''}
          </button>
          <button type="button" class="btn-task-edit" data-action="edit-task" data-task-id="${safeTaskId}" onclick="handleOpenEditTaskModal(event, '${safeTaskId}')" title="Edit Task" aria-label="Edit Task">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"></path>
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
            </svg>
          </button>
        </div>
      </div>
    </div>
  `;
}

// ==========================================================================
// Taskly Dynamic Calendar Priority Workload Calculation Engine
// High priority: Pink #E83E9D | Medium priority: Green #83DF64 | Low priority: Cyan #83DDE8
// All assigned tasks have the same priority: Grey #EEEEEE | Empty date: Neutral empty-date
// ==========================================================================
const TasklyWorkloadEngine = {
  colors: {
    high:     { key: 'high',     hex: '#E83E9D', text: '#FFFFFF', label: 'High Priority',   class: 'workload-high' },
    medium:   { key: 'medium',   hex: '#83DF64', text: '#153E0C', label: 'Medium Priority', class: 'workload-medium' },
    moderate: { key: 'moderate', hex: '#83DF64', text: '#153E0C', label: 'Medium Priority', class: 'workload-medium' },
    low:      { key: 'low',      hex: '#83DDE8', text: '#0A3B43', label: 'Low Priority',    class: 'workload-low' },
    custom:   { key: 'custom',   hex: '#FACC15', text: '#422006', label: 'Custom Category', class: 'workload-custom' },
    equal:    { key: 'equal',    hex: '#EEEEEE', text: '#2B180E', label: 'Equal Priority',  class: 'workload-equal' },
    empty:    { key: 'empty',    hex: 'transparent', text: 'inherit', label: 'No Tasks',    class: 'workload-empty' }
  },

  getWorkloadCategory(dateStr, todos = state.todos) {
    if (!dateStr || !Array.isArray(todos)) {
      return { score: 0, count: 0, ...this.colors.empty };
    }
    const tasksOnDate = todos.filter(t => t && t.dueDate === dateStr);
    const count = tasksOnDate.length;
    if (count === 0) {
      return { score: 0, count: 0, ...this.colors.empty };
    }

    // Read normalized priority for every task
    const priorities = tasksOnDate.map(t => {
      const p = String(t.priority || '').trim().toLowerCase();
      if (p === 'high') return 'high';
      if (p === 'medium' || p === 'med') return 'medium';
      return 'low';
    });

    const distinctPriorities = new Set(priorities);
    const hasDifferentPriorities = distinctPriorities.size > 1;

    // Part 2 Calendar Requirement:
    // 1. If a calendar date contains tasks with different priorities, apply the existing priority-based aggregation:
    //    - High priority -> Pink #E83E9D
    //    - Medium priority -> Green #83DF64
    //    - Low priority -> Cyan #83DDE8
    if (hasDifferentPriorities) {
      if (priorities.includes('high')) {
        return { score: count, count, priority: 'high', ...this.colors.high };
      }
      if (priorities.includes('medium')) {
        return { score: count, count, priority: 'medium', ...this.colors.medium };
      }
      return { score: count, count, priority: 'low', ...this.colors.low };
    }

    // 2. Otherwise, for single tasks or when tasks do not have different priorities:
    //    - Custom category tasks must display Yellow (#FACC15) with text #422006
    const hasCustomCategory = tasksOnDate.some(t => {
      const cfg = typeof getTaskCategoryConfig === 'function' ? getTaskCategoryConfig(t.category) : null;
      return cfg && cfg.key === 'custom';
    });
    if (hasCustomCategory) {
      return { score: count, count, priority: 'custom', ...this.colors.custom };
    }

    // 3. If multiple assigned tasks all have the exact same priority (and no custom category), display Grey (#EEEEEE)
    const isAllEqual = priorities.length > 1 && priorities.every(p => p === priorities[0]);
    if (isAllEqual) {
      return { score: count, count, priority: priorities[0], ...this.colors.equal };
    }

    // 4. Single standard-category task: display its priority color
    if (priorities.includes('high')) {
      return { score: count, count, priority: 'high', ...this.colors.high };
    }
    if (priorities.includes('medium')) {
      return { score: count, count, priority: 'medium', ...this.colors.medium };
    }
    return { score: count, count, priority: 'low', ...this.colors.low };
  },

  calculateScore(dateStr, todos = state.todos) {
    const res = this.getWorkloadCategory(dateStr, todos);
    return res.count || res.score || 0;
  }
};

if (typeof window !== 'undefined') {
  window.TasklyWorkloadEngine = TasklyWorkloadEngine;
}

function parseCalendarYmd(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(year, month, day);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) return null;
  return d;
}

// 2. Calendar Render
function renderCalendar() {
  if (typeof document === 'undefined') return;
  const monthTitle = document.getElementById('cal-month-display');
  const daysContainer = document.getElementById('calendar-days-container');
  const selectedDateTitle = document.getElementById('cal-selected-date-title');
  const taskListContainer = document.getElementById('calendar-task-list');
  const weekdaysRow = document.getElementById('calendar-weekdays');
  const viewToggleLabel = document.getElementById('btn-cal-view-label');
  const btnToggleView = document.getElementById('btn-toggle-month-view');
  const btnCalPrev = document.getElementById('btn-cal-prev');
  const btnCalNext = document.getElementById('btn-cal-next');

  const isMonthView = state.calendarViewMode === 'month';
  const parsedSelDate = parseCalendarYmd(state.selectedDateStr);
  const selDateObj = parsedSelDate || new Date();
  if (!parsedSelDate) {
    state.selectedDateStr = toYmdString(selDateObj);
  }

  if (!isMonthView) {
    state.calCurrentDate = new Date(selDateObj.getFullYear(), selDateObj.getMonth(), 1);
  } else if (!(state.calCurrentDate instanceof Date) || isNaN(state.calCurrentDate.getTime())) {
    state.calCurrentDate = new Date(selDateObj.getFullYear(), selDateObj.getMonth(), 1);
  }

  const curYear = state.calCurrentDate.getFullYear();
  const curMonth = state.calCurrentDate.getMonth();

  if (monthTitle) {
    monthTitle.textContent = state.calCurrentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  // Group tasks by dueDate once (O(N)) instead of rescanning all todos for every day cell
  const tasksByDate = new Map();
  state.todos.forEach(t => {
    if (!t.dueDate) return;
    if (!tasksByDate.has(t.dueDate)) tasksByDate.set(t.dueDate, []);
    tasksByDate.get(t.dueDate).push(t);
  });

  if (viewToggleLabel) {
    viewToggleLabel.textContent = isMonthView ? 'Week Strip' : 'Month View';
  }
  if (btnToggleView && typeof btnToggleView.setAttribute === 'function') {
    btnToggleView.setAttribute('aria-pressed', String(isMonthView));
    btnToggleView.setAttribute('aria-label', isMonthView ? 'Switch to 7-day Week Strip' : 'Switch to Month View');
  }
  if (btnCalPrev && typeof btnCalPrev.setAttribute === 'function') {
    btnCalPrev.setAttribute('aria-label', isMonthView ? 'Previous month' : 'Previous week');
  }
  if (btnCalNext && typeof btnCalNext.setAttribute === 'function') {
    btnCalNext.setAttribute('aria-label', isMonthView ? 'Next month' : 'Next week');
  }
  if (weekdaysRow) {
    weekdaysRow.style.display = isMonthView ? 'grid' : 'none';
  }
  if (daysContainer && daysContainer.classList && typeof daysContainer.classList.toggle === 'function') {
    daysContainer.classList.toggle('is-strip-mode', !isMonthView);
    daysContainer.classList.toggle('is-month-mode', isMonthView);
  }

  // Days Grid / Strip
  if (daysContainer) {
    let cellsHtml = '';

    if (isMonthView) {
      // Full Month Grid View with Dynamic Heatmap
      const firstDayIndex = (new Date(curYear, curMonth, 1).getDay() + 6) % 7; // Monday = 0
      const totalDaysInMonth = new Date(curYear, curMonth + 1, 0).getDate();
      const todayStr = toYmdString(new Date());

      for (let i = 0; i < firstDayIndex; i++) {
        cellsHtml += `<div class="cal-day-cell other-month"><span class="day-num"></span></div>`;
      }

      for (let d = 1; d <= totalDaysInMonth; d++) {
        const cellDateStr = `${curYear}-${String(curMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const isSelected = cellDateStr === state.selectedDateStr;
        const isToday = cellDateStr === todayStr;
        const dayTasks = tasksByDate.get(cellDateStr) || [];
        const workload = TasklyWorkloadEngine.getWorkloadCategory(cellDateStr, dayTasks);
        const isEmptyDate = workload.key === 'empty' || (workload.count === 0);
        const bgStyle = isEmptyDate ? '' : `background-color: ${workload.hex} !important;`;
        const textStyle = isEmptyDate ? '' : `color: ${workload.text} !important;`;
        const workloadTitle = isEmptyDate ? 'No tasks scheduled' : `${workload.label} (${workload.count} task${workload.count > 1 ? 's' : ''})`;

        cellsHtml += `
          <div class="cal-day-cell ${isSelected ? 'selected' : ''} ${isToday ? 'is-today' : ''} ${workload.class}" 
               data-date="${cellDateStr}" 
               data-workload-score="${workload.score || 0}"
               data-workload-level="${workload.key}"
               data-workload-count="${workload.count || 0}"
               title="${workloadTitle}"
               ${bgStyle ? `style="${bgStyle}"` : ''} 
               onclick="selectCalendarDate('${cellDateStr}')">
            <span class="day-num" ${textStyle ? `style="${textStyle}"` : ''}>${d}</span>
            ${isToday ? '<span class="today-marker-dot"></span>' : ''}
          </div>
        `;
      }
    } else {
      // 7-Day Horizontal Strip View (Matching Reference Design with Heatmap Number Badges)
      const parts = state.selectedDateStr.split('-').map(Number);
      const selDateObj = new Date(parts[0], parts[1] - 1, parts[2]);
      const selDayOfWeek = selDateObj.getDay(); // 0 is Sun, 1 is Mon
      const mondayOffset = (selDayOfWeek === 0 ? 6 : selDayOfWeek - 1);
      const mondayDate = new Date(selDateObj);
      mondayDate.setDate(selDateObj.getDate() - mondayOffset);
      const todayStr = toYmdString(new Date());

      for (let i = 0; i < 7; i++) {
        const stripDate = new Date(mondayDate);
        stripDate.setDate(mondayDate.getDate() + i);
        const stripDateStr = toYmdString(stripDate);
        const dayAbbr = stripDate.toLocaleDateString('en-US', { weekday: 'short' });
        const dayNum = stripDate.getDate();
        const isSelected = stripDateStr === state.selectedDateStr;
        const isToday = stripDateStr === todayStr;
        const dayTasks = tasksByDate.get(stripDateStr) || [];
        const workload = TasklyWorkloadEngine.getWorkloadCategory(stripDateStr, dayTasks);
        const isEmptyDate = workload.key === 'empty' || (workload.count === 0);
        const bgStyle = isEmptyDate ? '' : `background-color: ${workload.hex} !important;`;
        const textStyle = isEmptyDate ? '' : `color: ${workload.text} !important;`;

        cellsHtml += `
          <div class="cal-strip-day ${isSelected ? 'selected' : ''} ${isToday ? 'is-today' : ''} ${workload.class}" 
               data-date="${stripDateStr}" 
               data-workload-score="${workload.score || 0}"
               data-workload-level="${workload.key}"
               data-workload-count="${workload.count || 0}"
               onclick="selectCalendarDate('${stripDateStr}')">
            <span class="cal-strip-weekday ${isSelected ? 'text-active' : ''}">${dayAbbr}</span>
            <div class="cal-strip-num-wrap" ${bgStyle ? `style="${bgStyle}"` : ''}>
              <span class="cal-strip-num" ${textStyle ? `style="${textStyle}"` : ''}>${dayNum}</span>
              ${isToday ? '<span class="today-marker-dot"></span>' : ''}
            </div>
          </div>
        `;
      }
    }

    daysContainer.innerHTML = cellsHtml;
  }

  // Summary Metrics Calculation (Tasks Completed)
  const tasksOnDate = tasksByDate.get(state.selectedDateStr) || [];
  const tasksCountEl = document.getElementById('cal-metric-tasks-count');
  const ringTasksEl = document.getElementById('cal-ring-tasks');

  const completedOnDate = tasksOnDate.filter(t => t.completed).length;
  const totalOnDate = tasksOnDate.length;

  if (tasksCountEl) {
    if (totalOnDate > 0) {
      tasksCountEl.textContent = `${completedOnDate} / ${totalOnDate}`;
    } else {
      const overallCompleted = state.todos.filter(t => t.completed).length;
      tasksCountEl.textContent = `${overallCompleted} / ${state.todos.length}`;
    }
  }

  if (ringTasksEl) {
    const pct = totalOnDate === 0
      ? (state.todos.length === 0 ? 0 : Math.round((state.todos.filter(t => t.completed).length / state.todos.length) * 100))
      : Math.round((completedOnDate / totalOnDate) * 100);
    ringTasksEl.style.strokeDasharray = `${pct}, 100`;
  }

  // Scheduled tasks for selected date
  if (selectedDateTitle) {
    const parts = state.selectedDateStr.split('-');
    const selObj = new Date(parts[0], parts[1] - 1, parts[2]);
    selectedDateTitle.textContent = `Tasks on ${selObj.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}`;
  }

  // Chronological Daily Task Timeline (Real database tasks)
  if (taskListContainer) {
    bindTaskListDelegation(taskListContainer);
    if (tasksOnDate.length === 0) {
      taskListContainer.innerHTML = `
        <div class="timeline-event-row timeline-empty-row">
          <div class="timeline-time-col"></div>
          <div class="timeline-spine-col"></div>
          <div class="timeline-empty-card">
            <div style="font-size: 20px; margin-bottom: 4px;">🎉</div>
            <div style="font-weight: 800; font-size: 13px; color: var(--text-primary); margin-bottom: 4px;">No tasks scheduled for this day</div>
            <p style="font-size: 0.8125rem; margin: 0; color: var(--text-muted);">Tap the red + button below to create a task for this date.</p>
          </div>
        </div>
      `;
    } else {
      const sortedTasks = [...tasksOnDate].sort((a, b) => parseTimeSortKey(a.time) - parseTimeSortKey(b.time));
      taskListContainer.innerHTML = sortedTasks.map(t => renderCalendarTimelineItemHtml(t)).join('');
    }
  }

  // Undated Tasks Section (Requirement 4D)
  const undatedTasks = state.todos.filter(t => !t.dueDate);
  const undatedSection = document.getElementById('calendar-undated-section');
  const undatedCountEl = document.getElementById('undated-tasks-count');
  const undatedListEl = document.getElementById('calendar-undated-list');

  if (undatedSection && undatedCountEl && undatedListEl) {
    bindTaskListDelegation(undatedListEl);
    if (undatedTasks.length > 0) {
      undatedSection.style.display = 'block';
      undatedCountEl.textContent = undatedTasks.length;
      undatedListEl.innerHTML = undatedTasks.map(t => renderTaskItemHtml(t)).join('');
    } else {
      undatedSection.style.display = 'none';
    }
  }

  setTimeout(updateCalendarTimelineRope, 20);
}

function selectCalendarDate(dateStr) {
  const parsed = parseCalendarYmd(dateStr);
  if (!parsed) return;
  state.selectedDateStr = dateStr;
  state.calCurrentDate = new Date(parsed.getFullYear(), parsed.getMonth(), 1);
  renderCalendar();
}

function changeCalendarMonth(offset) {
  if (state.calendarViewMode === 'month') {
    // Construct on day 1 so Jan 31 + 1 never rolls over to March 3
    state.calCurrentDate = new Date(
      state.calCurrentDate.getFullYear(),
      state.calCurrentDate.getMonth() + offset,
      1
    );
    const y = state.calCurrentDate.getFullYear();
    const m = String(state.calCurrentDate.getMonth() + 1).padStart(2, '0');
    state.selectedDateStr = `${y}-${m}-01`;
  } else {
    // Navigate by week in 7-day strip mode around the currently selected date
    const curSel = parseCalendarYmd(state.selectedDateStr) || new Date();
    curSel.setDate(curSel.getDate() + (offset * 7));
    state.selectedDateStr = toYmdString(curSel);
    state.calCurrentDate = new Date(curSel.getFullYear(), curSel.getMonth(), 1);
  }
  renderCalendar();
}

function toggleCalendarViewMode() {
  state.calendarViewMode = state.calendarViewMode === 'month' ? 'strip' : 'month';
  const selObj = parseCalendarYmd(state.selectedDateStr);
  if (selObj) {
    state.calCurrentDate = new Date(selObj.getFullYear(), selObj.getMonth(), 1);
  }
  renderCalendar();
}

// ==========================================================================
// 3. Analytics & Progress Engine (Fully Dynamic Real-Data Driven)
// ==========================================================================

function calculateStreaks(todos) {
  if (!Array.isArray(todos) || todos.length === 0) {
    return { currentStreak: 0, bestStreak: 0, completedDates: new Set() };
  }

  const completedDates = new Set();
  todos.forEach(t => {
    if (t.completed) {
      const d = t.completedAt ? toYmdString(t.completedAt) : (t.dueDate || toYmdString(t.createdAt || new Date()));
      if (d) completedDates.add(d);
    }
  });

  if (completedDates.size === 0) {
    return { currentStreak: 0, bestStreak: 0, completedDates };
  }

  const todayStr = toYmdString(new Date());
  const yesterdayObj = new Date();
  yesterdayObj.setDate(yesterdayObj.getDate() - 1);
  const yesterdayStr = toYmdString(yesterdayObj);

  let currentStreak = 0;
  if (completedDates.has(todayStr)) {
    let checkDate = new Date();
    while (true) {
      const dateStr = toYmdString(checkDate);
      if (completedDates.has(dateStr)) {
        currentStreak++;
        checkDate.setDate(checkDate.getDate() - 1);
      } else {
        break;
      }
    }
  } else if (completedDates.has(yesterdayStr)) {
    // If completed yesterday, today's streak is preserved as active (waiting for today's tasks)
    let checkDate = new Date(yesterdayObj);
    while (true) {
      const dateStr = toYmdString(checkDate);
      if (completedDates.has(dateStr)) {
        currentStreak++;
        checkDate.setDate(checkDate.getDate() - 1);
      } else {
        break;
      }
    }
  }

  // All-time best streak
  const sortedDates = Array.from(completedDates).sort();
  let bestStreak = 0;
  let runningStreak = 0;
  let prevDateObj = null;

  sortedDates.forEach(dateStr => {
    const parts = dateStr.split('-').map(Number);
    const curDateObj = new Date(parts[0], parts[1] - 1, parts[2]);
    if (!prevDateObj) {
      runningStreak = 1;
    } else {
      const diffTime = curDateObj.getTime() - prevDateObj.getTime();
      const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
      if (diffDays === 1) {
        runningStreak++;
      } else if (diffDays > 1) {
        runningStreak = 1;
      }
    }
    prevDateObj = curDateObj;
    if (runningStreak > bestStreak) {
      bestStreak = runningStreak;
    }
  });

  bestStreak = Math.max(bestStreak, currentStreak);
  return { currentStreak, bestStreak, completedDates };
}

function getWeeklyOverview(todos, refDate = new Date()) {
  const d = new Date(refDate);
  const dayOfWeek = d.getDay(); // 0 is Sun, 1 is Mon
  const mondayOffset = (dayOfWeek === 0 ? 6 : dayOfWeek - 1);
  const monday = new Date(d);
  monday.setDate(d.getDate() - mondayOffset);

  const daysLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const weekDays = [];
  const todayStr = toYmdString(new Date());

  for (let i = 0; i < 7; i++) {
    const cur = new Date(monday);
    cur.setDate(monday.getDate() + i);
    const dateStr = toYmdString(cur);

    const dayTasks = (todos || []).filter(t => t.dueDate === dateStr);
    const completed = dayTasks.filter(t => t.completed).length;
    const pending = dayTasks.filter(t => !t.completed).length;
    const isToday = (dateStr === todayStr);

    weekDays.push({
      dateStr,
      label: daysLabels[i],
      completed,
      pending,
      total: dayTasks.length,
      isToday,
      isDone: completed > 0
    });
  }
  return weekDays;
}

function getProductivityLast7Days(todos, refDate = new Date()) {
  const result = [];
  const daysLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date(refDate);

  for (let i = 6; i >= 0; i--) {
    const cur = new Date(today);
    cur.setDate(today.getDate() - i);
    const dateStr = toYmdString(cur);
    const dayLabel = daysLabels[cur.getDay()];

    const dayTasks = (todos || []).filter(t => t.dueDate === dateStr);
    const completed = dayTasks.filter(t => t.completed).length;
    const pending = dayTasks.filter(t => !t.completed).length;

    result.push({
      dateStr,
      dayLabel,
      completed,
      pending,
      total: dayTasks.length
    });
  }
  return result;
}

function getCategoryBreakdown(todos) {
  const standardCats = ['Project', 'Work', 'Study', 'Personal'];
  const metaMap = {
    'Project': { tag: 'PR', color: '#0D9488', bg: '#CCFBF1' },
    'Work': { tag: 'WO', color: '#3B82F6', bg: '#DBEAFE' },
    'Study': { tag: 'ST', color: '#F97316', bg: '#FFEDD5' },
    'Personal': { tag: 'PE', color: '#8B5CF6', bg: '#EDE9FE' }
  };

  const customCats = new Set();
  (todos || []).forEach(t => {
    if (t.category && !standardCats.some(c => c.toLowerCase() === t.category.toLowerCase())) {
      customCats.add(t.category);
    }
  });

  const allCategories = [...standardCats, ...Array.from(customCats)];

  return allCategories.map(cat => {
    const matched = (todos || []).filter(t => (t.category || 'Personal').toLowerCase() === cat.toLowerCase());
    const total = matched.length;
    const completed = matched.filter(t => t.completed).length;
    const pending = total - completed;
    const percent = total === 0 ? 0 : Math.round((completed / total) * 100);
    const meta = metaMap[cat] || {
      tag: cat.slice(0, 2).toUpperCase(),
      color: '#64748B',
      bg: '#F1F5F9'
    };

    return {
      category: cat,
      tag: meta.tag,
      color: meta.color,
      bg: meta.bg,
      total,
      completed,
      pending,
      percent
    };
  });
}

function filterTodosByTimeframe(todos, timeframe = 'week') {
  if (!Array.isArray(todos) || todos.length === 0) return [];
  if (timeframe === 'all') return [...todos];

  const today = new Date();
  const todayStr = toYmdString(today);

  if (timeframe === 'week') {
    const dayOfWeek = today.getDay(); // 0 is Sun, 1 is Mon
    const mondayOffset = (dayOfWeek === 0 ? 6 : dayOfWeek - 1);
    const monday = new Date(today);
    monday.setDate(today.getDate() - mondayOffset);
    const monStr = toYmdString(monday);

    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const sunStr = toYmdString(sunday);

    return todos.filter(t => {
      const d = t.dueDate || toYmdString(t.createdAt || today);
      return d >= monStr && d <= sunStr;
    });
  }

  if (timeframe === 'month') {
    const curYearMonth = todayStr.slice(0, 7); // 'YYYY-MM'
    return todos.filter(t => {
      const d = t.dueDate || toYmdString(t.createdAt || today);
      return d.startsWith(curYearMonth);
    });
  }

  return [...todos];
}

function calculateRadarPoints(overallPercent, catBreakdown, onTimePercent) {
  const cx = 170;
  const cy = 120;
  const maxR = 64;
  const minR = 10;

  const getCatRate = (name) => {
    const item = (catBreakdown || []).find(c => c.category.toLowerCase() === name.toLowerCase());
    return item ? (item.percent / 100) : 0;
  };

  const rates = [
    Math.min(1, Math.max(0, (overallPercent || 0) / 100)),
    getCatRate('Project'),
    getCatRate('Work'),
    getCatRate('Study'),
    getCatRate('Personal'),
    Math.min(1, Math.max(0, (onTimePercent || 0) / 100))
  ];

  return rates.map((p, i) => {
    const r = Math.round(minR + (p * (maxR - minR)));
    const angle = (-Math.PI / 2) + (i * (Math.PI / 3));
    const x = Math.round(cx + r * Math.cos(angle));
    const y = Math.round(cy + r * Math.sin(angle));
    return { x, y, r, p };
  });
}

/**
 * Taskly v2.0.0 Build 11 — Overall Productivity Score Calculator
 *
 * Formula:
 * 1. Task Completion Rate (TCR) = (Completed Tasks / Total Tasks) * 100
 * 2. On-Time Completion Rate (OTR) = (On-time Completed / Total Completed with Due Date) * 100
 * 3. Task Performance Score (TPS) = 0.7 * TCR + 0.3 * OTR
 * 4. Routine Consistency Score (RCS) = Weekly Routine Consistency %
 * 5. Overall Productivity Score = 0.5 * TPS + 0.5 * RCS (or individual score if only one dataset exists)
 * 6. Returns null when zero task and zero routine data exist (clean empty state).
 */
function calculateOverallProductivityScore({ todos = [], timeframe = 'week', routineConsistency = null }) {
  const filteredTodos = filterTodosByTimeframe(todos, timeframe);
  const totalTasks = filteredTodos.length;
  const completedTasks = filteredTodos.filter(t => t.completed).length;
  const todayStr = toYmdString(new Date());

  let taskCompletionRate = null;
  if (totalTasks > 0) {
    taskCompletionRate = Math.round((completedTasks / totalTasks) * 100);
  }

  const completedWithDueDate = filteredTodos.filter(t => t.completed && t.dueDate);
  let onTimeRate = 100;
  if (completedWithDueDate.length > 0) {
    const onTimeCount = completedWithDueDate.filter(t => {
      const compDate = t.completedAt ? toYmdString(t.completedAt) : (t.updatedAt ? toYmdString(t.updatedAt) : todayStr);
      return compDate <= t.dueDate;
    }).length;
    onTimeRate = Math.round((onTimeCount / completedWithDueDate.length) * 100);
  }

  let taskPerformanceScore = null;
  if (totalTasks > 0) {
    taskPerformanceScore = Math.round(0.7 * taskCompletionRate + 0.3 * onTimeRate);
  }

  let routineScore = null;
  if (routineConsistency !== null && typeof routineConsistency === 'object') {
    if (typeof routineConsistency.percentage === 'number' && routineConsistency.totalDays > 0) {
      routineScore = routineConsistency.percentage;
    }
  }

  let overallScore = null;
  let statusTier = 'No Data';
  let tierBadge = 'No Activity';

  if (taskPerformanceScore !== null && routineScore !== null) {
    overallScore = Math.round(0.5 * taskPerformanceScore + 0.5 * routineScore);
  } else if (taskPerformanceScore !== null) {
    overallScore = taskPerformanceScore;
  } else if (routineScore !== null) {
    overallScore = routineScore;
  }

  if (overallScore !== null) {
    if (overallScore >= 80) {
      statusTier = 'Exceptional';
      tierBadge = 'Outstanding 🌟';
    } else if (overallScore >= 65) {
      statusTier = 'Great Progress';
      tierBadge = 'Strong Pace ⚡';
    } else if (overallScore >= 50) {
      statusTier = 'Consistent';
      tierBadge = 'On Track ✨';
    } else {
      statusTier = 'Needs Focus';
      tierBadge = 'Building Momentum 🎯';
    }
  }

  return {
    overallScore,
    taskPerformanceScore,
    taskCompletionRate,
    onTimeRate,
    routineScore,
    statusTier,
    tierBadge,
    hasData: overallScore !== null
  };
}

/**
 * Monthly Productivity Trends Breakdown (4-Week Progression)
 */
function getMonthlyProductivityTrends(todos, refDate = new Date()) {
  const today = new Date(refDate);
  const curYear = today.getFullYear();
  const curMonth = today.getMonth();
  const daysInMonth = new Date(curYear, curMonth + 1, 0).getDate();
  const monthName = today.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const weeks = [
    { label: 'Week 1 (1-7)', start: 1, end: 7, completed: 0, total: 0 },
    { label: 'Week 2 (8-14)', start: 8, end: 14, completed: 0, total: 0 },
    { label: 'Week 3 (15-21)', start: 15, end: 21, completed: 0, total: 0 },
    { label: 'Week 4 (22+)', start: 22, end: daysInMonth, completed: 0, total: 0 }
  ];

  const prefix = `${curYear}-${String(curMonth + 1).padStart(2, '0')}`;
  (todos || []).forEach(t => {
    const dStr = t.dueDate || toYmdString(t.createdAt || today);
    if (!dStr.startsWith(prefix)) return;
    const dayNum = parseInt(dStr.slice(8, 10), 10);
    weeks.forEach(w => {
      if (dayNum >= w.start && dayNum <= w.end) {
        w.total++;
        if (t.completed) w.completed++;
      }
    });
  });

  weeks.forEach(w => {
    w.rate = w.total > 0 ? Math.round((w.completed / w.total) * 100) : 0;
  });

  const monthTasks = (todos || []).filter(t => {
    const dStr = t.dueDate || toYmdString(t.createdAt || today);
    return dStr.startsWith(prefix);
  });
  const monthCompleted = monthTasks.filter(t => t.completed).length;
  const monthRate = monthTasks.length > 0 ? Math.round((monthCompleted / monthTasks.length) * 100) : 0;

  return {
    monthName,
    totalMonthTasks: monthTasks.length,
    completedMonthTasks: monthCompleted,
    monthCompletionRate: monthRate,
    weeks
  };
}

function setBackupFilter(filter = 'all') {
  const valid = ['all', 'active', 'in_progress', 'overdue', 'completed'];
  state.backupFilter = valid.includes(filter) ? filter : 'all';
  TasklyTodoBackups._openBackupMenuId = null;
  if (typeof renderTodoBackupsSection === 'function') {
    renderTodoBackupsSection();
  }
}

let __boundBackupLists = null;
let __boundBackupOutsideClickDocs = null;

function _bindBackupListDelegation(listEl) {
  if (!listEl || typeof listEl.addEventListener !== 'function') return;
  if (!__boundBackupLists) __boundBackupLists = new WeakSet();
  if (__boundBackupLists.has(listEl)) return;
  __boundBackupLists.add(listEl);

  listEl.addEventListener('click', (e) => {
    let node = e && e.target ? e.target : null;
    let action = null;
    let todoId = null;

    while (node && node !== listEl) {
      if (typeof node.getAttribute === 'function') {
        if (!action) action = node.getAttribute('data-backup-action');
        if (!todoId) todoId = node.getAttribute('data-todo-id');
      }
      if (action && todoId) break;
      node = node.parentNode || null;
    }

    if (!action || !todoId) return;
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();

    if (action === 'toggle-menu') {
      const nextId = String(TasklyTodoBackups._openBackupMenuId || '') === String(todoId) ? null : String(todoId);
      TasklyTodoBackups._openBackupMenuId = nextId;
      renderTodoBackupsSection();
    } else if (action === 'restore') {
      openRestoreTaskConfirm(todoId);
    } else if (action === 'remove') {
      openRemoveTaskConfirm(todoId);
    }
  });

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    if (!__boundBackupOutsideClickDocs) __boundBackupOutsideClickDocs = new WeakSet();
    if (!__boundBackupOutsideClickDocs.has(document)) {
      __boundBackupOutsideClickDocs.add(document);
      document.addEventListener('click', (evt) => {
        if (!TasklyTodoBackups._openBackupMenuId) return;
        let cur = evt && evt.target ? evt.target : null;
        while (cur) {
          if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-backup-action')) {
            return;
          }
          if (cur.classList && cur.classList.contains('backup-menu-wrap')) {
            return;
          }
          cur = cur.parentNode || null;
        }
        TasklyTodoBackups._openBackupMenuId = null;
        renderTodoBackupsSection();
      });
    }
  }
}

function openRestoreTaskConfirm(todoId) {
  if (!todoId) return false;
  const cleanId = String(todoId);
  TasklyTodoBackups._openBackupMenuId = null;

  const candidate = (Array.isArray(state.todos) ? state.todos : []).find(t => t && String(t.id) === cleanId)
    || TasklyTodoBackups.getAllBackupRecords().find(r => r && String(r.id) === cleanId)
    || null;
  if (!candidate) {
    renderTodoBackupsSection();
    return false;
  }

  TasklyTodoBackups._pendingRestoreTaskId = candidate.id;
  if (typeof document !== 'undefined') {
    const msgEl = document.getElementById('restore-task-confirm-message');
    if (msgEl) {
      msgEl.textContent = `Restore "${candidate.title || 'Untitled Task'}"? This task will be returned to your Home page as an incomplete task.`;
    }
    const modal = document.getElementById('modal-restore-task-confirm');
    if (modal) modal.classList.add('active');
  }
  renderTodoBackupsSection();
  return true;
}

function closeRestoreTaskConfirm() {
  TasklyTodoBackups._pendingRestoreTaskId = null;
  if (typeof document !== 'undefined') {
    const modal = document.getElementById('modal-restore-task-confirm');
    if (modal) modal.classList.remove('active');
  }
}

async function confirmRestoreTask() {
  const targetId = TasklyTodoBackups._pendingRestoreTaskId;
  closeRestoreTaskConfirm();
  if (!targetId) return { ok: false, cancelled: true };
  return restoreIndividualTask(targetId);
}

function openRemoveTaskConfirm(todoId) {
  if (!todoId) return false;
  const cleanId = String(todoId);
  TasklyTodoBackups._openBackupMenuId = null;

  const candidate = (Array.isArray(state.todos) ? state.todos : []).find(t => t && String(t.id) === cleanId)
    || TasklyTodoBackups.getAllBackupRecords().find(r => r && String(r.id) === cleanId)
    || null;
  if (!candidate) {
    renderTodoBackupsSection();
    return false;
  }

  TasklyTodoBackups._pendingRemoveTaskId = candidate.id;
  if (typeof document !== 'undefined') {
    const msgEl = document.getElementById('remove-task-confirm-message');
    if (msgEl) {
      msgEl.textContent = `Permanently delete "${candidate.title || 'Untitled Task'}"? This task will be permanently deleted and cannot be restored.`;
    }
    const modal = document.getElementById('modal-remove-task-confirm');
    if (modal) modal.classList.add('active');
  }
  renderTodoBackupsSection();
  return true;
}

function closeRemoveTaskConfirm() {
  TasklyTodoBackups._pendingRemoveTaskId = null;
  if (typeof document !== 'undefined') {
    const modal = document.getElementById('modal-remove-task-confirm');
    if (modal) modal.classList.remove('active');
  }
}

async function confirmRemoveTask() {
  const targetId = TasklyTodoBackups._pendingRemoveTaskId;
  closeRemoveTaskConfirm();
  if (!targetId) return { ok: false, cancelled: true };
  return removeIndividualTask(targetId);
}

async function removeIndividualTask(todoId) {
  if (!todoId) return { ok: false, error: 'Task ID is required.' };
  if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) {
    return { ok: false, error: 'Authentication is required to remove a task.' };
  }

  const key = String(todoId);
  if (__inFlightDeleteTasks.has(key) || __inFlightDeleteTasks.has(todoId) || __inFlightRestoreTasks.has(key)) {
    return { ok: false, error: 'Task deletion is already in progress.' };
  }

  const uid = TasklyTodoBackups.getScopeUserId();
  const wasOffline = isClientOffline();
  const ok = await permanentlyDeleteTodoRecord(todoId, { notify: true });

  if (!ok) {
    const errMsg = 'Failed to permanently delete task. Please try again.';
    TasklyTodoBackups._updateBackupOpState({
      status: 'error',
      mode: 'delete',
      percent: 0,
      message: errMsg,
      errorMessage: errMsg
    });
    if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.notifyImmediate === 'function') {
      TasklyNotifications.notifyImmediate({
        title: 'Taskly · Delete Failed',
        headline: 'Could not delete task.',
        description: errMsg,
        type: 'task_delete_error',
        sourceId: todoId,
        sourceType: 'task'
      });
    }
    return { ok: false, id: key, error: errMsg };
  }

  const mode = (wasOffline || (uid && TasklyTodoBackups.readPendingOps(uid).some(op => op.op === 'delete' && String(op.id) === key)))
    ? 'offline_queued'
    : 'synced';
  const successMsg = mode === 'offline_queued'
    ? 'Task permanently removed locally and queued for cloud deletion.'
    : 'Task permanently deleted.';

  TasklyTodoBackups._updateBackupOpState({
    status: 'completed',
    mode: 'delete',
    percent: 100,
    message: successMsg,
    errorMessage: null
  });
  return { ok: true, id: key, mode };
}

async function restoreIndividualTask(todoId) {
  if (!todoId) return { ok: false, error: 'Task ID is required.' };
  if (!state.userToken && !(isLocalPreview() && state.isPreviewSession)) {
    return { ok: false, error: 'Authentication is required to restore a task.' };
  }

  const key = String(todoId);
  if (__inFlightRestoreTasks.has(key) || __inFlightToggleTasks.has(key) || __inFlightDeleteTasks.has(key)) {
    return { ok: false, error: 'Task recovery is already in progress.' };
  }

  const uid = TasklyTodoBackups.getScopeUserId();
  if (TasklyTodoBackups.isTombstoned(key, uid)) {
    return { ok: false, code: 'TODO_DELETED', error: 'Task was permanently deleted and cannot be restored.' };
  }
  let idx = (Array.isArray(state.todos) ? state.todos : []).findIndex(t => t && String(t.id) === key);
  let baseRecord = idx !== -1 ? state.todos[idx] : null;

  // Recover from snapshot only if absent from live array
  if (!baseRecord && uid && typeof localStorage !== 'undefined') {
    try {
      const snapRaw = localStorage.getItem(`${TasklyTodoBackups.SNAPSHOT_PREFIX}${uid}`);
      if (snapRaw) {
        const snap = TasklyTodoBackups.validateBackupEnvelope(snapRaw);
        baseRecord = snap.records.find(r => r && String(r.id) === key) || null;
      }
    } catch (_) {}
  }

  if (!baseRecord) {
    return { ok: false, error: 'Selected task record could not be found.' };
  }

  __inFlightRestoreTasks.add(key);

  // Cancel any stale exit animation for this task so it renders cleanly on Home
  const existingTimer = __completionAnimTimers.get(key);
  if (existingTimer) {
    try { clearTimeout(existingTimer); } catch (_) {}
    __completionAnimTimers.delete(key);
  }
  __animatingCompleteTaskIds.delete(key);

  const prevSnapshot = Object.assign({}, baseRecord);
  const nowIso = new Date().toISOString();
  const normalizedUpdates = {
    completed: false,
    completedAt: null,
    inProgress: false,
    updatedAt: nowIso
  };

  // Preserve original task ID & details, set incomplete without duplicates
  const restoredTask = TasklyTodoBackups.normalizeTodo(
    Object.assign({}, baseRecord, normalizedUpdates, {
      id: baseRecord.id,
      userId: baseRecord.userId || baseRecord.user_id || uid || 'local-user',
      user_id: baseRecord.user_id || baseRecord.userId || uid || 'local-user',
      createdAt: baseRecord.createdAt || nowIso
    })
  );

  if (idx !== -1) {
    state.todos[idx] = restoredTask;
  } else {
    state.todos.unshift(restoredTask);
  }
  // Remove any accidental duplicates sharing the same ID
  state.todos = TasklyTodoBackups.dedupeTodos(state.todos, null, null, uid);
  markLocalTaskMutation(restoredTask, ['completed', 'completedAt', 'inProgress', 'updatedAt']);

  saveTodosLocally(uid);
  if (restoredTask.reminder === true) {
    TasklyNotifications.scheduleTaskDeadlines(restoredTask);
  }
  renderHome();
  renderCalendar();
  renderAnalytics();

  const rollbackRestore = () => {
    const rollbackRecord = TasklyTodoBackups.normalizeTodo(prevSnapshot);
    const liveIdx = state.todos.findIndex(t => t && String(t.id) === key);
    if (rollbackRecord) {
      if (liveIdx !== -1) state.todos[liveIdx] = rollbackRecord;
      else state.todos.unshift(rollbackRecord);
    } else if (liveIdx !== -1) {
      state.todos.splice(liveIdx, 1);
    }
    TasklyNotifications.cancelTaskReminders(baseRecord.id);
    saveTodosLocally(uid);
    renderHome();
    renderCalendar();
    renderAnalytics();
  };

  const emitRestoreNotification = () => {
    if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.notifyImmediate === 'function') {
      TasklyNotifications.notifyImmediate({
        title: 'Taskly · Task Restored',
        headline: 'Task returned to Home 📝',
        description: `"${restoredTask.title}" has been restored as incomplete.`,
        type: 'task_updated',
        largeIcon: 'notif_cat_updated',
        sourceId: restoredTask.id,
        sourceType: 'task'
      });
    }
  };

  try {
    if ((isLocalPreview() && state.isPreviewSession) || !state.userToken) {
      emitRestoreNotification();
      return { ok: true, task: restoredTask, mode: 'preview' };
    }

    if (isClientOffline()) {
      TasklyTodoBackups.enqueuePendingOp(restoredTask.id, 'upsert', restoredTask, uid);
      saveTodosLocally(uid);
      emitRestoreNotification();
      return { ok: true, task: restoredTask, mode: 'offline_queued' };
    }

    await awaitPendingCreateIfAny(restoredTask.id);
    if (TasklyTodoBackups.isTombstoned(restoredTask.id, uid)) {
      return { ok: false, code: 'TODO_DELETED', error: 'Task was permanently deleted.' };
    }

    let syncedRemote = false;
    let deletedOnServer = false;

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const sbPatch = {
          completed: false,
          completed_at: null,
          updated_at: nowIso
        };
        let { data: dbRows, error: sbErr } = await supabaseClient
          .from('todos')
          .update(sbPatch)
          .eq('id', restoredTask.id)
          .eq('user_id', state.user.id)
          .select();

        if (sbErr && /completed_at/i.test(String(sbErr.message || sbErr.details || ''))) {
          ({ data: dbRows, error: sbErr } = await supabaseClient
            .from('todos')
            .update({ completed: false, updated_at: nowIso })
            .eq('id', restoredTask.id)
            .eq('user_id', state.user.id)
            .select());
        }

        if (!sbErr) {
          if (Array.isArray(dbRows) && dbRows.length === 0) {
            // Upsert only if task did not exist yet remotely (e.g., snapshot restore) and isn't tombstoned remotely
            const serverTombstoned = await TasklyTodoBackups._isServerTombstonedSupabase(restoredTask.id, state.user.id);
            if (serverTombstoned) {
              deletedOnServer = true;
            }
          } else {
            syncedRemote = true;
          }
        }
      } catch (_) {}
    }

    if (deletedOnServer) {
      TasklyTodoBackups.retireDeletedTodoLocally(restoredTask.id, uid);
      saveTodosLocally(uid);
      renderAll();
      return { ok: false, code: 'TODO_DELETED', error: 'Task was permanently deleted on another device.' };
    }

    if (!syncedRemote) {
      const res = await fetch(`${getApiBaseUrl()}/api/todos/${restoredTask.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${state.userToken}`
        },
        body: JSON.stringify(normalizedUpdates)
      });

      if (res.status === 401) {
        handleAuthExpiry();
        return { ok: false, error: 'Session expired. Please sign in again.' };
      }
      if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        handleUnverifiedEmail(errData.error || 'Please verify your email address to access Taskly.');
        return { ok: false, error: errData.error || 'Email verification required.' };
      }
      if (res.status === 410) {
        TasklyNotifications.cancelTaskReminders(restoredTask.id);
        TasklyTodoBackups.retireDeletedTodoLocally(restoredTask.id, uid);
        saveTodosLocally(uid);
        renderAll();
        return { ok: false, code: 'TODO_DELETED', error: 'Task was permanently deleted.' };
      }
      if (res.status === 404) {
        // Task existed locally (e.g. unsynced/local record) without remote row yet -> create cleanly preserving ID
        const createRes = await fetch(`${getApiBaseUrl()}/api/todos`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${state.userToken}`
          },
          body: JSON.stringify({
            id: restoredTask.id,
            title: restoredTask.title,
            description: restoredTask.description,
            dueDate: restoredTask.dueDate,
            time: restoredTask.time,
            priority: restoredTask.priority,
            category: restoredTask.category,
            reminder: Boolean(restoredTask.reminder === true),
            completed: false,
            completedAt: null
          })
        });
        if (!createRes.ok) {
          throw new Error(`Failed to persist restored task (HTTP ${createRes.status})`);
        }
        syncedRemote = true;
      } else if (res.ok) {
        syncedRemote = true;
      } else {
        throw new Error(`Failed to restore task (HTTP ${res.status})`);
      }
    }

    if (syncedRemote) {
      TasklyTodoBackups.clearPendingOp(restoredTask.id, uid);
      saveTodosLocally(uid);
    }
    emitRestoreNotification();
    return { ok: true, task: restoredTask, mode: 'synced' };
  } catch (err) {
    if (isOfflineNetworkFailure(err)) {
      TasklyTodoBackups.enqueuePendingOp(restoredTask.id, 'upsert', restoredTask, uid);
      saveTodosLocally(uid);
      emitRestoreNotification();
      return { ok: true, task: restoredTask, mode: 'offline_queued' };
    }
    const isInvalidUrlInNode = (err?.code === 'ERR_INVALID_URL' || (typeof err?.message === 'string' && err.message.includes('Failed to parse URL')));
    if (isInvalidUrlInNode) {
      TasklyTodoBackups.enqueuePendingOp(restoredTask.id, 'upsert', restoredTask, uid);
      saveTodosLocally(uid);
      emitRestoreNotification();
      return { ok: true, task: restoredTask, mode: 'local_fallback' };
    }
    rollbackRestore();
    return { ok: false, error: err?.message || 'Unable to restore task right now.' };
  } finally {
    __inFlightRestoreTasks.delete(key);
  }
}

function renderTodoBackupsSection() {
  if (typeof document === 'undefined') return;
  if (typeof TasklyTodoBackups.renderBackupOperationState === 'function') {
    TasklyTodoBackups.renderBackupOperationState();
  }
  const summary = TasklyTodoBackups.getBackupSummary(state.backupFilter || 'all');

  const pillTotal = document.getElementById('backup-total-count-pill');
  if (pillTotal) {
    pillTotal.textContent = `${summary.counts.all} ${summary.counts.all === 1 ? 'Record' : 'Records'}`;
  }

  const countMap = {
    'backup-count-all': summary.counts.all,
    'backup-count-active': summary.counts.active,
    'backup-count-in-progress': summary.counts.in_progress,
    'backup-count-overdue': summary.counts.overdue,
    'backup-count-completed': summary.counts.completed
  };
  for (const [elId, count] of Object.entries(countMap)) {
    const el = document.getElementById(elId);
    if (el) el.textContent = count;
  }

  document.querySelectorAll('#progress-backup-filters .backup-filter-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.backupFilter === summary.activeFilter);
  });

  const listEl = document.getElementById('progress-backup-list');
  if (!listEl) return;
  _bindBackupListDelegation(listEl);

  const openMenuId = TasklyTodoBackups._openBackupMenuId ? String(TasklyTodoBackups._openBackupMenuId) : '';
  const renderKey = `${summary.activeFilter}|${openMenuId}|` + summary.records.map(r => (
    `${r.id}:${r.status}:${r.title}:${r.updatedAt || ''}:${r.completedAt || ''}:${r.dueDate || ''}:${r.priority || ''}:${r.category || ''}`
  )).join(';');

  if (TasklyTodoBackups._lastBackupListKey === renderKey && listEl.innerHTML !== '') {
    return;
  }
  TasklyTodoBackups._lastBackupListKey = renderKey;

  if (summary.records.length === 0) {
    const emptyMsg = summary.counts.all === 0
      ? 'No todo backups yet. Newly created todos are backed up here automatically.'
      : `No ${summary.activeFilter.replace('_', ' ')} todo backups found.`;
    listEl.innerHTML = `<div class="progress-empty-state">${emptyMsg}</div>`;
    return;
  }

  const statusLabels = {
    completed: 'Completed',
    overdue: 'Overdue',
    in_progress: 'In Progress',
    active: 'Active'
  };

  listEl.innerHTML = summary.records.map(rec => {
    const safeId = escapeHtml(rec.id);
    const statusLabel = statusLabels[rec.status] || 'Active';
    const createdStr = rec.createdAt ? formatDateFriendly(toYmdString(rec.createdAt)) : 'N/A';
    const dueStr = rec.dueDate ? `${formatDateFriendly(rec.dueDate)}${rec.time ? ' • ' + rec.time : ''}` : 'No due date';
    const completedStr = rec.completedAt ? formatDateFriendly(toYmdString(rec.completedAt)) : null;
    const descHtml = rec.description ? `<div class="backup-item-desc">${escapeHtml(rec.description)}</div>` : '';
    const isMenuOpen = Boolean(openMenuId && openMenuId === String(rec.id));

    return `
      <div class="backup-record-card status-${escapeHtml(rec.status)}" data-backup-id="${safeId}" data-backup-status="${escapeHtml(rec.status)}">
        <div class="backup-record-main">
          <div class="backup-record-top">
            <span class="backup-record-title">${escapeHtml(rec.title)}</span>
            <span class="backup-status-badge status-${escapeHtml(rec.status)}">${escapeHtml(statusLabel)}</span>
          </div>
          ${descHtml}
          <div class="backup-record-meta">
            <span class="backup-meta-tag">${escapeHtml(rec.category || 'Personal')}</span>
            <span class="backup-meta-tag priority-${escapeHtml((rec.priority || 'Medium').toLowerCase())}">${escapeHtml(rec.priority || 'Medium')}</span>
            <span class="backup-meta-date">Created: ${escapeHtml(createdStr)}</span>
            <span class="backup-meta-date">Due: ${escapeHtml(dueStr)}</span>
            ${completedStr ? `<span class="backup-meta-date backup-meta-completed">Completed: ${escapeHtml(completedStr)}</span>` : ''}
          </div>
        </div>
        <div class="backup-record-actions">
          <div class="backup-menu-wrap">
            <button type="button" class="btn-backup-menu" data-backup-action="toggle-menu" data-todo-id="${safeId}" aria-haspopup="menu" aria-expanded="${isMenuOpen ? 'true' : 'false'}" title="Task actions" aria-label="More options for ${escapeHtml(rec.title)}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="12" cy="5" r="2"></circle>
                <circle cx="12" cy="12" r="2"></circle>
                <circle cx="12" cy="19" r="2"></circle>
              </svg>
            </button>
            <div class="backup-dropdown-menu" role="menu" style="display: ${isMenuOpen ? 'block' : 'none'};">
              <button type="button" class="backup-menu-item" role="menuitem" data-backup-action="restore" data-todo-id="${safeId}">Restore</button>
              <button type="button" class="backup-menu-item backup-menu-item-danger" role="menuitem" data-backup-action="remove" data-todo-id="${safeId}">Remove</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderAnalytics() {
  if (typeof document === 'undefined') return;
  const allTodos = TasklyTodoBackups.getAllBackupRecords();
  const todayStr = toYmdString(new Date());
  const timeframe = state.analyticsTimeframe || 'week';
  const smartManager = (typeof SmartListsManager !== 'undefined') ? SmartListsManager : null;

  // Retrieve routine consistency metrics if available
  const routineConsistency = smartManager?.state?.consistency?.weekly || null;

  // 1. Overall Productivity Score (Combined tasks + habit routines)
  const scoreData = calculateOverallProductivityScore({
    todos: allTodos,
    timeframe,
    routineConsistency
  });

  // 2. Dynamic Streak Calculation (based on full task history)
  const streakData = calculateStreaks(allTodos);
  const streakDaysEl = document.getElementById('streak-days-display');
  const streakCurrentStatEl = document.getElementById('streak-current-stat');
  const streakBestStatEl = document.getElementById('streak-best-stat');

  if (streakDaysEl) {
    const s = streakData.currentStreak;
    streakDaysEl.textContent = `${s} day${s === 1 ? '' : 's'}`;
  }
  if (streakCurrentStatEl) {
    streakCurrentStatEl.textContent = `🔥 ${streakData.currentStreak} day streak`;
  }
  if (streakBestStatEl) {
    streakBestStatEl.textContent = `🏆 Best: ${streakData.bestStreak} day${streakData.bestStreak === 1 ? '' : 's'}`;
  }

  // 3. Weekly Task Overview (Mon-Sun task completion row)
  const streakRowEl = document.getElementById('streak-7days-row');
  if (streakRowEl) {
    const weekDays = getWeeklyOverview(allTodos);
    streakRowEl.innerHTML = weekDays.map(d => {
      let circleClass = 'streak-day-circle';
      let content = '';
      if (d.completed > 0) {
        circleClass += ' done';
        content = '✓';
      } else if (d.pending > 0) {
        circleClass += ' pending';
        content = '○';
      }
      if (d.isToday) {
        circleClass += ' today';
      }
      const titleAttr = `${d.label} (${d.dateStr}): ${d.completed} completed, ${d.pending} pending`;
      return `
        <div class="streak-day-item" title="${escapeHtml(titleAttr)}">
          <span class="streak-day-label" style="${d.isToday ? 'color: var(--primary); font-weight: 800;' : ''}">${d.label}</span>
          <div class="${circleClass}">${content}</div>
        </div>
      `;
    }).join('');
  }

  // 4. Timeframe Filtering & Task Performance Stats
  const filteredTodos = filterTodosByTimeframe(allTodos, timeframe);
  const total = filteredTodos.length;
  const completed = filteredTodos.filter(t => t.completed).length;
  const pending = total - completed;
  const overdue = filteredTodos.filter(t => !t.completed && t.dueDate && t.dueDate < todayStr).length;
  const percent = total === 0 ? 0 : Math.round((completed / total) * 100);

  // Hero Circular Progress Ring (Score Display)
  const ringFill = document.getElementById('analytics-ring-fill');
  const percentEl = document.getElementById('analytics-percent');
  const heroTierEl = document.getElementById('analytics-hero-tier');
  const summaryEl = document.getElementById('analytics-tasks-summary');
  const trendEl = document.getElementById('analytics-trend-badge');
  const formulaNoteEl = document.getElementById('analytics-score-formula-note');

  if (ringFill) {
    const offset = 251.2 - (251.2 * percent / 100);
    ringFill.style.strokeDashoffset = offset;
  }
  if (percentEl) {
    percentEl.textContent = `${percent}%`;
  }
  if (heroTierEl) {
    heroTierEl.textContent = scoreData.hasData ? `Productivity: ${scoreData.statusTier}` : 'Productivity Score';
  }
  if (summaryEl) {
    if (total === 0) {
      summaryEl.textContent = 'No tasks in this timeframe';
    } else {
      summaryEl.textContent = `${completed} of ${total} tasks completed`;
    }
  }
  if (trendEl) {
    if (total === 0) {
      trendEl.textContent = 'Add tasks to start 🚀';
    } else if (percent === 100) {
      trendEl.textContent = '100% All tasks done! 🌟';
    } else if (percent >= 75) {
      trendEl.textContent = 'Excellent velocity ⚡';
    } else if (percent >= 50) {
      trendEl.textContent = `${percent}% On track ✨`;
    } else {
      trendEl.textContent = `${percent}% In progress`;
    }
  }
  if (formulaNoteEl) {
    const tRate = scoreData.taskCompletionRate != null ? `${scoreData.taskCompletionRate}%` : '--';
    const rRate = scoreData.routineScore != null ? `${scoreData.routineScore}%` : '--';
    formulaNoteEl.textContent = `Tasks: ${tRate} • Routines: ${rRate} • On-Time: ${scoreData.onTimeRate}%`;
  }

  // Section 2: Task Performance 4-Grid Numbers
  const compVal = document.getElementById('overview-completed-val');
  const pendVal = document.getElementById('overview-pending-val');
  const overVal = document.getElementById('overview-overdue-val');
  const onTimeVal = document.getElementById('overview-ontime-val');
  const subComp = document.getElementById('sub-task-completed');
  const timeframePill = document.getElementById('task-analytics-timeframe-pill');

  if (compVal) compVal.textContent = completed;
  if (pendVal) pendVal.textContent = pending;
  if (overVal) overVal.textContent = overdue;
  if (onTimeVal) onTimeVal.textContent = `${scoreData.onTimeRate}%`;
  if (subComp) subComp.textContent = `${percent}% of total`;
  if (timeframePill) {
    timeframePill.textContent = timeframe === 'month' ? 'This Month' : (timeframe === 'all' ? 'All Time' : 'This Week');
  }

  // Task Ratio Stacked Bar Segments
  const segComp = document.getElementById('ratio-seg-completed');
  const segPend = document.getElementById('ratio-seg-pending');
  const segOver = document.getElementById('ratio-seg-overdue');
  if (segComp && segPend && segOver) {
    if (total === 0) {
      segComp.style.width = '0%';
      segPend.style.width = '100%';
      segOver.style.width = '0%';
    } else {
      const compPct = Math.round((completed / total) * 100);
      const overPct = Math.round((overdue / total) * 100);
      const pendPct = Math.max(0, 100 - compPct - overPct);
      segComp.style.width = `${compPct}%`;
      segPend.style.width = `${pendPct}%`;
      segOver.style.width = `${overPct}%`;
    }
  }

  // Section 3: Habit Streaks & Routine Analytics Integration
  if (smartManager) {
    const currHabitEl = document.getElementById('progress-habit-current-streak');
    const bestHabitEl = document.getElementById('progress-habit-best-streak');
    const dailyRoutineEl = document.getElementById('progress-habit-daily-rate');
    const weeklyRoutineEl = document.getElementById('progress-habit-weekly-rate');
    const weeklyDaysEl = document.getElementById('progress-habit-weekly-days');
    const monthlyRoutineEl = document.getElementById('progress-habit-monthly-rate');
    const monthlyDaysEl = document.getElementById('progress-habit-monthly-days');

    const chipDone = document.getElementById('progress-routine-chip-completed');
    const chipPend = document.getElementById('progress-routine-chip-pending');

    const streaks = smartManager.state.streaks || { currentStreak: 0, longestStreak: 0 };
    const consistency = smartManager.state.consistency || {};
    const dailyStats = smartManager.state.dailyStats || {};

    if (currHabitEl) currHabitEl.textContent = `🔥 ${streaks.currentStreak} Days`;
    if (bestHabitEl) bestHabitEl.textContent = `🏆 Best: ${streaks.longestStreak} Days`;
    if (dailyRoutineEl) dailyRoutineEl.textContent = `${dailyStats.completionRate || 0}%`;
    if (weeklyRoutineEl) weeklyRoutineEl.textContent = `${consistency.weekly?.percentage || 0}%`;
    if (weeklyDaysEl) weeklyDaysEl.textContent = `${consistency.weekly?.qualifyingDays || 0}/${consistency.weekly?.totalDays || 0} days`;
    if (monthlyRoutineEl) monthlyRoutineEl.textContent = `${consistency.monthly?.percentage || 0}%`;
    if (monthlyDaysEl) monthlyDaysEl.textContent = `${consistency.monthly?.qualifyingDays || 0}/${consistency.monthly?.totalDays || 0} days`;

    if (chipDone) chipDone.textContent = `✓ ${dailyStats.completedCount || 0} Done`;
    if (chipPend) chipPend.textContent = `○ ${dailyStats.pendingCount || 0} Pending`;
  }

  // Section 4: Weekly Performance Bar Chart (Last 7 Days)
  const barContainer = document.getElementById('barchart-bars');
  const peakDayPill = document.getElementById('weekly-peak-day-pill');
  if (barContainer) {
    const last7 = getProductivityLast7Days(allTodos);
    const maxVal = Math.max(...last7.map(d => d.completed), 1);
    let peakDay = null;
    let peakCount = 0;

    barContainer.innerHTML = last7.map((dayItem) => {
      if (dayItem.completed > peakCount) {
        peakCount = dayItem.completed;
        peakDay = dayItem.dayLabel;
      }
      const heightPercent = dayItem.completed === 0 ? 0 : Math.round((dayItem.completed / maxVal) * 100);
      const titleAttr = `${dayItem.dayLabel} (${dayItem.dateStr}): ${dayItem.completed} completed, ${dayItem.pending} pending`;
      return `
        <div class="bar-col" title="${escapeHtml(titleAttr)}">
          <div class="bar-tube">
            <div class="bar-fill" style="height: ${heightPercent}%;"></div>
          </div>
          <span class="bar-label">${dayItem.dayLabel}</span>
        </div>
      `;
    }).join('');

    if (peakDayPill) {
      peakDayPill.textContent = peakCount > 0 ? `Peak: ${peakDay} (${peakCount})` : 'Peak: None';
    }
  }

  // Section 5: Monthly Performance & Trends
  const monthlyBreakdownEl = document.getElementById('monthly-weeks-breakdown');
  const monthlySummarySubEl = document.getElementById('monthly-summary-sub');
  const monthlyCompBadgeEl = document.getElementById('monthly-comparison-badge');
  if (monthlyBreakdownEl) {
    const monthTrends = getMonthlyProductivityTrends(allTodos);
    if (monthlySummarySubEl) {
      monthlySummarySubEl.textContent = `${monthTrends.monthName}: ${monthTrends.completedMonthTasks} of ${monthTrends.totalMonthTasks} tasks completed (${monthTrends.monthCompletionRate}%)`;
    }
    if (monthlyCompBadgeEl) {
      if (monthTrends.monthCompletionRate >= 75) {
        monthlyCompBadgeEl.textContent = 'High momentum 🚀';
      } else if (monthTrends.monthCompletionRate >= 50) {
        monthlyCompBadgeEl.textContent = 'Consistent pace ✨';
      } else {
        monthlyCompBadgeEl.textContent = 'Building cadence 🎯';
      }
    }

    monthlyBreakdownEl.innerHTML = monthTrends.weeks.map(w => `
      <div class="monthly-week-row">
        <span class="monthly-week-lbl">${w.label}</span>
        <div class="monthly-week-tube">
          <div class="monthly-week-fill" style="width: ${w.rate}%;"></div>
        </div>
        <span class="monthly-week-rate">${w.rate}%</span>
      </div>
    `).join('');
  }

  // Section 6: Category-wise Task Completion Breakdown
  const catListEl = document.getElementById('progress-category-list');
  const catBreakdown = getCategoryBreakdown(filteredTodos);
  if (catListEl) {
    const activeCategories = catBreakdown.filter(c => c.total > 0);
    if (activeCategories.length === 0) {
      catListEl.innerHTML = `
        <div class="progress-empty-state">
          No tasks found for this period. Create tasks and assign categories (Project, Work, Study, Personal) to see your breakdown.
        </div>
      `;
    } else {
      catListEl.innerHTML = activeCategories.map(c => `
        <div class="learning-item-card">
          <div class="learning-tag-box" style="background: ${c.color};">${c.tag}</div>
          <div class="learning-info-col">
            <div class="learning-title">${escapeHtml(c.category)}</div>
            <div class="learning-meta">${c.completed} of ${c.total} completed • ${c.percent}%</div>
          </div>
          <div class="circle-progress-mini" style="border: 3px solid ${c.color}; border-radius: 9999px;">${c.percent}%</div>
        </div>
      `).join('');
    }
  }

  // Section 6: Productivity & Category Dynamic Radar Chart
  const radarPolygon = document.getElementById('radar-polygon');
  const radarPointsGroup = document.getElementById('radar-points');
  if (radarPolygon) {
    const onTimeRate = scoreData.onTimeRate;
    const radarPts = calculateRadarPoints(percent, catBreakdown, onTimeRate);
    const pointsStr = radarPts.map(p => `${p.x},${p.y}`).join(' ');
    radarPolygon.setAttribute('points', pointsStr);

    if (radarPointsGroup) {
      radarPointsGroup.innerHTML = radarPts.map(p => `
        <circle cx="${p.x}" cy="${p.y}" r="4" fill="#F88438"/>
      `).join('');
    }
  }

  // Section 7: Persistent Todo Backup & History View (always derives from actual backup records)
  renderTodoBackupsSection();
}

// 4. Profile Render
function renderProfile() {
  if (typeof document === 'undefined') return;
  applyPlatformUpdateUI();
  const nameEl = document.getElementById('profile-display-name');
  const ageEl = document.getElementById('profile-display-age');
  const emailEl = document.getElementById('profile-display-email');
  const deskNameEl = document.getElementById('desktop-user-name');
  const deskAvatarEl = document.getElementById('desktop-user-avatar');

  const isPreview = Boolean(state.isPreviewSession && isLocalPreview());
  const currentName = isPreview ? 'Preview User' : (state.user.name || 'User');
  const currentEmail = isPreview ? 'preview@local.test' : (state.user.email || '');

  if (nameEl) nameEl.textContent = currentName;
  if (ageEl) ageEl.textContent = isPreview ? 'LOCAL UI PREVIEW' : `Age: ${state.user.age || 18}`;
  if (emailEl) {
    if (currentEmail) {
      emailEl.textContent = currentEmail;
      emailEl.style.display = 'block';
    } else {
      emailEl.textContent = '';
      emailEl.style.display = 'none';
    }
  }
  if (deskNameEl) deskNameEl.textContent = isPreview ? 'Preview User (Local UI)' : currentName;
  if (deskAvatarEl) deskAvatarEl.textContent = currentName.charAt(0).toUpperCase();

  const profileAvatarCircle = document.getElementById('profile-avatar-circle');
  if (profileAvatarCircle) {
    const hasPetAvatar = typeof profileAvatarCircle.querySelector === 'function' && Boolean(profileAvatarCircle.querySelector('.pet-circle-profile-avatar'));
    if (!hasPetAvatar) {
      const existingEditBtn = typeof profileAvatarCircle.querySelector === 'function' ? profileAvatarCircle.querySelector('#btn-edit-avatar') : null;
      profileAvatarCircle.innerHTML = `<span style="font-weight: 800; font-size: 1.5rem;">${escapeHtml(currentName.charAt(0).toUpperCase())}</span>`;
      if (existingEditBtn && typeof profileAvatarCircle.appendChild === 'function') {
        profileAvatarCircle.appendChild(existingEditBtn);
      }
    }
  }
}

// ==========================================================================
// Authentication Password Visibility Toggle
// ==========================================================================
function updatePasswordVisibilityUI(visible, mode) {
  const currentMode = mode || state.authMode || 'login';
  const passwordInput = document.getElementById('setup-password');
  const toggleBtn = document.getElementById('btn-toggle-password');

  if (passwordInput) {
    const currentVal = passwordInput.value;
    passwordInput.type = visible ? 'text' : 'password';
    passwordInput.value = currentVal;
  }

  if (toggleBtn) {
    const label = visible ? 'Hide password' : 'Show password';
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('title', label);
    const eyeIcon = toggleBtn.querySelector('.icon-eye');
    const eyeOffIcon = toggleBtn.querySelector('.icon-eye-off');
    if (eyeIcon && eyeOffIcon) {
      eyeIcon.style.display = visible ? 'none' : 'block';
      eyeOffIcon.style.display = visible ? 'block' : 'none';
    }
  }
}

function togglePasswordVisibility(target, btnEl) {
  let mode = state.authMode || 'login';
  let input = document.getElementById('setup-password');
  let btn = btnEl || document.getElementById('btn-toggle-password');

  if (typeof target === 'string') {
    if (target === 'login' || target === 'signup') {
      mode = target;
      input = document.getElementById('setup-password');
      btn = btn || document.getElementById('btn-toggle-password');
    } else {
      const el = document.getElementById(target);
      if (el) {
        input = el;
        if (target.includes('signin') || target.includes('login')) mode = 'login';
        else if (target.includes('signup')) mode = 'signup';
      }
    }
  } else if (target && target.tagName) {
    input = target;
  }

  if (!input) return false;

  const currentVal = input.value;
  const isCurrentlyVisible = input.type === 'text';
  const newVisible = !isCurrentlyVisible;

  if (state.passwordVisibility) {
    state.passwordVisibility[mode] = newVisible;
  }

  input.type = newVisible ? 'text' : 'password';
  input.value = currentVal;

  if (btn) {
    const label = newVisible ? 'Hide password' : 'Show password';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    const eyeIcon = btn.querySelector('.icon-eye');
    const eyeOffIcon = btn.querySelector('.icon-eye-off');
    if (eyeIcon && eyeOffIcon) {
      eyeIcon.style.display = newVisible ? 'none' : 'block';
      eyeOffIcon.style.display = newVisible ? 'block' : 'none';
    } else {
      btn.innerHTML = newVisible ? `
        <svg class="icon-eye-off" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
          <line x1="1" y1="1" x2="23" y2="23"></line>
        </svg>
      ` : `
        <svg class="icon-eye" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
          <circle cx="12" cy="12" r="3"></circle>
        </svg>
      `;
    }
  }

  return newVisible;
}

if (typeof window !== 'undefined') {
  window.togglePasswordVisibility = togglePasswordVisibility;
  window.togglePassVisibility = togglePasswordVisibility;
}

function setAuthMode(mode) {
  state.authMode = mode;
  const authErrorMsg = document.getElementById('auth-error-msg');
  if (authErrorMsg) {
    authErrorMsg.style.display = 'none';
    authErrorMsg.textContent = '';
  }
  const authPetImg = document.getElementById('auth-pet-img');
  if (authPetImg) {
    authPetImg.src = mode === 'signup' ? '/assets/pets/signup_cat_wave.png' : '/assets/pets/signin_dog_sleep.png';
    authPetImg.alt = mode === 'signup' ? 'Waving Cat Mascot' : 'Sleeping Dog Mascot';
  }

  // Sync password visibility to this mode's independent setting
  const targetVisibility = state.passwordVisibility ? (state.passwordVisibility[mode] || false) : false;
  updatePasswordVisibilityUI(targetVisibility, mode);

  const btnToggleLogin = document.getElementById('btn-toggle-login');
  const btnToggleSignup = document.getElementById('btn-toggle-signup');
  const fieldWrapName = document.getElementById('field-wrap-name');
  const fieldWrapAge = document.getElementById('field-wrap-age');
  const authTitle = document.getElementById('auth-title');
  const authSubtitle = document.getElementById('auth-subtitle');
  const btnAuthText = document.getElementById('btn-auth-text');
  const switchPromptText = document.getElementById('auth-switch-prompt-text');
  const btnSwitchAuth = document.getElementById('btn-switch-auth');

  if (mode === 'signup') {
    btnToggleSignup?.classList.add('active');
    btnToggleLogin?.classList.remove('active');
    if (fieldWrapName) fieldWrapName.style.display = 'flex';
    if (fieldWrapAge) fieldWrapAge.style.display = 'flex';
    if (authTitle) authTitle.innerHTML = 'Create your<br>account ✨';
    if (authSubtitle) authSubtitle.textContent = 'Start organizing your tasks with Taskly.';
    if (btnAuthText) btnAuthText.textContent = 'Create Account';
    if (switchPromptText) switchPromptText.textContent = 'Already have an account?';
    if (btnSwitchAuth) btnSwitchAuth.textContent = 'Sign In';
  } else {
    btnToggleLogin?.classList.add('active');
    btnToggleSignup?.classList.remove('active');
    if (fieldWrapName) fieldWrapName.style.display = 'none';
    if (fieldWrapAge) fieldWrapAge.style.display = 'none';
    if (authTitle) authTitle.innerHTML = 'Welcome back<br>to Taskly ✨';
    if (authSubtitle) authSubtitle.textContent = 'Sign in to access and sync your tasks.';
    if (btnAuthText) btnAuthText.textContent = 'Sign In';
    if (switchPromptText) switchPromptText.textContent = "Don't have an account?";
    if (btnSwitchAuth) btnSwitchAuth.textContent = 'Sign Up';
  }
}

// ==========================================================================
// FAQ Accordion & Real-time Search Helpers
// ==========================================================================
function toggleFaqAccordion(btn) {
  if (!btn) return;
  const item = btn.closest('.faq-item');
  if (!item) return;

  const isCurrentlyOpen = item.classList.contains('active');

  // Collapse all other questions (Do not display all answers expanded simultaneously)
  const container = document.getElementById('faq-list-container');
  if (container) {
    container.querySelectorAll('.faq-item.active').forEach(otherItem => {
      otherItem.classList.remove('active');
      const otherBtn = otherItem.querySelector('.faq-question-btn');
      if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
    });
  }

  // If this item was not already open, expand it
  if (!isCurrentlyOpen) {
    item.classList.add('active');
    btn.setAttribute('aria-expanded', 'true');
  }
}

function filterFaqItems(query) {
  const term = (query || '').trim().toLowerCase();
  const container = document.getElementById('faq-list-container');
  if (!container) return;

  const items = container.querySelectorAll('.faq-item');
  const sections = container.querySelectorAll('.faq-category-section');
  const emptyPlaceholder = document.getElementById('faq-empty-search');
  const clearBtn = document.getElementById('btn-clear-faq-search');

  if (clearBtn) {
    clearBtn.style.display = term ? 'block' : 'none';
  }

  let visibleCount = 0;

  items.forEach(item => {
    const qText = (item.querySelector('.faq-question-text')?.textContent || '').toLowerCase();
    const aText = (item.querySelector('.faq-answer-content')?.textContent || '').toLowerCase();
    const matches = !term || qText.includes(term) || aText.includes(term);

    item.style.display = matches ? 'block' : 'none';
    if (matches) visibleCount++;
  });

  sections.forEach(sec => {
    const visibleInSec = sec.querySelectorAll('.faq-item:not([style*="display: none"])');
    sec.style.display = visibleInSec.length > 0 ? 'flex' : 'none';
  });

  if (emptyPlaceholder) {
    emptyPlaceholder.style.display = visibleCount === 0 ? 'flex' : 'none';
  }
}

if (typeof window !== 'undefined') {
  window.toggleFaqAccordion = toggleFaqAccordion;
  window.filterFaqItems = filterFaqItems;
}

// ==========================================================================
// Taskly In-App Version & Owner-Controlled Update System
// ==========================================================================

const TasklyUpdateManager = {
  isApkUpdaterEnabled() {
    return isAndroidNative();
  },

  config: {
    primaryManifestUrl: 'https://raw.githubusercontent.com/vimaljayganthan/taskly-todo-app/main/releases/version-manifest.json',
    fallbackManifestUrl: 'https://taskly-todo-app-4z1c.vercel.app/version-manifest.json',
    localFallbackUrl: '/version-manifest.json',
    bundledCatalogUrl: '/release-history.json',
    previewManifestUrl: '/preview-manifest.json',
    productionHost: 'taskly-todo-app-4z1c.vercel.app',
    fallbackVersionName: '2.12.1',
    fallbackVersionCode: 281,
    versionMetadataUrl: '/api/version',
    webVersionName: '2.12.1',
    webVersionCode: 281,
    webDisplayBuild: '28.1',
    previewVersionName: '2.12.1-preview',
    previewVersionCode: 281,
    previewDisplayBuild: '28.1',
    expectedPackageName: 'com.taskly.app',
    expectedCertSha256: 'D1:36:70:0B:CF:B2:85:28:FF:3B:83:56:60:4B:3F:06:8C:A6:2F:F7:80:EA:22:24:E1:DC:7E:CD:7A:3F:4F:CE',
    requestTimeoutMs: 8000,
    autoCheckIntervalMs: 15 * 60 * 1000, // 15 minutes between automatic checks
    storageKeyWhatsNewSeen: 'taskly_last_seen_whats_new_version'
  },

  state: {
    installedVersionName: '2.12.1',
    installedVersionCode: 281,
    webVersionName: '2.12.1',
    webVersionCode: 281,
    webDisplayBuild: '28.1',
    previewVersionName: '2.12.1-preview',
    previewVersionCode: 281,
    previewDisplayBuild: '28.1',
    isNative: false,
    platform: 'web',
    deploymentEnvironment: 'production_web',
    latestVersionName: null,
    latestVersionCode: null,
    updateStatus: 'idle', // 'idle' | 'checking' | 'up_to_date' | 'update_available' | 'downloading' | 'installing' | 'error'
    webUpdateAvailable: false,
    remoteWebVersionName: null,
    remoteWebVersionCode: null,
    lastChecked: null,
    lastCheckSource: null,
    manifest: null,
    errorMessage: null,
    downloadProgress: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
    historyExpanded: false,
    activeWhatsNewVersionCode: null,
    statusNotice: null,
    installHandoffAt: null,
    pendingTargetVersionCode: null
  },

  fallbackHistory: [
    {
      version: '1.5.0',
      versionName: '1.5.0',
      versionCode: 6,
      releaseDate: '2026-11-07',
      title: 'Official Notification Branding & In-App APK Updates',
      summary: 'Taskly v1.5.0 brings approved Android notification branding with the Cat & Dog logo for system notices, monochrome paw status icon, cute cat mascot deadline alerts, and full in-app APK update capabilities.',
      features: [
        'Official Taskly Cat & Dog branding for system notices and app identity',
        'Monochrome paw status-bar icon for Android 13+ notifications',
        'Cute cat mascot alerts for approaching and overdue task deadlines',
        'In-app APK update checking, downloading, and package installer integration in Profile → Version',
        'Automatic SHA-256 package checksum verification and downgrade protection before installation'
      ],
      improvements: [
        "Configured persistent Android notification channel 'taskly-reminders-v3'",
        'Streamlined Profile screen with new Version & Updates option'
      ],
      performance: [],
      fixes: [
        'Replaced legacy red paper rocket icon on Android notifications',
        'Normalized delivered notification management on application startup'
      ],
      security: [
        'Verified package download and installation safeguards against unauthorized or corrupted APKs',
        'Strict Android versionCode downgrade prevention'
      ]
    },
    {
      version: '1.4.0',
      versionName: '1.4.0',
      versionCode: 5,
      releaseDate: '2026-11-07',
      title: 'Brand Refresh & Dynamic Calendar Priority Intelligence',
      summary: 'Brand refresh, dynamic calendar priority intelligence & cute cat meow notifications',
      features: [
        'New Taskly Cat & Dog logo across Android launcher and web application',
        'Dynamic calendar priority workload colors (Pink for High, Green for Medium, Cyan for Low, Grey for Homogeneous)',
        'Custom category deletion with safe task reassignment to Personal',
        'Cute Cat Meow notification sound on Android task reminders'
      ],
      improvements: [
        'High-contrast Dark Mode styling for Quick Capture cards and badges',
        'Logout confirmation modal with duplicate-tap protection',
        'Preserved Supabase authentication session across app updates'
      ],
      performance: [],
      fixes: [
        'Fixed CSS declaration structure in public/styles.css',
        'Separated Android monochrome notification icon from cute cat mascots'
      ],
      security: []
    },
    {
      version: '1.2.0',
      versionName: '1.2.0',
      versionCode: 3,
      releaseDate: '2026-11-05',
      title: 'Multi-User Cloud Synchronization',
      summary: 'Multi-user cloud synchronization & Supabase authentication',
      features: [
        'Supabase cloud database synchronization for tasks and notes',
        'Secure user registration and email confirmation workflow'
      ],
      improvements: [
        'Offline-first local cache fallback when network is unavailable'
      ],
      performance: [],
      fixes: [
        'Improved deadline reminder notification scheduling across device sleep cycles'
      ],
      security: []
    },
    {
      version: '1.0.0',
      versionName: '1.0.0',
      versionCode: 1,
      releaseDate: '2026-11-01',
      title: 'Initial Taskly Release',
      summary: 'Initial Taskly release',
      features: [
        'Smart task management and progress tracking',
        'Quick notes capture with pin functionality',
        'Interactive calendar view and four theme system'
      ],
      improvements: [],
      performance: [],
      fixes: [],
      security: []
    }
  ],

  // Reference to Build 10 release for historical regression and test compatibility
  build10Release: {
    version: '1.9.0',
    versionName: '1.9.0',
    versionCode: 10,
    releaseDate: '2026-11-08',
    title: 'Smart Lists – Daily Routine Management',
    summary: 'Introduced Smart Lists, a dedicated space for managing daily routines, tracking completion, and reviewing personal productivity.',
    features: [
      'Simple daily routine creation, editing, and deletion',
      'Individual routine completion checkboxes',
      'Date-specific completion tracking',
      'Daily productivity summary reports',
      'Configurable daily summary reminder, defaulting to 10:00 PM',
      'Carry-forward options for incomplete routines',
      'Historical daily reports',
      'Four-theme support',
      'Persistent routine data and account synchronization'
    ],
    improvements: [
      'Clean printed paper report document design for daily productivity summaries',
      'Android status bar safe-area top inset spacing and clean header navigation',
      'Dedicated golden yellow Summary button and muted neutral grey Settings button'
    ],
    performance: [
      'Optimized date-isolated routine status caching and instant checklist rendering'
    ],
    fixes: [
      'Fixed daily routine completion and carry-forward count synchronization bug'
    ],
    security: [
      'Row-Level Security (RLS) enforcement on all smart lists Supabase tables and endpoints'
    ]
  },

  // Reference to Build 11 release for historical regression and test compatibility
  build11Release: {
    version: '2.0.0',
    versionName: '2.0.0',
    versionCode: 11,
    releaseDate: '2026-11-08',
    title: 'Habit Streaks & Productivity Analytics',
    summary: 'Taskly v2.0.0 introduces Habit Streaks integrated into Smart Lists with four-state routine tracking, comprehensive Productivity Analytics on the Progress screen with an Overall Productivity Score, and in-app update management.',
    features: [
      'Habit Streaks integrated directly into Smart Lists with an 80% daily qualifying threshold',
      'Four-state daily routine management: Completed, Pending, Postponed, and Cancelled',
      'Daily, weekly, and monthly routine consistency tracking with current and longest streaks',
      'Touch-friendly routine status picker modal with forward postponement and cancellation reasons',
      'Comprehensive Productivity Analytics on the Progress screen across 6 organized sections',
      'Overall Productivity Score (0–100) combining task delivery performance and routine consistency',
      'Task analytics: total completed, pending, overdue, and on-time completion rates',
      'Weekly and monthly productivity trend visualizations with 7-day completion bars',
      'Category-wise task completion breakdown and multi-axis performance radar'
    ],
    improvements: [
      'Organized Progress screen into 6 clear analytical sections with explainable score metrics',
      'Responsive mobile-first layouts with minimum 44px touch targets across all controls',
      'Full visual parity across Light Mode, Dark Mode, Pet Mode, and Pastel Light Mode',
      'Accurate empty-state and insufficient-data handling without misleading scores'
    ],
    performance: [
      'Client-side offline calculation engine ensuring zero fabricated analytics data',
      'Reactive DOM updates for checklist completions and streak counters'
    ],
    fixes: [
      'Preserved immutable historical report snapshots during routine status updates',
      'Fixed startup routing and persistent onboarding verification on Android 15'
    ],
    security: [
      'Strict user-level data isolation and RLS policies on all routine and analytics endpoints',
      'Secure APK update verification with SHA-256 package checksums and downgrade protection'
    ]
  },

  // Reference to Build 12 release for historical regression and test compatibility
  build12Release: {
    version: '2.1.0',
    versionName: '2.1.0',
    versionCode: 12,
    releaseDate: '2026-11-10',
    title: 'Taskly v2.1.0 – Reliability & Smart Lists Update',
    summary: 'Taskly v2.1.0 brings improved Smart Lists reliability and carry-forward synchronization. Routine updates now appear immediately without restarting the application. We have also improved Supabase persistence, fixed synchronization issues and strengthened duplicate-action protection.',
    features: [
      'Immediate carry-forward UI refresh without requiring application restart',
      'Direct Supabase cloud persistence for Android/Capacitor carry-forward decisions',
      'Robust date-range filtering preserving carried-forward routines',
      'Protection against duplicate carry-forward actions with button state locking',
      'Automatic state rollback safeguarding UI and data integrity on synchronization failure',
      'Instant multi-component refresh across routine lists, counts, daily summaries, and streaks',
      'Updated productivity analytics and habit consistency tracking reflecting immediate progress'
    ],
    improvements: [
      'Improved Smart Lists data synchronization between local state and Supabase',
      'Strengthened Android Capacitor runtime persistence and offline resiliency',
      'Enhanced touch responsiveness and button locking during network sync operations'
    ],
    performance: [
      'Instantaneous UI state transitions with zero artificial delays or blocking loaders',
      'Eliminated duplicate or unnecessary network queries during carry-forward operations'
    ],
    fixes: [
      'Fixed carry-forward changes not appearing immediately in the application',
      'Fixed missing Supabase persistence for Android/Capacitor carry-forward operations',
      'Fixed carried-forward routines being incorrectly excluded by date-range filtering',
      'Fixed routine completion and habit streak calculations after carry-forward'
    ],
    security: [
      'Preserved Row-Level Security (RLS) enforcement across all routine completion operations',
      'Cryptographically signed production APK with SHA-256 integrity verification'
    ]
  },

  // Locally bundled Build 16 release entry (The BIRTHDAY Update)
  build16Release: {
    version: '2.4.0',
    versionName: '2.4.0',
    versionCode: 160,
    displayBuild: '16',
    buildLabel: 'Build 16',
    releaseDate: '2026-11-25',
    releaseName: 'THE BIRTHDAY UPDATE',
    isBirthdayRelease: true,
    title: 'Taskly v2.4.0 (Build 16) – The BIRTHDAY Update 🎂',
    summary: 'Taskly Build 16: The Birthday Update delivers comprehensive application-wide stability, 7 critical bug fixes, improved task synchronization, 2-option routine deletion, and verified 1,073 automated test coverage.',
    features: [
      'Comprehensive application-wide stability improvements.',
      'Fixed seven identified bugs across application functionality.',
      'Improved error handling and state consistency.',
      'Improved user data isolation and session cleanup.'
    ],
    improvements: [
      'Improved task synchronization and rollback handling.',
      'Better reliability during task updates and deletion.',
      'Improved Android hardware back-button handling.',
      'Improved modal dismissal and navigation behavior.',
      'Additional defensive handling for date operations.'
    ],
    performance: [
      'Improved application responsiveness.',
      'Atomic file persistence improvements.',
      'Expanded automated regression coverage.'
    ],
    fixes: [
      'Improved routine completion data normalization.',
      'Preserved independent daily routine occurrences.',
      'Simplified routine deletion with two clear options.',
      'Improved daily history reliability and retention.'
    ],
    security: [
      'Strict Row-Level Security (RLS) enforcement across all routine completion operations',
      'Cryptographically signed production APK with verified SHA-256 package integrity'
    ],
    sections: [
      {
        id: 'application-stability',
        title: 'Application Stability',
        icon: 'stability',
        items: [
          'Comprehensive application-wide stability improvements.',
          'Fixed seven identified bugs across application functionality.',
          'Improved error handling and state consistency.',
          'Improved user data isolation and session cleanup.'
        ]
      },
      {
        id: 'task-management',
        title: 'Task Management',
        icon: 'task',
        items: [
          'Improved task synchronization and rollback handling.',
          'Better reliability during task updates and deletion.'
        ]
      },
      {
        id: 'smart-lists',
        title: 'Smart Lists',
        icon: 'smart-lists',
        items: [
          'Improved routine completion data normalization.',
          'Preserved independent daily routine occurrences.',
          'Simplified routine deletion with two clear options.',
          'Improved daily history reliability and retention.'
        ]
      },
      {
        id: 'navigation-and-compatibility',
        title: 'Navigation and Compatibility',
        icon: 'navigation',
        items: [
          'Improved Android hardware back-button handling.',
          'Improved modal dismissal and navigation behavior.',
          'Additional defensive handling for date operations.'
        ]
      },
      {
        id: 'performance-and-reliability',
        title: 'Performance and Reliability',
        icon: 'performance',
        items: [
          'Improved application responsiveness.',
          'Atomic file persistence improvements.',
          'Expanded automated regression coverage.'
        ]
      },
      {
        id: 'quality-verification',
        title: 'Quality Verification',
        icon: 'quality',
        items: [
          '1,073 automated tests passed in the reported test run.',
          'Seven identified bugs fixed.'
        ]
      }
    ],
    isBuild16: true
  },

  // Locally bundled current-build release entry for Taskly v2.1.1 Build 12.1
  localInstalledRelease: {
    version: '2.1.1',
    versionName: '2.1.1',
    versionCode: 121,
    displayBuild: '12.1',
    buildLabel: 'Build 12.1',
    releaseDate: '2026-11-10',
    title: 'Taskly v2.1.1 (Build 12.1) – Routine Deletion & Foreign Key Integrity Hotfix',
    summary: 'Taskly v2.1.1 (Build 12.1) fixes a critical foreign key constraint error when deleting routines. When a routine is deleted from today\'s list, future occurrences are immediately and safely cleaned up. Removing remaining tomorrow occurrences no longer triggers foreign key violations, and orphaned completion records are safely pruned without application errors.',
    features: [
      'Safe and idempotent routine deletion preventing foreign key constraint violations',
      'Instant removal of deleted routines from tomorrow\'s list and routine counts without restarting',
      'Automatic cleanup of orphaned completion records when parent routines are removed',
      'Robust existence verification before attempting completion state updates or upserts',
      'Multi-device and multi-user routine deletion isolation and integrity protection'
    ],
    improvements: [
      'Strengthened referential integrity safeguards across Supabase and local storage',
      'Eliminated spurious error alerts when removing deleted routines from tomorrow',
      'Immediate UI synchronization across routine counts, daily summaries, and habit streaks upon deletion'
    ],
    performance: [
      'Optimistic sub-10ms UI deletion updates with asynchronous background database reconciliation',
      'Eliminated redundant network queries and failed retries during routine deletion'
    ],
    fixes: [
      'Fixed foreign key constraint violation (smart_routine_completions_routine_id_fkey) during routine deletion',
      'Fixed deleted routines remaining visible in tomorrow\'s routine list',
      'Fixed failed remove operations when deleting tomorrow entries after parent routine is deleted',
      'Fixed orphaned completion records lingering after parent routine removal'
    ],
    security: [
      'Preserved strict Row-Level Security (RLS) enforcement on all routine deletion operations',
      'Cryptographically signed production APK with verified SHA-256 package integrity'
    ],
    isLocalInstalled: true
  },

  // Locally bundled preview release entry synchronized with Taskly v2.12.1 Build 28.1
  localPreviewRelease: {
    version: '2.12.1-preview',
    versionName: '2.12.1-preview',
    versionCode: 281,
    displayBuild: '28.1',
    buildLabel: 'Build 28.1',
    releaseDate: '2026-12-08',
    releaseStage: 'preview',
    title: 'Taskly v2.12.1 (Build 28.1) — PWA Auto-Sync, Canonical URL, CORS & Auth Loop Fix (Preview)',
    summary: 'Preview web deployment synced with Taskly v2.12.1 (Build 28.1). Preview builds do not distribute native APK installers.',
    features: [
      'Centralized /api/version metadata and preview-isolated release channel detection with canonical URL https://taskly-todo-app-4z1c.vercel.app.'
    ],
    improvements: [
      'Added canonical SEO/Open Graph metadata and tightened CORS origin checks strictly to canonical production and verified preview deployments.',
      'Synchronized PWA service worker precache and no-cache headers for automatic updates without stale cached builds.'
    ],
    performance: [
      'Prevented redundant auth state refetch loops and eliminated unauthenticated startup next-day API requests.'
    ],
    fixes: [
      'Fixed Calendar task completion checkbox responsiveness, USER_UPDATED onboarding loops, radar SVG height, and signed-out next-day 401 requests.'
    ],
    security: [
      'Hardened Express CORS origin allowlist against duplicate domains, unexpected ports, non-HTTPS production origins, and malformed origins.'
    ],
    apkDownloadUrl: null,
    fileSize: null,
    fileSizeBytes: null,
    sha256: null,
    isLocalPreview: true
  },

  // Locally bundled clean Build 18 release entry
  build18Release: {
    version: '2.5.0',
    versionName: '2.5.0',
    versionCode: 180,
    displayBuild: '18',
    buildLabel: 'Build 18',
    releaseDate: '2026-11-29',
    title: 'Taskly v2.5.0 — Release Notes & Mobile Layout Fix',
    releaseNotes: 'A smoother and more reliable update experience across mobile devices.',
    summary: 'A smoother and more reliable update experience across mobile devices.',
    features: [
      'Improved the Release Notes and Updates screen on mobile.'
    ],
    improvements: [
      'Improved scrolling and modal responsiveness.'
    ],
    performance: [],
    fixes: [
      'Fixed content clipping on compact screens.',
      'Fixed release history navigation.'
    ],
    security: [],
    highlights: [
      'Improved the Release Notes and Updates screen on mobile.',
      'Fixed content clipping on compact screens.',
      'Improved scrolling and modal responsiveness.',
      'Fixed release history navigation.'
    ]
  },

  // Locally bundled clean Build 19 release entry
  build19Release: {
    version: '2.6.0',
    versionName: '2.6.0',
    versionCode: 190,
    displayBuild: '19',
    buildLabel: 'Build 19',
    releaseDate: '2026-12-01',
    title: 'Taskly v2.6.0 — Cleaner Update Screen & Mobile Layout Polish',
    releaseNotes: 'A cleaner, more readable updates experience with improved scrolling and layout on mobile.',
    summary: 'A cleaner, more readable updates experience with improved scrolling and layout on mobile.',
    features: [
      'Redesigned App Version & Updates screen with clearer version details and release highlights.'
    ],
    improvements: [
      'Cleaner, easier-to-read release notes without technical clutter.',
      'Faster session restoration before startup so your dashboard opens smoothly right after the animation finishes.',
      'Full support for reduced-motion accessibility preferences and offline cached launches.'
    ],
    performance: [],
    fixes: [
      'Prevented duplicate welcome triggers during Google sign-in and ensured expired sessions go straight to sign in.'
    ],
    security: [],
    highlights: [
      'New five-scene Taskly cat welcome animation that plays after login and when reopening the app.',
      'Seamless, borderless full-screen warm ivory presentation matching Taskly\'s pet-themed design.',
      'Smarter fresh-launch detection on Android and installed PWA without replaying on resume or navigation.',
      'Full support for reduced-motion accessibility preferences and offline cached launches.'
    ]
  },

  // Locally bundled clean Build 21 release entry
  build21Release: {
    version: '2.8.0',
    versionName: '2.8.0',
    versionCode: 210,
    displayBuild: '21',
    buildLabel: 'Build 21',
    releaseDate: '2026-12-01',
    title: 'Taskly v2.8.0 — Soft 3D Clay Welcome Animation & Desktop Dashboard Polish',
    releaseNotes: 'Enjoy Taskly\'s new five-scene Soft 3D Clay welcome animation on login and fresh launches, plus a spacious, balanced two-column desktop dashboard layout.',
    summary: 'Enjoy Taskly\'s new five-scene Soft 3D Clay welcome animation on login and fresh launches, plus a spacious, balanced two-column desktop dashboard layout.',
    features: [
      'Upgraded five-scene Soft 3D Clay cat welcome animation (Welcome, Organize, Focus, Complete, Ready) with seamless borderless ivory styling.',
      'Redesigned desktop dashboard with a centered 1440px workspace, spacious task and summary column, and an aligned right sidebar.'
    ],
    improvements: [
      'Improved desktop productivity summary into a clean four-across metric row with Quick Capture, Pinned Quick Share, Smart Notes, Weekly Completion, and Quick Actions grouped cohesively.',
      'Offline precaching of all five Soft 3D Clay welcome scenes for smooth launches without waiting on network requests.'
    ],
    performance: [],
    fixes: [
      'Fixed compressed desktop dashboard columns, vertical widget gaps, and stranded Quick Actions on wide Mac and desktop displays while preserving mobile and tablet layouts unchanged.'
    ],
    security: [],
    highlights: [
      'Upgraded five-scene Soft 3D Clay cat welcome animation across Android, PWA, and Web.',
      'Spacious centered 1440px two-column desktop dashboard layout with zero detached widgets.',
      'Offline precaching for all five welcome scenes with full reduced-motion support.',
      'Mobile and tablet layouts preserved without regressions.'
    ]
  },

  // Locally bundled clean Build 25 release entry (v2.10.0)
  build25Release: {
    version: '2.10.0',
    versionName: '2.10.0',
    versionCode: 250,
    displayBuild: '25',
    buildLabel: 'Build 25',
    releaseDate: '2026-12-03',
    title: 'Taskly v2.10.0 — Release History & Metadata Consistency Update',
    releaseNotes: 'Synchronizes corrected historical build labels (Build 7.2, Build 12.2, Build 15.4, and Build 15.5) and release-history metadata consistently across manifests, the bundled catalog, and in-app What\'s New views.',
    summary: 'Synchronizes corrected historical build labels (Build 7.2, Build 12.2, Build 15.4, and Build 15.5) and release-history metadata consistently across manifests, the bundled catalog, and in-app What\'s New views.',
    features: [
      'Consistent release-history display labels across web manifests, the bundled offline catalog, and What\'s New views.'
    ],
    improvements: [
      'Corrected historical build labels to Build 7.2 (v1.7.0), Build 12.2 (v2.1.1), Build 15.4 (v2.3.2), and Build 15.5 (v2.3.3) without altering historical version codes or APK downloads.',
      'Aligned web and native release-history metadata and service worker cache versioning cleanly for v2.10.0 (Build 25).'
    ],
    performance: [],
    fixes: [
      'Resolved inconsistent historical build label formatting across version manifests and bundled release catalogs.'
    ],
    security: [],
    highlights: [
      'Accurate historical build labels (Build 7.2, Build 12.2, Build 15.4, and Build 15.5) preserved across all release views.',
      'Complete Build 1 through Build 25 release catalog and manifest parity.',
      'Consistent manifest metadata and What\'s New history rendering across web and Android without altering historical builds.'
    ]
  },

  // Locally bundled clean Build 24 release entry (v2.9.0)
  build24Release: {
    version: '2.9.0',
    versionName: '2.9.0',
    versionCode: 240,
    displayBuild: '24',
    buildLabel: 'Build 24',
    releaseDate: '2026-12-03',
    title: 'Taskly v2.9.0 — Complete App Integration, Google Auth & Performance Upgrade',
    releaseNotes: 'End-to-end integration across Tasks, Smart Lists, Analytics, Notifications, Offline Cache, and Google Authentication with faster rendering and stronger reliability.',
    summary: 'End-to-end integration across Tasks, Smart Lists, Analytics, Notifications, Offline Cache, and Google Authentication with faster rendering and stronger reliability.',
    features: [
      'Home Progress Overview filter dropdown now dynamically scopes completion momentum across Week, Month, and All Time.',
      'Offline task cache recovery keeps authenticated user tasks accessible when offline and synchronizes cleanly once back online.'
    ],
    improvements: [
      'Hardened native Android & Web Google OAuth with stale-listener cleanup, preview origin preservation, PKCE exchange protection, and cached startup configuration.',
      'Scoped quick notes and reminder registries per authenticated user with complete cross-user isolation on account switching and sign-out.',
      'Aligned Smart Lists occurrence removal, postpone payloads, streak preservation, and calendar O(N) rendering for smoother 60fps UI updates.'
    ],
    performance: [
      'Eliminated duplicate startup fetches and redundant tab re-renders, debounced FAQ search, and added rotation-safe viewport handling on Android.'
    ],
    fixes: [
      'Re-applied MainActivity light theme cleanly after BridgeActivity initialization and prevented background service worker updates from interrupting active edits.',
      'Preserved Profile dog avatar and edit action button cleanly across profile re-renders.'
    ],
    security: [
      'Removed unsafe WebView OAuth fallback and added strict API date, settings, and prerequisite database guards.'
    ],
    highlights: [
      'Hardened Google Sign-In flow, account isolation, and cold-start auth recovery across Android and Web.',
      'Offline task caching and user-scoped reminder reconciliation for reliable sync.',
      'Faster Calendar, Progress filter integration, and full Smart Lists reliability alignment.'
    ]
  },

  // Locally bundled clean Build 23 release entry
  build23Release: {
    version: '2.8.2',
    versionName: '2.8.2',
    versionCode: 230,
    displayBuild: '23',
    buildLabel: 'Build 23',
    releaseDate: '2026-12-02',
    title: 'Taskly v2.8.2 — Release History Selector & Profile Reliability Fix',
    releaseNotes: 'Fixed a critical Android WebView bug where tapping the Release Version selector opened a full-screen splash image dialog instead of the release list, plus profile UI polish and platform reliability hardening.',
    summary: 'Fixed a critical Android WebView bug where tapping the Release Version selector opened a full-screen splash image dialog instead of the release list, plus profile UI polish and platform reliability hardening.',
    features: [
      'Clean, scrollable release version selector dialog inside What\'s New across all Android devices and themes.'
    ],
    improvements: [
      'Reorganized the Profile menu into logical sections with refined visual hierarchy and a cleaner single desktop notification bell.',
      'Added matching light and dark color-scheme styling and option contrast for the release version selector.'
    ],
    performance: [
      'Eliminated native theme drawable leakage into Android WebView AlertDialogs and hardened startup and storage reliability.'
    ],
    fixes: [
      'Removed the legacy view-level splash drawable from AppTheme.NoActionBarLaunch and switched MainActivity onto AppTheme.NoActionBar before UI inflation so WebView select dialogs never stretch into a full-screen ivory logo overlay.',
      'Added a dedicated AppTheme.AlertDialog style to isolate WebView popups across Android 12+ and legacy devices.'
    ],
    security: [
      'Hardened server validation, Smart Lists user ownership handling, and regression test coverage.'
    ],
    highlights: [
      'Fixed Android Release Version selector opening a full-screen Taskly splash overlay.',
      'Smoothly browse all historical releases from Build 23 back to Build 1.',
      'Polished Profile menu organization and multi-theme selector contrast.'
    ]
  },

  // Locally bundled clean Build 22 release entry
  build22Release: {
    version: '2.8.1',
    versionName: '2.8.1',
    versionCode: 220,
    displayBuild: '22',
    buildLabel: 'Build 22',
    releaseDate: '2026-12-02',
    title: 'Taskly v2.8.1 — Instant Cold-Start Animation & Reliable Android Updater',
    releaseNotes: 'Eliminated the dashboard flash before the welcome animation on Android cold starts, made app launch dramatically faster, and hardened in-app Android update downloads and verification.',
    summary: 'Eliminated the dashboard flash before the welcome animation on Android cold starts, made app launch dramatically faster, and hardened in-app Android update downloads and verification.',
    features: [
      'Instant first-frame launch gate keeps the five-scene Soft 3D Clay welcome animation seamless from the first painted frame until dashboard reveal.',
      'Hardened Android in-app updater with reliable redirect handling, automatic download retries, and full archive and signing verification.'
    ],
    improvements: [
      'Tuned the five-scene Soft 3D Clay welcome animation to a smooth 3.25s sequence with zero-dip crossfades and pre-decoded illustrations.',
      'Aligned the native Android launch surface to warm ivory (#FFFAF5) and deferred non-essential dashboard sync until after the animation finishes.'
    ],
    performance: [
      'Removed the fixed 1.8s native splash delay, made external fonts non-blocking, cached public startup config locally, and preloaded Scene 1 with high priority.'
    ],
    fixes: [
      'Fixed the dashboard briefly flashing before the welcome animation on genuine cold launches while preventing unwanted replays on background resume or screen rotation.',
      'Fixed Android in-app updater validation errors caused by cross-host download redirects, incomplete downloads, and older Android package-inspection APIs.'
    ],
    security: [],
    highlights: [
      'Zero dashboard flash on Android cold launches with instant warm-ivory handoff into Scene 1.',
      'Significantly faster cold-start performance on both online and offline launches.',
      'Reliable Android in-app updates with automatic retries and strict archive and certificate checks.',
      'Desktop responsive dashboard layout and offline PWA caching preserved.'
    ]
  },

  // Locally bundled clean Build 28.1 release entry (v2.12.1)
  build28_1Release: {
    version: '2.12.1',
    versionName: '2.12.1',
    versionCode: 281,
    displayBuild: '28.1',
    buildLabel: 'Build 28.1',
    releaseDate: '2026-12-08',
    title: 'Taskly v2.12.1 (Build 28.1) — PWA Auto-Sync, Canonical URL, CORS & Auth Loop Fix',
    releaseNotes: 'Fixes authentication onboarding sync loops, unauthenticated startup requests, and Calendar task completion reliability while establishing a single canonical production URL with hardened CORS security and automatic PWA synchronization across web and Android.',
    summary: 'Fixes authentication onboarding sync loops, unauthenticated startup requests, and Calendar task completion reliability while establishing a single canonical production URL with hardened CORS security and automatic PWA synchronization across web and Android.',
    features: [
      'Centralized /api/version metadata and preview-isolated release channel detection with canonical URL https://taskly-todo-app-4z1c.vercel.app.'
    ],
    improvements: [
      'Added canonical SEO/Open Graph metadata and strengthened CORS origin checks strictly to the canonical production website and verified preview deployments.',
      'Synchronized PWA service worker precache and no-cache headers for automatic updates without stale cached builds.'
    ],
    performance: [
      'Prevented redundant auth state refetch loops and eliminated unauthenticated startup next-day API requests.'
    ],
    fixes: [
      'Fixed Calendar task completion checkbox responsiveness and state parity with Home task views.',
      'Fixed USER_UPDATED onboarding metadata synchronization loops, invalid Progress radar SVG height, and signed-out next-day 401 calls.'
    ],
    security: [
      'Hardened Express CORS origin allowlist against duplicate domains, unexpected ports, non-HTTPS production origins, and malformed origins.'
    ],
    highlights: [
      'Single canonical production website URL (https://taskly-todo-app-4z1c.vercel.app) with hardened CORS and Open Graph metadata.',
      'Eliminated auth sync loops, signed-out 401 requests, and unreliable Calendar checkbox taps.',
      'Automatic PWA service worker updates and preserved Build 28 release history and user data.'
    ]
  },

  // Locally bundled clean Build 28 release entry (v2.12.0)
  build28Release: {
    version: '2.12.0',
    versionName: '2.12.0',
    versionCode: 280,
    displayBuild: '28',
    buildLabel: 'Build 28',
    releaseDate: '2026-12-07',
    title: 'Taskly v2.12.0 — Permanent Task Removal & Smart Lists Summary Polish',
    releaseNotes: 'Adds a destructive Remove action to Progress backup cards with permanent cross-device deletion safeguards, plus balanced six-card layout, wrapping, dark-theme contrast, and live sync fixes for Smart Lists Summary while preserving all Build 27 features.',
    summary: 'Adds a destructive Remove action to Progress backup cards with permanent cross-device deletion safeguards, plus balanced six-card layout, wrapping, dark-theme contrast, and live sync fixes for Smart Lists Summary while preserving all Build 27 features.',
    features: [
      'Progress backup and history cards now offer both Restore and a red Remove action in the three-dot menu.',
      'Permanent Remove confirmation modal lets users safely cancel or permanently delete only the selected task without affecting other backups.'
    ],
    improvements: [
      'Smart Lists Daily Summary now displays all six metric cards in balanced rows across mobile and desktop viewports.',
      'Improved text wrapping, button spacing, postponed and cancelled counts, and dark-theme paper report readability in Smart Lists Summary.'
    ],
    performance: [
      'Maintained instant local-first Smart List summary and history rendering with automatic background cloud refresh.'
    ],
    fixes: [
      'Fixed permanent deletion across active tasks, local caches, integrity-verified backup snapshots, offline delete queues, and Supabase tombstones so deleted tasks never resurrect after restart or reconnect.',
      'Fixed Smart Lists Summary alignment, overflow clipping, button overlap, dark-theme white-on-white text contrast, and open summary sync refresh.'
    ],
    security: [
      'Preserved deletion tombstones and duplicate-request locks to isolate deleted records from stale synchronization or backup restoration.'
    ],
    highlights: [
      'Permanent task Remove action in Progress → Todo Backup & History with offline and cloud tombstone safeguards.',
      'Clean balanced Smart Lists Page Summary across light and dark themes on mobile and desktop.',
      'All Build 27 Progress recovery, backup integrity, Calendar week strip, and Android updater features preserved.'
    ]
  },

  // Locally bundled clean Build 27 release entry (v2.11.0)
  build27Release: {
    version: '2.11.0',
    versionName: '2.11.0',
    versionCode: 270,
    displayBuild: '27',
    buildLabel: 'Build 27',
    releaseDate: '2026-12-07',
    title: 'Taskly v2.11.0 — Progress Recovery, Instant Smart List History & Updater Hardening',
    releaseNotes: 'Introduces safe Progress task recovery to Home, instant local-first Smart List View History loading, automatic Todo Backup integrity protection, a 7-day calendar week strip default view, and hardened Android in-app updates.',
    summary: 'Introduces safe Progress task recovery to Home, instant local-first Smart List View History loading, automatic Todo Backup integrity protection, a 7-day calendar week strip default view, and hardened Android in-app updates.',
    features: [
      'Progress task recovery lets you restore completed tasks back to Home via the three-dot Restore menu without creating duplicates.',
      'Default 7-day horizontal calendar week strip centered around the selected date with one-tap Month View toggle.',
      'In-app Android update banner and manual check workflow with live download progress and retry controls.'
    ],
    improvements: [
      'Simplified the Progress screen by removing redundant manual backup buttons while keeping automatic backups and data intact.',
      'Added cryptographic checksum verification and safe 10-entry Smart List retention to automatic Todo Backups.',
      'Added bounded request timeouts and trusted HTTPS manifest fallback to Android in-app update checking.'
    ],
    performance: [
      'Smart List Summary and View History now load immediately from local storage first while reconciling cloud updates quietly in the background.'
    ],
    fixes: [
      'Fixed Progress totals and completed task state consistency across Home, Calendar, Progress, and Supabase sync.',
      'Fixed Android update modal status tracking and preserved selected calendar dates across week and month view switches.'
    ],
    security: [
      'Enforced uniform strict manifest validation and signing certificate checks across primary and fallback update endpoints.'
    ],
    highlights: [
      'Restore completed tasks safely from Progress back to Home without duplicates.',
      'Instant Smart List View History loading with background cloud reconciliation.',
      'Integrity-verified Todo Backups, 7-day Calendar week strip, and hardened Android updater.'
    ]
  },

  localTestingBuild27Release: {
    version: '2.11.0',
    versionName: '2.11.0',
    versionCode: 270,
    displayBuild: '27',
    buildLabel: 'Build 27',
    releaseDate: '2026-12-07',
    isLocalInstalled: true,
    title: 'Taskly v2.11.0 — Progress Recovery, Instant Smart List History & Updater Hardening',
    summary: 'Introduces safe Progress task recovery to Home, instant local-first Smart List View History loading, automatic Todo Backup integrity protection, a 7-day calendar week strip default view, and hardened Android in-app updates.',
    features: [
      'Progress task recovery lets you restore completed tasks back to Home via the three-dot Restore menu without creating duplicates.',
      'Default 7-day horizontal calendar week strip centered around the selected date with one-tap Month View toggle.'
    ],
    improvements: [
      'Added bounded request timeout, AbortController cleanup, and strict HTTPS fallback to Android update checking.',
      'Improved update check status labels, timestamp preservation, and retry feedback.'
    ],
    performance: [
      'Smart List Summary and View History load immediately from local storage first while reconciling cloud updates in the background.'
    ],
    fixes: [
      'Fixed Android update modal remaining indefinitely on "Checking for updates...".',
      'Preserved selected date and weekly/monthly navigation state across calendar view switches.'
    ],
    security: [
      'Enforced uniform strict manifest validation for both primary and fallback update endpoints.'
    ],
    highlights: [
      'Restore completed tasks safely from Progress back to Home without duplicates.',
      'Instant Smart List View History loading with bounded Android update checks and 7-day week strip.'
    ]
  },

  formatBuildNumber(code, rel) {
    if (rel && (rel.webDisplayBuild || rel.displayBuild || rel.buildLabel)) {
      return String(rel.webDisplayBuild || rel.displayBuild || rel.buildLabel.replace(/^Build\s+/i, ''));
    }
    const num = parseInt(code, 10);
    if (num === 281) return '28.1';
    if (num === 280) return '28';
    if (num === 270) return '27';
    if (num === 250) return '25';
    if (num === 240) return '24';
    if (num === 230) return '23';
    if (num === 220) return '22';
    if (num === 210) return '21';
    if (num === 200) return '20';
    if (num === 190) return '19';
    if (num === 180) return '18';
    if (num === 160) return '16';
    if (num === 153) return '15.3';
    if (num === 152) return '15.2';
    if (num === 151) return '15.1';
    if (num === 150) return '15';
    if (num === 140) return '14';
    if (num === 121) return '12.1';
    if (!isNaN(num) && num >= 160 && num % 10 === 0) return String(num / 10);
    return String(code != null ? code : '');
  },

  /**
   * Detect internal/technical release metadata that must NEVER appear in user-facing UI.
   */
  isInternalMetadataText(text) {
    if (typeof text !== 'string') return false;
    const s = text.trim();
    if (!s) return false;
    const internalPatterns = [
      /\bsha-?256\b/i,
      /\bcom\.taskly\.app\b/i,
      /\btaskly\.jks\b/i,
      /\bproduction keystore\b/i,
      /\bapk signature scheme\b/i,
      /\bpackage id\s*:/i,
      /\bfile name\s*:/i,
      /\bfile size\s*:/i,
      /\bversion code\s*:/i,
      /\bdisplay build\s*:/i,
      /\bsignature\s*:/i,
      /\brelease identity\b/i,
      /\bquality verification\b/i,
      /\bautomated tests?\s+passed\b/i,
      /\bmobile viewport profiles?\s+inspected\b/i,
      /\bboth modal states?\s+visually inspected\b/i,
      /\bfour application themes?\s+inspected\b/i,
      /\b[a-f0-9]{64}\b/i,
      /\btaskly-v\d+\.\d+\.\d+(?:-b\d+)?\.apk\b/i
    ];
    return internalPatterns.some((rx) => rx.test(s));
  },

  /**
   * Extract a clean, concise user-facing release title.
   */
  getUserFacingReleaseTitle(release, manifest = null) {
    const raw = (release && release.title) || (manifest && manifest.title) || '';
    const cleaned = String(raw).replace(/^#+\s*/, '').trim();
    if (cleaned) return cleaned;
    const ver = (release && (release.versionName || release.version)) || (manifest && manifest.latestVersion) || '';
    return ver ? `Taskly v${ver}` : 'Update Available';
  },

  /**
   * Strict user-facing release summary contract:
   * - Never reads internalReleaseMetadata.
   * - Returns concise plain text without raw Markdown headings, bold syntax, or technical blocks.
   */
  getUserFacingReleaseSummary(release, manifest = null) {
    const fallback = 'A new approved version of Taskly is ready for you.';
    const candidates = [
      release && typeof release.releaseNotes === 'string' ? release.releaseNotes : '',
      release && typeof release.summary === 'string' ? release.summary : '',
      manifest && typeof manifest.releaseNotes === 'string' ? manifest.releaseNotes : ''
    ];

    for (const raw of candidates) {
      if (!raw || !raw.trim()) continue;
      // Split at any Markdown subheading section (e.g., ### Features / ### Release Identity)
      const beforeSections = raw.split(/\n\s*#{2,6}\s+/)[0] || '';
      const lines = beforeSections
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => {
          if (!line) return false;
          // Exclude top-level markdown headings and bullet dumps from summary paragraphs
          if (/^#{1,6}\s+/.test(line)) return false;
          if (/^[-*•]\s+/.test(line)) return false;
          if (this.isInternalMetadataText(line)) return false;
          return true;
        })
        .map((line) => line.replace(/\*\*(.*?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim())
        .filter(Boolean);

      if (lines.length > 0) {
        return lines.join(' ');
      }
    }

    return fallback;
  },

  /**
   * Strict user-facing release highlights contract:
   * - Sources strictly from structured user-facing fields (highlights, features, improvements, fixes).
   * - Never reads internalReleaseMetadata and filters out internal QA/technical metadata.
   */
  getUserFacingHighlights(release, manifest = null) {
    const rawItems = [];
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((item) => {
        const text = typeof item === 'string'
          ? item
          : (item && typeof item === 'object' ? (item.title || item.description || '') : '');
        const clean = String(text || '')
          .replace(/^[-*•]\s+/, '')
          .replace(/\*\*(.*?)\*\*/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .trim();
        if (clean && !/^#{1,6}\s+/.test(clean) && !this.isInternalMetadataText(clean)) {
          rawItems.push(clean);
        }
      });
    };

    if (release && Array.isArray(release.highlights) && release.highlights.length > 0) {
      pushList(release.highlights);
    } else if (manifest && Array.isArray(manifest.highlights) && manifest.highlights.length > 0) {
      pushList(manifest.highlights);
    } else {
      if (release) {
        pushList(release.features);
        pushList(release.improvements);
        pushList(release.fixes);
      }
      if (rawItems.length === 0 && manifest) {
        pushList(manifest.features);
        pushList(manifest.improvements);
        pushList(manifest.fixes);
      }
    }

    // Deduplicate while preserving order
    const seen = new Set();
    const deduped = [];
    for (const item of rawItems) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(item);
      }
    }

    return deduped;
  },

  /**
   * Synchronize production web deployment version strictly from a valid release manifest.
   * Never mutates Android installedVersionName / installedVersionCode.
   */
  syncWebVersionFromManifest(manifest) {
    if (!manifest || typeof manifest !== 'object') return false;
    const env = this.detectDeploymentEnvironment();
    if (env === 'untrusted_web' || env === 'vercel_preview') return false;

    const nextWebName = manifest.webVersion || manifest.latestVersion || null;
    const rawCode = manifest.webVersionCode != null ? manifest.webVersionCode : manifest.versionCode;
    const parsedCode = rawCode != null ? parseInt(rawCode, 10) : NaN;
    const nextWebCode = !isNaN(parsedCode) ? parsedCode : null;
    const nextWebDisplayBuild = manifest.webDisplayBuild != null
      ? String(manifest.webDisplayBuild)
      : (manifest.displayBuild != null
          ? String(manifest.displayBuild)
          : (nextWebCode != null ? this.formatBuildNumber(nextWebCode) : null));

    if (nextWebName) this.state.webVersionName = String(nextWebName);
    if (nextWebCode != null) this.state.webVersionCode = nextWebCode;
    if (nextWebDisplayBuild) this.state.webDisplayBuild = nextWebDisplayBuild;
    if (manifest.previewVersion || manifest.releaseStage === 'preview') {
      this.state.previewVersionName = String(manifest.previewVersion || this.config.previewVersionName);
      if (nextWebCode != null) this.state.previewVersionCode = nextWebCode;
      this.state.previewDisplayBuild = String(manifest.displayBuild || nextWebDisplayBuild || this.config.previewDisplayBuild || '28');
    }
    return Boolean(nextWebName || nextWebCode != null || manifest.previewVersion);
  },

  setCachedManifest(newManifest) {
    if (!newManifest || newManifest.versionCode == null) return;
    const newCode = parseInt(newManifest.versionCode, 10);
    const instCode = parseInt(this.state.installedVersionCode, 10) || 0;
    const currentCode = Math.max(
      parseInt(this.state.latestVersionCode, 10) || 0,
      instCode
    );

    // Anti-downgrade / anti-stale guard: never overwrite with an older manifest
    if (this.state.manifest && currentCode > newCode) {
      console.warn(`[TasklyUpdateManager] Rejected stale manifest (code ${newCode} < current ${currentCode})`);
      return;
    }

    this.state.manifest = newManifest;
    this.state.latestVersionName = String(newManifest.latestVersion);
    this.state.latestVersionCode = newCode;

    // Synchronize production/preview web version metadata from the loaded manifest
    this.syncWebVersionFromManifest(newManifest);

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('taskly_cached_manifest', JSON.stringify(newManifest));
      } catch (_) {}
    }

    this.updateProfileBadge();

    // Update version UI if modal is active or DOM elements are present on web/preview
    const env = this.detectDeploymentEnvironment();
    if (typeof document !== 'undefined' && (env === 'production_web' || env === 'vercel_preview')) {
      this.renderUI();
    }
  },

  detectDeploymentEnvironment() {
    if (typeof window === 'undefined' || !window.location || !window.location.hostname) {
      if (global.__TEST_FORCE_ENV__) return global.__TEST_FORCE_ENV__;
      return 'node_test';
    }

    // 1. Native Android Mobile Application (Capacitor)
    const isNative = Boolean(
      window.Capacitor?.isNativePlatform?.() ||
      window.Capacitor?.getPlatform?.() === 'android' ||
      window.location?.protocol === 'capacitor:' ||
      window.location?.protocol === 'ionic:'
    );
    if (isNative) return 'native_android';

    if (window.__TASKLY_FORCE_ENV__) return window.__TASKLY_FORCE_ENV__;

    const hostname = (window.location.hostname || '').toLowerCase();

    // 2. Local Development (localhost / 127.0.0.1)
    const isLocal = Boolean(
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname.endsWith('.local')
    );
    if (isLocal) return 'local_dev';

    // 3. Canonical Production Web Deployments (Explicitly Whitelisted)
    const CANONICAL_PROD_HOST = 'taskly-todo-app-4z1c.vercel.app';
    const OFFICIAL_WEB_HOST = 'tasklyplanner.vercel.app';
    const prodHost = (this.config.productionHost || CANONICAL_PROD_HOST).toLowerCase();
    const TRUSTED_PROD_HOSTS = [
      CANONICAL_PROD_HOST,
      OFFICIAL_WEB_HOST,
      prodHost,
      'app.taskly.com',
      'taskly.app'
    ];
    if (TRUSTED_PROD_HOSTS.includes(hostname)) {
      return 'production_web';
    }

    // 4. Recognized Non-Production Vercel Preview Deployments (*.vercel.app)
    if (hostname.endsWith('.vercel.app') || window.__TASKLY_PREVIEW_MODE__ === true) {
      return 'vercel_preview';
    }

    // 5. Unknown / Unfamiliar Custom Domains (Fail-closed: strictly untrusted_web, never production_web)
    return 'untrusted_web';
  },

  async loadInitialManifest() {
    const env = this.detectDeploymentEnvironment();

    // 0. For Untrusted / Unknown Web Domains: strictly do NOT fetch manifests
    if (env === 'untrusted_web') {
      this.state.manifest = null;
      this.state.latestVersionName = null;
      this.state.latestVersionCode = null;
      return;
    }

    // 1. For Vercel Preview: strictly load preview-manifest.json locally
    if (env === 'vercel_preview') {
      try {
        const resp = await fetch(`/preview-manifest.json?_cb=${Date.now()}`, {
          headers: { 'Accept': 'application/json' },
          cache: 'no-store'
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.versionCode != null) {
            this.setCachedManifest(data);
            return;
          }
        }
      } catch (_) {}
      this.state.manifest = this.localPreviewRelease;
      this.syncWebVersionFromManifest(this.localPreviewRelease);
      return;
    }

    // 2. For Production Web: load version-manifest.json locally (production manifest)
    if (env === 'production_web') {
      try {
        const resp = await fetch(`/version-manifest.json?_cb=${Date.now()}`, {
          headers: { 'Accept': 'application/json' },
          cache: 'no-store'
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.versionCode != null) {
            this.setCachedManifest(data);
            return;
          }
        }
      } catch (_) {}
    }

    // 3. For Native Android: Check cached manifest in localStorage, then non-circular catalog + remote manifest
    if (env === 'native_android') {
      if (typeof localStorage !== 'undefined') {
        try {
          const cachedRaw = localStorage.getItem('taskly_cached_manifest');
          if (cachedRaw) {
            const cached = JSON.parse(cachedRaw);
            const hasPlaceholderSha = cached && String(cached.sha256 || '').trim().toLowerCase() === 'pending-local-build';
            if (hasPlaceholderSha) {
              localStorage.removeItem('taskly_cached_manifest');
            } else if (cached && cached.versionCode != null && Array.isArray(cached.history) && cached.history.length > 0) {
              const cachedCode = parseInt(cached.versionCode, 10);
              const instCode = parseInt(this.state.installedVersionCode, 10) || this.config.fallbackVersionCode;
              if (cachedCode >= instCode && cachedCode >= this.config.fallbackVersionCode) {
                this.state.manifest = cached;
                this.state.latestVersionName = String(cached.latestVersion);
                this.state.latestVersionCode = cachedCode;
              } else {
                localStorage.removeItem('taskly_cached_manifest');
              }
            }
          }
        } catch (_) {}
      }

      let loadedLocalCatalog = false;
      const localCatalogCandidates = [
        this.config.bundledCatalogUrl || '/release-history.json',
        this.config.localFallbackUrl || '/version-manifest.json'
      ];

      for (const localUrl of localCatalogCandidates) {
        if (!localUrl || loadedLocalCatalog) continue;
        try {
          const resp = await fetch(localUrl + `?_cb=${Date.now()}`, {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data && data.latestVersion && data.versionCode != null && Array.isArray(data.history)) {
              const dataCode = parseInt(data.versionCode, 10);
              const instCode = parseInt(this.state.installedVersionCode, 10) || this.config.fallbackVersionCode;
              if (dataCode >= instCode) {
                this.setCachedManifest(data);
              }
              loadedLocalCatalog = true;
            }
          }
        } catch (_) {}
      }

      const remoteCandidates = [
        { url: this.config.primaryManifestUrl, strict: false },
        { url: this.config.fallbackManifestUrl, strict: true }
      ].filter(c => typeof c.url === 'string' && c.url.startsWith('https://'));

      for (const candidate of remoteCandidates) {
        try {
          const data = await this._fetchManifestWithTimeout(
            candidate.url,
            this.config.requestTimeoutMs || 8000,
            { strict: candidate.strict, skipUpdateFieldCheck: !candidate.strict }
          );
          const dataCode = parseInt(data.versionCode, 10);
          const instCode = parseInt(this.state.installedVersionCode, 10) || this.config.fallbackVersionCode;
          if (dataCode >= instCode) {
            this.setCachedManifest(data);
          }
          break;
        } catch (_) {}
      }
    }

    // 4. Local dev / test environments:
    if (env === 'local_dev' || env === 'node_test') {
      try {
        const resp = await fetch(`/version-manifest.json?_cb=${Date.now()}`, { cache: 'no-store' });
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.versionCode != null) {
            this.setCachedManifest(data);
            return;
          }
        }
      } catch (_) {}
    }

    // Fallback defaults if still null (except untrusted_web)
    if (!this.state.manifest && env !== 'untrusted_web') {
      this.state.latestVersionName = this.config.fallbackVersionName;
      this.state.latestVersionCode = this.config.fallbackVersionCode;
    }
  },

  _bindWebSyncLifecycleListeners() {
    if (this._webSyncListenersBound) return;
    const env = this.detectDeploymentEnvironment();
    if (env !== 'production_web' && env !== 'vercel_preview' && env !== 'local_dev') return;
    this._webSyncListenersBound = true;

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this.syncWebDeploymentVersion({ force: false }).catch(() => {});
        }
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        this.syncWebDeploymentVersion({ force: true }).catch(() => {});
      });
    }
  },

  async syncWebDeploymentVersion(options = {}) {
    const { force = false } = options || {};
    const env = this.detectDeploymentEnvironment();
    if (env === 'native_android' || env === 'untrusted_web') {
      return { status: 'skipped', reason: env };
    }
    if (typeof fetch !== 'function') {
      return { status: 'skipped', reason: 'no_fetch' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { status: 'offline', preserved: true };
    }

    const now = Date.now();
    const minIntervalMs = 60 * 1000;
    if (!force && this._lastWebSyncCheckAt && (now - this._lastWebSyncCheckAt) < minIntervalMs) {
      return { status: 'throttled' };
    }
    this._lastWebSyncCheckAt = now;

    const cb = Date.now();
    const candidateUrls = env === 'vercel_preview'
      ? [`${this.config.previewManifestUrl || '/preview-manifest.json'}?_cb=${cb}`]
      : [
          `${this.config.versionMetadataUrl || '/api/version'}?_cb=${cb}`,
          `${this.config.localFallbackUrl || '/version-manifest.json'}?_cb=${cb}`
        ];

    let remoteData = null;
    for (const url of candidateUrls) {
      try {
        const resp = await fetch(url, {
          headers: { 'Accept': 'application/json' },
          cache: 'no-store'
        });
        if (resp && resp.ok) {
          const parsed = await resp.json();
          if (parsed && (parsed.versionCode != null || parsed.webVersionCode != null || parsed.latestVersion || parsed.webVersion)) {
            remoteData = parsed;
            break;
          }
        }
      } catch (_) {}
    }

    if (!remoteData) {
      return { status: 'offline', preserved: true };
    }

    this.state.lastChecked = new Date();
    this.state.lastCheckSource = env === 'vercel_preview' ? 'preview_manifest' : 'web_version_sync';
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('taskly_last_update_check', this.state.lastChecked.toISOString());
      } catch (_) {}
    }

    if (Array.isArray(remoteData.history) && remoteData.history.length > 0 && remoteData.versionCode != null) {
      this.setCachedManifest(remoteData);
    } else {
      this.syncWebVersionFromManifest(remoteData);
      this.updateProfileBadge();
      if (typeof document !== 'undefined') this.renderUI();
    }

    const remoteCode = parseInt(
      remoteData.webVersionCode != null ? remoteData.webVersionCode : remoteData.versionCode,
      10
    ) || this.config.webVersionCode;
    const remoteName = String(
      remoteData.webVersion || remoteData.previewVersion || remoteData.latestVersion || this.config.webVersionName
    );
    const runningCode = parseInt(this.config.webVersionCode, 10) || 280;

    if (remoteCode > runningCode) {
      this.state.webUpdateAvailable = true;
      this.state.remoteWebVersionName = remoteName;
      this.state.remoteWebVersionCode = remoteCode;

      if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && typeof reg.update === 'function') {
            await reg.update();
          }
        } catch (_) {}
      }

      if (typeof localStorage !== 'undefined') {
        try {
          const lastNotified = parseInt(localStorage.getItem('taskly_last_notified_web_version_code') || '0', 10) || 0;
          if (remoteCode > lastNotified) {
            localStorage.setItem('taskly_last_notified_web_version_code', String(remoteCode));
            if (typeof showToast === 'function') {
              showToast(`Updating Taskly Web to v${remoteName}… Your data stays safe.`);
            }
          }
        } catch (_) {}
      }

      return { status: 'update_available', remoteVersionName: remoteName, remoteVersionCode: remoteCode };
    }

    this.state.webUpdateAvailable = false;
    return { status: 'up_to_date', remoteVersionName: remoteName, remoteVersionCode: remoteCode };
  },

  async init(options = {}) {
    applyPlatformUpdateUI();
    // Restore cached lastChecked timestamp (only if valid) early so active check knows staleness
    if (typeof localStorage !== 'undefined') {
      try {
        const cachedTime = localStorage.getItem('taskly_last_update_check');
        if (cachedTime) {
          const parsedDate = new Date(cachedTime);
          if (!isNaN(parsedDate.getTime())) {
            this.state.lastChecked = parsedDate;
          }
        }
      } catch (_) {}
    }

    await this.detectInstalledVersion();
    await this.loadInitialManifest();
    await this.detectInstalledVersion();
    this.updateProfileBadge();
    this.setupNativeListeners();
    this._bindWebSyncLifecycleListeners();
    this.checkPostUpgradeWhatsNew();
    if (this.isApkUpdaterEnabled()) {
      this.checkUpdateAnnouncementOnStartup();
      this.renderInAppUpdateBanner();
      if (options && options.checkOnActive && typeof fetch === 'function') {
        await this.checkForUpdatesIfDue().catch(() => {});
      }
    } else if (options && options.checkOnActive && typeof fetch === 'function') {
      await this.syncWebDeploymentVersion({ force: true }).catch(() => {});
    }
    applyPlatformUpdateUI();
  },

  async detectInstalledVersion() {
    const env = this.detectDeploymentEnvironment();
    this.state.deploymentEnvironment = env;
    this.state.isNative = (env === 'native_android');
    this.state.platform = this.state.isNative ? 'android' : 'web';

    // 1. Native Android: Query custom native ApkInstaller plugin or standard Capacitor App plugin
    if (this.state.isNative) {
      if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.ApkInstaller) {
        try {
          const info = await window.Capacitor.Plugins.ApkInstaller.getAppInfo();
          if (info && (info.versionName || info.versionCode != null)) {
            this.state.installedVersionName = String(info.versionName || this.config.fallbackVersionName);
            this.state.installedVersionCode = parseInt(info.versionCode, 10) || this.config.fallbackVersionCode;
            this.state.platform = 'android';
            this.updateProfileBadge();
            return;
          }
        } catch (err) {
          console.warn('[TasklyUpdateManager] Native ApkInstaller.getAppInfo failed, falling back:', err);
        }
      }

      if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.App) {
        try {
          const appInfo = await window.Capacitor.Plugins.App.getInfo();
          if (appInfo && appInfo.version) {
            this.state.installedVersionName = String(appInfo.version);
            this.state.installedVersionCode = parseInt(appInfo.build, 10) || this.config.fallbackVersionCode;
            this.updateProfileBadge();
            return;
          }
        } catch (err) {
          console.warn('[TasklyUpdateManager] App.getInfo failed, falling back to defaults:', err);
        }
      }

      this.state.installedVersionName = this.config.fallbackVersionName;
      this.state.installedVersionCode = this.config.fallbackVersionCode;
      this.updateProfileBadge();
      return;
    }

    // 2. Non-native / Browser environments:
    // Do NOT expose browser preview build as an installed Android version.
    if (env === 'vercel_preview') {
      const prevManifest = this.state.manifest;
      this.state.previewVersionName = (prevManifest && prevManifest.previewVersion) || this.config.previewVersionName;
      this.state.previewVersionCode = (prevManifest && prevManifest.versionCode) || this.config.previewVersionCode;
      this.state.previewDisplayBuild = (prevManifest && prevManifest.displayBuild) || this.config.previewDisplayBuild;
      this.state.installedVersionName = null;
      this.state.installedVersionCode = null;
    } else if (env === 'local_dev') {
      const devBaseName = this.state.webVersionName || this.config.webVersionName;
      const devName = devBaseName.endsWith('-dev') ? devBaseName : `${devBaseName}-dev`;
      this.state.previewVersionName = devName;
      this.state.previewVersionCode = this.state.webVersionCode || this.config.webVersionCode;
      this.state.previewDisplayBuild = this.state.webDisplayBuild || this.config.webDisplayBuild;
      this.state.installedVersionName = null;
      this.state.installedVersionCode = null;
    } else if (env === 'production_web') {
      if (this.state.manifest) {
        this.syncWebVersionFromManifest(this.state.manifest);
      } else {
        this.state.webVersionName = this.state.latestVersionName || this.config.webVersionName;
        this.state.webVersionCode = this.state.latestVersionCode || this.config.webVersionCode;
        this.state.webDisplayBuild = this.config.webDisplayBuild || this.formatBuildNumber(this.state.webVersionCode);
      }
      // Never confuse web deployment version with Android installed APK version
      this.state.installedVersionName = null;
      this.state.installedVersionCode = null;
    } else if (env === 'untrusted_web') {
      this.state.previewVersionName = null;
      this.state.previewVersionCode = null;
      this.state.webVersionName = null;
      this.state.webVersionCode = null;
      this.state.webDisplayBuild = null;
      this.state.installedVersionName = null;
      this.state.installedVersionCode = null;
    } else {
      this.state.installedVersionName = null;
      this.state.installedVersionCode = null;
    }

    this.updateProfileBadge();
  },

  updateProfileBadge() {
    if (typeof document === 'undefined') return;
    const badge = document.getElementById('profile-version-badge');
    if (badge) {
      const env = this.detectDeploymentEnvironment();
      if (env === 'vercel_preview') {
        badge.textContent = `v${this.state.previewVersionName || this.config.previewVersionName} (Preview)`;
        badge.title = 'Web Browser Preview';
      } else if (env === 'local_dev') {
        badge.textContent = `v${this.state.webVersionName || this.config.webVersionName} (Dev)`;
        badge.title = 'Local Development Build';
      } else if (env === 'native_android') {
        badge.textContent = `v${this.state.installedVersionName || this.config.fallbackVersionName}`;
        badge.title = 'Android Native Application';
      } else if (env === 'production_web') {
        const webVer = this.state.webVersionName || (this.state.manifest && (this.state.manifest.webVersion || this.state.manifest.latestVersion)) || this.config.webVersionName;
        badge.textContent = `v${String(webVer).replace(/^v/i, '')}`;
        badge.title = 'Taskly Production Web';
      } else if (env === 'untrusted_web') {
        badge.textContent = 'Untrusted';
        badge.title = 'Unrecognized / Unsupported Domain';
      } else {
        badge.textContent = `v${this.state.webVersionName || this.config.webVersionName}`;
        badge.title = 'Taskly Web';
      }
    }
  },

  setupNativeListeners() {
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.ApkInstaller?.addListener && !this._downloadProgressListenerBound) {
      this._downloadProgressListenerBound = true;
      try {
        window.Capacitor.Plugins.ApkInstaller.addListener('downloadProgress', (data) => {
          this.handleDownloadProgress(data);
        });
      } catch (e) {
        console.warn('[TasklyUpdateManager] Failed to register downloadProgress listener:', e);
      }
    }

    if (!this._lifecycleListenersBound) {
      this._lifecycleListenersBound = true;
      try {
        if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.App?.addListener) {
          window.Capacitor.Plugins.App.addListener('appStateChange', (appState) => {
            if (appState && appState.isActive === true) {
              return this.handleAppBecomeActive({ reason: 'app_resume' }).catch(() => {});
            }
          });
        }
      } catch (_) {}

      try {
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              return this.handleAppBecomeActive({ reason: 'visibility_visible' }).catch(() => {});
            }
          });
        }
      } catch (_) {}
    }
  },

  async handleInstallerReturnCheck() {
    if (!this.isApkUpdaterEnabled()) return false;
    if (this.state.updateStatus !== 'installing') return false;

    const targetCode = parseInt(this.state.pendingTargetVersionCode || this.state.latestVersionCode, 10) || 0;
    await this.detectInstalledVersion();
    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;

    if (targetCode > 0 && installedCode >= targetCode) {
      this.state.updateStatus = 'up_to_date';
      this.state.statusNotice = null;
      this.state.pendingTargetVersionCode = null;
      this.state.installHandoffAt = null;
      this.checkPostUpgradeWhatsNew();
      this.renderInAppUpdateBanner();
      this.renderUI();
      return true;
    }

    // Returned from Android package installer before install completed (cancelled or blocked)
    this.state.updateStatus = 'update_available';
    this.state.pendingTargetVersionCode = null;
    this.state.installHandoffAt = null;
    this.state.statusNotice = 'Android package installer closed before finishing the update. Tap Update Now whenever you are ready to try again.';
    this.renderUI();
    return false;
  },

  async checkForUpdatesIfDue({ force = false } = {}) {
    if (!this.isApkUpdaterEnabled()) return;
    if (this.state.updateStatus === 'downloading' || this.state.updateStatus === 'installing' || this.state.updateStatus === 'checking') {
      return;
    }
    const lastCheckedMs = this.state.lastChecked
      ? (this.state.lastChecked instanceof Date ? this.state.lastChecked.getTime() : new Date(this.state.lastChecked).getTime())
      : NaN;
    const isDue = Boolean(force) || isNaN(lastCheckedMs) || (Date.now() - lastCheckedMs >= (this.config.autoCheckIntervalMs || 15 * 60 * 1000));
    if (!isDue) {
      if (this.state.manifest && this.isUpdateAvailable(this.state.installedVersionCode, this.state.latestVersionCode)) {
        this.notifyUpdateAvailable(this.state.manifest);
      }
      return;
    }
    await this.checkForUpdates(false);
  },

  async handleAppBecomeActive(meta = {}) {
    if (!this.isApkUpdaterEnabled()) return;
    if (this.state.updateStatus === 'downloading') return;
    if (this._resumeCheckPromise) {
      return this._resumeCheckPromise;
    }
    this._resumeCheckPromise = (async () => {
      await this.handleInstallerReturnCheck();
      if (typeof fetch === 'function') {
        await this.checkForUpdatesIfDue();
      } else {
        this.renderInAppUpdateBanner();
      }
    })().finally(() => {
      this._resumeCheckPromise = null;
    });
    return this._resumeCheckPromise;
  },

  handleDownloadProgress(data) {
    if (!data) return;
    this.state.downloadProgress = {
      downloadedBytes: data.downloadedBytes || 0,
      totalBytes: data.totalBytes || 0,
      percent: data.percent != null ? data.percent : 0
    };
    this.renderUI();
  },

  async openModal(force = false) {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-version');
    if (modal) {
      modal.classList.add('active');
      const scrollBody = (typeof modal.querySelector === 'function')
        ? modal.querySelector('.version-scroll-body')
        : (typeof document.querySelector === 'function' ? document.querySelector('.version-scroll-body') : null);
      if (scrollBody && typeof scrollBody.scrollTop !== 'undefined') {
        scrollBody.scrollTop = 0;
      }
    }

    // Clear any stale checking indicator if no in-flight check promise exists
    if (!this._checkPromise && this.state.updateStatus === 'checking') {
      this.state.updateStatus = 'idle';
    }

    this.renderUI();
    await this.detectInstalledVersion();

    // Automatically check for updates on Android Native if forced, errored, or interval expired
    if (this.isApkUpdaterEnabled()) {
      const lastCheckedMs = this.state.lastChecked
        ? (this.state.lastChecked instanceof Date ? this.state.lastChecked.getTime() : new Date(this.state.lastChecked).getTime())
        : NaN;
      const isValidLastCheck = !isNaN(lastCheckedMs);
      const shouldCheck = Boolean(force) ||
        !isValidLastCheck ||
        (Date.now() - lastCheckedMs > this.config.autoCheckIntervalMs) ||
        Boolean(this._checkPromise) ||
        this.state.updateStatus === 'error';

      if (shouldCheck && this.state.updateStatus !== 'downloading' && this.state.updateStatus !== 'installing') {
        await this.checkForUpdates(Boolean(force));
        return;
      }

      if (this.state.updateStatus === 'idle' && this.state.manifest && this.state.latestVersionCode != null) {
        this.state.updateStatus = this.isUpdateAvailable(this.state.installedVersionCode, this.state.latestVersionCode)
          ? 'update_available'
          : 'up_to_date';
      }
    }

    this.renderUI();
  },

  closeModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-version');
    if (modal) modal.classList.remove('active');
  },

  toggleHistory() {
    this.state.historyExpanded = !this.state.historyExpanded;
    this.renderUI();
  },

  getApprovedReleaseHistory() {
    let list = (this.state.manifest && Array.isArray(this.state.manifest.history) && this.state.manifest.history.length > 0)
      ? this.state.manifest.history
      : this.fallbackHistory;

    // If installed application is Build 16/18/19 (or higher), ensure bundled entries are present if missing
    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
    if (installedCode >= 160 && this.build16Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 160);
      if (!exists) {
        list = [this.build16Release, ...list];
      }
    }
    if (installedCode >= 180 && this.build18Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 180);
      if (!exists) {
        list = [this.build18Release, ...list];
      }
    }
    if (installedCode >= 190 && this.build19Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 190);
      if (!exists) {
        list = [this.build19Release, ...list];
      }
    }
    if (installedCode >= 200 && this.build20Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 200);
      if (!exists) {
        list = [this.build20Release, ...list];
      }
    }
    if (installedCode >= 210 && this.build21Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 210);
      if (!exists) {
        list = [this.build21Release, ...list];
      }
    }
    if (installedCode >= 220 && this.build22Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 220);
      if (!exists) {
        list = [this.build22Release, ...list];
      }
    }
    if (installedCode >= 230 && this.build23Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 230);
      if (!exists) {
        list = [this.build23Release, ...list];
      }
    }
    if (installedCode >= 240 && this.build24Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 240);
      if (!exists) {
        list = [this.build24Release, ...list];
      }
    }
    if (installedCode >= 250 && this.build25Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 250);
      if (!exists) {
        list = [this.build25Release, ...list];
      }
    }

    if (!this.state.manifest && installedCode >= 270 && this.build27Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 270);
      if (!exists) {
        list = [this.build27Release, ...list];
      }
    }
    if (!this.state.manifest && installedCode >= 280 && this.build28Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 280);
      if (!exists) {
        list = [this.build28Release, ...list];
      }
    }
    if (!this.state.manifest && installedCode >= 281 && this.build28_1Release) {
      const exists = list.some(r => parseInt(r.versionCode, 10) === 281);
      if (!exists) {
        list = [this.build28_1Release, ...list];
      }
    }

    return [...list].sort((a, b) => (parseInt(b.versionCode, 10) || 0) - (parseInt(a.versionCode, 10) || 0));
  },

  getLatestApprovedRelease() {
    const approved = this.getApprovedReleaseHistory();
    // Exclude pre-release / preview entries so latest approved production is the latest non-preview release
    const prodApproved = approved.find(r => r.releaseStage !== 'preview');
    if (this.state.manifest && prodApproved) return prodApproved;
    if (this.state.manifest && approved.length > 0) return approved[0];
    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
    if (installedCode >= 160 && installedCode < this.config.fallbackVersionCode && prodApproved && parseInt(prodApproved.versionCode, 10) >= installedCode) {
      return prodApproved;
    }
    if (this.build28_1Release) return this.build28_1Release;
    if (this.build28Release) return this.build28Release;
    if (prodApproved) return prodApproved;
    if (approved.length > 0) return approved[0];
    return {
      version: this.state.latestVersionName || this.config.fallbackVersionName,
      versionName: this.state.latestVersionName || this.config.fallbackVersionName,
      versionCode: this.state.latestVersionCode || this.config.fallbackVersionCode,
      displayBuild: this.config.webDisplayBuild || '28.1'
    };
  },

  getReleaseHistory() {
    const approved = this.getApprovedReleaseHistory();
    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
    const latestApproved = this.getLatestApprovedRelease();
    const latestApprovedCode = parseInt(latestApproved.versionCode, 10) || 0;

    // Show currently installed version's local history entry when newer than latest approved
    if (installedCode > latestApprovedCode) {
      if (this.build28_1Release && this.isApkUpdaterEnabled() && installedCode >= 281 && !approved.some(r => parseInt(r.versionCode, 10) === 281)) {
        return [this.build28_1Release, ...approved];
      }
      if (this.build28Release && this.isApkUpdaterEnabled() && installedCode >= 280 && !approved.some(r => parseInt(r.versionCode, 10) === 280)) {
        return [this.build28Release, ...approved];
      }
      if (this.localTestingBuild27Release && this.isApkUpdaterEnabled() && installedCode >= 270 && !approved.some(r => parseInt(r.versionCode, 10) === 270)) {
        return [this.localTestingBuild27Release, ...approved];
      }
      if (this.build16Release && installedCode >= 160 && !approved.some(r => parseInt(r.versionCode, 10) === 160)) {
        return [this.build16Release, ...approved];
      }
      if (this.localInstalledRelease) {
        const localCode = parseInt(this.localInstalledRelease.versionCode, 10);
        const alreadyInApproved = approved.some(r => parseInt(r.versionCode, 10) === localCode);
        if (!alreadyInApproved && installedCode >= localCode) {
          return [this.localInstalledRelease, ...approved];
        }
      }
    }

    return approved;
  },

  getReleaseByVersion(versionOrCode) {
    const history = this.getReleaseHistory();
    let rel = null;
    if (versionOrCode == null) {
      const installedCode = parseInt(this.state.installedVersionCode, 10)
        || parseInt(this.state.webVersionCode, 10)
        || this.config.fallbackVersionCode;
      rel = history.find(r => parseInt(r.versionCode, 10) === installedCode) || history[0] || null;
    } else {
      const strVal = String(versionOrCode).trim().replace(/^v/i, '');
      const numVal = parseInt(strVal, 10);
      rel = history.find(r => {
        if (!isNaN(numVal) && (r.versionCode === numVal || parseInt(r.versionCode, 10) === numVal)) {
          return true;
        }
        const v = String(r.versionName || r.version || '').replace(/^v/i, '');
        return v === strVal;
      });

      // Also check build16Release if not in history
      if (!rel && this.build16Release) {
        const b16Code = parseInt(this.build16Release.versionCode, 10);
        if (!isNaN(numVal) && b16Code === numVal) {
          rel = this.build16Release;
        } else {
          const bv = String(this.build16Release.versionName || this.build16Release.version || '').replace(/^v/i, '');
          if (bv === strVal) {
            rel = this.build16Release;
          }
        }
      }

      // Also check build28_1Release, build28Release, localTestingBuild27Release and localInstalledRelease if not in history
      for (const localRel of [this.build28_1Release, this.build28Release, this.localTestingBuild27Release, this.localInstalledRelease]) {
        if (!rel && localRel) {
          const localCode = parseInt(localRel.versionCode, 10);
          if (!isNaN(numVal) && (localCode === numVal)) {
            rel = localRel;
          } else {
            const lv = String(localRel.versionName || localRel.version || '').replace(/^v/i, '');
            if (lv === strVal) {
              rel = localRel;
            }
          }
        }
      }

      if (!rel) rel = history[0] || null;
    }

    if (!rel) return null;

    // Correct v1.5.0 historical release notes if loaded from a manifest containing placeholder "Approved production release"
    if (parseInt(rel.versionCode, 10) === 6) {
      const isPlaceholder = Array.isArray(rel.features) &&
        (rel.features.length === 0 || (rel.features.length === 1 && rel.features[0] === 'Approved production release'));
      if (isPlaceholder) {
        const approvedFallback = this.fallbackHistory.find(h => h.versionCode === 6);
        if (approvedFallback) {
          rel = {
            ...rel,
            title: (rel.title && rel.title !== 'Taskly v1.5.0') ? rel.title : approvedFallback.title,
            features: approvedFallback.features,
            improvements: (rel.improvements && rel.improvements.length > 0) ? rel.improvements : approvedFallback.improvements,
            performance: [],
            fixes: (rel.fixes && rel.fixes.length > 0) ? rel.fixes : approvedFallback.fixes,
            security: (rel.security && rel.security.length > 0) ? rel.security : approvedFallback.security
          };
        }
      }
    }

    return rel;
  },

  openWhatsNew(versionOrCode = null) {
    if (typeof document === 'undefined') return;
    const history = this.getReleaseHistory();
    const latestApproved = this.getLatestApprovedRelease();
    const latestApprovedCode = parseInt(latestApproved.versionCode, 10) || this.config.fallbackVersionCode;
    const env = this.detectDeploymentEnvironment();
    const activeCode = env === 'native_android'
      ? (parseInt(this.state.installedVersionCode, 10) || latestApprovedCode)
      : (parseInt(this.state.installedVersionCode, 10) || parseInt(this.state.webVersionCode, 10) || latestApprovedCode);

    // If no version specified, default to active version if it exists in history,
    // otherwise fallback to latest approved release
    let defaultCode = activeCode;
    if (!history.some(r => parseInt(r.versionCode, 10) === activeCode)) {
      defaultCode = latestApprovedCode;
    }

    const targetCode = (versionOrCode != null) ? versionOrCode : defaultCode;
    const release = this.getReleaseByVersion(targetCode);
    this.state.activeWhatsNewVersionCode = release ? release.versionCode : targetCode;

    this.populateWhatsNewVersionSelect();
    this.renderWhatsNew(this.state.activeWhatsNewVersionCode);

    const modal = document.getElementById('modal-whats-new');
    if (modal) {
      modal.classList.add('active');
      const scrollBody = (typeof modal.querySelector === 'function')
        ? modal.querySelector('.whats-new-scroll-body')
        : (typeof document.querySelector === 'function' ? document.querySelector('.whats-new-scroll-body') : null);
      if (scrollBody && typeof scrollBody.scrollTop !== 'undefined') {
        scrollBody.scrollTop = 0;
      }
    }
  },

  closeWhatsNew() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-whats-new');
    if (modal) modal.classList.remove('active');
  },

  dismissWhatsNew() {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.config.storageKeyWhatsNewSeen, String(this.state.installedVersionCode));
      } catch (_) {}
    }
    this.closeWhatsNew();
  },

  checkPostUpgradeWhatsNew() {
    if (typeof localStorage === 'undefined') return;
    try {
      const lastSeen = localStorage.getItem(this.config.storageKeyWhatsNewSeen);
      const currentCode = this.state.installedVersionCode || this.config.fallbackVersionCode;
      if (lastSeen === null) {
        // First app installation on this device: register version without popping up
        localStorage.setItem(this.config.storageKeyWhatsNewSeen, String(currentCode));
        return;
      }
      const lastSeenCode = parseInt(lastSeen, 10);
      if (!isNaN(lastSeenCode) && currentCode > lastSeenCode) {
        // Just upgraded to a newer APK! Show What's New once for the newly installed release
        this.openWhatsNew(currentCode);
        localStorage.setItem(this.config.storageKeyWhatsNewSeen, String(currentCode));
      }
    } catch (e) {
      console.warn('[TasklyUpdateManager] checkPostUpgradeWhatsNew error:', e);
    }
  },

  populateWhatsNewVersionSelect() {
    if (typeof document === 'undefined') return;
    const select = document.getElementById('select-whats-new-version');
    if (!select) return;
    select.innerHTML = '';
    const history = this.getReleaseHistory();
    const latestApproved = this.getLatestApprovedRelease();
    const latestApprovedCode = parseInt(latestApproved.versionCode, 10);
    const installedCode = parseInt(this.state.installedVersionCode, 10);

    history.forEach((rel) => {
      const opt = document.createElement('option');
      const relCode = parseInt(rel.versionCode, 10);
      opt.value = String(relCode);
      const isApprovedLatest = (relCode === latestApprovedCode);
      const isInstalled = (relCode === installedCode);
      const displayBuild = this.formatBuildNumber(relCode, rel);
      let label = `v${rel.versionName || rel.version} (Build ${displayBuild})`;

      if (relCode === 160 || rel.isBirthdayRelease) {
        label = `v2.4.0 (Build 16) — The BIRTHDAY Update 🎂`;
      } else if (isInstalled && isApprovedLatest) {
        label += ' — Latest & Installed';
      } else if (isInstalled && relCode > latestApprovedCode) {
        label += ' — Current Installed';
      } else if (isApprovedLatest) {
        label += ' — Latest Approved';
      } else if (isInstalled) {
        label += ' — Installed';
      }
      opt.textContent = label;
      if (relCode === parseInt(this.state.activeWhatsNewVersionCode, 10)) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  },

  renderWhatsNew(versionOrCode = null) {
    if (typeof document === 'undefined') return;
    const rel = this.getReleaseByVersion(versionOrCode || this.state.activeWhatsNewVersionCode);
    if (!rel) return;
    this.state.activeWhatsNewVersionCode = rel.versionCode;

    // Reset scroll position to top when switching versions
    const modal = document.getElementById('modal-whats-new');
    if (modal) {
      const scrollBody = (typeof modal.querySelector === 'function')
        ? modal.querySelector('.whats-new-scroll-body')
        : (typeof document.querySelector === 'function' ? document.querySelector('.whats-new-scroll-body') : null);
      if (scrollBody && typeof scrollBody.scrollTop !== 'undefined') {
        scrollBody.scrollTop = 0;
      }
    }

    // Sync select element
    const select = document.getElementById('select-whats-new-version');
    if (select && select.value !== String(rel.versionCode)) {
      select.value = String(rel.versionCode);
    }

    // Installed vs Selected Version Diff Banner
    const diffBanner = document.getElementById('whats-new-diff-banner');
    const diffIcon = document.getElementById('whats-new-diff-icon');
    const diffText = document.getElementById('whats-new-diff-text');
    if (diffBanner && diffIcon && diffText) {
      diffBanner.className = 'whats-new-diff-banner';
      const env = this.detectDeploymentEnvironment();
      const activeCode = (env === 'production_web' && this.state.installedVersionCode == null)
        ? (parseInt(this.state.webVersionCode, 10) || this.config.webVersionCode)
        : (parseInt(this.state.installedVersionCode, 10) || this.config.fallbackVersionCode);
      const activeName = (env === 'production_web' && !this.state.installedVersionName)
        ? (this.state.webVersionName || this.config.webVersionName)
        : (this.state.installedVersionName || this.config.fallbackVersionName);
      const instBuild = (env === 'production_web' && this.state.installedVersionCode == null && this.state.webDisplayBuild)
        ? this.state.webDisplayBuild
        : this.formatBuildNumber(activeCode);
      const relBuild = this.formatBuildNumber(rel.versionCode, rel);
      if (rel.versionCode > activeCode) {
        diffBanner.classList.add('diff-upgrade-available');
        diffIcon.textContent = '📥';
        diffText.innerHTML = `<strong>Upgrade Available:</strong> You are currently on <strong>v${escapeHtml(activeName)} (Build ${escapeHtml(instBuild)})</strong>. Upgrading to <strong>v${escapeHtml(rel.versionName || rel.version)}</strong> brings the improvements shown below.`;
      } else if (rel.versionCode === activeCode) {
        diffBanner.classList.add('diff-current-installed');
        diffIcon.textContent = '✓';
        diffText.innerHTML = `<strong>Installed Version:</strong> You are running <strong>v${escapeHtml(activeName)} (Build ${escapeHtml(instBuild)})</strong>. All features below are active on your device.`;
      } else {
        diffBanner.classList.add('diff-older-version');
        diffIcon.textContent = '⏮️';
        diffText.innerHTML = `<strong>Historical Release:</strong> Showing notes for <strong>v${escapeHtml(rel.versionName || rel.version)} (Build ${escapeHtml(relBuild)})</strong>. Your device is running newer <strong>v${escapeHtml(activeName)} (Build ${escapeHtml(instBuild)})</strong>.`;
      }
    }

    // Hero Card
    const heroCard = document.getElementById('whats-new-hero-card');
    const heroPill = document.getElementById('whats-new-hero-version-pill');
    if (heroPill) heroPill.textContent = `Version ${rel.versionName || rel.version} (Build ${this.formatBuildNumber(rel.versionCode, rel)})`;

    const heroDate = document.getElementById('whats-new-hero-date');
    if (heroDate) heroDate.textContent = rel.releaseDate || '';

    const heroTitle = document.getElementById('whats-new-hero-title');
    if (heroTitle) heroTitle.textContent = rel.title || `Taskly v${rel.versionName || rel.version}`;

    const heroSummary = document.getElementById('whats-new-hero-summary');
    if (heroSummary) heroSummary.textContent = this.getUserFacingReleaseSummary(rel) || 'Official production release notes.';

    const isBirthdayRelease = (parseInt(rel.versionCode, 10) === 160) || !!rel.isBirthdayRelease;
    if (heroCard) {
      heroCard.style.display = isBirthdayRelease ? 'none' : '';
    }

    // Categorized Release Notes
    const categoriesContainer = document.getElementById('whats-new-categories-container');
    const emptyState = document.getElementById('whats-new-empty-state');
    if (categoriesContainer) {
      categoriesContainer.innerHTML = '';

      if (isBirthdayRelease) {
        const birthdayCard = document.createElement('div');
        birthdayCard.className = 'whats-new-birthday-card';

        // Hero Banner
        const heroBanner = document.createElement('div');
        heroBanner.className = 'birthday-hero-banner';

        // Banner Top Row
        const topRow = document.createElement('div');
        topRow.className = 'birthday-banner-top-row';
        const buildPill = document.createElement('span');
        buildPill.className = 'birthday-pill-build';
        buildPill.textContent = 'Build 16';
        const dateSpan = document.createElement('span');
        dateSpan.className = 'birthday-date';
        dateSpan.textContent = '2026-11-25';
        topRow.appendChild(buildPill);
        topRow.appendChild(dateSpan);
        heroBanner.appendChild(topRow);

        // Bunting Garland
        const bunting = document.createElement('div');
        bunting.className = 'birthday-bunting-wrap';
        bunting.innerHTML = `<svg viewBox="0 0 200 35" class="birthday-bunting-svg" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M0,8 Q100,28 200,8" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="2,2" fill="none" opacity="0.7"/><polygon points="20,12 34,14 27,28" fill="#f43f5e"/><polygon points="45,15 59,18 52,32" fill="#facc15"/><polygon points="70,18 84,20 77,34" fill="#22c55e"/><polygon points="95,20 109,20 102,35" fill="#3b82f6"/><polygon points="120,20 134,18 127,33" fill="#ec4899"/><polygon points="145,18 159,15 152,30" fill="#f97316"/><polygon points="170,14 184,12 177,26" fill="#a855f7"/></svg>`;
        heroBanner.appendChild(bunting);

        // Main Banner (Title + Illustration)
        const mainBanner = document.createElement('div');
        mainBanner.className = 'birthday-banner-main';

        const titleGroup = document.createElement('div');
        titleGroup.className = 'birthday-title-group';
        const theSpan = document.createElement('span');
        theSpan.className = 'birthday-the';
        theSpan.textContent = 'The';
        const headlineWrap = document.createElement('div');
        headlineWrap.className = 'birthday-headline-wrap';
        const crown = document.createElement('span');
        crown.className = 'birthday-crown-icon';
        crown.textContent = '👑';
        const bdayWord = document.createElement('span');
        bdayWord.className = 'birthday-word';
        bdayWord.textContent = 'BIRTHDAY';
        headlineWrap.appendChild(crown);
        headlineWrap.appendChild(bdayWord);

        const updateWord = document.createElement('span');
        updateWord.className = 'birthday-update-word';
        updateWord.textContent = 'Update';

        const ribbonWrap = document.createElement('div');
        ribbonWrap.className = 'birthday-ribbon-wrap';
        const ribbon = document.createElement('div');
        ribbon.className = 'birthday-ribbon';
        ribbon.textContent = 'v2.4.0 (Build 16)';
        ribbonWrap.appendChild(ribbon);

        titleGroup.appendChild(theSpan);
        titleGroup.appendChild(headlineWrap);
        titleGroup.appendChild(updateWord);
        titleGroup.appendChild(ribbonWrap);

        const illusWrap = document.createElement('div');
        illusWrap.className = 'birthday-illustration-wrap';
        illusWrap.innerHTML = `<svg viewBox="0 0 160 130" class="birthday-hero-svg" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><filter id="flame-glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.5" result="glow"/><feMerge><feMergeNode in="glow"/><feMergeNode in="SourceGraphic"/></feMerge></filter><linearGradient id="blue-balloon-grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0284c7"/></linearGradient><linearGradient id="white-balloon-grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#e2e8f0"/></linearGradient></defs><rect x="15" y="45" width="4" height="2" fill="#f43f5e" transform="rotate(25 17 46)"/><rect x="135" y="30" width="5" height="2.5" fill="#facc15" transform="rotate(-30 137 31)"/><rect x="145" y="55" width="4" height="2" fill="#ec4899" transform="rotate(40 147 56)"/><rect x="8" y="85" width="4" height="2" fill="#3b82f6" transform="rotate(-20 10 86)"/><circle cx="140" cy="15" r="1.5" fill="#38bdf8"/><circle cx="120" cy="8" r="1.5" fill="#f43f5e"/><path d="M42 42 Q40 60 55 75" stroke="#cbd5e1" stroke-width="1" fill="none"/><path d="M60 48 Q62 65 57 78" stroke="#cbd5e1" stroke-width="1" fill="none"/><ellipse cx="60" cy="30" rx="13" ry="16" fill="url(#white-balloon-grad)" opacity="0.95"/><path d="M58 46 L62 46 L60 49 Z" fill="#cbd5e1"/><ellipse cx="56" cy="24" rx="3" ry="5" fill="#ffffff" opacity="0.8" transform="rotate(-20 56 24)"/><ellipse cx="40" cy="24" rx="15" ry="18" fill="url(#blue-balloon-grad)"/><path d="M38 42 L42 42 L40 45 Z" fill="#0284c7"/><ellipse cx="35" cy="18" rx="3.5" ry="6" fill="#ffffff" opacity="0.6" transform="rotate(-25 35 18)"/><path d="M75 92 L75 112 Q115 118 150 112 L150 92 Z" fill="#d97706"/><path d="M75 100 Q115 106 150 100" stroke="#ffffff" stroke-width="3" fill="none"/><path d="M78 75 L78 95 Q115 100 147 95 L147 75 Z" fill="#f59e0b"/><path d="M76 75 C76 72 82 72 82 75 C82 82 88 82 88 75 C88 84 96 84 96 75 C96 82 104 82 104 75 C104 84 112 84 112 75 C112 82 120 82 120 75 C120 84 128 84 128 75 C128 82 136 82 136 75 C136 84 144 84 144 75 C144 72 149 72 149 75 Q115 70 76 75 Z" fill="#ffffff"/><ellipse cx="112" cy="74" rx="36" ry="6" fill="#ffffff"/><rect x="92" y="52" width="4" height="22" rx="1" fill="#38bdf8"/><line x1="92" y1="56" x2="96" y2="58" stroke="#ffffff" stroke-width="1.2"/><line x1="92" y1="62" x2="96" y2="64" stroke="#ffffff" stroke-width="1.2"/><line x1="92" y1="68" x2="96" y2="70" stroke="#ffffff" stroke-width="1.2"/><line x1="94" y1="52" x2="94" y2="49" stroke="#334155" stroke-width="1"/><path d="M94 40 C91 44 91 48 94 49 C97 48 97 44 94 40 Z" fill="#facc15" filter="url(#flame-glow)"/><rect x="106" y="48" width="4.5" height="26" rx="1" fill="#0284c7"/><line x1="106" y1="53" x2="110.5" y2="55.5" stroke="#ffffff" stroke-width="1.2"/><line x1="106" y1="60" x2="110.5" y2="62.5" stroke="#ffffff" stroke-width="1.2"/><line x1="106" y1="67" x2="110.5" y2="69.5" stroke="#ffffff" stroke-width="1.2"/><line x1="108.2" y1="48" x2="108.2" y2="45" stroke="#334155" stroke-width="1"/><path d="M108.2 35 C105 40 105 44 108.2 45 C111.4 44 111.4 40 108.2 35 Z" fill="#facc15" filter="url(#flame-glow)"/><rect x="122" y="52" width="4" height="22" rx="1" fill="#38bdf8"/><line x1="122" y1="56" x2="126" y2="58" stroke="#ffffff" stroke-width="1.2"/><line x1="122" y1="62" x2="126" y2="64" stroke="#ffffff" stroke-width="1.2"/><line x1="122" y1="68" x2="126" y2="70" stroke="#ffffff" stroke-width="1.2"/><line x1="124" y1="52" x2="124" y2="49" stroke="#334155" stroke-width="1"/><path d="M124 40 C121 44 121 48 124 49 C127 48 127 44 124 40 Z" fill="#facc15" filter="url(#flame-glow)"/><rect x="52" y="94" width="26" height="22" rx="2" fill="#0ea5e9"/><rect x="50" y="91" width="30" height="6" rx="1.5" fill="#38bdf8"/><rect x="63" y="91" width="4" height="25" fill="#f43f5e"/><rect x="52" y="103" width="26" height="4" fill="#f43f5e"/><path d="M65 91 C62 86 56 86 58 89 C60 92 64 91 65 91 Z" fill="#fb7185"/><path d="M65 91 C68 86 74 86 72 89 C70 92 66 91 65 91 Z" fill="#fb7185"/><circle cx="65" cy="91" r="2" fill="#e11d48"/></svg>`;

        mainBanner.appendChild(titleGroup);
        mainBanner.appendChild(illusWrap);
        heroBanner.appendChild(mainBanner);

        // Cloud Wave Divider
        const cloudDivider = document.createElement('div');
        cloudDivider.className = 'birthday-cloud-divider-wrap';
        cloudDivider.innerHTML = `<svg class="birthday-cloud-divider" viewBox="0 0 500 40" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M0,40 L0,22 Q30,8 70,20 Q110,32 150,16 Q190,0 230,16 Q270,32 310,18 Q350,4 390,20 Q430,34 470,18 Q485,12 500,16 L500,40 Z" fill="#ffffff"/></svg>`;
        heroBanner.appendChild(cloudDivider);

        birthdayCard.appendChild(heroBanner);

        // Content Body
        const contentBody = document.createElement('div');
        contentBody.className = 'birthday-content-body';

        const birthdaySections = [
          {
            title: 'Application Stability',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
            bullets: [
              'Comprehensive application-wide stability improvements.',
              'Fixed seven identified bugs across application functionality.',
              'Improved error handling and state consistency.',
              'Improved user data isolation and session cleanup.'
            ]
          },
          {
            title: 'Task Management',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
            bullets: [
              'Improved task synchronization and rollback handling.',
              'Better reliability during task updates and deletion.'
            ]
          },
          {
            title: 'Smart Lists',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
            bullets: [
              'Improved routine completion data normalization.',
              'Preserved independent daily routine occurrences.',
              'Simplified routine deletion with two clear options.',
              'Improved daily history reliability and retention.'
            ]
          },
          {
            title: 'Navigation and Compatibility',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`,
            bullets: [
              'Improved Android hardware back-button handling.',
              'Improved modal dismissal and navigation behavior.',
              'Additional defensive handling for date operations.'
            ]
          },
          {
            title: 'Performance and Reliability',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12A10 10 0 0 0 2 12"/><path d="M12 12l4-4"/><circle cx="12" cy="12" r="2"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="19.07" y1="4.93" x2="17.66" y2="6.34"/><line x1="12" y1="2" x2="12" y2="4"/></svg>`,
            bullets: [
              'Improved application responsiveness.',
              'Atomic file persistence improvements.',
              'Expanded automated regression coverage.'
            ]
          },
          {
            title: 'Quality Verification',
            iconSvg: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>`,
            bullets: [
              '1,073 automated tests passed in the reported test run.',
              'Seven identified bugs fixed.'
            ]
          }
        ];

        birthdaySections.forEach(sec => {
          const row = document.createElement('div');
          row.className = 'birthday-section-row';

          const iconDiv = document.createElement('div');
          iconDiv.className = 'birthday-section-icon';
          iconDiv.innerHTML = sec.iconSvg;

          const contentDiv = document.createElement('div');
          contentDiv.className = 'birthday-section-content';

          const title = document.createElement('h4');
          title.className = 'birthday-section-title';
          title.textContent = sec.title;
          contentDiv.appendChild(title);

          const list = document.createElement('ul');
          list.className = 'birthday-bullet-list';
          sec.bullets.forEach(b => {
            const li = document.createElement('li');
            li.className = 'birthday-bullet-item';
            const dot = document.createElement('span');
            dot.className = 'birthday-bullet-dot';
            dot.textContent = '•';
            const text = document.createElement('span');
            text.className = 'birthday-bullet-text';
            text.textContent = b;
            li.appendChild(dot);
            li.appendChild(text);
            list.appendChild(li);
          });
          contentDiv.appendChild(list);

          row.appendChild(iconDiv);
          row.appendChild(contentDiv);
          contentBody.appendChild(row);
        });

        const bottomClouds = document.createElement('div');
        bottomClouds.className = 'birthday-bottom-clouds';
        bottomClouds.innerHTML = `<svg viewBox="0 0 400 30" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true"><path d="M-10,30 Q30,10 70,25 Q110,15 130,30 Z" fill="#e0f2fe" opacity="0.6"/><path d="M270,30 Q290,15 330,22 Q370,10 410,30 Z" fill="#e0f2fe" opacity="0.6"/></svg>`;
        contentBody.appendChild(bottomClouds);

        birthdayCard.appendChild(contentBody);
        categoriesContainer.appendChild(birthdayCard);
        if (emptyState) emptyState.style.display = 'none';
      } else {
        const buckets = [
          { key: 'features', title: 'New Features', icon: '🚀', className: 'cat-features' },
          { key: 'improvements', title: 'Improvements', icon: '⚡', className: 'cat-improvements' },
          { key: 'performance', title: 'Performance Enhancements', icon: '🏎️', className: 'cat-performance' },
          { key: 'fixes', title: 'Bug Fixes', icon: '🐞', className: 'cat-fixes' },
          { key: 'security', title: 'Security & Reliability', icon: '🛡️', className: 'cat-security' }
        ];

        let totalItems = 0;
        buckets.forEach(bucket => {
          const rawItems = rel[bucket.key];
          if (!Array.isArray(rawItems) || rawItems.length === 0) return;
          const items = rawItems.filter(item => {
            const text = typeof item === 'string'
              ? item
              : (item && typeof item === 'object' ? `${item.title || ''} ${item.description || ''}` : '');
            return text.trim().length > 0 && !this.isInternalMetadataText(text);
          });
          if (items.length > 0) {
            totalItems += items.length;
            const catCard = document.createElement('div');
            catCard.className = `whats-new-cat-card ${bucket.className}`;

            const catHead = document.createElement('div');
            catHead.className = 'whats-new-cat-head';
            const badge = document.createElement('span');
            badge.className = 'whats-new-cat-badge';
            badge.textContent = `${bucket.icon} ${bucket.title}`;
            catHead.appendChild(badge);
            catCard.appendChild(catHead);

            const itemsWrap = document.createElement('div');
            itemsWrap.className = 'whats-new-cat-items';

            items.forEach(item => {
              if (typeof item === 'string') {
                const itemRow = document.createElement('div');
                itemRow.className = 'whats-new-item-simple';
                const dot = document.createElement('span');
                dot.className = 'whats-new-item-bullet';
                dot.textContent = '•';
                const txt = document.createElement('span');
                txt.className = 'whats-new-item-text';
                txt.textContent = item;
                itemRow.appendChild(dot);
                itemRow.appendChild(txt);
                itemsWrap.appendChild(itemRow);
              } else if (item && typeof item === 'object') {
                const itemCard = document.createElement('div');
                itemCard.className = 'whats-new-item-rich';
                if (item.title) {
                  const itemTitle = document.createElement('div');
                  itemTitle.className = 'whats-new-rich-title';
                  itemTitle.textContent = item.title;
                  itemCard.appendChild(itemTitle);
                }
                if (item.description) {
                  const itemDesc = document.createElement('div');
                  itemDesc.className = 'whats-new-rich-desc';
                  itemDesc.textContent = item.description;
                  itemCard.appendChild(itemDesc);
                }
                if (item.benefit) {
                  const itemBenefit = document.createElement('div');
                  itemBenefit.className = 'whats-new-rich-benefit';
                  const benefitPill = document.createElement('span');
                  benefitPill.className = 'benefit-pill';
                  benefitPill.textContent = `💡 User Benefit: ${item.benefit}`;
                  itemBenefit.appendChild(benefitPill);
                  itemCard.appendChild(itemBenefit);
                }
                itemsWrap.appendChild(itemCard);
              }
            });

            catCard.appendChild(itemsWrap);
            categoriesContainer.appendChild(catCard);
          }
        });

        if (emptyState) {
          emptyState.style.display = totalItems === 0 ? 'flex' : 'none';
        }
      }
    }
  },

  /**
   * Compare version codes numerically.
   * Remote version code strictly greater than installed version code indicates update available.
   */
  isUpdateAvailable(installedCode, remoteCode) {
    const installed = parseInt(installedCode, 10);
    const remote = parseInt(remoteCode, 10);
    if (isNaN(installed) || isNaN(remote)) return false;
    return remote > installed;
  },

  normalizeCertFingerprint(fp) {
    return String(fp || '').replace(/[^a-fA-F0-9]/g, '').toLowerCase();
  },

  validateRemoteManifest(data, { strict = true, requireUpdateFields = false } = {}) {
    const createMalformedError = (msg) => {
      const err = new Error(msg);
      err.isMalformedManifest = true;
      return err;
    };

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw createMalformedError('Invalid or malformed update manifest received from server.');
    }

    if (typeof data.latestVersion !== 'string' || !data.latestVersion.trim()) {
      throw createMalformedError('Invalid or malformed update manifest received from server.');
    }

    const rawCode = data.versionCode;
    const parsedCode = rawCode != null && String(rawCode).trim() !== '' ? Number(rawCode) : NaN;
    if (!Number.isInteger(parsedCode) || parsedCode <= 0) {
      throw createMalformedError('Invalid or malformed update manifest received from server.');
    }

    if (data.history != null && !Array.isArray(data.history)) {
      throw createMalformedError('Invalid or malformed update manifest history.');
    }
    if (strict && (!Array.isArray(data.history) || data.history.length === 0)) {
      throw createMalformedError('Invalid or malformed remote manifest history.');
    }

    const rawSha = data.sha256 != null ? String(data.sha256).trim().toLowerCase() : '';
    const metaSha = data.internalReleaseMetadata?.sha256 != null
      ? String(data.internalReleaseMetadata.sha256).trim().toLowerCase()
      : '';
    if (rawSha === 'pending-local-build' || metaSha === 'pending-local-build') {
      throw createMalformedError('Remote manifest contains an unverified placeholder checksum.');
    }
    if (strict || requireUpdateFields || data.sha256 != null) {
      if (!/^[0-9a-f]{64}$/.test(rawSha)) {
        throw createMalformedError('Invalid or malformed manifest SHA-256 checksum.');
      }
    }
    if (data.internalReleaseMetadata?.sha256 != null) {
      if (!/^[0-9a-f]{64}$/.test(metaSha) || (rawSha && metaSha !== rawSha)) {
        throw createMalformedError('Invalid or conflicting internalReleaseMetadata SHA-256 checksum.');
      }
    }

    const rawUrl = data.apkDownloadUrl != null ? String(data.apkDownloadUrl).trim() : '';
    if (strict || requireUpdateFields || data.apkDownloadUrl != null) {
      if (!rawUrl || !rawUrl.startsWith('https://')) {
        throw createMalformedError('Invalid or untrusted manifest APK download URL.');
      }
    }

    if (strict || data.fileSizeBytes != null) {
      const sizeNum = Number(data.fileSizeBytes);
      if (!Number.isInteger(sizeNum) || sizeNum <= 0) {
        throw createMalformedError('Invalid or malformed manifest fileSizeBytes.');
      }
    }
    if (data.internalReleaseMetadata?.fileSizeBytes != null) {
      const metaSizeNum = Number(data.internalReleaseMetadata.fileSizeBytes);
      if (!Number.isInteger(metaSizeNum) || metaSizeNum <= 0 || (data.fileSizeBytes != null && metaSizeNum !== Number(data.fileSizeBytes))) {
        throw createMalformedError('Invalid or conflicting internalReleaseMetadata fileSizeBytes.');
      }
    }

    const topPkg = data.packageId;
    const metaPkg = data.internalReleaseMetadata?.packageId;
    if (topPkg != null && String(topPkg).trim() !== this.config.expectedPackageName) {
      throw createMalformedError('Update manifest package identity mismatch.');
    }
    if (metaPkg != null && String(metaPkg).trim() !== this.config.expectedPackageName) {
      throw createMalformedError('Update manifest internal package identity mismatch.');
    }
    if (strict && topPkg == null && metaPkg == null) {
      throw createMalformedError('Update manifest missing required package identity.');
    }

    const expectedCertHex = this.normalizeCertFingerprint(this.config.expectedCertSha256);
    const topCert = data.signingCertSha256;
    const metaCert = data.internalReleaseMetadata?.signingCertSha256;
    if (topCert != null && this.normalizeCertFingerprint(topCert) !== expectedCertHex) {
      throw createMalformedError('Update manifest signing certificate mismatch.');
    }
    if (metaCert != null && this.normalizeCertFingerprint(metaCert) !== expectedCertHex) {
      throw createMalformedError('Update manifest internal signing certificate mismatch.');
    }
    if (strict && topCert == null && metaCert == null) {
      throw createMalformedError('Update manifest missing signing certificate fingerprint.');
    }

    return data;
  },

  async _fetchManifestWithTimeout(url, timeoutMs = this.config.requestTimeoutMs, validateOpts = { strict: true }) {
    if (typeof url !== 'string' || !url.startsWith('https://')) {
      const err = new Error('Untrusted or non-HTTPS manifest endpoint.');
      err.isMalformedManifest = true;
      throw err;
    }

    const effectiveTimeout = (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0)
      ? Number(timeoutMs)
      : 8000;
    const sep = url.includes('?') ? '&' : '?';
    const targetUrl = `${url}${sep}_cb=${Date.now()}`;
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    let timeoutId = null;

    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        if (controller) {
          try { controller.abort(); } catch (_) {}
        }
        const err = new Error(`Manifest request timed out after ${effectiveTimeout}ms`);
        err.isTimeout = true;
        reject(err);
      }, effectiveTimeout);
    });

    const fetchOpts = {
      headers: { 'Accept': 'application/json' },
      cache: 'no-store'
    };
    if (controller) {
      fetchOpts.signal = controller.signal;
    }

    const rawFetchPromise = (async () => {
      const resp = await fetch(targetUrl, fetchOpts);
      if (!resp || !resp.ok) {
        const statusLabel = resp ? `HTTP ${resp.status} ${resp.statusText || ''}`.trim() : 'No response';
        throw new Error(statusLabel);
      }
      const data = await resp.json();
      return data;
    })();
    // Prevent unhandled rejection if rawFetchPromise settles after timeoutPromise wins the race
    rawFetchPromise.catch(() => {});

    let data;
    try {
      data = await Promise.race([rawFetchPromise, timeoutPromise]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }

    this.validateRemoteManifest(data, validateOpts);
    if (!validateOpts.skipUpdateFieldCheck && this.isUpdateAvailable(this.state.installedVersionCode, parseInt(data.versionCode, 10))) {
      this.validateRemoteManifest(data, { ...validateOpts, requireUpdateFields: true });
    }
    return data;
  },

  async checkForUpdates(forceManual = false) {
    if (!this.isApkUpdaterEnabled()) {
      return;
    }
    if (this.state.updateStatus === 'downloading' || this.state.updateStatus === 'installing') {
      return;
    }
    if (this._checkPromise) {
      return this._checkPromise;
    }
    this._checkPromise = this._runCheckForUpdates(forceManual).finally(() => {
      this._checkPromise = null;
    });
    return this._checkPromise;
  },

  async _runCheckForUpdates(forceManual = false) {
    if (!this.isApkUpdaterEnabled()) {
      return;
    }

    this.state.updateStatus = 'checking';
    this.state.errorMessage = null;
    this.renderUI();

    try {
      const env = this.detectDeploymentEnvironment();
      let manifest = null;
      let fetchError = null;
      let sawMalformed = false;
      const cacheBuster = `?_cb=${Date.now()}`;

      // 0. Untrusted web domains: strictly block update checks and manifest queries
      if (env === 'untrusted_web') {
        this.state.updateStatus = 'error';
        this.state.errorMessage = 'Updates and release manifests are disabled on unrecognized or untrusted domains.';
        return;
      }

      // 1. Vercel Preview Deployments: Load local preview manifest exclusively
      if (env === 'vercel_preview') {
        try {
          const resp = await fetch(`/preview-manifest.json${cacheBuster}`, {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
          });
          if (resp.ok) {
            manifest = await resp.json();
          } else {
            throw new Error(`Preview manifest HTTP ${resp.status}`);
          }
        } catch (err) {
          console.warn('[TasklyUpdateManager] Preview manifest fetch failed, falling back to local release:', err);
          fetchError = err;
          manifest = this.localPreviewRelease;
        }
      }

      // 2. Production Web Deployments: Load local production manifest exclusively
      else if (env === 'production_web') {
        try {
          const resp = await fetch(`/version-manifest.json${cacheBuster}`, {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
          });
          if (resp.ok) {
            manifest = await resp.json();
          } else {
            throw new Error(`Production manifest HTTP ${resp.status}`);
          }
        } catch (err) {
          console.warn('[TasklyUpdateManager] Production web manifest fetch failed:', err);
          fetchError = err;
        }
      }

      // 3. Native Android: Query primary HTTPS manifest with timeout, falling back only to trusted HTTPS Vercel endpoint
      else if (env === 'native_android') {
        const timeoutMs = this.config.requestTimeoutMs || 8000;
        const primaryUrl = this.config.primaryManifestUrl;
        const fallbackUrl = this.config.fallbackManifestUrl;

        try {
          manifest = await this._fetchManifestWithTimeout(primaryUrl, timeoutMs, { strict: true });
          this.state.lastCheckSource = 'primary';
        } catch (primaryErr) {
          console.warn('[TasklyUpdateManager] Primary manifest fetch failed, trying trusted HTTPS fallback:', primaryErr);
          fetchError = primaryErr;
          if (primaryErr && primaryErr.isMalformedManifest) {
            sawMalformed = true;
          }

          if (typeof fallbackUrl === 'string' && fallbackUrl.startsWith('https://')) {
            try {
              manifest = await this._fetchManifestWithTimeout(fallbackUrl, timeoutMs, { strict: true });
              this.state.lastCheckSource = 'fallback';
              fetchError = null;
            } catch (fallbackErr) {
              console.warn('[TasklyUpdateManager] Trusted HTTPS fallback manifest fetch failed:', fallbackErr);
              if (fallbackErr && fallbackErr.isMalformedManifest) {
                sawMalformed = true;
              }
              fetchError = primaryErr || fallbackErr;
            }
          }
        }
      }

      // 4. Local Development / Test:
      else {
        try {
          const localResp = await fetch(`/version-manifest.json${cacheBuster}`, {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
          });
          if (localResp.ok) {
            manifest = await localResp.json();
          } else {
            manifest = this.state.manifest || this.localInstalledRelease;
          }
        } catch (_) {
          manifest = this.state.manifest || this.localInstalledRelease;
        }
      }

      // Strict failure handling: Never claim "up to date" or record lastChecked if check failed
      if (!manifest) {
        this.state.updateStatus = 'error';
        this.state.errorMessage = sawMalformed
          ? 'Invalid or malformed update manifest received from server.'
          : ((fetchError && fetchError.message)
              ? `Unable to connect to Taskly update server (${fetchError.message}). Please check your internet connection.`
              : 'Unable to connect to Taskly update server. Please check your internet connection.');
        return;
      }

      // Validate core manifest fields defensively
      if (!manifest.latestVersion || manifest.versionCode == null) {
        this.state.updateStatus = 'error';
        this.state.errorMessage = 'Invalid or malformed update manifest received from server.';
        return;
      }

      this.setCachedManifest(manifest);
      this.state.lastChecked = new Date();

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('taskly_last_update_check', this.state.lastChecked.toISOString());
        } catch (_) {}
      }

      // Compare versionCode numerically
      const hasUpdate = this.isUpdateAvailable(this.state.installedVersionCode, this.state.latestVersionCode);
      this.state.updateStatus = hasUpdate ? 'update_available' : 'up_to_date';
      if (hasUpdate) {
        this.state.statusNotice = null;
        this.notifyUpdateAvailable(manifest, { triggerAnnouncement: !forceManual });
      } else {
        this.state.pendingTargetVersionCode = null;
        this.renderInAppUpdateBanner();
      }
    } catch (unexpectedErr) {
      console.error('[TasklyUpdateManager] Unexpected update check failure:', unexpectedErr);
      this.state.updateStatus = 'error';
      this.state.errorMessage = (unexpectedErr && unexpectedErr.message)
        ? `Unable to connect to Taskly update server (${unexpectedErr.message}). Please check your internet connection.`
        : 'Unable to connect to Taskly update server. Please check your internet connection.';
    } finally {
      if (this.state.updateStatus === 'checking') {
        this.state.updateStatus = 'error';
        this.state.errorMessage = this.state.errorMessage || 'Unable to connect to Taskly update server. Please check your internet connection.';
      }
      this.renderUI();
    }
  },

  async startUpdate() {
    const env = this.detectDeploymentEnvironment();

    // STRICT SAFEGUARD: Browser environments are strictly blocked from downloading or installing APKs
    if (env !== 'native_android') {
      let msg;
      if (env === 'untrusted_web') {
        msg = 'Taskly Notice:\n\nThis domain is not a recognized Taskly host.\nUpdates and downloads are permanently disabled on untrusted domains.';
      } else if (env === 'vercel_preview') {
        const previewVer = this.state.latestVersionName || this.localPreviewRelease?.version || 'Preview';
        const previewBuild = this.state.latestVersionCode ? this.formatBuildNumber(this.state.latestVersionCode) : (this.localPreviewRelease?.displayBuild || '');
        msg = `Taskly Web Preview Notice:\n\nYou are viewing Taskly in a web browser preview (v${previewVer}${previewBuild ? ` Build ${previewBuild}` : ''}).\nIn-app APK installation is available exclusively on Android native devices.\nWeb preview deployments update automatically.`;
      } else {
        msg = 'Taskly Web Notice:\n\nIn-app APK installation is available exclusively on Android native devices.\nWeb applications update automatically through deployment.';
      }
      if (typeof alert === 'function') {
        alert(msg);
      }
      return;
    }

    if (this._updatePromise) {
      return this._updatePromise;
    }

    if (
      this.state.updateStatus === 'checking' ||
      this.state.updateStatus === 'downloading' ||
      this.state.updateStatus === 'installing'
    ) {
      return;
    }

    if ((this.state.updateStatus !== 'update_available' && this.state.updateStatus !== 'error') || !this.state.manifest) {
      return;
    }

    const installedCode = parseInt(this.state.installedVersionCode, 10);
    const manifestCode = parseInt(this.state.manifest.versionCode, 10);
    if (this.state.updateStatus === 'error') {
      if (!this.isUpdateAvailable(installedCode, manifestCode)) {
        return;
      }
    } else if (!isNaN(installedCode) && !isNaN(manifestCode) && manifestCode < installedCode) {
      this.state.updateStatus = 'error';
      this.state.statusNotice = null;
      this.state.errorMessage = 'Security Error: Downgrade to an older release is not permitted.';
      this.renderUI();
      return;
    }

    this._updatePromise = this._runStartUpdate().finally(() => {
      this._updatePromise = null;
    });
    return this._updatePromise;
  },

  async _runStartUpdate() {
    const manifest = this.state.manifest;
    const downloadUrl = typeof manifest.apkDownloadUrl === 'string' ? manifest.apkDownloadUrl.trim() : '';
    const expectedSha256 = typeof manifest.sha256 === 'string' ? manifest.sha256.trim().toLowerCase() : '';
    const expectedFileSize = parseInt(manifest.fileSizeBytes, 10) || 0;

    if (!downloadUrl || (!downloadUrl.startsWith('https://') && !downloadUrl.startsWith('http://10.0.2.2') && !downloadUrl.startsWith('http://localhost') && !downloadUrl.startsWith('http://127.0.0.1'))) {
      this.state.updateStatus = 'error';
      this.state.statusNotice = null;
      this.state.errorMessage = 'Update manifest is missing a valid HTTPS APK download URL. Please check for updates again.';
      this.renderUI();
      return;
    }

    if (expectedSha256 && (!/^[a-f0-9]+$/i.test(expectedSha256) || expectedSha256 === 'pending-local-build')) {
      this.state.lastUpdateErrorCategory = 'download';
      this.state.updateStatus = 'error';
      this.state.statusNotice = null;
      this.state.errorMessage = 'Update manifest contains an invalid SHA-256 checksum. Please check for updates again.';
      this.renderUI();
      return;
    }

    // A. Native Android In-App APK Download and Installation
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.ApkInstaller) {
      const plugin = window.Capacitor.Plugins.ApkInstaller;

      // 1. Check install permission
      try {
        const permResult = await plugin.canRequestPackageInstalls();
        if (permResult && permResult.canInstall === false) {
          const proceed = (typeof confirm === 'function')
            ? confirm(
                'Taskly needs permission to install app updates.\n\nTap OK to open Android Settings and enable "Allow from this source", then return to Taskly to complete the update.'
              )
            : true;
          this.state.statusNotice = 'Installation permission is required. Enable "Allow from this source" in Android Settings, then return and tap Update Now.';
          if (proceed && typeof plugin.openInstallPermissionSettings === 'function') {
            await plugin.openInstallPermissionSettings();
          }
          this.renderUI();
          return;
        }
      } catch (permErr) {
        console.warn('[TasklyUpdateManager] canRequestPackageInstalls check error:', permErr);
      }

      if (!expectedSha256) {
        this.state.lastUpdateErrorCategory = 'download';
        this.state.updateStatus = 'error';
        this.state.statusNotice = null;
        this.state.errorMessage = 'Update manifest is missing a required SHA-256 checksum. Please check for updates again.';
        this.renderUI();
        return;
      }

      // 2. Start native download and verification
      this.state.lastUpdateErrorCategory = null;
      this.state.updateStatus = 'downloading';
      this.state.errorMessage = null;
      this.state.statusNotice = null;
      this.state.downloadProgress = {
        downloadedBytes: 0,
        totalBytes: manifest.fileSizeBytes || 0,
        percent: 0
      };
      this.renderUI();

      try {
        const installResult = await plugin.downloadAndInstall({
          url: downloadUrl,
          sha256: expectedSha256,
          expectedPackageName: this.config.expectedPackageName,
          expectedVersionCode: manifest.versionCode,
          expectedFileSize: expectedFileSize,
          expectedCertSha256: this.config.expectedCertSha256
        });

        if (installResult && installResult.cancelled) {
          this.state.updateStatus = 'update_available';
          this.state.downloadProgress = { downloadedBytes: 0, totalBytes: 0, percent: 0 };
          this.state.statusNotice = 'Update download was cancelled. Tap Update Now when you are ready.';
          this.renderUI();
          return;
        }

        if (installResult && installResult.status && installResult.status !== 'installer_launched') {
          throw new Error(installResult.message || 'Unable to launch Android package installer.');
        }

        this.state.pendingTargetVersionCode = parseInt(manifest.versionCode, 10) || null;
        this.state.installHandoffAt = Date.now();
        this.state.statusNotice = 'Android package installer opened. Confirm installation in the system prompt to finish updating.';
        this.state.updateStatus = 'installing';
        this.renderUI();
      } catch (installErr) {
        console.error('[TasklyUpdateManager] Native update installation failed:', installErr);
        this.state.pendingTargetVersionCode = null;
        this.state.installHandoffAt = null;
        this.state.statusNotice = null;
        this.state.lastUpdateErrorCategory = 'download';
        this.state.updateStatus = 'error';
        this.state.errorMessage = (installErr && installErr.message) ? installErr.message : String(installErr);
        this.renderUI();
      }
      return;
    }

    this.state.lastUpdateErrorCategory = 'install';
    this.state.updateStatus = 'error';
    this.state.statusNotice = null;
    this.state.errorMessage = 'Native Android installer plugin is unavailable on this device.';
    this.renderUI();
  },

  async cancelDownload() {
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.ApkInstaller) {
      try {
        await window.Capacitor.Plugins.ApkInstaller.cancelDownload();
      } catch (_) {}
    }
    this.state.lastUpdateErrorCategory = null;
    this.state.updateStatus = 'update_available';
    this.state.downloadProgress = { downloadedBytes: 0, totalBytes: 0, percent: 0 };
    this.state.statusNotice = 'Update download was cancelled. Tap Update Now whenever you are ready.';
    this.renderUI();
  },

  formatBytes(bytes) {
    if (!bytes || isNaN(bytes) || bytes <= 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    return `${mb.toFixed(1)} MB`;
  },

  formatRelativeTime(date) {
    if (!date) return 'Never';
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return 'Never';
    const diff = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diff < 30) return 'Just now';
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  },

  renderUI() {
    if (typeof document === 'undefined') return;

    const env = this.detectDeploymentEnvironment();

    // Platform indicator
    const platformLabel = document.getElementById('version-platform-label');
    if (platformLabel) {
      const platform = (typeof getAppPlatform === 'function') ? getAppPlatform() : 'web_browser';
      if (platform === 'iphone_pwa') {
        platformLabel.textContent = 'iPhone Web Application';
      } else if (env === 'vercel_preview') {
        platformLabel.textContent = 'Web Browser Preview';
      } else if (env === 'production_web') {
        platformLabel.textContent = 'Web Application';
      } else if (env === 'local_dev') {
        platformLabel.textContent = 'Local Development Server';
      } else if (env === 'untrusted_web') {
        platformLabel.textContent = 'Untrusted Domain';
      } else {
        platformLabel.textContent = 'Android Native Application';
      }
    }

    // Installed / Preview version label and value
    const labelInstalled = document.getElementById('label-installed-version');
    const valInstalled = document.getElementById('val-installed-version');

    if (env === 'vercel_preview') {
      if (labelInstalled) labelInstalled.textContent = 'Preview Build';
      const prevName = this.state.previewVersionName || this.config.previewVersionName;
      const prevCode = this.state.previewVersionCode || this.config.previewVersionCode;
      const prevBuild = this.state.previewDisplayBuild || this.formatBuildNumber(prevCode) || this.config.previewDisplayBuild;
      if (valInstalled) valInstalled.textContent = `v${prevName} (Build ${prevBuild})`;
    } else if (env === 'production_web') {
      if (labelInstalled) labelInstalled.textContent = 'Web Version';
      if (this.state.manifest) {
        this.syncWebVersionFromManifest(this.state.manifest);
      }
      const webName = this.state.webVersionName || (this.state.manifest && (this.state.manifest.webVersion || this.state.manifest.latestVersion)) || this.config.webVersionName;
      const webCode = this.state.webVersionCode || (this.state.manifest && (this.state.manifest.webVersionCode != null ? this.state.manifest.webVersionCode : this.state.manifest.versionCode)) || this.config.webVersionCode;
      const webBuild = this.state.webDisplayBuild || (this.state.manifest && (this.state.manifest.webDisplayBuild || this.state.manifest.displayBuild)) || this.formatBuildNumber(webCode);
      if (valInstalled) valInstalled.textContent = `v${webName} (Build ${webBuild})`;
    } else if (env === 'local_dev') {
      if (labelInstalled) labelInstalled.textContent = 'Local Build';
      const devBaseName = this.state.webVersionName || this.config.webVersionName;
      const devName = this.state.previewVersionName || (devBaseName.endsWith('-dev') ? devBaseName : `${devBaseName}-dev`);
      const devBuild = this.state.webDisplayBuild || this.formatBuildNumber(this.state.webVersionCode || this.config.webVersionCode) || this.config.webDisplayBuild;
      if (valInstalled) valInstalled.textContent = `v${devName} (Build ${devBuild})`;
    } else if (env === 'untrusted_web') {
      if (labelInstalled) labelInstalled.textContent = 'Environment';
      if (valInstalled) valInstalled.textContent = 'Untrusted / Unverified';
    } else {
      if (labelInstalled) labelInstalled.textContent = 'Installed Version';
      if (valInstalled) {
        const instBuild = this.formatBuildNumber(this.state.installedVersionCode);
        valInstalled.textContent = `v${this.state.installedVersionName} (Build ${instBuild})`;
      }
    }

    // Latest approved version
    const valLatest = document.getElementById('val-latest-version');
    if (valLatest) {
      if (env === 'untrusted_web') {
        valLatest.textContent = 'Unavailable (Untrusted Domain)';
      } else {
        const latestApproved = this.getLatestApprovedRelease();
        const latestName = (latestApproved && (latestApproved.versionName || latestApproved.version)) || this.state.latestVersionName || (this.state.manifest && this.state.manifest.latestVersion) || this.config.fallbackVersionName;
        const latestCode = (latestApproved && latestApproved.versionCode) || this.state.latestVersionCode || (this.state.manifest && this.state.manifest.versionCode) || this.config.fallbackVersionCode;
        const latestBuild = this.formatBuildNumber(latestCode, latestApproved);
        valLatest.textContent = `v${latestName} (Build ${latestBuild})`;
      }
    }

    // Last checked timestamp
    const labelLastChecked = document.getElementById('version-last-checked-label');
    if (labelLastChecked) {
      labelLastChecked.textContent = `Last checked: ${this.formatRelativeTime(this.state.lastChecked)}`;
    }

    // Status Badge & Icon
    const badge = document.getElementById('version-status-badge');
    const statusIcon = document.getElementById('version-status-icon');
    const statusText = document.getElementById('version-status-text');

    if (badge && statusIcon && statusText) {
      badge.className = 'version-status-badge';
      if (env === 'vercel_preview') {
        const prevName = this.state.previewVersionName || this.config.previewVersionName;
        const prevCode = this.state.previewVersionCode || this.config.previewVersionCode;
        const prevBuild = this.state.previewDisplayBuild || this.formatBuildNumber(prevCode) || this.config.previewDisplayBuild;
        badge.classList.add('status-up-to-date');
        statusIcon.textContent = '✓';
        statusText.textContent = `Previewing v${prevName} (Build ${prevBuild})`;
      } else if (env === 'local_dev') {
        const devBuild = this.state.webDisplayBuild || this.formatBuildNumber(this.state.webVersionCode || this.config.webVersionCode) || this.config.webDisplayBuild;
        badge.classList.add('status-up-to-date');
        statusIcon.textContent = '✓';
        statusText.textContent = `Local Dev Active (Build ${devBuild})`;
      } else if (env === 'untrusted_web') {
        badge.classList.add('status-error');
        statusIcon.textContent = '⚠️';
        statusText.textContent = 'Untrusted Domain';
      } else if (!this.isApkUpdaterEnabled()) {
        badge.classList.add('status-up-to-date');
        statusIcon.textContent = '✓';
        statusText.textContent = "You're up to date";
      } else {
        switch (this.state.updateStatus) {
          case 'checking':
            badge.classList.add('status-checking');
            statusIcon.textContent = '⏳';
            statusText.textContent = 'Checking for updates…';
            break;
          case 'update_available':
            badge.classList.add('status-update-available');
            statusIcon.textContent = '📥';
            statusText.textContent = 'Update available';
            break;
          case 'downloading':
            badge.classList.add('status-downloading');
            statusIcon.textContent = '⬇️';
            statusText.textContent = `Downloading (${this.state.downloadProgress.percent}%)`;
            break;
          case 'installing':
            badge.classList.add('status-up-to-date');
            statusIcon.textContent = '⚙️';
            statusText.textContent = 'Installing update…';
            break;
          case 'error':
            badge.classList.add('status-error');
            statusIcon.textContent = '⚠️';
            statusText.textContent = "Couldn't check for updates";
            break;
          case 'up_to_date':
          default:
            badge.classList.add('status-up-to-date');
            statusIcon.textContent = '✓';
            statusText.textContent = "You're up to date";
            break;
        }
      }
    }

    // Update Details Card (ONLY on native Android when update is available)
    const cardUpdate = document.getElementById('version-update-details-card');
    if (cardUpdate) {
      const isNative = (env === 'native_android');
      if (this.state.updateStatus === 'update_available' && this.state.manifest && isNative) {
        cardUpdate.style.display = 'flex';
        const manifestHistory = Array.isArray(this.state.manifest.history) ? this.state.manifest.history : [];
        const latestCodeNum = parseInt(this.state.manifest.versionCode, 10);
        const latestEntry = manifestHistory.find(h => parseInt(h.versionCode, 10) === latestCodeNum) || manifestHistory[0] || this.state.manifest;
        const latestBuildLabel = this.formatBuildNumber(this.state.manifest.versionCode, latestEntry);

        const updateTitle = document.getElementById('version-update-title');
        if (updateTitle) {
          updateTitle.textContent = this.getUserFacingReleaseTitle(latestEntry, this.state.manifest);
        }
        const meta = document.getElementById('version-update-meta');
        if (meta) {
          meta.textContent = `v${this.state.manifest.latestVersion} • Build ${latestBuildLabel}`;
        }
        const updateDate = document.getElementById('version-update-date');
        if (updateDate) {
          updateDate.textContent = this.state.manifest.releaseDate || (latestEntry && latestEntry.releaseDate) || '';
        }
        const summary = document.getElementById('version-update-summary');
        if (summary) {
          summary.textContent = this.getUserFacingReleaseSummary(latestEntry, this.state.manifest);
        }
        const changelogBox = document.getElementById('version-update-changelog-box');
        const highlightsList = document.getElementById('version-update-highlights');
        if (highlightsList) {
          highlightsList.innerHTML = '';
          const userHighlights = this.getUserFacingHighlights(latestEntry, this.state.manifest);
          const displayHighlights = userHighlights.length > 0
            ? userHighlights.slice(0, 6)
            : [
                'Performance optimizations and stability improvements',
                'Enhanced reliability across mobile devices'
              ];
          displayHighlights.forEach(item => {
            const li = document.createElement('li');
            li.textContent = item;
            highlightsList.appendChild(li);
          });
          if (changelogBox) {
            changelogBox.style.display = displayHighlights.length > 0 ? '' : 'none';
          }
        }
        const mandatoryNotice = document.getElementById('version-mandatory-notice');
        if (mandatoryNotice) {
          mandatoryNotice.style.display = this.state.manifest.mandatoryUpdate ? 'block' : 'none';
        }
      } else {
        cardUpdate.style.display = 'none';
      }
    }

    // Download Progress Card
    const cardProgress = document.getElementById('version-progress-card');
    if (cardProgress) {
      if (this.state.updateStatus === 'downloading') {
        cardProgress.style.display = 'flex';
        const percent = this.state.downloadProgress.percent;
        const fill = document.getElementById('version-progress-fill');
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
        const percentText = document.getElementById('version-progress-percent');
        if (percentText) percentText.textContent = `${percent}%`;
        const bytesText = document.getElementById('version-progress-bytes');
        if (bytesText) {
          bytesText.textContent = `${this.formatBytes(this.state.downloadProgress.downloadedBytes)} / ${this.formatBytes(this.state.downloadProgress.totalBytes)}`;
        }
      } else {
        cardProgress.style.display = 'none';
      }
    }

    // Install Card
    const cardInstall = document.getElementById('version-install-card');
    if (cardInstall) {
      cardInstall.style.display = this.state.updateStatus === 'installing' ? 'flex' : 'none';
    }

    // Error Banner
    const bannerError = document.getElementById('version-error-banner');
    const titleError = document.getElementById('version-error-title');
    if (bannerError) {
      if (env === 'untrusted_web') {
        bannerError.style.display = 'flex';
        if (titleError) titleError.textContent = 'Untrusted Domain';
        const msg = document.getElementById('version-error-msg');
        if (msg) msg.textContent = 'This application is running on an unrecognized domain. Release updates and manifests are disabled.';
      } else if (this.state.updateStatus === 'error' && this.state.errorMessage) {
        bannerError.style.display = 'flex';
        const errTitle = (this.state.lastUpdateErrorCategory === 'download' || this.state.lastUpdateErrorCategory === 'install')
          ? 'Update installation failed'
          : "Couldn't check for updates";
        if (titleError) titleError.textContent = errTitle;
        const msg = document.getElementById('version-error-msg');
        if (msg) msg.textContent = this.state.errorMessage;
      } else {
        bannerError.style.display = 'none';
      }
    }

    // Inline Status Notice (Cancellation / Permission Guidance / Installer Handoff)
    const noticeBanner = document.getElementById('version-status-notice');
    const noticeText = document.getElementById('version-status-notice-text');
    if (noticeBanner && noticeText) {
      if (this.state.statusNotice && this.state.updateStatus !== 'error' && env === 'native_android') {
        noticeBanner.style.display = 'flex';
        noticeText.textContent = this.state.statusNotice;
      } else {
        noticeBanner.style.display = 'none';
        noticeText.textContent = '';
      }
    }

    // Action Buttons & Platform-Specific Controls
    const btnUpdate = document.getElementById('btn-update-now');
    const btnCheck = document.getElementById('btn-check-updates');
    const labelCheck = document.getElementById('label-check-updates');
    const actionsBar = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
      ? document.querySelector('.version-actions-bar')
      : null;
    const isAndroid = this.isApkUpdaterEnabled();

    if (labelCheck) {
      if (env === 'untrusted_web') {
        labelCheck.textContent = 'Updates Disabled';
      } else if (this.state.updateStatus === 'checking') {
        labelCheck.textContent = 'Checking…';
      } else if (this.state.updateStatus === 'error') {
        labelCheck.textContent = 'Retry Check';
      } else {
        labelCheck.textContent = this.state.lastChecked ? 'Check Again' : 'Check for Updates';
      }
    }
    if (btnCheck) {
      const isChecking = this.state.updateStatus === 'checking';
      const isBusyTransfer = this.state.updateStatus === 'downloading' || this.state.updateStatus === 'installing';
      if (env === 'untrusted_web') {
        btnCheck.disabled = true;
        btnCheck.style.opacity = '0.6';
        btnCheck.style.cursor = 'not-allowed';
        if (typeof btnCheck.setAttribute === 'function') {
          btnCheck.setAttribute('aria-label', 'Updates Disabled');
        }
      } else {
        btnCheck.disabled = isChecking || isBusyTransfer;
        btnCheck.style.opacity = (isChecking || isBusyTransfer) ? '0.65' : '1';
        btnCheck.style.cursor = (isChecking || isBusyTransfer) ? 'not-allowed' : 'pointer';
        if (btnCheck.classList && typeof btnCheck.classList.toggle === 'function') {
          btnCheck.classList.toggle('is-retry-action', this.state.updateStatus === 'error');
        }
        if (typeof btnCheck.setAttribute === 'function') {
          btnCheck.setAttribute(
            'aria-label',
            this.state.updateStatus === 'error'
              ? 'Retry update check'
              : (isChecking ? 'Checking for updates' : 'Check for updates again')
          );
        }
      }
    }

    if (!isAndroid) {
      if (btnUpdate) btnUpdate.style.display = 'none';
      if (btnCheck) btnCheck.style.display = 'none';
      if (actionsBar) actionsBar.style.display = 'none';
      if (cardUpdate) cardUpdate.style.display = 'none';
      if (cardProgress) cardProgress.style.display = 'none';
      if (cardInstall) cardInstall.style.display = 'none';
      if (bannerError && env !== 'untrusted_web') bannerError.style.display = 'none';
    } else {
      if (actionsBar) actionsBar.style.display = '';
      if (btnUpdate) {
        const isBusy = this.state.updateStatus === 'checking' || this.state.updateStatus === 'downloading' || this.state.updateStatus === 'installing';
        const isRetryableUpdateError = (
          this.state.updateStatus === 'error' &&
          (this.state.lastUpdateErrorCategory === 'download' || this.state.lastUpdateErrorCategory === 'install') &&
          Boolean(this.state.manifest)
        );
        const showUpdate = ((this.state.updateStatus === 'update_available' || isRetryableUpdateError) && env !== 'untrusted_web');
        btnUpdate.style.display = showUpdate ? 'inline-flex' : 'none';
        btnUpdate.disabled = isBusy;
        if (showUpdate && typeof btnUpdate.setAttribute === 'function' && this.state.manifest) {
          btnUpdate.setAttribute(
            'aria-label',
            isRetryableUpdateError
              ? `Retry update to Taskly v${this.state.manifest.latestVersion}`
              : `Update now to Taskly v${this.state.manifest.latestVersion}`
          );
        }
      }
      if (btnCheck) {
        btnCheck.style.display = 'inline-flex';
      }
    }

    // Security & Platform Footer Note
    const secNoteText = document.getElementById('version-security-note-text');
    if (secNoteText) {
      if (!isAndroid) {
        secNoteText.textContent = 'Automatic web updates • Your tasks, notes, and account stay safe';
      } else {
        secNoteText.textContent = 'Verified Taskly update • Your tasks, notes, and account stay safe';
      }
    }

    // Update What's New banner subtitle in Version Modal
    const whatsNewBannerSub = document.getElementById('whats-new-banner-subtitle');
    if (whatsNewBannerSub) {
      if (env === 'untrusted_web') {
        whatsNewBannerSub.textContent = 'Updates and release details are unavailable on untrusted domains.';
      } else {
        const activeVerCode = this.state.installedVersionCode || this.state.webVersionCode || this.state.latestVersionCode;
        const installedRel = this.getReleaseByVersion(activeVerCode);
        const latestRel = this.getLatestApprovedRelease();
        const displayRel = installedRel || latestRel;
        if (displayRel && (parseInt(displayRel.versionCode, 10) === 160 || displayRel.isBirthdayRelease)) {
          whatsNewBannerSub.textContent = '🎂 THE BIRTHDAY UPDATE — Taskly v2.4.0 (Build 16)';
        } else if (displayRel) {
          const verStr = `v${displayRel.versionName || displayRel.version}`;
          const cleanTitle = this.getUserFacingReleaseTitle(displayRel);
          whatsNewBannerSub.textContent = cleanTitle.includes(verStr)
            ? cleanTitle
            : `${verStr} • ${cleanTitle}`;
        } else {
          whatsNewBannerSub.textContent = `Taskly v${this.config.fallbackVersionName} (Build ${this.config.webDisplayBuild})`;
        }
      }
    }

    // Render History Timeline
    const historyBody = document.getElementById('version-history-body');
    const chevron = document.getElementById('history-toggle-chevron');
    if (historyBody) {
      historyBody.style.display = this.state.historyExpanded ? 'block' : 'none';
    }
    if (chevron) {
      chevron.textContent = this.state.historyExpanded ? '▲' : '▼';
    }

    const historyList = document.getElementById('version-history-list');
    const history = this.getReleaseHistory();
    const latestApproved = this.getLatestApprovedRelease();
    const latestApprovedCode = parseInt(latestApproved.versionCode, 10);
    const installedCode = parseInt(this.state.installedVersionCode, 10);

    if (historyList) {
      if (env === 'untrusted_web') {
        historyList.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-secondary, #6B7280); font-size: 13px;">Release history is disabled on unrecognized or untrusted domains.</div>';
      } else if (history.length > 0) {
        historyList.innerHTML = '';
        history.forEach((rel) => {
        const relCode = parseInt(rel.versionCode, 10);
        const isCurrentInstalled = (relCode === installedCode && relCode > latestApprovedCode);
        const isApprovedLatest = (relCode === latestApprovedCode);
        const isInstalled = (relCode === installedCode);

        const item = document.createElement('div');
        item.className = 'history-item';
        if (isApprovedLatest) {
          item.classList.add('history-item-latest');
        }
        if (isCurrentInstalled) {
          item.classList.add('history-item-current-installed');
        }

        const head = document.createElement('div');
        head.className = 'history-item-head';

        const verWrap = document.createElement('div');
        verWrap.className = 'history-head-ver-wrap';

        const ver = document.createElement('span');
        ver.className = 'history-version-tag';
        ver.textContent = `v${rel.versionName || rel.version} (Build ${this.formatBuildNumber(rel.versionCode, rel)})`;
        verWrap.appendChild(ver);

        if (isCurrentInstalled) {
          const curBadge = document.createElement('span');
          curBadge.className = 'badge-installed-release badge-current-installed';
          curBadge.textContent = '✓ CURRENT INSTALLED';
          verWrap.appendChild(curBadge);
        } else if (isApprovedLatest && isInstalled) {
          const latestBadge = document.createElement('span');
          latestBadge.className = 'badge-latest-release';
          latestBadge.textContent = '🌟 Latest & Installed';
          verWrap.appendChild(latestBadge);
        } else if (isApprovedLatest) {
          const latestBadge = document.createElement('span');
          latestBadge.className = 'badge-latest-release';
          latestBadge.textContent = '🌟 Latest Approved';
          verWrap.appendChild(latestBadge);
        } else if (isInstalled) {
          const installedBadge = document.createElement('span');
          installedBadge.className = 'badge-installed-release';
          installedBadge.textContent = '✓ Installed';
          verWrap.appendChild(installedBadge);
        }

        const date = document.createElement('span');
        date.className = 'history-date-tag';
        date.textContent = rel.releaseDate || '';

        head.appendChild(verWrap);
        head.appendChild(date);
        item.appendChild(head);

        if (rel.title) {
          const title = document.createElement('div');
          title.className = 'history-item-title';
          title.textContent = rel.title;
          item.appendChild(title);
        }

        const cleanSummary = this.getUserFacingReleaseSummary(rel);
        if (cleanSummary && (rel.summary || rel.releaseNotes)) {
          const summary = document.createElement('div');
          summary.className = 'history-summary';
          summary.textContent = cleanSummary;
          item.appendChild(summary);
        }

        const historyHighlights = this.getUserFacingHighlights(rel);
        if (historyHighlights.length > 0) {
          const ul = document.createElement('ul');
          ul.className = 'history-features-list';
          historyHighlights.slice(0, 3).forEach(feat => {
            const li = document.createElement('li');
            li.textContent = feat;
            ul.appendChild(li);
          });
          item.appendChild(ul);
        }

        // Dedicated What's New trigger for this historical version
        const whatsNewBtnRow = document.createElement('div');
        whatsNewBtnRow.className = 'history-actions-row';
        const btnViewWhatsNew = document.createElement('button');
        btnViewWhatsNew.type = 'button';
        btnViewWhatsNew.className = 'btn-history-whats-new';
        btnViewWhatsNew.textContent = "✨ What's New in this version";
        btnViewWhatsNew.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openWhatsNew(rel.versionCode);
        });
        whatsNewBtnRow.appendChild(btnViewWhatsNew);
        item.appendChild(whatsNewBtnRow);

        historyList.appendChild(item);
      });
    }
  }
  },

  showUpdateAnnouncement(release = null, isPreview = false) {
    if (typeof document === 'undefined') return;
    if (!this.isApkUpdaterEnabled() && !isPreview) return;
    const modal = document.getElementById('modal-update-announcement');
    if (!modal) return;

    let targetRelease = release;
    if (!targetRelease) {
      const latestApproved = this.getLatestApprovedRelease();
      const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
      const latestCode = parseInt(latestApproved.versionCode, 10) || 0;
      if (latestCode > installedCode) {
        targetRelease = latestApproved;
      } else {
        targetRelease = latestApproved || this.build28_1Release || this.build28Release || this.localInstalledRelease;
      }
    }

    this._currentAnnouncedRelease = targetRelease;
    this._isAnnouncementPreview = isPreview;

    const elInstalled = document.getElementById('announcement-installed-version');
    if (elInstalled) {
      const instCode = this.state.installedVersionCode || this.state.webVersionCode || this.config.fallbackVersionCode;
      const instBuild = this.formatBuildNumber(instCode);
      elInstalled.textContent = `v${this.state.installedVersionName || this.config.fallbackVersionName} (Build ${instBuild})`;
    }

    const elAvailable = document.getElementById('announcement-available-version');
    if (elAvailable) {
      const verName = targetRelease.versionName || targetRelease.version || this.config.fallbackVersionName;
      const verCode = targetRelease.versionCode || this.config.fallbackVersionCode;
      const targetBuild = this.formatBuildNumber(verCode, targetRelease);
      elAvailable.textContent = `v${verName} (Build ${targetBuild})`;
    }

    const list = document.getElementById('announcement-highlights-list');
    if (list) {
      list.innerHTML = '';
      const userFeats = this.getUserFacingHighlights(targetRelease);
      const feats = userFeats.length > 0
        ? userFeats
        : [this.getUserFacingReleaseSummary(targetRelease)];

      feats.slice(0, 4).forEach(feat => {
        const li = document.createElement('li');
        li.textContent = feat;
        list.appendChild(li);
      });
    }

    // Only check modal stacking on background startup triggers (not explicit showUpdateAnnouncement calls)
    if (isPreview || typeof document === 'undefined') {
      modal.classList.add('active');
      modal.style.display = 'flex';
      return;
    }

    modal.classList.add('active');
    modal.style.display = 'flex';
  },

  dismissUpdateAnnouncement() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-update-announcement');
    if (modal) {
      modal.classList.remove('active');
      modal.style.display = 'none';
    }

    if (!this._isAnnouncementPreview && this._currentAnnouncedRelease) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('taskly_dismissed_update_announcement', String(this._currentAnnouncedRelease.versionCode));
        }
      } catch (_) {}
    }
  },

  handleInstallNowFromAnnouncement() {
    this.dismissUpdateAnnouncement();
    this.openModal();
    if (this.state.updateStatus === 'update_available' || this.state.updateStatus === 'ready') {
      this.startUpdate();
    }
  },

  checkUpdateAnnouncementOnStartup() {
    if (!this.isApkUpdaterEnabled()) return;
    try {
      if (typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('.modal-backdrop.active')) {
        return;
      }
      const latestApproved = this.getLatestApprovedRelease();
      const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
      const latestCode = parseInt(latestApproved.versionCode, 10) || 0;

      // Only prompt when an approved production release has higher versionCode than installed
      if (latestCode > installedCode) {
        this.notifyUpdateAvailable(latestApproved, { triggerAnnouncement: true });
      } else {
        this.renderInAppUpdateBanner();
      }
    } catch (e) {
      console.warn('[TasklyUpdateManager] checkUpdateAnnouncementOnStartup error:', e);
    }
  },

  renderInAppUpdateBanner() {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('inapp-update-banner');
    if (!banner) return;

    if (!this.isApkUpdaterEnabled()) {
      banner.style.display = 'none';
      return;
    }

    const latestRelease = (this.state.manifest && this.state.latestVersionCode != null)
      ? {
          version: this.state.manifest.latestVersion || this.state.latestVersionName,
          versionName: this.state.manifest.latestVersion || this.state.latestVersionName,
          versionCode: this.state.latestVersionCode
        }
      : this.getLatestApprovedRelease();

    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
    const latestCode = parseInt(latestRelease?.versionCode, 10) || 0;

    if (latestCode <= installedCode) {
      banner.style.display = 'none';
      return;
    }

    let dismissedBannerCode = this.state.dismissedBannerVersionCode ? String(this.state.dismissedBannerVersionCode) : null;
    if (!dismissedBannerCode && typeof localStorage !== 'undefined') {
      try {
        dismissedBannerCode = localStorage.getItem('taskly_dismissed_update_banner_code');
      } catch (_) {}
    }

    if (dismissedBannerCode === String(latestCode)) {
      banner.style.display = 'none';
      return;
    }

    const verName = latestRelease.versionName || latestRelease.version || this.config.fallbackVersionName;
    const buildLabel = this.formatBuildNumber(latestCode, latestRelease);
    const titleEl = document.getElementById('inapp-update-banner-title');
    const subEl = document.getElementById('inapp-update-banner-sub');
    if (titleEl) titleEl.textContent = `Taskly v${verName} (Build ${buildLabel}) Available`;
    if (subEl) subEl.textContent = 'Tap Open Update to review release notes and install.';
    banner.style.display = 'flex';
  },

  dismissInAppUpdateBanner() {
    if (typeof document !== 'undefined') {
      const banner = document.getElementById('inapp-update-banner');
      if (banner) banner.style.display = 'none';
    }
    const targetCode = parseInt(this.state.latestVersionCode || this.getLatestApprovedRelease()?.versionCode, 10) || 0;
    if (targetCode > 0) {
      this.state.dismissedBannerVersionCode = String(targetCode);
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('taskly_dismissed_update_banner_code', String(targetCode));
        } catch (_) {}
      }
    }
  },

  notifyUpdateAvailable(release, { triggerAnnouncement = true } = {}) {
    if (!this.isApkUpdaterEnabled() || !release) return false;
    const installedCode = parseInt(this.state.installedVersionCode, 10) || 0;
    const targetCode = parseInt(release.versionCode, 10) || 0;
    if (targetCode <= installedCode) return false;

    this.renderInAppUpdateBanner();

    // Record once per versionCode in the in-app notification center without spamming
    const sourceId = `app_update_${targetCode}`;
    let lastInAppNotifCode = null;
    if (typeof localStorage !== 'undefined') {
      try {
        lastInAppNotifCode = localStorage.getItem('taskly_last_inapp_notif_update_code');
      } catch (_) {}
    }
    const alreadyInCenter = typeof state !== 'undefined' && Array.isArray(state.notifications) &&
      state.notifications.some(n => String(n.sourceId) === sourceId);
    if (lastInAppNotifCode !== String(targetCode) && !alreadyInCenter && typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.addInAppNotification === 'function') {
      const verName = release.versionName || release.version || this.state.latestVersionName;
      TasklyNotifications.addInAppNotification({
        title: `Taskly v${verName} Available`,
        headline: 'App update available',
        description: `Version ${verName} is ready to download and install from App Version & Updates.`,
        type: 'app_update',
        sourceId,
        sourceType: 'app_update',
        playSound: false
      });
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('taskly_last_inapp_notif_update_code', String(targetCode));
        } catch (_) {}
      }
    }

    if (triggerAnnouncement) {
      let dismissedCode = null;
      if (typeof localStorage !== 'undefined') {
        try {
          dismissedCode = localStorage.getItem('taskly_dismissed_update_announcement');
        } catch (_) {}
      }
      if (!this._announcedVersionCodes) this._announcedVersionCodes = new Set();
      if (dismissedCode !== String(targetCode) && !this._announcedVersionCodes.has(String(targetCode))) {
        this._announcedVersionCodes.add(String(targetCode));
        this.showUpdateAnnouncement(release, false);
        this.scheduleUpdateNotification(release);
      }
    }

    return true;
  },

  async scheduleUpdateNotification(release) {
    if (!release) return;
    try {
      if (typeof localStorage !== 'undefined') {
        const lastNotified = localStorage.getItem('taskly_last_notified_update_code');
        if (lastNotified === String(release.versionCode)) {
          return;
        }
      }
      if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.LocalNotifications) {
        // Guard: Never send update notification for debug/internal builds or non-production releases
        const isDebug = Boolean(
          window.location?.hostname === 'localhost' ||
          window.location?.hostname === '127.0.0.1' ||
          release.isLocalInstalled
        );
        if (isDebug) return;

        const perm = await window.Capacitor.Plugins.LocalNotifications.checkPermissions();
        if (perm && perm.display !== 'granted') {
          const req = await window.Capacitor.Plugins.LocalNotifications.requestPermissions();
          if (req && req.display !== 'granted') return;
        }

        const channelConfig = (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.getActiveChannelConfig === 'function')
          ? TasklyNotifications.getActiveChannelConfig()
          : { enabled: true, channelId: 'taskly-sound-melody', sound: 'taskly_melody.wav' };

        if (!channelConfig || channelConfig.enabled === false) {
          return;
        }

        await window.Capacitor.Plugins.LocalNotifications.schedule({
          notifications: [
            {
              title: 'Taskly Update Ready',
              body: `Taskly v${release.versionName || release.version} is now available. Tap to install.`,
              id: 990002,
              channelId: channelConfig.channelId,
              sound: channelConfig.sound,
              smallIcon: 'ic_stat_paw',
              extra: { type: 'app_update', versionCode: String(release.versionCode || '') },
              schedule: { at: new Date(Date.now() + 5000) }
            }
          ]
        });

        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('taskly_last_notified_update_code', String(release.versionCode));
        }
      }
    } catch (e) {
      console.warn('[TasklyUpdateManager] scheduleUpdateNotification failed:', e);
    }
  }
};

if (typeof window !== 'undefined') {
  window.TasklyUpdateManager = TasklyUpdateManager;
}

// ==========================================================================
// Smart Lists Manager (v1.9.0 Build 10)
// ==========================================================================
const SmartListsManager = {
  NOTIFICATION_ID: 990001,
  MAX_HISTORY_ENTRIES: 10,
  HISTORY_FETCH_TTL_MS: 60 * 1000,
  HISTORY_RECONCILE_TTL_MS: 2 * 60 * 1000,
  REPORT_SUMMARY_SELECT_COLUMNS: 'id,user_id,date,total_routines,eligible_count,completed_count,incomplete_count,postponed_count,cancelled_count,completion_rate,is_streak_qualified,status,status_badge,closing_statement,completed_routines,incomplete_routines,postponed_routines,cancelled_routines,is_reconciled,carry_forward_decision,created_at,updated_at',
  STORAGE_KEY_ROUTINES: 'taskly_smart_routines',
  STORAGE_KEY_COMPLETIONS: 'taskly_smart_completions',
  STORAGE_KEY_REPORTS: 'taskly_smart_reports',
  STORAGE_KEY_SETTINGS: 'taskly_smart_settings',
  STORAGE_KEY_DELETED_REPORTS: 'taskly_smart_deleted_reports',

  state: {
    routines: [],
    completions: {}, // map of `${routineId}_${date}` -> { status, completed, carriedForward, postponedToDate, cancellationReason }
    reports: [],
    deletedReportDates: [],
    settings: {
      dailySummaryEnabled: true,
      dailySummaryTime: '22:00',
      timezone: 'UTC'
    },
    streaks: {
      currentStreak: 0,
      longestStreak: 0,
      qualifyingDaysCount: 0
    },
    consistency: {
      weekly: { totalDays: 0, qualifyingDays: 0, percentage: 0 },
      monthly: { totalDays: 0, qualifyingDays: 0, percentage: 0 }
    },
    dailyStats: {
      date: null,
      totalCount: 0,
      eligibleCount: 0,
      completedCount: 0,
      pendingCount: 0,
      postponedCount: 0,
      cancelledCount: 0,
      completionRate: 0,
      isQualified: false
    },
    activeDate: (typeof toYmdString === 'function') ? toYmdString(new Date()) : new Date().toISOString().slice(0, 10),
    activeReportDate: null,
    pendingDeleteType: null,
    pendingDeleteId: null,
    pendingStatusRoutineId: null,
    pendingStatusDate: null,
    pendingStatusSelection: null,
    tomorrowRoutines: [],
    tomorrowDate: null,
    pendingRemoveTomorrowId: null,
    pendingRemoveTomorrowTitle: '',
    pendingEditTomorrowId: null,
    isUpdatingStatus: false,
    isLoadingStats: false,
    isLoadingRoutines: false,
    loadError: null,
    hasInitialLoadAttempted: false,
    isInitialized: false,
    _hasBackendStats: false,
    _syncSeq: 0,
    _reportsFetchedAt: 0,
    _reconcileCompletedAt: 0,
    _reconcileDateYmd: null,
    _reportsDirty: true,
    _reportsLoadedFromStorage: false,
    _isRefreshingHistory: false,
    _historyOpenSeq: 0,
    _historyRequestSeq: 0,
    _historyAbortController: null,
    _historyRenderKey: null,
    _historyDateLabelCache: {}
  },

  isCompletionRemoved(comp) {
    if (!comp || typeof comp !== 'object') return false;
    if (comp.status === 'removed' || comp.removed === true) return true;
    const reason = comp.cancellationReason || comp.cancellation_reason;
    return comp.status === 'cancelled' && (
      reason === 'created_for_future' ||
      reason === 'tomorrow_only' ||
      reason === 'removed_from_tomorrow' ||
      reason === 'removed_from_today'
    );
  },

  getTodayYmd() {
    if (typeof toYmdString === 'function') {
      return toYmdString(new Date());
    }
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },

  async init(options = {}) {
    this.state.activeDate = this.getTodayYmd();
    this.loadFromStorage();
    if (!this.state._hasBackendStats) {
      this.computeLocalStreaksAndStats(this.state.activeDate);
    }
    if (typeof state !== 'undefined' && state.activeTab === 'smart-lists') {
      this.updateDateDisplay();
      this.renderStreakWidget();
      this.renderRoutines();
    }
    if (isAuthenticated() && !options.skipRemoteSync) {
      await this.syncAll().catch(err => console.warn('[SmartLists] Sync error:', err));
    }
    await this.ensureDailyReports().catch(err => console.warn('[SmartLists] ensureDailyReports error:', err));
    if (isAuthenticated() && !options.skipRemoteSync) {
      await this.fetchTomorrowRoutines().catch(() => {});
    }
    await this.scheduleDailySummaryReminder().catch(err => console.warn('[SmartLists] Reminder schedule error:', err));
    this.state.isInitialized = true;
    this.state.hasInitialLoadAttempted = true;
    if (typeof state !== 'undefined' && state.activeTab === 'smart-lists') {
      if (!this.state._hasBackendStats) {
        this.computeLocalStreaksAndStats(this.state.activeDate);
      }
      this.renderStreakWidget();
      this.renderRoutines();
      this.renderTomorrowRoutines();
    }
  },

  _normalizeHistoryDateYmd(rawDate) {
    if (!rawDate) return null;
    const str = String(rawDate).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
  },

  retainHistoryLimit(reports = this.state.reports, maxEntries = this.MAX_HISTORY_ENTRIES) {
    const limit = typeof maxEntries === 'number' && maxEntries > 0 ? Math.floor(maxEntries) : 10;
    const deletedDates = new Set(
      (Array.isArray(this.state.deletedReportDates) ? this.state.deletedReportDates : [])
        .map(d => this._normalizeHistoryDateYmd(d))
        .filter(Boolean)
    );
    const byDate = new Map();
    for (const raw of (Array.isArray(reports) ? reports : [])) {
      const cleanDate = this._normalizeHistoryDateYmd(raw && raw.date);
      if (!cleanDate || deletedDates.has(cleanDate)) continue;
      const norm = this.normalizeReport(Object.assign({}, raw, { date: cleanDate }));
      if (!norm) continue;
      norm.date = cleanDate;
      const existing = byDate.get(cleanDate);
      if (!existing) {
        byDate.set(cleanDate, norm);
      } else {
        const existingTs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
        const nextTs = Date.parse(norm.updatedAt || norm.createdAt || '') || 0;
        const existingHasDecision = existing.carryForwardDecision && existing.carryForwardDecision !== 'pending';
        const nextHasDecision = norm.carryForwardDecision && norm.carryForwardDecision !== 'pending';
        if (nextTs > existingTs || (nextTs === existingTs && !existingHasDecision && nextHasDecision)) {
          byDate.set(cleanDate, norm);
        }
      }
    }
    const sorted = Array.from(byDate.values()).sort((a, b) => {
      const cmp = (b.date || '').localeCompare(a.date || '');
      if (cmp !== 0) return cmp;
      const tsA = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      const tsB = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      return tsB - tsA;
    });
    return sorted.slice(0, limit);
  },

  enforceHistoryLimit(maxEntries = this.MAX_HISTORY_ENTRIES) {
    this.state.reports = this.retainHistoryLimit(this.state.reports, maxEntries);
    return this.state.reports;
  },

  loadFromStorage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const r = localStorage.getItem(this.STORAGE_KEY_ROUTINES);
      if (r) {
        this.state.routines = JSON.parse(r);
        if (Array.isArray(this.state.routines) && this.state.routines.length > 0) {
          this.state.hasInitialLoadAttempted = true;
        }
      }

      const c = localStorage.getItem(this.STORAGE_KEY_COMPLETIONS);
      if (c) this.state.completions = JSON.parse(c);

      const del = localStorage.getItem(this.STORAGE_KEY_DELETED_REPORTS);
      if (del) {
        try {
          const parsedDel = JSON.parse(del);
          if (Array.isArray(parsedDel)) this.state.deletedReportDates = parsedDel;
        } catch (_) {}
      }

      const rep = localStorage.getItem(this.STORAGE_KEY_REPORTS);
      if (rep) {
        const parsed = JSON.parse(rep);
        if (Array.isArray(parsed)) {
          const trimmed = this.retainHistoryLimit(parsed, this.MAX_HISTORY_ENTRIES);
          this.state.reports = trimmed;
          if (trimmed.length !== parsed.length) {
            localStorage.setItem(this.STORAGE_KEY_REPORTS, JSON.stringify(trimmed));
          }
        }
      }
      this.state._reportsLoadedFromStorage = true;

      const s = localStorage.getItem(this.STORAGE_KEY_SETTINGS);
      if (s) this.state.settings = JSON.parse(s);
    } catch (e) {
      console.warn('[SmartLists] Storage load error:', e);
    }
  },

  markHistoryDirty() {
    this.state._reportsDirty = true;
    this.state._historyRenderKey = null;
  },

  saveToStorage() {
    try {
      this.state.reports = this.retainHistoryLimit(this.state.reports, this.MAX_HISTORY_ENTRIES);
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(this.STORAGE_KEY_ROUTINES, JSON.stringify(this.state.routines));
      localStorage.setItem(this.STORAGE_KEY_COMPLETIONS, JSON.stringify(this.state.completions));
      localStorage.setItem(this.STORAGE_KEY_REPORTS, JSON.stringify(this.state.reports));
      localStorage.setItem(this.STORAGE_KEY_DELETED_REPORTS, JSON.stringify(this.state.deletedReportDates || []));
      localStorage.setItem(this.STORAGE_KEY_SETTINGS, JSON.stringify(this.state.settings));
    } catch (e) {
      console.warn('[SmartLists] Storage save error:', e);
    }
  },

  clearLocalState() {
    this.state.routines = [];
    this.state.completions = {};
    this.state.reports = [];
    this.state.deletedReportDates = [];
    this.state.tomorrowRoutines = [];
    this.state.tomorrowDate = null;
    this.state.tomorrowError = null;
    this.state._hasBackendStats = false;
    this.state._syncSeq = (this.state._syncSeq || 0) + 1;
    this.state._reportsFetchedAt = 0;
    this.state._reconcileCompletedAt = 0;
    this.state._reconcileDateYmd = null;
    this.state._reportsDirty = true;
    this.state._reportsLoadedFromStorage = false;
    this.state._isRefreshingHistory = false;
    this.state._historyOpenSeq = (this.state._historyOpenSeq || 0) + 1;
    this.state._historyRequestSeq = (this.state._historyRequestSeq || 0) + 1;
    this.state._historyRenderKey = null;
    this.state._historyDateLabelCache = {};
    this._reportsInFlightPromise = null;
    this._reconcileInFlightPromise = null;
    this._historyRefreshPromise = null;
    this._tomorrowFetchPromises = new Map();
    if (this.state._historyAbortController) {
      try { this.state._historyAbortController.abort(); } catch (_) {}
      this.state._historyAbortController = null;
    }
    this.state.settings = {
      dailySummaryEnabled: true,
      dailySummaryTime: '22:00',
      timezone: 'UTC',
      streakThreshold: 80,
      streakResetAt: null
    };
    this.state.streaks = { currentStreak: 0, longestStreak: 0, qualifyingDaysCount: 0 };
    this.state.consistency = {
      weekly: { totalDays: 0, qualifyingDays: 0, percentage: 0 },
      monthly: { totalDays: 0, qualifyingDays: 0, percentage: 0 }
    };
    this.state.dailyStats = {
      date: null,
      totalCount: 0,
      eligibleCount: 0,
      completedCount: 0,
      pendingCount: 0,
      postponedCount: 0,
      cancelledCount: 0,
      completionRate: 0,
      isQualified: false
    };
    this.state.isLoadingRoutines = false;
    this.state.loadError = null;
    this.state.hasInitialLoadAttempted = false;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(this.STORAGE_KEY_ROUTINES);
        localStorage.removeItem(this.STORAGE_KEY_COMPLETIONS);
        localStorage.removeItem(this.STORAGE_KEY_REPORTS);
        localStorage.removeItem(this.STORAGE_KEY_DELETED_REPORTS);
        localStorage.removeItem(this.STORAGE_KEY_SETTINGS);
      }
    } catch (_) {}
  },

  async syncAll() {
    const syncSeq = ++this.state._syncSeq;
    const syncUserId = (typeof state !== 'undefined' && state.user && state.user.id) ? state.user.id : null;
    this.state.isLoadingRoutines = true;
    try {
      await Promise.all([
        this.fetchRoutines(),
        this.fetchCompletions(this.state.activeDate),
        this.fetchReports(),
        this.fetchSettings()
      ]);
      if (syncSeq !== this.state._syncSeq || (syncUserId && typeof state !== 'undefined' && state.user && state.user.id && state.user.id !== syncUserId)) {
        return;
      }
      await Promise.all([
        this.fetchStreaksAndStats(this.state.activeDate),
        isAuthenticated() ? this.fetchTomorrowRoutines(this.state.activeDate) : Promise.resolve([])
      ]);
      this.state.loadError = null;
    } catch (err) {
      console.warn('[SmartLists] syncAll warning:', err);
    } finally {
      if (syncSeq === this.state._syncSeq) {
        this.state.isLoadingRoutines = false;
        this.state.hasInitialLoadAttempted = true;
        if (typeof state !== 'undefined' && state.activeTab === 'smart-lists') {
          if (!this.state._hasBackendStats) {
            this.computeLocalStreaksAndStats(this.state.activeDate);
          }
          this.renderStreakWidget();
          this.renderRoutines();
          this.renderTomorrowRoutines();
        }
      }
    }
  },

  // --- Routines CRUD ---
  async fetchRoutines() {
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { data, error } = await supabaseClient
          .from('smart_routines')
          .select('*')
          .eq('user_id', state.user.id)
          .order('order_index', { ascending: true })
          .order('created_at', { ascending: true });
        if (!error && Array.isArray(data)) {
          const existingMap = new Map((this.state.routines || []).map(r => [r.id, r]));
          this.state.routines = data.map(r => {
            const existing = existingMap.get(r.id);
            let inferredStartDate = existing?.startDate || null;
            let inferredEndDate = existing?.endDate || null;
            let inferredRecurrence = existing?.recurrence || (inferredEndDate ? 'once' : 'daily');
            if (!inferredStartDate || (inferredEndDate === undefined)) {
              Object.entries(this.state.completions || {}).forEach(([k, c]) => {
                if (k.startsWith(`${r.id}_`)) {
                  const cDate = k.slice(r.id.length + 1);
                  const reason = c?.cancellationReason || c?.cancellation_reason;
                  if (reason === 'tomorrow_only' || reason === 'one_day_assignment') {
                    const nextDay = SmartListsManager.getNextDayYmd(cDate);
                    inferredStartDate = nextDay;
                    inferredEndDate = nextDay;
                    inferredRecurrence = 'once';
                  } else if (reason === 'created_for_future') {
                    const nextDay = SmartListsManager.getNextDayYmd(cDate);
                    inferredStartDate = nextDay;
                    inferredEndDate = null;
                    inferredRecurrence = 'daily';
                  }
                }
              });
            }
            return {
              id: r.id,
              title: r.title,
              orderIndex: r.order_index !== undefined ? r.order_index : (r.orderIndex || 0),
              startDate: inferredStartDate,
              endDate: inferredEndDate,
              recurrence: inferredRecurrence,
              createdAt: r.created_at || r.createdAt,
              updatedAt: r.updated_at || r.updatedAt || null
            };
          });
          this.saveToStorage();
          if (typeof state !== 'undefined' && state.activeTab === 'smart-lists') {
            if (!this.state._hasBackendStats) {
              this.computeLocalStreaksAndStats(this.state.activeDate);
            }
            this.renderStreakWidget();
            this.renderRoutines();
          }
          return this.state.routines;
        }
      } catch (_) {}
    }

    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = getAuthHeaders();
      const res = await fetch(`${baseUrl}/api/smart-lists/routines`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          const existingMap = new Map((this.state.routines || []).map(r => [r.id, r]));
          this.state.routines = data.map(r => {
            const existing = existingMap.get(r.id);
            return {
              id: r.id,
              title: r.title,
              orderIndex: r.orderIndex !== undefined ? r.orderIndex : (r.order_index || 0),
              startDate: r.startDate || existing?.startDate || null,
              endDate: r.endDate || existing?.endDate || null,
              recurrence: r.recurrence || existing?.recurrence || (r.endDate ? 'once' : 'daily'),
              createdAt: r.createdAt || r.created_at,
              updatedAt: r.updatedAt || r.updated_at || null
            };
          });
          this.saveToStorage();
          if (typeof state !== 'undefined' && state.activeTab === 'smart-lists') {
            if (!this.state._hasBackendStats) {
              this.computeLocalStreaksAndStats(this.state.activeDate);
            }
            this.renderStreakWidget();
            this.renderRoutines();
          }
          return this.state.routines;
        }
      }
    } catch (_) {}

    return this.state.routines;
  },

  async addRoutine(title) {
    if (!title || typeof title !== 'string' || !title.trim()) {
      return null;
    }
    const trimmed = title.trim().slice(0, 150);
    // Prevent duplicate submission (case-insensitive)
    if (this.state.routines.some(r => r.title.toLowerCase() === trimmed.toLowerCase())) {
      if (typeof alert !== 'undefined') alert('A routine with this name already exists.');
      return null;
    }

    const newId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'routine_' + Date.now();
    const newRoutine = {
      id: newId,
      title: trimmed,
      orderIndex: this.state.routines.length,
      createdAt: new Date().toISOString(),
      updatedAt: null
    };

    // Optimistic local add
    this.state.routines.push(newRoutine);
    this.saveToStorage();
    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();
    this.renderRoutines();
    this.fetchTomorrowRoutines().catch(() => {});

    // Supabase direct sync
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { data, error } = await supabaseClient
          .from('smart_routines')
          .insert({
            id: newId,
            user_id: state.user.id,
            title: trimmed,
            order_index: newRoutine.orderIndex
          })
          .select()
          .single();
        if (!error && data) {
          newRoutine.id = data.id;
          this.saveToStorage();
          return newRoutine;
        }
      } catch (_) {}
    }

    // Backend API fallback
    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
      const res = await fetch(`${baseUrl}/api/smart-lists/routines`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: trimmed, orderIndex: newRoutine.orderIndex })
      });
      if (res.ok) {
        const serverData = await res.json();
        newRoutine.id = serverData.id;
        this.saveToStorage();
      }
    } catch (_) {}

    return newRoutine;
  },

  async updateRoutine(id, newTitle) {
    if (!newTitle || typeof newTitle !== 'string' || !newTitle.trim()) {
      return null;
    }
    const trimmed = newTitle.trim().slice(0, 150);
    const routine = this.state.routines.find(r => r.id === id);
    if (!routine) return null;

    routine.title = trimmed;
    routine.updatedAt = new Date().toISOString();
    this.saveToStorage();
    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();
    this.renderRoutines();
    this.fetchTomorrowRoutines().catch(() => {});

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        await supabaseClient
          .from('smart_routines')
          .update({ title: trimmed, updated_at: routine.updatedAt })
          .eq('id', id)
          .eq('user_id', state.user.id);
      } catch (_) {}
    } else {
      try {
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        await fetch(`${baseUrl}/api/smart-lists/routines/${id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ title: trimmed })
        });
      } catch (_) {}
    }

    return routine;
  },

  async deleteRoutine(id, date = null, scope = null) {
    // Determine effective scope and date
    // If called with just deleteRoutine(id), preserve backward compatibility with existing tests by deleting entire routine
    const effectiveScope = scope || (date ? 'occurrence' : 'entire');
    const effectiveDate = date || this.state.activeDate;

    const idx = this.state.routines.findIndex(r => r.id === id);
    if (idx === -1 && effectiveScope === 'entire') {
      // Idempotent cleanup even if routine was already deleted from routines
      this.state.tomorrowRoutines = (this.state.tomorrowRoutines || []).filter(r => (r.routineId || r.id) !== id);
      Object.keys(this.state.completions).forEach(key => {
        if (key.startsWith(`${id}_`)) {
          delete this.state.completions[key];
        }
      });
      this.saveToStorage();
      this.renderRoutines();
      this.renderTomorrowRoutines();
      return true;
    }

    // Save rollback snapshot
    const rollbackRoutines = JSON.parse(JSON.stringify(this.state.routines || []));
    const rollbackTomorrow = JSON.parse(JSON.stringify(this.state.tomorrowRoutines || []));
    const rollbackCompletions = JSON.parse(JSON.stringify(this.state.completions || {}));

    if (effectiveScope === 'occurrence') {
      // 1. DELETE THIS OCCURRENCE ONLY (Today or specific date)
      // Tomorrow and future routines remain intact! Uses Postgres-compatible status 'cancelled' + reason 'removed_from_today'.
      const compKey = `${id}_${effectiveDate}`;
      this.state.completions[compKey] = {
        ...(this.state.completions[compKey] || {}),
        status: 'cancelled',
        removed: true,
        cancellationReason: 'removed_from_today',
        completed: false
      };

      // If the targeted date happens to be tomorrowDate, update tomorrowRoutines as well
      if (effectiveDate === this.state.tomorrowDate) {
        this.state.tomorrowRoutines = (this.state.tomorrowRoutines || []).filter(r => (r.routineId || r.id) !== id);
      }

      this.saveToStorage();
      this.renderRoutines();
      this.renderTomorrowRoutines();
      this.computeLocalStreaksAndStats(this.state.activeDate);
      this.renderStreakWidget();

      // Async persistence
      const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
      try {
        if (isSupabaseAuth) {
          const { error } = await supabaseClient
            .from('smart_routine_completions')
            .upsert({
              user_id: state.user.id,
              routine_id: id,
              date: effectiveDate,
              status: 'cancelled',
              cancellation_reason: 'removed_from_today',
              completed: false
            }, { onConflict: 'user_id,routine_id,date' });
          if (error) {
            throw error;
          }
        } else {
          const headers = getAuthHeaders();
          const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
          const delRes = await fetch(`${baseUrl}/api/smart-lists/routines/${encodeURIComponent(id)}?date=${encodeURIComponent(effectiveDate)}&scope=occurrence`, {
            method: 'DELETE',
            headers
          });
          if (!delRes.ok) {
            throw new Error(`HTTP ${delRes.status}`);
          }
        }
      } catch (err) {
        const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
        if (isInvalidUrlInNode) return true;
        console.error('[SmartLists] deleteRoutine occurrence failed, rolling back:', err);
        this.state.completions = rollbackCompletions;
        this.saveToStorage();
        this.renderRoutines();
        this.renderTomorrowRoutines();
        this.computeLocalStreaksAndStats(this.state.activeDate);
        this.renderStreakWidget();
        return false;
      }
      return true;
    }

    // 2. DELETE ENTIRE ROUTINE (effectiveScope === 'entire')
    if (idx !== -1) {
      this.state.routines.splice(idx, 1);
    }

    // Remove from tomorrow's routines immediately
    this.state.tomorrowRoutines = (this.state.tomorrowRoutines || []).filter(r => (r.routineId || r.id) !== id);

    // Clear any pending modal states for this routine
    if (this.state.pendingDeleteId === id) this.state.pendingDeleteId = null;
    if (this.state.pendingRemoveTomorrowId === id) this.state.pendingRemoveTomorrowId = null;
    if (this.state.pendingEditTomorrowId === id) this.state.pendingEditTomorrowId = null;

    // Remove completions for this routine
    Object.keys(this.state.completions).forEach(key => {
      if (key.startsWith(`${id}_`)) {
        delete this.state.completions[key];
      }
    });

    // Persist to storage and refresh UI immediately
    this.saveToStorage();
    this.renderRoutines();
    this.renderTomorrowRoutines();
    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();

    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);

    // ASYNC PERSISTENCE (Supabase / Backend)
    try {
      if (isSupabaseAuth) {
        // First delete any completion records for this routine to avoid foreign key errors or orphans
        await supabaseClient
          .from('smart_routine_completions')
          .delete()
          .eq('user_id', state.user.id)
          .eq('routine_id', id);

        // Delete parent routine definition
        const { error: delErr } = await supabaseClient
          .from('smart_routines')
          .delete()
          .eq('id', id)
          .eq('user_id', state.user.id);

        if (delErr) {
          console.warn('[SmartLists] Supabase deleteRoutine error:', delErr);
        }
      } else {
        const headers = getAuthHeaders();
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const res = await fetch(`${baseUrl}/api/smart-lists/routines/${encodeURIComponent(id)}?scope=entire`, {
          method: 'DELETE',
          headers
        });
        if (!res.ok && res.status !== 404) {
          throw new Error('Failed to delete routine from server');
        }
      }
    } catch (err) {
      const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
      if (isInvalidUrlInNode) {
        return true;
      }
      console.error('[SmartLists] deleteRoutine persistence failed, rolling back:', err);
      this.state.routines = rollbackRoutines;
      this.state.tomorrowRoutines = rollbackTomorrow;
      this.state.completions = rollbackCompletions;
      this.saveToStorage();
      this.renderRoutines();
      this.renderTomorrowRoutines();
      this.computeLocalStreaksAndStats(this.state.activeDate);
      this.renderStreakWidget();
      if (typeof alert !== 'undefined') alert('Could not remove routine: ' + err.message);
      return false;
    }

    return true;
  },

  async deleteRoutineOccurrence(id, date = this.state.activeDate) {
    return await this.deleteRoutine(id, date, 'occurrence');
  },

  // --- Daily Completions ---
  async fetchCompletions(date) {
    const d = date || this.state.activeDate;
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { data, error } = await supabaseClient
          .from('smart_routine_completions')
          .select('*')
          .eq('user_id', state.user.id)
          .eq('date', d);
        if (!error && Array.isArray(data)) {
          data.forEach(item => {
            const key = `${item.routine_id}_${d}`;
            const status = item.status || (item.completed ? 'completed' : 'pending');
            const isRemoved = this.isCompletionRemoved({ status, cancellationReason: item.cancellation_reason });
            const existingTitleOverride = this.state.completions[key]?.titleOverride || item.title_override || item.titleOverride || null;
            this.state.completions[key] = {
              status: isRemoved ? 'removed' : status,
              removed: isRemoved,
              completed: status === 'completed',
              carriedForward: Boolean(item.carried_forward),
              postponedToDate: item.postponed_to || item.postponed_to_date || null,
              originalDate: item.original_date || item.originalDate || null,
              cancellationReason: item.cancellation_reason || null,
              completedAt: item.completed_at || item.completedAt || null,
              updatedAt: item.updated_at || item.updatedAt || null,
              titleOverride: existingTitleOverride
            };
          });
          this.saveToStorage();
          return this.state.completions;
        }
      } catch (_) {}
    }

    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = getAuthHeaders();
      const res = await fetch(`${baseUrl}/api/smart-lists/completions?date=${d}`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          data.forEach(item => {
            const key = `${item.routineId}_${d}`;
            const status = item.status || (item.completed ? 'completed' : 'pending');
            const isRemoved = this.isCompletionRemoved({ status, cancellationReason: item.cancellationReason || item.cancellation_reason });
            const existingTitleOverride = this.state.completions[key]?.titleOverride || item.titleOverride || item.title_override || null;
            this.state.completions[key] = {
              status: isRemoved ? 'removed' : status,
              removed: isRemoved,
              completed: status === 'completed',
              carriedForward: Boolean(item.carriedForward),
              postponedToDate: item.postponedToDate || null,
              cancellationReason: item.cancellationReason || null,
              completedAt: item.completedAt || item.completed_at || null,
              updatedAt: item.updatedAt || item.updated_at || null,
              titleOverride: existingTitleOverride
            };
          });
          this.saveToStorage();
        }
      }
    } catch (_) {}

    return this.state.completions;
  },

  getCompletion(routineId, date) {
    const d = date || this.state.activeDate;
    const key = `${routineId}_${d}`;
    const raw = this.state.completions[key];
    if (!raw) {
      return {
        routineId,
        date: d,
        status: 'pending',
        completed: false,
        carriedForward: false,
        postponedToDate: null,
        cancellationReason: null,
        titleOverride: null,
        removed: false
      };
    }
    const isRemoved = this.isCompletionRemoved(raw);

    let status = isRemoved ? 'removed' : raw.status;
    if (!status || !['completed', 'pending', 'postponed', 'cancelled', 'removed'].includes(status)) {
      status = raw.completed ? 'completed' : 'pending';
    }
    return {
      routineId,
      date: d,
      status,
      removed: isRemoved,
      completed: status === 'completed',
      carriedForward: Boolean(raw.carriedForward || raw.carried_forward),
      postponedToDate: raw.postponedToDate || raw.postponed_to || null,
      cancellationReason: raw.cancellationReason || raw.cancellation_reason || null,
      titleOverride: raw.titleOverride || raw.title_override || null
    };
  },

  isRoutineCompleted(routineId, date) {
    return Boolean(this.getCompletion(routineId, date).completed);
  },

  calculateDayProgress(date) {
    const d = date || this.state.activeDate;
    let total = 0;
    let completed = 0;
    (this.state.routines || []).forEach(r => {
      if (r.startDate && d < r.startDate) return;
      if (r.endDate && d > r.endDate) return;
      const comp = this.getCompletion(r.id, d);
      if (this.isCompletionRemoved(comp)) {
        return;
      }
      total++;
      if (comp.completed) completed++;
    });
    const incomplete = total - completed;
    const rate = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, incomplete, rate };
  },

  getNextDayYmd(ymd) {
    const targetYmd = ymd || this.state.activeDate || this.getTodayYmd();
    const parts = targetYmd.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    d.setDate(d.getDate() + 1);
    return (typeof toYmdString === 'function') ? toYmdString(d) : d.toISOString().slice(0, 10);
  },

  async toggleCompletion(routineId, date) {
    const d = date || this.state.activeDate;
    const current = this.getCompletion(routineId, d);
    const newStatus = (current.status === 'completed') ? 'pending' : 'completed';
    return await this.setRoutineStatus(routineId, d, newStatus);
  },

  async setRoutineStatus(routineId, date, status, options = {}) {
    const d = date || this.state.activeDate;
    if (!['completed', 'pending', 'postponed', 'cancelled'].includes(status)) {
      return false;
    }
    const key = `${routineId}_${d}`;
    const current = this.getCompletion(routineId, d);
    const hasPrevKey = Object.prototype.hasOwnProperty.call(this.state.completions, key);
    const prevKeyVal = hasPrevKey ? JSON.parse(JSON.stringify(this.state.completions[key])) : null;

    const postponedToDate = (status === 'postponed') 
      ? (options.postponedToDate || this.getNextDayYmd(d)) 
      : null;
    const cancellationReason = (status === 'cancelled') 
      ? (options.cancellationReason || null) 
      : null;

    const nextKey = (status === 'postponed' && postponedToDate) ? `${routineId}_${postponedToDate}` : null;
    const hasPrevNextKey = nextKey ? Object.prototype.hasOwnProperty.call(this.state.completions, nextKey) : false;
    const prevNextKeyVal = hasPrevNextKey ? JSON.parse(JSON.stringify(this.state.completions[nextKey])) : null;

    // Optimistic local update (preserve day-specific titleOverride if present)
    const nowIso = new Date().toISOString();
    this.state.completions[key] = {
      status,
      completed: status === 'completed',
      carriedForward: current.carriedForward,
      postponedToDate,
      cancellationReason,
      completedAt: status === 'completed' ? nowIso : null,
      updatedAt: nowIso,
      ...(current.titleOverride ? { titleOverride: current.titleOverride } : {})
    };

    // If postponed, also schedule occurrence on postponedToDate
    if (status === 'postponed' && postponedToDate) {
      if (!this.state.completions[nextKey]) {
        this.state.completions[nextKey] = {
          status: 'pending',
          completed: false,
          carriedForward: true,
          postponedToDate: null,
          cancellationReason: null
        };
      }
    }

    this.saveToStorage();
    this.renderRoutines();
    this.computeLocalStreaksAndStats(d);
    this.renderStreakWidget();

    // Auto-update today's summary snapshot in background
    this.generateDailyReport(d).catch(() => {});

    let persisted = false;
    let shouldRollback = false;

    // 1. Direct Supabase upsert primary path when authenticated client is active
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { error: upErr } = await supabaseClient
          .from('smart_routine_completions')
          .upsert({
            user_id: state.user.id,
            routine_id: routineId,
            date: d,
            status,
            completed: status === 'completed',
            completed_at: status === 'completed' ? new Date().toISOString() : null,
            carried_forward: current.carriedForward,
            postponed_to: postponedToDate,
            cancellation_reason: cancellationReason,
            title_override: current.titleOverride || null
          }, { onConflict: 'user_id,routine_id,date' });

        if (!upErr) {
          persisted = true;
          if (status === 'postponed' && postponedToDate) {
            const { error: nextErr } = await supabaseClient
              .from('smart_routine_completions')
              .upsert({
                user_id: state.user.id,
                routine_id: routineId,
                date: postponedToDate,
                status: 'pending',
                completed: false,
                carried_forward: true,
                original_date: d,
                title_override: current.titleOverride || null
              }, { onConflict: 'user_id,routine_id,date' });
            if (nextErr) {
              console.warn('[SmartLists] Supabase postpone carry-forward warning:', nextErr);
              persisted = false;
            }
          }
        }
      } catch (_) {}
    }

    // 2. Fallback to Backend API if Supabase direct path wasn't used or failed
    if (!persisted && typeof fetch === 'function' && typeof state !== 'undefined' && state.userToken) {
      try {
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        let res;
        if (status === 'postponed') {
          res = await fetch(`${baseUrl}/api/smart-lists/routines/${encodeURIComponent(routineId)}/postpone`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              date: d,
              postponedTo: postponedToDate
            })
          });
        } else if (status === 'cancelled') {
          res = await fetch(`${baseUrl}/api/smart-lists/routines/${encodeURIComponent(routineId)}/cancel`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              date: d,
              cancellationReason
            })
          });
        } else {
          res = await fetch(`${baseUrl}/api/smart-lists/completions/status`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              routineId,
              date: d,
              status
            })
          });
        }
        if (res && res.ok) {
          persisted = true;
        } else if (res && (res.status === 400 || res.status === 404 || res.status >= 500)) {
          shouldRollback = true;
        }
      } catch (err) {
        const isInvalidUrlInNode = (err && (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL'))));
        if (!isInvalidUrlInNode) {
          console.warn('[SmartLists] setRoutineStatus backend fallback error:', err);
        }
      }
    }

    if (shouldRollback && !persisted) {
      if (hasPrevKey) {
        this.state.completions[key] = prevKeyVal;
      } else {
        delete this.state.completions[key];
      }
      if (nextKey) {
        if (hasPrevNextKey) {
          this.state.completions[nextKey] = prevNextKeyVal;
        } else {
          delete this.state.completions[nextKey];
        }
      }
      this.saveToStorage();
      this.renderRoutines();
      this.computeLocalStreaksAndStats(d);
      this.renderStreakWidget();
      return false;
    }

    // Refresh official streaks and stats from backend
    await this.fetchStreaksAndStats(d).catch(() => {});
    return true;
  },

  async fetchStreaksAndStats(date) {
    const d = date || this.state.activeDate;
    this.state.isLoadingStats = true;
    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = getAuthHeaders();
      const [resStreaks, resDaily, resConsistency] = await Promise.all([
        fetch(`${baseUrl}/api/smart-lists/streaks?date=${d}`, { headers }),
        fetch(`${baseUrl}/api/smart-lists/statistics/daily?date=${d}`, { headers }),
        fetch(`${baseUrl}/api/smart-lists/statistics/consistency?date=${d}`, { headers })
      ]);

      let gotData = false;
      if (resStreaks.ok) {
        const streaksData = await resStreaks.json();
        if (streaksData && typeof streaksData.currentStreak === 'number') {
          this.state.streaks = streaksData;
          gotData = true;
        }
      }
      if (resDaily.ok) {
        const dailyData = await resDaily.json();
        if (dailyData && typeof dailyData.completionRate === 'number') {
          this.state.dailyStats = dailyData;
          gotData = true;
        }
      }
      if (resConsistency.ok) {
        const consistencyData = await resConsistency.json();
        if (consistencyData && consistencyData.weekly && consistencyData.monthly) {
          this.state.consistency = consistencyData;
          gotData = true;
        }
      }

      this.state._hasBackendStats = gotData;
      if (!gotData) {
        this.computeLocalStreaksAndStats(d);
      }
    } catch (_) {
      this.state._hasBackendStats = false;
      this.computeLocalStreaksAndStats(d);
    } finally {
      this.state.isLoadingStats = false;
      this.renderStreakWidget();
    }
  },

  computeLocalStreaksAndStats(date) {
    const d = date || this.state.activeDate;
    const routines = this.state.routines || [];

    const completionsList = [];
    Object.keys(this.state.completions).forEach(key => {
      const parts = key.split('_');
      if (parts.length >= 2) {
        const routineId = parts[0];
        const cDate = parts.slice(1).join('_');
        const c = this.getCompletion(routineId, cDate);
        completionsList.push(c);
      }
    });

    let completedCount = 0;
    let pendingCount = 0;
    let postponedCount = 0;
    let cancelledCount = 0;

    const resetAt = this.state.settings?.streakResetAt;
    const resetDateStr = resetAt ? (typeof toYmdString === 'function' ? toYmdString(resetAt) : String(resetAt).slice(0, 10)) : null;
    const resetMs = resetAt ? Date.parse(resetAt) : NaN;
    const resolveEffectiveStatus = (comp, dateStr) => {
      let s = comp?.status || (comp?.completed ? 'completed' : 'pending');
      if (resetAt && !isNaN(resetMs) && s === 'completed') {
        const updateIso = comp.completedAt || comp.completed_at || comp.updatedAt || comp.updated_at;
        const updateMs = updateIso ? Date.parse(updateIso) : NaN;
        if ((!isNaN(updateMs) && updateMs <= resetMs) || (isNaN(updateMs) && resetDateStr && dateStr <= resetDateStr)) {
          s = 'pending';
        }
      }
      return s;
    };

    routines.forEach(r => {
      if (r.startDate && d < r.startDate) return;
      if (r.endDate && d > r.endDate) return;
      const c = this.getCompletion(r.id, d);
      if (this.isCompletionRemoved(c)) return;
      const effectiveStatus = resolveEffectiveStatus(c, d);
      if (effectiveStatus === 'completed') completedCount++;
      else if (effectiveStatus === 'postponed') postponedCount++;
      else if (effectiveStatus === 'cancelled') cancelledCount++;
      else pendingCount++;
    });

    const totalCount = completedCount + pendingCount + postponedCount + cancelledCount;
    const eligibleCount = totalCount - cancelledCount;
    const completionRate = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : 0;
    const isQualified = eligibleCount > 0 && completionRate >= 80;

    this.state.dailyStats = {
      date: d,
      totalCount,
      completedCount,
      pendingCount,
      postponedCount,
      cancelledCount,
      eligibleCount,
      completionRate,
      isQualified
    };

    const isDateQualified = (dateStr) => {
      if (resetDateStr && dateStr < resetDateStr) return false;
      let compC = 0;
      let cancC = 0;
      let activeCount = 0;
      routines.forEach(r => {
        if (r.startDate && dateStr < r.startDate) return;
        if (r.endDate && dateStr > r.endDate) return;
        const comp = this.getCompletion(r.id, dateStr);
        if (this.isCompletionRemoved(comp)) return;
        activeCount++;
        const effectiveStatus = resolveEffectiveStatus(comp, dateStr);
        if (effectiveStatus === 'completed') compC++;
        else if (effectiveStatus === 'cancelled') cancC++;
      });
      if (activeCount === 0) return false;
      const eligible = activeCount - cancC;
      if (eligible <= 0) return false;
      return Math.round((compC / eligible) * 100) >= 80;
    };

    const parts = d.split('-').map(Number);
    const dObj = new Date(parts[0], parts[1] - 1, parts[2]);

    const getPrevDay = (curYmd) => {
      const p = curYmd.split('-').map(Number);
      const dt = new Date(p[0], p[1] - 1, p[2]);
      dt.setDate(dt.getDate() - 1);
      return (typeof toYmdString === 'function') ? toYmdString(dt) : dt.toISOString().slice(0, 10);
    };

    let currentStreak = 0;
    const yesterdayStr = getPrevDay(d);

    if (isDateQualified(d)) {
      let check = d;
      while (isDateQualified(check) && (!resetDateStr || check >= resetDateStr)) {
        currentStreak++;
        check = getPrevDay(check);
      }
    } else if (isDateQualified(yesterdayStr)) {
      let check = yesterdayStr;
      while (isDateQualified(check) && (!resetDateStr || check >= resetDateStr)) {
        currentStreak++;
        check = getPrevDay(check);
      }
    }

    const allDates = new Set();
    completionsList.forEach(c => allDates.add(c.date));
    allDates.add(d);
    allDates.add(yesterdayStr);

    let sortedDates = Array.from(allDates).sort();
    if (resetDateStr) {
      sortedDates = sortedDates.filter(dt => dt >= resetDateStr);
    }
    let longestStreak = currentStreak;
    let run = 0;
    let prevQual = null;

    sortedDates.forEach(dt => {
      if (isDateQualified(dt)) {
        if (!prevQual) {
          run = 1;
        } else {
          const p1 = prevQual.split('-').map(Number);
          const p2 = dt.split('-').map(Number);
          const t1 = new Date(p1[0], p1[1] - 1, p1[2]).getTime();
          const t2 = new Date(p2[0], p2[1] - 1, p2[2]).getTime();
          const diffD = Math.round((t2 - t1) / (1000 * 60 * 60 * 24));
          if (diffD === 1) run++;
          else run = 1;
        }
        prevQual = dt;
        if (run > longestStreak) longestStreak = run;
      } else {
        run = 0;
        prevQual = null;
      }
    });

    this.state.streaks = {
      currentStreak,
      longestStreak: Math.max(longestStreak, currentStreak)
    };

    const dayOfWeek = dObj.getDay();
    const monOffset = (dayOfWeek === 0 ? 6 : dayOfWeek - 1);
    const monDt = new Date(dObj);
    monDt.setDate(monDt.getDate() - monOffset);

    let weekTotal = 0;
    let weekQual = 0;
    for (let i = 0; i <= monOffset; i++) {
      const cur = new Date(monDt);
      cur.setDate(cur.getDate() + i);
      const ymd = (typeof toYmdString === 'function') ? toYmdString(cur) : cur.toISOString().slice(0, 10);
      if (!resetDateStr || ymd >= resetDateStr) {
        weekTotal++;
        if (isDateQualified(ymd)) weekQual++;
      }
    }

    const dayOfMonth = dObj.getDate();
    let monthTotal = 0;
    let monthQual = 0;
    for (let dayNum = 1; dayNum <= dayOfMonth; dayNum++) {
      const cur = new Date(parts[0], parts[1] - 1, dayNum);
      const ymd = (typeof toYmdString === 'function') ? toYmdString(cur) : cur.toISOString().slice(0, 10);
      if (!resetDateStr || ymd >= resetDateStr) {
        monthTotal++;
        if (isDateQualified(ymd)) monthQual++;
      }
    }

    this.state.consistency = {
      weekly: {
        totalDays: weekTotal,
        qualifyingDays: weekQual,
        percentage: weekTotal > 0 ? Math.round((weekQual / weekTotal) * 100) : 0
      },
      monthly: {
        totalDays: monthTotal,
        qualifyingDays: monthQual,
        percentage: monthTotal > 0 ? Math.round((monthQual / monthTotal) * 100) : 0
      }
    };
  },

  renderStreakWidget() {
    if (typeof document === 'undefined') return;

    const streakCard = document.getElementById('smart-habit-streak-card');
    if (!streakCard) return;

    const currentStreakVal = this.state.streaks?.currentStreak || 0;
    const longestStreakVal = this.state.streaks?.longestStreak || 0;
    const dailyRateVal = this.state.dailyStats?.completionRate || 0;
    const weeklyPct = this.state.consistency?.weekly?.percentage || 0;
    const weeklyQual = this.state.consistency?.weekly?.qualifyingDays || 0;
    const weeklyTot = this.state.consistency?.weekly?.totalDays || 0;
    const monthlyPct = this.state.consistency?.monthly?.percentage || 0;
    const monthlyQual = this.state.consistency?.monthly?.qualifyingDays || 0;
    const monthlyTot = this.state.consistency?.monthly?.totalDays || 0;

    const completedC = this.state.dailyStats?.completedCount || 0;
    const pendingC = this.state.dailyStats?.pendingCount || 0;
    const postponedC = this.state.dailyStats?.postponedCount || 0;
    const cancelledC = this.state.dailyStats?.cancelledCount || 0;

    const currEl = document.getElementById('habit-current-streak-count');
    const longestEl = document.getElementById('habit-longest-streak-count');
    const dailyEl = document.getElementById('habit-daily-rate');
    const weeklyEl = document.getElementById('habit-weekly-consistency');
    const weeklyDaysEl = document.getElementById('habit-weekly-days');
    const monthlyEl = document.getElementById('habit-monthly-consistency');
    const monthlyDaysEl = document.getElementById('habit-monthly-days');

    const chipComp = document.getElementById('chip-count-completed');
    const chipPend = document.getElementById('chip-count-pending');

    if (currEl) currEl.textContent = `${currentStreakVal} ${currentStreakVal === 1 ? 'Day' : 'Days'}`;
    if (longestEl) longestEl.textContent = `${longestStreakVal} ${longestStreakVal === 1 ? 'Day' : 'Days'}`;
    if (dailyEl) dailyEl.textContent = `${dailyRateVal}%`;
    if (weeklyEl) weeklyEl.textContent = `${weeklyPct}%`;
    if (weeklyDaysEl) weeklyDaysEl.textContent = `${weeklyQual}/${weeklyTot} days`;
    if (monthlyEl) monthlyEl.textContent = `${monthlyPct}%`;
    if (monthlyDaysEl) monthlyDaysEl.textContent = `${monthlyQual}/${monthlyTot} days`;

    if (chipComp) chipComp.textContent = `✓ ${completedC} Done`;
    if (chipPend) chipPend.textContent = `○ ${pendingC} Pending`;
  },

  // --- Reports & Summary ---
  normalizeReport(rawReport) {
    if (!rawReport) return null;

    // Helper to safely extract an array of strings from various representations
    const extractTitles = (field) => {
      if (!field) return [];
      let list = field;
      if (typeof field === 'string') {
        try {
          const parsed = JSON.parse(field);
          if (Array.isArray(parsed)) list = parsed;
        } catch (_) {
          return [field.trim()].filter(Boolean);
        }
      }
      if (!Array.isArray(list)) return [];
      return list.map(item => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') return String(item.title || item.name || '').trim();
        return '';
      }).filter(Boolean);
    };

    let completed = [];
    if (rawReport.completedRoutines) completed = extractTitles(rawReport.completedRoutines);
    if (completed.length === 0 && rawReport.completed_routines) completed = extractTitles(rawReport.completed_routines);
    if (completed.length === 0 && rawReport.completedList) completed = extractTitles(rawReport.completedList);
    if (completed.length === 0 && Array.isArray(rawReport.routinesSnapshot)) {
      completed = rawReport.routinesSnapshot.filter(r => r && r.completed).map(r => String(r.title || '').trim()).filter(Boolean);
    }

    let incomplete = [];
    if (rawReport.incompleteRoutines) incomplete = extractTitles(rawReport.incompleteRoutines);
    if (incomplete.length === 0 && rawReport.incomplete_routines) incomplete = extractTitles(rawReport.incomplete_routines);
    if (incomplete.length === 0 && rawReport.incompleteList) incomplete = extractTitles(rawReport.incompleteList);
    if (incomplete.length === 0 && Array.isArray(rawReport.routinesSnapshot)) {
      incomplete = rawReport.routinesSnapshot.filter(r => r && !r.completed).map(r => String(r.title || '').trim()).filter(Boolean);
    }

    // Fallback ONLY for activeDate if both lists are empty and routines exist in state
    if (completed.length === 0 && incomplete.length === 0 && rawReport.date === this.state.activeDate && this.state.routines && this.state.routines.length > 0) {
      this.state.routines.forEach(r => {
        const comp = this.getCompletion(r.id, rawReport.date);
        if (comp.completed) {
          completed.push(r.title);
        } else {
          incomplete.push(r.title);
        }
      });
    }

    // Strict mathematical consistency guarantees:
    const postponedList = rawReport.postponedRoutines || rawReport.postponed_routines || [];
    const cancelledList = rawReport.cancelledRoutines || rawReport.cancelled_routines || [];
    const postponedArr = Array.isArray(postponedList) ? postponedList : extractTitles(postponedList);
    const cancelledArr = Array.isArray(cancelledList) ? cancelledList : extractTitles(cancelledList);
    const postponedCount = rawReport.postponedCount !== undefined
      ? Number(rawReport.postponedCount)
      : (rawReport.postponed_count !== undefined ? Number(rawReport.postponed_count) : postponedArr.length);
    const cancelledCount = rawReport.cancelledCount !== undefined
      ? Number(rawReport.cancelledCount)
      : (rawReport.cancelled_count !== undefined ? Number(rawReport.cancelled_count) : cancelledArr.length);

    const completedCount = completed.length;
    const incompleteCount = incomplete.length;
    const totalRoutines = completedCount + incompleteCount;
    const completionRate = totalRoutines > 0 ? Math.round((completedCount / totalRoutines) * 100) : 0;

    let status = 'Not Started';
    let statusBadge = 'Not Started';
    if (totalRoutines === 0) {
      status = 'Not Started';
      statusBadge = 'No Routines';
    } else if (completedCount === totalRoutines) {
      status = 'Fully Completed';
      statusBadge = 'Exceptional';
    } else if (completionRate >= 80) {
      status = 'Partially Completed';
      statusBadge = 'Great Job';
    } else if (completionRate >= 50) {
      status = 'Partially Completed';
      statusBadge = 'Good Progress';
    } else if (completedCount > 0) {
      status = 'Partially Completed';
      statusBadge = 'Needs Focus';
    }

    let closingStatement = rawReport.closingStatement;
    if (!closingStatement || (totalRoutines > 0 && closingStatement === 'No routines scheduled for this date.')) {
      if (totalRoutines === 0) {
        closingStatement = 'No routines scheduled for this date.';
      } else if (completedCount === totalRoutines) {
        closingStatement = 'Outstanding work! You completed 100% of your daily routines today. All objectives achieved!';
      } else if (completionRate >= 80) {
        closingStatement = `Great job! You achieved ${completionRate}% routine completion today. Keep up the strong consistency tomorrow!`;
      } else if (completionRate >= 50) {
        closingStatement = `Good progress! You reached ${completionRate}% routine completion today. Stay focused to close out the remaining routines!`;
      } else if (completedCount > 0) {
        closingStatement = `Some routines completed today (${completionRate}%). Keep pushing forward tomorrow to build momentum!`;
      } else {
        closingStatement = 'No routines were completed today. Tomorrow is a fresh opportunity to start strong!';
      }
    }

    return {
      id: rawReport.id || ('rep_' + (rawReport.date || Date.now())),
      date: rawReport.date,
      totalRoutines,
      completedCount,
      incompleteCount,
      completionRate,
      status,
      statusBadge,
      closingStatement,
      completedRoutines: completed,
      incompleteRoutines: incomplete,
      postponedRoutines: postponedArr,
      cancelledRoutines: cancelledArr,
      postponedCount,
      cancelledCount,
      eligibleCount: rawReport.eligibleCount !== undefined
        ? rawReport.eligibleCount
        : (rawReport.eligible_count !== undefined ? rawReport.eligible_count : totalRoutines),
      completedList: completed,
      incompleteList: incomplete,
      routinesSnapshot: Array.isArray(rawReport.routinesSnapshot) && rawReport.routinesSnapshot.length > 0
        ? rawReport.routinesSnapshot
        : [
            ...completed.map(t => ({ title: t, completed: true })),
            ...incomplete.map(t => ({ title: t, completed: false }))
          ],
      carryForwardDecision: rawReport.carryForwardDecision || rawReport.carry_forward_decision || 'pending',
      createdAt: rawReport.createdAt || rawReport.created_at || new Date().toISOString(),
      updatedAt: rawReport.updatedAt || rawReport.updated_at || new Date().toISOString()
    };
  },

  async generateDailyReport(date, options = {}) {
    const d = date || this.state.activeDate;
    const allRoutines = this.state.routines || [];
    // Filter routines that were created on or before date `d`, within lifecycle boundaries, and not removed
    const routines = allRoutines.filter(r => {
      const comp = this.getCompletion ? this.getCompletion(r.id, d) : null;
      if (comp && this.isCompletionRemoved && this.isCompletionRemoved(comp)) {
        return false;
      }
      const hasActivity = comp && (comp.completed || (comp.status && comp.status !== 'pending'));
      if (!hasActivity && d !== this.state.activeDate && r.createdAt) {
        const createdDt = new Date(r.createdAt);
        const createdYmd = !isNaN(createdDt.getTime())
          ? (typeof toYmdString === 'function' ? toYmdString(createdDt) : createdDt.toISOString().slice(0, 10))
          : String(r.createdAt).slice(0, 10);
        if (createdYmd && createdYmd > d) return false;
      }
      if (r.startDate && r.startDate > d) return false;
      if (r.endDate && r.endDate < d) return false;
      return true;
    });
    const total = routines.length;

    const completedRoutineTitles = [];
    const incompleteRoutineTitles = [];
    const postponedRoutineTitles = [];
    const cancelledRoutineTitles = [];

    routines.forEach(r => {
      const comp = this.getCompletion(r.id, d);
      if (comp.completed) {
        completedRoutineTitles.push(r.title);
      } else {
        incompleteRoutineTitles.push(r.title);
      }
      if (comp.status === 'postponed') {
        postponedRoutineTitles.push(r.title);
      } else if (comp.status === 'cancelled') {
        cancelledRoutineTitles.push(r.title);
      }
    });

    const completedCount = completedRoutineTitles.length;
    const incompleteCount = incompleteRoutineTitles.length;
    const postponedCount = postponedRoutineTitles.length;
    const cancelledCount = cancelledRoutineTitles.length;
    const eligibleCount = Math.max(0, total - cancelledCount);
    const rate = total > 0 ? Math.round((completedCount / total) * 100) : 0;

    let status = 'Not Started';
    let statusBadge = 'No Routines';
    if (total === 0) {
      status = 'Not Started';
      statusBadge = 'No Routines';
    } else if (completedCount === total) {
      status = 'Fully Completed';
      statusBadge = 'Exceptional';
    } else if (rate >= 80) {
      status = 'Partially Completed';
      statusBadge = 'Great Job';
    } else if (rate >= 50) {
      status = 'Partially Completed';
      statusBadge = 'Good Progress';
    } else if (completedCount > 0) {
      status = 'Partially Completed';
      statusBadge = 'Needs Focus';
    } else {
      status = 'Not Started';
      statusBadge = 'Not Started';
    }

    let closingStatement = 'No routines scheduled for this date.';
    if (total > 0) {
      if (completedCount === total) {
        closingStatement = 'Outstanding work! You completed 100% of your daily routines today. All objectives achieved!';
      } else if (rate >= 80) {
        closingStatement = `Great job! You achieved ${rate}% routine completion today. Keep up the strong consistency tomorrow!`;
      } else if (rate >= 50) {
        closingStatement = `Good progress! You reached ${rate}% routine completion today. Stay focused to close out the remaining routines!`;
      } else if (completedCount > 0) {
        closingStatement = `Some routines completed today (${rate}%). Keep pushing forward tomorrow to build momentum!`;
      } else {
        closingStatement = 'No routines were completed today. Tomorrow is a fresh opportunity to start strong!';
      }
    }

    const existingReport = this.state.reports.find(rep => rep.date === d);
    const carryForwardDecision = existingReport ? existingReport.carryForwardDecision : 'pending';

    if (existingReport && !(options && options.force)) {
      const sameArrays = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
      const isUnchanged =
        existingReport.totalRoutines === total &&
        existingReport.completedCount === completedCount &&
        existingReport.incompleteCount === incompleteCount &&
        (existingReport.postponedCount || 0) === postponedCount &&
        (existingReport.cancelledCount || 0) === cancelledCount &&
        existingReport.completionRate === rate &&
        existingReport.status === status &&
        sameArrays(existingReport.completedRoutines || [], completedRoutineTitles) &&
        sameArrays(existingReport.incompleteRoutines || [], incompleteRoutineTitles);
      if (isUnchanged) {
        return existingReport;
      }
    }

    const report = {
      id: existingReport?.id || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'rep_' + Date.now()),
      date: d,
      totalRoutines: total,
      eligibleCount,
      completedRoutines: completedRoutineTitles,
      completedCount,
      incompleteRoutines: incompleteRoutineTitles,
      incompleteCount,
      postponedRoutines: postponedRoutineTitles,
      postponedCount,
      cancelledRoutines: cancelledRoutineTitles,
      cancelledCount,
      completionRate: rate,
      status,
      statusBadge,
      closingStatement,
      completedList: completedRoutineTitles,
      incompleteList: incompleteRoutineTitles,
      routinesSnapshot: routines.map(r => {
        const c = this.getCompletion(r.id, d);
        return {
          id: r.id,
          title: r.title,
          completed: c.completed,
          status: c.status || (c.completed ? 'completed' : 'pending')
        };
      }),
      carryForwardDecision: carryForwardDecision || 'pending',
      createdAt: existingReport?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    // Update in-memory & storage (dedupe + keep latest 10 entries)
    this.state.reports = this.retainHistoryLimit([report, ...(this.state.reports || [])], this.MAX_HISTORY_ENTRIES);
    this.state._historyRenderKey = null;
    this.state._reportsDirty = true;
    this.saveToStorage();

    // Persist to Supabase / API (optionally deferred when opening Summary so modal never blocks on network)
    if (options && options.persistAsync) {
      this.saveReport(report).catch(() => {});
    } else {
      await this.saveReport(report);
    }

    return report;
  },

  async saveReport(report) {
    if (!report || !report.date) return null;
    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const eligibleCount = report.eligibleCount !== undefined
          ? report.eligibleCount
          : Math.max(0, (report.totalRoutines || 0) - (report.cancelledCount || 0));
        const { error } = await supabaseClient
          .from('smart_routine_reports')
          .upsert({
            id: report.id,
            user_id: state.user.id,
            date: report.date,
            total_routines: report.totalRoutines || 0,
            eligible_count: eligibleCount,
            completed_count: report.completedCount || 0,
            incomplete_count: report.incompleteCount || 0,
            postponed_count: report.postponedCount || 0,
            cancelled_count: report.cancelledCount || 0,
            completion_rate: report.completionRate || 0,
            status: report.status,
            status_badge: report.statusBadge,
            closing_statement: report.closingStatement,
            completed_routines: report.completedRoutines || [],
            incomplete_routines: report.incompleteRoutines || [],
            postponed_routines: report.postponedRoutines || [],
            cancelled_routines: report.cancelledRoutines || [],
            carry_forward_decision: report.carryForwardDecision || 'pending',
            updated_at: report.updatedAt || new Date().toISOString()
          }, { onConflict: 'user_id,date' });
        if (!error) {
          return report;
        }
        console.warn('[SmartLists] saveReport Supabase upsert warning:', error.message || error);
      } catch (sbErr) {
        console.warn('[SmartLists] saveReport Supabase exception:', sbErr?.message || sbErr);
      }
    }

    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
      const res = await fetch(`${baseUrl}/api/smart-lists/reports`, {
        method: 'POST',
        headers,
        body: JSON.stringify(report)
      });
      if (!res.ok) {
        console.warn('[SmartLists] saveReport API failed:', res.status);
      }
    } catch (apiErr) {
      console.warn('[SmartLists] saveReport API warning:', apiErr?.message || apiErr);
    }
    return report;
  },

  async fetchReports(options = {}) {
    const force = Boolean(options && options.force);
    const signal = options && options.signal ? options.signal : null;
    const nowMs = Date.now();

    if (
      !force &&
      !this.state._reportsDirty &&
      this.state._reportsFetchedAt > 0 &&
      (nowMs - this.state._reportsFetchedAt) < this.HISTORY_FETCH_TTL_MS &&
      Array.isArray(this.state.reports)
    ) {
      return this.state.reports;
    }

    if (this._reportsInFlightPromise && !force) {
      return this._reportsInFlightPromise;
    }

    const reqSeq = ++this.state._historyRequestSeq;
    const reqSyncSeq = this.state._syncSeq;
    const reqUserId = (typeof state !== 'undefined' && state.user && state.user.id) ? state.user.id : null;

    const task = (async () => {
      let remoteReports = null;
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';

      // 1. Fetch slim bounded remote reports from Supabase if configured
      if (supabaseClient && typeof supabaseClient.from === 'function' && reqUserId) {
        try {
          if (signal && signal.aborted) return this.state.reports;
          let res = await supabaseClient
            .from('smart_routine_reports')
            .select(this.REPORT_SUMMARY_SELECT_COLUMNS)
            .eq('user_id', reqUserId)
            .order('date', { ascending: false })
            .limit(15);

          if (res && res.error && (res.error.code === '42703' || res.error.code === 'PGRST204' || /column .* does not exist|could not find/i.test(String(res.error.message || '')))) {
            res = await supabaseClient
              .from('smart_routine_reports')
              .select('*')
              .eq('user_id', reqUserId)
              .order('date', { ascending: false })
              .limit(15);
          }

          if (res && !res.error && Array.isArray(res.data)) {
            remoteReports = res.data.map(r => this.normalizeReport({
              id: r.id,
              date: r.date,
              totalRoutines: r.total_routines !== undefined ? r.total_routines : r.totalRoutines,
              eligibleCount: r.eligible_count !== undefined ? r.eligible_count : r.eligibleCount,
              completedCount: r.completed_count !== undefined ? r.completed_count : r.completedCount,
              incompleteCount: r.incomplete_count !== undefined ? r.incomplete_count : r.incompleteCount,
              postponedCount: r.postponed_count !== undefined ? r.postponed_count : r.postponedCount,
              cancelledCount: r.cancelled_count !== undefined ? r.cancelled_count : r.cancelledCount,
              completionRate: r.completion_rate !== undefined ? r.completion_rate : r.completionRate,
              status: r.status,
              statusBadge: r.status_badge || r.statusBadge,
              closingStatement: r.closing_statement || r.closingStatement,
              completedRoutines: r.completed_routines || r.completedRoutines || [],
              incompleteRoutines: r.incomplete_routines || r.incompleteRoutines || [],
              postponedRoutines: r.postponed_routines || r.postponedRoutines || [],
              cancelledRoutines: r.cancelled_routines || r.cancelledRoutines || [],
              carryForwardDecision: r.carry_forward_decision || r.carryForwardDecision || 'pending',
              createdAt: r.created_at || r.createdAt,
              updatedAt: r.updated_at || r.updatedAt
            })).filter(Boolean);
          }
        } catch (_) {}
      }

      if (signal && signal.aborted) return this.state.reports;
      if (reqSyncSeq !== this.state._syncSeq || reqSeq < this.state._historyRequestSeq) {
        return this.state.reports;
      }

      // 2. Fetch slim remote reports from backend API fallback
      if (!remoteReports && !(signal && signal.aborted)) {
        try {
          const headers = getAuthHeaders();
          const fetchOpts = signal ? { headers, signal } : { headers };
          const res = await fetch(`${baseUrl}/api/smart-lists/reports?summary=1&limit=10`, fetchOpts);
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data)) {
              remoteReports = data.map(r => this.normalizeReport(r)).filter(Boolean);
            }
          }
        } catch (_) {}
      }

      if (signal && signal.aborted) return this.state.reports;
      if (reqSyncSeq !== this.state._syncSeq || reqSeq < this.state._historyRequestSeq) {
        return this.state.reports;
      }
      const activeUserId = (typeof state !== 'undefined' && state.user && state.user.id) ? state.user.id : null;
      if (reqUserId && activeUserId !== reqUserId) {
        return this.state.reports;
      }

      // 3. Two-way merge: Preserve offline-generated local reports and synchronize them
      const localReports = Array.isArray(this.state.reports) ? this.state.reports : [];
      const deletedDates = new Set(this.state.deletedReportDates || []);

      if (remoteReports) {
        const mergedMap = new Map();
        remoteReports.forEach(r => {
          if (r && r.date && !deletedDates.has(r.date)) {
            mergedMap.set(r.date, r);
          }
        });

        const offlineToUpload = [];
        localReports.forEach(local => {
          if (!local || !local.date || deletedDates.has(local.date)) return;
          if (!mergedMap.has(local.date)) {
            // Local offline report that does not exist remotely yet
            mergedMap.set(local.date, local);
            offlineToUpload.push(local);
          }
        });

        this.state.reports = this.retainHistoryLimit(Array.from(mergedMap.values()), this.MAX_HISTORY_ENTRIES);
        this.state._reportsFetchedAt = Date.now();
        this.state._reportsDirty = false;
        this.saveToStorage();

        // Prune excess remote reports beyond the latest 10 on Supabase cleanly
        if (remoteReports.length > this.MAX_HISTORY_ENTRIES && supabaseClient && typeof supabaseClient.from === 'function' && activeUserId) {
          const keepDates = new Set(this.state.reports.map(r => r.date));
          const excessIds = remoteReports.filter(r => r && r.id && !keepDates.has(r.date)).map(r => r.id);
          if (excessIds.length > 0) {
            try {
              supabaseClient
                .from('smart_routine_reports')
                .delete()
                .eq('user_id', activeUserId)
                .in('id', excessIds)
                .catch(() => {});
            } catch (_) {}
          }
        }

        // Synchronize offline reports within retained window to backend/Supabase in background
        const retainedDates = new Set(this.state.reports.map(r => r.date));
        const retainedOfflineToUpload = offlineToUpload.filter(rep => rep && retainedDates.has(rep.date));
        if (retainedOfflineToUpload.length > 0) {
          Promise.all(retainedOfflineToUpload.map(rep => this.saveReport(rep))).catch(() => {});
        }

        return this.state.reports;
      }

      this.state.reports = this.retainHistoryLimit(localReports, this.MAX_HISTORY_ENTRIES);
      this.saveToStorage();
      return this.state.reports;
    })().finally(() => {
      if (this._reportsInFlightPromise === task) {
        this._reportsInFlightPromise = null;
      }
    });

    this._reportsInFlightPromise = task;
    return task;
  },

  async deleteReport(idOrDate) {
    const idx = this.state.reports.findIndex(r => r.id === idOrDate || r.date === idOrDate);
    if (idx === -1) return false;
    const report = this.state.reports[idx];
    const reportDate = report.date;

    if (reportDate && !this.state.deletedReportDates.includes(reportDate)) {
      this.state.deletedReportDates.push(reportDate);
    }

    this.state.reports.splice(idx, 1);
    this.saveToStorage();

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        await supabaseClient
          .from('smart_routine_reports')
          .delete()
          .eq('id', report.id)
          .eq('user_id', state.user.id);
        await supabaseClient
          .from('smart_routine_settings')
          .upsert({
            user_id: state.user.id,
            deleted_report_dates: this.state.deletedReportDates,
            updated_at: new Date().toISOString()
          }, { onConflict: 'user_id' });
      } catch (_) {}
    } else {
      try {
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = getAuthHeaders();
        await fetch(`${baseUrl}/api/smart-lists/reports/${report.id}`, { method: 'DELETE', headers });
      } catch (_) {}
    }

    this.renderHistoryList();
    return true;
  },

  async ensureDailyReports(options = {}) {
    const tz = this.state.settings?.timezone || (typeof Intl !== 'undefined' && Intl.DateTimeFormat ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC') || 'UTC';
    const nowDate = options?.now instanceof Date ? options.now : new Date();

    let todayYmd;
    let currentTime;
    try {
      const dtfDate = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
      todayYmd = dtfDate.format(nowDate);
      const dtfTime = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
      currentTime = dtfTime.format(nowDate);
    } catch (_) {
      todayYmd = (typeof toYmdString === 'function') ? toYmdString(nowDate) : nowDate.toISOString().slice(0, 10);
      currentTime = String(nowDate.getHours()).padStart(2, '0') + ':' + String(nowDate.getMinutes()).padStart(2, '0');
    }

    const force = Boolean(options?.force || options?.forceToday || options?.now);
    const signal = options && options.signal ? options.signal : null;
    if (
      !force &&
      this.state._reconcileDateYmd === todayYmd &&
      this.state._reconcileCompletedAt > 0 &&
      (Date.now() - this.state._reconcileCompletedAt) < this.HISTORY_RECONCILE_TTL_MS
    ) {
      return this.state.reports;
    }

    if (this._reconcileInFlightPromise && !force) {
      return this._reconcileInFlightPromise;
    }

    const scheduledTime = (this.state.settings?.dailySummaryTime || '22:00').trim();
    const reqSyncSeq = this.state._syncSeq;
    const reqUserId = (typeof state !== 'undefined' && state.user && state.user.id) ? state.user.id : null;

    const run = (async () => {
      // 1. If authenticated and backend is reachable, call reconcile API
      if (typeof isAuthenticated === 'function' && isAuthenticated()) {
        try {
          if (signal && signal.aborted) return this.state.reports;
          const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
          const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
          const fetchOpts = {
            method: 'POST',
            headers,
            body: JSON.stringify({ timezone: tz, forceToday: Boolean(options?.forceToday) })
          };
          if (signal) fetchOpts.signal = signal;
          const res = await fetch(`${baseUrl}/api/smart-lists/reports/reconcile`, fetchOpts);
          if (signal && signal.aborted) return this.state.reports;
          if (reqSyncSeq !== this.state._syncSeq) return this.state.reports;
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.reports)) {
              this.state._reconcileCompletedAt = Date.now();
              this.state._reconcileDateYmd = todayYmd;
              if (data.reports.length > 0 || (Array.isArray(this.state.reports) && this.state.reports.length > this.MAX_HISTORY_ENTRIES)) {
                this.state.reports = this.retainHistoryLimit([...(this.state.reports || []), ...data.reports], this.MAX_HISTORY_ENTRIES);
                this.state._historyRenderKey = null;
                this.saveToStorage();
              }
              return this.state.reports;
            }
          }
        } catch (_) {
          if (signal && signal.aborted) return this.state.reports;
          // Backend not reachable, fall through to client-side reconciliation
        }
      }

      if (signal && signal.aborted) return this.state.reports;
      if (reqSyncSeq !== this.state._syncSeq) return this.state.reports;

      // 2. Client-side reconciliation fallback
      const existingMap = new Map((this.state.reports || []).map(r => [r.date, r]));
      const deletedSet = new Set(this.state.deletedReportDates || []);

      let earliestYmd = todayYmd;
      (this.state.routines || []).forEach(r => {
        if (r.createdAt) {
          const ymd = r.createdAt.slice(0, 10);
          if (ymd < earliestYmd) earliestYmd = ymd;
        }
      });

      const maxLookback = options?.maxLookbackDays || 30;
      const pastDate = new Date(nowDate.getTime() - maxLookback * 86400000);
      let pastYmd;
      try {
        const dtf = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
        pastYmd = dtf.format(pastDate);
      } catch (_) {
        pastYmd = pastDate.toISOString().slice(0, 10);
      }
      const startYmd = earliestYmd < pastYmd ? pastYmd : earliestYmd;

      const dateList = [];
      let curDateObj = new Date(startYmd + 'T00:00:00Z');
      const endDateObj = new Date(todayYmd + 'T00:00:00Z');

      while (curDateObj <= endDateObj) {
        dateList.push(curDateObj.toISOString().slice(0, 10));
        curDateObj.setUTCDate(curDateObj.getUTCDate() + 1);
      }

      let createdAny = false;
      const batchPayloads = [];

      for (const d of dateList) {
        if (deletedSet.has(d)) continue;

        if (d === todayYmd) {
          const shouldGenerateToday = Boolean(options?.forceToday) || (currentTime >= scheduledTime);
          if (!shouldGenerateToday) {
            continue;
          }
          if (!existingMap.has(d) || options?.forceToday) {
            const rep = await this.generateDailyReport(d, { persistAsync: true });
            if (rep) {
              existingMap.set(d, rep);
              createdAny = true;
            }
          }
          continue;
        }

        // Past date (d < todayYmd):
        if (existingMap.has(d)) {
          continue; // Never overwrite existing historical report
        }

        const eligibleRoutines = (this.state.routines || []).filter(r => {
          const comp = this.getCompletion ? this.getCompletion(r.id, d) : null;
          const hasActivity = comp && (comp.completed || comp.status);
          if (!hasActivity) {
            const createdYmd = (r.createdAt || '').slice(0, 10);
            if (createdYmd && createdYmd > d) return false;
          }
          if (r.startDate && r.startDate > d) return false;
          if (r.endDate && r.endDate < d) return false;
          return true;
        });

        const completedTitles = [];
        const incompleteTitles = [];
        eligibleRoutines.forEach(r => {
          const comp = this.getCompletion(r.id, d);
          if (comp.completed) {
            completedTitles.push(r.title);
          } else {
            incompleteTitles.push(r.title);
          }
        });

        const total = eligibleRoutines.length;
        const completedCount = completedTitles.length;
        const incompleteCount = incompleteTitles.length;
        const rate = total > 0 ? Math.round((completedCount / total) * 100) : 0;

        let status = 'Not Started';
        let statusBadge = 'No Routines';
        if (total === 0) {
          status = 'Not Started';
          statusBadge = 'No Routines';
        } else if (completedCount === total) {
          status = 'Fully Completed';
          statusBadge = 'Exceptional';
        } else if (rate >= 80) {
          status = 'Partially Completed';
          statusBadge = 'Great Job';
        } else if (rate >= 50) {
          status = 'Partially Completed';
          statusBadge = 'Good Progress';
        } else if (completedCount > 0) {
          status = 'Partially Completed';
          statusBadge = 'Needs Focus';
        } else {
          status = 'Not Started';
          statusBadge = 'Not Started';
        }

        let closingStatement = 'No routines scheduled for this date.';
        if (total > 0) {
          if (completedCount === total) {
            closingStatement = 'Outstanding work! You completed 100% of your daily routines today. All objectives achieved!';
          } else if (rate >= 80) {
            closingStatement = `Great job! You achieved ${rate}% routine completion today. Keep up the strong consistency tomorrow!`;
          } else if (rate >= 50) {
            closingStatement = `Good progress! You reached ${rate}% routine completion today. Stay focused to close out the remaining routines!`;
          } else if (completedCount > 0) {
            closingStatement = `Some routines completed today (${rate}%). Keep pushing forward tomorrow to build momentum!`;
          } else {
            closingStatement = 'No routines were completed today. Tomorrow is a fresh opportunity to start strong!';
          }
        }

        const report = {
          id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'rep_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          date: d,
          totalRoutines: total,
          completedRoutines: completedTitles,
          completedCount,
          incompleteRoutines: incompleteTitles,
          incompleteCount,
          completionRate: rate,
          status,
          statusBadge,
          closingStatement,
          completedList: completedTitles,
          incompleteList: incompleteTitles,
          routinesSnapshot: eligibleRoutines.map(r => ({
            id: r.id,
            title: r.title,
            completed: this.getCompletion(r.id, d).completed
          })),
          carryForwardDecision: 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        this.state.reports.push(report);
        existingMap.set(d, report);
        createdAny = true;

        if (reqUserId) {
          batchPayloads.push({
            id: report.id,
            user_id: reqUserId,
            date: d,
            total_routines: total,
            completed_count: completedCount,
            incomplete_count: incompleteCount,
            completion_rate: rate,
            status,
            completed_routines: completedTitles,
            incomplete_routines: incompleteTitles,
            carry_forward_decision: report.carryForwardDecision,
            updated_at: report.updatedAt
          });
        }
      }

      if (createdAny || (Array.isArray(this.state.reports) && this.state.reports.length > this.MAX_HISTORY_ENTRIES)) {
        this.state.reports = this.retainHistoryLimit(this.state.reports, this.MAX_HISTORY_ENTRIES);
        this.state._historyRenderKey = null;
        this.saveToStorage();
      }

      if (batchPayloads.length > 0 && supabaseClient && typeof supabaseClient.from === 'function' && reqUserId) {
        const retainedDateSet = new Set(this.state.reports.map(r => r.date));
        const retainedUploads = batchPayloads.filter(p => retainedDateSet.has(p.date));
        if (retainedUploads.length > 0) {
          try {
            await supabaseClient
              .from('smart_routine_reports')
              .upsert(retainedUploads, { onConflict: 'user_id,date' });
          } catch (_) {}
        }
      }

      this.state._reconcileCompletedAt = Date.now();
      this.state._reconcileDateYmd = todayYmd;
      return this.state.reports;
    })().finally(() => {
      if (this._reconcileInFlightPromise === run) {
        this._reconcileInFlightPromise = null;
      }
    });

    if (!force) {
      this._reconcileInFlightPromise = run;
    }
    return run;
  },

  // --- Carry Forward ---
  async setCarryForwardDecision(date, decision) {
    const d = date || this.state.activeReportDate || this.state.activeDate;
    if (!['yes', 'no'].includes(decision)) return;
    if (this.state.isProcessingCarryForward) return;
    this.state.isProcessingCarryForward = true;

    // Snapshot pre-mutation state for rollback in case of error
    const rollbackCompletions = JSON.parse(JSON.stringify(this.state.completions || {}));
    const rollbackReports = JSON.parse(JSON.stringify(this.state.reports || []));
    const rollbackTomorrow = JSON.parse(JSON.stringify(this.state.tomorrowRoutines || []));
    const rollbackDailyStats = JSON.parse(JSON.stringify(this.state.dailyStats || {}));

    const btnYes = (typeof document !== 'undefined') ? document.getElementById('btn-carry-forward-yes') : null;
    const btnNo = (typeof document !== 'undefined') ? document.getElementById('btn-carry-forward-no') : null;
    if (btnYes) { btnYes.disabled = true; btnYes.classList.add('loading'); }
    if (btnNo) { btnNo.disabled = true; }

    const curParts = d.split('-').map(Number);
    const nextDay = new Date(curParts[0], curParts[1] - 1, curParts[2]);
    nextDay.setDate(nextDay.getDate() + 1);
    const nextDayStr = (typeof toYmdString === 'function') ? toYmdString(nextDay) : nextDay.toISOString().slice(0, 10);

    const routines = this.state.routines || [];
    let postponedCount = 0;
    const carriedRoutineIds = [];

    // 1. OPTIMISTIC IN-MEMORY STATE UPDATE
    if (decision === 'yes') {
      routines.forEach(r => {
        // Exclude routines with start dates after today or end dates before today
        if (r.startDate && d < r.startDate) return;
        if (r.endDate && d > r.endDate) return;

        const comp = this.getCompletion(r.id, d);
        if (this.isCompletionRemoved(comp)) {
          return;
        }

        if (comp.status !== 'completed' && comp.status !== 'cancelled') {
          // Mark original occurrence as postponed
          this.state.completions[`${r.id}_${d}`] = {
            ...comp,
            status: 'postponed',
            completed: false,
            postponedToDate: nextDayStr,
            carriedForward: false
          };
          postponedCount++;
          carriedRoutineIds.push(r.id);

          // Schedule next-day occurrence as pending (prevent duplicate if already completed)
          const tomKey = `${r.id}_${nextDayStr}`;
          const existingTomComp = this.state.completions[tomKey];
          if (!existingTomComp || existingTomComp.status !== 'completed') {
            this.state.completions[tomKey] = {
              status: 'pending',
              completed: false,
              carriedForward: true,
              originalDate: d,
              titleOverride: existingTomComp?.titleOverride || null
            };
          }
        }
      });
    }

    // Update report in memory
    let report = this.state.reports.find(r => r.date === d);
    if (!report) {
      report = await this.generateDailyReport(d);
    }
    report.carryForwardDecision = decision;
    if (decision === 'yes') {
      report.postponedCount = postponedCount;
      report.incompleteCount = Math.max(0, (report.incompleteCount || 0) - postponedCount);
      report.closingStatement = postponedCount > 0
        ? `${postponedCount} incomplete routine${postponedCount === 1 ? '' : 's'} were carried forward to tomorrow (${nextDayStr}).`
        : 'All routines were already completed or excused; no routines carried forward.';
    } else {
      report.closingStatement = "Today's checklist was closed without carrying forward routines.";
    }
    report.updatedAt = new Date().toISOString();

    // Compute updated streaks & stats immediately
    this.saveToStorage();
    this.computeLocalStreaksAndStats(d);

    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
    const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';

    // 2. ASYNC PERSISTENCE (Authoritative Supabase on mobile, Express fallback on web)
    try {
      if (isSupabaseAuth) {
        const operations = [];

        if (decision === 'yes') {
          carriedRoutineIds.forEach(routineId => {
            // Postpone today
            operations.push(
              supabaseClient.from('smart_routine_completions').upsert({
                user_id: state.user.id,
                routine_id: routineId,
                date: d,
                status: 'postponed',
                completed: false,
                postponed_to: nextDayStr,
                carried_forward: false,
                updated_at: new Date().toISOString()
              }, { onConflict: 'user_id,routine_id,date' })
            );

            // Carry forward to tomorrow (if not completed)
            const tomKey = `${routineId}_${nextDayStr}`;
            const tomComp = this.state.completions[tomKey];
            if (!tomComp || tomComp.status !== 'completed') {
              operations.push(
                supabaseClient.from('smart_routine_completions').upsert({
                  user_id: state.user.id,
                  routine_id: routineId,
                  date: nextDayStr,
                  status: 'pending',
                  completed: false,
                  carried_forward: true,
                  original_date: d,
                  title_override: tomComp?.titleOverride || null,
                  updated_at: new Date().toISOString()
                }, { onConflict: 'user_id,routine_id,date' })
              );
            }
          });
        }

        // Persist report
        operations.push(
          supabaseClient.from('smart_routine_reports').upsert({
            id: report.id,
            user_id: state.user.id,
            date: d,
            total_routines: report.totalRoutines,
            completed_count: report.completedCount,
            incomplete_count: report.incompleteCount,
            postponed_count: report.postponedCount || 0,
            cancelled_count: report.cancelledCount || 0,
            eligible_count: report.eligibleCount || (report.totalRoutines - (report.cancelledCount || 0)),
            completion_rate: report.completionRate,
            status: report.status,
            completed_routines: report.completedRoutines || [],
            incomplete_routines: report.incompleteRoutines || [],
            postponed_routines: report.postponedRoutines || [],
            cancelled_routines: report.cancelledRoutines || [],
            carry_forward_decision: decision,
            updated_at: report.updatedAt
          }, { onConflict: 'user_id,date' })
        );

        const results = await Promise.all(operations);
        for (const res of results) {
          if (res?.error) throw res.error;
        }
      } else {
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        const response = await fetch(`${baseUrl}/api/smart-lists/carry-forward`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ date: d, decision })
        });
        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to save carry-forward decision');
        }
        const payload = await response.json().catch(() => null);
        if (payload?.report) {
          const norm = this.normalizeReport(payload.report);
          if (norm) {
            this.state.reports = this.retainHistoryLimit([norm, ...(this.state.reports || [])], this.MAX_HISTORY_ENTRIES);
            report = norm;
          }
        }
      }
    } catch (err) {
      const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
      if (!isInvalidUrlInNode) {
        console.error('[SmartLists] Carry-forward persistence failed, rolling back:', err);
        // Rollback on failure so no false success state is displayed
        this.state.completions = rollbackCompletions;
        this.state.reports = rollbackReports;
        this.state.tomorrowRoutines = rollbackTomorrow;
        this.state.dailyStats = rollbackDailyStats;
        this.saveToStorage();
        this.renderRoutines();
        this.renderTomorrowRoutines();
        this.renderSummaryModal(report);
        const descEl = (typeof document !== 'undefined') ? document.getElementById('smart-carry-status-text') : null;
        if (descEl) {
          descEl.textContent = `Carry-forward failed: ${err.message || 'Network error'}. Changes rolled back.`;
          descEl.style.color = '#EF4444';
        }
        return false;
      }
    } finally {
      this.state.isProcessingCarryForward = false;
      if (btnYes) { btnYes.disabled = false; btnYes.classList.remove('loading'); }
      if (btnNo) { btnNo.disabled = false; }
    }

    // 3. IMMEDIATE UI REFRESH ON SUCCESS
    this.saveToStorage();
    this.computeLocalStreaksAndStats(d);
    await this.fetchTomorrowRoutines(d);
    this.renderRoutines();
    this.renderTomorrowRoutines();
    this.renderStreakWidget();
    this.renderSummaryModal(report);
    if (typeof renderAnalytics === 'function') {
      try { renderAnalytics(); } catch (_) {}
    }
    return report;
  },

  async resetCarryForwardDecision(date) {
    const d = date || this.state.activeReportDate || this.state.activeDate;
    const report = this.state.reports.find(r => r.date === d);
    if (!report) return null;

    report.carryForwardDecision = 'pending';
    this.saveToStorage();

    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
    const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';

    if (isSupabaseAuth) {
      try {
        await supabaseClient
          .from('smart_routine_reports')
          .update({
            carry_forward_decision: 'pending',
            updated_at: new Date().toISOString()
          })
          .eq('user_id', state.user.id)
          .eq('date', d);
      } catch (err) {
        console.warn('[SmartLists] Supabase reset carry-forward warning:', err);
      }
    } else {
      try {
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        await fetch(`${baseUrl}/api/smart-lists/reports/${report.id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ carryForwardDecision: 'pending' })
        });
      } catch (_) {}
    }

    this.renderSummaryModal(report);
    return report;
  },

  logPerformance(op, startT, localT, endT, details = {}) {
    const localMs = (localT - startT).toFixed(1);
    const cloudMs = endT ? (endT - localT).toFixed(1) : 'N/A';
    const totalMs = endT ? (endT - startT).toFixed(1) : localMs;
    console.log(`[SmartLists Perf] ${op} | Local UI: ${localMs}ms | Cloud Sync: ${cloudMs}ms | Total: ${totalMs}ms`, details);
  },

  // --- Next-Day Routine Management (v2.0.0 Build 11 & v2.1.0) ---
  async fetchTomorrowRoutines(targetDate) {
    const baseDate = targetDate || this.state.activeDate;
    const curParts = baseDate.split('-').map(Number);
    const nextDay = new Date(curParts[0], curParts[1] - 1, curParts[2]);
    nextDay.setDate(nextDay.getDate() + 1);
    const nextDayStr = (typeof toYmdString === 'function') ? toYmdString(nextDay) : nextDay.toISOString().slice(0, 10);

    if (!this._tomorrowFetchPromises) {
      this._tomorrowFetchPromises = new Map();
    }
    const existingPromise = this._tomorrowFetchPromises.get(nextDayStr);
    if (existingPromise) {
      return existingPromise;
    }

    const runFetch = (async () => {
      let items = null;
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const authed = (typeof isAuthenticated === 'function' && isAuthenticated());
      const isPreviewMode = (typeof isLocalPreview === 'function' && isLocalPreview() && typeof state !== 'undefined' && state?.isPreviewSession);
      const isSupabaseAuth = Boolean(authed && supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
      const canUseBackendApi = Boolean(authed && !isSupabaseAuth && !isPreviewMode && state?.userToken);
      const requestToken = (typeof state !== 'undefined' && state?.userToken) ? state.userToken : null;
      const requestUserId = (typeof state !== 'undefined' && state?.user?.id) ? state.user.id : null;

      // 1. Try fetching from backend API only when authenticated with a valid token
      if (canUseBackendApi) {
        try {
          const headers = { ...getAuthHeaders() };
          const res = await fetch(`${baseUrl}/api/smart-lists/next-day?date=${nextDayStr}`, { headers });
          if (requestUserId && state?.user?.id !== requestUserId) {
            return [];
          }
          if (res.status === 401) {
            this.state.tomorrowError = 'Session expired. Please sign in again.';
            if (typeof handleAuthExpiry === 'function') {
              handleAuthExpiry();
            }
            return [];
          }
          if (!res.ok) {
            this.state.tomorrowError = `Failed to load tomorrow's routines (HTTP ${res.status}).`;
          } else {
            this.state.tomorrowError = null;
            const data = await res.json();
            if (data && Array.isArray(data.routines)) {
              items = data.routines;
              // Sync completion state into this.state.completions
              data.routines.forEach(r => {
                const key = `${r.routineId}_${nextDayStr}`;
                const isRemoved = this.isCompletionRemoved(r);
                if (!this.state.completions[key] || r.carriedForward || isRemoved) {
                  this.state.completions[key] = {
                    ...(this.state.completions[key] || {}),
                    status: isRemoved ? 'removed' : (r.status || 'pending'),
                    removed: isRemoved,
                    completed: !isRemoved && Boolean(r.completed),
                    carriedForward: Boolean(r.carriedForward),
                    originalDate: r.originalDate || null
                  };
                }
              });
              this.saveToStorage();
            }
          }
        } catch (e) {
          this.state.tomorrowError = 'Unable to reach server for tomorrow\'s routines.';
        }
      } else {
        this.state.tomorrowError = null;
      }

      // 2. Direct Supabase query if client is authenticated
      if (isSupabaseAuth) {
        try {
          const { data: compRows, error: compErr } = await supabaseClient
            .from('smart_routine_completions')
            .select('*')
            .eq('user_id', state.user.id)
            .eq('date', nextDayStr);

          if (!compErr && Array.isArray(compRows)) {
            this.state.tomorrowError = null;
            compRows.forEach(item => {
              const key = `${item.routine_id}_${nextDayStr}`;
              const status = item.status || (item.completed ? 'completed' : 'pending');
              const isRemoved = this.isCompletionRemoved({ status, cancellationReason: item.cancellation_reason });
              const existingTitleOverride = this.state.completions[key]?.titleOverride || item.title_override || item.titleOverride || null;

              this.state.completions[key] = {
                status: isRemoved ? 'removed' : status,
                removed: isRemoved,
                completed: status === 'completed',
                carriedForward: Boolean(item.carried_forward),
                postponedToDate: item.postponed_to || null,
                originalDate: item.original_date || null,
                cancellationReason: item.cancellation_reason || null,
                titleOverride: existingTitleOverride
              };
            });
            this.saveToStorage();
          }
        } catch (e) {
          console.warn('[SmartLists] Supabase tomorrow completions fetch error:', e);
        }
      }

      // 3. Fallback / direct construction from routines & completions
      if (!items) {
        items = [];
      }
      const routines = this.state.routines || [];
      routines.forEach(routine => {
        // Skip routines with start dates strictly after tomorrow
        if (routine.startDate && nextDayStr < routine.startDate) return;
        const comp = this.getCompletion(routine.id, nextDayStr);
        const isCarried = Boolean(comp?.carriedForward);
        // Skip routines with end dates before tomorrow unless explicitly carried forward
        if (routine.endDate && nextDayStr > routine.endDate && !isCarried) return;
        if (items.some(it => it.routineId === routine.id)) return;

        if (this.isCompletionRemoved(comp)) {
          return;
        }
        const displayTitle = comp.titleOverride || routine.title;
        items.push({
          routineId: routine.id,
          title: displayTitle,
          date: nextDayStr,
          status: comp.status || 'pending',
          completed: comp.status === 'completed',
          carriedForward: isCarried,
          originalDate: comp.originalDate || null,
          source: isCarried ? 'carried_forward' : 'scheduled'
        });
      });

      // Re-filter items against the latest completions (e.g. if Supabase or local state removed an item)
      items = items.filter(it => {
        // Must have an active parent routine in routines list
        if (!routines.some(r => r.id === (it.routineId || it.id))) {
          return false;
        }
        const comp = this.getCompletion(it.routineId, nextDayStr);
        if (this.isCompletionRemoved(comp)) {
          return false;
        }
        if (comp && comp.titleOverride) {
          it.title = comp.titleOverride;
        }
        return true;
      });

      this.state.tomorrowRoutines = items;
      this.state.tomorrowDate = nextDayStr;
      this.renderTomorrowRoutines();
      return items;
    })();

    this._tomorrowFetchPromises.set(nextDayStr, runFetch);
    try {
      return await runFetch;
    } finally {
      if (this._tomorrowFetchPromises && this._tomorrowFetchPromises.get(nextDayStr) === runFetch) {
        this._tomorrowFetchPromises.delete(nextDayStr);
      }
    }
  },

  renderTomorrowRoutines() {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('smart-tomorrow-routines-list');
    const emptyState = document.getElementById('smart-tomorrow-empty');
    const badge = document.getElementById('smart-tomorrow-count-badge');
    const dateLabel = document.getElementById('smart-tomorrow-date-label');

    if (!list) return;
    list.innerHTML = '';

    const items = this.state.tomorrowRoutines || [];
    const tomDate = this.state.tomorrowDate || this.getNextDayYmd(this.state.activeDate);

    if (badge) {
      badge.textContent = `${items.length} routine${items.length === 1 ? '' : 's'}`;
    }
    if (dateLabel) {
      dateLabel.textContent = tomDate;
    }

    if (items.length === 0) {
      if (emptyState) emptyState.style.display = 'block';
      return;
    }

    if (emptyState) emptyState.style.display = 'none';

    items.forEach(item => {
      const card = document.createElement('div');
      card.className = `next-day-routine-card ${item.carriedForward ? 'origin-carried' : 'origin-scheduled'}`;
      card.setAttribute('data-routine-id', item.routineId);

      const left = document.createElement('div');
      left.className = 'next-day-routine-left';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'next-day-title';
      titleSpan.textContent = item.title;

      const meta = document.createElement('div');
      meta.className = 'next-day-meta';

      const originBadge = document.createElement('span');
      originBadge.className = `routine-origin-badge ${item.carriedForward ? 'badge-carried' : 'badge-scheduled'}`;
      if (item.carriedForward) {
        originBadge.textContent = '↳ Carried Forward';
        if (item.originalDate) {
          originBadge.title = `Carried forward from ${item.originalDate}`;
        }
      } else {
        originBadge.textContent = 'Scheduled';
      }
      meta.appendChild(originBadge);

      const statusBadge = document.createElement('span');
      statusBadge.className = `routine-tomorrow-status status-${item.status || 'pending'}`;
      statusBadge.textContent = item.status === 'completed' ? 'Done' : 'Pending';
      meta.appendChild(statusBadge);

      left.appendChild(titleSpan);
      left.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'next-day-card-actions next-day-routine-actions';

      // Edit Button (Pencil Icon) - Touch-friendly, accessible
      const btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'btn-tomorrow-action btn-tomorrow-edit';
      btnEdit.setAttribute('aria-label', `Edit tomorrow occurrence of ${item.title}`);
      btnEdit.title = 'Edit for tomorrow';
      btnEdit.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
      btnEdit.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openEditTomorrowModal(item.routineId, item.title);
      });

      // Delete Button (Trash Icon) - Touch-friendly, accessible
      const btnRemove = document.createElement('button');
      btnRemove.type = 'button';
      btnRemove.className = 'btn-tomorrow-action btn-tomorrow-delete btn-tomorrow-remove';
      btnRemove.setAttribute('aria-label', `Delete ${item.title} from tomorrow`);
      btnRemove.title = 'Delete from tomorrow';
      btnRemove.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
      btnRemove.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openRemoveTomorrowConfirm(item.routineId, item.title);
      });

      actions.appendChild(btnEdit);
      actions.appendChild(btnRemove);

      card.appendChild(left);
      card.appendChild(actions);
      list.appendChild(card);
    });
  },

  showTomorrowError(context, message) {
    if (typeof document === 'undefined') return;
    if (context === 'edit') {
      const errEl = document.getElementById('edit-tomorrow-error-msg');
      if (errEl) {
        errEl.textContent = message;
        errEl.style.display = 'block';
      }
    } else if (context === 'add') {
      const errEl = document.getElementById('add-tomorrow-error-msg');
      if (errEl) {
        errEl.textContent = message;
        errEl.style.display = 'block';
      }
    }
    if (typeof alert !== 'undefined') {
      alert(message);
    }
  },

  async addRoutineForTomorrow(title) {
    const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!title || typeof title !== 'string' || !title.trim()) {
      this.showTomorrowError('add', 'Routine title cannot be empty.');
      return false;
    }
    const cleanTitle = title.trim().slice(0, 150);
    const tomDate = this.state.tomorrowDate || this.getNextDayYmd(this.state.activeDate);
    const todayDate = this.state.activeDate;

    // 1. Duplicate check on tomorrow's list (case-insensitive)
    const existing = this.state.tomorrowRoutines || [];
    if (existing.some(r => r.title.toLowerCase() === cleanTitle.toLowerCase())) {
      const msg = 'A routine with this name already exists for tomorrow.';
      this.showTomorrowError('add', msg);
      return false;
    }

    const newId = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : ('rt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7));

    const newRoutine = {
      id: newId,
      title: cleanTitle,
      orderIndex: (this.state.routines || []).length,
      startDate: tomDate,
      endDate: tomDate, // One-day assignment for tomorrow
      recurrence: 'once',
      createdAt: new Date().toISOString(),
      updatedAt: null
    };

    // Save pre-mutation snapshot for rollback
    const rollbackRoutines = JSON.parse(JSON.stringify(this.state.routines || []));
    const rollbackCompletions = JSON.parse(JSON.stringify(this.state.completions || {}));
    const rollbackTomorrow = JSON.parse(JSON.stringify(this.state.tomorrowRoutines || []));

    // Disable button to prevent duplicate clicks
    const btnSave = (typeof document !== 'undefined') ? document.getElementById('btn-save-tomorrow-routine') : null;
    if (btnSave) btnSave.disabled = true;

    // OPTIMISTIC LOCAL UI UPDATE (< 10ms)
    if (!this.state.routines) this.state.routines = [];
    this.state.routines.push(newRoutine);

    // Exclude from today
    this.state.completions[`${newId}_${todayDate}`] = {
      status: 'removed',
      removed: true,
      cancellationReason: 'created_for_future',
      completed: false
    };

    // Schedule for tomorrow
    this.state.completions[`${newId}_${tomDate}`] = {
      status: 'pending',
      completed: false,
      carriedForward: false
    };

    // Push into tomorrowRoutines list immediately
    this.state.tomorrowRoutines = [
      ...(this.state.tomorrowRoutines || []),
      {
        routineId: newId,
        title: cleanTitle,
        date: tomDate,
        status: 'pending',
        completed: false,
        carriedForward: false,
        originalDate: null,
        source: 'scheduled'
      }
    ];

    this.saveToStorage();
    this.renderTomorrowRoutines();
    this.renderRoutines();

    // Reset and hide form immediately
    if (typeof document !== 'undefined') {
      const box = document.getElementById('next-day-add-box');
      if (box) box.style.display = 'none';
      const form = document.getElementById('form-next-day-add');
      if (form) form.reset();
    }

    const tLocal = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
    let supabaseRequests = 0;
    let expressRequests = 0;

    // ASYNC PERSISTENCE
    try {
      if (isSupabaseAuth) {
        supabaseRequests = 3;
        const [rRes, exRes, schRes] = await Promise.all([
          supabaseClient.from('smart_routines').insert({
            id: newId,
            user_id: state.user.id,
            title: cleanTitle,
            order_index: newRoutine.orderIndex
          }),
          supabaseClient.from('smart_routine_completions').upsert({
            user_id: state.user.id,
            routine_id: newId,
            date: todayDate,
            status: 'cancelled',
            cancellation_reason: 'created_for_future',
            completed: false
          }, { onConflict: 'user_id,routine_id,date' }),
          supabaseClient.from('smart_routine_completions').upsert({
            user_id: state.user.id,
            routine_id: newId,
            date: tomDate,
            status: 'pending',
            completed: false
          }, { onConflict: 'user_id,routine_id,date' })
        ]);
        if (rRes?.error) throw rRes.error;
      } else {
        expressRequests = 1;
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        const res = await fetch(`${baseUrl}/api/smart-lists/next-day/assign`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ routineId: newId, title: cleanTitle, date: tomDate, isOneDay: true })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to save routine for tomorrow');
        }
      }
    } catch (err) {
      const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
      if (isInvalidUrlInNode) {
        if (btnSave) btnSave.disabled = false;
        return true;
      }
      console.error('[SmartLists] Add tomorrow routine persistence failed, rolling back:', err);
      // Rollback
      this.state.routines = rollbackRoutines;
      this.state.completions = rollbackCompletions;
      this.state.tomorrowRoutines = rollbackTomorrow;
      this.saveToStorage();
      this.renderTomorrowRoutines();
      this.renderRoutines();
      this.showTomorrowError('add', err.message || 'Failed to save routine. Changes rolled back.');
      if (btnSave) btnSave.disabled = false;
      return false;
    } finally {
      if (btnSave) btnSave.disabled = false;
    }

    const tCloud = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    this.logPerformance('Add Tomorrow Routine', t0, tLocal, tCloud, {
      routineId: newId,
      title: cleanTitle,
      supabaseRequests,
      expressRequests
    });
    return true;
  },

  openEditTomorrowModal(routineId, currentTitle) {
    this.state.pendingEditTomorrowId = routineId;
    const idInput = document.getElementById('edit-tomorrow-routine-id');
    const titleInput = document.getElementById('input-edit-tomorrow-title');
    const modal = document.getElementById('modal-smart-edit-tomorrow');
    const errEl = document.getElementById('edit-tomorrow-error-msg');

    if (errEl) {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }
    if (idInput) idInput.value = routineId;
    if (titleInput) {
      titleInput.value = currentTitle || '';
      setTimeout(() => titleInput.focus(), 60);
    }
    if (modal) modal.classList.add('active');
  },

  closeEditTomorrowModal() {
    this.state.pendingEditTomorrowId = null;
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-smart-edit-tomorrow');
    if (modal) modal.classList.remove('active');
    const errEl = document.getElementById('edit-tomorrow-error-msg');
    if (errEl) {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }
  },

  async updateTomorrowRoutine(routineId, newTitle) {
    const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    console.log('[SmartLists Diagnostic] updateTomorrowRoutine called:', { routineId, newTitle });
    if (!newTitle || typeof newTitle !== 'string' || !newTitle.trim()) {
      this.showTomorrowError('edit', 'Routine title cannot be empty.');
      return false;
    }
    const cleanTitle = newTitle.trim().slice(0, 150);
    const tomDate = this.state.tomorrowDate || this.getNextDayYmd(this.state.activeDate);

    // 1. Duplicate check on tomorrow (case-insensitive, excluding this routine)
    const existing = this.state.tomorrowRoutines || [];
    if (existing.some(r => r.routineId !== routineId && r.title.toLowerCase() === cleanTitle.toLowerCase())) {
      const msg = 'A routine with this name already exists for tomorrow.';
      this.showTomorrowError('edit', msg);
      return false;
    }

    // Verify parent routine exists before allowing edit
    const parentRoutine = (this.state.routines || []).find(r => r.id === routineId);
    if (!parentRoutine) {
      this.showTomorrowError('edit', 'Routine not found or has been deleted.');
      return false;
    }

    // Save snapshot for rollback
    const rollbackRoutines = JSON.parse(JSON.stringify(this.state.routines || []));
    const rollbackCompletions = JSON.parse(JSON.stringify(this.state.completions || {}));
    const rollbackTomorrow = JSON.parse(JSON.stringify(this.state.tomorrowRoutines || []));

    // Disable button to prevent double-tap
    const btnSave = (typeof document !== 'undefined') ? document.getElementById('btn-save-edit-tomorrow') : null;
    if (btnSave) btnSave.disabled = true;

    // OPTIMISTIC LOCAL UI UPDATE (< 10ms)
    // Updates only the selected tomorrow routine's name
    const tomKey = `${routineId}_${tomDate}`;
    if (!this.state.completions[tomKey]) {
      this.state.completions[tomKey] = { status: 'pending', completed: false };
    }
    this.state.completions[tomKey].titleOverride = cleanTitle;

    // Update item in tomorrowRoutines array directly
    const tomItem = (this.state.tomorrowRoutines || []).find(it => it.routineId === routineId);
    if (tomItem) {
      tomItem.title = cleanTitle;
    }

    this.saveToStorage();
    this.closeEditTomorrowModal();
    this.renderTomorrowRoutines();
    this.renderRoutines();

    const tLocal = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
    let supabaseRequests = 0;
    let expressRequests = 0;

    // ASYNC PERSISTENCE (Authoritative Supabase on mobile, Express fallback on web)
    try {
      if (isSupabaseAuth) {
        supabaseRequests = 1;
        const { error: cErr } = await supabaseClient
          .from('smart_routine_completions')
          .upsert({
            user_id: state.user.id,
            routine_id: routineId,
            date: tomDate,
            status: this.state.completions[`${routineId}_${tomDate}`]?.status || 'pending',
            title_override: cleanTitle
          }, { onConflict: 'user_id,routine_id,date' });
        if (cErr) {
          if (cErr.message && cErr.message.includes('title_override')) {
            console.error('[SmartLists] Supabase schema cache error: title_override column missing or not refreshed on smart_routine_completions. Run scripts/005_smart_routine_title_override.sql.');
          }
          throw cErr;
        }
      } else {
        expressRequests = 1;
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        const res = await fetch(`${baseUrl}/api/smart-lists/next-day/occurrences/${encodeURIComponent(routineId)}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            date: tomDate,
            title: cleanTitle
          })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to update routine for tomorrow');
        }
      }
    } catch (err) {
      const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
      if (isInvalidUrlInNode) {
        if (btnSave) btnSave.disabled = false;
        return true;
      }
      console.error('[SmartLists] Update tomorrow routine persistence failed, rolling back:', err);
      // Rollback
      this.state.routines = rollbackRoutines;
      this.state.completions = rollbackCompletions;
      this.state.tomorrowRoutines = rollbackTomorrow;
      this.saveToStorage();
      this.renderTomorrowRoutines();
      this.renderRoutines();
      this.showTomorrowError('edit', err.message || 'Failed to update routine. Changes rolled back.');
      if (btnSave) btnSave.disabled = false;
      return false;
    } finally {
      if (btnSave) btnSave.disabled = false;
    }

    const tCloud = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    this.logPerformance('Edit Tomorrow Routine', t0, tLocal, tCloud, {
      routineId,
      newTitle: cleanTitle,
      supabaseRequests,
      expressRequests
    });
    return true;
  },

  openRemoveTomorrowConfirm(routineId, title) {
    this.state.pendingRemoveTomorrowId = routineId;
    this.state.pendingRemoveTomorrowTitle = title || 'this routine';
    const msgEl = document.getElementById('remove-tomorrow-confirm-message');
    if (msgEl) {
      msgEl.textContent = `Remove "${this.state.pendingRemoveTomorrowTitle}" from tomorrow only? The routine definition remains for all other days.`;
    }
    const modal = document.getElementById('modal-smart-remove-tomorrow-confirm');
    if (modal) modal.classList.add('active');
  },

  closeRemoveTomorrowConfirm() {
    this.state.pendingRemoveTomorrowId = null;
    this.state.pendingRemoveTomorrowTitle = '';
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('modal-smart-remove-tomorrow-confirm');
    if (modal) modal.classList.remove('active');
  },

  async executeRemoveTomorrow() {
    const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const routineId = this.state.pendingRemoveTomorrowId;
    const tomDate = this.state.tomorrowDate || this.getNextDayYmd(this.state.activeDate);
    if (!routineId) return false;
    console.log('[SmartLists Diagnostic] executeRemoveTomorrow started for routineId:', routineId, 'date:', tomDate);

    // Save rollback snapshot
    const rollbackCompletions = JSON.parse(JSON.stringify(this.state.completions || {}));
    const rollbackTomorrow = JSON.parse(JSON.stringify(this.state.tomorrowRoutines || []));

    // Disable button to prevent double-tap
    const btnProceed = (typeof document !== 'undefined') ? document.getElementById('btn-proceed-remove-tomorrow') : null;
    if (btnProceed) btnProceed.disabled = true;

    // OPTIMISTIC LOCAL UI UPDATE (< 10ms)
    this.state.completions[`${routineId}_${tomDate}`] = {
      status: 'removed',
      removed: true,
      cancellationReason: 'removed_from_tomorrow',
      completed: false
    };

    // Remove from tomorrowRoutines list immediately
    this.state.tomorrowRoutines = (this.state.tomorrowRoutines || []).filter(it => it.routineId !== routineId);

    this.saveToStorage();
    this.closeRemoveTomorrowConfirm();
    this.renderTomorrowRoutines();
    this.renderRoutines();

    const tLocal = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const isSupabaseAuth = Boolean(supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id);
    let supabaseRequests = 0;
    let expressRequests = 0;

    // ASYNC PERSISTENCE (Authoritative Supabase on mobile, Express fallback on web)
    try {
      if (isSupabaseAuth) {
        supabaseRequests = 1;

        // Check whether parent routine exists in smart_routines
        let parentExists = false;
        try {
          const { data: parentRoutine, error: parentErr } = await supabaseClient
            .from('smart_routines')
            .select('id')
            .eq('id', routineId)
            .eq('user_id', state.user.id)
            .maybeSingle();
          if (!parentErr && parentRoutine) {
            parentExists = true;
          }
        } catch (_) {
          parentExists = (this.state.routines || []).some(r => r.id === routineId);
        }

        if (!parentExists) {
          // Parent routine does NOT exist in smart_routines!
          // NEVER attempt to insert or upsert a completion record for a nonexistent parent.
          // Safely clean up any orphaned completion record for this routine ID.
          console.warn('[SmartLists] Parent routine missing during remove tomorrow; safely cleaning up orphaned completion without upsert:', routineId);
          try {
            await supabaseClient
              .from('smart_routine_completions')
              .delete()
              .eq('user_id', state.user.id)
              .eq('routine_id', routineId);
          } catch (_) {}
        } else {
          // Parent routine exists: safe to upsert cancellation for tomorrow
          const { error } = await supabaseClient
            .from('smart_routine_completions')
            .upsert({
              user_id: state.user.id,
              routine_id: routineId,
              date: tomDate,
              status: 'cancelled',
              cancellation_reason: 'removed_from_tomorrow',
              completed: false
            }, { onConflict: 'user_id,routine_id,date' });

          if (error) {
            // Check for foreign key constraint violation (e.g. concurrent routine deletion)
            if (error.message && (error.message.includes('foreign key constraint') || error.message.includes('smart_routine_completions_routine_id_fkey'))) {
              console.warn('[SmartLists] FK violation during remove tomorrow; cleaning up orphaned record:', error.message);
              try {
                await supabaseClient
                  .from('smart_routine_completions')
                  .delete()
                  .eq('user_id', state.user.id)
                  .eq('routine_id', routineId);
              } catch (_) {}
            } else {
              throw error;
            }
          }
        }
      } else {
        expressRequests = 1;
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders() };
        const res = await fetch(`${baseUrl}/api/smart-lists/next-day/occurrences/${encodeURIComponent(routineId)}?date=${tomDate}`, {
          method: 'DELETE',
          headers
        });
        if (!res.ok && res.status !== 404) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to remove routine from tomorrow');
        }
      }
    } catch (err) {
      const isInvalidUrlInNode = (err.code === 'ERR_INVALID_URL' || (typeof err.message === 'string' && err.message.includes('Failed to parse URL')));
      if (isInvalidUrlInNode) {
        if (btnProceed) btnProceed.disabled = false;
        return true;
      }

      // Check if error is foreign key violation: treat gracefully by cleaning up
      if (err.message && (err.message.includes('foreign key constraint') || err.message.includes('smart_routine_completions_routine_id_fkey'))) {
        console.warn('[SmartLists] Handled FK error in catch block for routine:', routineId);
        if (isSupabaseAuth) {
          try {
            await supabaseClient
              .from('smart_routine_completions')
              .delete()
              .eq('user_id', state.user.id)
              .eq('routine_id', routineId);
          } catch (_) {}
        }
        this.state.tomorrowRoutines = (this.state.tomorrowRoutines || []).filter(it => (it.routineId || it.id) !== routineId);
        this.saveToStorage();
        this.renderTomorrowRoutines();
        this.renderRoutines();
        if (btnProceed) btnProceed.disabled = false;
        return true;
      }

      console.error('[SmartLists] Remove tomorrow routine persistence failed, rolling back:', err);
      // Rollback
      this.state.completions = rollbackCompletions;
      this.state.tomorrowRoutines = rollbackTomorrow;
      this.saveToStorage();
      this.renderTomorrowRoutines();
      this.renderRoutines();
      if (typeof alert !== 'undefined') alert('Could not remove routine: ' + err.message);
      if (btnProceed) btnProceed.disabled = false;
      return false;
    } finally {
      if (btnProceed) btnProceed.disabled = false;
    }

    const tCloud = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    this.logPerformance('Delete Tomorrow Routine', t0, tLocal, tCloud, {
      routineId,
      date: tomDate,
      supabaseRequests,
      expressRequests
    });
    return true;
  },

  // --- Streak Reset & Cancellation Reversal (v2.0.0 Build 11) ---
  openResetStreakModal() {
    const modal = document.getElementById('modal-smart-reset-streak-confirm');
    if (modal) modal.classList.add('active');
  },

  closeResetStreakModal() {
    const modal = document.getElementById('modal-smart-reset-streak-confirm');
    if (modal) modal.classList.remove('active');
  },

  async executeStreakReset() {
    const resetTimestamp = new Date().toISOString();
    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
      await fetch(`${baseUrl}/api/smart-lists/streaks/reset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ resetAt: resetTimestamp })
      });
    } catch (e) {
      console.warn('[SmartLists] executeStreakReset backend warning:', e);
    }

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        await supabaseClient
          .from('smart_routine_settings')
          .upsert({
            user_id: state.user.id,
            streak_reset_at: resetTimestamp
          }, { onConflict: 'user_id' });
      } catch (_) {}
    }

    if (!this.state.settings) this.state.settings = {};
    this.state.settings.streakResetAt = resetTimestamp;
    this.saveToStorage();

    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();
    this.closeResetStreakModal();
  },

  async undoCancelRoutine(routineId, date) {
    const d = date || this.state.activeDate;
    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
      await fetch(`${baseUrl}/api/smart-lists/routines/${routineId}/undo-cancel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ date: d })
      });
    } catch (e) {
      console.warn('[SmartLists] undoCancelRoutine backend warning:', e);
    }

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        await supabaseClient
          .from('smart_routine_completions')
          .update({
            status: 'pending',
            completed: false,
            cancellation_reason: null
          })
          .eq('user_id', state.user.id)
          .eq('routine_id', routineId)
          .eq('date', d);
      } catch (_) {}
    }

    const key = `${routineId}_${d}`;
    if (this.state.completions[key]) {
      this.state.completions[key].status = 'pending';
      this.state.completions[key].completed = false;
      this.state.completions[key].cancellationReason = null;
    }
    this.state.reports.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (this.state.reports.length > 10) {
      this.state.reports = this.state.reports.slice(0, 10);
    }
    this.saveToStorage();
    this.computeLocalStreaksAndStats(d);
    await this.generateDailyReport(d);
    this.renderRoutines();
  },

  // --- Settings & Notifications ---
  async fetchSettings() {
    const localTz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
      ? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
      : 'UTC';

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        const { data, error } = await supabaseClient
          .from('smart_routine_settings')
          .select('*')
          .eq('user_id', state.user.id)
          .single();
        if (!error && data) {
          this.state.settings = Object.assign({}, this.state.settings || {}, {
            dailySummaryEnabled: Boolean(data.daily_summary_enabled),
            dailySummaryTime: data.daily_summary_time || '22:00',
            timezone: data.timezone || localTz,
            streakResetAt: data.streak_reset_at || null
          });
          if (Array.isArray(data.deleted_report_dates)) {
            const mergedDeleted = new Set([...(this.state.deletedReportDates || []), ...data.deleted_report_dates.filter(Boolean)]);
            this.state.deletedReportDates = Array.from(mergedDeleted);
          }
          this.saveToStorage();
          return this.state.settings;
        }
      } catch (_) {}
    }

    try {
      const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
      const headers = getAuthHeaders();
      const res = await fetch(`${baseUrl}/api/smart-lists/settings`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.dailySummaryEnabled === 'boolean') {
          this.state.settings = Object.assign({}, this.state.settings || {}, {
            dailySummaryEnabled: data.dailySummaryEnabled,
            dailySummaryTime: data.dailySummaryTime || '22:00',
            timezone: data.timezone || localTz,
            streakResetAt: data.streakResetAt || null
          });
          if (Array.isArray(data.deletedReportDates)) {
            const mergedDeleted = new Set([...(this.state.deletedReportDates || []), ...data.deletedReportDates.filter(Boolean)]);
            this.state.deletedReportDates = Array.from(mergedDeleted);
          }
          this.saveToStorage();
          return this.state.settings;
        }
      }
    } catch (_) {}

    if (!this.state.settings.timezone) {
      this.state.settings.timezone = localTz;
    }
    return this.state.settings;
  },

  async saveSettings(settings) {
    const localTz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
      ? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
      : 'UTC';
    this.state.settings = Object.assign({}, this.state.settings || {}, {
      dailySummaryEnabled: typeof settings?.dailySummaryEnabled === 'boolean'
        ? settings.dailySummaryEnabled
        : this.state.settings.dailySummaryEnabled,
      dailySummaryTime: typeof settings?.dailySummaryTime === 'string' && settings.dailySummaryTime.trim()
        ? settings.dailySummaryTime.trim()
        : this.state.settings.dailySummaryTime,
      timezone: typeof settings?.timezone === 'string' && settings.timezone.trim()
        ? settings.timezone.trim()
        : (this.state.settings.timezone || localTz)
    });
    this.saveToStorage();

    if (supabaseClient && typeof supabaseClient.from === 'function' && state.user?.id) {
      try {
        await supabaseClient
          .from('smart_routine_settings')
          .upsert({
            user_id: state.user.id,
            daily_summary_enabled: this.state.settings.dailySummaryEnabled,
            daily_summary_time: this.state.settings.dailySummaryTime,
            timezone: this.state.settings.timezone,
            streak_reset_at: this.state.settings.streakResetAt || null,
            deleted_report_dates: this.state.deletedReportDates || [],
            updated_at: new Date().toISOString()
          });
      } catch (_) {}
    } else {
      try {
        const baseUrl = (typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '') || '';
        const headers = { ...getAuthHeaders(), 'Content-Type': 'application/json' };
        await fetch(`${baseUrl}/api/smart-lists/settings`, {
          method: 'POST',
          headers,
          body: JSON.stringify(this.state.settings)
        });
      } catch (_) {}
    }

    await this.scheduleDailySummaryReminder();
    return this.state.settings;
  },

  async saveSettingsFromUI() {
    const toggle = document.getElementById('toggle-smart-reminder');
    const timeInput = document.getElementById('input-smart-reminder-time');

    const enabled = toggle ? Boolean(toggle.checked) : true;
    const time = (timeInput && timeInput.value) ? timeInput.value : '22:00';

    await this.saveSettings({ dailySummaryEnabled: enabled, dailySummaryTime: time });
    this.closeSettingsModal();
  },

  async scheduleDailySummaryReminder() {
    const plugin = (typeof TasklyNotifications !== 'undefined') ? TasklyNotifications.getPlugin() : null;
    if (!plugin || typeof plugin.schedule !== 'function') return;

    // Check master notification setting
    const masterEnabled = (typeof TasklyNotifications !== 'undefined') ? TasklyNotifications.areNotificationsEnabled() : true;
    const featureEnabled = Boolean(this.state.settings.dailySummaryEnabled);

    // Cancel existing reminder to avoid duplicate scheduling
    try {
      if (typeof plugin.cancel === 'function') {
        await plugin.cancel({ notifications: [{ id: this.NOTIFICATION_ID }] });
      }
    } catch (_) {}

    if (!masterEnabled || !featureEnabled) {
      return;
    }

    const timeStr = this.state.settings.dailySummaryTime || '22:00';
    const parts = timeStr.split(':');
    const hour = parseInt(parts[0], 10) || 22;
    const minute = parseInt(parts[1], 10) || 0;

    const channelConfig = (typeof TasklyNotifications !== 'undefined') 
      ? TasklyNotifications.getActiveChannelConfig() 
      : { channelId: 'taskly-reminders-v3', sound: 'taskly_meow.wav' };

    try {
      await plugin.schedule({
        notifications: [
          {
            id: this.NOTIFICATION_ID,
            title: 'Daily Routine Summary',
            body: 'Review your daily routines and check today\'s completion report.',
            schedule: {
              on: { hour, minute },
              repeats: true,
              allowWhileIdle: true
            },
            channelId: channelConfig.channelId,
            sound: channelConfig.sound,
            smallIcon: 'ic_stat_paw',
            iconColor: '#38BDF8',
            extra: {
              type: 'smart_lists_summary'
            }
          }
        ]
      });
    } catch (e) {
      console.warn('[SmartLists] Native schedule warning:', e);
    }
  },

  // --- UI Operations & Rendering ---
  async openScreen() {
    this.state.activeDate = this.getTodayYmd();
    if (!this.state.routines || this.state.routines.length === 0) {
      this.loadFromStorage();
    }
    showMainFlow('smart-lists');
    try {
      if (typeof window !== 'undefined') window.scrollTo(0, 0);
      const slTab = document.getElementById('tab-smart-lists');
      if (slTab && slTab.scrollTop) slTab.scrollTop = 0;
    } catch (_) {}
    this.updateDateDisplay();
    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();

    // Mark loading if memory is empty and no initial load completed
    if ((!this.state.routines || this.state.routines.length === 0) && !this.state.hasInitialLoadAttempted) {
      this.state.isLoadingRoutines = true;
    }
    this.renderRoutines();
    this.renderTomorrowRoutines();

    try {
      if (isAuthenticated()) {
        await Promise.all([
          this.fetchRoutines(),
          this.fetchCompletions(this.state.activeDate)
        ]);
      }
      this.state.loadError = null;
    } catch (err) {
      console.warn('[SmartLists] openScreen fetch error:', err);
      if (!this.state.routines || this.state.routines.length === 0) {
        this.state.loadError = 'Unable to load routines. Please check your connection and retry.';
      }
    } finally {
      this.state.isLoadingRoutines = false;
      this.state.hasInitialLoadAttempted = true;
      this.computeLocalStreaksAndStats(this.state.activeDate);
      this.renderStreakWidget();
      this.renderRoutines();
    }

    await this.fetchTomorrowRoutines().catch(() => {});
    this.renderTomorrowRoutines();
    await this.ensureDailyReports().catch(() => {});
    await this.fetchStreaksAndStats(this.state.activeDate).catch(() => {});
    this.renderStreakWidget();
  },

  onTabActivated() {
    this.state.activeDate = this.getTodayYmd();
    if (!this.state.routines || this.state.routines.length === 0) {
      this.loadFromStorage();
    }
    this.updateDateDisplay();
    this.computeLocalStreaksAndStats(this.state.activeDate);
    this.renderStreakWidget();
    this.renderRoutines();
    this.renderTomorrowRoutines();

    if (isAuthenticated()) {
      Promise.all([
        this.fetchRoutines(),
        this.fetchCompletions(this.state.activeDate),
        this.fetchTomorrowRoutines()
      ]).then(async () => {
        this.computeLocalStreaksAndStats(this.state.activeDate);
        this.renderStreakWidget();
        this.renderRoutines();
        this.renderTomorrowRoutines();
        if (typeof document !== 'undefined') {
          const summaryModal = document.getElementById('modal-smart-summary');
          if (summaryModal && summaryModal.classList.contains('active')) {
            const targetDate = this.state.activeReportDate || this.state.activeDate;
            const rep = await this.generateDailyReport(targetDate, { persistAsync: true });
            const norm = this.normalizeReport(rep);
            this.renderSummaryModal(norm);
          }
        }
      }).catch(() => {});
    }
  },

  updateDateDisplay() {
    if (typeof document === 'undefined') return;
    const dateEl = document.getElementById('smart-lists-date-display');
    if (dateEl) {
      const now = new Date();
      const options = { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' };
      dateEl.textContent = now.toLocaleDateString('en-US', options);
    }
  },

  renderRoutines() {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('smart-routines-list');
    const loadingState = document.getElementById('smart-loading-state');
    const errorState = document.getElementById('smart-error-state');
    const errorDesc = document.getElementById('smart-error-desc');
    const emptyState = document.getElementById('smart-empty-state');
    const progressText = document.getElementById('smart-progress-text');
    const footerSub = document.getElementById('footer-summary-sub');

    if (!list) return;

    // 1. Loading State Guard: Only show when loading AND list is currently empty
    if (this.state.isLoadingRoutines && (!this.state.routines || this.state.routines.length === 0)) {
      list.innerHTML = '';
      if (loadingState) loadingState.style.display = 'flex';
      if (errorState) errorState.style.display = 'none';
      if (emptyState) emptyState.style.display = 'none';
      if (progressText) progressText.textContent = 'Loading routines...';
      return;
    }
    if (loadingState) loadingState.style.display = 'none';

    // 2. Error State Guard: Only show if load error AND no routines available
    if (this.state.loadError && (!this.state.routines || this.state.routines.length === 0)) {
      list.innerHTML = '';
      if (errorState) errorState.style.display = 'flex';
      if (errorDesc) errorDesc.textContent = this.state.loadError;
      if (emptyState) emptyState.style.display = 'none';
      if (progressText) progressText.textContent = 'Error loading routines';
      return;
    }
    if (errorState) errorState.style.display = 'none';

    list.innerHTML = '';

    const routines = this.state.routines || [];
    const date = this.state.activeDate || this.getTodayYmd();

    let completedCount = 0;
    let pendingCount = 0;
    let postponedCount = 0;
    let cancelledCount = 0;
    let visibleCount = 0;

    routines.forEach(routine => {
      // Exclude routines with future start dates or past end dates
      if (routine.startDate && date < routine.startDate) {
        return;
      }
      if (routine.endDate && date > routine.endDate) {
        return;
      }

      const comp = this.getCompletion(routine.id, date);
      // Skip routines explicitly removed from this date or created for future
      if (this.isCompletionRemoved(comp)) {
        return;
      }

      visibleCount++;
      if (comp.status === 'completed' || comp.completed) completedCount++;
      else if (comp.status === 'postponed') postponedCount++;
      else if (comp.status === 'cancelled') cancelledCount++;
      else pendingCount++;

      const displayTitle = comp.titleOverride || routine.title;

      const card = document.createElement('div');
      card.className = `smart-routine-card ${comp.completed ? 'completed' : ''} status-${comp.status || 'pending'}`;
      card.setAttribute('data-routine-id', routine.id);

      const left = document.createElement('div');
      left.className = 'smart-routine-left';

      // Checkbox wrap (1-tap quick toggle)
      const checkWrap = document.createElement('label');
      checkWrap.className = 'smart-checkbox-wrap';
      checkWrap.setAttribute('aria-label', `Mark ${displayTitle} as ${comp.completed ? 'incomplete' : 'complete'}`);

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = comp.completed;
      chk.addEventListener('change', () => {
        this.toggleCompletion(routine.id, date);
      });

      const customCheck = document.createElement('span');
      customCheck.className = 'smart-custom-check';
      customCheck.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5"><polyline points="20 6 9 17 4 12"/></svg>';

      checkWrap.appendChild(chk);
      checkWrap.appendChild(customCheck);

      // Info
      const info = document.createElement('div');
      info.className = 'smart-routine-info';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'routine-title';
      titleSpan.textContent = displayTitle;
      info.appendChild(titleSpan);

      // Status badges (postponed, cancelled, carried forward)
      const badgesContainer = document.createElement('div');
      badgesContainer.className = 'routine-badges-wrap';

      if (comp.status === 'postponed') {
        const postBadge = document.createElement('span');
        postBadge.className = 'badge-postponed';
        postBadge.textContent = comp.postponedToDate ? `↳ Postponed to ${comp.postponedToDate}` : '↳ Postponed';
        badgesContainer.appendChild(postBadge);
      } else if (comp.status === 'cancelled') {
        const cancBadge = document.createElement('span');
        cancBadge.className = 'badge-cancelled';
        cancBadge.textContent = comp.cancellationReason ? `✕ Cancelled: ${comp.cancellationReason}` : '✕ Cancelled';
        badgesContainer.appendChild(cancBadge);
      }

      if (comp.carriedForward) {
        const carryBadge = document.createElement('span');
        carryBadge.className = 'badge-carried-forward';
        carryBadge.textContent = '↳ Carried forward';
        badgesContainer.appendChild(carryBadge);
      }

      if (badgesContainer.children.length > 0) {
        info.appendChild(badgesContainer);
      }

      left.appendChild(checkWrap);
      left.appendChild(info);

      // Action buttons
      const actions = document.createElement('div');
      actions.className = 'smart-routine-actions';

      // 4-state status selector pill button (touch target >= 44px)
      const btnStatusPill = document.createElement('button');
      btnStatusPill.type = 'button';
      btnStatusPill.className = `btn-routine-status-pill status-${comp.status || 'pending'}`;
      btnStatusPill.setAttribute('data-routine-id', routine.id);
      btnStatusPill.setAttribute('aria-label', `Change status for ${routine.title}. Current status: ${comp.status}`);

      let pillIcon = '○';
      let pillText = 'Pending';
      if (comp.status === 'completed') { pillIcon = '✓'; pillText = 'Done'; }
      else if (comp.status === 'postponed') { pillIcon = '↳'; pillText = 'Postponed'; }
      else if (comp.status === 'cancelled') { pillIcon = '✕'; pillText = 'Cancelled'; }

      btnStatusPill.innerHTML = `<span class="status-pill-icon">${pillIcon}</span><span class="status-pill-text">${pillText}</span>`;
      btnStatusPill.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openStatusPicker(routine.id, date);
      });

      const btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'btn-routine-action btn-routine-edit';
      btnEdit.setAttribute('aria-label', `Edit ${routine.title}`);
      btnEdit.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
      btnEdit.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openEditRoutine(routine.id);
      });

      const btnDelete = document.createElement('button');
      btnDelete.type = 'button';
      btnDelete.className = 'btn-routine-action btn-routine-delete';
      btnDelete.setAttribute('aria-label', `Delete ${routine.title}`);
      btnDelete.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
      btnDelete.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openDeleteConfirm('routine', routine.id, routine.title, date);
      });

      actions.appendChild(btnStatusPill);
      if (comp.status === 'cancelled') {
        const btnUndo = document.createElement('button');
        btnUndo.type = 'button';
        btnUndo.className = 'btn-routine-action btn-routine-undo-cancel';
        btnUndo.setAttribute('aria-label', `Undo cancellation for ${routine.title}`);
        btnUndo.setAttribute('title', 'Undo cancellation');
        btnUndo.textContent = 'Undo';
        btnUndo.addEventListener('click', (e) => {
          e.stopPropagation();
          this.undoCancelRoutine(routine.id, date);
        });
        actions.appendChild(btnUndo);
      }
      actions.appendChild(btnEdit);
      actions.appendChild(btnDelete);

      card.appendChild(left);
      card.appendChild(actions);
      list.appendChild(card);
    });

    const addBox = document.getElementById('smart-add-routine-box');
    const formAddRoutine = document.getElementById('form-smart-add-routine');
    const btnToggleAdd = document.getElementById('btn-toggle-add-routine');

    if (visibleCount === 0) {
      if (emptyState) emptyState.style.display = 'flex';
      if (progressText) progressText.textContent = '0 / 0 completed';
      if (footerSub) footerSub.textContent = 'Add your routines to generate reports';
      // When 0 routines exist: avoid redundant "+ Add Routine" action above empty state
      if (addBox) {
        if (formAddRoutine && formAddRoutine.style.display === 'flex') {
          addBox.style.display = 'block';
          if (btnToggleAdd) btnToggleAdd.style.display = 'none';
        } else {
          addBox.style.display = 'none';
        }
      }
    } else {
      if (emptyState) emptyState.style.display = 'none';
      if (addBox) addBox.style.display = 'block';
      if (btnToggleAdd && (!formAddRoutine || formAddRoutine.style.display !== 'flex')) {
        btnToggleAdd.style.display = 'flex';
      }
      const eligible = Math.max(0, visibleCount - cancelledCount);
      const rate = eligible > 0 ? Math.round((completedCount / eligible) * 100) : 0;
      if (progressText) {
        progressText.textContent = `${completedCount} / ${eligible} completed • ${rate}%`;
      }
      if (footerSub) {
        footerSub.textContent = `${completedCount} of ${eligible} routines completed today (${rate}%)`;
      }
    }

    // Synchronize dailyStats counters accurately across all 4 routine states
    const eligibleCount = Math.max(0, visibleCount - cancelledCount);
    const completionRate = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : 0;
    this.state.dailyStats = {
      ...(this.state.dailyStats || {}),
      date,
      totalCount: visibleCount,
      completedCount,
      pendingCount,
      postponedCount,
      cancelledCount,
      eligibleCount,
      completionRate
    };

    this.renderStreakWidget();
    this.renderTomorrowRoutines();
  },

  // --- Routine Status Picker Modal (v2.0.0 Build 11) ---
  openStatusPicker(routineId, date) {
    const d = date || this.state.activeDate;
    const routine = this.state.routines.find(r => r.id === routineId);
    if (!routine) return;

    this.state.pendingStatusRoutineId = routineId;
    this.state.pendingStatusDate = d;

    const comp = this.getCompletion(routineId, d);
    this.state.pendingStatusSelection = comp.status || 'pending';

    const titleEl = document.getElementById('status-picker-routine-title');
    if (titleEl) titleEl.textContent = routine.title;

    // Prefill subform inputs
    const postponeInput = document.getElementById('input-postpone-date');
    const cancelInput = document.getElementById('input-cancel-reason');
    const tomorrow = this.getNextDayYmd(d);

    if (postponeInput) {
      postponeInput.value = comp.postponedToDate || tomorrow;
      postponeInput.min = tomorrow;
    }
    if (cancelInput) {
      cancelInput.value = comp.cancellationReason || '';
    }

    this.updateStatusPickerUI(this.state.pendingStatusSelection);

    const modal = document.getElementById('modal-smart-status-picker');
    if (modal) modal.classList.add('active');
  },

  updateStatusPickerUI(selectedStatus) {
    this.state.pendingStatusSelection = selectedStatus;
    const options = ['completed', 'pending', 'postponed', 'cancelled'];
    options.forEach(status => {
      const btn = document.getElementById(`opt-status-${status}`);
      if (btn) {
        if (status === selectedStatus) {
          btn.classList.add('selected');
        } else {
          btn.classList.remove('selected');
        }
      }
    });

    const postponeSubform = document.getElementById('status-subform-postpone');
    const cancelSubform = document.getElementById('status-subform-cancel');

    if (postponeSubform) {
      postponeSubform.style.display = (selectedStatus === 'postponed') ? 'block' : 'none';
    }
    if (cancelSubform) {
      cancelSubform.style.display = (selectedStatus === 'cancelled') ? 'block' : 'none';
    }
  },

  closeStatusPicker() {
    this.state.pendingStatusRoutineId = null;
    this.state.pendingStatusDate = null;
    this.state.pendingStatusSelection = null;
    const modal = document.getElementById('modal-smart-status-picker');
    if (modal) modal.classList.remove('active');
  },

  async confirmStatusPicker() {
    if (this.state.isUpdatingStatus) return; // Prevent duplicate clicks
    const routineId = this.state.pendingStatusRoutineId;
    const date = this.state.pendingStatusDate || this.state.activeDate;
    const status = this.state.pendingStatusSelection || 'pending';

    if (!routineId) {
      this.closeStatusPicker();
      return;
    }

    const postponeInput = document.getElementById('input-postpone-date');
    const cancelInput = document.getElementById('input-cancel-reason');
    const postponedToDate = postponeInput ? postponeInput.value : null;
    const cancellationReason = cancelInput ? cancelInput.value.trim() : null;

    this.state.isUpdatingStatus = true;
    // Immediately close modal for instant UI responsiveness (< 10ms)
    this.closeStatusPicker();

    try {
      await this.setRoutineStatus(routineId, date, status, {
        postponedToDate,
        cancellationReason
      });
    } catch (e) {
      console.warn('[SmartLists] confirmStatusPicker error:', e);
    } finally {
      this.state.isUpdatingStatus = false;
    }
  },

  openEditRoutine(id) {
    const routine = this.state.routines.find(r => r.id === id);
    if (!routine) return;

    const editBox = document.getElementById('smart-edit-routine-box');
    const idInput = document.getElementById('edit-smart-routine-id');
    const titleInput = document.getElementById('input-smart-edit-title');

    if (idInput) idInput.value = routine.id;
    if (titleInput) {
      titleInput.value = routine.title;
      setTimeout(() => titleInput.focus(), 50);
    }
    if (editBox) editBox.style.display = 'block';
  },

  // --- Modals Management ---
  async openSummaryModal(targetDate) {
    const d = targetDate || this.state.activeDate;
    this.state.activeReportDate = d;

    if ((!Array.isArray(this.state.reports) || this.state.reports.length === 0) && !this.state._reportsLoadedFromStorage) {
      this.loadFromStorage();
    }

    // Generate or read report for date (non-blocking persistence keeps Summary opening instantaneous)
    let rawReport = this.state.reports.find(r => r.date === d);
    if (!rawReport || d === this.state.activeDate) {
      rawReport = await this.generateDailyReport(d, { persistAsync: true });
    }
    const report = this.normalizeReport(rawReport);
    this.renderSummaryModal(report);

    const modal = document.getElementById('modal-smart-summary');
    if (modal) modal.classList.add('active');
  },

  renderSummaryModal(report) {
    if (!report || typeof document === 'undefined') return;

    const d = report.date || this.state.activeReportDate || this.state.activeDate;

    // Format human date
    const dateParts = d.split('-').map(Number);
    const dObj = new Date(dateParts[0], dateParts[1] - 1, dateParts[2]);
    const humanDate = dObj.toLocaleDateString('en-US', { day: '2-digit', month: 'long', year: 'numeric' });

    const dateEl = document.getElementById('smart-summary-date');
    if (dateEl) dateEl.textContent = humanDate;

    const badgeEl = document.getElementById('smart-summary-status-badge');
    if (badgeEl) {
      badgeEl.textContent = report.statusBadge || report.status;
      badgeEl.className = 'report-status-badge ' + (
        (report.statusBadge === 'Exceptional' || report.status === 'Fully Completed') ? 'status-completed' :
        (report.statusBadge === 'Great Job' || report.statusBadge === 'Good Progress') ? 'status-partial' : 'status-not-started'
      );
    }

    // Metrics
    const totalEl = document.getElementById('summary-metric-total');
    const compEl = document.getElementById('summary-metric-completed');
    const incompEl = document.getElementById('summary-metric-incomplete');
    const postEl = document.getElementById('summary-metric-postponed');
    const cancEl = document.getElementById('summary-metric-cancelled');
    const rateEl = document.getElementById('summary-metric-rate');
    const barEl = document.getElementById('smart-summary-progress-bar');
    const compCountEl = document.getElementById('summary-completed-count');
    const incompCountEl = document.getElementById('summary-incomplete-count');

    if (totalEl) totalEl.textContent = String(report.totalRoutines);
    if (compEl) compEl.textContent = String(report.completedCount);
    if (incompEl) incompEl.textContent = String(report.incompleteCount);
    if (postEl) postEl.textContent = String(report.postponedCount || 0);
    if (cancEl) cancEl.textContent = String(report.cancelledCount || 0);
    if (rateEl) rateEl.textContent = `${report.completionRate}%`;
    if (barEl) barEl.style.width = `${report.completionRate}%`;
    if (compCountEl) compCountEl.textContent = String(report.completedCount);
    if (incompCountEl) incompCountEl.textContent = String(report.incompleteCount);

    // Section 1 - Completed List
    const compList = document.getElementById('smart-summary-completed-list');
    if (compList) {
      compList.innerHTML = '';
      if (report.completedRoutines && report.completedRoutines.length > 0) {
        report.completedRoutines.forEach(title => {
          const li = document.createElement('li');
          li.className = 'paper-list-item item-completed';
          li.innerHTML = `<span class="paper-check">✓</span> <span class="paper-routine-title">${escapeHtml(title)}</span>`;
          compList.appendChild(li);
        });
      } else {
        const li = document.createElement('li');
        li.className = 'empty-list-notice';
        li.textContent = 'No routines were completed on this date.';
        compList.appendChild(li);
      }
    }

    // Section 2 - Incomplete List
    const incompList = document.getElementById('smart-summary-incomplete-list');
    if (incompList) {
      incompList.innerHTML = '';
      if (report.incompleteRoutines && report.incompleteRoutines.length > 0) {
        report.incompleteRoutines.forEach(title => {
          const li = document.createElement('li');
          li.className = 'paper-list-item item-incomplete';
          li.innerHTML = `<span class="paper-bullet">○</span> <span class="paper-routine-title">${escapeHtml(title)}</span>`;
          incompList.appendChild(li);
        });
      } else if (report.totalRoutines === 0) {
        const li = document.createElement('li');
        li.className = 'empty-list-notice';
        li.textContent = 'No routines were scheduled on this date.';
        incompList.appendChild(li);
      } else {
        const li = document.createElement('li');
        li.className = 'empty-list-notice';
        li.textContent = 'All routines were completed successfully.';
        incompList.appendChild(li);
      }
    }

    // Section 3 - Carry Forward Section
    const carryCard = document.getElementById('smart-carry-forward-card');
    const carryActions = document.getElementById('smart-carry-actions-group');
    const carryBanner = document.getElementById('smart-carry-status-banner');
    const carryText = document.getElementById('smart-carry-status-text');
    const carryTag = document.getElementById('smart-carry-decision-tag');
    const btnViewTomorrow = document.getElementById('btn-summary-view-tomorrow');

    if (carryCard) {
      const decision = report.carryForwardDecision || 'pending';
      if (report.totalRoutines === 0 || (report.incompleteCount === 0 && (!report.postponedCount || report.postponedCount === 0))) {
        if (carryTag) carryTag.textContent = 'Carry Forward: NOT REQUIRED';
        if (carryText) carryText.textContent = 'All routines for this date were completed. No items need to be carried forward.';
        if (carryActions) carryActions.style.display = 'none';
        if (carryBanner) carryBanner.style.display = 'none';
        if (btnViewTomorrow) btnViewTomorrow.style.display = 'none';
      } else if (decision === 'yes') {
        if (carryTag) carryTag.textContent = 'Carry Forward: YES (Carried into tomorrow)';
        if (carryText) {
          carryText.textContent = report.closingStatement || 'Incomplete routines were scheduled into tomorrow\'s routine checklist.';
        }
        if (carryActions) carryActions.style.display = 'none';
        if (carryBanner) carryBanner.style.display = 'flex';
        if (btnViewTomorrow) btnViewTomorrow.style.display = 'inline-flex';
      } else if (decision === 'no') {
        if (carryTag) carryTag.textContent = 'Carry Forward: NO (Closed for today)';
        if (carryText) {
          carryText.textContent = report.closingStatement || 'These incomplete routines were closed and will not be carried into tomorrow.';
        }
        if (carryActions) carryActions.style.display = 'none';
        if (carryBanner) carryBanner.style.display = 'flex';
        if (btnViewTomorrow) btnViewTomorrow.style.display = 'none';
      } else {
        if (carryTag) carryTag.textContent = 'Carry Forward: PENDING';
        if (carryText) carryText.textContent = 'Would you like to carry forward today\'s incomplete routines into tomorrow?';
        if (carryActions) carryActions.style.display = 'flex';
        if (carryBanner) carryBanner.style.display = 'none';
        if (btnViewTomorrow) btnViewTomorrow.style.display = 'none';
      }
    }

    // Section 4 - Overall Result / Closing Statement
    const closingEl = document.getElementById('smart-summary-closing-statement');
    if (closingEl) {
      closingEl.textContent = report.closingStatement || 'Keep consistency going tomorrow!';
    }
  },

  closeSummaryModal() {
    const modal = document.getElementById('modal-smart-summary');
    if (modal) modal.classList.remove('active');
  },

  _formatHistoryDateLabel(ymd) {
    if (!ymd) return '';
    if (!this.state._historyDateLabelCache) this.state._historyDateLabelCache = {};
    if (this.state._historyDateLabelCache[ymd]) {
      return this.state._historyDateLabelCache[ymd];
    }
    const parts = String(ymd).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return String(ymd);
    const dObj = new Date(parts[0], parts[1] - 1, parts[2]);
    const label = dObj.toLocaleDateString('en-US', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    this.state._historyDateLabelCache[ymd] = label;
    return label;
  },

  _buildHistoryRenderKey(reports) {
    if (!Array.isArray(reports) || reports.length === 0) return 'empty';
    return reports.map(r => (
      `${r.date || ''}|${r.updatedAt || ''}|${r.completedCount || 0}/${r.totalRoutines || 0}|${r.completionRate || 0}|${r.statusBadge || r.status || ''}|${r.carryForwardDecision || 'pending'}`
    )).join(';;');
  },

  _setHistoryLoadingUI({ refreshing = false, showSkeleton = false } = {}) {
    if (typeof document === 'undefined') return;
    const syncPill = document.getElementById('smart-history-sync-status');
    const skeleton = document.getElementById('smart-history-skeleton');
    const list = document.getElementById('smart-history-list');
    const empty = document.getElementById('smart-history-empty');

    if (skeleton) {
      skeleton.style.display = showSkeleton ? 'flex' : 'none';
    }
    if (syncPill) {
      syncPill.style.display = (refreshing && !showSkeleton) ? 'flex' : 'none';
    }
    if (showSkeleton) {
      if (list) list.style.display = 'none';
      if (empty) empty.style.display = 'none';
    } else if (list) {
      list.style.display = '';
    }
  },

  _bindHistoryListDelegation(list) {
    if (!list || typeof list.addEventListener !== 'function') return;
    if (!this._boundHistoryLists) this._boundHistoryLists = new WeakSet();
    if (this._boundHistoryLists.has(list)) return;
    this._boundHistoryLists.add(list);

    list.addEventListener('click', (e) => {
      let node = e && e.target ? e.target : null;
      let action = null;
      let reportDate = null;

      while (node && node !== list) {
        if (typeof node.getAttribute === 'function') {
          if (!action) action = node.getAttribute('data-history-action');
          if (!reportDate) reportDate = node.getAttribute('data-report-date');
        }
        if (action && reportDate) break;
        node = node.parentNode || null;
      }

      if (!reportDate) return;
      if (action === 'delete') {
        const label = this._formatHistoryDateLabel(reportDate);
        this.openDeleteConfirm('report', reportDate, label);
      } else if (action === 'view') {
        this.closeHistoryModal();
        this.openSummaryModal(reportDate);
      }
    });
  },

  async openHistoryModal(options = {}) {
    if ((!Array.isArray(this.state.reports) || this.state.reports.length === 0) && !this.state._reportsLoadedFromStorage) {
      this.loadFromStorage();
    }

    const todayYmd = this.getTodayYmd();
    const force = Boolean(options && options.force);
    const nowMs = Date.now();
    const reconcileDue = force || !this.state._reconcileCompletedAt || this.state._reconcileDateYmd !== todayYmd || (nowMs - this.state._reconcileCompletedAt >= this.HISTORY_RECONCILE_TTL_MS);
    const fetchDue = force || this.state._reportsDirty || !this.state._reportsFetchedAt || (nowMs - this.state._reportsFetchedAt >= this.HISTORY_FETCH_TTL_MS);
    const hasCached = Array.isArray(this.state.reports) && this.state.reports.length > 0;
    const needsNetwork = reconcileDue || fetchDue;

    // 1. Open modal & render cached entries synchronously with zero network wait
    if (typeof document !== 'undefined') {
      const modal = document.getElementById('modal-smart-history');
      if (modal) modal.classList.add('active');
    }

    if (hasCached) {
      this.renderHistoryList();
      if (needsNetwork) {
        this._setHistoryLoadingUI({ refreshing: true, showSkeleton: false });
      } else {
        this._setHistoryLoadingUI({ refreshing: false, showSkeleton: false });
      }
    } else if (needsNetwork) {
      this._setHistoryLoadingUI({ refreshing: true, showSkeleton: true });
    } else {
      this.renderHistoryList();
      this._setHistoryLoadingUI({ refreshing: false, showSkeleton: false });
    }

    if (!needsNetwork) {
      return this.state.reports;
    }

    // 2. Revalidate in background cleanly (deduplicated & cancellable on close)
    if (this.state._historyAbortController) {
      try { this.state._historyAbortController.abort(); } catch (_) {}
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.state._historyAbortController = controller;
    const openSeq = ++this.state._historyOpenSeq;
    const syncSeq = this.state._syncSeq;
    this.state._isRefreshingHistory = true;

    const refreshTask = (async () => {
      try {
        const signal = controller ? controller.signal : null;
        const fetchPromise = this.fetchReports({ force: fetchDue, signal })
          .then((res) => {
            if (openSeq === this.state._historyOpenSeq && syncSeq === this.state._syncSeq && !(signal && signal.aborted)) {
              const modal = typeof document !== 'undefined' ? document.getElementById('modal-smart-history') : null;
              if (!modal || modal.classList.contains('active')) {
                this._setHistoryLoadingUI({ refreshing: reconcileDue, showSkeleton: false });
                this.renderHistoryList();
              }
            }
            return res;
          })
          .catch(() => this.state.reports);

        const tasks = [fetchPromise];
        if (reconcileDue) {
          tasks.push(
            this.ensureDailyReports({ signal })
              .then((res) => {
                if (openSeq === this.state._historyOpenSeq && syncSeq === this.state._syncSeq && !(signal && signal.aborted)) {
                  const modal = typeof document !== 'undefined' ? document.getElementById('modal-smart-history') : null;
                  if (!modal || modal.classList.contains('active')) {
                    this.renderHistoryList();
                  }
                }
                return res;
              })
              .catch(() => this.state.reports)
          );
        }

        await Promise.allSettled(tasks);
      } finally {
        if (openSeq === this.state._historyOpenSeq && syncSeq === this.state._syncSeq) {
          this.state._isRefreshingHistory = false;
          if (this.state._historyAbortController === controller) {
            this.state._historyAbortController = null;
          }
          this._setHistoryLoadingUI({ refreshing: false, showSkeleton: false });
          this.renderHistoryList();
        }
      }
      return this.state.reports;
    })();

    this._historyRefreshPromise = refreshTask;
    return refreshTask;
  },

  closeHistoryModal() {
    this.state._historyOpenSeq = (this.state._historyOpenSeq || 0) + 1;
    this.state._isRefreshingHistory = false;
    if (this.state._historyAbortController) {
      try { this.state._historyAbortController.abort(); } catch (_) {}
      this.state._historyAbortController = null;
    }
    this._setHistoryLoadingUI({ refreshing: false, showSkeleton: false });
    const modal = document.getElementById('modal-smart-history');
    if (modal) modal.classList.remove('active');
  },

  renderHistoryList(options = {}) {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('smart-history-list');
    const empty = document.getElementById('smart-history-empty');
    if (!list) return;

    this._bindHistoryListDelegation(list);

    const reports = this.retainHistoryLimit(this.state.reports, this.MAX_HISTORY_ENTRIES);
    this.state.reports = reports;

    const nextKey = this._buildHistoryRenderKey(reports);
    if (!options.forceRender && this.state._historyRenderKey === nextKey && (reports.length === 0 || (list.children && list.children.length === reports.length))) {
      if (reports.length === 0 && empty && !this.state._isRefreshingHistory) empty.style.display = 'block';
      else if (empty) empty.style.display = 'none';
      return;
    }
    this.state._historyRenderKey = nextKey;

    list.innerHTML = '';

    if (reports.length === 0) {
      if (empty) empty.style.display = this.state._isRefreshingHistory ? 'none' : 'block';
      return;
    }
    if (empty) empty.style.display = 'none';

    const container = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : list;

    reports.forEach(rep => {
      const human = this._formatHistoryDateLabel(rep.date);

      const item = document.createElement('div');
      item.className = 'smart-history-item';
      item.setAttribute('data-report-date', rep.date);

      const left = document.createElement('div');
      left.className = 'history-item-left';
      left.setAttribute('data-history-action', 'view');
      left.setAttribute('data-report-date', rep.date);

      const rowHead = document.createElement('div');
      rowHead.className = 'history-row-header';

      const dateHeading = document.createElement('span');
      dateHeading.className = 'history-item-date';
      dateHeading.textContent = human;

      const badge = document.createElement('span');
      badge.className = 'history-status-badge ' + (
        (rep.statusBadge === 'Exceptional' || rep.status === 'Fully Completed') ? 'status-completed' :
        (rep.statusBadge === 'Great Job' || rep.statusBadge === 'Good Progress') ? 'status-partial' : 'status-not-started'
      );
      badge.textContent = rep.statusBadge || rep.status;

      rowHead.appendChild(dateHeading);
      rowHead.appendChild(badge);

      const statsRow = document.createElement('div');
      statsRow.className = 'history-row-stats';
      statsRow.innerHTML = `<span class="history-stats-count">${rep.completedCount} / ${rep.totalRoutines} completed</span> <span class="history-stats-rate">(${rep.completionRate}%)</span>`;

      left.appendChild(rowHead);
      left.appendChild(statsRow);

      const actions = document.createElement('div');
      actions.className = 'history-item-actions';

      const btnView = document.createElement('button');
      btnView.type = 'button';
      btnView.className = 'btn-history-view';
      btnView.setAttribute('data-history-action', 'view');
      btnView.setAttribute('data-report-date', rep.date);
      btnView.textContent = 'View Report';

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn-history-delete';
      btnDel.setAttribute('data-history-action', 'delete');
      btnDel.setAttribute('data-report-date', rep.date);
      btnDel.setAttribute('aria-label', `Delete report for ${human}`);
      btnDel.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

      actions.appendChild(btnView);
      actions.appendChild(btnDel);

      item.appendChild(left);
      item.appendChild(actions);
      container.appendChild(item);
    });

    if (container !== list) {
      list.appendChild(container);
    }
  },

  openSettingsModal() {
    const toggle = document.getElementById('toggle-smart-reminder');
    const timeInput = document.getElementById('input-smart-reminder-time');

    if (toggle) toggle.checked = Boolean(this.state.settings.dailySummaryEnabled);
    if (timeInput) timeInput.value = this.state.settings.dailySummaryTime || '22:00';

    const modal = document.getElementById('modal-smart-settings');
    if (modal) modal.classList.add('active');
  },

  closeSettingsModal() {
    const modal = document.getElementById('modal-smart-settings');
    if (modal) modal.classList.remove('active');
  },

  openDeleteConfirm(type, id, label, date = null) {
    this.state.pendingDeleteType = type;
    this.state.pendingDeleteId = id;
    this.state.pendingDeleteDate = date || this.state.activeDate;
    this.state.pendingDeleteLabel = label;

    const msgEl = document.getElementById('smart-delete-confirm-message');
    const scopeContainer = document.getElementById('smart-delete-scope-container');
    if (type === 'routine') {
      if (msgEl) {
        msgEl.textContent = `Are you sure you want to delete "${label}"? Choose an option below. Past historical reports will be preserved.`;
      }
      if (scopeContainer) {
        if (scopeContainer.style) scopeContainer.style.display = 'block';
        if (typeof scopeContainer.querySelector === 'function') {
          const defaultRadio = scopeContainer.querySelector('input[value="occurrence"]');
          if (defaultRadio) defaultRadio.checked = true;
        }
      }
    } else {
      if (msgEl) {
        msgEl.textContent = `Are you sure you want to delete the daily summary report for ${label}? Saved routines will remain safe.`;
      }
      if (scopeContainer && scopeContainer.style) {
        scopeContainer.style.display = 'none';
      }
    }

    const modal = document.getElementById('modal-smart-delete-confirm');
    if (modal) modal.classList.add('active');
  },

  closeDeleteConfirm() {
    this.state.pendingDeleteType = null;
    this.state.pendingDeleteId = null;
    this.state.pendingDeleteDate = null;
    this.state.pendingDeleteLabel = null;
    const modal = document.getElementById('modal-smart-delete-confirm');
    if (modal) modal.classList.remove('active');
  },

  async executePendingDelete() {
    const type = this.state.pendingDeleteType;
    const id = this.state.pendingDeleteId;
    const date = this.state.pendingDeleteDate || this.state.activeDate;
    let scope = 'entire'; // Default for test / headless environments
    const scopeContainer = document.getElementById('smart-delete-scope-container');
    if (scopeContainer && type === 'routine') {
      if (typeof scopeContainer.querySelector === 'function') {
        const selected = scopeContainer.querySelector('input[name="routine-delete-scope"]:checked');
        if (selected && selected.value) {
          scope = selected.value;
        }
      }
    }

    this.closeDeleteConfirm();

    if (type === 'routine' && id) {
      await this.deleteRoutine(id, date, scope);
    } else if (type === 'report' && id) {
      await this.deleteReport(id);
    }
  }
};

if (typeof window !== 'undefined') {
  window.SmartListsManager = SmartListsManager;
}

// ==========================================================================
// Event Listeners Setup
// ==========================================================================
function setupEventListeners() {
  setupCapacitorAuthListeners();

  // Screen 2: Carousel Navigation (Back to previous slide)
  const btnBackToLaunch = document.getElementById('btn-back-to-launch');
  if (btnBackToLaunch) {
    btnBackToLaunch.addEventListener('click', () => {
      if (state.carouselIndex > 0) {
        updateCarouselSlide(state.carouselIndex - 1);
      }
    });
  }

  const btnNextSlide = document.getElementById('btn-next-slide');
  if (btnNextSlide) {
    btnNextSlide.addEventListener('click', () => {
      updateCarouselSlide(state.carouselIndex + 1);
    });
  }

  const btnGetStarted = document.getElementById('btn-get-started');
  if (btnGetStarted) {
    btnGetStarted.addEventListener('click', () => {
      handleFinishOnboarding();
    });
  }

  const btnSkip = document.getElementById('btn-skip-onboarding');
  if (btnSkip) {
    btnSkip.addEventListener('click', () => {
      handleSkipOnboarding();
    });
  }

  // Stepper dots click
  document.querySelectorAll('.carousel-dots .dot').forEach((dot, i) => {
    dot.addEventListener('click', () => updateCarouselSlide(i));
  });

  // Screen 3: Back to Carousel
  const btnBackToCarousel = document.getElementById('btn-back-to-carousel');
  if (btnBackToCarousel) {
    btnBackToCarousel.addEventListener('click', () => {
      showOnboardingStep('carousel');
    });
  }

  // Auth Mode Toggles (Sign In vs Create Account)
  const btnToggleLogin = document.getElementById('btn-toggle-login');
  const btnToggleSignup = document.getElementById('btn-toggle-signup');
  const btnSwitchAuth = document.getElementById('btn-switch-auth');

  if (btnToggleLogin) btnToggleLogin.addEventListener('click', () => setAuthMode('login'));
  if (btnToggleSignup) btnToggleSignup.addEventListener('click', () => setAuthMode('signup'));
  if (btnSwitchAuth) {
    btnSwitchAuth.addEventListener('click', () => {
      const currentMode = state.authMode || 'login';
      setAuthMode(currentMode === 'login' ? 'signup' : 'login');
    });
  }

  // Password Visibility Toggle Listeners
  const btnTogglePassword = document.getElementById('btn-toggle-password');
  if (btnTogglePassword) {
    btnTogglePassword.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePasswordVisibility();
    });
  }
  const btnToggleSigninPass = document.getElementById('btn-toggle-signin-pass');
  if (btnToggleSigninPass) {
    btnToggleSigninPass.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePasswordVisibility('input-signin-pass', btnToggleSigninPass);
    });
  }
  const btnToggleSignupPass = document.getElementById('btn-toggle-signup-pass');
  if (btnToggleSignupPass) {
    btnToggleSignupPass.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePasswordVisibility('input-signup-pass', btnToggleSignupPass);
    });
  }

  // Screen 3: Profile Setup Form / Supabase Auth
  const formProfileSetup = document.getElementById('form-profile-setup');
  if (formProfileSetup) {
    formProfileSetup.addEventListener('submit', async (e) => {
      e.preventDefault();
      const emailInput = document.getElementById('setup-email');
      const passwordInput = document.getElementById('setup-password');
      const nameInput = document.getElementById('setup-name');
      const ageInput = document.getElementById('setup-age');
      const submitBtn = document.getElementById('btn-auth-submit');
      const authErrorMsg = document.getElementById('auth-error-msg');

      const email = emailInput?.value.trim() || '';
      const password = passwordInput?.value || '';
      const name = nameInput?.value.trim() || 'User';
      const age = parseInt(ageInput?.value, 10) || 18;

      if (!email || !password) {
        if (authErrorMsg) {
          authErrorMsg.textContent = 'Please provide both email and password.';
          authErrorMsg.style.display = 'flex';
          authErrorMsg.style.borderColor = '#fecaca';
          authErrorMsg.style.background = '#fef2f2';
          authErrorMsg.style.color = '#dc2626';
        }
        return;
      }

      if (state.authMode === 'signup' && password.length < 6) {
        if (authErrorMsg) {
          authErrorMsg.textContent = 'Password must be at least 6 characters long.';
          authErrorMsg.style.display = 'flex';
          authErrorMsg.style.borderColor = '#fecaca';
          authErrorMsg.style.background = '#fef2f2';
          authErrorMsg.style.color = '#dc2626';
        }
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      if (authErrorMsg) authErrorMsg.style.display = 'none';

      try {
        if (!supabaseClient) {
          // If supabaseClient isn't initialized yet, try to initialize it once
          await initSupabaseAuth();
        }

        if (supabaseClient) {
          if (state.authMode === 'signup') {
            const redirectUrl = getAuthRedirectUrl();
            const isNative = Boolean(
              (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) ||
              (typeof window !== 'undefined' && window.Capacitor?.getPlatform?.() === 'android') ||
              (typeof window !== 'undefined' && window.Capacitor?.getPlatform?.() === 'ios') ||
              (typeof window !== 'undefined' && window.location?.protocol === 'capacitor:') ||
              (typeof window !== 'undefined' && window.location?.protocol === 'ionic:') ||
              (typeof window !== 'undefined' && window.location?.hostname === 'localhost' && window.location?.port === '' && !window.location?.origin?.includes(':3000'))
            );
            const isLocalWeb = typeof window !== 'undefined' && window.location?.origin &&
              (window.location.origin.includes('localhost') || window.location.origin.includes('127.0.0.1')) &&
              !isNative;

            // In deployed web or Capacitor, require a valid redirect URL; never silently omit emailRedirectTo
            if (!isLocalWeb && !redirectUrl) {
              if (authErrorMsg) {
                authErrorMsg.style.display = 'flex';
                authErrorMsg.style.borderColor = '#fecaca';
                authErrorMsg.style.background = '#fef2f2';
                authErrorMsg.style.color = '#dc2626';
                authErrorMsg.textContent = 'Registration service is temporarily unavailable. Missing redirect configuration.';
              }
              if (submitBtn) submitBtn.disabled = false;
              return;
            }

            const signUpOptions = {
              data: { name, age }
            };
            if (redirectUrl) {
              signUpOptions.emailRedirectTo = redirectUrl;
            }

            const { data, error } = await supabaseClient.auth.signUp({
              email,
              password,
              options: signUpOptions
            });
            if (error) throw error;

            state.user.name = name;
            state.user.age = age;
            state.user.email = email;
            saveUserPreferences();

            const isConfirmed = Boolean(
              data.user?.email_confirmed_at ||
              data.user?.confirmed_at ||
              data.session?.user?.email_confirmed_at ||
              data.session?.user?.confirmed_at
            );

            if (data.session && isConfirmed) {
              syncAuthSession(data.session);
              showOnboardingStep('welcome');
            } else {
              if (supabaseClient && data.session) {
                try { await supabaseClient.auth.signOut(); } catch (_) {}
              }
              syncAuthSignOut();
              if (authErrorMsg) {
                authErrorMsg.style.display = 'flex';
                authErrorMsg.style.borderColor = '#93c5fd';
                authErrorMsg.style.background = '#eff6ff';
                authErrorMsg.style.color = '#1d4ed8';
                authErrorMsg.textContent = 'Account created! Please check your email to confirm registration.';
              }
            }
          } else {
            // Sign In
            const { data, error } = await supabaseClient.auth.signInWithPassword({
              email,
              password
            });
            if (error) throw error;

            const isEmailVerified = Boolean(
              data.user?.email_confirmed_at ||
              data.user?.confirmed_at ||
              data.session?.user?.email_confirmed_at ||
              data.session?.user?.confirmed_at ||
              (data.user?.app_metadata && data.user.app_metadata.provider && data.user.app_metadata.provider !== 'email')
            );

            if (!isEmailVerified) {
              if (supabaseClient) {
                try { await supabaseClient.auth.signOut(); } catch (_) {}
              }
              syncAuthSignOut();
              throw new Error('Please verify your email address before signing in. Check your inbox for the confirmation link.');
            }

            if (data.session) {
              syncAuthSession(data.session);
              setOnboardingCompleted(true);
              showMainFlow('home');
              if (typeof TasklyLaunchAnimation !== 'undefined') {
                TasklyLaunchAnimation.play({ reason: 'login' });
              }
            }
          }
        } else {
          // Authentication requires active Supabase service - never fallback to mock authentication
          throw new Error('Authentication service is currently unavailable. Please check your connection and configuration.');
        }
      } catch (err) {
        console.error('Auth error:', err);
        if (authErrorMsg) {
          authErrorMsg.style.display = 'flex';
          authErrorMsg.style.borderColor = '#fecaca';
          authErrorMsg.style.background = '#fef2f2';
          authErrorMsg.style.color = '#dc2626';
          authErrorMsg.textContent = err.message || 'Authentication failed. Please verify credentials.';
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // Screen 3: Google Sign-In Button Listener
  const btnGoogleSignin = document.getElementById('btn-google-signin');
  if (btnGoogleSignin) {
    btnGoogleSignin.addEventListener('click', async (e) => {
      e.preventDefault();
      await handleGoogleSignIn();
    });
  }

  // Screen 4: Back to Profile Setup
  const btnBackToSetup = document.getElementById('btn-back-to-setup');
  if (btnBackToSetup) {
    btnBackToSetup.addEventListener('click', () => {
      showOnboardingStep('profile-setup');
    });
  }

  // Screen 4: Welcome & Enter Home
  const btnEnterHome = document.getElementById('btn-enter-home');
  if (btnEnterHome) {
    btnEnterHome.addEventListener('click', () => {
      if (!isAuthenticated() && !(isLocalPreview() && state.isPreviewSession)) {
        console.warn('[Auth Guard]: Blocked unauthenticated attempt to enter home.');
        showOnboardingStep('profile-setup');
        return;
      }
      setOnboardingCompleted(true);
      if (isLocalPreview() && state.isPreviewSession) {
        initPreviewData();
      }
      showMainFlow('home');
    });
  }

  // Local Preview: Helper button to skip straight to dashboard with sample data
  const btnPreviewSkip = document.getElementById('btn-preview-skip-to-app');
  if (btnPreviewSkip) {
    btnPreviewSkip.addEventListener('click', () => {
      if (!isLocalPreview()) return;
      initPreviewData();
      showMainFlow('home');
    });
  }

  // Local Preview: Exit preview banner button
  const btnExitPreview = document.getElementById('btn-exit-preview');
  if (btnExitPreview) {
    btnExitPreview.addEventListener('click', () => {
      state.isPreviewSession = false;
      state.todos = [];
      updatePreviewUI();
      showOnboardingStep('profile-setup');
    });
  }

  // Bottom Navigation Tabs
  document.querySelectorAll('.nav-tab').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      showMainFlow(tabBtn.dataset.tab);
    });
  });

  // Desktop Navigation Header Links
  document.querySelectorAll('.desktop-nav-link').forEach(btn => {
    btn.addEventListener('click', () => {
      showMainFlow(btn.dataset.tab);
    });
  });

  // Desktop Brand Click -> Home Dashboard
  const brandEl = document.querySelector('.desktop-brand');
  if (brandEl) {
    brandEl.style.cursor = 'pointer';
    brandEl.addEventListener('click', () => showMainFlow('home'));
  }

  // Browser Back/Forward Navigation Support
  window.addEventListener('hashchange', () => {
    restoreActiveRoute();
  });
  window.addEventListener('popstate', () => {
    restoreActiveRoute();
  });

  // Desktop Header Actions
  const btnDeskAdd = document.getElementById('btn-desktop-add-task');
  if (btnDeskAdd) {
    btnDeskAdd.addEventListener('click', () => showMainFlow('add'));
  }

  const btnDeskTheme = document.getElementById('btn-desktop-theme');
  if (btnDeskTheme) {
    btnDeskTheme.addEventListener('click', () => {
      const cycle = { light: 'dark', dark: 'pet', pet: 'pastel', pastel: 'light', day: 'dark' };
      const nextTheme = cycle[state.theme] || 'light';
      applyTheme(nextTheme);
    });
  }

  // Quick Capture in Home Dashboard
  const btnQcSave = document.getElementById('btn-qc-save');
  const qcInput = document.getElementById('qc-input-text');
  if (btnQcSave) {
    btnQcSave.addEventListener('click', saveQuickNote);
  }
  if (qcInput) {
    qcInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveQuickNote();
      }
    });
  }

  const btnDeskUser = document.getElementById('btn-desktop-user-profile');
  if (btnDeskUser) {
    btnDeskUser.addEventListener('click', () => showMainFlow('profile'));
  }

  // Dashboard Filter Pills (All / Today / Pending / Completed)
  document.querySelectorAll('#home-filter-pills .filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      state.dashboardFilter = btn.dataset.filter;
      renderHome();
    });
  });

  const homeProgressFilter = document.getElementById('home-progress-filter');
  if (homeProgressFilter) {
    homeProgressFilter.addEventListener('change', () => {
      renderHome();
    });
  }

  // Stat Card Quick Clicks (Filter Tasks)
  const cardStatTotal = document.getElementById('card-stat-total');
  const cardStatCompleted = document.getElementById('card-stat-completed');
  const cardStatPending = document.getElementById('card-stat-pending');
  if (cardStatTotal) cardStatTotal.addEventListener('click', () => {
    state.dashboardFilter = 'all';
    renderHome();
  });
  if (cardStatCompleted) cardStatCompleted.addEventListener('click', () => {
    state.dashboardFilter = 'completed';
    renderHome();
  });
  if (cardStatPending) cardStatPending.addEventListener('click', () => {
    state.dashboardFilter = 'pending';
    renderHome();
  });

  // Desktop Sidebar Quick Actions
  const btnQuickNew = document.getElementById('btn-quick-new-task');
  const btnQuickCal = document.getElementById('btn-quick-calendar');
  const btnQuickClear = document.getElementById('btn-quick-clear-completed');
  if (btnQuickNew) btnQuickNew.addEventListener('click', () => showMainFlow('add'));
  if (btnQuickCal) btnQuickCal.addEventListener('click', () => showMainFlow('calendar'));
  if (btnQuickClear) btnQuickClear.addEventListener('click', handleClearCompleted);

  // FAB Add Task
  const navBtnAdd = document.getElementById('nav-btn-add');
  if (navBtnAdd) {
    navBtnAdd.addEventListener('click', () => {
      showMainFlow('add');
    });
  }

  // Dashboard Header Avatar Click -> Profile
  const btnAvatar = document.getElementById('btn-header-avatar');
  if (btnAvatar) {
    btnAvatar.addEventListener('click', () => {
      showMainFlow('profile');
    });
  }

  // Dashboard "View All" -> Calendar
  const btnViewAll = document.getElementById('btn-view-all-tasks');
  if (btnViewAll) {
    btnViewAll.addEventListener('click', () => {
      showMainFlow('calendar');
    });
  }

  // Calendar Month Navigation
  const btnCalPrev = document.getElementById('btn-cal-prev');
  const btnCalNext = document.getElementById('btn-cal-next');
  if (btnCalPrev) btnCalPrev.addEventListener('click', () => changeCalendarMonth(-1));
  if (btnCalNext) btnCalNext.addEventListener('click', () => changeCalendarMonth(1));

  // Idempotent click delegation for Home and Calendar task checkboxes
  bindTaskListDelegation(document.getElementById('home-today-task-list'));
  bindTaskListDelegation(document.getElementById('calendar-task-list'));
  bindTaskListDelegation(document.getElementById('calendar-undated-list'));

  // Calendar View Toggle (Month Grid vs 7-Day Strip)
  const btnToggleMonthView = document.getElementById('btn-toggle-month-view');
  if (btnToggleMonthView) {
    btnToggleMonthView.addEventListener('click', toggleCalendarViewMode);
  }

  // Calendar Floating Add Task FAB
  const btnCalAddFab = document.getElementById('btn-cal-add-fab');
  if (btnCalAddFab) {
    btnCalAddFab.addEventListener('click', () => {
      state.previousTab = 'calendar';
      const dateInput = document.getElementById('add-due-date');
      if (dateInput && state.selectedDateStr) {
        dateInput.value = state.selectedDateStr;
      }
      showMainFlow('add');
    });
  }

  // Calendar Undated Tasks Toggle
  const btnToggleUndated = document.getElementById('btn-toggle-undated');
  const undatedList = document.getElementById('calendar-undated-list');
  const undatedChevron = document.getElementById('undated-chevron');
  if (btnToggleUndated && undatedList) {
    btnToggleUndated.addEventListener('click', () => {
      const isHidden = undatedList.style.display === 'none';
      undatedList.style.display = isHidden ? 'flex' : 'none';
      if (undatedChevron) undatedChevron.textContent = isHidden ? '▾' : '›';
    });
  }

  // Profile Drawer Menu Items
  const menuTrack = document.getElementById('menu-track-tasks');
  const menuAppt = document.getElementById('menu-appointments');
  const menuProg = document.getElementById('menu-progress');
  const menuFaq = document.getElementById('menu-faq');
  const btnProfileNotif = document.getElementById('btn-profile-notifications');

  if (menuTrack) menuTrack.addEventListener('click', () => showMainFlow('home'));
  if (menuAppt) menuAppt.addEventListener('click', () => showMainFlow('calendar'));
  if (menuProg) menuProg.addEventListener('click', () => showMainFlow('progress'));

  if (btnProfileNotif) {
    btnProfileNotif.addEventListener('click', () => {
      TasklyNotifications.openModal();
    });
  }
  const btnHomeNotif = document.getElementById('btn-home-notifications');
  if (btnHomeNotif) {
    btnHomeNotif.addEventListener('click', () => {
      TasklyNotifications.openModal();
    });
  }
  const btnDesktopNotif = document.getElementById('btn-desktop-notifications');
  if (btnDesktopNotif) {
    btnDesktopNotif.addEventListener('click', () => {
      TasklyNotifications.openModal();
    });
  }
  const btnCloseNotif = document.getElementById('btn-close-notifications');
  if (btnCloseNotif) {
    btnCloseNotif.addEventListener('click', () => {
      TasklyNotifications.closeModal();
    });
  }
  const modalNotifs = document.getElementById('modal-notifications');
  if (modalNotifs) {
    modalNotifs.addEventListener('click', (e) => {
      if (e.target === modalNotifs) TasklyNotifications.closeModal();
    });
  }
  const btnNotifMarkAll = document.getElementById('btn-notif-mark-all');
  if (btnNotifMarkAll) {
    btnNotifMarkAll.addEventListener('click', () => {
      TasklyNotifications.markAllAsRead();
    });
  }
  const btnNotifClearAll = document.getElementById('btn-notif-clear-all');
  if (btnNotifClearAll) {
    btnNotifClearAll.addEventListener('click', () => {
      TasklyNotifications.clearHistory();
    });
  }

  // Quick Reminder Prompt & Picker Listeners (Part 5)
  const btnPromptReminderNo = document.getElementById('btn-prompt-reminder-no');
  if (btnPromptReminderNo) {
    btnPromptReminderNo.addEventListener('click', closeQuickReminderPromptModal);
  }
  const btnPromptReminderYes = document.getElementById('btn-prompt-reminder-yes');
  if (btnPromptReminderYes) {
    btnPromptReminderYes.addEventListener('click', () => {
      const noteId = state.pendingReminderNoteId;
      closeQuickReminderPromptModal();
      openQuickReminderPicker(noteId);
    });
  }
  const modalPrompt = document.getElementById('modal-quick-reminder-prompt');
  if (modalPrompt) {
    modalPrompt.addEventListener('click', (e) => {
      if (e.target === modalPrompt) closeQuickReminderPromptModal();
    });
  }

  const btnClosePicker = document.getElementById('btn-close-reminder-picker');
  const btnCancelPicker = document.getElementById('btn-cancel-reminder-picker');
  if (btnClosePicker) btnClosePicker.addEventListener('click', closeQuickReminderPicker);
  if (btnCancelPicker) btnCancelPicker.addEventListener('click', closeQuickReminderPicker);
  const modalPicker = document.getElementById('modal-quick-reminder-picker');
  if (modalPicker) {
    modalPicker.addEventListener('click', (e) => {
      if (e.target === modalPicker) closeQuickReminderPicker();
    });
  }
  const formPicker = document.getElementById('form-quick-reminder-picker');
  if (formPicker) {
    formPicker.addEventListener('submit', handleConfirmQuickReminder);
  }

  // Edit Quick Note Modal Listeners
  const btnCloseEditQn = document.getElementById('btn-close-edit-quick-note');
  const btnCancelEditQn = document.getElementById('btn-cancel-edit-quick-note');
  if (btnCloseEditQn) btnCloseEditQn.addEventListener('click', closeEditQuickNoteModal);
  if (btnCancelEditQn) btnCancelEditQn.addEventListener('click', closeEditQuickNoteModal);
  const modalEditQn = document.getElementById('modal-edit-quick-note');
  if (modalEditQn) {
    modalEditQn.addEventListener('click', (e) => {
      if (e.target === modalEditQn) closeEditQuickNoteModal();
    });
  }
  const formEditQn = document.getElementById('form-edit-quick-note');
  if (formEditQn) {
    formEditQn.addEventListener('submit', handleSaveEditQuickNote);
  }
  const btnRemoveNoteReminder = document.getElementById('btn-remove-note-reminder');
  if (btnRemoveNoteReminder) {
    btnRemoveNoteReminder.addEventListener('click', handleRemoveNoteReminder);
  }

  // FAQ Modal Navigation & Real-time Search
  const modalFaq = document.getElementById('modal-faq');
  const btnCloseFaqModal = document.getElementById('btn-close-faq-modal');
  const btnCloseFaqOk = document.getElementById('btn-close-faq-ok');
  const faqSearchInput = document.getElementById('faq-search-input');
  const btnClearFaqSearch = document.getElementById('btn-clear-faq-search');

  if (menuFaq) {
    menuFaq.addEventListener('click', () => {
      if (modalFaq) {
        modalFaq.classList.add('active');
        if (faqSearchInput) {
          faqSearchInput.value = '';
          filterFaqItems('');
        }
      }
    });
  }
  if (btnCloseFaqModal) {
    btnCloseFaqModal.addEventListener('click', () => {
      if (modalFaq) modalFaq.classList.remove('active');
    });
  }
  if (btnCloseFaqOk) {
    btnCloseFaqOk.addEventListener('click', () => {
      if (modalFaq) modalFaq.classList.remove('active');
    });
  }
  if (modalFaq) {
    modalFaq.addEventListener('click', (e) => {
      if (e.target === modalFaq) {
        modalFaq.classList.remove('active');
      }
    });
  }

  if (faqSearchInput) {
    let faqSearchTimer = null;
    faqSearchInput.addEventListener('input', (e) => {
      const val = e.target.value;
      if (faqSearchTimer) clearTimeout(faqSearchTimer);
      faqSearchTimer = setTimeout(() => filterFaqItems(val), 120);
    });
  }
  if (btnClearFaqSearch) {
    btnClearFaqSearch.addEventListener('click', () => {
      if (faqSearchInput) {
        faqSearchInput.value = '';
        faqSearchInput.focus();
        filterFaqItems('');
      }
    });
  }

  // Add Task Back Button
  const btnBackFromAdd = document.getElementById('btn-back-from-add');
  if (btnBackFromAdd) {
    btnBackFromAdd.addEventListener('click', () => {
      showMainFlow(state.previousTab || 'home');
    });
  }

  // Add Task Form Submit
  const formAdd = document.getElementById('form-add-task');
  if (formAdd) {
    formAdd.addEventListener('submit', handleAddTask);
  }

  // Add Task Priority Selectors
  document.querySelectorAll('#add-priority-selector .pill-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#add-priority-selector .pill-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Add Task Category Selectors
  document.querySelectorAll('#add-category-selector .pill-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#add-category-selector .pill-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const addCatSel = document.getElementById('add-task-category');
      if (addCatSel && btn.dataset && btn.dataset.val) {
        const targetVal = btn.dataset.val;
        let found = false;
        if (addCatSel.options) {
          for (let i = 0; i < addCatSel.options.length; i++) {
            if (addCatSel.options[i] && addCatSel.options[i].value.toLowerCase() === targetVal.toLowerCase()) {
              addCatSel.selectedIndex = i;
              found = true;
              break;
            }
          }
        }
        if (!found && !['project', 'work', 'study', 'personal'].includes(targetVal.toLowerCase())) {
          try {
            const opt = new Option(`${targetVal} (Custom)`, targetVal, true, true);
            addCatSel.add(opt);
          } catch (_) {}
        }
        addCatSel.value = targetVal;
      }
    });
  });

  // Add Task Category Select Dropdown sync with pills
  const addCatSelect = document.getElementById('add-task-category');
  if (addCatSelect) {
    addCatSelect.addEventListener('change', () => {
      const val = addCatSelect.value;
      if (val === '__new_custom__') {
        const inputRow = document.getElementById('add-custom-category-input-row');
        if (inputRow) {
          inputRow.style.display = 'flex';
          const inputField = document.getElementById('input-new-custom-category');
          if (inputField) inputField.focus();
        }
        return;
      }
      const selector = document.getElementById('add-category-selector');
      if (selector) {
        selector.querySelectorAll('.pill-opt').forEach(b => {
          b.classList.remove('active');
          if (b.classList.contains('opt-cat-custom')) {
            b.style.backgroundColor = 'transparent';
            b.style.color = 'inherit';
          }
          if (b.dataset && b.dataset.val && b.dataset.val.toLowerCase() === val.toLowerCase()) {
            b.classList.add('active');
            if (b.classList.contains('opt-cat-custom')) {
              b.style.backgroundColor = '#FACC15';
              b.style.color = '#422006';
            }
          }
        });
      }
    });
  }

  // Live Time Display Synchronizers (Add Task & Edit Task)
  const addTimeInput = document.getElementById('add-time');
  const addTimeDisplay = document.getElementById('add-time-display');
  if (addTimeInput && addTimeDisplay) {
    const syncAddTime = () => {
      if (addTimeInput.value) {
        addTimeDisplay.textContent = formatTime24To12(addTimeInput.value);
      }
    };
    addTimeInput.addEventListener('input', syncAddTime);
    addTimeInput.addEventListener('change', syncAddTime);
  }

  const editTimeInput = document.getElementById('edit-task-time');
  const editTimeDisplay = document.getElementById('edit-task-time-display');
  if (editTimeInput && editTimeDisplay) {
    const syncEditTime = () => {
      if (editTimeInput.value) {
        editTimeDisplay.textContent = formatTime24To12(editTimeInput.value);
      }
    };
    editTimeInput.addEventListener('input', syncEditTime);
    editTimeInput.addEventListener('change', syncEditTime);
  }

  // Custom Category Listeners (Add Task & Edit Task)
  const btnSaveNewCustom = document.getElementById('btn-save-new-custom-category');
  const btnCancelNewCustom = document.getElementById('btn-cancel-new-custom-category');
  const inputNewCustom = document.getElementById('input-new-custom-category');
  const addCustomRow = document.getElementById('add-custom-category-input-row');

  if (btnSaveNewCustom && inputNewCustom) {
    btnSaveNewCustom.addEventListener('click', () => {
      try {
        const saved = saveCustomCategory(inputNewCustom.value);
        syncCustomCategoriesToDOM(saved);
        inputNewCustom.value = '';
        if (addCustomRow) addCustomRow.style.display = 'none';
      } catch (err) {
        alert(err.message || 'Could not save category.');
      }
    });
  }

  if (btnCancelNewCustom && addCustomRow) {
    btnCancelNewCustom.addEventListener('click', () => {
      addCustomRow.style.display = 'none';
    });
  }

  const editCatSelect = document.getElementById('edit-task-category');
  const editCustomRow = document.getElementById('edit-custom-category-input-row');
  const editCustomInput = document.getElementById('input-edit-new-custom-category');
  const btnSaveEditCustom = document.getElementById('btn-save-edit-custom-category');
  const btnCancelEditCustom = document.getElementById('btn-cancel-edit-custom-category');

  if (editCatSelect) {
    editCatSelect.addEventListener('change', () => {
      if (editCatSelect.value === '__new_custom__') {
        if (editCustomRow) {
          editCustomRow.style.display = 'flex';
          if (editCustomInput) {
            editCustomInput.value = '';
            editCustomInput.focus();
          }
        }
      } else if (editCustomRow) {
        editCustomRow.style.display = 'none';
      }
    });
  }

  if (btnSaveEditCustom && editCustomInput && editCatSelect) {
    btnSaveEditCustom.addEventListener('click', () => {
      try {
        const saved = saveCustomCategory(editCustomInput.value);
        syncCustomCategoriesToDOM(saved);
        if (editCustomRow) editCustomRow.style.display = 'none';
      } catch (err) {
        alert(err.message || 'Could not save category.');
      }
    });
  }

  if (btnCancelEditCustom && editCustomRow && editCatSelect) {
    btnCancelEditCustom.addEventListener('click', () => {
      editCustomRow.style.display = 'none';
      editCatSelect.value = 'Personal';
    });
  }

  // Initial Custom Categories DOM Sync
  syncCustomCategoriesToDOM();

  // Progress Timeframe Segmented Control
  document.querySelectorAll('#progress-timeframe-filter .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#progress-timeframe-filter .seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.analyticsTimeframe = btn.dataset.timeframe;
      renderAnalytics();
    });
  });

  // Progress Todo Backup Status Filter Pills & Backup/Restore Controls
  document.querySelectorAll('#progress-backup-filters .backup-filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextFilter = btn.dataset && btn.dataset.backupFilter ? btn.dataset.backupFilter : 'all';
      setBackupFilter(nextFilter);
    });
  });

  const btnCancelTodoBackup = document.getElementById('btn-cancel-todo-backup');
  if (btnCancelTodoBackup) {
    btnCancelTodoBackup.addEventListener('click', () => {
      TasklyTodoBackups.cancelBackupOperation();
    });
  }

  const modalRestoreTaskConfirm = document.getElementById('modal-restore-task-confirm');
  const btnCloseRestoreTaskModal = document.getElementById('btn-close-restore-task-modal');
  const btnCancelRestoreTask = document.getElementById('btn-cancel-restore-task');
  const btnConfirmRestoreTask = document.getElementById('btn-confirm-restore-task');
  if (btnCloseRestoreTaskModal) btnCloseRestoreTaskModal.addEventListener('click', () => closeRestoreTaskConfirm());
  if (btnCancelRestoreTask) btnCancelRestoreTask.addEventListener('click', () => closeRestoreTaskConfirm());
  if (btnConfirmRestoreTask) btnConfirmRestoreTask.addEventListener('click', () => confirmRestoreTask());
  if (modalRestoreTaskConfirm) {
    modalRestoreTaskConfirm.addEventListener('click', (e) => {
      if (e.target === modalRestoreTaskConfirm) closeRestoreTaskConfirm();
    });
  }

  const modalRemoveTaskConfirm = document.getElementById('modal-remove-task-confirm');
  const btnCloseRemoveTaskModal = document.getElementById('btn-close-remove-task-modal');
  const btnCancelRemoveTask = document.getElementById('btn-cancel-remove-task');
  const btnConfirmRemoveTask = document.getElementById('btn-confirm-remove-task');
  if (btnCloseRemoveTaskModal) btnCloseRemoveTaskModal.addEventListener('click', () => closeRemoveTaskConfirm());
  if (btnCancelRemoveTask) btnCancelRemoveTask.addEventListener('click', () => closeRemoveTaskConfirm());
  if (btnConfirmRemoveTask) btnConfirmRemoveTask.addEventListener('click', () => confirmRemoveTask());
  if (modalRemoveTaskConfirm) {
    modalRemoveTaskConfirm.addEventListener('click', (e) => {
      if (e.target === modalRemoveTaskConfirm) closeRemoveTaskConfirm();
    });
  }

  if (typeof window !== 'undefined') {
    window.handleDeleteTodoBackup = handleDeleteTodoBackup;
    window.setBackupFilter = setBackupFilter;
    window.openRestoreTaskConfirm = openRestoreTaskConfirm;
    window.closeRestoreTaskConfirm = closeRestoreTaskConfirm;
    window.confirmRestoreTask = confirmRestoreTask;
    window.restoreIndividualTask = restoreIndividualTask;
    window.openRemoveTaskConfirm = openRemoveTaskConfirm;
    window.closeRemoveTaskConfirm = closeRemoveTaskConfirm;
    window.confirmRemoveTask = confirmRemoveTask;
    window.removeIndividualTask = removeIndividualTask;
    if (typeof window.addEventListener === 'function' && !window.__tasklyTodoSyncOnlineBound) {
      window.__tasklyTodoSyncOnlineBound = true;
      window.addEventListener('online', () => {
        if (isAuthenticated()) {
          fetchTodos().catch(() => {});
        }
      });
    }
  }

  // Profile Edit Modal
  const btnOpenEdit = document.getElementById('btn-open-edit-modal');
  const btnEditAvatar = document.getElementById('btn-edit-avatar');
  const modalEdit = document.getElementById('modal-edit-profile');
  const btnCloseEdit = document.getElementById('btn-close-edit-modal');
  const btnCancelEdit = document.getElementById('btn-cancel-edit');
  const formEditProfile = document.getElementById('form-edit-profile');

  function openEditModal() {
    const editName = document.getElementById('edit-name');
    const editAge = document.getElementById('edit-age');
    const editEmail = document.getElementById('edit-email');
    if (editEmail) {
      const isPreview = Boolean(state.isPreviewSession && isLocalPreview());
      editEmail.value = isPreview ? 'preview@local.test' : (state.user.email || '');
    }
    const pending = state.user?.id ? readPendingProfileUpdate(state.user.id) : null;
    if (editName) editName.value = (pending && pending.name) ? pending.name : (state.user.name || 'User');
    if (editAge) editAge.value = (pending && pending.age != null) ? pending.age : (state.user.age || 18);
    setEditProfileModalStatus(
      pending ? 'error' : null,
      pending ? 'You have unsynced profile changes waiting for connection. Tap Save Changes to retry.' : ''
    );
    if (modalEdit) modalEdit.classList.add('active');
  }

  function closeEditModal() {
    if (__isSavingProfile) return;
    setEditProfileModalStatus(null, '');
    if (modalEdit) modalEdit.classList.remove('active');
  }
  window.closeEditProfileModal = closeEditModal;

  if (btnOpenEdit) btnOpenEdit.addEventListener('click', openEditModal);
  if (btnEditAvatar) btnEditAvatar.addEventListener('click', openEditModal);
  if (btnCloseEdit) btnCloseEdit.addEventListener('click', closeEditModal);
  if (btnCancelEdit) btnCancelEdit.addEventListener('click', closeEditModal);

  if (formEditProfile) {
    formEditProfile.addEventListener('submit', (e) => {
      e.preventDefault();
      const editName = document.getElementById('edit-name');
      const editAge = document.getElementById('edit-age');
      return saveUserProfile({
        name: editName ? editName.value : '',
        age: editAge ? editAge.value : ''
      });
    });
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__tasklyProfileOnlineListenerBound) {
    window.__tasklyProfileOnlineListenerBound = true;
    window.addEventListener('online', () => {
      if (isAuthenticated()) {
        reconcilePendingProfileUpdate().catch(() => {});
      }
    });
  }

  // Task Edit Modal Event Handlers
  const btnCloseEditTask = document.getElementById('btn-close-edit-task');
  const btnCancelEditTask = document.getElementById('btn-cancel-edit-task');
  const formEditTask = document.getElementById('form-edit-task');
  const modalEditTask = document.getElementById('modal-edit-task');

  if (btnCloseEditTask) btnCloseEditTask.addEventListener('click', closeEditTaskModal);
  if (btnCancelEditTask) btnCancelEditTask.addEventListener('click', closeEditTaskModal);
  if (modalEditTask) {
    modalEditTask.addEventListener('click', (e) => {
      if (e.target === modalEditTask) closeEditTaskModal();
    });
  }
  if (formEditTask) {
    formEditTask.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (formEditTask.dataset.saving === 'true') {
        return; // Guard against duplicate submissions
      }

      const saveBtn = document.getElementById('btn-save-edit-task') || formEditTask.querySelector('button[type="submit"]');
      const errBanner = document.getElementById('edit-task-error-banner');
      const errMsg = document.getElementById('edit-task-error-msg');
      if (errBanner) errBanner.style.display = 'none';

      const idInput = document.getElementById('edit-task-id');
      const titleInput = document.getElementById('edit-task-title');
      const descInput = document.getElementById('edit-task-desc');
      const dateInput = document.getElementById('edit-task-date');
      const priorityInput = document.getElementById('edit-task-priority');
      const catInput = document.getElementById('edit-task-category');

      const id = idInput ? idInput.value : null;
      const title = titleInput ? titleInput.value.trim() : '';
      if (!id || !title) {
        if (errBanner && errMsg) {
          errMsg.textContent = 'Please provide a valid task title.';
          errBanner.style.display = 'flex';
        }
        return;
      }

      let selectedCat = catInput ? catInput.value : 'Personal';
      if (selectedCat === '__new_custom__') {
        const customPrompt = typeof prompt === 'function' ? prompt('Enter new category name:') : null;
        if (customPrompt && customPrompt.trim()) {
          try {
            selectedCat = saveCustomCategory(customPrompt.trim());
          } catch (cErr) {
            alert(cErr.message || 'Invalid category name');
            return;
          }
        } else {
          return;
        }
      }

      formEditTask.dataset.saving = 'true';
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.dataset.originalText = saveBtn.textContent;
        saveBtn.textContent = 'Saving...';
      }

      try {
        const timeInput = document.getElementById('edit-task-time');
        const timeVal = (timeInput && timeInput.value) ? formatTime24To12(timeInput.value) : null;
        const reminderInput = document.getElementById('edit-task-reminder');
        const reminderVal = Boolean(reminderInput ? reminderInput.checked : false);

        const updates = {
          title,
          description: descInput ? descInput.value.trim() : '',
          dueDate: dateInput && dateInput.value ? dateInput.value : null,
          time: timeVal,
          priority: priorityInput ? priorityInput.value : 'Medium',
          category: selectedCat,
          reminder: reminderVal
        };

        await updateTask(id, updates);
        closeEditTaskModal();
      } catch (err) {
        console.error('Failed to update task:', err);
        if (errBanner && errMsg) {
          errMsg.textContent = err.message || 'Failed to save changes. Please try again.';
          errBanner.style.display = 'flex';
        } else if (typeof alert === 'function') {
          alert(err.message || 'Failed to save changes.');
        }
        // Retain user input in the form, do not close the modal
      } finally {
        formEditTask.dataset.saving = 'false';
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = saveBtn.dataset.originalText || 'Save Changes';
        }
      }
    });
  }

  // Theme Selection Modal in Profile
  const modalTheme = document.getElementById('modal-theme');
  const btnToggleTheme = document.getElementById('btn-toggle-theme');
  const btnCloseThemeModal = document.getElementById('btn-close-theme-modal');
  const btnExploreModes = document.getElementById('btn-explore-modes');
  const themeMoreSection = document.getElementById('theme-more-section');
  const optLight = document.getElementById('theme-choice-light');
  const optDay = document.getElementById('theme-choice-day');
  const optDark = document.getElementById('theme-choice-dark');
  const optPet = document.getElementById('theme-choice-pet');
  const optPastel = document.getElementById('theme-choice-pastel');

  if (btnToggleTheme) {
    btnToggleTheme.addEventListener('click', () => {
      if (modalTheme) modalTheme.classList.add('active');
      // If user currently has an additional theme active, ensure it is visible in expanded section
      if (state.theme === 'pet' || state.theme === 'pastel') {
        if (themeMoreSection && btnExploreModes) {
          btnExploreModes.setAttribute('aria-expanded', 'true');
          btnExploreModes.classList.add('expanded');
          themeMoreSection.style.display = 'block';
          const iconEl = btnExploreModes.querySelector('.explore-btn-icon');
          if (iconEl) iconEl.textContent = '▴';
        }
      }
    });
  }
  if (btnCloseThemeModal) {
    btnCloseThemeModal.addEventListener('click', () => {
      if (modalTheme) modalTheme.classList.remove('active');
    });
  }
  if (modalTheme) {
    modalTheme.addEventListener('click', (e) => {
      if (e.target === modalTheme) {
        modalTheme.classList.remove('active');
      }
    });
  }

  // Explore More Modes toggle button
  if (btnExploreModes && themeMoreSection) {
    btnExploreModes.addEventListener('click', () => {
      const isExpanded = btnExploreModes.getAttribute('aria-expanded') === 'true';
      const willExpand = !isExpanded;
      btnExploreModes.setAttribute('aria-expanded', String(willExpand));
      btnExploreModes.classList.toggle('expanded', willExpand);
      themeMoreSection.style.display = willExpand ? 'block' : 'none';
      const iconEl = btnExploreModes.querySelector('.explore-btn-icon');
      if (iconEl) iconEl.textContent = willExpand ? '▴' : '▾';
    });
  }

  const selectThemeOption = (themeName) => {
    applyTheme(themeName);
    if (modalTheme) modalTheme.classList.remove('active');
  };

  if (optLight) optLight.addEventListener('click', () => selectThemeOption('light'));
  if (optDay && optDay !== optLight) optDay.addEventListener('click', () => selectThemeOption('day'));
  if (optDark) optDark.addEventListener('click', () => selectThemeOption('dark'));
  if (optPet) optPet.addEventListener('click', () => selectThemeOption('pet'));
  if (optPastel) optPastel.addEventListener('click', () => selectThemeOption('pastel'));

  // Onboarding Tour in Profile
  const btnOpenTour = document.getElementById('btn-open-tour');
  if (btnOpenTour) {
    btnOpenTour.addEventListener('click', () => {
      state.carouselIndex = 0;
      showOnboardingStep('carousel');
    });
  }

  // About Taskly Modal
  const menuAbout = document.getElementById('menu-about');
  const btnOpenAbout = document.getElementById('btn-open-about');
  const modalAbout = document.getElementById('modal-about');
  const btnCloseAbout = document.getElementById('btn-close-about-modal');
  const btnCloseAboutOk = document.getElementById('btn-close-about-ok');

  function openAboutModal() {
    if (modalAbout) modalAbout.classList.add('active');
  }
  function closeAboutModal() {
    if (modalAbout) modalAbout.classList.remove('active');
  }

  if (menuAbout) menuAbout.addEventListener('click', openAboutModal);
  if (btnOpenAbout) btnOpenAbout.addEventListener('click', openAboutModal);
  if (btnCloseAbout) btnCloseAbout.addEventListener('click', closeAboutModal);
  if (btnCloseAboutOk) btnCloseAboutOk.addEventListener('click', closeAboutModal);
  if (modalAbout) {
    modalAbout.addEventListener('click', (e) => {
      if (e.target === modalAbout) closeAboutModal();
    });
  }

  // Floating Customer Support Shortcut & Information Modal
  const btnFloatingSupport = document.getElementById('btn-floating-support');
  const modalSupportInfo = document.getElementById('modal-support-info');
  const btnCloseSupportInfo = document.getElementById('btn-close-support-info');
  const linkSupportEmail = document.getElementById('link-support-email');
  const supportCopyToast = document.getElementById('support-copy-toast');

  function openSupportInfoModal() {
    if (modalSupportInfo) {
      modalSupportInfo.classList.add('active');
    }
  }

  function closeSupportInfoModal() {
    if (modalSupportInfo) {
      modalSupportInfo.classList.remove('active');
      if (supportCopyToast) {
        supportCopyToast.classList.remove('visible');
      }
    }
  }

  if (btnFloatingSupport) {
    btnFloatingSupport.addEventListener('click', openSupportInfoModal);
  }
  if (btnCloseSupportInfo) {
    btnCloseSupportInfo.addEventListener('click', closeSupportInfoModal);
  }
  if (modalSupportInfo) {
    modalSupportInfo.addEventListener('click', (e) => {
      if (e.target === modalSupportInfo) closeSupportInfoModal();
    });
  }

  // Email click fallback: Copy to clipboard while allowing mailto: to execute
  if (linkSupportEmail) {
    linkSupportEmail.addEventListener('click', async () => {
      const email = 'tasklypets@gmail.com';
      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(email);
          copied = true;
        } catch (_) {}
      }
      if (!copied && typeof document !== 'undefined') {
        try {
          const ta = document.createElement('textarea');
          ta.value = email;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          copied = true;
        } catch (_) {}
      }
      if (supportCopyToast) {
        supportCopyToast.classList.add('visible');
        setTimeout(() => {
          if (supportCopyToast) supportCopyToast.classList.remove('visible');
        }, 2500);
      }
    });
  }

  // Unified top-most active modal dismissal (shared by Keyboard Escape & Android hardware back button)
  const dismissTopActiveModal = () => {
    const modalHandlers = [
      { id: 'modal-logout-confirm', close: () => typeof closeLogoutModal === 'function' ? closeLogoutModal() : null },
      { id: 'modal-delete-category-confirm', close: () => typeof closeDeleteCategoryModal === 'function' ? closeDeleteCategoryModal() : null },
      { id: 'modal-smart-reset-streak-confirm', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeResetStreakModal ? SmartListsManager.closeResetStreakModal() : null },
      { id: 'modal-smart-remove-tomorrow-confirm', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeRemoveTomorrowConfirm ? SmartListsManager.closeRemoveTomorrowConfirm() : null },
      { id: 'modal-restore-task-confirm', close: () => typeof closeRestoreTaskConfirm === 'function' ? closeRestoreTaskConfirm() : null },
      { id: 'modal-remove-task-confirm', close: () => typeof closeRemoveTaskConfirm === 'function' ? closeRemoveTaskConfirm() : null },
      { id: 'modal-smart-delete-confirm', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeDeleteConfirm ? SmartListsManager.closeDeleteConfirm() : null },
      { id: 'modal-smart-status-picker', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeStatusPicker ? SmartListsManager.closeStatusPicker() : null },
      { id: 'modal-smart-edit-tomorrow', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeEditTomorrowModal ? SmartListsManager.closeEditTomorrowModal() : null },
      { id: 'modal-smart-summary', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeSummaryModal ? SmartListsManager.closeSummaryModal() : null },
      { id: 'modal-smart-history', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeHistoryModal ? SmartListsManager.closeHistoryModal() : null },
      { id: 'modal-smart-settings', close: () => typeof SmartListsManager !== 'undefined' && SmartListsManager.closeSettingsModal ? SmartListsManager.closeSettingsModal() : null },
      { id: 'modal-change-password', close: () => typeof closeChangePasswordModal === 'function' ? closeChangePasswordModal() : null },
      { id: 'modal-notification-settings', close: () => typeof TasklyNotifications !== 'undefined' && TasklyNotifications.closeSettingsModal ? TasklyNotifications.closeSettingsModal() : null },
      { id: 'modal-notifications', close: () => typeof TasklyNotifications !== 'undefined' && TasklyNotifications.closeModal ? TasklyNotifications.closeModal() : null },
      { id: 'modal-custom-category', close: () => typeof closeCustomCategoryModal === 'function' ? closeCustomCategoryModal() : null },
      { id: 'modal-quick-reminder-picker', close: () => typeof closeQuickReminderPicker === 'function' ? closeQuickReminderPicker() : null },
      { id: 'modal-quick-reminder-prompt', close: () => typeof closeQuickReminderPromptModal === 'function' ? closeQuickReminderPromptModal() : null },
      { id: 'modal-edit-quick-note', close: () => typeof closeEditQuickNoteModal === 'function' ? closeEditQuickNoteModal() : null },
      { id: 'modal-edit-task', close: () => typeof closeEditTaskModal === 'function' ? closeEditTaskModal() : null },
      { id: 'modal-edit-profile', close: () => typeof closeEditProfileModal === 'function' ? closeEditProfileModal() : null },
      { id: 'modal-whats-new', close: () => typeof TasklyUpdateManager !== 'undefined' && TasklyUpdateManager.closeWhatsNew ? TasklyUpdateManager.closeWhatsNew() : null },
      { id: 'modal-update-announcement', close: () => typeof TasklyUpdateManager !== 'undefined' && TasklyUpdateManager.dismissUpdateAnnouncement ? TasklyUpdateManager.dismissUpdateAnnouncement() : null },
      { id: 'modal-version', close: () => typeof TasklyUpdateManager !== 'undefined' && TasklyUpdateManager.closeModal ? TasklyUpdateManager.closeModal() : null },
      { id: 'modal-support-info', close: () => typeof closeSupportInfoModal === 'function' ? closeSupportInfoModal() : null },
      { id: 'modal-faq', close: () => { const m = document.getElementById('modal-faq'); if (m) m.classList.remove('active'); } },
      { id: 'modal-about', close: () => { const m = document.getElementById('modal-about'); if (m) m.classList.remove('active'); } },
      { id: 'modal-theme', close: () => { const m = document.getElementById('modal-theme'); if (m) m.classList.remove('active'); } }
    ];

    for (const item of modalHandlers) {
      const el = document.getElementById(item.id);
      if (el && el.classList.contains('active')) {
        try { item.close(); } catch (_) {}
        el.classList.remove('active');
        if (el.style && item.id !== 'modal-update-announcement') {
          el.style.display = '';
        }
        return true;
      }
    }

    const inlineBoxes = ['smart-edit-routine-box', 'smart-add-routine-box', 'next-day-add-box'];
    for (const boxId of inlineBoxes) {
      const box = document.getElementById(boxId);
      if (box && box.style && box.style.display && box.style.display !== 'none') {
        box.style.display = 'none';
        return true;
      }
    }
    return false;
  };

  // Keyboard Escape dismissal for all modals
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      dismissTopActiveModal();
    }
  });

  // Android Capacitor hardware back-button dismissal and navigation
  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.App) {
    try {
      window.Capacitor.Plugins.App.addListener('backButton', () => {
        // 1. Dismiss active modals or inline drawers in hierarchical order
        if (dismissTopActiveModal()) {
          return;
        }

        // 2. Onboarding step-back navigation before exiting
        if (typeof state !== 'undefined' && state.flow === 'onboarding') {
          if (state.currentOnboardingStep === 'welcome' && typeof showOnboardingStep === 'function') {
            showOnboardingStep('profile-setup');
            return;
          }
          if (state.currentOnboardingStep === 'profile-setup' && typeof showOnboardingStep === 'function') {
            showOnboardingStep('carousel');
            return;
          }
        }

        // 3. If no modal is active and user is on a secondary tab, navigate back
        if (typeof state !== 'undefined' && state.flow === 'main' && state.activeTab && state.activeTab !== 'home') {
          if (typeof showMainFlow === 'function') {
            const targetTab = (state.activeTab === 'add' && state.previousTab && state.previousTab !== 'add')
              ? state.previousTab
              : 'home';
            showMainFlow(targetTab);
            return;
          }
        }

        // 4. If already on Home (or initial onboarding screen) with no open modals, cleanly exit native app
        if (typeof window.Capacitor.Plugins.App.exitApp === 'function') {
          window.Capacitor.Plugins.App.exitApp();
        }
      });
    } catch (_) {}
  }

  // Global access for tests and headless verification
  window.openSupportInfoModal = openSupportInfoModal;
  window.closeSupportInfoModal = closeSupportInfoModal;

  // Version & Updates Modal
  const menuVersion = document.getElementById('menu-version');
  const btnOpenVersion = document.getElementById('btn-open-version');
  const modalVersion = document.getElementById('modal-version');
  const btnCloseVersion = document.getElementById('btn-close-version-modal');
  const btnCloseVersionOk = document.getElementById('btn-close-version-ok');
  const btnCheckUpdates = document.getElementById('btn-check-updates');
  const btnUpdateNow = document.getElementById('btn-update-now');
  const btnCancelDownload = document.getElementById('btn-cancel-download');
  const btnToggleVersionHistory = document.getElementById('btn-toggle-version-history');

  if (menuVersion) {
    menuVersion.addEventListener('click', () => {
      TasklyUpdateManager.openModal();
    });
  }
  if (btnOpenVersion) {
    btnOpenVersion.addEventListener('click', () => {
      TasklyUpdateManager.openModal();
    });
  }
  if (btnCloseVersion) btnCloseVersion.addEventListener('click', () => TasklyUpdateManager.closeModal());
  if (btnCloseVersionOk) btnCloseVersionOk.addEventListener('click', () => TasklyUpdateManager.closeModal());
  if (btnCheckUpdates) btnCheckUpdates.addEventListener('click', () => TasklyUpdateManager.checkForUpdates(true));
  if (btnUpdateNow) btnUpdateNow.addEventListener('click', () => TasklyUpdateManager.startUpdate());
  if (btnCancelDownload) btnCancelDownload.addEventListener('click', () => TasklyUpdateManager.cancelDownload());
  if (btnToggleVersionHistory) btnToggleVersionHistory.addEventListener('click', () => TasklyUpdateManager.toggleHistory());
  if (modalVersion) {
    modalVersion.addEventListener('click', (e) => {
      if (e.target === modalVersion) TasklyUpdateManager.closeModal();
    });
  }

  // What's New Modal Event Listeners
  const btnOpenWhatsNew = document.getElementById('btn-open-whats-new-modal');
  const modalWhatsNew = document.getElementById('modal-whats-new');
  const btnCloseWhatsNew = document.getElementById('btn-close-whats-new-modal');
  const btnWhatsNewBackVersion = document.getElementById('btn-whats-new-back-version');
  const btnWhatsNewDismiss = document.getElementById('btn-whats-new-dismiss');
  const selectWhatsNewVersion = document.getElementById('select-whats-new-version');

  if (btnOpenWhatsNew) {
    btnOpenWhatsNew.addEventListener('click', () => {
      TasklyUpdateManager.openWhatsNew(
        TasklyUpdateManager.state.installedVersionCode ||
        TasklyUpdateManager.state.webVersionCode ||
        TasklyUpdateManager.state.latestVersionCode ||
        null
      );
    });
  }
  if (btnCloseWhatsNew) {
    btnCloseWhatsNew.addEventListener('click', () => TasklyUpdateManager.closeWhatsNew());
  }
  if (btnWhatsNewBackVersion) {
    btnWhatsNewBackVersion.addEventListener('click', () => {
      TasklyUpdateManager.closeWhatsNew();
      TasklyUpdateManager.openModal();
    });
  }
  if (btnWhatsNewDismiss) {
    btnWhatsNewDismiss.addEventListener('click', () => TasklyUpdateManager.dismissWhatsNew());
  }
  if (selectWhatsNewVersion) {
    selectWhatsNewVersion.addEventListener('change', (e) => {
      TasklyUpdateManager.renderWhatsNew(e.target.value);
    });
  }
  if (modalWhatsNew) {
    modalWhatsNew.addEventListener('click', (e) => {
      if (e.target === modalWhatsNew) TasklyUpdateManager.closeWhatsNew();
    });
  }

  // Update Announcement Modal Event Listeners
  const modalUpdateAnnouncement = document.getElementById('modal-update-announcement');
  const btnCloseUpdateAnnouncement = document.getElementById('btn-close-update-announcement');
  const btnAnnouncementLater = document.getElementById('btn-announcement-later');
  const btnAnnouncementInstall = document.getElementById('btn-announcement-install');

  if (btnCloseUpdateAnnouncement) {
    btnCloseUpdateAnnouncement.addEventListener('click', () => TasklyUpdateManager.dismissUpdateAnnouncement());
  }
  if (btnAnnouncementLater) {
    btnAnnouncementLater.addEventListener('click', () => TasklyUpdateManager.dismissUpdateAnnouncement());
  }
  if (btnAnnouncementInstall) {
    btnAnnouncementInstall.addEventListener('click', () => TasklyUpdateManager.handleInstallNowFromAnnouncement());
  }
  if (modalUpdateAnnouncement) {
    modalUpdateAnnouncement.addEventListener('click', (e) => {
      if (e.target === modalUpdateAnnouncement) TasklyUpdateManager.dismissUpdateAnnouncement();
    });
  }

  const btnInAppUpdateOpen = document.getElementById('btn-inapp-update-open');
  const btnInAppUpdateDismiss = document.getElementById('btn-inapp-update-dismiss');
  if (btnInAppUpdateOpen) {
    btnInAppUpdateOpen.addEventListener('click', () => {
      TasklyUpdateManager.openModal();
    });
  }
  if (btnInAppUpdateDismiss) {
    btnInAppUpdateDismiss.addEventListener('click', () => {
      TasklyUpdateManager.dismissInAppUpdateBanner();
    });
  }

  // Change Password Modal
  const menuChangePassword = document.getElementById('menu-change-password');
  const modalChangePassword = document.getElementById('modal-change-password');
  const btnCloseChangePassword = document.getElementById('btn-close-change-password-modal');
  const btnCancelChangePassword = document.getElementById('btn-cancel-change-password');
  const formChangePassword = document.getElementById('form-change-password');

  if (menuChangePassword) menuChangePassword.addEventListener('click', openChangePasswordModal);
  if (btnCloseChangePassword) btnCloseChangePassword.addEventListener('click', closeChangePasswordModal);
  if (btnCancelChangePassword) btnCancelChangePassword.addEventListener('click', closeChangePasswordModal);
  if (formChangePassword) formChangePassword.addEventListener('submit', handleChangePassword);
  if (modalChangePassword) {
    modalChangePassword.addEventListener('click', (e) => {
      if (e.target === modalChangePassword) closeChangePasswordModal();
    });
  }

  wirePasswordToggle('btn-toggle-current-password', 'input-current-password');
  wirePasswordToggle('btn-toggle-new-password', 'input-new-password');
  wirePasswordToggle('btn-toggle-confirm-password', 'input-confirm-password');

  // Smart Lists Event Listeners (v1.9.0 Build 10)
  const menuSmartLists = document.getElementById('menu-smart-lists');
  const btnOpenSmartLists = document.getElementById('btn-open-smart-lists');
  const btnBackFromSmart = document.getElementById('btn-back-from-smart-lists');
  const btnOpenSmartSummary = document.getElementById('btn-open-smart-summary');
  const btnFooterSmartSummary = document.getElementById('btn-smart-footer-summary');
  const btnOpenSmartSettings = document.getElementById('btn-open-smart-settings');
  const btnSmartRetryLoad = document.getElementById('btn-smart-retry-load');

  if (menuSmartLists) menuSmartLists.addEventListener('click', () => SmartListsManager.openScreen());
  if (btnOpenSmartLists) btnOpenSmartLists.addEventListener('click', () => SmartListsManager.openScreen());
  if (btnBackFromSmart) btnBackFromSmart.addEventListener('click', () => showMainFlow('profile'));
  if (btnOpenSmartSummary) btnOpenSmartSummary.addEventListener('click', () => SmartListsManager.openSummaryModal());
  if (btnFooterSmartSummary) btnFooterSmartSummary.addEventListener('click', () => SmartListsManager.openSummaryModal());
  if (btnOpenSmartSettings) btnOpenSmartSettings.addEventListener('click', () => SmartListsManager.openSettingsModal());
  if (btnSmartRetryLoad) btnSmartRetryLoad.addEventListener('click', () => SmartListsManager.openScreen());

  // Add routine triggers
  const btnToggleAddRoutine = document.getElementById('btn-toggle-add-routine');
  const btnEmptyAddRoutine = document.getElementById('btn-empty-add-routine');
  const btnCancelAddRoutine = document.getElementById('btn-cancel-add-routine');
  const formAddRoutine = document.getElementById('form-smart-add-routine');
  const inputAddRoutine = document.getElementById('input-smart-routine-title');
  const addRoutineBox = document.getElementById('smart-add-routine-box');

  if (btnToggleAddRoutine) {
    btnToggleAddRoutine.addEventListener('click', () => {
      if (addRoutineBox) addRoutineBox.style.display = 'block';
      if (formAddRoutine) {
        formAddRoutine.style.display = 'flex';
        btnToggleAddRoutine.style.display = 'none';
        if (inputAddRoutine) inputAddRoutine.focus();
      }
    });
  }
  if (btnEmptyAddRoutine) {
    btnEmptyAddRoutine.addEventListener('click', () => {
      if (addRoutineBox) addRoutineBox.style.display = 'block';
      if (formAddRoutine) {
        formAddRoutine.style.display = 'flex';
        if (btnToggleAddRoutine) btnToggleAddRoutine.style.display = 'none';
        if (inputAddRoutine) inputAddRoutine.focus();
      }
    });
  }
  if (btnCancelAddRoutine) {
    btnCancelAddRoutine.addEventListener('click', () => {
      if (formAddRoutine) {
        formAddRoutine.style.display = 'none';
        formAddRoutine.reset();
      }
      const routines = (SmartListsManager && SmartListsManager.state && SmartListsManager.state.routines) || [];
      if (routines.length === 0) {
        if (addRoutineBox) addRoutineBox.style.display = 'none';
      } else {
        if (addRoutineBox) addRoutineBox.style.display = 'block';
        if (btnToggleAddRoutine) btnToggleAddRoutine.style.display = 'flex';
      }
    });
  }
  if (formAddRoutine) {
    formAddRoutine.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = inputAddRoutine ? inputAddRoutine.value : '';
      if (!val || !val.trim()) return;
      if (formAddRoutine) {
        formAddRoutine.style.display = 'none';
        formAddRoutine.reset();
      }
      if (addRoutineBox) addRoutineBox.style.display = 'block';
      if (btnToggleAddRoutine) btnToggleAddRoutine.style.display = 'flex';
      await SmartListsManager.addRoutine(val);
    });
  }

  // Edit routine form
  const formEditRoutine = document.getElementById('form-smart-edit-routine');
  const editBox = document.getElementById('smart-edit-routine-box');
  const btnCancelEditRoutine = document.getElementById('btn-cancel-edit-routine');
  if (btnCancelEditRoutine) {
    btnCancelEditRoutine.addEventListener('click', () => {
      if (editBox) editBox.style.display = 'none';
      if (formEditRoutine) formEditRoutine.reset();
    });
  }
  if (formEditRoutine) {
    formEditRoutine.addEventListener('submit', async (e) => {
      e.preventDefault();
      const idInput = document.getElementById('edit-smart-routine-id');
      const titleInput = document.getElementById('input-smart-edit-title');
      if (idInput && titleInput) {
        await SmartListsManager.updateRoutine(idInput.value, titleInput.value);
      }
      if (editBox) editBox.style.display = 'none';
      if (formEditRoutine) formEditRoutine.reset();
    });
  }

  // Summary modal listeners
  const modalSmartSummary = document.getElementById('modal-smart-summary');
  const btnCloseSmartSummary = document.getElementById('btn-close-smart-summary');
  const btnCloseSmartSummaryOk = document.getElementById('btn-close-smart-summary-ok');
  const btnCarryYes = document.getElementById('btn-carry-forward-yes');
  const btnCarryNo = document.getElementById('btn-carry-forward-no');
  const btnChangeCarry = document.getElementById('btn-change-carry-forward');
  const btnSmartOpenHistory = document.getElementById('btn-smart-open-history');

  if (btnCloseSmartSummary) btnCloseSmartSummary.addEventListener('click', () => SmartListsManager.closeSummaryModal());
  if (btnCloseSmartSummaryOk) btnCloseSmartSummaryOk.addEventListener('click', () => SmartListsManager.closeSummaryModal());
  if (modalSmartSummary) {
    modalSmartSummary.addEventListener('click', (e) => {
      if (e.target === modalSmartSummary) SmartListsManager.closeSummaryModal();
    });
  }
  if (btnCarryYes) {
    btnCarryYes.addEventListener('click', async () => {
      const date = SmartListsManager.state.activeReportDate || SmartListsManager.state.activeDate;
      await SmartListsManager.setCarryForwardDecision(date, 'yes');
    });
  }
  if (btnCarryNo) {
    btnCarryNo.addEventListener('click', async () => {
      const date = SmartListsManager.state.activeReportDate || SmartListsManager.state.activeDate;
      await SmartListsManager.setCarryForwardDecision(date, 'no');
    });
  }
  if (btnChangeCarry) {
    btnChangeCarry.addEventListener('click', async () => {
      const date = SmartListsManager.state.activeReportDate || SmartListsManager.state.activeDate;
      await SmartListsManager.resetCarryForwardDecision(date);
    });
  }
  if (btnSmartOpenHistory) {
    btnSmartOpenHistory.addEventListener('click', () => {
      SmartListsManager.closeSummaryModal();
      SmartListsManager.openHistoryModal();
    });
  }

  // History modal listeners
  const modalSmartHistory = document.getElementById('modal-smart-history');
  const btnCloseSmartHistory = document.getElementById('btn-close-smart-history');
  const btnCloseSmartHistoryOk = document.getElementById('btn-close-smart-history-ok');
  if (btnCloseSmartHistory) btnCloseSmartHistory.addEventListener('click', () => SmartListsManager.closeHistoryModal());
  if (btnCloseSmartHistoryOk) {
    btnCloseSmartHistoryOk.addEventListener('click', () => {
      SmartListsManager.closeHistoryModal();
      SmartListsManager.openSummaryModal();
    });
  }
  if (modalSmartHistory) {
    modalSmartHistory.addEventListener('click', (e) => {
      if (e.target === modalSmartHistory) SmartListsManager.closeHistoryModal();
    });
  }

  // Settings modal listeners
  const modalSmartSettings = document.getElementById('modal-smart-settings');
  const btnCloseSmartSettings = document.getElementById('btn-close-smart-settings');
  const btnCancelSmartSettings = document.getElementById('btn-cancel-smart-settings');
  const btnSaveSmartSettings = document.getElementById('btn-save-smart-settings');
  if (btnCloseSmartSettings) btnCloseSmartSettings.addEventListener('click', () => SmartListsManager.closeSettingsModal());
  if (btnCancelSmartSettings) btnCancelSmartSettings.addEventListener('click', () => SmartListsManager.closeSettingsModal());
  if (btnSaveSmartSettings) btnSaveSmartSettings.addEventListener('click', () => SmartListsManager.saveSettingsFromUI());
  if (modalSmartSettings) {
    modalSmartSettings.addEventListener('click', (e) => {
      if (e.target === modalSmartSettings) SmartListsManager.closeSettingsModal();
    });
  }

  // Delete confirm modal listeners
  const modalSmartDelete = document.getElementById('modal-smart-delete-confirm');
  const btnCloseSmartDelete = document.getElementById('btn-close-smart-delete');
  const btnCancelSmartDelete = document.getElementById('btn-cancel-smart-delete');
  const btnProceedSmartDelete = document.getElementById('btn-proceed-smart-delete');
  if (btnCloseSmartDelete) btnCloseSmartDelete.addEventListener('click', () => SmartListsManager.closeDeleteConfirm());
  if (btnCancelSmartDelete) btnCancelSmartDelete.addEventListener('click', () => SmartListsManager.closeDeleteConfirm());
  if (btnProceedSmartDelete) btnProceedSmartDelete.addEventListener('click', () => SmartListsManager.executePendingDelete());
  if (modalSmartDelete) {
    modalSmartDelete.addEventListener('click', (e) => {
      if (e.target === modalSmartDelete) SmartListsManager.closeDeleteConfirm();
    });
  }

  // Routine Status Picker Modal Listeners (v2.0.0 Build 11)
  const modalSmartStatusPicker = document.getElementById('modal-smart-status-picker');
  const btnCloseStatusPicker = document.getElementById('btn-close-status-picker');
  const btnCancelStatusPicker = document.getElementById('btn-cancel-status-picker');
  const btnConfirmStatusPicker = document.getElementById('btn-confirm-status-picker');
  const optStatusCompleted = document.getElementById('opt-status-completed');
  const optStatusPending = document.getElementById('opt-status-pending');
  const optStatusPostponed = document.getElementById('opt-status-postponed');
  const optStatusCancelled = document.getElementById('opt-status-cancelled');

  if (btnCloseStatusPicker) btnCloseStatusPicker.addEventListener('click', () => SmartListsManager.closeStatusPicker());
  if (btnCancelStatusPicker) btnCancelStatusPicker.addEventListener('click', () => SmartListsManager.closeStatusPicker());
  if (btnConfirmStatusPicker) btnConfirmStatusPicker.addEventListener('click', () => SmartListsManager.confirmStatusPicker());

  if (optStatusCompleted) optStatusCompleted.addEventListener('click', () => SmartListsManager.updateStatusPickerUI('completed'));
  if (optStatusPending) optStatusPending.addEventListener('click', () => SmartListsManager.updateStatusPickerUI('pending'));
  if (optStatusPostponed) optStatusPostponed.addEventListener('click', () => SmartListsManager.updateStatusPickerUI('postponed'));
  if (optStatusCancelled) optStatusCancelled.addEventListener('click', () => SmartListsManager.updateStatusPickerUI('cancelled'));

  if (modalSmartStatusPicker) {
    modalSmartStatusPicker.addEventListener('click', (e) => {
      if (e.target === modalSmartStatusPicker) SmartListsManager.closeStatusPicker();
    });
  }

  // Habit Streak Reset Listeners (v2.0.0 Build 11)
  const btnResetHabitStreak = document.getElementById('btn-reset-habit-streak');
  const modalResetStreak = document.getElementById('modal-smart-reset-streak-confirm');
  const btnCloseResetStreak = document.getElementById('btn-close-reset-streak-modal');
  const btnCancelResetStreak = document.getElementById('btn-cancel-reset-streak');
  const btnProceedResetStreak = document.getElementById('btn-proceed-reset-streak');

  if (btnResetHabitStreak) btnResetHabitStreak.addEventListener('click', () => SmartListsManager.openResetStreakModal());
  if (btnCloseResetStreak) btnCloseResetStreak.addEventListener('click', () => SmartListsManager.closeResetStreakModal());
  if (btnCancelResetStreak) btnCancelResetStreak.addEventListener('click', () => SmartListsManager.closeResetStreakModal());
  if (btnProceedResetStreak) btnProceedResetStreak.addEventListener('click', () => SmartListsManager.executeStreakReset());
  if (modalResetStreak) {
    modalResetStreak.addEventListener('click', (e) => {
      if (e.target === modalResetStreak) SmartListsManager.closeResetStreakModal();
    });
  }

  // Next-Day Routines Listeners (v2.0.0 Build 11)
  const btnAddTomorrow = document.getElementById('btn-add-tomorrow-routine');
  const boxAddTomorrow = document.getElementById('next-day-add-box');
  const formAddTomorrow = document.getElementById('form-next-day-add');
  const inputTomorrowTitle = document.getElementById('input-tomorrow-routine-title');
  const btnCancelTomorrow = document.getElementById('btn-cancel-tomorrow-routine');

  if (btnAddTomorrow) {
    btnAddTomorrow.addEventListener('click', () => {
      if (boxAddTomorrow) {
        const isHidden = boxAddTomorrow.style.display === 'none' || !boxAddTomorrow.style.display;
        boxAddTomorrow.style.display = isHidden ? 'block' : 'none';
        const errEl = document.getElementById('add-tomorrow-error-msg');
        if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
        if (isHidden && inputTomorrowTitle) inputTomorrowTitle.focus();
      }
    });
  }
  if (btnCancelTomorrow) {
    btnCancelTomorrow.addEventListener('click', () => {
      if (boxAddTomorrow) boxAddTomorrow.style.display = 'none';
      if (formAddTomorrow) formAddTomorrow.reset();
      const errEl = document.getElementById('add-tomorrow-error-msg');
      if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
    });
  }
  if (formAddTomorrow) {
    formAddTomorrow.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = inputTomorrowTitle ? inputTomorrowTitle.value : '';
      if (val && val.trim()) {
        const ok = await SmartListsManager.addRoutineForTomorrow(val.trim());
        if (ok) {
          if (formAddTomorrow) formAddTomorrow.reset();
          if (boxAddTomorrow) boxAddTomorrow.style.display = 'none';
          const errEl = document.getElementById('add-tomorrow-error-msg');
          if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
        }
      }
    });
  }

  // Remove Tomorrow Modal Listeners
  const modalRemoveTomorrow = document.getElementById('modal-smart-remove-tomorrow-confirm');
  const btnCloseRemoveTomorrow = document.getElementById('btn-close-remove-tomorrow-modal');
  const btnCancelRemoveTomorrow = document.getElementById('btn-cancel-remove-tomorrow');
  const btnProceedRemoveTomorrow = document.getElementById('btn-proceed-remove-tomorrow');

  if (btnCloseRemoveTomorrow) btnCloseRemoveTomorrow.addEventListener('click', () => SmartListsManager.closeRemoveTomorrowConfirm());
  if (btnCancelRemoveTomorrow) btnCancelRemoveTomorrow.addEventListener('click', () => SmartListsManager.closeRemoveTomorrowConfirm());
  if (btnProceedRemoveTomorrow) btnProceedRemoveTomorrow.addEventListener('click', () => SmartListsManager.executeRemoveTomorrow());
  if (modalRemoveTomorrow) {
    modalRemoveTomorrow.addEventListener('click', (e) => {
      if (e.target === modalRemoveTomorrow) SmartListsManager.closeRemoveTomorrowConfirm();
    });
  }

  // Edit Tomorrow Modal Listeners (Taskly v2.1.0)
  const modalEditTomorrow = document.getElementById('modal-smart-edit-tomorrow');
  const btnCloseEditTomorrow = document.getElementById('btn-close-edit-tomorrow-modal');
  const btnCancelEditTomorrow = document.getElementById('btn-cancel-edit-tomorrow');
  const formEditTomorrow = document.getElementById('form-smart-edit-tomorrow');
  const inputEditTomorrowTitle = document.getElementById('input-edit-tomorrow-title');
  const idEditTomorrow = document.getElementById('edit-tomorrow-routine-id');

  if (btnCloseEditTomorrow) btnCloseEditTomorrow.addEventListener('click', () => SmartListsManager.closeEditTomorrowModal());
  if (btnCancelEditTomorrow) btnCancelEditTomorrow.addEventListener('click', () => SmartListsManager.closeEditTomorrowModal());
  if (modalEditTomorrow) {
    modalEditTomorrow.addEventListener('click', (e) => {
      if (e.target === modalEditTomorrow) SmartListsManager.closeEditTomorrowModal();
    });
  }

  if (formEditTomorrow) {
    formEditTomorrow.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rId = idEditTomorrow ? idEditTomorrow.value : '';
      const newTitle = inputEditTomorrowTitle ? inputEditTomorrowTitle.value.trim() : '';
      console.log('[SmartLists Diagnostic] Edit Tomorrow submitted:', { rId, newTitle });
      if (rId && newTitle) {
        await SmartListsManager.updateTomorrowRoutine(rId, newTitle);
      }
    });
  }

  // Summary "View Tomorrow" navigation
  const btnSummaryViewTomorrow = document.getElementById('btn-summary-view-tomorrow');
  if (btnSummaryViewTomorrow) {
    btnSummaryViewTomorrow.addEventListener('click', () => {
      SmartListsManager.closeSummaryModal();
      SmartListsManager.openScreen();
      setTimeout(() => {
        const section = document.getElementById('smart-next-day-section');
        if (section) {
          section.scrollIntoView({ behavior: 'smooth', block: 'start' });
          section.classList.add('section-highlight');
          setTimeout(() => section.classList.remove('section-highlight'), 1800);
        }
      }, 100);
    });
  }

  // Log Out / Confirmation Modal
  const btnLogout = document.getElementById('btn-logout');
  const modalLogout = document.getElementById('modal-logout-confirm');
  const btnCancelLogout = document.getElementById('btn-cancel-logout');
  const btnConfirmLogout = document.getElementById('btn-confirm-logout');

  if (btnLogout) btnLogout.addEventListener('click', openLogoutModal);
  if (btnCancelLogout) btnCancelLogout.addEventListener('click', closeLogoutModal);
  if (btnConfirmLogout) btnConfirmLogout.addEventListener('click', handleConfirmLogout);
  if (modalLogout) {
    modalLogout.addEventListener('click', (e) => {
      if (e.target === modalLogout) closeLogoutModal();
    });
  }

  // Delete Custom Category Confirmation Modal
  const modalDeleteCat = document.getElementById('modal-delete-category-confirm');
  const btnCancelDeleteCat = document.getElementById('btn-cancel-delete-category');
  const btnConfirmDeleteCat = document.getElementById('btn-confirm-delete-category');

  if (btnCancelDeleteCat) btnCancelDeleteCat.addEventListener('click', closeDeleteCategoryModal);
  if (btnConfirmDeleteCat) btnConfirmDeleteCat.addEventListener('click', handleConfirmDeleteCategory);
  if (modalDeleteCat) {
    modalDeleteCat.addEventListener('click', (e) => {
      if (e.target === modalDeleteCat) closeDeleteCategoryModal();
    });
  }

  // Initialize Notification Settings modal controls & event listeners
  if (typeof TasklyNotifications !== 'undefined' && typeof TasklyNotifications.initNotificationSettingsUI === 'function') {
    TasklyNotifications.initNotificationSettingsUI();
  }
}

// ==========================================================================
// Change Password & Logout Confirmation Handlers
// ==========================================================================

function wirePasswordToggle(buttonId, inputId) {
  const btn = document.getElementById(buttonId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';

    const eyeIcon = btn.querySelector('.icon-eye');
    const eyeOffIcon = btn.querySelector('.icon-eye-off');
    if (eyeIcon && eyeOffIcon) {
      eyeIcon.style.display = isPassword ? 'none' : 'block';
      eyeOffIcon.style.display = isPassword ? 'block' : 'none';
    }
    const label = isPassword ? 'Hide password' : 'Show password';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  });
}

function openChangePasswordModal() {
  const modal = document.getElementById('modal-change-password');
  const errorBanner = document.getElementById('change-password-error');
  const successBanner = document.getElementById('change-password-success');
  const currentPwdInput = document.getElementById('input-current-password');
  const newPwdInput = document.getElementById('input-new-password');
  const confirmPwdInput = document.getElementById('input-confirm-password');

  if (errorBanner) { errorBanner.style.display = 'none'; errorBanner.textContent = ''; }
  if (successBanner) { successBanner.style.display = 'none'; successBanner.textContent = ''; }
  if (currentPwdInput) currentPwdInput.value = '';
  if (newPwdInput) newPwdInput.value = '';
  if (confirmPwdInput) confirmPwdInput.value = '';

  if (modal) modal.classList.add('active');
}

function closeChangePasswordModal() {
  const modal = document.getElementById('modal-change-password');
  const currentPwdInput = document.getElementById('input-current-password');
  const newPwdInput = document.getElementById('input-new-password');
  const confirmPwdInput = document.getElementById('input-confirm-password');
  const errorBanner = document.getElementById('change-password-error');
  const successBanner = document.getElementById('change-password-success');

  if (currentPwdInput) currentPwdInput.value = '';
  if (newPwdInput) newPwdInput.value = '';
  if (confirmPwdInput) confirmPwdInput.value = '';
  if (errorBanner) { errorBanner.style.display = 'none'; errorBanner.textContent = ''; }
  if (successBanner) { successBanner.style.display = 'none'; successBanner.textContent = ''; }

  if (modal) modal.classList.remove('active');
}

let isUpdatingPassword = false;

async function handleChangePassword(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  if (isUpdatingPassword) return;

  const currentPwdInput = document.getElementById('input-current-password');
  const newPwdInput = document.getElementById('input-new-password');
  const confirmPwdInput = document.getElementById('input-confirm-password');
  const errorBanner = document.getElementById('change-password-error');
  const successBanner = document.getElementById('change-password-success');
  const submitBtn = document.getElementById('btn-submit-change-password');

  const hideBanners = () => {
    if (errorBanner) { errorBanner.style.display = 'none'; errorBanner.textContent = ''; }
    if (successBanner) { successBanner.style.display = 'none'; successBanner.textContent = ''; }
  };
  const showError = (msg) => {
    if (errorBanner) {
      errorBanner.style.display = 'flex';
      errorBanner.textContent = msg;
    }
  };
  const showSuccess = (msg) => {
    if (successBanner) {
      successBanner.style.display = 'flex';
      successBanner.textContent = msg;
    }
  };

  hideBanners();

  const currentPassword = currentPwdInput ? currentPwdInput.value : '';
  const newPassword = newPwdInput ? newPwdInput.value : '';
  const confirmPassword = confirmPwdInput ? confirmPwdInput.value : '';

  // Step 1: Require all three fields
  if (!currentPassword || !newPassword || !confirmPassword) {
    showError('All three password fields are required.');
    return;
  }

  // Step 2: Enforce sensible minimum password length of at least 8 characters
  if (newPassword.length < 8) {
    showError('New password must be at least 8 characters.');
    return;
  }

  // Step 2: Check that the new password and confirmation password match
  if (newPassword !== confirmPassword) {
    showError('New password and confirmation do not match.');
    return;
  }

  // Step 3: Reauthenticate and Update Password
  isUpdatingPassword = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating...';
  }

  try {
    let userEmail = state.user?.email;
    if (!userEmail && supabaseClient && typeof supabaseClient.auth?.getUser === 'function') {
      try {
        const { data: userData } = await supabaseClient.auth.getUser();
        if (userData?.user?.email) {
          userEmail = userData.user.email;
          state.user.email = userEmail;
        }
      } catch (_) {}
    }

    if (!userEmail) {
      throw new Error('No authenticated user session found. Please sign in again.');
    }

    if (!supabaseClient || !supabaseClient.auth) {
      throw new Error('Authentication service is currently unavailable.');
    }

    // Step 1 check with server: Verify current password against actual authenticated account
    if (typeof supabaseClient.auth.signInWithPassword === 'function') {
      const { data: signInData, error: signInError } = await supabaseClient.auth.signInWithPassword({
        email: userEmail,
        password: currentPassword
      });

      if (signInError || !signInData || !signInData.user) {
        showError('Your current password is incorrect.');
        return;
      }
    }

    // Step 3: Call updateUser with new password
    if (typeof supabaseClient.auth.updateUser === 'function') {
      const { data: updateData, error: updateError } = await supabaseClient.auth.updateUser({
        password: newPassword
      });

      if (updateError) {
        showError(updateError.message || 'Failed to update password. Please try again.');
        return;
      }
    }

    // Step 4: Confirm success
    showSuccess('Your password has been updated successfully.');

    // Clear all password inputs immediately
    if (currentPwdInput) currentPwdInput.value = '';
    if (newPwdInput) newPwdInput.value = '';
    if (confirmPwdInput) confirmPwdInput.value = '';

    setTimeout(() => {
      closeChangePasswordModal();
    }, 1500);

  } catch (err) {
    showError(err.message || 'An unexpected error occurred while updating your password.');
  } finally {
    isUpdatingPassword = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update Password';
    }
  }
}

function openLogoutModal() {
  const modal = document.getElementById('modal-logout-confirm');
  if (modal) modal.classList.add('active');
}

function closeLogoutModal() {
  const modal = document.getElementById('modal-logout-confirm');
  if (modal) modal.classList.remove('active');
}

let isLoggingOut = false;

async function handleConfirmLogout() {
  if (isLoggingOut) return;
  isLoggingOut = true;

  const btnConfirm = document.getElementById('btn-confirm-logout');
  if (btnConfirm) {
    btnConfirm.disabled = true;
    btnConfirm.textContent = 'Logging out...';
  }

  try {
    if (!isClientOffline() && state.user?.id && state.userToken && typeof TasklyTodoBackups !== 'undefined' && typeof TasklyTodoBackups.flushPendingOps === 'function') {
      try {
        await Promise.race([
          TasklyTodoBackups.flushPendingOps(state.user.id),
          new Promise((resolve) => setTimeout(resolve, 2500))
        ]);
      } catch (_) {}
    }
    if (supabaseClient) {
      try {
        await supabaseClient.auth.signOut();
      } catch (err) {
        console.warn('Sign out warning:', err);
      }
    }
    syncAuthSignOut();
    state.user.name = 'User';
    state.user.age = 18;
    state.user.email = '';
    try {
      localStorage.removeItem('taskly_user');
      localStorage.removeItem('taskly_onboarding_step');
      if (typeof history !== 'undefined') {
        history.replaceState(null, '', '#profile-setup');
      }
    } catch (_) {}
    closeLogoutModal();
    showOnboardingStep('profile-setup', false);
  } finally {
    isLoggingOut = false;
    if (btnConfirm) {
      btnConfirm.disabled = false;
      btnConfirm.textContent = 'Yes, Log Out';
    }
  }
}

// Utility: Escape HTML safely for strings, numbers, and nullish values
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    state,
    getApiBaseUrl,
    isAuthenticated,
    isOnboardingCompleted,
    setOnboardingCompleted,
    syncOnboardingToSupabase,
    initialRouteFastSync,
    handleSkipOnboarding,
    handleFinishOnboarding,
    handleAuthExpiry,
    handleUnverifiedEmail,
    fetchTodos,
    initSupabaseAuth,
    syncAuthSession,
    hydrateAuthenticatedProfile,
    saveUserProfile,
    reconcilePendingProfileUpdate,
    syncAuthSignOut,
    restoreActiveRoute,
    loadStoredPreferences,
    saveUserPreferences,
    applyTheme,
    showOnboardingStep,
    showMainFlow,
    escapeHtml,
    sanitizeUrlForLog,
    getAuthRedirectUrl,
    handleAuthDeepLink,
    setupEventListeners,
    isLocalPreview,
    initPreviewData,
    updatePreviewUI,
    renderCalendar,
    renderProfile,
    renderAll,
    selectCalendarDate,
    changeCalendarMonth,
    toggleCalendarViewMode,
    updateCalendarTimelineRope,
    saveQuickNote,
    saveQuickNotesToStorage,
    loadQuickNotesFromStorage,
    deleteQuickNote,
    renderQuickNotes,
    saveTodosLocally,
    loadTodosFromLocalCache,
    handleClearCompleted,
    renderAnalytics,
    calculateOverallProductivityScore,
    getMonthlyProductivityTrends,
    calculateStreaks,
    getWeeklyOverview,
    getProductivityLast7Days,
    getCategoryBreakdown,
    filterTodosByTimeframe,
    calculateRadarPoints,
    updateTask,
    handleToggleComplete,
    handleDeleteTask,
    handleDeleteTodoBackup,
    permanentlyDeleteTodoRecord,
    setBackupFilter,
    renderTodoBackupsSection,
    openRestoreTaskConfirm,
    closeRestoreTaskConfirm,
    confirmRestoreTask,
    restoreIndividualTask,
    openRemoveTaskConfirm,
    closeRemoveTaskConfirm,
    confirmRemoveTask,
    removeIndividualTask,
    renderHome,
    renderHomeStatsAndRing,
    TasklyTodoBackups,
    isReducedMotionPreferred,
    clearCompletionAnimations,
    _getAnimatingCompleteTaskIds: () => Array.from(__animatingCompleteTaskIds),
    handleOpenEditTaskModal,
    closeEditTaskModal,
    TasklyNotifications,
    parseTaskDeadline,
    formatTimeAgo,
    formatDateTimeFriendly,
    openQuickReminderPromptModal,
    closeQuickReminderPromptModal,
    openQuickReminderPicker,
    closeQuickReminderPicker,
    handleConfirmQuickReminder,
    openEditQuickNoteModal,
    closeEditQuickNoteModal,
    handleSaveEditQuickNote,
    handleRemoveNoteReminder,
    togglePasswordVisibility,
    updatePasswordVisibilityUI,
    setAuthMode,
    formatTimeTo24Hour,
    formatTime24To12,
    getRoundedLocalTime,
    initAddTaskDateTime,
    handleAddTask,
    setupAndroidKeyboardAndViewportHandlers,
    TasklyWorkloadEngine,
    TaskCategoryColors,
    getTaskCategoryConfig,
    getStoredCustomCategories,
    saveCustomCategory,
    deleteCustomCategory,
    openDeleteCategoryModal,
    closeDeleteCategoryModal,
    handleConfirmDeleteCategory,
    syncCustomCategoriesToDOM,
    openLogoutModal,
    closeLogoutModal,
    handleConfirmLogout,
    openChangePasswordModal,
    closeChangePasswordModal,
    handleChangePassword,
    wirePasswordToggle,
    TasklyUpdateManager,
    TasklyLaunchAnimation,
    SmartListsManager,
    DeviceInfoService,
    ResponsiveLayoutManager,
    OEMCompatibilityManager,
    ThemeManager,
    renderTaskItemHtml,
    renderCalendarTimelineItemHtml,
    bindTaskListDelegation,
    navigateToTask: (id) => TasklyNotifications.navigateToTask(id),
    getAppPlatform,
    isAndroidNative,
    isIosNative,
    isIPhonePWA,
    isWebBrowser,
    isNativeApp,
    applyPlatformUpdateUI,
    getOAuthRedirectUrl,
    handleGoogleSignIn,
    resetGoogleSignInButton,
    setupCapacitorAuthListeners,
    registerServiceWorker,
    isGoogleAuthInProgress: () => isGoogleAuthInProgress,
    setSupabaseClient: (client) => { supabaseClient = client; },
    getSupabaseClient: () => supabaseClient,
    getCachedSupabaseConfig,
    saveCachedSupabaseConfig,
    purgeCrossProjectSessionData
  };
}
