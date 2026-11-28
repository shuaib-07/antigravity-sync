package com.agy.ui;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.Toast;

import com.agy.runtime.RuntimeConfig;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lightweight GitHub Release update checker targeting salmanbappi/antigravity-android.
 *
 * <p>Passively checks at most once every 24 hours after UI ready (respecting skipped
 * versions).
 */
public final class UpdateChecker {

    private static final String TAG = "UpdateChecker";
    public static final String REPO_URL = "https://github.com/shuaib-07/antigravity-sync";
    public static final String UPSTREAM_URL = "https://github.com/salmanbappi/antigravity-android";
    private static final String RELEASES_API_URL =
            "https://api.github.com/repos/shuaib-07/antigravity-sync/releases/latest";
    private static final String RELEASES_PAGE_URL =
            "https://github.com/shuaib-07/antigravity-sync/releases";
    private static final String PREFS_NAME = "agy_update_checker";
    private static final String KEY_LAST_CHECK_MS = "last_check_ms";
    private static final String KEY_SKIPPED_TAG = "skipped_tag";
    private static final long AUTO_CHECK_INTERVAL_MS = 24L * 60L * 60L * 1000L; // 24 hours
    private static final int CONNECT_TIMEOUT_MS = 8000;
    private static final int READ_TIMEOUT_MS = 12000;

    private static final AtomicBoolean LAUNCH_CHECKED = new AtomicBoolean(false);
    private static volatile String stateStatus = "idle";
    private static volatile int stateProgress = 0;
    private static volatile long stateDownloadedBytes = 0L;
    private static volatile long stateTotalBytes = 0L;
    private static volatile String stateLatestTag = "";
    private static volatile String stateApkUrl = "";
    private static volatile String stateHtmlUrl = RELEASES_PAGE_URL;
    private static volatile String stateChangelog = "";
    private static volatile String stateError = "";

    public static final class ReleaseInfo {
        public final String tagName;
        public final String htmlUrl;
        public final String standardApkUrl;
        public final String bypassApkUrl;
        public final String changelogPreview;

        public ReleaseInfo(String tagName, String htmlUrl, String standardApkUrl,
                           String bypassApkUrl, String changelogPreview) {
            this.tagName = tagName != null ? tagName : "";
            this.htmlUrl = htmlUrl != null && !htmlUrl.isEmpty() ? htmlUrl : RELEASES_PAGE_URL;
            this.standardApkUrl = standardApkUrl != null ? standardApkUrl : "";
            this.bypassApkUrl = bypassApkUrl != null ? bypassApkUrl : "";
            this.changelogPreview = changelogPreview != null ? changelogPreview : "";
        }
    }

    private UpdateChecker() {
    }

    /** Passive background check called on app launch without 24h throttling. */
    public static void checkOnLaunch(final Activity activity) {
        if (activity == null || activity.isFinishing()) {
            return;
        }
        checkAsync(activity, false);
    }

    /** Manual check trigger that always probes GitHub and notifies native WebView UI. */
    public static void checkManually(final Activity activity) {
        if (activity == null || activity.isFinishing()) {
            return;
        }
        checkAsync(activity, true);
    }

    public static String getStateJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("status", stateStatus);
            o.put("progress", stateProgress);
            o.put("downloadedBytes", stateDownloadedBytes);
            o.put("totalBytes", stateTotalBytes);
            o.put("latestTag", stateLatestTag);
            o.put("apkUrl", stateApkUrl);
            o.put("htmlUrl", stateHtmlUrl);
            o.put("changelog", stateChangelog);
            o.put("error", stateError);
            o.put("currentVersion", RuntimeConfig.APP_VERSION_NAME);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    private static void emitState(final Activity activity) {
        if (activity == null) return;
        final String json = getStateJson();
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (activity instanceof MainActivity) {
                        android.webkit.WebView wv = ((MainActivity) activity).getWebView();
                        if (wv != null) {
                            wv.evaluateJavascript("window.__agUpdateState&&window.__agUpdateState(" + json + ");", null);
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private static void checkAsync(final Activity activity, final boolean manual) {
        if ("checking".equals(stateStatus) || "downloading".equals(stateStatus)) {
            return;
        }
        final Context appCtx = activity.getApplicationContext();
        stateStatus = "checking";
        stateProgress = 0;
        stateDownloadedBytes = 0L;
        stateTotalBytes = 0L;
        stateError = "";
        emitState(activity);
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final ReleaseInfo info = fetchLatestRelease();
                    SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                    prefs.edit().putLong(KEY_LAST_CHECK_MS, System.currentTimeMillis()).apply();

                    if (info == null || info.tagName.isEmpty()) {
                        stateStatus = manual ? "up_to_date" : "idle";
                        stateLatestTag = "";
                        stateChangelog = "No releases published on GitHub yet.";
                        emitState(activity);
                        return;
                    }

                    final String current = RuntimeConfig.APP_VERSION_NAME;
                    final boolean newer = compareVersions(info.tagName, current) > 0;
                    stateLatestTag = info.tagName;
                    stateApkUrl = !info.standardApkUrl.isEmpty() ? info.standardApkUrl : info.htmlUrl;
                    stateHtmlUrl = info.htmlUrl;
                    stateChangelog = info.changelogPreview;

                    if (!newer) {
                        stateStatus = "up_to_date";
                        emitState(activity);
                        return;
                    }

                    stateStatus = "available";
                    emitState(activity);
                } catch (final Exception e) {
                    Log.d(TAG, "update check skipped/failed: " + e.getMessage());
                    if (manual) {
                        stateStatus = "error";
                        stateError = e.getMessage() != null ? e.getMessage() : "Update check failed";
                        emitState(activity);
                    } else {
                        stateStatus = "idle";
                    }
                }
            }
        }, "AgyUpdateChecker");
        t.setDaemon(true);
        t.start();
    }

    public static void downloadAndInstall(final Activity activity, final String url) {
        if (activity == null || url == null || url.isEmpty()) return;
        if ("downloading".equals(stateStatus)) return;
        stateStatus = "downloading";
        stateProgress = 0;
        stateDownloadedBytes = 0L;
        stateTotalBytes = 0L;
        stateError = "";
        emitState(activity);
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    String currentUrl = url;
                    for (int redirects = 0; redirects < 6; redirects++) {
                        conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                        conn.setReadTimeout(30000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("User-Agent", "AntigravitySync-Android");
                        int code = conn.getResponseCode();
                        if (code >= 300 && code < 400) {
                            String loc = conn.getHeaderField("Location");
                            conn.disconnect();
                            if (loc == null || loc.isEmpty()) break;
                            currentUrl = loc;
                            continue;
                        }
                        break;
                    }
                    if (conn == null || conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                        throw new Exception("Download failed (HTTP " + (conn != null ? conn.getResponseCode() : 0) + ")");
                    }
                    int total = conn.getContentLength();
                    stateTotalBytes = total > 0 ? total : 0L;
                    stateDownloadedBytes = 0L;
                    java.io.File dir = new java.io.File(activity.getCacheDir(), "updates");
                    if (!dir.exists()) dir.mkdirs();
                    java.io.File outFile = new java.io.File(dir, "antigravity-sync-update.apk");
                    try (java.io.InputStream in = conn.getInputStream();
                         java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile)) {
                        byte[] buf = new byte[16384];
                        long read = 0;
                        int n;
                        int lastPct = -1;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            read += n;
                            stateDownloadedBytes = read;
                            if (total > 0) {
                                int pct = (int) Math.min(100L, (read * 100L) / total);
                                if (pct != lastPct && (pct % 2 == 0 || pct == 100)) {
                                    lastPct = pct;
                                    stateProgress = pct;
                                    emitState(activity);
                                }
                            }
                        }
                    }
                    stateProgress = 100;
                    if (stateTotalBytes > 0) {
                        stateDownloadedBytes = stateTotalBytes;
                    }
                    stateStatus = "ready";
                    emitState(activity);

                    final Uri apkUri = com.agy.util.AppFileProvider.getUriForFile(activity, outFile);
                    new Handler(Looper.getMainLooper()).post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                Intent install = new Intent(Intent.ACTION_VIEW);
                                install.setDataAndType(apkUri, "application/vnd.android.package-archive");
                                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                                activity.startActivity(install);
                            } catch (Throwable err) {
                                stateStatus = "error";
                                stateError = err.getMessage() != null ? err.getMessage() : "Installer launch failed";
                                emitState(activity);
                            }
                        }
                    });
                } catch (Throwable e) {
                    stateStatus = "error";
                    stateError = e.getMessage() != null ? e.getMessage() : "Download failed";
                    emitState(activity);
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }, "AgyUpdateDownloader");
        t.setDaemon(true);
        t.start();
    }

    private static ReleaseInfo fetchLatestRelease() throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(RELEASES_API_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "Antigravity-Android/" + RuntimeConfig.APP_VERSION_NAME);

            int code = conn.getResponseCode();
            if (code == 404) {
                return null;
            }
            if (code != 200) {
                throw new Exception("GitHub HTTP " + code);
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONObject obj = new JSONObject(sb.toString());
            String tag = obj.optString("tag_name", "").trim();
            String htmlUrl = obj.optString("html_url", RELEASES_PAGE_URL).trim();
            String body = obj.optString("body", "");

            String standardApk = "";
            String bypassApk = "";
            JSONArray assets = obj.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.optJSONObject(i);
                    if (a == null) continue;
                    String name = a.optString("name", "").toLowerCase(Locale.US);
                    String dl = a.optString("browser_download_url", "");
                    if ("antigravity.apk".equals(name)) {
                        standardApk = dl;
                    } else if (name.contains("bypass") && name.endsWith(".apk")) {
                        bypassApk = dl;
                    }
                }
            }

            String preview = extractChangelogPreview(body);
            return new ReleaseInfo(tag, htmlUrl, standardApk, bypassApk, preview);
        } finally {
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static String extractChangelogPreview(String body) {
        if (body == null || body.trim().isEmpty()) {
            return "A newer release is available on GitHub.";
        }
        StringBuilder out = new StringBuilder();
        String[] lines = body.split("\\r?\\n");
        boolean hasWhatsNew = false;
        for (String raw : lines) {
            if (raw.trim().startsWith("### What's New")) {
                hasWhatsNew = true;
                break;
            }
        }
        boolean capturing = !hasWhatsNew;
        int count = 0;
        for (String raw : lines) {
            String line = raw.trim();
            if (!capturing) {
                if (line.startsWith("### What's New")) {
                    capturing = true;
                } else {
                    continue;
                }
            } else if (line.startsWith("### Foundation Highlights") || line.startsWith("---")) {
                break;
            }
            if (line.isEmpty() || line.startsWith("<") || line.startsWith("---")
                    || line.startsWith("|") || line.startsWith(">")) {
                continue;
            }
            if (line.startsWith("*") || line.startsWith("-") || line.startsWith("###")) {
                String clean = line.replace("**", "").replace("`", "");
                if (out.length() > 0) {
                    out.append('\n');
                }
                out.append(clean);
                count++;
                if (count >= 8 || out.length() > 800) {
                    break;
                }
            }
        }
        return out.length() > 0 ? out.toString() : "A newer release is available on GitHub.";
    }

    private static void showUpdateDialog(final Activity activity, final ReleaseInfo info, String current) {
        String message = "Current: v" + current + " (Antigravity " + RuntimeConfig.CORE_VERSION + ")\n"
                + "Latest:  " + info.tagName + "\n\n"
                + info.changelogPreview;

        AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                .setTitle("Update Available (" + info.tagName + ")")
                .setMessage(message)
                .setPositiveButton("Download APK", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String target = !info.standardApkUrl.isEmpty() ? info.standardApkUrl : info.htmlUrl;
                        openUrl(activity, target);
                    }
                })
                .setNeutralButton("Release Page", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        openUrl(activity, info.htmlUrl);
                    }
                })
                .setNegativeButton("Skip", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        SharedPreferences prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                        prefs.edit().putString(KEY_SKIPPED_TAG, info.tagName).apply();
                    }
                });
        builder.show();
    }

    private static void openUrl(Activity activity, String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            activity.startActivity(intent);
        } catch (Throwable t) {
            Toast.makeText(activity, "Cannot open URL: " + t.getMessage(), Toast.LENGTH_SHORT).show();
        }
    }

    /** Compares semantic version strings like "v2.34.15" vs "2.34.11". Returns >0 if a > b. */
    public static int compareVersions(String a, String b) {
        int[] pa = parseVersionParts(a);
        int[] pb = parseVersionParts(b);
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = i < pa.length ? pa[i] : 0;
            int vb = i < pb.length ? pb[i] : 0;
            if (va != vb) {
                return Integer.compare(va, vb);
            }
        }
        return 0;
    }

    private static int[] parseVersionParts(String raw) {
        if (raw == null) {
            return new int[]{0};
        }
        String s = raw.trim();
        if (s.startsWith("v") || s.startsWith("V")) {
            s = s.substring(1);
        }
        int dash = s.indexOf('-');
        if (dash >= 0) {
            s = s.substring(0, dash);
        }
        String[] tokens = s.split("\\.");
        int[] nums = new int[tokens.length];
        for (int i = 0; i < tokens.length; i++) {
            try {
                nums[i] = Integer.parseInt(tokens[i].replaceAll("[^0-9]", ""));
            } catch (Exception ignored) {
                nums[i] = 0;
            }
        }
        return nums;
    }

    private static void postToast(Handler main, final Context ctx, final String msg) {
        main.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }
}
