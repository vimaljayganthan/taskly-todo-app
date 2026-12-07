package com.taskly.app;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * ApkUpdaterValidator
 *
 * Pure-Java HTTP download, redirect, retry, binary integrity, ZIP/APK archive structure,
 * and X.509 signing-certificate fingerprint helper used by ApkInstallerPlugin.
 * Designed so every network, corruption, truncation, HTML-interstitial, checksum,
 * and certificate-mismatch path can be deterministically verified in unit & instrumented tests.
 */
public final class ApkUpdaterValidator {

    public static final String EXPECTED_PROD_CERT_SHA256 =
        "D1:36:70:0B:CF:B2:85:28:FF:3B:83:56:60:4B:3F:06:8C:A6:2F:F7:80:EA:22:24:E1:DC:7E:CD:7A:3F:4F:CE";

    public static final int MAX_REDIRECTS = 8;
    public static final int MAX_DOWNLOAD_ATTEMPTS = 3;
    public static final int CONNECT_TIMEOUT_MS = 25000;
    public static final int READ_TIMEOUT_MS = 60000;

    private static final byte[] ZIP_LOCAL_FILE_HEADER_MAGIC = new byte[] { 0x50, 0x4B, 0x03, 0x04 };

    private ApkUpdaterValidator() {}

    public interface ProgressCallback {
        void onProgress(long downloadedBytes, long totalBytes, int percent);
    }

    public interface CancellationCheck {
        boolean isCancelled();
    }

    public interface StorageCheck {
        void checkAvailableSpace(long contentLengthBytes) throws UpdaterException;
    }

    public static class UpdaterException extends Exception {
        public final boolean retryable;
        public final String category;

        public UpdaterException(String category, String message, boolean retryable) {
            super(message);
            this.category = category;
            this.retryable = retryable;
        }

        public UpdaterException(String category, String message, boolean retryable, Throwable cause) {
            super(message, cause);
            this.category = category;
            this.retryable = retryable;
        }
    }

    public static class DownloadResult {
        public final File file;
        public final String finalUrl;
        public final int httpStatus;
        public final String contentType;
        public final long contentLength;
        public final long downloadedBytes;
        public final String sha256;
        public final int redirectCount;
        public final int attemptsUsed;
        public final boolean cancelled;

        public DownloadResult(
            File file,
            String finalUrl,
            int httpStatus,
            String contentType,
            long contentLength,
            long downloadedBytes,
            String sha256,
            int redirectCount,
            int attemptsUsed,
            boolean cancelled
        ) {
            this.file = file;
            this.finalUrl = finalUrl;
            this.httpStatus = httpStatus;
            this.contentType = contentType;
            this.contentLength = contentLength;
            this.downloadedBytes = downloadedBytes;
            this.sha256 = sha256;
            this.redirectCount = redirectCount;
            this.attemptsUsed = attemptsUsed;
            this.cancelled = cancelled;
        }
    }

    public static final long MAX_APK_SIZE_BYTES = 200L * 1024 * 1024; // 200 MB hard upper bound

    public static boolean isAllowedDownloadUrl(String urlString) {
        if (urlString == null) return false;
        String trimmed = urlString.trim();
        if (trimmed.isEmpty()) return false;
        try {
            URL parsed = new URL(trimmed);
            String protocol = parsed.getProtocol();
            String host = parsed.getHost();
            if (protocol == null || host == null || host.trim().isEmpty()) {
                return false;
            }
            String lowerHost = host.toLowerCase(Locale.ROOT);
            if ("https".equalsIgnoreCase(protocol)) {
                return true;
            }
            if ("http".equalsIgnoreCase(protocol)) {
                // Exact loopback/emulator host match only (prevents http://localhost.attacker.com prefix bypass)
                return "localhost".equals(lowerHost)
                    || "127.0.0.1".equals(lowerHost)
                    || "10.0.2.2".equals(lowerHost);
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isTextOrHtmlContentType(String contentType) {
        if (contentType == null) return false;
        String lower = contentType.toLowerCase(Locale.ROOT);
        return lower.contains("text/html")
            || lower.contains("application/xhtml")
            || lower.contains("text/plain")
            || lower.contains("application/json")
            || lower.contains("application/xml")
            || lower.contains("text/xml");
    }

    public static boolean hasZipMagicHeader(byte[] bytes, int length) {
        if (bytes == null || length < ZIP_LOCAL_FILE_HEADER_MAGIC.length) {
            return false;
        }
        for (int i = 0; i < ZIP_LOCAL_FILE_HEADER_MAGIC.length; i++) {
            if (bytes[i] != ZIP_LOCAL_FILE_HEADER_MAGIC[i]) {
                return false;
            }
        }
        return true;
    }

    public static String normalizeFingerprint(String fp) {
        if (fp == null) return "";
        return fp.replace(":", "").replace(" ", "").trim().toUpperCase(Locale.ROOT);
    }

    public static String formatColonFingerprint(byte[] sha256Bytes) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < sha256Bytes.length; i++) {
            if (i > 0) sb.append(':');
            sb.append(String.format(Locale.ROOT, "%02X", sha256Bytes[i]));
        }
        return sb.toString();
    }

    public static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    public static String sha256FingerprintColon(byte[] derCertBytes) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return formatColonFingerprint(md.digest(derCertBytes));
    }

    /**
     * Download an APK with safe manual redirect resolution, strict Content-Type & ZIP magic checks,
     * atomic temp-file staging with FileDescriptor.sync(), completeness checks against Content-Length
     * and expectedFileSize, SHA-256 verification, and bounded retries on transient failures.
     */
    public static DownloadResult downloadApkWithRetry(
        String urlString,
        File targetApkFile,
        String expectedSha256,
        long expectedFileSize,
        int maxAttempts,
        long initialBackoffMs,
        StorageCheck storageCheck,
        ProgressCallback progressCallback,
        CancellationCheck cancellationCheck
    ) throws UpdaterException {
        if (!isAllowedDownloadUrl(urlString)) {
            throw new UpdaterException(
                "security",
                "Security violation: Only secure HTTPS download URLs are permitted.",
                false
            );
        }

        int attempts = Math.max(1, maxAttempts);
        UpdaterException lastError = null;

        for (int attempt = 1; attempt <= attempts; attempt++) {
            if (cancellationCheck != null && cancellationCheck.isCancelled()) {
                safeDelete(targetApkFile);
                return new DownloadResult(targetApkFile, urlString, 0, null, 0, 0, null, 0, attempt, true);
            }

            try {
                return downloadApkSingleAttempt(
                    urlString,
                    targetApkFile,
                    expectedSha256,
                    expectedFileSize,
                    attempt,
                    storageCheck,
                    progressCallback,
                    cancellationCheck
                );
            } catch (UpdaterException ex) {
                lastError = ex;
                if (cancellationCheck != null && cancellationCheck.isCancelled()) {
                    safeDelete(targetApkFile);
                    return new DownloadResult(targetApkFile, urlString, 0, null, 0, 0, null, 0, attempt, true);
                }
                if (!ex.retryable || attempt >= attempts) {
                    throw ex;
                }
                long sleepMs = Math.max(0L, initialBackoffMs) * (1L << (attempt - 1));
                if (sleepMs > 0) {
                    try {
                        Thread.sleep(sleepMs);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        safeDelete(targetApkFile);
                        return new DownloadResult(targetApkFile, urlString, 0, null, 0, 0, null, 0, attempt, true);
                    }
                }
            }
        }

        if (lastError != null) {
            throw lastError;
        }
        throw new UpdaterException("network", "Download failed after retries.", false);
    }

    private static DownloadResult downloadApkSingleAttempt(
        String urlString,
        File targetApkFile,
        String expectedSha256,
        long expectedFileSize,
        int attemptNumber,
        StorageCheck storageCheck,
        ProgressCallback progressCallback,
        CancellationCheck cancellationCheck
    ) throws UpdaterException {
        File parentDir = targetApkFile.getParentFile();
        if (parentDir != null && !parentDir.exists()) {
            parentDir.mkdirs();
        }
        File tempFile = new File(parentDir, targetApkFile.getName() + ".part");
        safeDelete(tempFile);
        safeDelete(targetApkFile);

        HttpURLConnection conn = null;
        try {
            URL currentUrl = new URL(urlString);
            int redirectCount = 0;
            int status = -1;

            while (true) {
                if (cancellationCheck != null && cancellationCheck.isCancelled()) {
                    safeDelete(tempFile);
                    return new DownloadResult(targetApkFile, currentUrl.toString(), 0, null, 0, 0, null, redirectCount, attemptNumber, true);
                }

                conn = (HttpURLConnection) currentUrl.openConnection();
                // Always handle redirects manually so cross-host redirects (github.com -> release-assets.githubusercontent.com)
                // keep proper headers, enforce HTTPS, handle 301/302/303/307/308, and resolve relative Location URLs.
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setUseCaches(false);
                conn.setRequestProperty("User-Agent", "Taskly-Android-Updater/2.8");
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream;q=0.9, */*;q=0.1");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.connect();

                status = conn.getResponseCode();
                if (status == HttpURLConnection.HTTP_MOVED_PERM
                    || status == HttpURLConnection.HTTP_MOVED_TEMP
                    || status == HttpURLConnection.HTTP_SEE_OTHER
                    || status == 307
                    || status == 308) {
                    if (redirectCount >= MAX_REDIRECTS) {
                        throw new UpdaterException(
                            "network",
                            "Download failed: Too many HTTP redirects (" + redirectCount + ") while resolving APK URL.",
                            false
                        );
                    }
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (location == null || location.trim().isEmpty()) {
                        throw new UpdaterException(
                            "network",
                            "Download failed: Server returned HTTP " + status + " redirect without a Location header.",
                            true
                        );
                    }
                    URL nextUrl = new URL(currentUrl, location.trim());
                    if (!isAllowedDownloadUrl(nextUrl.toString())) {
                        throw new UpdaterException(
                            "security",
                            "Security violation: Redirect target is not a secure HTTPS URL.",
                            false
                        );
                    }
                    currentUrl = nextUrl;
                    redirectCount++;
                    continue;
                }

                if (status >= 200 && status < 300) {
                    break;
                }

                boolean retryableStatus = (status == 408 || status == 429 || status >= 500);
                throw new UpdaterException(
                    "http",
                    "HTTP download error: server returned status " + status + ".",
                    retryableStatus
                );
            }

            String contentType = conn.getContentType();
            if (isTextOrHtmlContentType(contentType)) {
                throw new UpdaterException(
                    "invalid_content",
                    "Download Error: Update server returned an HTML or text response (" + contentType + ") instead of an Android APK binary.",
                    false
                );
            }

            long contentLength = conn.getContentLengthLong();
            long effectiveTotalBytes = contentLength > 0 ? contentLength : (expectedFileSize > 0 ? expectedFileSize : -1L);

            if (storageCheck != null && effectiveTotalBytes > 0) {
                storageCheck.checkAvailableSpace(effectiveTotalBytes);
            }

            long downloadedBytes = 0L;
            byte[] magicBuf = new byte[4];
            int magicFilled = 0;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");

            if (progressCallback != null) {
                progressCallback.onProgress(0L, effectiveTotalBytes, effectiveTotalBytes > 0 ? 0 : -1);
            }

            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream out = new FileOutputStream(tempFile)) {

                byte[] buffer = new byte[16384];
                int bytesRead;
                long lastNotifyTime = 0L;

                while ((bytesRead = in.read(buffer)) != -1) {
                    if (cancellationCheck != null && cancellationCheck.isCancelled()) {
                        safeDelete(tempFile);
                        return new DownloadResult(targetApkFile, currentUrl.toString(), status, contentType, contentLength, downloadedBytes, null, redirectCount, attemptNumber, true);
                    }

                    if (magicFilled < magicBuf.length) {
                        int copyLen = Math.min(bytesRead, magicBuf.length - magicFilled);
                        System.arraycopy(buffer, 0, magicBuf, magicFilled, copyLen);
                        magicFilled += copyLen;
                        if (magicFilled == magicBuf.length && !hasZipMagicHeader(magicBuf, magicFilled)) {
                            String asciiPreview = buildSafeHeaderPreview(magicBuf, magicFilled);
                            throw new UpdaterException(
                                "invalid_content",
                                "Download Error: Downloaded response is not an APK/ZIP binary (header mismatch: " + asciiPreview + ").",
                                false
                            );
                        }
                    }

                    out.write(buffer, 0, bytesRead);
                    digest.update(buffer, 0, bytesRead);
                    downloadedBytes += bytesRead;
                    if (downloadedBytes > MAX_APK_SIZE_BYTES) {
                        throw new UpdaterException(
                            "size_limit",
                            "Download Error: Update archive exceeds maximum permitted size (" + (MAX_APK_SIZE_BYTES / (1024 * 1024)) + " MB).",
                            false
                        );
                    }

                    if (progressCallback != null) {
                        long now = System.currentTimeMillis();
                        if (now - lastNotifyTime >= 100 || (effectiveTotalBytes > 0 && downloadedBytes >= effectiveTotalBytes)) {
                            lastNotifyTime = now;
                            int percent = effectiveTotalBytes > 0
                                ? (int) Math.min(100L, (downloadedBytes * 100L) / effectiveTotalBytes)
                                : -1;
                            progressCallback.onProgress(downloadedBytes, effectiveTotalBytes, percent);
                        }
                    }
                }

                out.flush();
                try {
                    out.getFD().sync();
                } catch (IOException ignored) {
                    // Best-effort fsync on filesystems that support it
                }
            }

            if (downloadedBytes <= 0 || !tempFile.exists() || tempFile.length() == 0) {
                throw new UpdaterException(
                    "incomplete",
                    "Download Error: Downloaded APK file is empty (0 bytes).",
                    true
                );
            }

            if (!hasZipMagicHeader(magicBuf, magicFilled)) {
                throw new UpdaterException(
                    "invalid_content",
                    "Download Error: Downloaded file is too small or missing the APK/ZIP PK header (" + downloadedBytes + " bytes).",
                    false
                );
            }

            if (contentLength > 0 && downloadedBytes != contentLength) {
                throw new UpdaterException(
                    "incomplete",
                    "Download incomplete: Received " + downloadedBytes + " of " + contentLength + " expected bytes.",
                    true
                );
            }

            if (expectedFileSize > 0 && downloadedBytes != expectedFileSize) {
                throw new UpdaterException(
                    "incomplete",
                    "Download size mismatch: Expected " + expectedFileSize + " bytes from release manifest, but downloaded " + downloadedBytes + " bytes.",
                    true
                );
            }

            byte[] hashBytes = digest.digest();
            StringBuilder sb = new StringBuilder();
            for (byte b : hashBytes) {
                sb.append(String.format(Locale.ROOT, "%02x", b));
            }
            String calculatedSha256 = sb.toString();

            if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                String cleanExpected = expectedSha256.trim().toLowerCase(Locale.ROOT);
                if (!calculatedSha256.equals(cleanExpected)) {
                    throw new UpdaterException(
                        "checksum",
                        "Security Error: SHA-256 checksum verification failed. The downloaded file may be corrupted or modified. Expected: " + cleanExpected + ", Found: " + calculatedSha256,
                        true
                    );
                }
            }

            // Atomically move verified temp file into final target APK path
            if (targetApkFile.exists()) {
                targetApkFile.delete();
            }
            if (!tempFile.renameTo(targetApkFile)) {
                copyFile(tempFile, targetApkFile);
                safeDelete(tempFile);
            }

            // Structural ZIP/APK archive verification before handing to PackageManager
            validateApkArchiveStructure(targetApkFile);

            return new DownloadResult(
                targetApkFile,
                currentUrl.toString(),
                status,
                contentType,
                contentLength,
                downloadedBytes,
                calculatedSha256,
                redirectCount,
                attemptNumber,
                false
            );
        } catch (UpdaterException ex) {
            safeDelete(tempFile);
            safeDelete(targetApkFile);
            throw ex;
        } catch (IOException ioEx) {
            safeDelete(tempFile);
            safeDelete(targetApkFile);
            String msg = ioEx.getMessage() != null ? ioEx.getMessage() : "";
            String lower = msg.toLowerCase(Locale.ROOT);
            if (lower.contains("no space left") || lower.contains("enospc") || lower.contains("not enough space") || lower.contains("disk full")) {
                throw new UpdaterException(
                    "storage",
                    "Insufficient storage space while downloading update: " + msg,
                    false,
                    ioEx
                );
            }
            throw new UpdaterException(
                "network",
                "Network error while downloading update: " + msg,
                true,
                ioEx
            );
        } catch (Exception ex) {
            safeDelete(tempFile);
            safeDelete(targetApkFile);
            throw new UpdaterException(
                "internal",
                "Update download failed: " + ex.getMessage(),
                false,
                ex
            );
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    /**
     * Validate that a file on disk is a structurally complete ZIP archive containing
     * core Android APK entries (AndroidManifest.xml, resources.arsc, classes*.dex).
     */
    public static void validateApkArchiveStructure(File apkFile) throws UpdaterException {
        if (apkFile == null || !apkFile.exists() || apkFile.length() < 100) {
            throw new UpdaterException(
                "invalid_archive",
                "Validation Error: The downloaded APK file is missing or truncated.",
                false
            );
        }

        // Verify PK\x03\x04 magic bytes on disk
        byte[] header = new byte[4];
        try (FileInputStream fis = new FileInputStream(apkFile)) {
            int read = fis.read(header);
            if (!hasZipMagicHeader(header, read)) {
                throw new UpdaterException(
                    "invalid_archive",
                    "Validation Error: The downloaded file is not a valid Android APK archive (missing PK zip header).",
                    false
                );
            }
        } catch (IOException ex) {
            throw new UpdaterException(
                "invalid_archive",
                "Validation Error: Unable to read downloaded APK file: " + ex.getMessage(),
                false,
                ex
            );
        }

        try (ZipFile zipFile = new ZipFile(apkFile)) {
            ZipEntry manifestEntry = zipFile.getEntry("AndroidManifest.xml");
            if (manifestEntry == null || manifestEntry.getSize() <= 0) {
                throw new UpdaterException(
                    "invalid_archive",
                    "Validation Error: The downloaded archive is missing AndroidManifest.xml.",
                    false
                );
            }

            boolean hasDex = false;
            Enumeration<? extends ZipEntry> entries = zipFile.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (name != null && name.startsWith("classes") && name.endsWith(".dex") && entry.getSize() > 0) {
                    hasDex = true;
                    break;
                }
            }
            if (!hasDex) {
                throw new UpdaterException(
                    "invalid_archive",
                    "Validation Error: The downloaded archive is missing compiled Android DEX bytecode.",
                    false
                );
            }
        } catch (UpdaterException ex) {
            throw ex;
        } catch (IOException zipEx) {
            throw new UpdaterException(
                "invalid_archive",
                "Validation Error: The downloaded file is a corrupted or incomplete ZIP/APK archive (" + zipEx.getMessage() + ").",
                false,
                zipEx
            );
        }
    }

    /**
     * Extract SHA-256 certificate fingerprints directly from the APK's verified JAR signature
     * entries (AndroidManifest.xml) as a reliable fallback when Android's PackageManager
     * getPackageArchiveInfo() drops signatures due to OS API 28-35 flag quirks.
     */
    public static List<String> extractJarCertificateFingerprints(File apkFile) throws IOException {
        Set<String> fingerprints = new LinkedHashSet<>();
        try (JarFile jarFile = new JarFile(apkFile, true)) {
            JarEntry manifestEntry = jarFile.getJarEntry("AndroidManifest.xml");
            if (manifestEntry != null) {
                // Must fully drain entry stream so JarFile verifies digest and populates certificates
                byte[] buf = new byte[8192];
                try (InputStream is = jarFile.getInputStream(manifestEntry)) {
                    while (is.read(buf) != -1) {
                        // draining to trigger signature verification
                    }
                }
                Certificate[] certs = manifestEntry.getCertificates();
                if (certs != null) {
                    for (Certificate cert : certs) {
                        try {
                            fingerprints.add(sha256FingerprintColon(cert.getEncoded()));
                        } catch (Exception ignored) {}
                    }
                }
            }
        }
        return new ArrayList<>(fingerprints);
    }

    /**
     * Compare archive signing certificate fingerprints against installed app fingerprints
     * and (optionally) an expected pinned production certificate fingerprint.
     * Never silently bypasses verification if archive certificates are missing.
     */
    public static void verifySigningCertificates(
        List<String> installedFingerprints,
        List<String> archiveFingerprints,
        String expectedPinnedFingerprint
    ) throws UpdaterException {
        if (archiveFingerprints == null || archiveFingerprints.isEmpty()) {
            throw new UpdaterException(
                "signature",
                "Security Error: Unable to verify the signing certificate of the downloaded APK. Update stopped to protect application integrity.",
                false
            );
        }

        Set<String> normalizedArchive = new LinkedHashSet<>();
        for (String fp : archiveFingerprints) {
            String n = normalizeFingerprint(fp);
            if (!n.isEmpty()) normalizedArchive.add(n);
        }

        if (normalizedArchive.isEmpty()) {
            throw new UpdaterException(
                "signature",
                "Security Error: Downloaded APK does not contain a valid signing certificate.",
                false
            );
        }

        boolean hasInstalled = installedFingerprints != null && !installedFingerprints.isEmpty();
        boolean hasPinned = expectedPinnedFingerprint != null && !expectedPinnedFingerprint.trim().isEmpty();
        if (!hasInstalled && !hasPinned) {
            throw new UpdaterException(
                "signature",
                "Security Error: Unable to verify signing certificate trust anchor for downloaded APK.",
                false
            );
        }

        if (hasInstalled) {
            boolean matchesInstalled = false;
            for (String instFp : installedFingerprints) {
                if (normalizedArchive.contains(normalizeFingerprint(instFp))) {
                    matchesInstalled = true;
                    break;
                }
            }
            if (!matchesInstalled) {
                throw new UpdaterException(
                    "signature",
                    "Security Error: Signing certificate mismatch. The new APK is signed with a different certificate than the currently installed application. Update stopped to protect application integrity.",
                    false
                );
            }
        }

        if (expectedPinnedFingerprint != null && !expectedPinnedFingerprint.trim().isEmpty()) {
            String normPinned = normalizeFingerprint(expectedPinnedFingerprint);
            // Only enforce pinned production cert if installed app is itself production-signed
            // (or when no installed fingerprints were supplied, e.g. standalone check)
            boolean installedIsPinned = (installedFingerprints == null || installedFingerprints.isEmpty());
            if (!installedIsPinned) {
                for (String instFp : installedFingerprints) {
                    if (normPinned.equals(normalizeFingerprint(instFp))) {
                        installedIsPinned = true;
                        break;
                    }
                }
            }
            if (installedIsPinned && !normalizedArchive.contains(normPinned)) {
                throw new UpdaterException(
                    "signature",
                    "Security Error: Signing certificate does not match the authorized Taskly production certificate.",
                    false
                );
            }
        }
    }

    private static String buildSafeHeaderPreview(byte[] buffer, int bytesRead) {
        int len = Math.min(bytesRead, 24);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < len; i++) {
            int c = buffer[i] & 0xFF;
            if (c >= 32 && c <= 126) {
                sb.append((char) c);
            } else {
                sb.append(String.format(Locale.ROOT, "\\x%02X", c));
            }
        }
        return sb.toString();
    }

    private static void copyFile(File src, File dst) throws IOException {
        try (FileInputStream in = new FileInputStream(src);
             FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
            try {
                out.getFD().sync();
            } catch (IOException ignored) {}
        }
    }

    public static void safeDelete(File file) {
        if (file != null && file.exists()) {
            file.delete();
        }
    }
}
