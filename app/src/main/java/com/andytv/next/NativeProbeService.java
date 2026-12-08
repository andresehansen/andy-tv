package com.andytv.next;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Capa 2 de blindaje + Pre-warming de Zapping:
 * - Sondea streams HLS directamente desde la IP residencial de la TV CON headers custom (Referer/UA),
 *   verificando master -> sub-playlist -> HEAD de segmento real.
 * - Pre-calienta DNS/TLS/manifest de canales adyacentes (CH+1, CH-1, Último) en segundo plano.
 */
public class NativeProbeService {

    private static final String TAG = "AndyProbe";
    private static final Pattern RES_PATTERN = Pattern.compile("RESOLUTION=(\\d+)x(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern BW_PATTERN = Pattern.compile("(?:^|[:,])BANDWIDTH=(\\d+)", Pattern.CASE_INSENSITIVE);

    public interface ProbeCallback {
        void onProbeResult(String requestId, JSONObject result);
    }

    private final OkHttpClient probeClient;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    public NativeProbeService(OkHttpClient sharedClient) {
        this.probeClient = sharedClient.newBuilder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(6, TimeUnit.SECONDS)
                .followRedirects(true)
                .build();
    }

    public void probeHlsAsync(String requestId, String url, String headersJson, ProbeCallback callback) {
        pool.execute(() -> {
            JSONObject res = probeHlsSync(url, parseHeaders(headersJson));
            if (callback != null) {
                callback.onProbeResult(requestId, res);
            }
        });
    }

    public void prefetchUrlsAsync(String urlsJson) {
        if (urlsJson == null || urlsJson.trim().isEmpty()) return;
        pool.execute(() -> {
            try {
                JSONArray arr = new JSONArray(urlsJson);
                for (int i = 0; i < Math.min(arr.length(), 4); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    String url = item.optString("url", "");
                    if (url.isEmpty()) continue;
                    Map<String, String> hdrs = parseHeaders(item.optString("headersJson", ""));
                    Request req = buildRequest(url, hdrs, false);
                    try (Response r = probeClient.newCall(req).execute()) {
                        if (r.body() != null) r.body().close();
                    } catch (Throwable ignored) {}
                }
            } catch (Throwable t) {
                Log.d(TAG, "Prefetch omitido: " + t.getMessage());
            }
        });
    }

    private JSONObject probeHlsSync(String url, Map<String, String> headers) {
        JSONObject out = new JSONObject();
        long t0 = System.currentTimeMillis();
        try {
            Request req = buildRequest(url, headers, false);
            try (Response resp = probeClient.newCall(req).execute()) {
                if (!resp.isSuccessful() || resp.body() == null) {
                    out.put("state", "dead");
                    out.put("reason", "http-" + resp.code());
                    return out;
                }
                String finalUrl = resp.request().url().toString();
                String text = resp.body().string();
                if (!text.contains("#EXTM3U")) {
                    out.put("state", "dead");
                    out.put("reason", "manifest-invalido");
                    return out;
                }
                if (text.contains("#EXT-X-ENDLIST") && !text.contains("#EXT-X-STREAM-INF")) {
                    out.put("state", "dead");
                    out.put("reason", "vod-ended");
                    return out;
                }

                int maxHeight = 0;
                int maxBandwidth = 0;
                boolean hasAudio = false;
                boolean isMaster = false;
                String firstChild = null;
                String lastSegment = null;

                String[] lines = text.split("\\r?\\n");
                for (String raw : lines) {
                    String line = raw.trim();
                    if (line.isEmpty()) continue;
                    if (line.startsWith("#EXT-X-STREAM-INF")) {
                        isMaster = true;
                        Matcher rm = RES_PATTERN.matcher(line);
                        if (rm.find()) maxHeight = Math.max(maxHeight, Integer.parseInt(rm.group(2)));
                        Matcher bm = BW_PATTERN.matcher(line);
                        if (bm.find()) maxBandwidth = Math.max(maxBandwidth, Integer.parseInt(bm.group(1)));
                        if (line.toLowerCase().contains("mp4a") || line.toLowerCase().contains("ac-3")) {
                            hasAudio = true;
                        }
                    } else if (line.startsWith("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO")) {
                        hasAudio = true;
                    } else if (!line.startsWith("#")) {
                        if (isMaster && firstChild == null) {
                            firstChild = resolveUrl(finalUrl, line);
                        } else if (!isMaster) {
                            lastSegment = resolveUrl(finalUrl, line);
                        }
                    }
                }

                // Deep probe: si es master, verificar primer sub-playlist; si es media, HEAD al último segmento
                if (isMaster && firstChild != null) {
                    Request childReq = buildRequest(firstChild, headers, false);
                    try (Response childResp = probeClient.newCall(childReq).execute()) {
                        if (!childResp.isSuccessful() || childResp.body() == null) {
                            out.put("state", "dead");
                            out.put("reason", "child-http-" + childResp.code());
                            return out;
                        }
                        String childFinal = childResp.request().url().toString();
                        String childText = childResp.body().string();
                        if (!childText.contains("#EXTINF")) {
                            out.put("state", "dead");
                            out.put("reason", "child-empty");
                            return out;
                        }
                        for (String raw : childText.split("\\r?\\n")) {
                            String l = raw.trim();
                            if (!l.isEmpty() && !l.startsWith("#")) {
                                lastSegment = resolveUrl(childFinal, l);
                            }
                        }
                    }
                }

                if (lastSegment != null) {
                    Request segReq = buildRequest(lastSegment, headers, true);
                    try (Response segResp = probeClient.newCall(segReq).execute()) {
                        if (segResp.code() >= 400 && segResp.code() != 405) {
                            out.put("state", "dead");
                            out.put("reason", "seg-http-" + segResp.code());
                            return out;
                        }
                    }
                }

                out.put("state", "alive");
                out.put("latencyMs", System.currentTimeMillis() - t0);
                out.put("height", maxHeight > 0 ? maxHeight : 720);
                out.put("bandwidth", maxBandwidth);
                out.put("audio", hasAudio || true);
                return out;
            }
        } catch (Exception e) {
            try {
                out.put("state", "dead");
                out.put("reason", e.getClass().getSimpleName());
            } catch (Exception ignored) {}
            return out;
        }
    }

    private Request buildRequest(String url, Map<String, String> headers, boolean headOnly) {
        Request.Builder rb = new Request.Builder().url(url);
        if (headOnly) rb.head();
        boolean hasUa = false;
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if ("user-agent".equalsIgnoreCase(e.getKey())) hasUa = true;
            rb.header(e.getKey(), e.getValue());
        }
        if (!hasUa) rb.header("User-Agent", DynamicHeaderInterceptor.DEFAULT_USER_AGENT);
        return rb.build();
    }

    private static Map<String, String> parseHeaders(String headersJson) {
        Map<String, String> map = new HashMap<>();
        if (headersJson == null || headersJson.trim().isEmpty()) return map;
        try {
            JSONObject obj = new JSONObject(headersJson);
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = obj.optString(k, "");
                if (!v.isEmpty()) map.put(k, v);
            }
        } catch (Exception ignored) {}
        return map;
    }

    private static String resolveUrl(String base, String rel) {
        if (rel.startsWith("http://") || rel.startsWith("https://")) return rel;
        try {
            return URI.create(base).resolve(rel).toString();
        } catch (Exception e) {
            return rel;
        }
    }

    public void shutdown() {
        pool.shutdownNow();
    }
}
