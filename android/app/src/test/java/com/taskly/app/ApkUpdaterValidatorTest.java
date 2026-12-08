package com.taskly.app;

import static org.junit.Assert.*;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

public class ApkUpdaterValidatorTest {

    @Rule
    public TemporaryFolder tmpFolder = new TemporaryFolder();

    private interface RouteHandler {
        void handle(OutputStream out) throws Exception;
    }

    private ServerSocket serverSocket;
    private Thread serverThread;
    private volatile boolean running;
    private int port;
    private final Map<String, RouteHandler> routes = new ConcurrentHashMap<>();
    private byte[] syntheticValidApkBytes;
    private String syntheticValidApkSha256;

    @Before
    public void setUp() throws Exception {
        File sample = tmpFolder.newFile("sample-valid.apk");
        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(sample))) {
            zos.putNextEntry(new ZipEntry("AndroidManifest.xml"));
            zos.write("BINARY_MANIFEST_PLACEHOLDER_CONTENT".getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
            zos.putNextEntry(new ZipEntry("resources.arsc"));
            zos.write("RESOURCES_TABLE_PLACEHOLDER".getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
            zos.putNextEntry(new ZipEntry("classes.dex"));
            zos.write("dex\n035\0PLACEHOLDER_DEX_BYTES".getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
        }
        syntheticValidApkBytes = Files.readAllBytes(sample.toPath());
        syntheticValidApkSha256 = ApkUpdaterValidator.sha256Hex(syntheticValidApkBytes);

        serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        port = serverSocket.getLocalPort();
        running = true;
        serverThread = new Thread(() -> {
            while (running) {
                try (Socket client = serverSocket.accept()) {
                    BufferedReader reader = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8));
                    String reqLine = reader.readLine();
                    if (reqLine == null) continue;
                    String[] parts = reqLine.split(" ");
                    String path = parts.length >= 2 ? parts[1] : "/";
                    String line;
                    while ((line = reader.readLine()) != null && !line.isEmpty()) {
                        // consume headers
                    }
                    OutputStream out = client.getOutputStream();
                    RouteHandler handler = routes.get(path);
                    if (handler != null) {
                        handler.handle(out);
                    } else {
                        writeResponse(out, 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8));
                    }
                    out.flush();
                } catch (Exception ignored) {
                }
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();
    }

    @After
    public void tearDown() throws Exception {
        running = false;
        if (serverSocket != null) {
            serverSocket.close();
        }
    }

    private String baseUrl() {
        return "http://127.0.0.1:" + port;
    }

    private static void writeResponse(OutputStream out, int status, String contentType, byte[] body) throws Exception {
        StringBuilder hdr = new StringBuilder();
        hdr.append("HTTP/1.1 ").append(status).append(" OK\r\n");
        if (contentType != null) {
            hdr.append("Content-Type: ").append(contentType).append("\r\n");
        }
        hdr.append("Content-Length: ").append(body.length).append("\r\n");
        hdr.append("Connection: close\r\n\r\n");
        out.write(hdr.toString().getBytes(StandardCharsets.UTF_8));
        if (body.length > 0) {
            out.write(body);
        }
    }

    private static void writeRedirect(OutputStream out, int status, String location) throws Exception {
        String hdr = "HTTP/1.1 " + status + " Found\r\n"
            + "Location: " + location + "\r\n"
            + "Content-Length: 0\r\n"
            + "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void validApkThroughRedirectDownloadsAndVerifiesCleanly() throws Exception {
        routes.put("/releases/download/v2.8.0-b21/taskly-v2.8.0.apk",
            out -> writeRedirect(out, 302, baseUrl() + "/cdn/taskly-v2.8.0.apk"));
        routes.put("/cdn/taskly-v2.8.0.apk",
            out -> writeResponse(out, 200, "application/vnd.android.package-archive", syntheticValidApkBytes));

        File target = new File(tmpFolder.getRoot(), "updates/valid.apk");
        ApkUpdaterValidator.DownloadResult res = ApkUpdaterValidator.downloadApkWithRetry(
            baseUrl() + "/releases/download/v2.8.0-b21/taskly-v2.8.0.apk",
            target,
            syntheticValidApkSha256,
            syntheticValidApkBytes.length,
            3,
            10L,
            null,
            null,
            null
        );

        assertFalse(res.cancelled);
        assertEquals(200, res.httpStatus);
        assertEquals(1, res.redirectCount);
        assertEquals(1, res.attemptsUsed);
        assertEquals(syntheticValidApkBytes.length, res.downloadedBytes);
        assertEquals(syntheticValidApkSha256, res.sha256);
        assertTrue(target.exists());
        assertFalse(new File(target.getParentFile(), target.getName() + ".part").exists());
    }

    @Test
    public void htmlErrorPageWithHttp200IsRejectedImmediatelyAndCleanedUp() throws Exception {
        byte[] html = "<!DOCTYPE html><html><body>GitHub Rate Limit / Captive Portal</body></html>".getBytes(StandardCharsets.UTF_8);
        routes.put("/html-200.apk", out -> writeResponse(out, 200, "text/html; charset=utf-8", html));

        File target = new File(tmpFolder.getRoot(), "updates/html.apk");
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/html-200.apk", target, null, 0L, 2, 10L, null, null, null
            );
            fail("Expected HTML response to be rejected");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("invalid_content", ex.category);
            assertTrue(ex.getMessage().contains("HTML or text response"));
            assertFalse(target.exists());
        }
    }

    @Test
    public void spoofedBinaryContentTypeContainingHtmlIsRejectedByZipMagicCheck() throws Exception {
        byte[] html = "<html><body>Error Page</body></html>".getBytes(StandardCharsets.UTF_8);
        routes.put("/spoofed-html.apk", out -> writeResponse(out, 200, "application/octet-stream", html));

        File target = new File(tmpFolder.getRoot(), "updates/spoofed.apk");
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/spoofed-html.apk", target, null, 0L, 2, 10L, null, null, null
            );
            fail("Expected non-PK header response to be rejected");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("invalid_content", ex.category);
            assertTrue(ex.getMessage().contains("not an APK/ZIP binary"));
            assertFalse(target.exists());
        }
    }

    @Test
    public void emptyResponseIsRejectedAndDoesNotLeaveFile() throws Exception {
        routes.put("/empty.apk", out -> writeResponse(out, 200, "application/vnd.android.package-archive", new byte[0]));

        File target = new File(tmpFolder.getRoot(), "updates/empty.apk");
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/empty.apk", target, null, 0L, 1, 10L, null, null, null
            );
            fail("Expected empty response to be rejected");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("incomplete", ex.category);
            assertTrue(ex.getMessage().contains("empty"));
            assertFalse(target.exists());
        }
    }

    @Test
    public void truncatedOrInterruptedApkIsRejectedAndNeverLeftOnDisk() throws Exception {
        byte[] truncated = Arrays.copyOf(syntheticValidApkBytes, syntheticValidApkBytes.length / 2);
        routes.put("/truncated.apk", out -> writeResponse(out, 200, "application/vnd.android.package-archive", truncated));

        // 1. Mid-stream interrupted connection (declares full Content-Length, cuts TCP halfway)
        routes.put("/interrupted.apk", out -> {
            String hdr = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: application/vnd.android.package-archive\r\n"
                + "Content-Length: " + syntheticValidApkBytes.length + "\r\n"
                + "Connection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.UTF_8));
            out.write(syntheticValidApkBytes, 0, 48);
        });

        File target = new File(tmpFolder.getRoot(), "updates/truncated.apk");
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/interrupted.apk", target, null, syntheticValidApkBytes.length, 1, 10L, null, null, null
            );
            fail("Expected interrupted stream to fail completeness validation");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("incomplete", ex.category);
            assertTrue(ex.getMessage().contains("Download incomplete"));
            assertFalse(target.exists());
        }

        // 2. Manifest expectedFileSize mismatch
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/truncated.apk", target, null, syntheticValidApkBytes.length, 1, 10L, null, null, null
            );
            fail("Expected truncated APK to fail size validation");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("incomplete", ex.category);
            assertTrue(ex.getMessage().contains("Download size mismatch"));
            assertFalse(target.exists());
        }

        // 3. Truncated ZIP without expectedFileSize (caught by ZipFile structural check)
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/truncated.apk", target, null, 0L, 1, 10L, null, null, null
            );
            fail("Expected truncated ZIP without EOCD to fail ZIP structure validation");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("invalid_archive", ex.category);
            assertFalse(target.exists());
        }
    }

    @Test
    public void checksumMismatchRejectsAndDeletesFile() throws Exception {
        routes.put("/mismatch.apk", out -> writeResponse(out, 200, "application/vnd.android.package-archive", syntheticValidApkBytes));

        File target = new File(tmpFolder.getRoot(), "updates/mismatch.apk");
        String wrongSha = "0000000000000000000000000000000000000000000000000000000000000000";
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/mismatch.apk", target, wrongSha, syntheticValidApkBytes.length, 1, 10L, null, null, null
            );
            fail("Expected SHA-256 mismatch to throw");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("checksum", ex.category);
            assertTrue(ex.getMessage().contains("SHA-256 checksum verification failed"));
            assertFalse(target.exists());
        }
    }

    @Test
    public void transientNetworkErrorsAnd503RecoverAutomaticallyViaRetry() throws Exception {
        AtomicInteger callCount = new AtomicInteger(0);
        routes.put("/flaky.apk", out -> {
            int n = callCount.incrementAndGet();
            if (n == 1) {
                writeResponse(out, 503, "text/plain", "Service Unavailable".getBytes(StandardCharsets.UTF_8));
                return;
            }
            if (n == 2) {
                String hdr = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: application/vnd.android.package-archive\r\n"
                    + "Content-Length: " + syntheticValidApkBytes.length + "\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.UTF_8));
                out.write(syntheticValidApkBytes, 0, 32);
                return;
            }
            writeResponse(out, 200, "application/vnd.android.package-archive", syntheticValidApkBytes);
        });

        File target = new File(tmpFolder.getRoot(), "updates/flaky.apk");
        ApkUpdaterValidator.DownloadResult res = ApkUpdaterValidator.downloadApkWithRetry(
            baseUrl() + "/flaky.apk",
            target,
            syntheticValidApkSha256,
            syntheticValidApkBytes.length,
            3,
            10L,
            null,
            null,
            null
        );

        assertEquals(3, callCount.get());
        assertEquals(3, res.attemptsUsed);
        assertEquals(syntheticValidApkSha256, res.sha256);
        assertTrue(target.exists());
    }

    @Test
    public void signingCertificateVerificationRejectsMismatchAndEmptyAndAcceptsMatch() throws Exception {
        String prodFp = ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256;
        String wrongFp = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";

        ApkUpdaterValidator.verifySigningCertificates(
            Collections.singletonList(prodFp),
            Collections.singletonList(prodFp),
            prodFp
        );

        try {
            ApkUpdaterValidator.verifySigningCertificates(
                Collections.singletonList(prodFp),
                Collections.singletonList(wrongFp),
                prodFp
            );
            fail("Expected signing certificate mismatch to fail");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("signature", ex.category);
            assertTrue(ex.getMessage().contains("Signing certificate mismatch"));
        }

        try {
            ApkUpdaterValidator.verifySigningCertificates(
                Collections.singletonList(prodFp),
                Collections.emptyList(),
                prodFp
            );
            fail("Expected missing archive signing cert to fail");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("signature", ex.category);
            assertTrue(ex.getMessage().contains("Unable to verify the signing certificate"));
        }
    }

    @Test
    public void realPublishedBuild21ApkPassesZipAndJarCertificateVerification() throws Exception {
        File realBuild21Apk = new File("../../releases/taskly-v2.8.0.apk");
        if (!realBuild21Apk.exists()) {
            realBuild21Apk = new File("../releases/taskly-v2.8.0.apk");
        }
        if (!realBuild21Apk.exists()) {
            realBuild21Apk = new File("releases/taskly-v2.8.0.apk");
        }
        assertTrue("Expected releases/taskly-v2.8.0.apk to exist for verification", realBuild21Apk.exists());

        ApkUpdaterValidator.validateApkArchiveStructure(realBuild21Apk);
        List<String> jarFps = ApkUpdaterValidator.extractJarCertificateFingerprints(realBuild21Apk);
        assertFalse("JAR certificate fingerprint fallback must extract production cert", jarFps.isEmpty());
        assertEquals(
            ApkUpdaterValidator.normalizeFingerprint(ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256),
            ApkUpdaterValidator.normalizeFingerprint(jarFps.get(0))
        );
    }

    @Test
    public void isAllowedDownloadUrlRejectsPrefixSpoofedHttpHostsAndAllowsHttps() {
        assertTrue(ApkUpdaterValidator.isAllowedDownloadUrl("https://github.com/vimaljayganthan/taskly-todo-app/releases/download/v2.8.1-b22/taskly-v2.8.1.apk"));
        assertTrue(ApkUpdaterValidator.isAllowedDownloadUrl("http://127.0.0.1:8080/test.apk"));
        assertTrue(ApkUpdaterValidator.isAllowedDownloadUrl("http://localhost:8080/test.apk"));
        assertFalse(ApkUpdaterValidator.isAllowedDownloadUrl("http://localhost.attacker.com/evil.apk"));
        assertFalse(ApkUpdaterValidator.isAllowedDownloadUrl("http://127.0.0.1.evil.com/evil.apk"));
        assertFalse(ApkUpdaterValidator.isAllowedDownloadUrl("http://example.com/taskly.apk"));
        assertFalse(ApkUpdaterValidator.isAllowedDownloadUrl("file:///sdcard/evil.apk"));
    }

    @Test
    public void verifySigningCertificatesFailsClosedWhenNoTrustAnchorExists() {
        String anyCert = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";
        try {
            ApkUpdaterValidator.verifySigningCertificates(
                Collections.emptyList(),
                Collections.singletonList(anyCert),
                ""
            );
            fail("Expected fail-closed signature rejection when both installed and pinned fingerprints are empty");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("signature", ex.category);
            assertTrue(ex.getMessage().contains("trust anchor"));
        }
    }

    private static File resolveProjectFile(String relativePath) {
        File candidate = new File("../../" + relativePath);
        if (candidate.exists()) return candidate;
        candidate = new File("../" + relativePath);
        if (candidate.exists()) return candidate;
        return new File(relativePath);
    }

    @Test
    public void realCurrentReleaseApkPassesManifestSha256DownloadStructureAndCertVerification() throws Exception {
        File externalManifest = resolveProjectFile("releases/version-manifest.json");
        assertTrue("Expected releases/version-manifest.json to exist", externalManifest.exists());

        String manifestJson = new String(Files.readAllBytes(externalManifest.toPath()), StandardCharsets.UTF_8);
        java.util.regex.Matcher topApkMatcher = java.util.regex.Pattern.compile("\"apkFileName\"\\s*:\\s*\"([^\"]+\\.apk)\"").matcher(manifestJson);
        java.util.regex.Matcher topShaMatcher = java.util.regex.Pattern.compile("\"sha256\"\\s*:\\s*\"([a-fA-F0-9]{64})\"").matcher(manifestJson);
        java.util.regex.Matcher topSizeMatcher = java.util.regex.Pattern.compile("\"fileSizeBytes\"\\s*:\\s*(\\d+)").matcher(manifestJson);
        assertTrue("Manifest must contain apkFileName", topApkMatcher.find());
        assertTrue("Manifest must contain 64-hex sha256", topShaMatcher.find());
        assertTrue("Manifest must contain fileSizeBytes", topSizeMatcher.find());

        // Validate published Build 28 APK present on CI runners while Build 28.1 release asset is pending PR merge
        int b28Start = manifestJson.indexOf("\"versionCode\": 280");
        int b27Start = manifestJson.indexOf("\"versionCode\": 270", Math.max(0, b28Start));
        assertTrue("Expected Build 28 history entry in manifest", b28Start >= 0 && b27Start > b28Start);
        String b28Slice = manifestJson.substring(b28Start, b27Start);
        java.util.regex.Matcher shaMatcher = java.util.regex.Pattern.compile("\"sha256\"\\s*:\\s*\"([a-fA-F0-9]{64})\"").matcher(b28Slice);
        java.util.regex.Matcher sizeMatcher = java.util.regex.Pattern.compile("\"fileSizeBytes\"\\s*:\\s*(\\d+)").matcher(b28Slice);
        assertTrue("Build 28 history entry must contain 64-hex sha256", shaMatcher.find());
        assertTrue("Build 28 history entry must contain fileSizeBytes", sizeMatcher.find());

        String publishedApkName = "taskly-v2.12.0.apk";
        File realPublishedApk = resolveProjectFile("releases/" + publishedApkName);
        File realBuild27Apk = resolveProjectFile("releases/taskly-v2.11.0.apk");
        File realBuild25Apk = resolveProjectFile("releases/taskly-v2.10.0.apk");
        File realBuild24Apk = resolveProjectFile("releases/taskly-v2.9.0.apk");
        assertTrue("Expected releases/" + publishedApkName + " to exist", realPublishedApk.exists());
        assertTrue("Expected releases/taskly-v2.11.0.apk to remain preserved", realBuild27Apk.exists());
        assertTrue("Expected releases/taskly-v2.10.0.apk to remain preserved", realBuild25Apk.exists());
        assertTrue("Expected releases/taskly-v2.9.0.apk to remain preserved", realBuild24Apk.exists());

        String expectedSha256 = shaMatcher.group(1);
        long expectedFileSize = Long.parseLong(sizeMatcher.group(1));
        byte[] realApkBytes = Files.readAllBytes(realPublishedApk.toPath());
        assertEquals("APK byte length must match manifest fileSizeBytes", expectedFileSize, realApkBytes.length);

        String routePath = "/" + publishedApkName;
        routes.put(routePath, out -> writeResponse(out, 200, "application/vnd.android.package-archive", realApkBytes));

        File dest = new File(tmpFolder.getRoot(), "downloaded-current.apk");
        AtomicInteger progressEvents = new AtomicInteger(0);
        ApkUpdaterValidator.downloadApkWithRetry(
            baseUrl() + routePath,
            dest,
            expectedSha256,
            expectedFileSize,
            2,
            10L,
            null,
            (downloaded, total, pct) -> progressEvents.incrementAndGet(),
            null
        );

        assertTrue("Expected download progress callbacks", progressEvents.get() > 0);
        ApkUpdaterValidator.validateApkArchiveStructure(dest);
        List<String> jarFps = ApkUpdaterValidator.extractJarCertificateFingerprints(dest);
        assertFalse("JAR signing cert must exist in release APK", jarFps.isEmpty());
        assertEquals(
            ApkUpdaterValidator.normalizeFingerprint(ApkUpdaterValidator.EXPECTED_PROD_CERT_SHA256),
            ApkUpdaterValidator.normalizeFingerprint(jarFps.get(0))
        );

        // Tampered manifest checksum must fail closed
        char flipped = expectedSha256.charAt(0) == '0' ? '1' : '0';
        String wrongSha = flipped + expectedSha256.substring(1);
        File tamperedDest = new File(tmpFolder.getRoot(), "tampered-current.apk");
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + routePath,
                tamperedDest,
                wrongSha,
                expectedFileSize,
                1,
                10L,
                null,
                null,
                null
            );
            fail("Expected SHA-256 mismatch to fail closed");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("checksum", ex.category);
            assertTrue(ex.getMessage().contains("SHA-256 checksum verification failed"));
        }
    }

    @Test
    public void downloadEmitsInitialZeroProgressAndCleansUpTruncatedArchive() throws Exception {
        byte[] prefix = Arrays.copyOf(syntheticValidApkBytes, 10);
        routes.put("/truncated.apk", out -> {
            StringBuilder hdr = new StringBuilder();
            hdr.append("HTTP/1.1 200 OK\r\n");
            hdr.append("Content-Type: application/vnd.android.package-archive\r\n");
            hdr.append("Content-Length: ").append(syntheticValidApkBytes.length).append("\r\n");
            hdr.append("Connection: close\r\n\r\n");
            out.write(hdr.toString().getBytes(StandardCharsets.UTF_8));
            out.write(prefix);
        });

        File dest = new File(tmpFolder.getRoot(), "should-not-exist.apk");
        AtomicInteger seenInitialZero = new AtomicInteger(0);
        try {
            ApkUpdaterValidator.downloadApkWithRetry(
                baseUrl() + "/truncated.apk",
                dest,
                syntheticValidApkSha256,
                syntheticValidApkBytes.length,
                1,
                10L,
                null,
                (downloaded, total, pct) -> {
                    if (downloaded == 0L && pct == 0) {
                        seenInitialZero.incrementAndGet();
                    }
                },
                null
            );
            fail("Expected truncated response to throw UpdaterException");
        } catch (ApkUpdaterValidator.UpdaterException ex) {
            assertEquals("incomplete", ex.category);
            assertTrue("Expected initial 0% progress event", seenInitialZero.get() >= 1);
            assertFalse("Partial APK file must be deleted on failure", dest.exists());
            assertFalse("Staging .part file must be deleted on failure", new File(tmpFolder.getRoot(), "should-not-exist.apk.part").exists());
        }
    }
}
