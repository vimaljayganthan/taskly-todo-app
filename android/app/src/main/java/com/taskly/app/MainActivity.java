package com.taskly.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.os.SystemClock;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.util.UUID;

public class MainActivity extends BridgeActivity {
    private static final int LAUNCH_IVORY_BG = Color.parseColor("#FFFAF5");

    public static final class LaunchInfo {
        public final String launchId;
        public final int pid;
        public final long launchTimestampMs;
        public final long activityCreateElapsedMs;
        public final long webViewReadyElapsedMs;
        public final boolean isColdLaunch;
        public final boolean consumed;
        public final int sequence;

        LaunchInfo(
            String launchId,
            int pid,
            long launchTimestampMs,
            long activityCreateElapsedMs,
            long webViewReadyElapsedMs,
            boolean isColdLaunch,
            boolean consumed,
            int sequence
        ) {
            this.launchId = launchId;
            this.pid = pid;
            this.launchTimestampMs = launchTimestampMs;
            this.activityCreateElapsedMs = activityCreateElapsedMs;
            this.webViewReadyElapsedMs = webViewReadyElapsedMs;
            this.isColdLaunch = isColdLaunch;
            this.consumed = consumed;
            this.sequence = sequence;
        }
    }

    private static final Object LAUNCH_LOCK = new Object();
    private static volatile String currentLaunchId = null;
    private static volatile int currentLaunchPid = 0;
    private static volatile long currentLaunchTimestampMs = 0L;
    private static volatile long currentActivityCreateElapsedMs = 0L;
    private static volatile long currentWebViewReadyElapsedMs = 0L;
    private static volatile boolean isColdLaunch = false;
    private static volatile boolean launchConsumed = false;
    private static volatile int coldLaunchSequence = 0;

    public static LaunchInfo getLaunchInfo() {
        synchronized (LAUNCH_LOCK) {
            if (currentLaunchId == null) {
                int pid = Process.myPid();
                currentLaunchPid = pid;
                currentLaunchTimestampMs = System.currentTimeMillis();
                currentActivityCreateElapsedMs = SystemClock.elapsedRealtime();
                currentLaunchId = pid + "-" + currentLaunchTimestampMs + "-init";
            }
            return new LaunchInfo(
                currentLaunchId,
                currentLaunchPid,
                currentLaunchTimestampMs,
                currentActivityCreateElapsedMs,
                currentWebViewReadyElapsedMs,
                isColdLaunch,
                launchConsumed,
                coldLaunchSequence
            );
        }
    }

    public static boolean markLaunchConsumed(String expectedLaunchId) {
        synchronized (LAUNCH_LOCK) {
            if (currentLaunchId == null) {
                launchConsumed = true;
                return true;
            }
            if (expectedLaunchId == null || expectedLaunchId.isEmpty() || expectedLaunchId.equals(currentLaunchId)) {
                launchConsumed = true;
                return true;
            }
            return false;
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        final long createElapsedMs = SystemClock.elapsedRealtime();
        synchronized (LAUNCH_LOCK) {
            int pid = Process.myPid();
            if (savedInstanceState == null) {
                // Genuine fresh launch: new process (force-stop / termination) or fresh
                // Activity creation after task removal from Android Recents.
                coldLaunchSequence += 1;
                currentLaunchPid = pid;
                currentLaunchTimestampMs = System.currentTimeMillis();
                currentActivityCreateElapsedMs = createElapsedMs;
                currentWebViewReadyElapsedMs = 0L;
                currentLaunchId = pid + "-" + currentLaunchTimestampMs + "-" + coldLaunchSequence + "-" + UUID.randomUUID().toString();
                isColdLaunch = true;
                launchConsumed = false;
            } else {
                // OS Activity state restoration (e.g., configuration change / rotation), not a cold launch.
                if (currentLaunchId == null) {
                    currentLaunchPid = pid;
                    currentLaunchTimestampMs = System.currentTimeMillis();
                    currentActivityCreateElapsedMs = createElapsedMs;
                    currentLaunchId = pid + "-restored-" + currentLaunchTimestampMs;
                }
                isColdLaunch = false;
            }
        }

        // Switch off the launch splash theme onto AppTheme.NoActionBar before AND after
        // super.onCreate(savedInstanceState), because BridgeActivity.onCreate applies
        // Capacitor's internal AppTheme.NoActionBar over the manifest theme.
        setTheme(R.style.AppTheme_NoActionBar);
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(DeviceCompatPlugin.class);
        super.onCreate(savedInstanceState);
        setTheme(R.style.AppTheme_NoActionBar);

        // Paint window and WebView surface with seamless warm ivory (#FFFAF5) from frame 0
        // so there is never a white/black/dashboard flash while the WebView initializes.
        try {
            if (getWindow() != null && getWindow().getDecorView() != null) {
                getWindow().getDecorView().setBackgroundColor(LAUNCH_IVORY_BG);
            }
        } catch (Exception ignored) {}

        try {
            WebView webView = this.bridge != null ? this.bridge.getWebView() : null;
            if (webView != null) {
                webView.setBackgroundColor(LAUNCH_IVORY_BG);
                WebSettings settings = webView.getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setGeolocationEnabled(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    settings.setForceDark(WebSettings.FORCE_DARK_OFF);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    settings.setAlgorithmicDarkeningAllowed(false);
                }
                synchronized (LAUNCH_LOCK) {
                    currentWebViewReadyElapsedMs = SystemClock.elapsedRealtime();
                }
            }
        } catch (Exception e) {
            // Graceful fallback on older Android versions or custom webview providers
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }
}
