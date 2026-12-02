package com.taskly.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.DisplayMetrics;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * DeviceCompatPlugin
 *
 * Provides native Android hardware, OEM manufacturer, brand, model,
 * and display characteristics to Taskly's Device-Adaptive UI Compatibility System.
 */
@CapacitorPlugin(name = "DeviceCompat")
public class DeviceCompatPlugin extends Plugin {

    @PluginMethod
    public void getDeviceProfile(PluginCall call) {
        try {
            JSObject ret = new JSObject();
            ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "Unknown");
            ret.put("brand", Build.BRAND != null ? Build.BRAND : "Unknown");
            ret.put("model", Build.MODEL != null ? Build.MODEL : "Unknown");
            ret.put("product", Build.PRODUCT != null ? Build.PRODUCT : "Unknown");
            ret.put("device", Build.DEVICE != null ? Build.DEVICE : "Unknown");
            ret.put("hardware", Build.HARDWARE != null ? Build.HARDWARE : "Unknown");
            ret.put("androidVersion", Build.VERSION.RELEASE != null ? Build.VERSION.RELEASE : "");
            ret.put("sdkInt", Build.VERSION.SDK_INT);
            ret.put("platform", "android");

            // Display density and screen metrics if available
            try {
                if (getActivity() != null && getActivity().getResources() != null) {
                    DisplayMetrics dm = getActivity().getResources().getDisplayMetrics();
                    ret.put("density", (double) dm.density);
                    ret.put("densityDpi", dm.densityDpi);
                    ret.put("screenWidthPixels", dm.widthPixels);
                    ret.put("screenHeightPixels", dm.heightPixels);
                    ret.put("scaledDensity", (double) dm.scaledDensity);
                }
            } catch (Exception ignored) {
                // Display metrics are supplementary; non-fatal if unavailable
            }

            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to retrieve device profile: " + e.getMessage(), e);
        }
    }

    /**
     * Report native Android launch lifecycle metadata so the web layer can reliably
     * distinguish a genuine cold/fresh launch (process termination, force-stop, or
     * task-swipe relaunch) from background resume, WebView reload, or state restore.
     */
    @PluginMethod
    public void getLaunchContext(PluginCall call) {
        try {
            MainActivity.LaunchInfo info = MainActivity.getLaunchInfo();
            long nowElapsed = android.os.SystemClock.elapsedRealtime();
            JSObject ret = new JSObject();
            ret.put("launchId", info.launchId);
            ret.put("pid", info.pid);
            ret.put("launchTimestampMs", info.launchTimestampMs);
            ret.put("activityCreateElapsedMs", info.activityCreateElapsedMs);
            ret.put("webViewReadyElapsedMs", info.webViewReadyElapsedMs);
            ret.put("elapsedSinceActivityCreateMs", Math.max(0L, nowElapsed - info.activityCreateElapsedMs));
            ret.put("webViewInitDurationMs", info.webViewReadyElapsedMs >= info.activityCreateElapsedMs
                ? (info.webViewReadyElapsedMs - info.activityCreateElapsedMs) : 0L);
            ret.put("isColdLaunch", info.isColdLaunch);
            ret.put("consumed", info.consumed);
            ret.put("sequence", info.sequence);
            ret.put("platform", "android");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to retrieve native launch context: " + e.getMessage(), e);
        }
    }

    /**
     * Mark the current native Android launch ID as consumed once the welcome
     * animation has played (or been skipped for reduced motion / login flow)
     * so reloads or resumes within the same launch never replay it.
     */
    @PluginMethod
    public void consumeLaunchContext(PluginCall call) {
        try {
            String launchId = call.getString("launchId");
            boolean consumed = MainActivity.markLaunchConsumed(launchId);
            MainActivity.LaunchInfo info = MainActivity.getLaunchInfo();
            JSObject ret = new JSObject();
            ret.put("consumed", consumed);
            ret.put("launchId", info.launchId);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to consume native launch context: " + e.getMessage(), e);
        }
    }

    /**
     * Launch an external browser intent for OAuth authentication.
     */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("URL cannot be empty");
            return;
        }
        try {
            Uri parsed = Uri.parse(url.trim());
            String scheme = parsed.getScheme();
            String host = parsed.getHost();
            if (scheme == null || (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) || host == null || host.trim().isEmpty()) {
                call.reject("Only valid HTTP(S) URLs are permitted");
                return;
            }
            if (getContext() == null) {
                call.reject("Context unavailable");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, parsed);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to open URL in browser: " + e.getMessage(), e);
        }
    }
}
