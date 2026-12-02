package com.taskly.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.util.Collections;

/**
 * End-to-end Android emulator verification for Taskly's hardened in-app APK updater.
 * Exercises live HTTPS download from GitHub Releases (with 302 redirect to CDN),
 * SHA-256 verification, ZIP/APK structural verification, multi-flag PackageManager
 * archive parsing, package ID validation, and signing certificate verification.
 */
@RunWith(AndroidJUnit4.class)
public class ApkUpdaterInstrumentedTest {

    private static final String BUILD_21_URL =
        "https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.8.0-b21/taskly-v2.8.0.apk";
    private static final String BUILD_21_SHA256 =
        "6e953d24349586fb9fbd760df4b72ccf8b39c996ce148fe2ff4b7f76acbedb22";
    private static final long BUILD_21_SIZE = 19211455L;

    @Test
    public void liveBuild21ApkDownloadsRedirectsAndValidatesOnAndroid() throws Exception {
        Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File targetApk = new File(new File(ctx.getCacheDir(), "updates"), "instrumented-b21.apk");

        try {
            ApkUpdaterValidator.DownloadResult res = ApkUpdaterValidator.downloadApkWithRetry(
                BUILD_21_URL,
                targetApk,
                BUILD_21_SHA256,
                BUILD_21_SIZE,
                3,
                500L,
                null,
                null,
                null
            );

            assertFalse(res.cancelled);
            assertEquals(200, res.httpStatus);
            assertTrue("Expected at least 1 GitHub redirect hop", res.redirectCount >= 1);
            assertEquals(BUILD_21_SIZE, res.downloadedBytes);
            assertEquals(BUILD_21_SHA256, res.sha256);
            assertTrue(targetApk.exists());

            PackageManager pm = ctx.getPackageManager();
            ApkInstallerPlugin.ArchiveInspectionResult inspection =
                ApkInstallerPlugin.inspectDownloadedApk(pm, targetApk);

            assertNotNull("Archive inspection must succeed on valid Build 21 APK", inspection);
            assertNotNull("PackageInfo must be non-null", inspection.packageInfo);
            assertEquals("com.taskly.app", inspection.packageInfo.packageName);
            long vc = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? inspection.packageInfo.getLongVersionCode()
                : inspection.packageInfo.versionCode;
            assertEquals(210L, vc);
            assertEquals("2.8.0", inspection.packageInfo.versionName);
            assertFalse("Signing certificate fingerprint must be extracted", inspection.certFingerprints.isEmpty());

            // Must match authorized production certificate
            ApkUpdaterValidator.verifySigningCertificates(
                Collections.singletonList(ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256),
                inspection.certFingerprints,
                ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256
            );

            // Must reject incorrect certificate
            try {
                ApkUpdaterValidator.verifySigningCertificates(
                    Collections.singletonList("00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF"),
                    inspection.certFingerprints,
                    ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256
                );
                fail("Expected signing certificate mismatch to be rejected");
            } catch (ApkUpdaterValidator.UpdaterException expected) {
                assertEquals("signature", expected.category);
            }
        } finally {
            ApkUpdaterValidator.safeDelete(targetApk);
        }
    }
}
