package com.taskly.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.util.UUID;

public class MainActivity extends BridgeActivity {
    public static final class LaunchInfo {
        public final String launchId;
        public final int pid;
        public final long launchTimestampMs;
        public final boolean isColdLaunch;
        public final boolean consumed;
        public final int sequence;

        LaunchInfo(String launchId, int pid, long launchTimestampMs, boolean isColdLaunch, boolean consumed, int sequence) {
            this.launchId = launchId;
            this.pid = pid;
            this.launchTimestampMs = launchTimestampMs;
            this.isColdLaunch = isColdLaunch;
            this.consumed = consumed;
            this.sequence = sequence;
        }
    }

    private static final Object LAUNCH_LOCK = new Object();
    private static volatile String currentLaunchId = null;
    private static volatile int currentLaunchPid = 0;
    private static volatile long currentLaunchTimestampMs = 0L;
    private static volatile boolean isColdLaunch = false;
    private static volatile boolean launchConsumed = false;
    private static volatile int coldLaunchSequence = 0;

    public static LaunchInfo getLaunchInfo() {
        synchronized (LAUNCH_LOCK) {
            if (currentLaunchId == null) {
                int pid = Process.myPid();
                currentLaunchPid = pid;
                currentLaunchTimestampMs = System.currentTimeMillis();
                currentLaunchId = pid + "-" + currentLaunchTimestampMs + "-init";
            }
            return new LaunchInfo(
                currentLaunchId,
                currentLaunchPid,
                currentLaunchTimestampMs,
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
        synchronized (LAUNCH_LOCK) {
            int pid = Process.myPid();
            if (savedInstanceState == null) {
                // Genuine fresh launch: new process (force-stop / termination) or fresh
                // Activity creation after task removal from Android Recents.
                coldLaunchSequence += 1;
                currentLaunchPid = pid;
                currentLaunchTimestampMs = System.currentTimeMillis();
                currentLaunchId = pid + "-" + currentLaunchTimestampMs + "-" + coldLaunchSequence + "-" + UUID.randomUUID().toString();
                isColdLaunch = true;
                launchConsumed = false;
            } else {
                // OS Activity state restoration (e.g., configuration change / rotation), not a cold launch.
                if (currentLaunchId == null) {
                    currentLaunchPid = pid;
                    currentLaunchTimestampMs = System.currentTimeMillis();
                    currentLaunchId = pid + "-restored-" + currentLaunchTimestampMs;
                }
                isColdLaunch = false;
            }
        }

        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(DeviceCompatPlugin.class);
        super.onCreate(savedInstanceState);
        try {
            WebView webView = this.bridge.getWebView();
            if (webView != null) {
                WebSettings settings = webView.getSettings();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    settings.setForceDark(WebSettings.FORCE_DARK_OFF);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    settings.setAlgorithmicDarkeningAllowed(false);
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
