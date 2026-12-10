package com.andytv.next;

import android.util.Base64;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Proxy HTTP local en 127.0.0.1 que implementa Timeshift (DVR en anillo en disco)
 * para cualquier stream HLS, permitiendo pausar y retroceder hasta 45 minutos
 * aunque el servidor original solo publique una ventana corta de 20-30 segundos.
 */
public class LocalTimeshiftProxy {

    private static final String TAG = "AndyTimeshift";
    private static final double MAX_BUFFER_SECONDS = 45 * 60.0; // 45 minutos
    private static final long MAX_DISK_BYTES = 380L * 1024L * 1024L; // 380 MB tope seguro en cacheDir
    private static final Pattern URI_ATTR_PATTERN = Pattern.compile("URI=\"([^\"]+)\"");

    private final OkHttpClient upstreamClient;
    private final File baseCacheDir;
    private final ExecutorService executor = Executors.newCachedThreadPool();

    private ServerSocket serverSocket;
    private volatile boolean running = false;
    private int port = -1;

    private volatile Session activeSession;

    public static class DvrStats {
        public final double bufferedSeconds;
        public final double maxSeconds;
        public final int segmentCount;
        public final boolean active;

        public DvrStats(double bufferedSeconds, double maxSeconds, int segmentCount, boolean active) {
            this.bufferedSeconds = bufferedSeconds;
            this.maxSeconds = maxSeconds;
            this.segmentCount = segmentCount;
            this.active = active;
        }
    }

    private static class SegmentEntry {
        final String key;
        final String upstreamUrl;
        final double duration;
        final String extInfLine;
        final String keyLine;
        final String mapLine;
        final boolean discontinuityBefore;
        final long sequence;
        volatile File cachedFile;
        volatile String contentType;
        volatile long sizeBytes;

        SegmentEntry(String key, String upstreamUrl, double duration, String extInfLine,
                     String keyLine, String mapLine, boolean discontinuityBefore, long sequence) {
            this.key = key;
            this.upstreamUrl = upstreamUrl;
            this.duration = duration;
            this.extInfLine = extInfLine;
            this.keyLine = keyLine;
            this.mapLine = mapLine;
            this.discontinuityBefore = discontinuityBefore;
            this.sequence = sequence;
        }
    }

    private static class MediaVariantState {
        final LinkedHashMap<String, SegmentEntry> ring = new LinkedHashMap<>();
        int targetDuration = 6;
        int version = 3;
        long nextSeq = 0;
        boolean seqInitialized = false;
        double totalDuration = 0;
        long totalDiskBytes = 0;
    }

    private static class Session {
        final String id;
        final String rootUrl;
        final Map<String, String> headers;
        final File dir;
        final ConcurrentHashMap<String, MediaVariantState> variants = new ConcurrentHashMap<>();
        final ConcurrentHashMap<String, SegmentEntry> segmentById = new ConcurrentHashMap<>();
        volatile String primaryVariantKey;

        Session(String id, String rootUrl, Map<String, String> headers, File dir) {
            this.id = id;
            this.rootUrl = rootUrl;
            this.headers = headers != null ? new HashMap<>(headers) : Collections.emptyMap();
            this.dir = dir;
        }
    }

    public LocalTimeshiftProxy(OkHttpClient baseClient, File cacheDir) {
        // Cliente limpio sin DynamicHeaderInterceptor para que cada sesión controle sus propios headers
        this.upstreamClient = baseClient.newBuilder().build();
        this.baseCacheDir = new File(cacheDir, "timeshift");
    }

    public synchronized void start() {
        if (running) return;
        try {
            cleanupDirectory(baseCacheDir);
            if (!baseCacheDir.exists()) baseCacheDir.mkdirs();

            serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
            port = serverSocket.getLocalPort();
            running = true;

            executor.execute(() -> {
                while (running) {
                    try {
                        Socket client = serverSocket.accept();
                        executor.execute(() -> handleClient(client));
                    } catch (IOException e) {
                        if (running) Log.w(TAG, "Accept error: " + e.getMessage());
                    }
                }
            });
            Log.i(TAG, "LocalTimeshiftProxy escuchando en 127.0.0.1:" + port);
        } catch (IOException e) {
            Log.e(TAG, "No se pudo iniciar LocalTimeshiftProxy", e);
        }
    }

    public synchronized String startSession(String upstreamUrl, Map<String, String> headers) {
        if (!running || port <= 0) {
            start();
        }
        if (!running || port <= 0) {
            return upstreamUrl;
        }
        clearActiveSession();

        String sessionId = UUID.randomUUID().toString().substring(0, 8);
        File sessionDir = new File(baseCacheDir, sessionId);
        if (!sessionDir.exists()) sessionDir.mkdirs();
        activeSession = new Session(sessionId, upstreamUrl, headers, sessionDir);
        return "http://127.0.0.1:" + port + "/ts/" + sessionId + "/playlist.m3u8?u=" + encodeUrl(upstreamUrl);
    }

    public synchronized void clearActiveSession() {
        Session prev = activeSession;
        activeSession = null;
        if (prev != null) {
            final File dirToDelete = prev.dir;
            executor.execute(() -> cleanupDirectory(dirToDelete));
        }
    }

    public DvrStats getDvrStats() {
        Session s = activeSession;
        if (s == null || s.primaryVariantKey == null) {
            return new DvrStats(0, MAX_BUFFER_SECONDS, 0, false);
        }
        MediaVariantState st = s.variants.get(s.primaryVariantKey);
        if (st == null) {
            return new DvrStats(0, MAX_BUFFER_SECONDS, 0, false);
        }
        synchronized (st) {
            return new DvrStats(st.totalDuration, MAX_BUFFER_SECONDS, st.ring.size(), true);
        }
    }

    public synchronized void shutdown() {
        running = false;
        clearActiveSession();
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) {}
            serverSocket = null;
        }
        executor.shutdownNow();
        cleanupDirectory(baseCacheDir);
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(15000);
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            // Consumir headers de request
            String hdr;
            while ((hdr = reader.readLine()) != null && !hdr.isEmpty()) {
                // ignore
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String fullPath = parts[1];

            OutputStream out = new BufferedOutputStream(s.getOutputStream());
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendSimpleResponse(out, 405, "Method Not Allowed", "text/plain", new byte[0], false);
                return;
            }

            boolean isHead = "HEAD".equalsIgnoreCase(method);
            int qIdx = fullPath.indexOf('?');
            String path = qIdx >= 0 ? fullPath.substring(0, qIdx) : fullPath;
            Map<String, String> query = parseQuery(qIdx >= 0 ? fullPath.substring(qIdx + 1) : "");

            Session session = activeSession;
            if (session == null || !path.startsWith("/ts/" + session.id + "/")) {
                sendSimpleResponse(out, 404, "Not Found", "text/plain", "Session expired".getBytes(StandardCharsets.UTF_8), isHead);
                return;
            }

            String subPath = path.substring(("/ts/" + session.id + "/").length());
            if ("playlist.m3u8".equals(subPath)) {
                String upstream = decodeUrl(query.get("u"));
                if (upstream == null) upstream = session.rootUrl;
                servePlaylist(session, upstream, out, isHead);
            } else if ("seg".equals(subPath)) {
                String segId = query.get("id");
                serveSegment(session, segId, out, isHead);
            } else if ("raw".equals(subPath)) {
                String upstream = decodeUrl(query.get("u"));
                serveRawPassthrough(session, upstream, out, isHead);
            } else {
                sendSimpleResponse(out, 404, "Not Found", "text/plain", new byte[0], isHead);
            }
        } catch (Throwable t) {
            Log.d(TAG, "Client handler cerrando: " + t.getMessage());
        }
    }

    private void servePlaylist(Session session, String upstreamUrl, OutputStream out, boolean isHead) throws IOException {
        Request req = buildUpstreamRequest(upstreamUrl, session.headers);
        try (Response resp = upstreamClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                sendSimpleResponse(out, resp.code(), "Upstream Error", "text/plain", new byte[0], isHead);
                return;
            }
            String finalUrl = resp.request().url().toString();
            String body = resp.body().string();
            if (!body.contains("#EXTM3U")) {
                sendSimpleResponse(out, 502, "Bad Gateway", "text/plain", "Invalid M3U8".getBytes(StandardCharsets.UTF_8), isHead);
                return;
            }

            boolean isMaster = body.contains("#EXT-X-STREAM-INF");
            String rewritten = isMaster
                    ? rewriteMasterPlaylist(session, finalUrl, body)
                    : updateAndBuildMediaPlaylist(session, upstreamUrl, finalUrl, body);

            byte[] bytes = rewritten.getBytes(StandardCharsets.UTF_8);
            sendSimpleResponse(out, 200, "OK", "application/vnd.apple.mpegurl", bytes, isHead);
        }
    }

    private String rewriteMasterPlaylist(Session session, String baseUrl, String body) {
        StringBuilder sb = new StringBuilder(body.length() + 512);
        String[] lines = body.split("\\r?\\n");
        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            if (line.startsWith("#")) {
                if (line.contains("URI=\"")) {
                    sb.append(rewriteUriAttribute(session, baseUrl, line, "playlist.m3u8")).append('\n');
                } else {
                    sb.append(line).append('\n');
                }
            } else {
                String abs = resolveUrl(baseUrl, line);
                sb.append("http://127.0.0.1:").append(port)
                  .append("/ts/").append(session.id)
                  .append("/playlist.m3u8?u=").append(encodeUrl(abs)).append('\n');
            }
        }
        return sb.toString();
    }

    private String updateAndBuildMediaPlaylist(Session session, String variantKey, String baseUrl, String body) {
        MediaVariantState st = session.variants.computeIfAbsent(variantKey, k -> new MediaVariantState());
        if (session.primaryVariantKey == null) {
            session.primaryVariantKey = variantKey;
        }

        String[] lines = body.split("\\r?\\n");
        long upstreamMediaSeq = 0;
        int targetDur = 6;
        int version = 3;
        String pendingExtInf = null;
        double pendingDur = 0;
        String currentKeyLine = null;
        String currentMapLine = null;
        boolean pendingDiscontinuity = false;

        List<SegmentEntry> parsed = new ArrayList<>();
        int idxInPlaylist = 0;

        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) continue;
            if (line.startsWith("#EXT-X-VERSION:")) {
                try { version = Integer.parseInt(line.substring(15).trim()); } catch (Exception ignored) {}
            } else if (line.startsWith("#EXT-X-TARGETDURATION:")) {
                try { targetDur = Integer.parseInt(line.substring(22).trim()); } catch (Exception ignored) {}
            } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
                try { upstreamMediaSeq = Long.parseLong(line.substring(22).trim()); } catch (Exception ignored) {}
            } else if (line.startsWith("#EXT-X-KEY:")) {
                currentKeyLine = line.contains("URI=\"")
                        ? rewriteUriAttribute(session, baseUrl, line, "raw")
                        : line;
            } else if (line.startsWith("#EXT-X-MAP:")) {
                currentMapLine = line.contains("URI=\"")
                        ? rewriteUriAttribute(session, baseUrl, line, "raw")
                        : line;
            } else if (line.startsWith("#EXT-X-DISCONTINUITY")) {
                pendingDiscontinuity = true;
            } else if (line.startsWith("#EXTINF:")) {
                pendingExtInf = line;
                pendingDur = parseExtInfDuration(line);
            } else if (!line.startsWith("#") && pendingExtInf != null) {
                String abs = resolveUrl(baseUrl, line);
                // Identificador estable del segmento (path sin query volátil o secuencia)
                String segKey = stableSegmentKey(abs, upstreamMediaSeq + idxInPlaylist);
                parsed.add(new SegmentEntry(
                        segKey, abs, pendingDur, pendingExtInf,
                        currentKeyLine, currentMapLine, pendingDiscontinuity,
                        upstreamMediaSeq + idxInPlaylist
                ));
                pendingExtInf = null;
                pendingDur = 0;
                pendingDiscontinuity = false;
                idxInPlaylist++;
            }
        }

        synchronized (st) {
            st.targetDuration = Math.max(st.targetDuration, targetDur);
            st.version = Math.max(st.version, version);

            for (SegmentEntry seg : parsed) {
                if (!st.ring.containsKey(seg.key)) {
                    if (!st.seqInitialized) {
                        st.nextSeq = seg.sequence;
                        st.seqInitialized = true;
                    }
                    st.ring.put(seg.key, seg);
                    session.segmentById.put(seg.key, seg);
                    st.totalDuration += seg.duration;
                }
            }

            // Expulsar segmentos viejos si excedemos 45 min o 380 MB en disco
            Iterator<Map.Entry<String, SegmentEntry>> it = st.ring.entrySet().iterator();
            while (it.hasNext() && (st.totalDuration > MAX_BUFFER_SECONDS || st.totalDiskBytes > MAX_DISK_BYTES) && st.ring.size() > 8) {
                SegmentEntry oldest = it.next().getValue();
                it.remove();
                st.totalDuration = Math.max(0, st.totalDuration - oldest.duration);
                st.nextSeq++;
                session.segmentById.remove(oldest.key);
                if (oldest.cachedFile != null && oldest.cachedFile.exists()) {
                    st.totalDiskBytes = Math.max(0, st.totalDiskBytes - oldest.sizeBytes);
                    //noinspection ResultOfMethodCallIgnored
                    oldest.cachedFile.delete();
                }
            }

            StringBuilder out = new StringBuilder(st.ring.size() * 140 + 256);
            out.append("#EXTM3U\n");
            out.append("#EXT-X-VERSION:").append(st.version).append('\n');
            out.append("#EXT-X-TARGETDURATION:").append(st.targetDuration).append('\n');
            out.append("#EXT-X-MEDIA-SEQUENCE:").append(st.nextSeq).append('\n');

            String lastKey = null;
            String lastMap = null;
            for (SegmentEntry seg : st.ring.values()) {
                if (seg.discontinuityBefore) {
                    out.append("#EXT-X-DISCONTINUITY\n");
                }
                if (seg.keyLine != null && !seg.keyLine.equals(lastKey)) {
                    out.append(seg.keyLine).append('\n');
                    lastKey = seg.keyLine;
                }
                if (seg.mapLine != null && !seg.mapLine.equals(lastMap)) {
                    out.append(seg.mapLine).append('\n');
                    lastMap = seg.mapLine;
                }
                out.append(seg.extInfLine).append('\n');
                out.append("http://127.0.0.1:").append(port)
                   .append("/ts/").append(session.id)
                   .append("/seg?id=").append(encodeUrl(seg.key)).append('\n');
            }
            return out.toString();
        }
    }

    private void serveSegment(Session session, String segKey, OutputStream out, boolean isHead) throws IOException {
        if (segKey == null) {
            sendSimpleResponse(out, 404, "Not Found", "text/plain", new byte[0], isHead);
            return;
        }
        SegmentEntry seg = session.segmentById.get(segKey);
        if (seg == null) {
            sendSimpleResponse(out, 404, "Gone", "text/plain", new byte[0], isHead);
            return;
        }

        // Si ya está en cache en disco, servir directo (retroceso instantáneo!)
        File cached = seg.cachedFile;
        if (cached != null && cached.exists() && cached.length() > 0) {
            String ct = seg.contentType != null ? seg.contentType : "video/mp2t";
            sendFileResponse(out, cached, ct, isHead);
            return;
        }

        // Descargar del origen, guardar en disco y transmitir al vuelo a ExoPlayer
        Request req = buildUpstreamRequest(seg.upstreamUrl, session.headers);
        try (Response resp = upstreamClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                sendSimpleResponse(out, resp.code(), "Upstream Segment Error", "text/plain", new byte[0], isHead);
                return;
            }
            ResponseBody body = resp.body();
            String ct = resp.header("Content-Type", "video/mp2t");
            long contentLen = body.contentLength();

            if (isHead) {
                sendHeaders(out, 200, "OK", ct, contentLen);
                out.flush();
                return;
            }

            File tmpFile = new File(session.dir, "seg_" + Math.abs(seg.key.hashCode()) + "_" + seg.sequence + ".bin");
            byte[] buf = new byte[32768];
            long written = 0;

            sendHeaders(out, 200, "OK", ct, contentLen);
            try (InputStream in = body.byteStream();
                 BufferedOutputStream fos = new BufferedOutputStream(new FileOutputStream(tmpFile), 65536)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    fos.write(buf, 0, n);
                    written += n;
                }
                fos.flush();
                out.flush();
            } catch (IOException ioEx) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
                throw ioEx;
            }

            if (written > 0) {
                seg.cachedFile = tmpFile;
                seg.contentType = ct;
                seg.sizeBytes = written;
                if (session.primaryVariantKey != null) {
                    MediaVariantState st = session.variants.get(session.primaryVariantKey);
                    if (st != null) {
                        synchronized (st) {
                            st.totalDiskBytes += written;
                        }
                    }
                }
            }
        }
    }

    private void serveRawPassthrough(Session session, String upstreamUrl, OutputStream out, boolean isHead) throws IOException {
        if (upstreamUrl == null) {
            sendSimpleResponse(out, 400, "Bad Request", "text/plain", new byte[0], isHead);
            return;
        }
        Request req = buildUpstreamRequest(upstreamUrl, session.headers);
        try (Response resp = upstreamClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                sendSimpleResponse(out, resp.code(), "Upstream Raw Error", "text/plain", new byte[0], isHead);
                return;
            }
            String ct = resp.header("Content-Type", "application/octet-stream");
            byte[] data = resp.body().bytes();
            sendSimpleResponse(out, 200, "OK", ct, data, isHead);
        }
    }

    private Request buildUpstreamRequest(String url, Map<String, String> headers) {
        Request.Builder rb = new Request.Builder().url(url);
        boolean hasUa = false;
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if ("user-agent".equalsIgnoreCase(e.getKey())) hasUa = true;
            rb.header(e.getKey(), e.getValue());
        }
        if (!hasUa) {
            rb.header("User-Agent", DynamicHeaderInterceptor.DEFAULT_USER_AGENT);
        }
        return rb.build();
    }

    private String rewriteUriAttribute(Session session, String baseUrl, String line, String endpoint) {
        Matcher m = URI_ATTR_PATTERN.matcher(line);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            String rawUri = m.group(1);
            String abs = resolveUrl(baseUrl, rawUri);
            String rewritten = "http://127.0.0.1:" + port + "/ts/" + session.id + "/" + endpoint + "?u=" + encodeUrl(abs);
            m.appendReplacement(sb, Matcher.quoteReplacement("URI=\"" + rewritten + "\""));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private static String resolveUrl(String baseUrl, String relative) {
        if (relative.startsWith("http://") || relative.startsWith("https://")) {
            return relative;
        }
        try {
            return URI.create(baseUrl).resolve(relative).toString();
        } catch (Exception e) {
            return relative;
        }
    }

    private static String stableSegmentKey(String url, long fallbackSeq) {
        try {
            URI u = URI.create(url);
            String p = u.getPath();
            if (p != null && !p.isEmpty()) {
                return Base64.encodeToString((p + "|" + fallbackSeq).getBytes(StandardCharsets.UTF_8),
                        Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            }
        } catch (Exception ignored) {}
        return "seq_" + fallbackSeq;
    }

    private static double parseExtInfDuration(String line) {
        try {
            int colon = line.indexOf(':');
            int comma = line.indexOf(',');
            String num = comma > colon ? line.substring(colon + 1, comma) : line.substring(colon + 1);
            double d = Double.parseDouble(num.trim());
            return d > 0 ? d : 4.0;
        } catch (Exception e) {
            return 4.0;
        }
    }

    private static void sendHeaders(OutputStream out, int code, String reason, String contentType, long length) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        if (length >= 0) {
            sb.append("Content-Length: ").append(length).append("\r\n");
        }
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
    }

    private static void sendSimpleResponse(OutputStream out, int code, String reason, String contentType, byte[] body, boolean isHead) throws IOException {
        sendHeaders(out, code, reason, contentType, body.length);
        if (!isHead && body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private static void sendFileResponse(OutputStream out, File file, String contentType, boolean isHead) throws IOException {
        sendHeaders(out, 200, "OK", contentType, file.length());
        if (!isHead) {
            byte[] buf = new byte[16384];
            try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
            }
        }
        out.flush();
    }

    private static Map<String, String> parseQuery(String q) {
        Map<String, String> map = new HashMap<>();
        if (q == null || q.isEmpty()) return map;
        for (String pair : q.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                map.put(pair.substring(0, eq), pair.substring(eq + 1));
            }
        }
        return map;
    }

    private static String encodeUrl(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    private static String decodeUrl(String s) {
        if (s == null) return null;
        try {
            return URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    private static void cleanupDirectory(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] files = dir.listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isDirectory()) cleanupDirectory(f);
                else //noinspection ResultOfMethodCallIgnored
                    f.delete();
            }
        }
        //noinspection ResultOfMethodCallIgnored
        dir.delete();
    }
}
