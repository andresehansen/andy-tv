package com.andytv.next;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import android.webkit.WebResourceResponse;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Gestor OTA (Over-The-Air) de 2 niveles para ANDY-TV:
 *  1. Actualización Web atómica en filesDir/ota_www/ servida a través de WebViewAssetLoader
 *     en el origen HTTPS https://appassets.androidplatform.net/assets/www/ (sin Error 153).
 *  2. Actualización del propio APK nativo sin pendrive si apkVersionCode > BuildConfig.VERSION_CODE.
 */
public class WebOtaManager {

    private static final String TAG = "AndyOTA";
    private static final String PREFS = "andytv_ota_prefs";
    private static final String KEY_OTA_URL = "ota_base_url";
    private static final String KEY_WEB_VER = "ota_web_version";
    private static final String KEY_APK_VER_CODE = "ota_apk_version_code";

    public interface OtaCallback {
        void onResult(JSONObject result);
    }

    private final Context context;
    private final OkHttpClient client;
    private final ApkUpdater apkUpdater;
    private final File otaDir;
    private final File stagingDir;
    private final SharedPreferences prefs;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    public WebOtaManager(Context context, OkHttpClient client, ApkUpdater apkUpdater) {
        this.context = context.getApplicationContext();
        this.client = client;
        this.apkUpdater = apkUpdater;
        this.otaDir = new File(this.context.getFilesDir(), "ota_www");
        this.stagingDir = new File(this.context.getFilesDir(), "ota_www_staging");
        this.prefs = this.context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);

        // Si se instaló un APK más nuevo, limpiar cualquier caché web OTA anterior
        int savedApkCode = this.prefs.getInt(KEY_APK_VER_CODE, 0);
        if (savedApkCode < BuildConfig.VERSION_CODE) {
            deleteRecursive(this.otaDir);
            deleteRecursive(this.stagingDir);
            this.prefs.edit()
                    .putInt(KEY_APK_VER_CODE, BuildConfig.VERSION_CODE)
                    .putString(KEY_WEB_VER, BuildConfig.VERSION_NAME)
                    .apply();
            Log.i(TAG, "APK actualizado a code " + BuildConfig.VERSION_CODE + " -> caché ota_www limpiada");
        }
    }

    public String getOtaBaseUrl() {
        String saved = prefs.getString(KEY_OTA_URL, "");
        if (saved != null && !saved.trim().isEmpty()) return normalizeBase(saved.trim());
        return normalizeBase(BuildConfig.OTA_BASE_URL);
    }

    public void setOtaBaseUrl(String url) {
        String clean = url == null ? "" : url.trim();
        prefs.edit().putString(KEY_OTA_URL, clean).apply();
    }

    public String getInstalledWebVersion() {
        String v = prefs.getString(KEY_WEB_VER, "");
        return (v != null && !v.isEmpty()) ? v : BuildConfig.VERSION_NAME;
    }

    public WebViewAssetLoader.PathHandler createAssetPathHandler() {
        return new WebViewAssetLoader.PathHandler() {
            @Nullable
            @Override
            public WebResourceResponse handle(@NonNull String path) {
                String clean = path.startsWith("/") ? path.substring(1) : path;
                if (clean.contains("..")) return null;
                String mime = guessMime(clean);

                // 1. Priorizar copia OTA descargada en almacenamiento interno
                File otaFile = new File(otaDir, clean);
                if (otaFile.exists() && otaFile.isFile()) {
                    try {
                        return new WebResourceResponse(mime, "UTF-8", new FileInputStream(otaFile));
                    } catch (Exception e) {
                        Log.w(TAG, "Error leyendo OTA local " + clean, e);
                    }
                }

                // 2. Respaldo empaquetado en el APK (assets/www/)
                try {
                    InputStream is = context.getAssets().open("www/" + clean);
                    return new WebResourceResponse(mime, "UTF-8", is);
                } catch (Exception e) {
                    return null;
                }
            }
        };
    }

    public void checkAndApplyUpdate(boolean forceWebDownload, OtaCallback callback) {
        executor.execute(() -> {
            JSONObject res = new JSONObject();
            String baseUrl = getOtaBaseUrl();
            if (baseUrl.isEmpty()) {
                finish(callback, res, "unconfigured", "Configurá la URL OTA en Ajustes");
                return;
            }
            try {
                String manifestUrl = baseUrl + "ota-manifest.json?t=" + System.currentTimeMillis();
                Request req = new Request.Builder().url(manifestUrl).build();
                String body;
                try (Response resp = client.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        finish(callback, res, "unreachable", "Servidor OTA no disponible (HTTP " + resp.code() + ")");
                        return;
                    }
                    body = resp.body().string();
                }

                JSONObject manifest = new JSONObject(body);
                int remoteApkCode = manifest.optInt("apkVersionCode", 0);
                String remoteApkName = manifest.optString("apkVersionName", "");
                String remoteApkUrl = manifest.optString("apkUrl", "");

                // Nivel 2: si hay nueva versión nativa del APK, descargar e instalar directo en la TV (sin pendrive!)
                if (remoteApkCode > BuildConfig.VERSION_CODE && !remoteApkUrl.isEmpty() && apkUpdater != null) {
                    String resolvedApk = resolveUrl(baseUrl, remoteApkUrl);
                    res.put("apkUpdateTriggered", true);
                    res.put("apkVersionName", remoteApkName);
                    apkUpdater.downloadAndInstall(resolvedApk);
                    finish(callback, res, "apk_updating", "Descargando ANDY-TV v" + remoteApkName + " (instalación directa)...");
                    return;
                }

                // Nivel 1: actualización Web OTA atómica
                String remoteWebVer = manifest.optString("webVersion", "");
                String currentWebVer = getInstalledWebVersion();
                JSONArray files = manifest.optJSONArray("files");

                if (files == null || files.length() == 0) {
                    finish(callback, res, "up_to_date", "ANDY-TV ya está actualizado (v" + currentWebVer + ")");
                    return;
                }
                if (!forceWebDownload && !remoteWebVer.isEmpty() && remoteWebVer.equals(currentWebVer)) {
                    finish(callback, res, "up_to_date", "ANDY-TV ya está al día (v" + currentWebVer + ")");
                    return;
                }

                deleteRecursive(stagingDir);
                if (!stagingDir.mkdirs()) throw new RuntimeException("No se pudo crear staging OTA");

                int downloaded = 0;
                for (int i = 0; i < files.length(); i++) {
                    String rel = files.optString(i, "").trim();
                    if (rel.isEmpty() || rel.contains("..")) continue;
                    String fileUrl = baseUrl + rel + "?t=" + System.currentTimeMillis();
                    Request fReq = new Request.Builder().url(fileUrl).build();
                    try (Response fResp = client.newCall(fReq).execute()) {
                        if (!fResp.isSuccessful() || fResp.body() == null) {
                            throw new RuntimeException("Fallo descargando " + rel + " (HTTP " + fResp.code() + ")");
                        }
                        File dst = new File(stagingDir, rel);
                        File parent = dst.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();
                        try (InputStream in = fResp.body().byteStream();
                             FileOutputStream fos = new FileOutputStream(dst)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
                        }
                        downloaded++;
                    }
                }

                File stagedIndex = new File(stagingDir, "index.html");
                if (!stagedIndex.exists() || stagedIndex.length() < 500) {
                    throw new RuntimeException("Paquete OTA incompleto (index.html inválido)");
                }

                // Swap atómico staging -> ota_www
                deleteRecursive(otaDir);
                if (!stagingDir.renameTo(otaDir)) {
                    copyDirectory(stagingDir, otaDir);
                    deleteRecursive(stagingDir);
                }

                String finalVer = !remoteWebVer.isEmpty() ? remoteWebVer : currentWebVer;
                prefs.edit().putString(KEY_WEB_VER, finalVer).apply();

                res.put("webUpdated", true);
                res.put("webVersion", finalVer);
                res.put("filesCount", downloaded);
                finish(callback, res, "web_updated", "Actualizado a v" + finalVer + " (" + downloaded + " archivos)");
            } catch (Exception e) {
                Log.w(TAG, "OTA omitido: " + e.getMessage());
                deleteRecursive(stagingDir);
                finish(callback, res, "error", "Sin servidor OTA accesible (" + e.getMessage() + ")");
            }
        });
    }

    private void finish(OtaCallback cb, JSONObject res, String status, String message) {
        try {
            res.put("status", status);
            res.put("message", message);
        } catch (Exception ignored) {}
        if (cb != null) cb.onResult(res);
    }

    private static String normalizeBase(String url) {
        if (url == null || url.isEmpty()) return "";
        return url.endsWith("/") ? url : (url + "/");
    }

    private static String resolveUrl(String base, String rel) {
        if (rel.startsWith("http://") || rel.startsWith("https://")) return rel;
        try {
            return URI.create(base).resolve(rel).toString();
        } catch (Exception e) {
            return base + rel;
        }
    }

    private static String guessMime(String path) {
        String l = path.toLowerCase(Locale.ROOT);
        if (l.endsWith(".html")) return "text/html";
        if (l.endsWith(".css")) return "text/css";
        if (l.endsWith(".js")) return "application/javascript";
        if (l.endsWith(".json")) return "application/json";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static void copyDirectory(File src, File dst) throws Exception {
        if (src.isDirectory()) {
            if (!dst.exists()) dst.mkdirs();
            File[] children = src.listFiles();
            if (children != null) {
                for (File c : children) copyDirectory(c, new File(dst, c.getName()));
            }
        } else {
            try (InputStream in = new FileInputStream(src);
                 FileOutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            }
        }
    }

    public void shutdown() {
        executor.shutdownNow();
    }
}
