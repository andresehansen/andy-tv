package com.andytv.next;

import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Servidor HTTP liviano en la red Wi-Fi local (LAN) de la TV para el QR de M3U / Gist / OTA.
 * Permite escanear el QR desde el celular en el mismo Wi-Fi y enviar URLs de GitHub Gist,
 * listas M3U o servidor OTA directamente a ANDY-TV en tiempo real, sin depender de servidores externos.
 */
public class LocalCompanionServer {

    private static final String TAG = "AndyCompanion";
    private static final int DEFAULT_PORT = 18457;

    public interface PayloadListener {
        void onPayloadReceived(JSONObject payload);
    }

    private final PayloadListener listener;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket serverSocket;
    private volatile boolean running = false;
    private volatile int port = -1;
    private volatile String activeCode = "";
    private volatile String lastPayloadJson = "";

    public LocalCompanionServer(PayloadListener listener) {
        this.listener = listener;
    }

    public synchronized void start() {
        if (running && serverSocket != null && !serverSocket.isClosed()) return;
        try {
            try {
                serverSocket = new ServerSocket(DEFAULT_PORT);
            } catch (Exception busy) {
                serverSocket = new ServerSocket(0);
            }
            port = serverSocket.getLocalPort();
            running = true;
            pool.execute(this::acceptLoop);
            Log.i(TAG, "Companion LAN activo en puerto " + port);
        } catch (Exception e) {
            Log.w(TAG, "No se pudo iniciar Companion LAN", e);
        }
    }

    public String getCompanionUrl(String pairCode) {
        start();
        if (pairCode != null && !pairCode.trim().isEmpty()) {
            this.activeCode = pairCode.trim().toUpperCase(Locale.ROOT);
        }
        String ip = detectLanIpv4();
        if (ip == null || port <= 0) return "";
        String codeParam = this.activeCode.isEmpty() ? "" : ("?code=" + this.activeCode);
        return "http://" + ip + ":" + port + "/" + codeParam;
    }

    public String getLastPayloadJson() {
        return lastPayloadJson != null ? lastPayloadJson : "";
    }

    private void acceptLoop() {
        while (running && serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket client = serverSocket.accept();
                pool.execute(() -> handleClient(client));
            } catch (Exception e) {
                if (running) Log.w(TAG, "Error en acceptLoop", e);
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(8000);
            InputStream rawIn = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(rawIn);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String fullPath = parts[1];

            int contentLength = 0;
            String line;
            while ((line = readLine(rawIn)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    String k = line.substring(0, idx).trim().toLowerCase(Locale.ROOT);
                    String v = line.substring(idx + 1).trim();
                    if ("content-length".equals(k)) {
                        try { contentLength = Integer.parseInt(v); } catch (Exception ignored) {}
                    }
                }
            }

            if ("OPTIONS".equals(method)) {
                writeResponse(out, 204, "No Content", "text/plain", new byte[0]);
                return;
            }

            String pathOnly = fullPath;
            String query = "";
            int qIdx = fullPath.indexOf('?');
            if (qIdx >= 0) {
                pathOnly = fullPath.substring(0, qIdx);
                query = fullPath.substring(qIdx + 1);
            }

            if ("GET".equals(method) && ("/".equals(pathOnly) || "/companion".equals(pathOnly))) {
                String code = extractQueryParam(query, "code");
                if (code.isEmpty()) code = activeCode;
                byte[] html = buildHtmlPage(escapeHtml(code)).getBytes(StandardCharsets.UTF_8);
                writeResponse(out, 200, "OK", "text/html; charset=utf-8", html);
                return;
            }

            if ("POST".equals(method) && ("/push".equals(pathOnly) || "/companion/push".equals(pathOnly))) {
                byte[] bodyBytes = readFixedBytes(rawIn, Math.min(Math.max(contentLength, 0), 65536));
                String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
                JSONObject json = new JSONObject(bodyStr);
                String code = json.optString("code", "").trim().toUpperCase(Locale.ROOT);
                if (!activeCode.isEmpty() && !code.isEmpty() && !activeCode.equals(code)) {
                    byte[] err = "{\"ok\":false,\"error\":\"Código incorrecto\"}".getBytes(StandardCharsets.UTF_8);
                    writeResponse(out, 403, "Forbidden", "application/json; charset=utf-8", err);
                    return;
                }
                String gistUrl = json.optString("gistUrl", "").trim();
                String m3uUrl = json.optString("m3uUrl", "").trim();
                String otaUrl = json.optString("otaUrl", "").trim();
                if (gistUrl.isEmpty() && m3uUrl.isEmpty() && otaUrl.isEmpty()) {
                    byte[] err = "{\"ok\":false,\"error\":\"Pegá al menos una URL\"}".getBytes(StandardCharsets.UTF_8);
                    writeResponse(out, 400, "Bad Request", "application/json; charset=utf-8", err);
                    return;
                }

                JSONObject clean = new JSONObject();
                clean.put("gistUrl", gistUrl);
                clean.put("m3uUrl", m3uUrl);
                clean.put("otaUrl", otaUrl);
                lastPayloadJson = clean.toString();

                if (listener != null) {
                    listener.onPayloadReceived(clean);
                }

                byte[] ok = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
                writeResponse(out, 200, "OK", "application/json; charset=utf-8", ok);
                return;
            }

            writeResponse(out, 404, "Not Found", "text/plain; charset=utf-8", "Not Found".getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.w(TAG, "Error atendiendo cliente Companion", e);
        }
    }

    private static String buildHtmlPage(String code) {
        return "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>ANDY-TV · Cargar Gist / M3U</title>"
                + "<style>"
                + "body{font-family:system-ui,-apple-system,sans-serif;background:#070b14;color:#f8fafc;padding:22px;max-width:520px;margin:0 auto;}"
                + "h1{color:#facc15;font-size:1.45rem;margin:0 0 6px;}"
                + ".sub{color:#94a3b8;font-size:.92rem;margin:0 0 18px;}"
                + "label{display:block;font-weight:800;font-size:.9rem;color:#cbd5e1;margin:14px 0 6px;}"
                + "input{width:100%;padding:13px 14px;border-radius:12px;font-size:.98rem;box-sizing:border-box;background:#0f172a;color:#fff;border:2px solid #334155;}"
                + "input:focus{outline:none;border-color:#38bdf8;}"
                + ".hint{font-size:.8rem;color:#64748b;margin-top:4px;}"
                + "button{width:100%;padding:15px;border-radius:12px;font-size:1.05rem;font-weight:900;border:none;background:#facc15;color:#070b14;margin-top:20px;cursor:pointer;}"
                + "button:active{transform:scale(.98);}"
                + "#msg{margin-top:14px;padding:12px;border-radius:10px;font-weight:800;display:none;}"
                + "#msg.ok{display:block;background:rgba(34,197,94,.16);color:#4ade80;border:1px solid #22c55e;}"
                + "#msg.err{display:block;background:rgba(239,68,68,.16);color:#f87171;border:1px solid #ef4444;}"
                + "</style></head><body>"
                + "<h1>ANDY-TV · Carga desde Celular</h1>"
                + "<p class=\"sub\">Conectado directo a tu TV por Wi-Fi · Código: <b>" + code + "</b></p>"
                + "<label for=\"gist\">URL de tu GitHub Gist (JSON de canales)</label>"
                + "<input id=\"gist\" type=\"url\" placeholder=\"https://gist.github.com/usuario/... o enlace Raw\">"
                + "<div class=\"hint\">Podés pegar el enlace común del Gist o el enlace Raw: ANDY-TV lo convierte automáticamente.</div>"
                + "<label for=\"m3u\">Lista M3U propia (opcional)</label>"
                + "<input id=\"m3u\" type=\"url\" placeholder=\"https://ejemplo.com/milista.m3u\">"
                + "<label for=\"ota\">Servidor OTA (opcional)</label>"
                + "<input id=\"ota\" type=\"url\" placeholder=\"http://192.168.x.x:8080/\">"
                + "<button onclick=\"send()\">Enviar a la TV ahora</button>"
                + "<div id=\"msg\"></div>"
                + "<script>"
                + "async function send(){"
                + "const m=document.getElementById('msg');"
                + "const gistUrl=document.getElementById('gist').value.trim();"
                + "const m3uUrl=document.getElementById('m3u').value.trim();"
                + "const otaUrl=document.getElementById('ota').value.trim();"
                + "if(!gistUrl&&!m3uUrl&&!otaUrl){m.className='err';m.textContent='Pegá al menos la URL del Gist o M3U.';return;}"
                + "try{"
                + "const r=await fetch('/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'" + code + "',gistUrl,m3uUrl,otaUrl})});"
                + "const d=await r.json().catch(()=>({}));"
                + "if(r.ok&&d.ok){m.className='ok';m.textContent='¡Listo! Enviado a tu TV. Los canales se cargan automáticamente en pantalla.';}"
                + "else{m.className='err';m.textContent=d.error||'Error al enviar a la TV.';}"
                + "}catch(e){m.className='err';m.textContent='No se pudo conectar con la TV. Verificá que estés en el mismo Wi-Fi.';}"
                + "}"
                + "</script></body></html>";
    }

    private static String detectLanIpv4() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String ip = addr.getHostAddress();
                        if (ip == null) continue;
                        if (ip.startsWith("192.168.")) return ip;
                        if (ip.startsWith("10.") || ip.startsWith("172.")) {
                            if (fallback == null) fallback = ip;
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return fallback;
    }

    private static String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return "";
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && pair.substring(0, eq).equals(key)) {
                try {
                    return URLDecoder.decode(pair.substring(eq + 1), "UTF-8").replaceAll("[^A-Za-z0-9]", "");
                } catch (Exception ignored) {}
            }
        }
        return "";
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }

    private static String readLine(InputStream in) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b != '\r') buf.write(b);
        }
        if (b == -1 && buf.size() == 0) return null;
        return buf.toString("UTF-8");
    }

    private static byte[] readFixedBytes(InputStream in, int len) throws Exception {
        byte[] out = new byte[len];
        int off = 0;
        while (off < len) {
            int n = in.read(out, off, len - off);
            if (n < 0) break;
            off += n;
        }
        return out;
    }

    private static void writeResponse(OutputStream out, int code, String reason, String contentType, byte[] body) throws Exception {
        String headers = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                + "Access-Control-Allow-Headers: Content-Type\r\n"
                + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.UTF_8));
        if (body.length > 0) out.write(body);
        out.flush();
    }

    public synchronized void shutdown() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
        pool.shutdownNow();
    }
}
