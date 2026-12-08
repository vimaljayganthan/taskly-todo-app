/**
 * Release-Time Binary Verification Suite (run explicitly via `npm run test:release-artifacts`)
 *
 * Intentionally separated from ordinary `npm test` because release APK/AAB binaries are excluded
 * from Git via .gitignore and do not exist in standard CI checkouts. Never skips checks when run.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const releaseManager = require('../scripts/release-manager.js');

const ROOT = path.resolve(__dirname, '..');
const EXPECTED_CERT_FP = 'D1:36:70:0B:CF:B2:85:28:FF:3B:83:56:60:4B:3F:06:8C:A6:2F:F7:80:EA:22:24:E1:DC:7E:CD:7A:3F:4F:CE';
const EXPECTED_CERT_HEX = EXPECTED_CERT_FP.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
const EXPECTED_BUILD24_SHA256 = '74e8e62dbbe17e93e5f93de3a4b4201334dd89d9f09ad62521d9696f1a69b776';
const EXPECTED_BUILD24_BYTES = 19243344;

function resolveJdkTool(toolName) {
  const candidates = [
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', toolName) : null,
    `/opt/homebrew/opt/openjdk@21/bin/${toolName}`
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return toolName;
}

describe('Release Artifact Binary Verification (Build 28.1 + Preserved Build 28, Build 27, Build 25 & Build 24)', () => {
  test('Current release APK (Build 28.1) matches manifest SHA-256, byte size, ZIP assets, and production signing certificate', () => {
    const prodManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
    const pubManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/version-manifest.json'), 'utf8'));
    assert.deepStrictEqual(prodManifest, pubManifest, 'External manifests must match');
    assert.strictEqual(prodManifest.latestVersion, '2.12.1', 'Latest release version must be Build 28.1 (2.12.1)');
    assert.strictEqual(prodManifest.versionCode, 281, 'Latest release versionCode must be 281');

    const apkName = prodManifest.internalReleaseMetadata?.apkFileName || `taskly-v${prodManifest.latestVersion}.apk`;
    const apkPath = path.join(ROOT, 'releases', apkName);
    assert.ok(fs.existsSync(apkPath), `Release APK must exist at ${path.relative(ROOT, apkPath)}`);

    const apkBytes = fs.readFileSync(apkPath);
    const actualSha = crypto.createHash('sha256').update(apkBytes).digest('hex');
    assert.strictEqual(actualSha, prodManifest.sha256, `${apkName} SHA-256 must match manifest`);
    assert.strictEqual(apkBytes.length, prodManifest.fileSizeBytes, `${apkName} byte length must match manifest fileSizeBytes`);

    const apkListing = execFileSync('unzip', ['-l', apkPath], { encoding: 'utf8' });
    assert.ok(!apkListing.includes('assets/public/version-manifest.json'), `${apkName} must NOT bundle version-manifest.json`);

    const insideCatalogRaw = execFileSync('unzip', ['-p', apkPath, 'assets/public/release-history.json'], { encoding: 'utf8' });
    const insideCatalog = JSON.parse(insideCatalogRaw);
    assert.strictEqual(
      insideCatalog.contentBundleSha256,
      prodManifest.contentBundleSha256,
      `${apkName} bundled release-history.json contentBundleSha256 must match external manifests`
    );
    assert.strictEqual(insideCatalog.history.length, prodManifest.history.length, 'Bundled catalog must preserve full release count');

    const signing = releaseManager.verifyApkSigning(apkPath, EXPECTED_CERT_FP);
    assert.strictEqual(signing.verified, true, `${apkName} must pass apksigner verification`);
    assert.strictEqual(signing.fingerprint, EXPECTED_CERT_HEX);
  });

  test('Preserved Build 28 APK (releases/taskly-v2.12.0.apk) remains intact, signed, and matches history entry', () => {
    const prodManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
    const b28Entry = prodManifest.history.find((h) => Number(h.versionCode) === 280);
    assert.ok(b28Entry, 'Build 28 history entry must exist');
    const apkPath = path.join(ROOT, 'releases/taskly-v2.12.0.apk');
    assert.ok(fs.existsSync(apkPath), 'Published Build 28 APK must exist at releases/taskly-v2.12.0.apk');

    const apkBytes = fs.readFileSync(apkPath);
    const actualSha = crypto.createHash('sha256').update(apkBytes).digest('hex');
    assert.strictEqual(actualSha, b28Entry.sha256, 'Build 28 APK SHA-256 must match history entry');
    assert.strictEqual(apkBytes.length, b28Entry.fileSizeBytes, 'Build 28 APK byte length must match history entry');

    const apkListing = execFileSync('unzip', ['-l', apkPath], { encoding: 'utf8' });
    assert.ok(!apkListing.includes('assets/public/version-manifest.json'), 'Build 28 APK must NOT bundle version-manifest.json');

    const signing = releaseManager.verifyApkSigning(apkPath, EXPECTED_CERT_FP);
    assert.strictEqual(signing.verified, true, 'Build 28 APK must pass apksigner verification');
    assert.strictEqual(signing.fingerprint, EXPECTED_CERT_HEX);
  });

  test('Preserved Build 27 APK (releases/taskly-v2.11.0.apk) remains intact, signed, and matches history entry', () => {
    const prodManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
    const build27Path = path.join(ROOT, 'releases/taskly-v2.11.0.apk');
    assert.ok(fs.existsSync(build27Path), 'Preserved Build 27 releases/taskly-v2.11.0.apk must exist');

    const build27Bytes = fs.readFileSync(build27Path);
    const build27Sha = crypto.createHash('sha256').update(build27Bytes).digest('hex');
    const b27Entry = prodManifest.history.find((h) => Number(h.versionCode) === 270);
    assert.ok(b27Entry, 'Build 27 history entry must exist');
    assert.strictEqual(b27Entry.sha256, build27Sha, 'Build 27 history entry sha256 must match preserved APK');
    assert.strictEqual(b27Entry.fileSizeBytes, build27Bytes.length, 'Build 27 history entry fileSizeBytes must match preserved APK');

    const b27Listing = execFileSync('unzip', ['-l', build27Path], { encoding: 'utf8' });
    assert.ok(!b27Listing.includes('assets/public/version-manifest.json'), 'Build 27 APK must NOT bundle version-manifest.json');

    const signing = releaseManager.verifyApkSigning(build27Path, EXPECTED_CERT_FP);
    assert.strictEqual(signing.verified, true, 'Build 27 APK must pass apksigner verification');
    assert.strictEqual(signing.fingerprint, EXPECTED_CERT_HEX);
  });

  test('Preserved Build 25 APK (releases/taskly-v2.10.0.apk) remains intact, signed, and matches history entry', () => {
    const prodManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
    const build25Path = path.join(ROOT, 'releases/taskly-v2.10.0.apk');
    assert.ok(fs.existsSync(build25Path), 'Preserved Build 25 releases/taskly-v2.10.0.apk must exist');

    const build25Bytes = fs.readFileSync(build25Path);
    const build25Sha = crypto.createHash('sha256').update(build25Bytes).digest('hex');
    const b25Entry = prodManifest.history.find((h) => Number(h.versionCode) === 250);
    assert.ok(b25Entry, 'Build 25 history entry must exist');
    assert.strictEqual(b25Entry.sha256, build25Sha, 'Build 25 history entry sha256 must match preserved APK');
    assert.strictEqual(b25Entry.fileSizeBytes, build25Bytes.length, 'Build 25 history entry fileSizeBytes must match preserved APK');

    const b25Listing = execFileSync('unzip', ['-l', build25Path], { encoding: 'utf8' });
    assert.ok(!b25Listing.includes('assets/public/version-manifest.json'), 'Build 25 APK must NOT bundle version-manifest.json');

    const signing = releaseManager.verifyApkSigning(build25Path, EXPECTED_CERT_FP);
    assert.strictEqual(signing.verified, true, 'Build 25 APK must pass apksigner verification');
    assert.strictEqual(signing.fingerprint, EXPECTED_CERT_HEX);
  });

  test('Preserved Build 24 APK (releases/taskly-v2.9.0.apk) remains intact, signed, and matches history entry', () => {
    const prodManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'releases/version-manifest.json'), 'utf8'));
    const build24Path = path.join(ROOT, 'releases/taskly-v2.9.0.apk');
    assert.ok(fs.existsSync(build24Path), 'Preserved Build 24 releases/taskly-v2.9.0.apk must exist');

    const build24Bytes = fs.readFileSync(build24Path);
    const build24Sha = crypto.createHash('sha256').update(build24Bytes).digest('hex');
    assert.strictEqual(build24Sha, EXPECTED_BUILD24_SHA256, 'Build 24 APK SHA-256 must remain untouched');
    assert.strictEqual(build24Bytes.length, EXPECTED_BUILD24_BYTES, 'Build 24 APK byte length must remain untouched');

    const b24Entry = prodManifest.history.find((h) => Number(h.versionCode) === 240);
    assert.ok(b24Entry, 'Build 24 history entry must exist');
    assert.strictEqual(b24Entry.sha256, build24Sha, 'Build 24 history entry sha256 must match preserved APK');
    assert.strictEqual(b24Entry.fileSizeBytes, build24Bytes.length, 'Build 24 history entry fileSizeBytes must match preserved APK');

    const b24Listing = execFileSync('unzip', ['-l', build24Path], { encoding: 'utf8' });
    assert.ok(!b24Listing.includes('assets/public/version-manifest.json'), 'Build 24 APK must NOT bundle version-manifest.json');

    const signing = releaseManager.verifyApkSigning(build24Path, EXPECTED_CERT_FP);
    assert.strictEqual(signing.verified, true, 'Build 24 APK must pass apksigner verification');
    assert.strictEqual(signing.fingerprint, EXPECTED_CERT_HEX);
  });

  test('Current release AAB (releases/taskly-v2.10.0.aab) exists, is signed with production certificate, and matches JAR verification', () => {
    const aabPath = path.join(ROOT, 'releases/taskly-v2.10.0.aab');
    assert.ok(fs.existsSync(aabPath), 'Release AAB must exist at releases/taskly-v2.10.0.aab');

    const jarsignerOut = execFileSync(resolveJdkTool('jarsigner'), ['-verify', aabPath], { encoding: 'utf8' });
    assert.match(jarsignerOut, /jar verified\./i, 'AAB must pass jarsigner verification');

    const certOut = execFileSync(resolveJdkTool('keytool'), ['-printcert', '-jarfile', aabPath], { encoding: 'utf8' });
    assert.ok(certOut.includes(EXPECTED_CERT_FP), 'AAB signing certificate SHA-256 must match production certificate');
  });
});
