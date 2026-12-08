package com.andytv.next;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Actualizador OTA opcional del propio APK (para futuras mejoras nativas de ANDY-TV).
 * Lee un JSON { versionCode, versionName, apkUrl, notes } y lanza el instalador vía FileProvider.
 */
public class ApkUpdater {
    private static final String TAG = "AndyUpdater";
    private final Activity activity;
    private final OkHttpClient client;
    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    public interface UpdateCallback {
        void onUpdateCheckResult(JSONObject info);
    }

    public ApkUpdater(Activity activity, OkHttpClient client) {
        this.activity = activity;
        this.client = client;
    }

    public void checkForUpdate(String manifestUrl, UpdateCallback cb) {
        if (manifestUrl == null || manifestUrl.trim().isEmpty()) return;
        exec.execute(() -> {
            try {
                Request req = new Request.Builder().url(manifestUrl).build();
                try (Response resp = client.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) return;
                    JSONObject json = new JSONObject(resp.body().string());
                    int remoteCode = json.optInt("versionCode", 0);
                    json.put("updateAvailable", remoteCode > BuildConfig.VERSION_CODE);
                    json.put("currentVersion", BuildConfig.VERSION_NAME);
                    if (cb != null) cb.onUpdateCheckResult(json);
                }
            } catch (Exception e) {
                Log.d(TAG, "Check update omitido: " + e.getMessage());
            }
        });
    }

    public void downloadAndInstall(String apkUrl) {
        if (apkUrl == null || (!apkUrl.startsWith("https://") && !apkUrl.startsWith("http://"))) return;
        activity.runOnUiThread(() ->
                Toast.makeText(activity, "Descargando actualización de ANDY-TV...", Toast.LENGTH_SHORT).show());
        exec.execute(() -> {
            try {
                File dir = new File(activity.getCacheDir(), "updates");
                if (!dir.exists()) dir.mkdirs();
                File outFile = new File(dir, "andy-tv-update.apk");

                Request req = new Request.Builder().url(apkUrl).build();
                try (Response resp = client.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        throw new RuntimeException("HTTP " + resp.code());
                    }
                    try (InputStream in = resp.body().byteStream();
                         FileOutputStream fos = new FileOutputStream(outFile)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                    }
                }

                activity.runOnUiThread(() -> {
                    Uri apkUri = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                            ? FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", outFile)
                            : Uri.fromFile(outFile);
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    activity.startActivity(intent);
                });
            } catch (Exception e) {
                Log.e(TAG, "Error descargando APK", e);
                activity.runOnUiThread(() ->
                        Toast.makeText(activity, "No se pudo descargar actualización", Toast.LENGTH_SHORT).show());
            }
        });
    }

    public void shutdown() {
        exec.shutdownNow();
    }
}
