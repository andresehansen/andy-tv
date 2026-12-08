/**
 * ANDY-TV — Blindaje de fuentes en 4 capas (source-health v2)
 *
 * Capa 1: Lee health.json generado por Worker/Cron (deep-probe HLS + YouTube live resolver).
 * Capa 2: En Android TV usa AndroidBridge.probeUrlNative (OkHttp desde la IP del hogar CON Referer/UA).
 * Capa 3: Circuit Breaker en tiempo real con cooldown de 30 min tras 2 fallos seguidos.
 * Capa 4: Expone estado por canal ('alive' | 'backup' | 'degraded' | 'unknown') para la UI.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AndySourceHealth = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  const ORDER_KEY = "andytv_next_source_order_v2";
  const FAIL_KEY = "andytv_next_fail_log_v2";
  const COOLDOWN_KEY = "andytv_next_cooldown_v2";
  const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutos
  const FAIL_THRESHOLD = 2;
  const PROBE_TIMEOUT_MS = 5500;
  const CONCURRENCY = 3;
  const YT_ASSUMED_HEIGHT = 900;

  let cfg = {
    getChannels: () => [],
    proxyUrl: "",
    healthUrl: "",
    isBusy: () => false,
    onUpdate: null,
    storage: null,
    fetchFn: null
  };

  let scanning = false;
  let lastReport = [];
  let channelStatusMap = {}; // { [channelId]: 'alive' | 'backup' | 'degraded' | 'unknown' }
  const pendingNativeProbes = new Map();
  let nativeProbeSeq = 0;

  // Callback invocado desde MainActivity.probeUrlNative(...)
  if (typeof root !== "undefined") {
    root.onNativeProbeResult = function (requestId, result) {
      const entry = pendingNativeProbes.get(requestId);
      if (entry) {
        clearTimeout(entry.timer);
        pendingNativeProbes.delete(requestId);
        entry.resolve(result || { state: "unknown", reason: "empty-native" });
      }
    };
  }

  function store() {
    if (cfg.storage) return cfg.storage;
    try { return root.localStorage; } catch (e) { return null; }
  }
  function readJson(key, fallback) {
    try {
      const s = store();
      const raw = s && s.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function writeJson(key, value) {
    try { const s = store(); if (s) s.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function doFetch(url, opts) { return (cfg.fetchFn || root.fetch.bind(root))(url, opts); }

  function proxied(url) {
    if (!cfg.proxyUrl) return url;
    const base = cfg.proxyUrl.endsWith("/") ? cfg.proxyUrl.slice(0, -1) : cfg.proxyUrl;
    return base + "/?url=" + encodeURIComponent(url);
  }

  function sourceKey(src) {
    if (!src) return "empty";
    const base = [src.type, src.url || src.ytVideoId || src.streamId || src.label || ""].join("|");
    return src.useProxy ? base + "|proxy" : base;
  }

  /* ---------------- Capa 3: Circuit Breaker ---------------- */
  function getCooldownMap() {
    const map = readJson(COOLDOWN_KEY, {});
    const now = Date.now();
    let pruned = false;
    Object.keys(map).forEach(k => {
      if (map[k].until && map[k].until < now) {
        delete map[k];
        pruned = true;
      }
    });
    if (pruned) writeJson(COOLDOWN_KEY, map);
    return map;
  }

  function isInCooldown(src) {
    const map = getCooldownMap();
    const rec = map[sourceKey(src)];
    return !!(rec && rec.until && rec.until > Date.now());
  }

  function recordRuntimeFailure(channel, src, reason) {
    const key = sourceKey(src);
    const map = getCooldownMap();
    const now = Date.now();
    const prev = map[key] || { count: 0, lastAt: 0, until: 0 };
    const withinWindow = (now - prev.lastAt) < 10 * 60 * 1000;
    const count = withinWindow ? prev.count + 1 : 1;
    const until = count >= FAIL_THRESHOLD ? now + COOLDOWN_MS : 0;
    map[key] = { count, lastAt: now, until, reason: reason || "error" };
    writeJson(COOLDOWN_KEY, map);
    logFailure(channel, src, reason);
    return until > now;
  }

  function clearCooldown(src) {
    const key = sourceKey(src);
    const map = getCooldownMap();
    if (map[key]) {
      delete map[key];
      writeJson(COOLDOWN_KEY, map);
    }
  }

  function pickBestAvailableSourceIndex(channel, excludeIndices) {
    if (!channel || !Array.isArray(channel.sources) || channel.sources.length === 0) return 0;
    const skip = new Set(excludeIndices || []);
    // 1. Primera fuente no excluida y fuera de cooldown
    for (let i = 0; i < channel.sources.length; i++) {
      if (!skip.has(i) && !isInCooldown(channel.sources[i])) return i;
    }
    // 2. Si todas están en cooldown, primera no excluida
    for (let i = 0; i < channel.sources.length; i++) {
      if (!skip.has(i)) return i;
    }
    return 0;
  }

  /* ---------------- Capa 1: Health remoto (Worker / Cron) ---------------- */
  async function applyRemoteHealth(url) {
    const target = url || cfg.healthUrl;
    if (!target) return false;
    try {
      const res = await doFetch(target, { cache: "no-store" });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data || !data.channels) return false;

      const channels = cfg.getChannels() || [];
      let changed = false;
      channels.forEach(ch => {
        const info = data.channels[ch.id];
        if (!info) return;
        // Actualizar ytVideoId vivo resuelto por el servidor
        if (info.liveYtVideoId && Array.isArray(ch.sources)) {
          ch.sources.forEach(s => {
            if (s.type === "youtube-live" && s.ytVideoId !== info.liveYtVideoId) {
              s.ytVideoId = info.liveYtVideoId;
              changed = true;
            }
          });
        }
        if (info.status) {
          channelStatusMap[ch.id] = info.status;
        }
      });
      if (changed && typeof cfg.onUpdate === "function") cfg.onUpdate();
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- Capa 2: Sondeo Nativo Android + Web ---------------- */
  function probeNativeHls(src) {
    return new Promise((resolve) => {
      if (!(root.AndroidBridge && typeof root.AndroidBridge.probeUrlNative === "function")) {
        resolve(null);
        return;
      }
      const reqId = "np_" + (++nativeProbeSeq) + "_" + Date.now();
      const timer = setTimeout(() => {
        pendingNativeProbes.delete(reqId);
        resolve({ state: "unknown", reason: "native-timeout" });
      }, PROBE_TIMEOUT_MS + 1500);

      pendingNativeProbes.set(reqId, { resolve, timer });
      try {
        const hdrJson = src.headers ? JSON.stringify(src.headers) : "";
        root.AndroidBridge.probeUrlNative(reqId, src.url, hdrJson);
      } catch (e) {
        clearTimeout(timer);
        pendingNativeProbes.delete(reqId);
        resolve(null);
      }
    });
  }

  async function fetchText(url, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms || PROBE_TIMEOUT_MS);
    try {
      const res = await doFetch(url, { cache: "no-store", signal: ctrl.signal });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    } finally { clearTimeout(timer); }
  }

  function parseHls(text) {
    if (!text || text.indexOf("#EXTM3U") === -1) return { valid: false };
    if (text.indexOf("#EXT-X-ENDLIST") !== -1 && text.indexOf("#EXT-X-STREAM-INF") === -1) {
      return { valid: false, reason: "vod-ended" };
    }
    let height = 0, bandwidth = 0, audio = false, isMaster = false;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("#EXT-X-STREAM-INF")) {
        isMaster = true;
        const r = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
        const b = /(?:^|[:,])BANDWIDTH=(\d+)/i.exec(line);
        if (r) height = Math.max(height, parseInt(r[2], 10));
        if (b) bandwidth = Math.max(bandwidth, parseInt(b[1], 10));
        if (/mp4a|ac-3|ec-3/i.test(line)) audio = true;
      } else if (/#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(line)) {
        audio = true;
      }
    }
    if (!isMaster && text.indexOf("#EXTINF") === -1) return { valid: false, reason: "empty-playlist" };
    return { valid: true, isMaster, height, bandwidth, audio };
  }

  async function probeHls(src) {
    if (!src.url) return { state: "dead", reason: "sin-url" };
    // Priorizar sonda nativa OkHttp en Android (resuelve headers custom e IP real del hogar)
    const nativeRes = await probeNativeHls(src);
    if (nativeRes) return nativeRes;

    if (src.headers && Object.keys(src.headers).length) {
      return { state: "unknown", reason: "requiere-headers" };
    }
    const isHttps = root.location && root.location.protocol === "https:";
    const mixed = isHttps && src.url.startsWith("http:");
    const attempts = mixed ? [proxied(src.url)] : (src.useProxy ? [proxied(src.url), src.url] : [src.url, proxied(src.url)]);
    const seen = new Set();
    let lastReason = "sin-respuesta";

    for (const target of attempts) {
      if (seen.has(target) || (!cfg.proxyUrl && target !== src.url)) continue;
      seen.add(target);
      const t0 = Date.now();
      try {
        const res = await fetchText(target);
        if (!res.ok) { lastReason = "http-" + res.status; continue; }
        const info = parseHls(res.text);
        if (!info.valid) { lastReason = info.reason || "manifest-invalido"; continue; }
        return { state: "alive", latencyMs: Date.now() - t0, height: info.height || 720, bandwidth: info.bandwidth, audio: info.audio };
      } catch (e) {
        lastReason = e && e.name === "AbortError" ? "timeout" : "red/cors";
      }
    }
    return { state: "dead", reason: lastReason };
  }

  async function probeYouTube(src) {
    // 1. Si tenemos página /live y proxy, verificar si realmente está EN VIVO y detectar rotación de videoId
    const liveUrl = src.ytLivePageUrl;
    if (liveUrl && cfg.proxyUrl) {
      try {
        const res = await fetchText(proxied(liveUrl), 5500);
        if (res.ok && res.text) {
          const isLive = /"isLive"\s*:\s*true/i.test(res.text) || /"isLiveNow"\s*:\s*true/i.test(res.text);
          const canon = res.text.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/);
          const jsonId = res.text.match(/"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/);
          const detected = (canon && canon[1]) || (jsonId && jsonId[1]);
          if (detected && isLive) {
            if (src.ytVideoId !== detected) src.ytVideoId = detected;
            return { state: "alive", height: YT_ASSUMED_HEIGHT, audio: true, liveVerified: true };
          }
        }
      } catch (e) {}
    }

    // 2. Respaldo ligero vía oEmbed
    if (!src.ytVideoId) return { state: "unknown", reason: "sin-videoId" };
    try {
      const api = "https://www.youtube.com/oembed?format=json&url=" +
        encodeURIComponent("https://www.youtube.com/watch?v=" + src.ytVideoId);
      const res = await fetchText(api, 4500);
      if (res.status === 200) return { state: "alive", height: YT_ASSUMED_HEIGHT, audio: true };
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return { state: "dead", reason: "yt-http-" + res.status };
      }
    } catch (e) {}
    return { state: "unknown", reason: "yt-inaccesible" };
  }

  async function probeSource(channel, src) {
    try {
      if (isInCooldown(src)) return { state: "dead", reason: "cooldown" };
      switch (src.type) {
        case "hls": return await probeHls(src);
        case "youtube-live": return await probeYouTube(src);
        case "telefe-token": return { state: "alive", height: 1080, audio: true };
        default: return { state: "unknown", reason: "no-sondeable" };
      }
    } catch (e) {
      return { state: "unknown", reason: "error-interno" };
    }
  }

  function scoreSource(src, probe) {
    if (!probe || probe.state === "unknown") return 500;
    if (probe.state === "dead") return 0;
    const h = probe.height || 720;
    // Priorizar HLS nativo sobre YouTube/embed cuando ambos están vivos (zapping más rápido + ExoPlayer)
    const nativeBonus = (src.type === "hls" && !src.useProxy) ? 180 : (src.type === "hls" ? 90 : 0);
    const latencyPenalty = probe.latencyMs ? Math.min(120, Math.floor(probe.latencyMs / 40)) : 0;
    return 1000 + h + nativeBonus + (probe.audio ? 30 : 0) - latencyPenalty;
  }

  function rankSources(sources, probes) {
    return sources
      .map((s, i) => ({ s, i, score: scoreSource(s, probes[sourceKey(s)]) }))
      .sort((a, b) => (b.score - a.score) || (a.i - b.i))
      .map(x => x.s);
  }

  function applyOrder(channel, orderKeys) {
    if (!channel || !Array.isArray(channel.sources) || channel.sources.length < 2) return false;
    if (channel.pinSources || cfg.isBusy(channel)) return false;
    const pos = new Map(orderKeys.map((k, i) => [k, i]));
    const sorted = channel.sources
      .map((s, i) => ({ s, i, p: pos.has(sourceKey(s)) ? pos.get(sourceKey(s)) : 1e6 + i }))
      .sort((a, b) => a.p - b.p)
      .map(x => x.s);
    const changed = sorted.some((s, i) => s !== channel.sources[i]);
    if (changed) channel.sources.splice(0, channel.sources.length, ...sorted);
    channel.currentSourceIndex = 0;
    return changed;
  }

  function logFailure(channel, src, reason) {
    const log = readJson(FAIL_KEY, []);
    log.push({
      t: Date.now(),
      channelId: channel && channel.id,
      source: (src && (src.label || src.url || src.ytVideoId)) || "?",
      reason: reason || "error"
    });
    while (log.length > 150) log.shift();
    writeJson(FAIL_KEY, log);
  }

  async function runPool(tasks, limit) {
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) { const i = next++; await tasks[i](); }
    });
    await Promise.all(workers);
  }

  async function scan() {
    if (scanning) return lastReport;
    scanning = true;
    const channels = cfg.getChannels() || [];
    const probesByChannel = {};
    const tasks = [];

    channels.forEach(ch => {
      probesByChannel[ch.id] = {};
      (ch.sources || []).forEach(src => {
        tasks.push(async () => {
          const p = await probeSource(ch, src);
          probesByChannel[ch.id][sourceKey(src)] = p;
          if (p.state === "dead") logFailure(ch, src, "scan:" + (p.reason || "dead"));
        });
      });
    });

    try {
      await runPool(tasks, CONCURRENCY);
      const saved = readJson(ORDER_KEY, { channels: {} });
      saved.channels = saved.channels || {};
      const report = [];
      let anyChange = false;

      (cfg.getChannels() || []).forEach(ch => {
        const probes = probesByChannel[ch.id];
        if (!probes || !ch.sources) return;
        const ranked = rankSources(ch.sources, probes);
        saved.channels[ch.id] = ranked.map(sourceKey);
        if (applyOrder(ch, saved.channels[ch.id])) anyChange = true;

        // Estado agregado del canal para badge en tarjeta
        const states = ch.sources.map(s => (probes[sourceKey(s)] || {}).state || "unknown");
        if (states[0] === "alive") channelStatusMap[ch.id] = "alive";
        else if (states.includes("alive")) channelStatusMap[ch.id] = "backup";
        else if (states.every(st => st === "dead")) channelStatusMap[ch.id] = "degraded";
        else channelStatusMap[ch.id] = "unknown";

        ch.sources.forEach(s => {
          const p = probes[sourceKey(s)] || {};
          report.push({
            canal: ch.name,
            fuente: s.label || s.url || s.ytVideoId,
            estado: p.state || "unknown",
            alto: p.height || "",
            latenciaMs: p.latencyMs || "",
            motivo: p.reason || ""
          });
        });
      });

      saved.ts = Date.now();
      writeJson(ORDER_KEY, saved);
      lastReport = report;
      if (typeof cfg.onUpdate === "function") cfg.onUpdate(anyChange);
      return report;
    } finally {
      scanning = false;
    }
  }

  function applySavedOrder() {
    const saved = readJson(ORDER_KEY, null);
    if (!saved || !saved.channels) return 0;
    let n = 0;
    (cfg.getChannels() || []).forEach(ch => {
      if (saved.channels[ch.id] && applyOrder(ch, saved.channels[ch.id])) n++;
    });
    return n;
  }

  function getChannelStatus(channelId) {
    return channelStatusMap[channelId] || "unknown";
  }

  function init(options) {
    cfg = Object.assign(cfg, options || {});
    applySavedOrder();
  }

  function startBackground(delayMs) {
    setTimeout(async () => {
      await applyRemoteHealth();
      scan().catch(() => {});
    }, delayMs == null ? 2500 : delayMs);
  }

  return {
    init,
    scan,
    startBackground,
    applySavedOrder,
    applyRemoteHealth,
    recordRuntimeFailure,
    clearCooldown,
    isInCooldown,
    pickBestAvailableSourceIndex,
    getChannelStatus,
    logFailure,
    getFailLog: () => readJson(FAIL_KEY, []),
    report: () => lastReport,
    _internals: { parseHls, scoreSource, rankSources, sourceKey, applyOrder }
  };
});
