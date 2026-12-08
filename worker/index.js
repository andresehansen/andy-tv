/**
 * ANDY-TV — Cloudflare Worker (Proxy CORS HLS + Companion QR M3U + YouTube Live Resolver)
 *
 * Endpoints:
 *   GET /?url=<encoded>            -> Proxy HLS/HTTP con CORS y User-Agent/Referer limpio
 *   GET /yt-live?url=<encoded>     -> Resuelve el videoId EN VIVO real (isLive:true)
 *   GET /companion?code=XXXX       -> Página móvil para pegar la lista M3U desde el celular
 *   POST /companion/push           -> Guarda { code, m3uUrl } (KV PAIR_KV con TTL 15 min)
 *   GET /companion/pull?code=XXXX  -> Devuelve { m3uUrl } para la TV
 */
const memoryPairStore = new Map();

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range, Referer, Origin",
    ...extra
  };
}

function companionHtml(code) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ANDY-TV Companion</title>
<style>body{font-family:system-ui,sans-serif;background:#070b14;color:#f8fafc;padding:24px;max-width:480px;margin:0 auto}
h1{color:#facc15;font-size:1.5rem}input,button{width:100%;padding:14px;border-radius:12px;font-size:1rem;box-sizing:border-box;margin-top:12px}
input{background:#0f172a;color:#fff;border:2px solid #38bdf8}button{background:#facc15;color:#070b14;font-weight:900;border:none}
#msg{margin-top:14px;color:#38bdf8;font-weight:700}</style></head><body>
<h1>ANDY-TV · Carga rápida M3U</h1>
<p>Código de TV: <b>${code}</b></p>
<input id="u" type="url" placeholder="https://ejemplo.com/milista.m3u">
<button onclick="send()">Enviar a la TV</button>
<div id="msg"></div>
<script>async function send(){const m3uUrl=document.getElementById('u').value.trim();if(!m3uUrl)return;
const r=await fetch('/companion/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'${code}',m3uUrl})});
document.getElementById('msg').textContent=r.ok?'Enviado! Tocá "Recibir del Celular" en tu TV.':'Error al enviar.';}</script></body></html>`;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);
    const path = reqUrl.pathname;

    // 1. Companion QR M3U
    if (path === "/companion") {
      const code = (reqUrl.searchParams.get("code") || "TV00").replace(/[^A-Z0-9]/gi, "").slice(0, 6);
      return new Response(companionHtml(code), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (path === "/companion/push" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      const m3uUrl = String(body.m3uUrl || "").trim();
      if (!code || !m3uUrl) return new Response("Bad Request", { status: 400, headers: corsHeaders() });
      if (env && env.PAIR_KV) {
        await env.PAIR_KV.put(`pair:${code}`, m3uUrl, { expirationTtl: 900 });
      } else {
        memoryPairStore.set(code, { m3uUrl, exp: Date.now() + 900000 });
      }
      return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders({ "Content-Type": "application/json" }) });
    }
    if (path === "/companion/pull") {
      const code = (reqUrl.searchParams.get("code") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      let m3uUrl = null;
      if (env && env.PAIR_KV) {
        m3uUrl = await env.PAIR_KV.get(`pair:${code}`);
      } else {
        const rec = memoryPairStore.get(code);
        if (rec && rec.exp > Date.now()) m3uUrl = rec.m3uUrl;
      }
      return new Response(JSON.stringify({ m3uUrl }), {
        status: m3uUrl ? 200 : 404,
        headers: corsHeaders({ "Content-Type": "application/json" })
      });
    }

    // 2. YouTube Live Resolver (verifica isLive:true)
    if (path === "/yt-live") {
      const target = reqUrl.searchParams.get("url");
      if (!target) return new Response("Missing url", { status: 400, headers: corsHeaders() });
      const res = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" } });
      const html = await res.text();
      const isLive = /"isLive"\s*:\s*true/i.test(html) || /"isLiveNow"\s*:\s*true/i.test(html);
      const canon = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/);
      const videoId = canon ? canon[1] : null;
      return new Response(JSON.stringify({ isLive, videoId }), {
        headers: corsHeaders({ "Content-Type": "application/json", "Cache-Control": "public, max-age=180" })
      });
    }

    // 3. Proxy HLS / HTTP general
    const targetUrl = reqUrl.searchParams.get("url");
    if (!targetUrl || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
      return new Response("ANDY-TV Worker OK", { status: 200, headers: corsHeaders() });
    }

    const upstreamHeaders = new Headers({
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    });
    if (targetUrl.includes("mdstrm.com")) {
      upstreamHeaders.set("Referer", "https://www.mitelefe.com/");
      upstreamHeaders.set("Origin", "https://www.mitelefe.com");
    } else if (targetUrl.includes("qaotic.net") || targetUrl.includes("edge-access.net")) {
      upstreamHeaders.set("Referer", "https://vmf.edge-apps.net/");
    }

    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow"
    });

    const outHeaders = new Headers(upstream.headers);
    Object.entries(corsHeaders()).forEach(([k, v]) => outHeaders.set(k, v));
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  }
};
