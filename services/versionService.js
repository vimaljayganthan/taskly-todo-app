'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const PUBLIC_MANIFEST_PATH = path.join(ROOT_DIR, 'public', 'version-manifest.json');
const RELEASE_MANIFEST_PATH = path.join(ROOT_DIR, 'releases', 'version-manifest.json');
const PREVIEW_MANIFEST_PATH = path.join(ROOT_DIR, 'public', 'preview-manifest.json');

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function getPackageVersion() {
  const pkg = readJsonSafe(PACKAGE_JSON_PATH);
  return (pkg && typeof pkg.version === 'string' && pkg.version.trim()) ? pkg.version.trim() : '2.12.1';
}

function getAuthoritativeManifest() {
  return readJsonSafe(PUBLIC_MANIFEST_PATH) || readJsonSafe(RELEASE_MANIFEST_PATH);
}

function getPreviewManifest() {
  return readJsonSafe(PREVIEW_MANIFEST_PATH);
}

function resolveReleaseChannel({ vercelEnv = process.env.VERCEL_ENV, nodeEnv = process.env.NODE_ENV, isPreview = false } = {}) {
  if (isPreview || vercelEnv === 'preview') return 'preview';
  if (vercelEnv === 'production' || nodeEnv === 'production') return 'production';
  return 'development';
}

/**
 * Returns sanitized, public release metadata derived from the single
 * authoritative manifest (`public/version-manifest.json`) and `package.json`.
 * Never exposes secrets, tokens, or internal signing metadata.
 */
function getVersionMetadata(options = {}) {
  const pkgVersion = getPackageVersion();
  const prodManifest = getAuthoritativeManifest() || {};
  const releaseChannel = options.releaseChannel || resolveReleaseChannel(options);
  const isPreview = releaseChannel === 'preview';
  const previewManifest = isPreview ? (getPreviewManifest() || {}) : null;

  const prodHistory = Array.isArray(prodManifest.history) ? prodManifest.history : [];
  const latestApprovedEntry = prodHistory.find((entry) => entry && entry.releaseStage !== 'preview') || null;

  const approvedVersionName = String(
    (latestApprovedEntry && (latestApprovedEntry.versionName || latestApprovedEntry.version)) ||
    prodManifest.latestVersion ||
    pkgVersion
  );
  const approvedVersionCode = Number(
    (latestApprovedEntry && latestApprovedEntry.versionCode != null ? latestApprovedEntry.versionCode : prodManifest.versionCode) || 281
  );
  const approvedDisplayBuild = String(
    (latestApprovedEntry && (latestApprovedEntry.displayBuild || (latestApprovedEntry.buildLabel || '').replace(/^Build\s+/i, ''))) ||
    prodManifest.displayBuild ||
    '28.1'
  );

  const webVersionName = isPreview
    ? String(previewManifest.previewVersion || `${approvedVersionName}-preview`)
    : String(prodManifest.webVersion || approvedVersionName);
  const webVersionCode = isPreview
    ? Number(previewManifest.versionCode != null ? previewManifest.versionCode : approvedVersionCode)
    : Number(prodManifest.webVersionCode != null ? prodManifest.webVersionCode : approvedVersionCode);
  const webDisplayBuild = isPreview
    ? String(previewManifest.displayBuild || approvedDisplayBuild)
    : String(prodManifest.webDisplayBuild || approvedDisplayBuild);

  return {
    versionName: webVersionName,
    versionCode: webVersionCode,
    displayBuild: webDisplayBuild,
    buildNumber: webDisplayBuild,
    releaseChannel,
    isPreview,
    releaseDate: (isPreview ? previewManifest.releaseDate : prodManifest.releaseDate) || '2026-12-07',
    releaseNotes: (isPreview ? previewManifest.releaseNotes : prodManifest.releaseNotes) || '',
    apkDownloadUrl: isPreview ? null : (prodManifest.apkDownloadUrl || null),
    minimumSupportedVersion: prodManifest.minimumSupportedVersion || '1.0.0',
    canonicalAppUrl: options.appUrl || null,
    latestApproved: {
      versionName: approvedVersionName,
      versionCode: approvedVersionCode,
      displayBuild: approvedDisplayBuild,
      releaseChannel: 'production',
      releaseDate: (latestApprovedEntry && latestApprovedEntry.releaseDate) || prodManifest.releaseDate || '2026-12-07',
      title: (latestApprovedEntry && latestApprovedEntry.title) || prodManifest.title || `Taskly v${approvedVersionName}`,
      apkDownloadUrl: prodManifest.apkDownloadUrl || null,
      minimumSupportedVersion: prodManifest.minimumSupportedVersion || '1.0.0'
    }
  };
}

module.exports = {
  getPackageVersion,
  getAuthoritativeManifest,
  getPreviewManifest,
  resolveReleaseChannel,
  getVersionMetadata
};
