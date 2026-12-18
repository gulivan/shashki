package io.github.gulivan.shashki;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import android.widget.ProgressBar;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Checks GitHub Releases for a newer APK, offers it, downloads it and hands it
 * to the system installer. Release tags are "v1.0.N" where N is the versionCode.
 * Network failures are silent: the game works offline.
 */
final class Updater {
    private static final String TAG = "ShashkiUpdater";
    private static final String LATEST = "https://api.github.com/repos/gulivan/shashki/releases/latest";
    private static final long REMIND_AFTER_MS = 24L * 60 * 60 * 1000;

    private final Activity activity;
    private final SharedPreferences prefs;
    private String pendingUrl;
    private String pendingName;
    private boolean waitingForPermission;

    Updater(Activity activity) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences("updater", Context.MODE_PRIVATE);
    }

    /** Called on app start. */
    void check() {
        new Thread(() -> {
            try {
                JSONObject rel = new JSONObject(httpGetString(LATEST));
                if (rel.optBoolean("draft") || rel.optBoolean("prerelease")) return;
                String tag = rel.getString("tag_name");
                int code = codeFromTag(tag);
                String apk = null;
                JSONArray assets = rel.getJSONArray("assets");
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.getJSONObject(i);
                    if (a.getString("name").endsWith(".apk")) { apk = a.getString("browser_download_url"); break; }
                }
                int mine = currentVersionCode();
                Log.i(TAG, "installed " + mine + ", latest " + code);
                if (apk == null || code <= mine) return;
                long snoozed = prefs.getLong("snooze_" + code, 0);
                if (System.currentTimeMillis() - snoozed < REMIND_AFTER_MS) return;
                String name = tag.startsWith("v") ? tag.substring(1) : tag;
                String url = apk;
                activity.runOnUiThread(() -> offer(name, code, url));
            } catch (Exception e) {
                Log.i(TAG, "update check skipped: " + e.getClass().getSimpleName());
            }
        }).start();
    }

    /** Called from onResume: continue after the user allowed installs from this app. */
    void onResume() {
        if (!waitingForPermission) return;
        waitingForPermission = false;
        if (canInstall()) download(pendingUrl, pendingName);
    }

    private void offer(String name, int code, String url) {
        if (activity.isFinishing()) return;
        new AlertDialog.Builder(activity)
                .setTitle("Доступно обновление")
                .setMessage("Версия " + name + ". Установить сейчас?")
                .setPositiveButton("Обновить", (d, w) -> start(url, name))
                .setNegativeButton("Позже", (d, w) ->
                        prefs.edit().putLong("snooze_" + code, System.currentTimeMillis()).apply())
                .show();
    }

    private void start(String url, String name) {
        pendingUrl = url;
        pendingName = name;
        if (canInstall()) { download(url, name); return; }
        new AlertDialog.Builder(activity)
                .setTitle("Нужно разрешение")
                .setMessage("Чтобы установить обновление, разрешите «Шашкам» устанавливать приложения, затем вернитесь в игру.")
                .setPositiveButton("Открыть настройки", (d, w) -> {
                    waitingForPermission = true;
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + activity.getPackageName())));
                })
                .setNegativeButton("Отмена", null)
                .show();
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || activity.getPackageManager().canRequestPackageInstalls();
    }

    private void download(String url, String name) {
        ProgressBar bar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        bar.setIndeterminate(true);
        int pad = (int) (24 * activity.getResources().getDisplayMetrics().density);
        bar.setPadding(pad, pad / 2, pad, 0);
        AlertDialog dlg = new AlertDialog.Builder(activity)
                .setTitle("Загрузка обновления " + name)
                .setView(bar)
                .setCancelable(false)
                .show();

        new Thread(() -> {
            File dir = new File(activity.getCacheDir(), "updates");
            File out = new File(dir, "shashki-update.apk");
            try {
                dir.mkdirs();
                HttpURLConnection c = open(url);
                long total = c.getContentLengthLong();
                try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[64 * 1024];
                    long done = 0;
                    int n, lastPct = -1;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n);
                        done += n;
                        if (total > 0) {
                            int pct = (int) (done * 100 / total);
                            if (pct != lastPct) {
                                lastPct = pct;
                                activity.runOnUiThread(() -> { bar.setIndeterminate(false); bar.setProgress(pct); });
                            }
                        }
                    }
                } finally {
                    c.disconnect();
                }
                if (total > 0 && out.length() != total) throw new IllegalStateException("incomplete");
                activity.runOnUiThread(() -> { dlg.dismiss(); install(out); });
            } catch (Exception e) {
                Log.w(TAG, "download failed: " + e.getClass().getSimpleName());
                out.delete();
                activity.runOnUiThread(() -> {
                    dlg.dismiss();
                    new AlertDialog.Builder(activity)
                            .setMessage("Не удалось скачать обновление. Попробуйте позже.")
                            .setPositiveButton("OK", null)
                            .show();
                });
            }
        }).start();
    }

    private void install(File apk) {
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", apk);
        Intent i = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(i);
    }

    private int currentVersionCode() throws PackageManager.NameNotFoundException {
        PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        return (int) (Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
    }

    static int codeFromTag(String tag) {
        // v1.0.N -> N
        String[] parts = tag.replaceFirst("^v", "").split("\\.");
        return Integer.parseInt(parts[parts.length - 1]);
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(20000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Accept", "application/vnd.github+json, application/octet-stream");
        c.setRequestProperty("User-Agent", "shashki-android");
        int code = c.getResponseCode();
        if (code != 200) { c.disconnect(); throw new IllegalStateException("http " + code); }
        return c;
    }

    private static String httpGetString(String url) throws Exception {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toString("UTF-8");
        } finally {
            c.disconnect();
        }
    }
}
