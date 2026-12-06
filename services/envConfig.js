const fs = require('fs');
const path = require('path');
const util = require('util');

const STAGING_SUPABASE_REF = 'dhuxdiqtxdogsmdbgpzd';
const STAGING_SUPABASE_HOST = `${STAGING_SUPABASE_REF}.supabase.co`;
const STAGING_SUPABASE_URL = `https://${STAGING_SUPABASE_HOST}`;
const STAGING_REQUIRED_PORT = '3001';
const STAGING_REQUIRED_DATA_STORE = 'supabase';

const PRODUCTION_SUPABASE_REF = 'liucmamlownxfshnaxtc';
const DISCONTINUED_STAGING_SUPABASE_REF = 'mbmqybxwibvqzomssopw';
const FORBIDDEN_STAGING_REFS = [
  { ref: PRODUCTION_SUPABASE_REF, label: 'production' },
  { ref: DISCONTINUED_STAGING_SUPABASE_REF, label: 'discontinued legacy staging' }
];

// Explicit allowlist of keys permitted to be populated from .env.staging
const STAGING_ENV_ALLOWLIST = new Set([
  'PORT',
  'NODE_ENV',
  'TASKLY_ENV',
  'TASKLY_ENV_FILE',
  'TASKLY_EXPECTED_SUPABASE_REF',
  'DATA_STORE',
  'ENABLE_LOCAL_PREVIEW',
  'SUPPORT_EMAIL_WORKFLOW_ENABLED',
  'ENABLE_LOCAL_SCHEDULER',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
  'TEST_USER_A_EMAIL',
  'TEST_USER_A_PASSWORD',
  'TEST_USER_B_EMAIL',
  'TEST_USER_B_PASSWORD'
]);

// Inherited shell keys cleared before applying .env.staging so parent/prod env never leaks
const STAGING_INHERITED_CLEAR_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CUSTOMER_SUPABASE_SERVICE_ROLE_KEY',
  'PORT',
  'DATA_STORE',
  'TASKLY_EXPECTED_SUPABASE_REF',
  'CRON_SECRET',
  'FIREBASE_SERVICE_ACCOUNT_PATH',
  'GOOGLE_CLOUD_PROJECT',
  'GCP_PROJECT_ID',
  'FIRESTORE_DATABASE_ID',
  'APP_URL',
  'SITE_URL',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'TODO_DATA_FILE',
  'SMART_LISTS_DATA_FILE',
  'SMART_LISTS_STORAGE_BACKEND',
  'MIGRATION_SOURCE_FILE',
  'MIGRATION_USER_ID',
  'ENABLE_LOCAL_PREVIEW',
  'ALLOW_LOCAL_PREVIEW',
  'LOCAL_PREVIEW'
];

const FORBIDDEN_STAGING_FILE_KEYS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'CUSTOMER_SUPABASE_SERVICE_ROLE_KEY'
];

function isStagingMode(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  const tasklyEnv = String(env.TASKLY_ENV || '').trim().toLowerCase();
  const envFile = String(env.TASKLY_ENV_FILE || '').trim();
  return tasklyEnv === 'staging' || Boolean(envFile);
}

function parseEnvContent(raw) {
  if (typeof util.parseEnv === 'function') {
    return util.parseEnv(raw);
  }
  const result = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) result[key] = val;
  }
  return result;
}

function validateStagingSupabaseUrl(rawUrl, expectedRef = STAGING_SUPABASE_REF) {
  const cleanExpectedRef = String(expectedRef || STAGING_SUPABASE_REF).trim().toLowerCase();
  if (cleanExpectedRef !== STAGING_SUPABASE_REF) {
    throw new Error(
      `[Staging Security Violation] Expected staging project reference is locked to ${STAGING_SUPABASE_REF} (received "${cleanExpectedRef}").`
    );
  }
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('[Staging Bootstrap Failure] SUPABASE_URL is required in staging mode.');
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('[Staging Bootstrap Failure] SUPABASE_URL is not a valid URL.');
  }

  const host = parsed.hostname.toLowerCase();
  for (const forbidden of FORBIDDEN_STAGING_REFS) {
    if (host === `${forbidden.ref}.supabase.co` || host.includes(forbidden.ref)) {
      throw new Error(
        `[Staging Security Violation] Refusing ${forbidden.label} Supabase project reference (${forbidden.ref}) in staging mode.`
      );
    }
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`[Staging Bootstrap Failure] Staging SUPABASE_URL must use HTTPS (received ${parsed.protocol}).`);
  }

  if (parsed.username || parsed.password || parsed.port) {
    throw new Error('[Staging Bootstrap Failure] Staging SUPABASE_URL must not contain credentials or a custom port.');
  }

  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error('[Staging Bootstrap Failure] Staging SUPABASE_URL must be an origin-only URL without path, query, or hash.');
  }

  if (host !== STAGING_SUPABASE_HOST) {
    throw new Error(
      `[Staging Bootstrap Failure] SUPABASE_URL host "${host}" does not match expected staging host "${STAGING_SUPABASE_HOST}".`
    );
  }

  return STAGING_SUPABASE_URL;
}

function isServiceRoleJwt(rawKey) {
  if (typeof rawKey !== 'string') return false;
  const parts = rawKey.trim().split('.');
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const decoded = Buffer.from(normalized + '='.repeat(padLen), 'base64').toString('utf8');
    const payload = JSON.parse(decoded);
    return Boolean(payload && typeof payload === 'object' && String(payload.role || '').trim().toLowerCase() === 'service_role');
  } catch (_) {
    return false;
  }
}

function isServiceRoleKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) return false;
  return key.startsWith('sb_secret_') || isServiceRoleJwt(key);
}

function getCliFlagValue(argv, flag) {
  const prefix = `${flag}=`;
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;
    if (arg === flag) {
      const next = args[i + 1];
      return typeof next === 'string' && !next.startsWith('--') ? next.trim() : '';
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length).trim();
    }
  }
  return null;
}

function applyCliEnvFlags({ env = process.env, argv = process.argv } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  const hasStagingFlag = args.includes('--staging');
  const envFileArg = getCliFlagValue(args, '--env-file');

  if (hasStagingFlag) {
    const existingEnv = typeof env.TASKLY_ENV === 'string' ? env.TASKLY_ENV.trim().toLowerCase() : '';
    if (existingEnv && existingEnv !== 'staging') {
      throw new Error(
        `[Environment Conflict] --staging flag cannot be combined with TASKLY_ENV="${env.TASKLY_ENV}". Unset TASKLY_ENV or set TASKLY_ENV=staging.`
      );
    }
    env.TASKLY_ENV = 'staging';
  }

  if (envFileArg !== null) {
    if (!envFileArg) {
      throw new Error('[Environment Conflict] --env-file requires a non-empty file path.');
    }
    const existingFile = typeof env.TASKLY_ENV_FILE === 'string' ? env.TASKLY_ENV_FILE.trim() : '';
    if (existingFile && path.resolve(existingFile) !== path.resolve(envFileArg) && existingFile !== envFileArg) {
      throw new Error(
        `[Environment Conflict] --env-file="${envFileArg}" conflicts with inherited TASKLY_ENV_FILE="${env.TASKLY_ENV_FILE}".`
      );
    }
    env.TASKLY_ENV_FILE = envFileArg;
  }

  return env;
}

function validateStagingPublishableKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    throw new Error('[Staging Bootstrap Failure] Staging publishable/anon key is missing in .env.staging.');
  }
  if (/\s/.test(key) || key.length < 20) {
    throw new Error('[Staging Bootstrap Failure] Staging publishable/anon key is malformed.');
  }
  if (isServiceRoleKey(key)) {
    throw new Error('[Staging Security Violation] Refusing secret/service-role key in SUPABASE_ANON_KEY.');
  }
  if (/replace_with|placeholder|your_supabase|your-project|changeme|example_key|^sb_publishable_\.\.\.$/i.test(key)) {
    throw new Error(
      '[Staging Bootstrap Failure] Staging .env.staging still contains a placeholder publishable key.'
    );
  }
  return key;
}

function loadDefaultEnv(rootDir, env = process.env) {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) {
    return { mode: 'default', envFile: null };
  }
  try {
    if (env === process.env && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
    } else {
      const parsed = parseEnvContent(fs.readFileSync(envPath, 'utf8'));
      for (const [k, v] of Object.entries(parsed)) {
        if (env[k] === undefined) {
          env[k] = v;
        }
      }
    }
  } catch (_) {}
  return { mode: 'default', envFile: envPath };
}

function bootstrapEnvironment({ rootDir = path.resolve(__dirname, '..'), env = process.env } = {}) {
  if (!isStagingMode(env)) {
    return loadDefaultEnv(rootDir, env);
  }

  const rawTasklyEnv = typeof env.TASKLY_ENV === 'string' ? env.TASKLY_ENV.trim().toLowerCase() : '';
  if (rawTasklyEnv && rawTasklyEnv !== 'staging') {
    throw new Error(
      `[Environment Conflict] Staging env file configuration cannot be combined with TASKLY_ENV="${env.TASKLY_ENV}".`
    );
  }

  const requestedFile = (env.TASKLY_ENV_FILE && String(env.TASKLY_ENV_FILE).trim()) || '.env.staging';
  const targetPath = path.resolve(rootDir, requestedFile);
  const baseName = path.basename(targetPath);

  if (baseName === '.env' || baseName === '.env.backup' || baseName.startsWith('.env.prod') || !/^\.env\.staging(\..+)?$/i.test(baseName)) {
    throw new Error(
      `[Staging Security Violation] Refusing to load non-staging environment file "${baseName}" in staging mode.`
    );
  }

  if (!fs.existsSync(targetPath)) {
    throw new Error(`[Staging Bootstrap Failure] Missing staging environment file: ${requestedFile}`);
  }

  // Validate inherited URL/ref values before clearing so poisoned production URLs or weakened refs fail closed
  if (env.TASKLY_EXPECTED_SUPABASE_REF !== undefined && String(env.TASKLY_EXPECTED_SUPABASE_REF).trim() !== '') {
    const inheritedRef = String(env.TASKLY_EXPECTED_SUPABASE_REF).trim().toLowerCase();
    if (inheritedRef !== STAGING_SUPABASE_REF) {
      throw new Error(
        `[Staging Security Violation] Inherited TASKLY_EXPECTED_SUPABASE_REF "${inheritedRef}" cannot override locked staging project "${STAGING_SUPABASE_REF}".`
      );
    }
  }
  if (env.SUPABASE_URL !== undefined) {
    validateStagingSupabaseUrl(env.SUPABASE_URL, STAGING_SUPABASE_REF);
  }
  if (env.NEXT_PUBLIC_SUPABASE_URL !== undefined) {
    validateStagingSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, STAGING_SUPABASE_REF);
  }

  const parsedStaging = parseEnvContent(fs.readFileSync(targetPath, 'utf8'));

  // Reject any forbidden service-role keys inside the staging env file itself
  for (const forbiddenKey of FORBIDDEN_STAGING_FILE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(parsedStaging, forbiddenKey) && String(parsedStaging[forbiddenKey] || '').trim() !== '') {
      throw new Error(
        `[Staging Security Violation] Forbidden credential "${forbiddenKey}" must not be configured in staging.`
      );
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(parsedStaging, 'TASKLY_EXPECTED_SUPABASE_REF') &&
    String(parsedStaging.TASKLY_EXPECTED_SUPABASE_REF || '').trim().toLowerCase() !== STAGING_SUPABASE_REF
  ) {
    throw new Error(
      `[Staging Security Violation] Staging file TASKLY_EXPECTED_SUPABASE_REF must match locked staging project "${STAGING_SUPABASE_REF}".`
    );
  }

  // Clear inherited Supabase, storage, port, scheduler-adjacent, and cloud credentials unconditionally
  for (const key of STAGING_INHERITED_CLEAR_KEYS) {
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      delete env[key];
    }
  }

  // Populate strictly from the explicit allowlist in .env.staging (ignoring any non-allowlisted keys)
  for (const [k, v] of Object.entries(parsedStaging)) {
    if (STAGING_ENV_ALLOWLIST.has(k)) {
      env[k] = v;
    }
  }

  // Map publishable key alias cleanly and leave no alternate key aliases
  if ((!env.SUPABASE_ANON_KEY || !String(env.SUPABASE_ANON_KEY).trim()) && env.SUPABASE_PUBLISHABLE_KEY) {
    env.SUPABASE_ANON_KEY = String(env.SUPABASE_PUBLISHABLE_KEY).trim();
  }

  // Enforce required staging configuration cleanly (fail closed on missing, malformed, or placeholder values)
  const validatedUrl = validateStagingSupabaseUrl(env.SUPABASE_URL, STAGING_SUPABASE_REF);
  const validatedKey = validateStagingPublishableKey(env.SUPABASE_ANON_KEY);

  if (String(env.DATA_STORE || '').trim() !== STAGING_REQUIRED_DATA_STORE) {
    throw new Error(
      `[Staging Bootstrap Failure] Staging requires DATA_STORE=${STAGING_REQUIRED_DATA_STORE} (received "${env.DATA_STORE || ''}").`
    );
  }

  if (String(env.PORT || '').trim() !== STAGING_REQUIRED_PORT) {
    throw new Error(
      `[Staging Bootstrap Failure] Staging requires PORT=${STAGING_REQUIRED_PORT} (received "${env.PORT || ''}").`
    );
  }

  env.SUPABASE_URL = validatedUrl;
  env.SUPABASE_ANON_KEY = validatedKey;
  env.DATA_STORE = STAGING_REQUIRED_DATA_STORE;
  env.PORT = STAGING_REQUIRED_PORT;
  env.TASKLY_ENV = 'staging';
  env.TASKLY_EXPECTED_SUPABASE_REF = STAGING_SUPABASE_REF;
  env.ENABLE_LOCAL_SCHEDULER = 'false';

  return {
    mode: 'staging',
    envFile: targetPath,
    projectRef: STAGING_SUPABASE_REF,
    supabaseUrl: validatedUrl
  };
}

function validateSupabaseProjectUrl(rawUrl, { guardLabel = 'Supabase Target Guard' } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error(`[${guardLabel}] Missing SUPABASE_URL.`);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_) {
    throw new Error(`[${guardLabel}] SUPABASE_URL is malformed.`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`[${guardLabel}] SUPABASE_URL must use HTTPS (received ${parsed.protocol}).`);
  }

  if (parsed.username || parsed.password || parsed.port) {
    throw new Error(`[${guardLabel}] SUPABASE_URL must not contain credentials or a custom port.`);
  }

  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error(`[${guardLabel}] SUPABASE_URL must be an origin-only URL without path, query, or hash.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes(DISCONTINUED_STAGING_SUPABASE_REF)) {
    throw new Error(
      `[${guardLabel}] Refusing discontinued staging Supabase project (${DISCONTINUED_STAGING_SUPABASE_REF}).`
    );
  }

  if (host.endsWith('.')) {
    throw new Error(`[${guardLabel}] SUPABASE_URL hostname "${host}" must not end with a trailing dot.`);
  }

  if (!host.endsWith('.supabase.co')) {
    throw new Error(`[${guardLabel}] SUPABASE_URL hostname "${host}" must be a valid .supabase.co host.`);
  }

  const projectRef = host.slice(0, -'.supabase.co'.length);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(projectRef)) {
    throw new Error(`[${guardLabel}] Malformed Supabase project hostname "${host}".`);
  }

  return {
    supabaseUrl: `https://${host}`,
    host,
    projectRef
  };
}

function validateConfirmedSupabaseTarget({ rawUrl, env = process.env, confirmRef = null } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('[Supabase Target Guard] Missing SUPABASE_URL.');
  }

  if (isStagingMode(env)) {
    validateStagingSupabaseUrl(rawUrl, STAGING_SUPABASE_REF);
  }

  const { supabaseUrl, host, projectRef: urlProjectRef } = validateSupabaseProjectUrl(rawUrl, {
    guardLabel: 'Supabase Target Guard'
  });

  const cleanConfirm = typeof confirmRef === 'string' ? confirmRef.trim().toLowerCase() : '';
  if (!cleanConfirm) {
    throw new Error(
      '[Supabase Target Guard] Explicit target project confirmation is required (e.g. --confirm-project-ref=<ref> or --target-ref=<ref>).'
    );
  }

  if (cleanConfirm !== urlProjectRef && cleanConfirm !== host) {
    throw new Error(
      `[Supabase Target Guard] Target project confirmation "${cleanConfirm}" does not match configured SUPABASE_URL project hostname "${host}".`
    );
  }

  if (isStagingMode(env) && urlProjectRef !== STAGING_SUPABASE_REF) {
    throw new Error(
      `[Supabase Target Guard] Staging mode requires project "${STAGING_SUPABASE_REF}" (received "${urlProjectRef}").`
    );
  }

  return {
    supabaseUrl,
    projectRef: urlProjectRef
  };
}

module.exports = {
  STAGING_SUPABASE_REF,
  STAGING_SUPABASE_HOST,
  STAGING_SUPABASE_URL,
  STAGING_REQUIRED_PORT,
  STAGING_REQUIRED_DATA_STORE,
  PRODUCTION_SUPABASE_REF,
  DISCONTINUED_STAGING_SUPABASE_REF,
  STAGING_ENV_ALLOWLIST,
  STAGING_INHERITED_CLEAR_KEYS,
  isStagingMode,
  isServiceRoleJwt,
  isServiceRoleKey,
  getCliFlagValue,
  applyCliEnvFlags,
  parseEnvContent,
  validateSupabaseProjectUrl,
  validateStagingSupabaseUrl,
  validateStagingPublishableKey,
  validateConfirmedSupabaseTarget,
  bootstrapEnvironment
};
