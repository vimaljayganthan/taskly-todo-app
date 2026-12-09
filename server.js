const fs = require('fs');
const path = require('path');
const { bootstrapEnvironment, isStagingMode } = require('./services/envConfig');

// Bootstrap environment strictly (staging mode loads .env.staging only and fails closed)
bootstrapEnvironment({ rootDir: __dirname });

const express = require('express');
const crypto = require('crypto');
const { initializeStorage, getStorage, getScopedStorage } = require('./storage/taskStore');
const SmartListStore = require('./storage/smartListStore');
const { getScopedSmartListStore } = SmartListStore;
const HabitStreakService = require('./services/habitStreakService');
const DailyReportScheduler = require('./services/dailyReportScheduler');
const VersionService = require('./services/versionService');

const app = express();
const PORT = process.env.PORT || 3000;

// Security: Disable Express fingerprinting
app.disable('x-powered-by');

// Security: HTTP Response Headers Middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Approved Production Website Hostnames (Primary Free Domain + Legacy Canonical Origin)
const OFFICIAL_WEB_HOST = 'tasklyplanner.vercel.app';
const LEGACY_PRODUCTION_HOST = 'taskly-todo-app-4z1c.vercel.app';
const APPROVED_PRODUCTION_HOSTS = new Set([
  LEGACY_PRODUCTION_HOST,
  OFFICIAL_WEB_HOST
]);

/**
 * Validates and extracts an explicitly approved production hostname from an HTTP request.
 * Never trusts arbitrary, spoofed, multi-value, or non-standard-port Host headers.
 */
function getApprovedRequestHost(req) {
  if (!req || !req.headers && !req.hostname) return null;
  const rawHost = String((req.headers && req.headers.host) || req.hostname || '').trim().toLowerCase();
  if (!rawHost || /[\s/@?#,\\]/.test(rawHost)) return null;
  const parts = rawHost.split(':');
  if (parts.length > 2) return null;
  const hostWithoutPort = parts[0];
  const portPart = parts[1] || '';
  if (portPart && portPart !== '443') return null;
  return APPROVED_PRODUCTION_HOSTS.has(hostWithoutPort) ? hostWithoutPort : null;
}

// Explicit CORS Origin Allowlist (Capacitor mobile apps, production domains, and local dev)
function isAllowedCorsOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

  // Capacitor & approved production origins
  if (
    trimmed === 'capacitor://localhost' ||
    trimmed === 'ionic://localhost' ||
    trimmed === 'https://localhost' ||
    trimmed === 'http://localhost' ||
    trimmed === 'https://taskly-todo-app-4z1c.vercel.app' ||
    trimmed === 'https://tasklyplanner.vercel.app'
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    // Reject malformed origin components (embedded credentials, subpaths, query strings, or fragments)
    if (parsed.username || parsed.password || (parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
      return false;
    }

    const canonical = typeof getCanonicalAppUrl === 'function' ? getCanonicalAppUrl() : null;
    if (canonical && parsed.origin === new URL(canonical).origin) {
      if (isProd && (parsed.protocol !== 'https:' || parsed.port !== '')) {
        return false;
      }
      return true;
    }

    if (process.env.VERCEL_URL) {
      const vercelUrlHost = String(process.env.VERCEL_URL).trim().replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
      if (
        vercelUrlHost &&
        parsed.protocol === 'https:' &&
        parsed.port === '' &&
        parsed.hostname.toLowerCase() === vercelUrlHost &&
        /^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?(?:-vimaljayganthans-projects)?\.vercel\.app$/i.test(vercelUrlHost)
      ) {
        return true;
      }
    }

    // Allow Vercel preview & team deployment aliases strictly for canonical project + team slug
    if (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      /^taskly-todo-app-4z1c(?:-[a-z0-9-]+)?-vimaljayganthans-projects\.vercel\.app$/i.test(parsed.hostname)
    ) {
      return true;
    }

    // Allow localhost / loopback ports in non-production environments
    if (
      !isProd &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

// CORS Middleware (Enables Capacitor mobile apps on iOS & Android to communicate with API safely)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Idempotency-Key');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

// Structured Production Request Logging Middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (req.path !== '/healthz') {
      console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} - ${res.statusCode} (${duration}ms)`);
    }
  });
  next();
});

// Middleware: JSON Body Parser with strict 20kb payload limit and rawBody capture for cryptographic signature verification
app.use(express.json({
  limit: '20kb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString('utf8');
  }
}));

// Static Assets: Enforce immediate revalidation for PWA shell, manifests, and Service Worker
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: process.env.NODE_ENV === 'production' ? '1d' : '0',
  setHeaders: (res, filePath) => {
    const base = path.basename(filePath || '').toLowerCase();
    if (
      base === 'sw.js' ||
      base === 'version-manifest.json' ||
      base === 'preview-manifest.json' ||
      base === 'release-history.json'
    ) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (
      base === 'index.html' ||
      base === 'app.js' ||
      base === 'styles.css' ||
      base === 'manifest.json' ||
      base === 'manifest.webmanifest'
    ) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    }
  }
}));

// Centralized Version Update Manifest Endpoint (no-cache to ensure immediate updates)
app.use('/releases', express.static(path.join(__dirname, 'releases'), {
  maxAge: '0'
}));

// Dedicated Email Confirmation Success Page
app.get(['/auth/confirmed', '/auth/confirmed.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'auth', 'confirmed.html'));
});

const APP_PKG_VERSION = VersionService.getPackageVersion();

function isValidYmdDate(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

// ==========================================================================
// Health Check Endpoints (Required for Google Cloud Run / Load Balancers)
// ==========================================================================
app.get(['/', '/healthz', '/api/health'], (req, res) => {
  res.status(200).json({
    status: 'UP',
    service: 'taskly-backend',
    version: APP_PKG_VERSION,
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    environment: process.env.NODE_ENV || 'development'
  });
});

// ==========================================================================
// Canonical Application URL Discovery (Environment & Approved-Host Aware)
// ==========================================================================
function getCanonicalAppUrl(req = null) {
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const isProduction = process.env.NODE_ENV === 'production' || isVercel;
  const vercelEnv = process.env.VERCEL_ENV; // 'production' | 'preview' | 'development'

  function validateUrl(urlStr, requireHttps = false) {
    if (!urlStr || typeof urlStr !== 'string') return null;
    const trimmed = urlStr.trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
      if (requireHttps) {
        if (parsed.protocol !== 'https:') return null;
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return null;
      }
      return `${parsed.protocol}//${parsed.host}`;
    } catch (_) {
      return null;
    }
  }

  // 1. In Vercel Preview: Deployment-specific VERCEL_URL always wins over a globally configured Production APP_URL
  if (isVercel && vercelEnv === 'preview') {
    if (process.env.VERCEL_URL) {
      const previewUrl = validateUrl(process.env.VERCEL_URL, true);
      if (previewUrl) return previewUrl;
    }
    // If VERCEL_URL is missing, fallback to explicit APP_URL or VERCEL_PROJECT_PRODUCTION_URL
    const rawExplicit = process.env.APP_URL || process.env.SITE_URL;
    if (rawExplicit) {
      const validated = validateUrl(rawExplicit, true);
      if (validated) return validated;
    }
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      const prodUrl = validateUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL, true);
      if (prodUrl) return prodUrl;
    }
    return null;
  }

  // 2. Validate explicitly configured APP_URL or SITE_URL environment variable first so production still fails closed if misconfigured
  const rawExplicit = process.env.APP_URL || process.env.SITE_URL;
  let validatedExplicit = null;
  if (rawExplicit) {
    validatedExplicit = validateUrl(rawExplicit, isProduction);
    if (!validatedExplicit && isProduction) {
      return null;
    }
  }

  // 3. Request-aware canonical URL resolution strictly for approved production hostnames (never trust arbitrary Host headers)
  const approvedRequestHost = getApprovedRequestHost(req);
  if (approvedRequestHost) {
    return `https://${approvedRequestHost}`;
  }

  if (validatedExplicit) {
    return validatedExplicit;
  }

  // 4. Vercel Production environment detection fallback
  if (isVercel) {
    // In Vercel Production: Prioritize VERCEL_PROJECT_PRODUCTION_URL
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      const prodUrl = validateUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL, true);
      if (prodUrl) return prodUrl;
    }
    if (process.env.VERCEL_URL) {
      const vercelUrl = validateUrl(process.env.VERCEL_URL, true);
      if (vercelUrl) return vercelUrl;
    }
  }

  // 5. For deployed production environments, do NOT derive from untrusted Host headers.
  // If no canonical APP_URL is configured in production, fail closed by returning null.
  if (isProduction) {
    return null;
  }

  // 6. For local development, default to local server URL
  const port = process.env.PORT || 3000;
  return `http://localhost:${port}`;
}

app.getCanonicalAppUrl = getCanonicalAppUrl;

// ==========================================================================
// Local UI Preview Gate (Strict Environment Isolation)
// ==========================================================================
function isLocalPreviewAllowed(req) {
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  // Condition 1: NODE_ENV must be exactly 'development' (never in production or Vercel)
  if (process.env.NODE_ENV !== 'development' || isVercel) {
    return false;
  }

  // Condition 2: The application is running on localhost (do not trust spoofable x-forwarded-host)
  const rawHost = (req ? (req.headers.host || req.hostname || '') : '').toLowerCase();
  const hostWithoutPort = rawHost.split(':')[0];
  const isLocalHost = hostWithoutPort === 'localhost' || hostWithoutPort === '127.0.0.1' || hostWithoutPort === '::1';
  if (!isLocalHost) {
    return false;
  }

  // Condition 3: Preview flag must be explicitly enabled
  const previewFlagEnabled = process.env.ENABLE_LOCAL_PREVIEW === 'true' || process.env.ALLOW_LOCAL_PREVIEW === 'true' || process.env.LOCAL_PREVIEW === 'true';
  if (!previewFlagEnabled) {
    return false;
  }

  return true;
}

app.isLocalPreviewAllowed = isLocalPreviewAllowed;

// ==========================================================================
// Public Client Configuration & Centralized Version Discovery (No Secrets Exposed)
// ==========================================================================
app.get('/api/version', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const reqHost = String(req.headers.host || req.hostname || '').split(':')[0].toLowerCase();
  const isVercelPreviewHost = reqHost.endsWith('.vercel.app') && !APPROVED_PRODUCTION_HOSTS.has(reqHost);
  const meta = VersionService.getVersionMetadata({
    vercelEnv: process.env.VERCEL_ENV,
    nodeEnv: process.env.NODE_ENV,
    isPreview: isVercelPreviewHost || process.env.VERCEL_ENV === 'preview',
    appUrl: getCanonicalAppUrl(req)
  });
  res.json(meta);
});

app.get('/api/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const rawUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const rawAnon = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
  res.json({
    supabaseUrl: typeof rawUrl === 'string' ? rawUrl.trim() : '',
    supabaseAnonKey: typeof rawAnon === 'string' ? rawAnon.trim() : '',
    appUrl: getCanonicalAppUrl(req),
    previewModeAllowed: isLocalPreviewAllowed(req)
  });
});

// ==========================================================================
// REST API Routes
// ==========================================================================

// Cached Supabase Auth client keyed by (url, anonKey) to avoid per-request client allocation
let cachedAuthClientKey = null;
let cachedAuthClient = null;
function getSupabaseAuthClient(supabaseUrl, supabaseAnonKey) {
  const cleanUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim() : supabaseUrl;
  const cleanAnonKey = typeof supabaseAnonKey === 'string' ? supabaseAnonKey.trim() : supabaseAnonKey;
  const cacheKey = `${cleanUrl}|${cleanAnonKey}`;
  if (cachedAuthClient && cachedAuthClientKey === cacheKey) {
    return cachedAuthClient;
  }
  const { createClient } = require('@supabase/supabase-js');
  const fetchWithTimeout = (url, opts = {}) => {
    if (!opts.signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
    }
    return fetch(url, opts);
  };
  cachedAuthClient = createClient(cleanUrl, cleanAnonKey, {
    auth: { persistSession: false },
    global: { fetch: fetchWithTimeout }
  });
  cachedAuthClientKey = cacheKey;
  return cachedAuthClient;
}

// Storage Initialization Middleware (Guarantees database adapter is ready in serverless environments like Vercel)
app.use('/api', async (req, res, next) => {
  try {
    await initializeStorage();
    next();
  } catch (err) {
    console.error('[Storage Error in Request]:', err.message);
    const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    res.status(500).json({
      error: isProd ? 'Database connection error' : (err.message || 'Database connection error')
    });
  }
});

// Authentication Middleware: Verifies Bearer JWT for all task endpoints
async function authenticateUser(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Bearer token' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Missing Bearer token' });
  }

  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const isProduction = process.env.NODE_ENV === 'production' || isVercel;
  const isDevelopment = process.env.NODE_ENV === 'development';

  // 1. In production, never accept tokens beginning with mock-user:
  if (isProduction && token.startsWith('mock-user:')) {
    return res.status(401).json({ error: 'Unauthorized: Mock tokens are forbidden in production' });
  }

  // 2. Test mock verifier: ONLY permitted in non-production environments
  if (!isProduction && req.app.locals && req.app.locals.mockAuthVerifier) {
    try {
      const user = await req.app.locals.mockAuthVerifier(token);
      if (!user) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
      }
      req.user = user;
      req.userToken = token;
      return next();
    } catch (err) {
      return res.status(401).json({ error: 'Unauthorized: Mock authentication failed' });
    }
  }

  // 3. Mock-token authentication: ONLY allowed in non-production environments (development & test)
  if (token.startsWith('mock-user:')) {
    if (!isProduction) {
      const parts = token.split(':');
      if (parts.length >= 2 && parts[1]) {
        let parsedEmail = 'dev@taskly.app';
        if (parts[2]) {
          try {
            parsedEmail = decodeURIComponent(parts[2]);
          } catch (_) {
            return res.status(401).json({ error: 'Unauthorized: Malformed mock token email encoding' });
          }
        }
        req.user = {
          id: parts[1],
          email: parsedEmail,
          email_confirmed_at: new Date().toISOString()
        };
        req.userToken = token;
        return next();
      }
    }
    return res.status(401).json({ error: 'Unauthorized: Mock tokens are only allowed in non-production environments' });
  }

  // 4. Supabase JWT Authentication
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY;

  // In production, fail closed if Supabase authentication configuration is missing
  if (isProduction && (!supabaseUrl || !supabaseAnonKey)) {
    console.error('[Auth Security]: Supabase configuration missing in production for authenticated request.');
    return res.status(500).json({ error: 'Server configuration error: Authentication service is unavailable' });
  }

  if (supabaseUrl && supabaseAnonKey) {
    try {
      // Test client injection allowed ONLY in non-production environments
      const authClient = (!isProduction && req.app.locals && req.app.locals.mockAuthClient)
        ? req.app.locals.mockAuthClient
        : getSupabaseAuthClient(supabaseUrl, supabaseAnonKey);

      const { data, error } = await authClient.auth.getUser(token);
      const user = data ? data.user : null;

      if (error || !user) {
        if (error) {
          console.warn('[Auth]: Supabase getUser verification rejected token:', error.message || error);
        }
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
      }

      // Enforce verified email requirement using trusted Supabase Auth user data
      const isEmailVerified = Boolean(
        user.email_confirmed_at ||
        user.confirmed_at ||
        (user.app_metadata && user.app_metadata.provider && user.app_metadata.provider !== 'email')
      );

      if (!isEmailVerified) {
        return res.status(403).json({
          error: 'Forbidden: Email address is not verified. Please verify your email to access tasks.'
        });
      }

      req.user = user;
      req.userToken = token;
      return next();
    } catch (err) {
      console.error('[Auth Error]: Token validation exception:', err.message);
      return res.status(401).json({ error: 'Unauthorized: Token validation failed' });
    }
  }

  // Non-production without Supabase configuration: unverified tokens are rejected
  return res.status(401).json({ error: 'Unauthorized: Invalid authentication token' });
}

app.authenticateUser = authenticateUser;

// Enforce authentication on all /api/todos endpoints
app.use('/api/todos', authenticateUser);

// GET /api/todos - Retrieve todos for authenticated user
app.get('/api/todos', async (req, res, next) => {
  try {
    const storage = getScopedStorage(req);
    const todos = await storage.getAllTasks(req.user.id);
    res.json(todos);
  } catch (err) {
    next(err);
  }
});

// GET /api/todos/tombstones - Retrieve server-side deletion tombstones scoped to authenticated user
app.get('/api/todos/tombstones', async (req, res, next) => {
  try {
    const storage = getScopedStorage(req);
    const tombstones = typeof storage.getTombstones === 'function'
      ? await storage.getTombstones(req.user.id)
      : [];
    res.json({ tombstones });
  } catch (err) {
    next(err);
  }
});

// POST /api/todos - Add a new todo scoped to authenticated user
app.post('/api/todos', async (req, res, next) => {
  try {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { id: clientId, title, dueDate, description, priority, category, time, reminder, completed, completedAt } = body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Title is required' });
    }

    const trimmedTitle = title.trim();
    if (trimmedTitle.length > 150) {
      return res.status(400).json({ error: 'Title must not exceed 150 characters' });
    }

    let parsedDueDate = null;
    if (dueDate && typeof dueDate === 'string' && dueDate.trim()) {
      const trimmedDate = dueDate.trim();
      if (!isValidYmdDate(trimmedDate)) {
        return res.status(400).json({ error: 'Due date must be in YYYY-MM-DD format' });
      }
      parsedDueDate = trimmedDate;
    }

    const validPriorities = ['High', 'Medium', 'Low'];
    const parsedPriority = validPriorities.includes(priority) ? priority : 'Medium';

    let parsedCategory = 'Personal';
    if (typeof category === 'string' && category.trim()) {
      const trimmedCat = category.trim().slice(0, 50);
      const standard = ['project', 'work', 'study', 'personal'];
      const matchedStandard = standard.find(s => s.toLowerCase() === trimmedCat.toLowerCase());
      if (matchedStandard) {
        parsedCategory = matchedStandard.charAt(0).toUpperCase() + matchedStandard.slice(1);
      } else {
        parsedCategory = trimmedCat;
      }
    }

    const validClientId = (typeof clientId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(clientId.trim()))
      ? clientId.trim()
      : crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const isCompleted = Boolean(completed);
    let resolvedCompletedAt = null;
    if (isCompleted) {
      if (typeof completedAt === 'string' && completedAt.trim()) {
        if (isNaN(Date.parse(completedAt.trim()))) {
          return res.status(400).json({ error: 'completedAt must be a valid ISO timestamp' });
        }
        resolvedCompletedAt = new Date(completedAt.trim()).toISOString();
      } else {
        resolvedCompletedAt = nowIso;
      }
    }

    const newTodo = {
      id: validClientId,
      userId: req.user.id,
      user_id: req.user.id,
      title: trimmedTitle,
      dueDate: parsedDueDate,
      time: typeof time === 'string' && time.trim() ? time.trim().slice(0, 20) : null,
      description: typeof description === 'string' ? description.trim().slice(0, 1000) : '',
      priority: parsedPriority,
      category: parsedCategory,
      reminder: Boolean(reminder),
      completed: isCompleted,
      createdAt: nowIso,
      completedAt: resolvedCompletedAt
    };

    const storage = getScopedStorage(req);
    const createdTodo = await storage.createTask(newTodo, req.user.id);

    res.status(201).json(createdTodo || newTodo);
  } catch (err) {
    if (err && err.statusCode === 410) {
      return res.status(410).json({
        error: err.message || 'Task was deleted and cannot be recreated with the same ID',
        code: err.code || 'TODO_DELETED',
        deleted: true
      });
    }
    if (err && (err.statusCode === 409 || err.statusCode === 403 || err.statusCode === 400)) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    next(err);
  }
});

// PATCH /api/todos/:id - Update todo with validation (scoped to authenticated user)
app.patch('/api/todos/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { completed, completedAt, title, dueDate, description, priority, category, time, reminder, inProgress } = body;
    const storage = getScopedStorage(req);

    const nowIso = new Date().toISOString();
    const updateFields = {
      updatedAt: nowIso
    };

    if (typeof completed === 'boolean') {
      updateFields.completed = completed;
      if (completed) {
        if (typeof completedAt === 'string' && completedAt.trim()) {
          if (isNaN(Date.parse(completedAt.trim()))) {
            return res.status(400).json({ error: 'completedAt must be a valid ISO timestamp' });
          }
          updateFields.completedAt = new Date(completedAt.trim()).toISOString();
        } else {
          updateFields.completedAt = nowIso;
        }
        updateFields.inProgress = false;
      } else {
        updateFields.completedAt = null;
      }
    } else if (typeof inProgress === 'boolean') {
      updateFields.inProgress = inProgress;
    }

    if (typeof title === 'string') {
      const trimmedTitle = title.trim();
      if (!trimmedTitle) {
        return res.status(400).json({ error: 'Title cannot be empty' });
      }
      if (trimmedTitle.length > 150) {
        return res.status(400).json({ error: 'Title must not exceed 150 characters' });
      }
      updateFields.title = trimmedTitle;
    }

    if (dueDate !== undefined) {
      if (dueDate === null || dueDate === '') {
        updateFields.dueDate = null;
      } else if (typeof dueDate === 'string' && isValidYmdDate(dueDate.trim())) {
        updateFields.dueDate = dueDate.trim();
      } else {
        return res.status(400).json({ error: 'Due date must be in YYYY-MM-DD format' });
      }
    }

    if (typeof description === 'string') {
      updateFields.description = description.trim().slice(0, 1000);
    }

    if (['High', 'Medium', 'Low'].includes(priority)) {
      updateFields.priority = priority;
    }

    if (category !== undefined) {
      if (typeof category === 'string' && category.trim()) {
        const trimmedCat = category.trim().slice(0, 50);
        const standard = ['project', 'work', 'study', 'personal'];
        const matchedStandard = standard.find(s => s.toLowerCase() === trimmedCat.toLowerCase());
        updateFields.category = matchedStandard
          ? matchedStandard.charAt(0).toUpperCase() + matchedStandard.slice(1)
          : trimmedCat;
      } else {
        updateFields.category = 'Personal';
      }
    }

    if (time !== undefined) {
      updateFields.time = typeof time === 'string' && time.trim() ? time.trim().slice(0, 20) : null;
    }

    if (typeof reminder === 'boolean') {
      updateFields.reminder = reminder;
    }

    const updated = await storage.updateTask(id, updateFields, req.user.id);
    if (!updated) {
      const tombstoned = typeof storage.isTombstoned === 'function'
        ? await storage.isTombstoned(id, req.user.id)
        : false;
      if (tombstoned) {
        return res.status(410).json({
          error: 'Task was permanently deleted',
          code: 'TODO_DELETED',
          deleted: true
        });
      }
      return res.status(404).json({ error: 'Task not found' });
    }

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/todos/:id - Delete a single todo (scoped to authenticated user)
app.delete('/api/todos/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const storage = getScopedStorage(req);
    const success = await storage.deleteTask(id, req.user.id);

    if (!success) {
      return res.status(404).json({ error: 'Task not found' });
    }

    res.json({ success: true, id });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/todos - Bulk clear completed (scoped to authenticated user)
app.delete('/api/todos', async (req, res, next) => {
  try {
    const storage = getScopedStorage(req);
    const deletedCount = await storage.clearCompleted(req.user.id);
    res.json({ success: true, count: deletedCount });
  } catch (err) {
    next(err);
  }
});

// ==========================================================================
// Smart Lists API Endpoints (v1.9.0 Build 10)
// ==========================================================================
app.use('/api/smart-lists', authenticateUser);

// Routines CRUD
app.get('/api/smart-lists/routines', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const date = req.query.date;
    if (date !== undefined && date !== '' && !isValidYmdDate(String(date))) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }
    const routines = await smartStore.getRoutines(req.user.id, date);
    res.json(routines);
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/routines', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { title, orderIndex } = body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Routine title is required' });
    }
    const trimmed = title.trim();
    if (trimmed.length > 150) {
      return res.status(400).json({ error: 'Routine title must not exceed 150 characters' });
    }
    if (orderIndex !== undefined && (!Number.isInteger(orderIndex) || orderIndex < 0)) {
      return res.status(400).json({ error: 'orderIndex must be a non-negative integer' });
    }
    const existing = await smartStore.getRoutines(req.user.id);
    if (existing.some(r => r.title.toLowerCase() === trimmed.toLowerCase())) {
      return res.status(409).json({ error: 'A routine with this name already exists' });
    }
    const routine = await smartStore.addRoutine(req.user.id, { title: trimmed, orderIndex });
    res.status(201).json(routine);
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ error: err.message });
    if (err.statusCode === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

app.patch('/api/smart-lists/routines/:id', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { id } = req.params;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { title, orderIndex } = body;
    if (title !== undefined) {
      if (!title || typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ error: 'Routine title cannot be empty' });
      }
      if (title.trim().length > 150) {
        return res.status(400).json({ error: 'Routine title must not exceed 150 characters' });
      }
    }
    if (orderIndex !== undefined && (!Number.isInteger(orderIndex) || orderIndex < 0)) {
      return res.status(400).json({ error: 'orderIndex must be a non-negative integer' });
    }
    const updated = await smartStore.updateRoutine(req.user.id, id, { title, orderIndex });
    if (!updated) return res.status(404).json({ error: 'Routine not found' });
    res.json(updated);
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ error: err.message });
    if (err.statusCode === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

app.delete('/api/smart-lists/routines/:id', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { id } = req.params;
    const date = req.query.date || (req.body && req.body.date);
    const scope = req.query.scope || (req.body && req.body.scope);
    if (scope !== undefined && scope !== null && scope !== '' && scope !== 'entire' && scope !== 'occurrence') {
      return res.status(400).json({ error: 'Invalid scope: must be "entire" or "occurrence"' });
    }
    if (scope === 'occurrence' && (!date || !isValidYmdDate(String(date)))) {
      return res.status(400).json({ error: 'Valid YYYY-MM-DD date is required when scope is "occurrence"' });
    }
    if (date !== undefined && date !== null && date !== '' && !isValidYmdDate(String(date))) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }
    const success = await smartStore.deleteRoutine(req.user.id, id, { date, scope });
    if (!success) return res.status(404).json({ error: 'Routine not found' });
    res.json({ success: true, id, date: date || null, scope: scope || 'entire' });
  } catch (err) {
    next(err);
  }
});

// Daily Completions & 4-State Routine Operations
app.get('/api/smart-lists/completions', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const date = req.query.date || new Date().toISOString().slice(0, 10);
    if (!isValidYmdDate(String(date))) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }
    const completions = await smartStore.getCompletions(req.user.id, date);
    res.json(completions);
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/completions', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { routineId, date, completed, carriedForward, status, postponedTo, cancellationReason } = req.body || {};
    if (!routineId || !date) {
      return res.status(400).json({ error: 'routineId and date are required' });
    }
    const record = await smartStore.setCompletion(req.user.id, {
      routineId,
      date,
      completed,
      carriedForward,
      status,
      postponedTo,
      cancellationReason
    });
    res.json(record);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// Update authoritative routine status (completed, pending, postponed, cancelled)
app.patch('/api/smart-lists/completions/status', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { routineId, date, status, postponedTo, cancellationReason } = req.body || {};
    if (!routineId || !date || !status) {
      return res.status(400).json({ error: 'routineId, date, and status are required' });
    }
    const result = await smartStore.setRoutineStatus(req.user.id, {
      routineId,
      date,
      status,
      postponedTo,
      cancellationReason
    });
    res.json(result);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// Postpone a routine to a future date
app.post('/api/smart-lists/routines/:id/postpone', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { id } = req.params;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const date = body.date || body.originalDate;
    const postponedTo = body.postponedTo || body.postponedDate;
    if (!date || !postponedTo) {
      return res.status(400).json({ error: 'date and postponedTo are required' });
    }
    if (!isValidYmdDate(String(date)) || !isValidYmdDate(String(postponedTo))) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }
    const result = await smartStore.postponeRoutine(req.user.id, id, String(date).trim(), String(postponedTo).trim());
    res.json({ success: true, ...result });
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// Cancel a routine with optional cancellation reason
app.post('/api/smart-lists/routines/:id/cancel', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { id } = req.params;
    const { date, cancellationReason } = req.body || {};
    if (!date) {
      return res.status(400).json({ error: 'date is required' });
    }
    if (!isValidYmdDate(String(date))) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }
    const record = await smartStore.cancelRoutine(req.user.id, id, String(date).trim(), cancellationReason);
    res.json({ success: true, record });
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// Undo cancellation of a routine
app.post('/api/smart-lists/routines/:id/undo-cancel', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { id } = req.params;
    const { date } = req.body || {};
    if (!date) {
      return res.status(400).json({ error: 'date is required' });
    }
    const record = await smartStore.undoCancelRoutine(req.user.id, id, date);
    res.json({ success: true, record });
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    next(err);
  }
});

// Carry-Forward Decision Execution (Yes: carry incomplete routines forward to tomorrow; No: finish today)
app.post('/api/smart-lists/carry-forward', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { date, decision } = req.body || {};
    if (!date || !decision) {
      return res.status(400).json({ error: 'date and decision ("yes" | "no") are required' });
    }
    const result = await smartStore.carryForward(req.user.id, { date, decision });
    res.json(result);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

// Next-Day Routines Management Endpoints
app.get('/api/smart-lists/next-day', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const date = req.query.date;
    const result = await smartStore.getNextDayRoutines(req.user.id, { date });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/next-day/assign', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { routineId, date, title, isOneDay } = req.body || {};
    const result = await smartStore.assignRoutineToDate(req.user.id, { routineId, date, title, isOneDay });
    res.json({ success: true, ...result });
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    if (err.statusCode === 409) {
      return res.status(409).json({ error: err.message });
    }
    next(err);
  }
});

app.patch('/api/smart-lists/next-day/occurrences/:routineId', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { routineId } = req.params;
    const { date, title, applyToFuture } = req.body || {};
    if (!date) {
      return res.status(400).json({ error: 'date is required' });
    }
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Routine title is required' });
    }
    const result = await smartStore.updateOccurrenceTitle(req.user.id, {
      routineId,
      date,
      title,
      applyToFuture: Boolean(applyToFuture)
    });
    res.json(result);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    if (err.statusCode === 409) {
      return res.status(409).json({ error: err.message });
    }
    next(err);
  }
});

app.delete('/api/smart-lists/next-day/occurrences/:routineId', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { routineId } = req.params;
    const date = req.query.date || req.body?.date;
    if (!date || typeof date !== 'string' || !isValidYmdDate(date.trim())) {
      return res.status(400).json({ error: 'Valid YYYY-MM-DD date is required' });
    }
    const result = await smartStore.removeOccurrenceFromDate(req.user.id, { routineId, date: date.trim() });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Reset Habit Streak Endpoint
app.post('/api/smart-lists/streaks/reset', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { resetAt } = body;
    if (resetAt !== undefined && resetAt !== null && (typeof resetAt !== 'string' || isNaN(Date.parse(resetAt)))) {
      return res.status(400).json({ error: 'resetAt must be a valid ISO timestamp or null' });
    }
    const result = await smartStore.resetStreak(req.user.id, { resetAt });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Habit Streaks & Consistency Analytics Endpoints
app.get('/api/smart-lists/statistics/daily', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const date = req.query.date || HabitStreakService.toYmdString(new Date());
    const [settings, routines, completions] = await Promise.all([
      smartStore.getSettings(req.user.id),
      smartStore.getRoutines(req.user.id),
      smartStore.getCompletions(req.user.id, date)
    ]);
    const stats = HabitStreakService.calculateDayStatistics({
      routines,
      completions,
      date,
      resetAt: settings?.streakResetAt || null
    });
    res.json(stats);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

app.get('/api/smart-lists/statistics/consistency', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const date = req.query.date || HabitStreakService.toYmdString(new Date());
    const [settings, routines, completions] = await Promise.all([
      smartStore.getSettings(req.user.id),
      smartStore.getRoutines(req.user.id),
      smartStore.getAllCompletions(req.user.id)
    ]);
    const consistency = HabitStreakService.calculateConsistency({
      routines,
      completions,
      date,
      resetAt: settings?.streakResetAt || null
    });
    res.json(consistency);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

app.get('/api/smart-lists/streaks', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const refDate = req.query.refDate || req.query.date || HabitStreakService.toYmdString(new Date());
    const [settings, routines, completions] = await Promise.all([
      smartStore.getSettings(req.user.id),
      smartStore.getRoutines(req.user.id),
      smartStore.getAllCompletions(req.user.id)
    ]);
    const streaks = HabitStreakService.calculateStreaks({
      routines,
      completions,
      refDate,
      resetAt: settings?.streakResetAt || null
    });
    res.json(streaks);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

app.get('/api/smart-lists/performance', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { startDate, endDate, limit } = req.query;
    let parsedLimit = 30;
    if (limit !== undefined && limit !== '') {
      parsedLimit = parseInt(limit, 10);
      if (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 366) {
        return res.status(400).json({ error: 'limit must be an integer between 1 and 366' });
      }
    }
    const [routines, completions] = await Promise.all([
      smartStore.getRoutines(req.user.id),
      smartStore.getAllCompletions(req.user.id)
    ]);
    const performance = HabitStreakService.getHistoricalPerformance({
      routines,
      completions,
      startDate,
      endDate,
      limit: parsedLimit
    });
    res.json(performance);
  } catch (err) {
    if (err.name === 'ValidationError' || err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  }
});

// Daily Summary Reports
app.get('/api/smart-lists/reports', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const limitParam = parseInt(req.query?.limit, 10);
    const reports = await smartStore.getReports(req.user.id, {
      limit: Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 10 ? limitParam : 10,
      summaryOnly: req.query?.summary === '1' || req.query?.summary === 'true'
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(reports);
  } catch (err) {
    next(err);
  }
});

app.get('/api/smart-lists/reports/:date', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const report = await smartStore.getReport(req.user.id, req.params.date);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    res.json(report);
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/reports', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { date, totalRoutines, eligibleCount, completedCount, incompleteCount, postponedCount, cancelledCount, completionRate, status, completedRoutines, incompleteRoutines, postponedRoutines, cancelledRoutines, carryForwardDecision } = req.body || {};
    if (!date || typeof date !== 'string' || !isValidYmdDate(date.trim())) {
      return res.status(400).json({ error: 'Valid YYYY-MM-DD date is required' });
    }
    const report = await smartStore.saveReport(req.user.id, {
      date: date.trim(),
      totalRoutines,
      eligibleCount,
      completedCount,
      incompleteCount,
      postponedCount,
      cancelledCount,
      completionRate,
      status,
      completedRoutines,
      incompleteRoutines,
      postponedRoutines,
      cancelledRoutines,
      carryForwardDecision
    });
    res.json(report);
  } catch (err) {
    next(err);
  }
});

app.delete('/api/smart-lists/reports/:id', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const success = await smartStore.deleteReport(req.user.id, req.params.id);
    if (!success) return res.status(404).json({ error: 'Report not found' });
    res.json({ success: true, id: req.params.id });
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/reports/reconcile', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const { localDate, timezone, reportTime, forceToday } = req.body || {};
    const result = await smartStore.reconcileDailyReports(req.user.id, {
      localDate,
      timezone,
      reportTime,
      forceToday: Boolean(forceToday)
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ==========================================================================
// Vercel Cron API Endpoint - Automated Daily Routine Reports
// ==========================================================================
async function handleDailyReportsCron(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error('[Cron Security]: CRON_SECRET is not configured on server.');
    return res.status(500).json({ error: 'Cron secret is not configured' });
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader || typeof authHeader !== 'string') {
    return res.status(401).json({ error: 'Unauthorized: Missing Authorization header' });
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return res.status(401).json({ error: 'Unauthorized: Invalid Authorization header format' });
  }

  const token = parts[1];
  const tokenBuf = Buffer.from(token);
  const secretBuf = Buffer.from(cronSecret);
  const isMatch = tokenBuf.length === secretBuf.length && crypto.timingSafeEqual(tokenBuf, secretBuf);

  if (!isMatch) {
    return res.status(401).json({ error: 'Unauthorized: Invalid cron secret' });
  }

  try {
    const result = await DailyReportScheduler.processTick({ now: new Date() });
    if (result && result.success === false) {
      const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
      return res.status(500).json({
        success: false,
        error: isProd ? 'Cron execution failed' : (result.error || 'Cron execution failed')
      });
    }
    return res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      processedUsersCount: result.processedUsersCount || 0,
      reconciledReports: result.reconciledReports || 0,
      message: 'Daily routine summary cron execution completed successfully'
    });
  } catch (err) {
    console.error('[Cron Execution Error]:', err);
    const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    return res.status(500).json({
      error: 'Cron execution failed',
      ...(isProd ? {} : { message: err.message })
    });
  }
}

app.get('/api/cron/daily-reports', handleDailyReportsCron);
app.post('/api/cron/daily-reports', handleDailyReportsCron);

// Settings (Daily summary time & toggle)
app.get('/api/smart-lists/settings', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const settings = await smartStore.getSettings(req.user.id);
    res.json(settings);
  } catch (err) {
    next(err);
  }
});

app.post('/api/smart-lists/settings', async (req, res, next) => {
  try {
    const smartStore = getScopedSmartListStore(req);
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    if (body.dailySummaryTime !== undefined) {
      if (typeof body.dailySummaryTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.dailySummaryTime.trim())) {
        return res.status(400).json({ error: 'dailySummaryTime must be in HH:MM 24-hour format' });
      }
    }
    if (body.timezone !== undefined) {
      if (typeof body.timezone !== 'string' || !body.timezone.trim() || body.timezone.trim().length > 50) {
        return res.status(400).json({ error: 'Invalid timezone' });
      }
      try {
        Intl.DateTimeFormat(undefined, { timeZone: body.timezone.trim() });
      } catch (_) {
        return res.status(400).json({ error: 'Invalid IANA timezone identifier' });
      }
    }
    if (body.dailySummaryEnabled !== undefined && typeof body.dailySummaryEnabled !== 'boolean') {
      return res.status(400).json({ error: 'dailySummaryEnabled must be a boolean' });
    }
    if (body.streakThreshold !== undefined) {
      if (typeof body.streakThreshold !== 'number' || !Number.isInteger(body.streakThreshold) || body.streakThreshold < 1 || body.streakThreshold > 100) {
        return res.status(400).json({ error: 'streakThreshold must be an integer between 1 and 100' });
      }
    }
    if (body.streakResetAt !== undefined && body.streakResetAt !== null) {
      if (typeof body.streakResetAt !== 'string' || isNaN(Date.parse(body.streakResetAt))) {
        return res.status(400).json({ error: 'streakResetAt must be a valid ISO timestamp or null' });
      }
    }
    const settings = await smartStore.saveSettings(req.user.id, body);
    res.json(settings);
  } catch (err) {
    next(err);
  }
});

// ==========================================================================
// Productivity Analytics API Endpoints (v2.0.0 Build 11)
// ==========================================================================
app.use('/api/analytics', authenticateUser);

app.get('/api/analytics/productivity', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const rawRefDate = req.query.refDate;
    if (rawRefDate !== undefined && (typeof rawRefDate !== 'string' || !isValidYmdDate(rawRefDate.trim()))) {
      return res.status(400).json({ error: 'refDate must be in YYYY-MM-DD format' });
    }
    const refDate = rawRefDate ? rawRefDate.trim() : HabitStreakService.toYmdString(new Date());

    // 1. Fetch user's tasks and Smart Lists data in parallel using request-scoped adapters
    const storage = getScopedStorage(req);
    const smartStore = getScopedSmartListStore(req);
    const [todos, settings, routines, allCompletions] = await Promise.all([
      storage.getAllTasks(userId),
      smartStore.getSettings(userId),
      smartStore.getRoutines(userId),
      smartStore.getAllCompletions(userId)
    ]);
    const resetAt = settings?.streakResetAt || null;
    const todayCompletions = allCompletions.filter(c => c.date === refDate);

    // 3. Compute habit streaks and consistency
    const streaks = HabitStreakService.calculateStreaks({ routines, completions: allCompletions, refDate, resetAt });
    const consistency = HabitStreakService.calculateConsistency({ routines, completions: allCompletions, date: refDate, resetAt });
    const todayStats = HabitStreakService.calculateDayStatistics({ routines, completions: todayCompletions, date: refDate, resetAt });

    // 4. Compute task metrics (using YYYY-MM-DD comparisons so tasks due today are never falsely flagged overdue)
    let completedCount = 0;
    let pendingCount = 0;
    let overdueCount = 0;
    let onTimeCount = 0;
    let tasksWithDueDateCount = 0;
    const categoryCounts = Object.create(null);

    todos.forEach(task => {
      const cat = (task.category || 'General').trim();
      if (!categoryCounts[cat]) categoryCounts[cat] = { total: 0, completed: 0, pending: 0 };
      categoryCounts[cat].total++;

      const dueYmd = task.dueDate && typeof task.dueDate === 'string' ? task.dueDate.slice(0, 10) : null;

      if (task.completed) {
        completedCount++;
        categoryCounts[cat].completed++;
        if (dueYmd) {
          tasksWithDueDateCount++;
          const completedSource = task.completedAt || task.updatedAt || task.createdAt || refDate;
          let completedYmd = refDate;
          try {
            completedYmd = HabitStreakService.toYmdString(completedSource);
          } catch (_) {
            completedYmd = refDate;
          }
          if (completedYmd <= dueYmd) {
            onTimeCount++;
          }
        }
      } else {
        pendingCount++;
        categoryCounts[cat].pending++;
        if (dueYmd && dueYmd < refDate) {
          overdueCount++;
        }
      }
    });

    const totalTasks = completedCount + pendingCount;
    const taskCompletionRate = totalTasks > 0 ? (completedCount / totalTasks) : null;
    const onTimeCompletionRate = tasksWithDueDateCount > 0 ? (onTimeCount / tasksWithDueDateCount) : null;

    // Overall Productivity Score Calculation
    let overallScore = null;
    let taskScoreComponent = null;
    if (taskCompletionRate !== null) {
      if (onTimeCompletionRate !== null) {
        taskScoreComponent = (0.7 * taskCompletionRate) + (0.3 * onTimeCompletionRate);
      } else {
        taskScoreComponent = taskCompletionRate;
      }
    }

    const routineScoreComponent = (consistency && consistency.weekly && consistency.weekly.totalDays > 0)
      ? (consistency.weekly.percentage / 100)
      : null;

    if (taskScoreComponent !== null && routineScoreComponent !== null) {
      overallScore = Math.round(((taskScoreComponent * 0.6) + (routineScoreComponent * 0.4)) * 100);
    } else if (taskScoreComponent !== null) {
      overallScore = Math.round(taskScoreComponent * 100);
    } else if (routineScoreComponent !== null) {
      overallScore = Math.round(routineScoreComponent * 100);
    }

    res.json({
      refDate,
      overallScore,
      taskMetrics: {
        total: totalTasks,
        completed: completedCount,
        pending: pendingCount,
        overdue: overdueCount,
        taskCompletionRate: taskCompletionRate !== null ? Math.round(taskCompletionRate * 100) : null,
        onTimeCompletionRate: onTimeCompletionRate !== null ? Math.round(onTimeCompletionRate * 100) : null,
        categoryCounts
      },
      routineMetrics: {
        currentStreak: streaks.currentStreak,
        longestStreak: streaks.longestStreak,
        todayCompletionRate: todayStats.completionRate,
        weeklyConsistency: consistency.weekly.percentage,
        monthlyConsistency: consistency.monthly.percentage,
        breakdown: {
          completed: todayStats.completedCount,
          pending: todayStats.pendingCount,
          postponed: todayStats.postponedCount,
          cancelled: todayStats.cancelledCount,
          eligible: todayStats.eligibleCount
        }
      }
    });
  } catch (err) {
    next(err);
  }
});

// 404 Handler for unmatched API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Centralized Production Error Handling Middleware
app.use((err, req, res, next) => {
  console.error('Unhandled application error:', err);
  const status = err.statusCode || err.status || 500;
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  let message = err.message;
  if (isProd && status >= 500) {
    if (status === 504) message = 'Request timed out';
    else if (status === 503) message = 'Service temporarily unavailable';
    else message = 'Internal server error';
  }
  res.status(status).json({ error: message });
});

// ==========================================================================
// Server Startup & Graceful Shutdown (Cloud Run Lifecycle Support)
// ==========================================================================
let server;

function gracefulShutdown(signal) {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  try {
    DailyReportScheduler.stop();
  } catch (_) {}
  if (server) {
    server.close(() => {
      console.log('HTTP server closed. Exiting process.');
      process.exit(0);
    });
    setTimeout(() => {
      console.error('Could not close connections in time, forcefully shutting down');
      process.exit(1);
    }, 10000).unref();
  } else {
    process.exit(0);
  }
}

async function startServer() {
  try {
    await initializeStorage();
  } catch (err) {
    console.error('Fatal storage initialization error:', err.message);
    process.exit(1);
  }

  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`To-Do server is running on http://localhost:${PORT}`);
    const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    const isProduction = process.env.NODE_ENV === 'production' || isVercel;
    if (isStagingMode() || process.env.ENABLE_LOCAL_SCHEDULER === 'false') {
      console.log('[Scheduler] In-memory scheduler explicitly disabled in staging mode.');
    } else if (isProduction && process.env.ENABLE_LOCAL_SCHEDULER !== 'true') {
      console.log('[Scheduler] In-memory scheduler disabled in production/Vercel. Daily routine reports are managed via Vercel Cron at /api/cron/daily-reports.');
    } else {
      DailyReportScheduler.start();
    }
  });
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

if (require.main === module) {
  startServer();
}

module.exports = app;
