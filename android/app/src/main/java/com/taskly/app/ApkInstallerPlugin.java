package com.taskly.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * ApkInstallerPlugin
 *
 * Provides native Android APK downloading, pre-flight storage verification,
 * manual redirect handling with retry, Content-Type & ZIP magic validation,
 * atomic file staging with fsync, SHA-256 checksum validation, resilient
 * cross-API package archive inspection, strict signing certificate verification,
 * explicit versionCode downgrade protection, and secure FileProvider-backed
 * package installer launching for Taskly's owner-controlled update system.
 */
@CapacitorPlugin(name = "ApkInstaller")
public class ApkInstallerPlugin extends Plugin {

    private static final String TAG = "TasklyApkInstaller";
    private static final String EXPECTED_PACKAGE_NAME = "com.taskly.app";
    private static final long MIN_STORAGE_REQUIRED_BYTES = 45L * 1024 * 1024; // 45 MB minimum free cache space

    private volatile boolean isCancelled = false;
    private volatile Thread activeDownloadThread = null;
    private final java.util.concurrent.atomic.AtomicBoolean downloadInProgress = new java.util.concurrent.atomic.AtomicBoolean(false);

    @Override
    protected void handleOnDestroy() {
        isCancelled = true;
        Thread t = activeDownloadThread;
        if (t != null && t.isAlive()) {
            t.interrupt();
        }
        activeDownloadThread = null;
        downloadInProgress.set(false);
        super.handleOnDestroy();
    }

    /**
     * Return currently installed application version and package info.
     */
    @PluginMethod
    public void getAppInfo(PluginCall call) {
        JSObject data = new JSObject();
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pinfo = getInstalledPackageInfo(pm, ctx.getPackageName(), 0);

            long versionCode = extractVersionCode(pinfo);

            data.put("name", "Taskly");
            data.put("packageName", pinfo.packageName);
            data.put("versionName", pinfo.versionName != null ? pinfo.versionName : "1.0.0");
            data.put("versionCode", (int) versionCode);
            data.put("platform", "android");
            call.resolve(data);
        } catch (Exception ex) {
            call.reject("Failed to retrieve package info: " + ex.getMessage());
        }
    }

    /**
     * Check whether Android's REQUEST_INSTALL_PACKAGES permission is granted (Android 8.0+).
     */
    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject data = new JSObject();
        try {
            boolean canInstall = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                canInstall = getContext().getPackageManager().canRequestPackageInstalls();
            }
            data.put("canInstall", canInstall);
            call.resolve(data);
        } catch (Exception ex) {
            call.reject("Failed to check install permission: " + ex.getMessage());
        }
    }

    /**
     * Open Android's system settings page to enable "Install unknown apps" for Taskly.
     */
    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            JSObject res = new JSObject();
            res.put("success", true);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Failed to open install settings: " + ex.getMessage());
        }
    }

    /**
     * Cancel an active in-flight APK download.
     */
    @PluginMethod
    public void cancelDownload(PluginCall call) {
        isCancelled = true;
        if (activeDownloadThread != null && activeDownloadThread.isAlive()) {
            activeDownloadThread.interrupt();
        }
        JSObject res = new JSObject();
        res.put("cancelled", true);
        call.resolve(res);
    }

    /**
     * Download approved APK from HTTPS URL, verify storage headroom, verify HTTP/ZIP/size/SHA-256
     * integrity, inspect APK archive across Android API levels, verify package identity and
     * signing certificate compatibility, ensure non-downgrade, and launch Android's native installer.
     */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String urlString = call.getString("url");
        String expectedSha256 = call.getString("sha256");
        String expectedPackageName = call.getString("expectedPackageName", EXPECTED_PACKAGE_NAME);
        Integer expectedVersionCodeObj = call.getInt("expectedVersionCode", 0);
        int expectedVersionCode = expectedVersionCodeObj != null ? expectedVersionCodeObj : 0;
        Long expectedFileSizeObj = call.getLong("expectedFileSize");
        long expectedFileSize = expectedFileSizeObj != null ? expectedFileSizeObj : 0L;
        String rawExpectedCert = call.getString("expectedCertSha256");
        String expectedCertSha256 = (rawExpectedCert != null && !rawExpectedCert.trim().isEmpty())
            ? rawExpectedCert.trim()
            : ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256;

        if (urlString == null || urlString.trim().isEmpty()) {
            call.reject("Download URL is required.");
            return;
        }

        // Strict security: Require HTTPS for all remote downloads
        if (!ApkUpdaterValidator.isAllowedDownloadUrl(urlString)) {
            call.reject("Security violation: Only secure HTTPS download URLs are permitted.");
            return;
        }

        // Strict integrity: Require a valid 64-character hex SHA-256 checksum before download
        if (expectedSha256 == null || !expectedSha256.trim().matches("^[a-fA-F0-9]{64}$")) {
            call.reject("Security Error: Valid 64-character SHA-256 checksum is required for APK installation.");
            return;
        }

        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("An update download is already in progress. Please wait or cancel the current download.");
            return;
        }

        isCancelled = false;

        Thread worker = new Thread(() -> {
            File apkFile = null;
            try {
                Context ctx = getContext();

                // 0. Native Permission Pre-Flight Check (Android 8.0+)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
                    call.reject("Installation permission required: Enable 'Allow from this source' in Android Settings and try again.");
                    return;
                }

                // 1. Storage Pre-Flight Check: Verify cache storage availability
                File cacheDir = ctx.getCacheDir();
                long initialUsableSpace = cacheDir.getUsableSpace();
                if (initialUsableSpace < MIN_STORAGE_REQUIRED_BYTES) {
                    long availableMb = initialUsableSpace / (1024 * 1024);
                    long requiredMb = MIN_STORAGE_REQUIRED_BYTES / (1024 * 1024);
                    call.reject("Insufficient storage space: Taskly update requires at least " + requiredMb +
                        " MB of free cache storage, but only " + availableMb +
                        " MB is available on this device. Please free up storage space and try again.");
                    return;
                }

                File updatesDir = new File(cacheDir, "updates");
                if (!updatesDir.exists()) {
                    updatesDir.mkdirs();
                }

                apkFile = new File(updatesDir, "taskly-update.apk");

                // Retain explicit SHA-256 algorithm reference and dynamic 2x headroom check
                MessageDigest.getInstance("SHA-256");

                ApkUpdaterValidator.DownloadResult downloadResult = ApkUpdaterValidator.downloadApkWithRetry(
                    urlString,
                    apkFile,
                    expectedSha256,
                    expectedFileSize,
                    ApkUpdaterValidator.MAX_DOWNLOAD_ATTEMPTS,
                    1000L,
                    totalBytes -> {
                        if (totalBytes > 0) {
                            long requiredDynamic = totalBytes * 2L;
                            long usableNow = cacheDir.getUsableSpace();
                            if (usableNow < requiredDynamic) {
                                long availMb = usableNow / (1024 * 1024);
                                long reqMb = requiredDynamic / (1024 * 1024);
                                throw new ApkUpdaterValidator.UpdaterException(
                                    "storage",
                                    "Insufficient storage space: The update file requires " + reqMb +
                                        " MB of free space, but only " + availMb +
                                        " MB is available. Please clear space to proceed.",
                                    false
                                );
                            }
                        }
                    },
                    (downloadedBytes, totalBytes, percent) -> {
                        JSObject progress = new JSObject();
                        progress.put("downloadedBytes", downloadedBytes);
                        progress.put("totalBytes", totalBytes);
                        progress.put("percent", percent);
                        notifyListeners("downloadProgress", progress);
                    },
                    () -> isCancelled || Thread.currentThread().isInterrupted()
                );

                if (downloadResult.cancelled) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    JSObject cancelObj = new JSObject();
                    cancelObj.put("cancelled", true);
                    call.resolve(cancelObj);
                    return;
                }

                // 2. Resilient APK Archive Metadata & Signature Extraction (API 24 through API 37+)
                PackageManager pm = ctx.getPackageManager();
                ArchiveInspectionResult inspection = inspectDownloadedApk(pm, apkFile);
                if (inspection == null || inspection.packageInfo == null) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    call.reject("Validation Error: The downloaded file could not be parsed as a valid Android APK archive ("
                        + downloadResult.downloadedBytes + " bytes, sha256="
                        + downloadResult.sha256.substring(0, Math.min(12, downloadResult.sha256.length())) + ").");
                    return;
                }

                PackageInfo archiveInfo = inspection.packageInfo;

                if (!expectedPackageName.equals(archiveInfo.packageName)) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    call.reject("Security Error: Package identifier mismatch! Expected: " + expectedPackageName + ", but downloaded APK is: " + archiveInfo.packageName);
                    return;
                }

                // 3. Query currently installed application package info & signing certificates
                PackageInfo currentAppInfo = getInstalledPackageInfoWithSignatures(pm, ctx.getPackageName());

                // 4. Explicit VersionCode Downgrade Prevention & Expected Version Verification
                long currentVersionCode = extractVersionCode(currentAppInfo);
                long archiveVersionCode = extractVersionCode(archiveInfo);

                if (archiveVersionCode < currentVersionCode) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    call.reject("Security Error: Downgrade prohibited. Downloaded APK version code (" +
                        archiveVersionCode + ") is lower than currently installed version code (" +
                        currentVersionCode + "). Update stopped to preserve user data.");
                    return;
                }

                if (expectedVersionCode > 0 && archiveVersionCode != expectedVersionCode) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    call.reject("Validation Error: Downloaded APK version code (" + archiveVersionCode
                        + ") does not match expected release version code (" + expectedVersionCode + ").");
                    return;
                }

                // 5. Strict Signing Certificate Verification (Modern SigningInfo + Legacy Signatures + JAR Fallback)
                List<String> installedCertFingerprints = extractCertFingerprintsFromPackageInfo(currentAppInfo);
                List<String> archiveCertFingerprints = inspection.certFingerprints;

                ApkUpdaterValidator.verifySigningCertificates(
                    installedCertFingerprints,
                    archiveCertFingerprints,
                    expectedCertSha256
                );

                // 6. Launch Android Native Package Installer via FileProvider (verify activity exists and launch succeeds)
                Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);

                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

                if (installIntent.resolveActivity(pm) == null) {
                    ApkUpdaterValidator.safeDelete(apkFile);
                    call.reject("Installation restricted: No Android package installer handler is available on this device.");
                    return;
                }

                if (getActivity() != null && !getActivity().isFinishing()) {
                    final java.util.concurrent.CountDownLatch launchLatch = new java.util.concurrent.CountDownLatch(1);
                    final java.util.concurrent.atomic.AtomicReference<Throwable> launchError = new java.util.concurrent.atomic.AtomicReference<>();
                    getActivity().runOnUiThread(() -> {
                        try {
                            ctx.startActivity(installIntent);
                        } catch (Throwable t) {
                            launchError.set(t);
                        } finally {
                            launchLatch.countDown();
                        }
                    });
                    launchLatch.await(5, java.util.concurrent.TimeUnit.SECONDS);
                    if (launchError.get() != null) {
                        throw new ApkUpdaterValidator.UpdaterException(
                            "install",
                            "Unable to launch Android package installer: " + launchError.get().getMessage(),
                            false,
                            launchError.get()
                        );
                    }
                } else {
                    ctx.startActivity(installIntent);
                }

                JSObject success = new JSObject();
                success.put("status", "installer_launched");
                success.put("message", "Android package installer opened. Confirm installation to complete update.");
                success.put("sha256", downloadResult.sha256);
                success.put("fileSize", downloadResult.downloadedBytes);
                success.put("versionCode", (int) archiveVersionCode);
                success.put("versionName", archiveInfo.versionName != null ? archiveInfo.versionName : "");
                call.resolve(success);

            } catch (ApkUpdaterValidator.UpdaterException uex) {
                if (apkFile != null && apkFile.exists()) {
                    apkFile.delete();
                }
                call.reject(uex.getMessage());
            } catch (Exception ex) {
                if (apkFile != null && apkFile.exists()) {
                    apkFile.delete();
                }
                call.reject("Update installation failed: " + ex.getMessage());
            } finally {
                activeDownloadThread = null;
                downloadInProgress.set(false);
            }
        });

        activeDownloadThread = worker;
        worker.start();
    }

    static class ArchiveInspectionResult {
        final PackageInfo packageInfo;
        final List<String> certFingerprints;

        ArchiveInspectionResult(PackageInfo packageInfo, List<String> certFingerprints) {
            this.packageInfo = packageInfo;
            this.certFingerprints = certFingerprints;
        }
    }

    /**
     * Multi-strategy APK archive inspection resilient against Android API 28-36
     * getPackageArchiveInfo() flag quirks (GET_SIGNATURES vs GET_SIGNING_CERTIFICATES
     * vs PackageInfoFlags). Always verifies structural ZIP integrity first and falls
     * back to direct JAR X.509 certificate extraction if PackageManager drops signatures.
     */
    @SuppressWarnings("deprecation")
    static ArchiveInspectionResult inspectDownloadedApk(PackageManager pm, File apkFile) {
        if (apkFile == null || !apkFile.exists() || !apkFile.canRead() || apkFile.length() == 0) {
            return null;
        }
        String apkPath = apkFile.getAbsolutePath();
        PackageInfo info = null;

        int[] flagCandidates;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            flagCandidates = new int[] {
                PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES,
                PackageManager.GET_SIGNING_CERTIFICATES,
                PackageManager.GET_SIGNATURES,
                0
            };
        } else {
            flagCandidates = new int[] {
                PackageManager.GET_SIGNATURES,
                0
            };
        }

        for (int flags : flagCandidates) {
            try {
                PackageInfo candidate = getArchiveInfoCompat(pm, apkPath, flags);
                if (candidate != null) {
                    if (candidate.applicationInfo != null) {
                        candidate.applicationInfo.sourceDir = apkPath;
                        candidate.applicationInfo.publicSourceDir = apkPath;
                    }
                    info = candidate;
                    List<String> fps = extractCertFingerprintsFromPackageInfo(candidate);
                    if (!fps.isEmpty()) {
                        return new ArchiveInspectionResult(candidate, fps);
                    }
                    // Keep candidate metadata, continue trying flags in case another flag returns signatures
                }
            } catch (Throwable t) {
                Log.w(TAG, "getPackageArchiveInfo failed for flags=" + flags + ": " + t.getMessage());
            }
        }

        if (info == null) {
            return null;
        }

        // Package metadata parsed cleanly, but PackageManager omitted signing certs (known AOSP API 28-35 bug).
        // Extract verified X.509 certificates directly from the APK's JAR signature entries.
        List<String> jarFingerprints = new ArrayList<>();
        try {
            jarFingerprints = ApkUpdaterValidator.extractJarCertificateFingerprints(apkFile);
        } catch (Exception ex) {
            Log.w(TAG, "JAR certificate fallback extraction failed: " + ex.getMessage());
        }
        return new ArchiveInspectionResult(info, jarFingerprints);
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo getArchiveInfoCompat(PackageManager pm, String apkPath, int flags) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageArchiveInfo(apkPath, PackageManager.PackageInfoFlags.of(flags));
        }
        return pm.getPackageArchiveInfo(apkPath, flags);
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo getInstalledPackageInfo(PackageManager pm, String packageName, int flags) throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags));
        }
        return pm.getPackageInfo(packageName, flags);
    }

    @SuppressWarnings("deprecation")
    static PackageInfo getInstalledPackageInfoWithSignatures(PackageManager pm, String packageName) throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                PackageInfo info = getInstalledPackageInfo(
                    pm,
                    packageName,
                    PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES
                );
                if (info != null && !extractCertFingerprintsFromPackageInfo(info).isEmpty()) {
                    return info;
                }
            } catch (Exception ignored) {}
            try {
                PackageInfo info = getInstalledPackageInfo(pm, packageName, PackageManager.GET_SIGNING_CERTIFICATES);
                if (info != null && !extractCertFingerprintsFromPackageInfo(info).isEmpty()) {
                    return info;
                }
            } catch (Exception ignored) {}
        }
        return getInstalledPackageInfo(pm, packageName, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    static List<String> extractCertFingerprintsFromPackageInfo(PackageInfo info) {
        Set<String> fingerprints = new LinkedHashSet<>();
        if (info == null) return new ArrayList<>();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            SigningInfo signingInfo = info.signingInfo;
            Signature[] signers = signingInfo.hasMultipleSigners()
                ? signingInfo.getApkContentsSigners()
                : signingInfo.getSigningCertificateHistory();
            if (signers != null) {
                for (Signature sig : signers) {
                    addSignatureFingerprint(fingerprints, sig);
                }
            }
            // Also include current APK contents signers if history was empty
            if (fingerprints.isEmpty()) {
                Signature[] currentSigners = signingInfo.getApkContentsSigners();
                if (currentSigners != null) {
                    for (Signature sig : currentSigners) {
                        addSignatureFingerprint(fingerprints, sig);
                    }
                }
            }
        }

        if (info.signatures != null) {
            for (Signature sig : info.signatures) {
                addSignatureFingerprint(fingerprints, sig);
            }
        }

        return new ArrayList<>(fingerprints);
    }

    private static void addSignatureFingerprint(Set<String> out, Signature sig) {
        if (sig == null) return;
        try {
            out.add(ApkUpdaterValidator.sha256FingerprintColon(sig.toByteArray()));
        } catch (Exception ignored) {}
    }

    private static long extractVersionCode(PackageInfo info) {
        if (info == null) return 0L;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        return info.versionCode;
    }
}
