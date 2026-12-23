/**
 * ANDY-TV — Cargador de Gist JSON externo (BYOL)
 *
 * Compatible con:
 *  - Esquema en español: { canales: [{ id, nombre, subtitulo, categoria, accent, logoSvg, fuentes: [{ etiqueta, tipo, url, ytVideoId, ytPlaylistId, ytLivePageUrl, referer, userAgent, headers }] }] }
 *  - Esquema estándar: { channels: [...] } o array raíz [...]
 *
 * Los canales agregados al Gist se integran automáticamente con numeración secuencial,
 * logo SVG autogenerado si no traen uno, y caché offline instantánea en localStorage.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AndyGist = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  const GIST_URL_KEY = "andytv_next_gist_url";
  const GIST_CACHE_KEY = "andytv_next_gist_cache_v1";

  function mergeHeadersCaseInsensitive(src) {
    const out = {};
    const seen = {};
    const put = (k, v) => {
      if (!k || !v) return;
      const low = String(k).trim().toLowerCase();
      const cleanVal = String(v).trim();
      if (!cleanVal) return;
      if (seen[low]) delete out[seen[low]];
      seen[low] = k.trim();
      out[k.trim()] = cleanVal;
    };
    if (src && src.headers && typeof src.headers === "object") {
      Object.keys(src.headers).forEach(k => put(k, src.headers[k]));
    }
    if (src && src.referer) put("Referer", src.referer);
    if (src && src.referrer) put("Referer", src.referrer);
    if (src && src.userAgent) put("User-Agent", src.userAgent);
    if (src && src.user_agent) put("User-Agent", src.user_agent);
    return Object.keys(out).length ? out : undefined;
  }

  function makeFallbackSvg(name, accent) {
    const clean = String(name || "TV").trim();
    const words = clean.split(/\s+/).filter(Boolean);
    const initials = words.length >= 2
      ? (words[0][0] + words[1][0]).toUpperCase()
      : clean.slice(0, 3).toUpperCase();
    const shortLbl = clean.slice(0, 10).toUpperCase();
    const bg = accent || "#0284c7";
    return `<svg viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#0f172a"/><rect x="0" y="0" width="100" height="12" fill="${bg}"/><text x="50" y="58" font-family="sans-serif" font-weight="900" font-size="34" fill="#ffffff" text-anchor="middle">${initials}</text><text x="50" y="85" font-family="sans-serif" font-weight="800" font-size="11" fill="${bg}" text-anchor="middle">${shortLbl}</text></svg>`;
  }

  function normalizeSource(raw) {
    if (!raw || typeof raw !== "object") return null;
    const rawType = String(raw.type || raw.tipo || "").toLowerCase().trim();
    const label = raw.label || raw.etiqueta || "Señal Gist";
    const headers = mergeHeadersCaseInsensitive(raw);

    // YouTube playlist (canal de YouTube simulado como stream 24/7)
    if (rawType === "youtube-playlist" || rawType === "yt-playlist" || raw.ytPlaylistId) {
      const pid = raw.ytPlaylistId || raw.playlistId;
      if (!pid) return null;
      return {
        label,
        type: "youtube-playlist",
        ytPlaylistId: pid,
        ytChannelUrl: raw.ytChannelUrl || raw.url || ""
      };
    }

    // YouTube Live
    if (rawType === "youtube-live" || rawType === "youtube" || raw.ytVideoId || raw.ytLivePageUrl) {
      return {
        label,
        type: "youtube-live",
        ytVideoId: raw.ytVideoId || "",
        ytLivePageUrl: raw.ytLivePageUrl || raw.url || ""
      };
    }

    // Web embed / web_hls
    if (rawType === "embed" || rawType === "web_hls") {
      if (!raw.url) return null;
      return { label, type: "embed", url: raw.url, headers };
    }

    // HLS directo
    if (raw.url) {
      return {
        label,
        type: "hls",
        url: raw.url,
        useProxy: !!raw.useProxy,
        preferNativeAndroid: raw.preferNativeAndroid !== false,
        headers
      };
    }
    return null;
  }

  function normalizeGistPayload(payload) {
    let list = [];
    if (Array.isArray(payload)) list = payload;
    else if (payload && Array.isArray(payload.canales)) list = payload.canales;
    else if (payload && Array.isArray(payload.channels)) list = payload.channels;

    const out = [];
    list.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const name = item.name || item.nombre;
      if (!name) return;
      const id = item.id || ("gist_" + idx + "_" + String(name).toLowerCase().replace(/[^a-z0-9]+/g, "_"));
      const rawSources = Array.isArray(item.sources) ? item.sources : (Array.isArray(item.fuentes) ? item.fuentes : []);
      const sources = rawSources.map(normalizeSource).filter(Boolean);
      if (!sources.length) return;

      const accent = item.accent || item.color || "#38bdf8";
      out.push({
        id,
        name,
        subtitle: item.subtitle || item.subtitulo || item.descripcion || item.categoria || "Canal Extra",
        category: String(item.category || item.categoria || "extra").toLowerCase(),
        accent,
        type: sources[0].type,
        currentSourceIndex: 0,
        sources,
        logoSvg: item.logoSvg || makeFallbackSvg(name, accent),
        fromGist: true
      });
    });
    return out;
  }

  const GENRE_ORDER = [
    "aire",
    "noticias",
    "deportes",
    "musica",
    "telenovelas",
    "entretenimiento",
    "documentales",
    "infantil",
    "fe",
    "extra"
  ];

  function genreRank(cat) {
    const c = String(cat || "extra").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const idx = GENRE_ORDER.indexOf(c);
    return idx >= 0 ? idx : GENRE_ORDER.length;
  }

  function mergeIntoChannels(baseChannels, extraChannels) {
    const merged = baseChannels.map((c, idx) => ({ ...c, _origIdx: idx, sources: (c.sources || []).map(s => ({ ...s })) }));
    let seq = merged.length;

    extraChannels.forEach(ext => {
      const existing = merged.find(c => c.id === ext.id);
      if (existing) {
        ext.sources.forEach(s => {
          const dup = existing.sources.some(es =>
            (s.url && es.url === s.url) ||
            (s.ytVideoId && es.ytVideoId === s.ytVideoId) ||
            (s.ytPlaylistId && es.ytPlaylistId === s.ytPlaylistId)
          );
          if (!dup) existing.sources.push(s);
        });
      } else {
        merged.push({ ...ext, _origIdx: seq++ });
      }
    });

    merged.sort((a, b) => {
      const ga = genreRank(a.category);
      const gb = genreRank(b.category);
      if (ga !== gb) return ga - gb;
      return a._origIdx - b._origIdx;
    });

    return merged.map((c, idx) => {
      const copy = { ...c, number: idx + 1 };
      delete copy._origIdx;
      return copy;
    });
  }

  function resolveRawGistUrl(url) {
    const clean = String(url || "").trim();
    if (!clean) return "";
    // Si es un enlace Raw con hash de commit fijo (/raw/<40-hex>/archivo), quitar el hash para traer SIEMPRE la última versión
    const mPinnedRaw = clean.match(/^(https?:\/\/gist\.githubusercontent\.com\/[^\/?#]+\/[a-f0-9]{8,}\/raw)\/[a-f0-9]{20,}(\/[^?#]+)?(?:\?.*)?$/i);
    if (mPinnedRaw) {
      return mPinnedRaw[1] + (mPinnedRaw[2] || "");
    }
    // Convierte https://gist.github.com/<user>/<id> (con o sin / o #file) a URL Raw automática
    const mUser = clean.match(/^https?:\/\/gist\.github\.com\/([^\/?#]+)\/([a-f0-9]{8,})(?:\/?(?:#.*|\?.*)?)?$/i);
    if (mUser) {
      return `https://gist.githubusercontent.com/${mUser[1]}/${mUser[2]}/raw`;
    }
    const mAnon = clean.match(/^https?:\/\/gist\.github\.com\/([a-f0-9]{8,})(?:\/?(?:#.*|\?.*)?)?$/i);
    if (mAnon) {
      return `https://gist.githubusercontent.com/raw/${mAnon[1]}`;
    }
    return clean;
  }

  function getSavedUrl() {
    try { return localStorage.getItem(GIST_URL_KEY) || ""; } catch (e) { return ""; }
  }
  function setSavedUrl(url) {
    try {
      const clean = resolveRawGistUrl(url);
      if (!clean) {
        localStorage.removeItem(GIST_URL_KEY);
        localStorage.removeItem(GIST_CACHE_KEY);
      } else {
        localStorage.setItem(GIST_URL_KEY, clean);
      }
    } catch (e) {}
  }

  function getCachedRaw() {
    try { return localStorage.getItem(GIST_CACHE_KEY) || ""; } catch (e) { return ""; }
  }

  function getCachedChannels() {
    try {
      const raw = getCachedRaw();
      return raw ? normalizeGistPayload(JSON.parse(raw)) : [];
    } catch (e) { return []; }
  }

  async function fetchGistChannelsWithMeta(url, proxyUrl) {
    const target = resolveRawGistUrl(url || getSavedUrl());
    if (!target) return { channels: [], raw: "", changed: false };
    const sep = target.includes("?") ? "&" : "?";
    const busted = `${target}${sep}t=${Date.now()}`;
    let res = await fetch(busted, { cache: "no-store" }).catch(() => null);
    if ((!res || !res.ok) && proxyUrl) {
      const base = proxyUrl.endsWith("/") ? proxyUrl.slice(0, -1) : proxyUrl;
      res = await fetch(`${base}/?url=${encodeURIComponent(busted)}`, { cache: "no-store" }).catch(() => null);
    }
    if (!res || !res.ok) throw new Error("No se pudo descargar el Gist");
    const json = await res.json();
    const raw = JSON.stringify(json);
    const prevRaw = getCachedRaw();
    const changed = raw !== prevRaw;
    if (changed) {
      try { localStorage.setItem(GIST_CACHE_KEY, raw); } catch (e) {}
    }
    return { channels: normalizeGistPayload(json), raw, changed };
  }

  async function fetchGistChannels(url, proxyUrl) {
    const res = await fetchGistChannelsWithMeta(url, proxyUrl);
    return res.channels;
  }

  return {
    resolveRawGistUrl,
    getSavedUrl,
    setSavedUrl,
    getCachedRaw,
    getCachedChannels,
    fetchGistChannels,
    fetchGistChannelsWithMeta,
    normalizeGistPayload,
    mergeIntoChannels,
    _internals: { mergeHeadersCaseInsensitive, normalizeSource }
  };
});
