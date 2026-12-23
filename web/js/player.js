/**
 * ANDY-TV — Motor de reproducción y Zapping ultrarrápido
 * - ExoPlayer singleton nativo (incluyendo Telefe con token pre-cacheado)
 * - YouTube IFrame Player API (YT.Player) persistente
 * - Carga diferida (lazy) de hls.min.js
 * - Debounce inteligente de Channel Surfing a partir de la 3ra pulsación rápida de CH+/CH-
 * - Pre-warming de canales adyacentes (CH+1, CH-1, Recall) + pre-cache de token Telefe
 * - Failover inteligente por errorCode + Circuit Breaker
 */
(function (root) {
  "use strict";

  const CLOUDFLARE_PROXY_URL = "https://mi-tele-proxy.andresehansen.workers.dev";
  const STORAGE_ASPECT = "andytv_next_aspect";
  const STORAGE_LOUDNESS = "andytv_next_loudness";
  const STORAGE_MAX_HEIGHT = "andytv_next_max_height";
  const STORAGE_YT_BRIGHTNESS = "andytv_next_yt_brightness_v2";

  const ASPECT_MODES = [
    { id: "contain", label: "Ajustar" },
    { id: "fill", label: "Rellenar 16:9" },
    { id: "cover", label: "Zoom" }
  ];

  let channels = [];
  let currentIndex = 0;
  let previousIndex = null;
  let activeEngine = "none";
  let triedSourceIndices = new Set();

  let surfTapCount = 0;
  let surfLastTapAt = 0;
  let surfTimer = null;

  let telefeTokenCache = { token: null, fetchedAt: 0, ttlMs: 12 * 60 * 1000 };

  let ytApiLoading = false;
  let ytApiReady = false;
  let ytPlayer = null;
  let ytPlayerReady = false;
  let ytCurrentVideoId = null;
  let ytCurrentPlaylistId = null;
  let ytFallbackActive = false;
  let ytPlayingFallbackTimer = null;
  let ytRevealTimer = null;
  let ytAutoPlayTimer = null;
  let ytUnmuteVerifyTimer = null;
  let ytLiveSnapTimer = null;
  let ytIdleDestroyTimer = null;
  let ytQualityPollTimer = null;
  let ytLastReportedQuality = "";
  let ytNeedsLiveSnap = false;
  let ytLiveLagRemounted = false;
  let ytTuningGraceUntil = 0;
  let ytError5Retried = false;

  // Cola RSS de videos individuales para canales youtube-playlist:
  // Reproducir video por video con loadVideoById (NO loadPlaylist) elimina los carteles ⏮ ❚❚ ⏭
  // de YouTube, filtra Reels/Shorts verticales y hace el zapping instantáneo (0 ms).
  const YT_PL_CACHE_KEY = "andytv_yt_pl_cache_v2";
  const YT_PL_TTL_MS = 30 * 60 * 1000;
  let ytPlaylistCache = {};
  let ytPlaylistCursor = {};
  let ytQueueActive = null; // { playlistId, items, index }
  let ytQueueConsecutiveErrors = 0;
  let ytPrewarmRunning = false;

  let hlsScriptPromise = null;
  let hlsInstance = null;
  let embedTimeout = null;

  let currentAspectIndex = 0;
  let currentLoudnessMb = 0;
  let currentMaxHeight = 0;
  let currentYtBrightness = 100; // Normal (sin CSS filter) por defecto para conservar overlay hardware HD en Android TV
  let lastStreamInfo = {};

  let hooks = {
    onChannelSwitched: () => {},
    onLoading: () => {},
    onPlaying: () => {},
    onErrorNotice: () => {},
    onToast: () => {},
    onStreamInfo: () => {},
    onVideoTitle: () => {}
  };

  function getProxiedUrl(url) {
    if (!CLOUDFLARE_PROXY_URL || !url) return url;
    return `${CLOUDFLARE_PROXY_URL}/?url=${encodeURIComponent(url)}`;
  }

  function hasNativeAndroid() {
    return !!(root.AndroidBridge && typeof root.AndroidBridge.playNativeHlsAdvanced === "function");
  }

  function getVideoEl() { return document.getElementById("tv-video"); }
  function getIframeEl() { return document.getElementById("tv-iframe"); }
  function getYtHostEl() { return document.getElementById("yt-player-host"); }

  function setReferrerPolicy(policy) {
    const m = document.getElementById("meta-referrer");
    if (m) m.setAttribute("content", policy);
  }

  function ensureHlsJs() {
    if (typeof root.Hls !== "undefined") return Promise.resolve(root.Hls);
    if (hlsScriptPromise) return hlsScriptPromise;
    hlsScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "hls.min.js";
      s.async = true;
      s.onload = () => resolve(root.Hls);
      s.onerror = () => reject(new Error("No se pudo cargar hls.min.js"));
      document.head.appendChild(s);
    });
    return hlsScriptPromise;
  }

  function ensureYtApi() {
    if (ytApiReady || ytApiLoading) return;
    ytApiLoading = true;
    root.onYouTubeIframeAPIReady = function () {
      ytApiReady = true;
      // No interrumpir ni reiniciar si ya está reproduciendo por iframe fallback (evita doble carga / tartamudeo)
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.async = true;
    document.head.appendChild(tag);
  }

  function decodeXmlEntities(str) {
    return String(str || "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
  }

  function parseYouTubePlaylistFeed(xmlText) {
    const normalItems = [];
    const allItems = [];
    const seen = new Set();
    const entryRe = /<entry\b[\s\S]*?<\/entry>/g;
    let em;
    while ((em = entryRe.exec(String(xmlText || ""))) !== null) {
      const block = em[0];
      const idM = block.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/);
      if (!idM) continue;
      const id = idM[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const titleM = block.match(/<title>([\s\S]*?)<\/title>/);
      const title = decodeXmlEntities(titleM ? titleM[1] : "") || "Video en emisión";
      const isShort = /\/shorts\//i.test(block) || /#shorts?\b/i.test(title);
      const item = { id, title, isShort };
      allItems.push(item);
      if (!isShort) normalItems.push(item);
    }
    // Priorizar siempre videos horizontales 16:9 (sin Reels/Shorts); solo usar fallback si el canal no tuviera ninguno
    return normalItems.length > 0 ? normalItems : allItems;
  }

  function loadPlaylistCacheFromStorage() {
    try {
      const raw = localStorage.getItem(YT_PL_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") ytPlaylistCache = parsed;
      }
    } catch (e) {}
  }

  function savePlaylistCacheToStorage() {
    try { localStorage.setItem(YT_PL_CACHE_KEY, JSON.stringify(ytPlaylistCache)); } catch (e) {}
  }

  async function fetchPlaylistQueue(playlistId) {
    if (!playlistId) return [];
    const now = Date.now();
    const cached = ytPlaylistCache[playlistId];
    if (cached && Array.isArray(cached.items) && cached.items.length > 0 && (now - cached.fetchedAt) < YT_PL_TTL_MS) {
      return cached.items;
    }
    const feedUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;
    let xml = "";
    try {
      const res = await fetch(getProxiedUrl(feedUrl), { cache: "no-store" });
      if (res && res.ok) xml = await res.text();
    } catch (e) {}
    if (!xml) {
      try {
        const res2 = await fetch(feedUrl, { cache: "no-store" });
        if (res2 && res2.ok) xml = await res2.text();
      } catch (e) {}
    }
    const items = parseYouTubePlaylistFeed(xml);
    if (items.length > 0) {
      ytPlaylistCache[playlistId] = { items, fetchedAt: now };
      savePlaylistCacheToStorage();
      return items;
    }
    return (cached && Array.isArray(cached.items)) ? cached.items : [];
  }

  function prewarmPlaylistQueues(list) {
    if (ytPrewarmRunning || !Array.isArray(list) || !list.length) return;
    const pids = [];
    const seen = new Set();
    list.forEach(ch => {
      (ch.sources || []).forEach(s => {
        if (s && s.type === "youtube-playlist" && s.ytPlaylistId && !seen.has(s.ytPlaylistId)) {
          seen.add(s.ytPlaylistId);
          pids.push(s.ytPlaylistId);
        }
      });
    });
    if (!pids.length) return;
    ytPrewarmRunning = true;
    (async () => {
      try {
        for (let i = 0; i < pids.length; i += 3) {
          const batch = pids.slice(i, i + 3);
          await Promise.all(batch.map(pid => fetchPlaylistQueue(pid).catch(() => [])));
          await new Promise(r => setTimeout(r, 250));
        }
      } finally {
        ytPrewarmRunning = false;
      }
    })();
  }

  function advancePlaylistQueue(fromError) {
    if (!ytQueueActive || !ytQueueActive.items || !ytQueueActive.items.length) return false;
    const { playlistId, items } = ytQueueActive;
    const nextIdx = (ytQueueActive.index + 1) % items.length;
    ytQueueActive.index = nextIdx;
    ytPlaylistCursor[playlistId] = nextIdx;
    const item = items[nextIdx];
    const upcoming = items[(nextIdx + 1) % items.length];
    hooks.onVideoTitle(item.title, upcoming ? upcoming.title : "");
    if (!fromError) ytQueueConsecutiveErrors = 0;
    mountOrLoadYouTube(item.id, true);
    return true;
  }

  function ensureNativeYtHostLayout() {
    const host = getYtHostEl();
    if (!host) return;
    // Dejar 100%x100% sin transform: YouTube ABR ya multiplica por devicePixelRatio.
    // Escalar a 1920x1080 CSS creaba superficies 4K/5K y provocaba ~60% de dropped frames.
    host.style.width = "100%";
    host.style.height = "100%";
    host.style.transform = "none";
  }

  function applyYtBrightnessFilter() {
    const host = getYtHostEl();
    if (!host) return;
    const b = Math.max(100, Math.min(150, Number(currentYtBrightness) || 100));
    if (b <= 100) {
      host.style.filter = "none";
    } else {
      const bright = (b / 100).toFixed(2);
      const contrast = (1 + (b - 100) * 0.0024).toFixed(2);
      const sat = (1 + (b - 100) * 0.002).toFixed(2);
      host.style.filter = `brightness(${bright}) contrast(${contrast}) saturate(${sat})`;
    }
  }

  function ytQualityToHeight(q) {
    switch (String(q || "").toLowerCase()) {
      case "highres": return 2160;
      case "hd2160": return 2160;
      case "hd1440": return 1440;
      case "hd1080": return 1080;
      case "hd720": return 720;
      case "large": return 480;
      case "medium": return 360;
      case "small": return 240;
      case "tiny": return 144;
      default: return 0;
    }
  }

  function reportYouTubeQuality(playerObj, force) {
    if (activeEngine !== "youtube" || !playerObj) return;
    try {
      const q = typeof playerObj.getPlaybackQuality === "function" ? playerObj.getPlaybackQuality() : "";
      const h = ytQualityToHeight(q);
      if (h > 0 && (force || q !== ytLastReportedQuality)) {
        ytLastReportedQuality = q;
        lastStreamInfo = { height: h, engine: "youtube", ytQuality: q };
        hooks.onStreamInfo(lastStreamInfo);
      }
    } catch (e) {}
  }

  function startYouTubeQualityPoll() {
    clearInterval(ytQualityPollTimer);
    ytLastReportedQuality = "";
    ytQualityPollTimer = setInterval(() => {
      if (activeEngine !== "youtube" || !ytPlayer || !ytPlayerReady) {
        clearInterval(ytQualityPollTimer);
        ytQualityPollTimer = null;
        return;
      }
      reportYouTubeQuality(ytPlayer, false);
    }, 6000);
  }

  function ensureYouTubeUnmuted(playerObj) {
    if (!playerObj || activeEngine !== "youtube") return;
    try {
      if (typeof playerObj.unMute === "function") playerObj.unMute();
      if (typeof playerObj.setVolume === "function") playerObj.setVolume(100);
    } catch (e) {}
  }

  function scheduleYouTubeUnmuteVerify(playerObj) {
    clearTimeout(ytUnmuteVerifyTimer);
    ytUnmuteVerifyTimer = setTimeout(() => {
      if (activeEngine !== "youtube" || !playerObj) return;
      try {
        const muted = typeof playerObj.isMuted === "function" ? playerObj.isMuted() : true;
        const vol = typeof playerObj.getVolume === "function" ? Number(playerObj.getVolume()) : 0;
        if (muted || vol < 95) ensureYouTubeUnmuted(playerObj);
      } catch (e) {
        ensureYouTubeUnmuted(playerObj);
      }
    }, 350);
  }

  function scheduleYouTubeLiveSnapCheck(playerObj, expectedVid, attempt) {
    clearTimeout(ytLiveSnapTimer);
    if (!playerObj || activeEngine !== "youtube" || ytQueueActive || ytCurrentPlaylistId) return;
    const step = attempt || 0;
    const delays = [1200, 1600, 2200];
    if (step >= delays.length) return;
    ytLiveSnapTimer = setTimeout(() => {
      if (activeEngine !== "youtube" || ytCurrentVideoId !== expectedVid || ytQueueActive || ytCurrentPlaylistId) return;
      try {
        const dur = Number(playerObj.getDuration && playerObj.getDuration()) || 0;
        const cur = Number(playerObj.getCurrentTime && playerObj.getCurrentTime()) || 0;
        if (dur <= 0) {
          // YouTube aún no pobló getDuration() -> reintentar en el siguiente escalón
          scheduleYouTubeLiveSnapCheck(playerObj, expectedVid, step + 1);
          return;
        }
        const lag = dur - cur;
        // Vivos normales arrancan 20-45s detrás de getDuration(): NO hacer seekTo si atraso <= 3 min
        if (dur > 240 && lag > 180 && typeof playerObj.seekTo === "function") {
          playerObj.seekTo(Math.max(0, dur - 2), true);
          if (typeof playerObj.playVideo === "function") playerObj.playVideo();
          ensureYouTubeUnmuted(playerObj);
          // Verificar 1.6s después si efectivamente saltó al borde en vivo
          ytLiveSnapTimer = setTimeout(() => {
            if (activeEngine !== "youtube" || ytCurrentVideoId !== expectedVid || ytQueueActive || ytCurrentPlaylistId) return;
            try {
              const d2 = Number(playerObj.getDuration && playerObj.getDuration()) || 0;
              const c2 = Number(playerObj.getCurrentTime && playerObj.getCurrentTime()) || 0;
              if (d2 > 240 && (d2 - c2) > 180) {
                playerObj.seekTo(Math.max(0, d2 - 2), true);
                if (typeof playerObj.playVideo === "function") playerObj.playVideo();
                ensureYouTubeUnmuted(playerObj);
                // Último recurso (máx. 1 vez por sintonía): si sigue >3 min atrás tras 2do seekTo, remontar limpio
                if (!ytLiveLagRemounted) {
                  ytLiveSnapTimer = setTimeout(() => {
                    if (activeEngine !== "youtube" || ytCurrentVideoId !== expectedVid || ytQueueActive || ytCurrentPlaylistId) return;
                    try {
                      const d3 = Number(playerObj.getDuration && playerObj.getDuration()) || 0;
                      const c3 = Number(playerObj.getCurrentTime && playerObj.getCurrentTime()) || 0;
                      if (d3 > 240 && (d3 - c3) > 180) {
                        ytLiveLagRemounted = true;
                        try { ytPlayer.destroy(); } catch (e) {}
                        ytPlayer = null;
                        ytPlayerReady = false;
                        ytCurrentVideoId = null;
                        mountOrLoadYouTube(expectedVid, false, false, true);
                      }
                    } catch (e) {}
                  }, 1600);
                }
              }
            } catch (e) {}
          }, 1600);
        }
      } catch (e) {}
    }, delays[step]);
  }

  function requestYtHdQuality(playerObj) {
    if (!playerObj) return;
    try {
      const targetQ = currentMaxHeight === 480 ? "large" : (currentMaxHeight === 720 ? "hd720" : "hd1080");
      if (typeof playerObj.setPlaybackQualityRange === "function") {
        playerObj.setPlaybackQualityRange(targetQ, targetQ);
      } else if (typeof playerObj.setPlaybackQuality === "function") {
        playerObj.setPlaybackQuality(targetQ);
      }
    } catch (e) {}
  }

  function revealYtHost() {
    clearTimeout(ytRevealTimer);
    const host = getYtHostEl();
    if (host) host.style.opacity = "1";
  }

  function maskYtHostBriefly() {
    clearTimeout(ytRevealTimer);
    const host = getYtHostEl();
    if (host) host.style.opacity = "0";
    // Seguridad: revelar aunque onStateChange(1) tarde o no se dispare
    ytRevealTimer = setTimeout(revealYtHost, 1600);
  }

  function mountOrLoadYouTube(videoId, keepPlaylistQueue, isError5Retry, isLiveLagRemount) {
    const host = getYtHostEl();
    const iframe = getIframeEl();
    if (!host) return;

    // Evitar recargar el mismo videoId que ya está activo
    if (activeEngine === "youtube" && !keepPlaylistQueue && !ytCurrentPlaylistId && ytCurrentVideoId === videoId && (ytPlayerReady || ytFallbackActive)) {
      host.style.display = ytFallbackActive ? "none" : "block";
      if (ytPlayer && ytPlayerReady) {
        ensureYouTubeUnmuted(ytPlayer);
        scheduleYouTubeUnmuteVerify(ytPlayer);
      }
      revealYtHost();
      return;
    }
    clearTimeout(ytPlayingFallbackTimer);
    clearTimeout(ytAutoPlayTimer);
    clearTimeout(ytUnmuteVerifyTimer);
    clearTimeout(ytLiveSnapTimer);
    clearTimeout(ytIdleDestroyTimer);
    ytCurrentVideoId = videoId;
    ytNeedsLiveSnap = !keepPlaylistQueue;
    ytTuningGraceUntil = Date.now() + 2600;
    if (!isError5Retry) ytError5Retried = false;
    if (!isLiveLagRemount) ytLiveLagRemounted = false;
    if (!keepPlaylistQueue) {
      ytCurrentPlaylistId = null;
      ytQueueActive = null;
      ytQueueConsecutiveErrors = 0;
    }

    if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadVideoById === "function") {
      // Asegurar que no haya ningún iframe fallback corriendo en paralelo
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      ensureNativeYtHostLayout();
      applyYtBrightnessFilter();
      maskYtHostBriefly();
      startYouTubeQualityPoll();
      try {
        // Reactivar audio SIEMPRE al reutilizar ytPlayer (pauseYouTubeIfActive lo silenció al salir a HLS/Inicio)
        ensureYouTubeUnmuted(ytPlayer);
        // En vivos DVR (ej. Canal 9), pasar string videoId evita el bug de startSeconds=0 de la sintaxis objeto
        if (!keepPlaylistQueue) {
          ytPlayer.loadVideoById(videoId);
        } else {
          ytPlayer.loadVideoById({ videoId, suggestedQuality: currentMaxHeight === 480 ? "large" : (currentMaxHeight === 720 ? "hd720" : "hd1080") });
        }
        ensureYouTubeUnmuted(ytPlayer);
        scheduleYouTubeUnmuteVerify(ytPlayer);
        requestYtHdQuality(ytPlayer);
        // Watchdog anti-pausa en zapping: si YouTube queda en CUED (5) o PAUSED (2) tras cambiar de canal, reanudar
        ytAutoPlayTimer = setTimeout(() => {
          if (activeEngine !== "youtube" || !ytPlayer || !ytPlayerReady) return;
          try {
            ensureYouTubeUnmuted(ytPlayer);
            const st = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
            if (st === -1 || st === 2 || st === 5) ytPlayer.playVideo();
          } catch (e) {}
        }, 650);
        ytPlayingFallbackTimer = setTimeout(() => { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); }, 1400);
        return;
      } catch (e) {
        try { ytPlayer.destroy(); } catch (err) {}
        ytPlayer = null;
        ytPlayerReady = false;
      }
    }

    if (ytApiReady && root.YT && root.YT.Player) {
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      ensureNativeYtHostLayout();
      applyYtBrightnessFilter();
      maskYtHostBriefly();
      startYouTubeQualityPoll();
      host.innerHTML = `<div id="yt-player-inner"></div>`;
      const origin = (root.location && root.location.origin && root.location.origin.startsWith("http"))
        ? root.location.origin
        : "https://appassets.androidplatform.net";
      ytPlayer = new root.YT.Player("yt-player-inner", {
        width: "100%",
        height: "100%",
        videoId,
        playerVars: {
          autoplay: 1, mute: 0, controls: 0, disablekb: 1, fs: 0,
          modestbranding: 1, rel: 0, playsinline: 1, enablejsapi: 1,
          iv_load_policy: 3, cc_load_policy: 0,
          origin, widget_referrer: origin
        },
        events: {
          onReady: (ev) => {
            ytPlayerReady = true;
            if (activeEngine !== "youtube") {
              try { ev.target.mute(); ev.target.stopVideo(); } catch (e) {}
              return;
            }
            try {
              const ifr = ev.target.getIframe && ev.target.getIframe();
              if (ifr) {
                ifr.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
                ifr.setAttribute("tabindex", "-1");
              }
              ensureYouTubeUnmuted(ev.target);
              scheduleYouTubeUnmuteVerify(ev.target);
              requestYtHdQuality(ev.target);
              const st = ev.target.getPlayerState ? ev.target.getPlayerState() : -1;
              if (st === -1 || st === 5 || st === 2) ev.target.playVideo();
            } catch (e) {}
            ytPlayingFallbackTimer = setTimeout(() => { if (activeEngine === "youtube") { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); } }, 900);
          },
          onStateChange: (ev) => {
            if (activeEngine !== "youtube") {
              if (ev.data === 1 || ev.data === 3) {
                try { ev.target.mute(); ev.target.stopVideo(); } catch (e) {}
              }
              return;
            }
            if (ev.data === 1) {
              clearTimeout(ytPlayingFallbackTimer);
              ytQueueConsecutiveErrors = 0;
              ensureYouTubeUnmuted(ev.target);
              scheduleYouTubeUnmuteVerify(ev.target);
              reportYouTubeQuality(ev.target, true);
              if (ytNeedsLiveSnap && !ytQueueActive && !ytCurrentPlaylistId) {
                ytNeedsLiveSnap = false;
                requestYtHdQuality(ev.target);
                scheduleYouTubeLiveSnapCheck(ev.target, ytCurrentVideoId, 0);
              }
              revealYtHost();
              hooks.onPlaying({ engine: "youtube" });
              if (ytQueueActive && ytQueueActive.items && ytQueueActive.items[ytQueueActive.index]) {
                const cur = ytQueueActive.items[ytQueueActive.index];
                const nxt = ytQueueActive.items[(ytQueueActive.index + 1) % ytQueueActive.items.length];
                hooks.onVideoTitle(cur.title, nxt ? nxt.title : "");
              } else if (ytCurrentPlaylistId) {
                try {
                  const vd = ev.target.getVideoData && ev.target.getVideoData();
                  if (vd && vd.title) hooks.onVideoTitle(vd.title, "");
                } catch (e) {}
              }
            } else if (ev.data === 0 && ytQueueActive) {
              // Fin de video en cola simulada -> avanzar automáticamente al siguiente sin UI de playlist
              advancePlaylistQueue(false);
            } else if (ev.data === 3) {
              ensureYouTubeUnmuted(ev.target);
            } else if ((ev.data === 5 || ev.data === 2) && Date.now() < ytTuningGraceUntil) {
              // Video quedó en CUED o PAUSED al sintonizar (ej. Canal Rural) -> arrancar reproducción automáticamente
              ensureYouTubeUnmuted(ev.target);
              try { ev.target.playVideo(); } catch (e) {}
            } else if ((ev.data === -1 || ev.data === 5) && (ytQueueActive || ytCurrentPlaylistId)) {
              maskYtHostBriefly();
            }
          },
          onPlaybackQualityChange: (ev) => {
            reportYouTubeQuality(ev.target, true);
          },
          onError: (ev) => {
            // Recuperación automática ante YT_ERROR_5 (fallo transitorio del decoder HTML5):
            // destruir y remontar el reproductor 1 vez antes de reportar error al usuario
            if (ev && ev.data === 5 && !ytError5Retried && ytCurrentVideoId) {
              ytError5Retried = true;
              const retryVid = ytCurrentVideoId;
              const keepQueue = !!ytQueueActive;
              try { if (ytPlayer && typeof ytPlayer.destroy === "function") ytPlayer.destroy(); } catch (e) {}
              ytPlayer = null;
              ytPlayerReady = false;
              ytCurrentVideoId = null;
              setTimeout(() => {
                if (activeEngine === "youtube") mountOrLoadYouTube(retryVid, keepQueue, true);
              }, 350);
              return;
            }
            if (ytQueueActive && ytQueueActive.items && ytQueueActive.items.length > 1 && ytQueueConsecutiveErrors < 4) {
              ytQueueConsecutiveErrors++;
              advancePlaylistQueue(true);
              return;
            }
            handlePlaybackFailure("YT_ERROR_" + ev.data, "Señal YouTube no disponible");
          }
        }
      });
      return;
    }

    // Fallback limpio solo si la API aún no terminó de cargar en los primeros ms del arranque
    ensureYtApi();
    if (iframe) {
      const origin = (root.location && root.location.origin && root.location.origin.startsWith("http"))
        ? root.location.origin
        : "https://appassets.androidplatform.net";
      const encOrigin = encodeURIComponent(origin);
      ytFallbackActive = true;
      host.style.display = "none";
      iframe.style.display = "block";
      iframe.src = `https://www.youtube.com/embed/${videoId}?autoplay=1&controls=0&disablekb=1&fs=0&modestbranding=1&rel=0&playsinline=1&enablejsapi=1&iv_load_policy=3&cc_load_policy=0&origin=${encOrigin}&widget_referrer=${encOrigin}`;
      ytPlayingFallbackTimer = setTimeout(() => hooks.onPlaying({ engine: "youtube" }), 900);
    }
  }

  async function mountOrLoadYouTubePlaylist(playlistId, expectedChannelIdx) {
    const host = getYtHostEl();
    const iframe = getIframeEl();
    if (!host || !playlistId) return;

    if (activeEngine === "youtube" && ytCurrentPlaylistId === playlistId && (ytPlayerReady || ytFallbackActive)) {
      host.style.display = ytFallbackActive ? "none" : "block";
      if (ytPlayer && ytPlayerReady) {
        ensureYouTubeUnmuted(ytPlayer);
        scheduleYouTubeUnmuteVerify(ytPlayer);
      }
      revealYtHost();
      return;
    }
    clearTimeout(ytPlayingFallbackTimer);
    clearTimeout(ytUnmuteVerifyTimer);
    clearTimeout(ytIdleDestroyTimer);
    ytCurrentPlaylistId = playlistId;
    ytQueueConsecutiveErrors = 0;

    // 1. Camino preferido: cola RSS de videos individuales (cero botones ⏮ ❚❚ ⏭ y zapping instantáneo)
    const items = await fetchPlaylistQueue(playlistId).catch(() => []);
    if (expectedChannelIdx !== undefined && currentIndex !== expectedChannelIdx) return;
    if (items.length > 0) {
      const idx = (ytPlaylistCursor[playlistId] || 0) % items.length;
      ytQueueActive = { playlistId, items, index: idx };
      const cur = items[idx];
      const nxt = items[(idx + 1) % items.length];
      hooks.onVideoTitle(cur.title, nxt ? nxt.title : "");
      mountOrLoadYouTube(cur.id, true);
      return;
    }

    // 2. Respaldo si el feed RSS no respondió: loadPlaylist nativo de YouTube
    ytQueueActive = null;
    ytCurrentVideoId = null;

    if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadPlaylist === "function") {
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      maskYtHostBriefly();
      try {
        ensureYouTubeUnmuted(ytPlayer);
        ytPlayer.loadPlaylist({ listType: "playlist", list: playlistId, index: 0 });
        ensureYouTubeUnmuted(ytPlayer);
        scheduleYouTubeUnmuteVerify(ytPlayer);
        ytPlayingFallbackTimer = setTimeout(() => { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); }, 1800);
        return;
      } catch (e) {
        try { ytPlayer.destroy(); } catch (err) {}
        ytPlayer = null;
        ytPlayerReady = false;
      }
    }

    if (ytApiReady && root.YT && root.YT.Player) {
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      ensureNativeYtHostLayout();
      applyYtBrightnessFilter();
      maskYtHostBriefly();
      startYouTubeQualityPoll();
      host.innerHTML = `<div id="yt-player-inner"></div>`;
      const origin = (root.location && root.location.origin && root.location.origin.startsWith("http"))
        ? root.location.origin
        : "https://appassets.androidplatform.net";
      ytPlayer = new root.YT.Player("yt-player-inner", {
        width: "100%",
        height: "100%",
        playerVars: {
          listType: "playlist", list: playlistId,
          autoplay: 1, mute: 0, controls: 0, disablekb: 1, fs: 0,
          modestbranding: 1, rel: 0, playsinline: 1, enablejsapi: 1,
          iv_load_policy: 3, cc_load_policy: 0, loop: 1,
          origin, widget_referrer: origin
        },
        events: {
          onReady: (ev) => {
            ytPlayerReady = true;
            if (activeEngine !== "youtube") {
              try { ev.target.mute(); ev.target.stopVideo(); } catch (e) {}
              return;
            }
            try {
              const ifr = ev.target.getIframe && ev.target.getIframe();
              if (ifr) {
                ifr.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
                ifr.setAttribute("tabindex", "-1");
              }
              ensureYouTubeUnmuted(ev.target);
              scheduleYouTubeUnmuteVerify(ev.target);
              const st = ev.target.getPlayerState ? ev.target.getPlayerState() : -1;
              if (st === -1 || st === 5 || st === 2) ev.target.playVideo();
            } catch (e) {}
            ytPlayingFallbackTimer = setTimeout(() => { if (activeEngine === "youtube") { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); } }, 1400);
          },
          onStateChange: (ev) => {
            if (activeEngine !== "youtube") {
              if (ev.data === 1 || ev.data === 3) {
                try { ev.target.mute(); ev.target.stopVideo(); } catch (e) {}
              }
              return;
            }
            if (ev.data === 1) {
              clearTimeout(ytPlayingFallbackTimer);
              ensureYouTubeUnmuted(ev.target);
              scheduleYouTubeUnmuteVerify(ev.target);
              revealYtHost();
              hooks.onPlaying({ engine: "youtube" });
              try {
                const vd = ev.target.getVideoData && ev.target.getVideoData();
                if (vd && vd.title) hooks.onVideoTitle(vd.title, "");
              } catch (e) {}
            } else if (ev.data === 3) {
              ensureYouTubeUnmuted(ev.target);
            } else if ((ev.data === -1 || ev.data === 5) && ytCurrentPlaylistId) {
              maskYtHostBriefly();
            }
          },
          onError: (ev) => handlePlaybackFailure("YT_PL_ERROR_" + ev.data, "Playlist no disponible")
        }
      });
      return;
    }

    ensureYtApi();
    if (iframe) {
      const origin = (root.location && root.location.origin && root.location.origin.startsWith("http"))
        ? root.location.origin
        : "https://appassets.androidplatform.net";
      const encOrigin = encodeURIComponent(origin);
      ytFallbackActive = true;
      host.style.display = "none";
      iframe.style.display = "block";
      iframe.src = `https://www.youtube.com/embed/videoseries?list=${playlistId}&autoplay=1&controls=0&disablekb=1&fs=0&modestbranding=1&rel=0&playsinline=1&enablejsapi=1&iv_load_policy=3&cc_load_policy=0&origin=${encOrigin}&widget_referrer=${encOrigin}`;
      ytPlayingFallbackTimer = setTimeout(() => hooks.onPlaying({ engine: "youtube" }), 1200);
    }
  }

  function pauseYouTubeIfActive() {
    clearTimeout(ytPlayingFallbackTimer);
    clearTimeout(ytRevealTimer);
    clearTimeout(ytAutoPlayTimer);
    clearTimeout(ytUnmuteVerifyTimer);
    clearTimeout(ytLiveSnapTimer);
    clearInterval(ytQualityPollTimer);
    ytQualityPollTimer = null;
    ytLastReportedQuality = "";
    const host = getYtHostEl();
    ytCurrentVideoId = null;
    ytCurrentPlaylistId = null;
    ytQueueActive = null;
    ytQueueConsecutiveErrors = 0;
    ytFallbackActive = false;
    if (ytPlayer && ytPlayerReady) {
      try {
        // Silenciar y detener primero para evitar audio mezclado y liberar el decodificador hardware
        if (typeof ytPlayer.mute === "function") ytPlayer.mute();
        if (typeof ytPlayer.stopVideo === "function") ytPlayer.stopVideo();
        else if (typeof ytPlayer.pauseVideo === "function") ytPlayer.pauseVideo();
      } catch (e) {}
    } else if (ytPlayer) {
      // Si el iframe de YouTube todavía estaba inicializando, destruirlo de inmediato para que no suene sobre ExoPlayer
      try { if (typeof ytPlayer.destroy === "function") ytPlayer.destroy(); } catch (e) {}
      ytPlayer = null;
      ytPlayerReady = false;
      if (host) host.innerHTML = "";
    }
    if (host) {
      host.style.opacity = "1";
      host.style.display = "none";
    }
    // Liberar ~80-150 MB de RAM del iframe de YouTube tras 25s viendo canales HLS o en el menú principal
    clearTimeout(ytIdleDestroyTimer);
    if (ytPlayer) {
      ytIdleDestroyTimer = setTimeout(() => {
        if (activeEngine === "youtube") return;
        try { if (ytPlayer && typeof ytPlayer.destroy === "function") ytPlayer.destroy(); } catch (e) {}
        ytPlayer = null;
        ytPlayerReady = false;
        const h = getYtHostEl();
        if (h) h.innerHTML = "";
      }, 25_000);
    }
  }

  async function getTelefeToken(channel, forceRefresh) {
    const now = Date.now();
    if (!forceRefresh && telefeTokenCache.token && (now - telefeTokenCache.fetchedAt) < telefeTokenCache.ttlMs) {
      return telefeTokenCache.token;
    }
    if (!channel || !channel.tokenApiUrl) return null;
    const resp = await fetch(getProxiedUrl(channel.tokenApiUrl), { cache: "no-store" });
    if (!resp.ok) throw new Error("Token HTTP " + resp.status);
    const data = await resp.json();
    if (!data || !data.access_token) throw new Error("Token vacío");
    telefeTokenCache = { token: data.access_token, fetchedAt: now, ttlMs: 12 * 60 * 1000 };
    return data.access_token;
  }

  function prewarmTelefeToken() {
    const telefe = channels.find(c => c.id === "telefe");
    if (telefe) getTelefeToken(telefe, false).catch(() => {});
  }

  function prefetchNeighbors() {
    if (!(root.AndroidBridge && typeof root.AndroidBridge.prefetchUrls === "function") || !channels.length) return;
    const indices = new Set([
      (currentIndex + 1) % channels.length,
      (currentIndex - 1 + channels.length) % channels.length
    ]);
    if (previousIndex !== null) indices.add(previousIndex);

    const payload = [];
    indices.forEach(idx => {
      const ch = channels[idx];
      if (!ch || !ch.sources || !ch.sources.length) return;
      const src = ch.sources[ch.currentSourceIndex || 0];
      if (src && src.type === "hls" && src.url) {
        payload.push({
          url: src.useProxy ? getProxiedUrl(src.url) : src.url,
          headersJson: src.headers ? JSON.stringify(src.headers) : ""
        });
      }
    });
    if (payload.length > 0) {
      try { root.AndroidBridge.prefetchUrls(JSON.stringify(payload)); } catch (e) {}
    }
  }

  /* Debounce a partir de la 3ra pulsación rápida de CH+/CH- (y coalescing de 280ms en YouTube Playlist para evitar lag) */
  function changeChannelRelative(delta) {
    if (!channels.length) return;
    const now = Date.now();
    if (now - surfLastTapAt > 900) surfTapCount = 0;
    surfTapCount++;
    surfLastTapAt = now;

    let next = (currentIndex + delta) % channels.length;
    if (next < 0) next = channels.length - 1;

    const nextCh = channels[next];
    const nextSrc = getCurrentSource(nextCh);
    const nextType = (nextSrc && nextSrc.type) || (nextCh && nextCh.type) || "";
    const isYtPlaylistZap = (nextType === "youtube-playlist");

    if (surfTapCount >= 3 || isYtPlaylistZap) {
      previewChannelSwitch(next);
      clearTimeout(surfTimer);
      const waitMs = surfTapCount >= 3 ? 380 : 280;
      surfTimer = setTimeout(() => {
        surfTapCount = 0;
        commitChannelPlay(currentIndex);
      }, waitMs);
    } else {
      clearTimeout(surfTimer);
      openChannel(next);
    }
  }

  function previewChannelSwitch(index) {
    if (currentIndex !== index) previousIndex = currentIndex;
    currentIndex = index;
    const ch = channels[currentIndex];
    hooks.onChannelSwitched(ch, currentIndex, previousIndex, true);
    hooks.onToast({ number: ch.number, name: ch.name, subtitle: "Cambiando..." });
  }

  function openChannel(index) {
    if (!channels[index]) return;
    clearTimeout(surfTimer);
    if (currentIndex !== index) previousIndex = currentIndex;
    currentIndex = index;
    triedSourceIndices = new Set();

    const ch = channels[currentIndex];
    if (root.AndySourceHealth) {
      ch.currentSourceIndex = root.AndySourceHealth.pickBestAvailableSourceIndex(ch, []);
    }
    hooks.onChannelSwitched(ch, currentIndex, previousIndex, false);
    hooks.onToast({ number: ch.number, name: ch.name });
    commitChannelPlay(currentIndex);
  }

  function getCurrentSource(channel) {
    if (!channel) return null;
    if (Array.isArray(channel.sources) && channel.sources.length > 0) {
      return channel.sources[channel.currentSourceIndex || 0] || channel.sources[0];
    }
    return channel;
  }

  function clearWebMedia(keepExoSurface) {
    clearTimeout(embedTimeout);
    if (hlsInstance) { try { hlsInstance.destroy(); } catch (e) {} hlsInstance = null; }
    const v = getVideoEl();
    if (v) { v.pause(); v.removeAttribute("src"); v.load(); v.style.display = "none"; }
    const iframe = getIframeEl();
    if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
    if (!keepExoSurface && root.AndroidBridge && typeof root.AndroidBridge.stopNativeHls === "function") {
      root.AndroidBridge.stopNativeHls();
    }
  }

  function setTransparentBackdrop(transparent) {
    const bg = transparent ? "transparent" : "#000000";
    if (document.documentElement) document.documentElement.style.backgroundColor = transparent ? "transparent" : "#070b14";
    document.body.style.backgroundColor = transparent ? "transparent" : "#070b14";
    const vp = document.getElementById("view-player");
    const vw = document.getElementById("video-wrapper");
    if (vp) vp.style.background = bg;
    if (vw) vw.style.background = bg;
  }

  async function commitChannelPlay(targetIdx) {
    const channel = channels[targetIdx];
    if (!channel) return;
    const source = getCurrentSource(channel);
    if (!source) return;

    const srcIdx = channel.currentSourceIndex || 0;
    triedSourceIndices.add(srcIdx);
    lastStreamInfo = {};
    hooks.onStreamInfo({});
    hooks.onLoading(`Sintonizando ${channel.name}...`);

    const sourceType = source.type || channel.type;
    const goingToNativeExo = hasNativeAndroid() && (sourceType === "hls" || sourceType === "telefe-token") && source.preferNativeAndroid !== false;

    if (!goingToNativeExo) {
      clearWebMedia(false);
      setTransparentBackdrop(false);
    } else {
      clearWebMedia(true);
      pauseYouTubeIfActive();
      setTransparentBackdrop(true);
    }

    if (sourceType === "hls") {
      const rawUrl = source.url || channel.hlsUrl;
      await startHls(channel, source, source.useProxy ? getProxiedUrl(rawUrl) : rawUrl, false);
    } else if (sourceType === "telefe-token") {
      await startTelefeToken(channel, source, false);
    } else if (sourceType === "telefe-official") {
      await startTelefeOfficialEmbed(channel, source);
    } else if (sourceType === "youtube-live") {
      activeEngine = "youtube";
      setReferrerPolicy("strict-origin-when-cross-origin");
      if (source.ytVideoId) {
        mountOrLoadYouTube(source.ytVideoId);
        autoHealYouTubeInBackground(channel, source, targetIdx);
      } else {
        autoHealYouTubeInBackground(channel, source, targetIdx, true);
      }
    } else if (sourceType === "youtube-playlist") {
      activeEngine = "youtube";
      setReferrerPolicy("strict-origin-when-cross-origin");
      mountOrLoadYouTubePlaylist(source.ytPlaylistId, targetIdx);
    } else if (sourceType === "embed") {
      pauseYouTubeIfActive();
      activeEngine = "embed";
      setReferrerPolicy("strict-origin-when-cross-origin");
      const iframe = getIframeEl();
      if (iframe) {
        iframe.style.display = "block";
        iframe.src = source.url || channel.embedUrl;
        embedTimeout = setTimeout(() => { if (currentIndex === targetIdx) hooks.onPlaying({ engine: "embed" }); }, 2500);
        iframe.onload = () => { if (currentIndex === targetIdx) { clearTimeout(embedTimeout); hooks.onPlaying({ engine: "embed" }); } };
      }
    }

    setTimeout(prefetchNeighbors, 1500);
  }

  async function startTelefeToken(channel, source, forceRefresh) {
    const activeIdx = currentIndex;
    try {
      const token = await getTelefeToken(channel, forceRefresh);
      if (currentIndex !== activeIdx) return;
      const streamId = source.streamId || channel.streamId;
      const proxiedM3u8 = getProxiedUrl(`https://mdstrm.com/live-stream-playlist/${streamId}.m3u8?access_token=${token}`);
      await startHls(channel, source, proxiedM3u8, false);
    } catch (e) {
      handlePlaybackFailure("TELEFE_TOKEN_ERR", e.message);
    }
  }

  async function startTelefeOfficialEmbed(channel, source) {
    const activeIdx = currentIndex;
    try {
      const token = await getTelefeToken(channel, false);
      if (currentIndex !== activeIdx) return;
      pauseYouTubeIfActive();
      activeEngine = "embed";
      setReferrerPolicy("no-referrer-when-downgrade");
      const iframe = getIframeEl();
      if (iframe) {
        iframe.style.display = "block";
        iframe.src = `https://mdstrm.com/live-stream/${source.streamId}?player=${source.playerId}&access_token=${token}&autoplay=true`;
        setTimeout(() => { if (currentIndex === activeIdx) hooks.onPlaying({ engine: "embed" }); }, 1400);
      }
    } catch (e) {
      handlePlaybackFailure("TELEFE_EMBED_ERR", e.message);
    }
  }

  async function startHls(channel, source, playbackUrl, forceWebHlsJs) {
    if (!forceWebHlsJs && hasNativeAndroid() && source.preferNativeAndroid !== false) {
      activeEngine = "exoplayer";
      setTransparentBackdrop(true);
      const hdrJson = source.headers ? JSON.stringify(source.headers) : "";
      root.AndroidBridge.playNativeHlsAdvanced(playbackUrl, hdrJson, true);
      return;
    }

    pauseYouTubeIfActive();
    setTransparentBackdrop(false);
    setReferrerPolicy("no-referrer");
    activeEngine = "hlsjs";
    const video = getVideoEl();
    if (!video) return;
    video.style.display = "block";
    video.muted = false;

    const needsProxy = source.useProxy || !!(source.headers && Object.keys(source.headers).length);
    const targetUrl = (needsProxy && !playbackUrl.includes(CLOUDFLARE_PROXY_URL)) ? getProxiedUrl(playbackUrl) : playbackUrl;

    try {
      const HlsLib = await ensureHlsJs();
      if (HlsLib && HlsLib.isSupported()) {
        const cfg = {
          enableWorker: true, lowLatencyMode: true, backBufferLength: 180,
          maxBufferLength: 25, manifestLoadingTimeOut: 9000, manifestLoadingMaxRetry: 2
        };
        if (needsProxy) {
          class ProxyLoader extends HlsLib.DefaultConfig.loader {
            load(context, config, callbacks) {
              if (context.url && !context.url.includes(CLOUDFLARE_PROXY_URL)) context.url = getProxiedUrl(context.url);
              super.load(context, config, callbacks);
            }
          }
          cfg.loader = ProxyLoader;
        }
        hlsInstance = new HlsLib(cfg);
        hlsInstance.loadSource(targetUrl);
        hlsInstance.attachMedia(video);
        hlsInstance.on(HlsLib.Events.MANIFEST_PARSED, () => {
          hooks.onPlaying({ engine: "hlsjs" });
          video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
        });
        hlsInstance.on(HlsLib.Events.ERROR, (ev, data) => {
          if (data && data.fatal) {
            if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR) hlsInstance.recoverMediaError();
            else handlePlaybackFailure("HLSJS_FATAL", data.details || "Error HLS");
          }
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = targetUrl;
        video.play().catch(() => {});
        hooks.onPlaying({ engine: "hlsjs" });
      }
    } catch (err) {
      handlePlaybackFailure("HLSJS_INIT", err.message);
    }
  }

  async function autoHealYouTubeInBackground(channel, source, targetIdx, mustResolveNow) {
    const pageUrl = source.ytLivePageUrl || source.altLivePageUrl;
    if (!pageUrl || !CLOUDFLARE_PROXY_URL) {
      if (mustResolveNow) handlePlaybackFailure("YT_NO_LIVE_ID", "Sin vivo activo");
      return;
    }
    try {
      const resp = await fetch(getProxiedUrl(pageUrl));
      if (!resp.ok) {
        if (mustResolveNow) handlePlaybackFailure("YT_RESOLVE_HTTP_" + resp.status, "Sin vivo activo");
        return;
      }
      const html = await resp.text();
      const isLive = /"isLive"\s*:\s*true/i.test(html) || /"isLiveNow"\s*:\s*true/i.test(html);
      const canon = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/);
      const detected = isLive && canon ? canon[1] : null;
      if (detected && detected !== source.ytVideoId) {
        source.ytVideoId = detected;
        // Siempre cambiar al videoId EN VIVO actual (el anterior puede haber quedado como grabación VOD terminada)
        if (currentIndex === targetIdx && activeEngine === "youtube") {
          mountOrLoadYouTube(detected);
        }
      } else if (mustResolveNow) {
        handlePlaybackFailure("YT_OFFLINE", "El canal no está transmitiendo en vivo ahora");
      }
    } catch (e) {
      if (mustResolveNow) handlePlaybackFailure("YT_RESOLVE_ERR", e.message);
    }
  }

  function snapYouTubeToLiveEdge() {
    if (activeEngine !== "youtube" || ytQueueActive || ytCurrentPlaylistId) return false;
    const ch = channels[currentIndex];
    const src = getCurrentSource(ch);
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.seekTo === "function") {
      try {
        const dur = Number(ytPlayer.getDuration && ytPlayer.getDuration()) || 0;
        if (dur > 0) ytPlayer.seekTo(Math.max(0, dur - 1), true);
        if (typeof ytPlayer.playVideo === "function") ytPlayer.playVideo();
      } catch (e) {}
      // Verificar en 1000ms si YouTube siguió atrasado (ocurre tras varias horas de TV suspendida) -> remontar limpio
      const expectedIdx = currentIndex;
      const expectedVid = src && src.ytVideoId;
      setTimeout(() => {
        if (currentIndex !== expectedIdx || activeEngine !== "youtube" || !ytPlayer || !ytPlayerReady) return;
        try {
          const d2 = Number(ytPlayer.getDuration && ytPlayer.getDuration()) || 0;
          const c2 = Number(ytPlayer.getCurrentTime && ytPlayer.getCurrentTime()) || 0;
          if (d2 > 60 && (d2 - c2) > 40 && expectedVid) {
            try { ytPlayer.destroy(); } catch (e) {}
            ytPlayer = null;
            ytPlayerReady = false;
            ytCurrentVideoId = null;
            mountOrLoadYouTube(expectedVid, false);
          }
        } catch (e) {}
      }, 1000);
    }
    // También comprobar en segundo plano si el canal rotó a una nueva transmisión en vivo
    if (ch && src && src.type === "youtube-live" && (src.ytLivePageUrl || src.altLivePageUrl)) {
      autoHealYouTubeInBackground(ch, src, currentIndex, false);
    }
    return true;
  }

  function handlePlaybackFailure(code) {
    const channel = channels[currentIndex];
    if (!channel) return;
    const source = getCurrentSource(channel);

    if (source && source.type === "telefe-token" && (code === "HTTP_403" || code === "HTTP_404") && !source._retriedFreshToken) {
      source._retriedFreshToken = true;
      startTelefeToken(channel, source, true);
      return;
    }
    if (source) source._retriedFreshToken = false;

    if (code === "DECODE_ERROR" && activeEngine === "exoplayer" && source && source.url) {
      startHls(channel, source, source.useProxy ? getProxiedUrl(source.url) : source.url, true);
      return;
    }

    if (root.AndySourceHealth && source) root.AndySourceHealth.recordRuntimeFailure(channel, source, code);

    if (channel.sources && channel.sources.length > 1) {
      const nextIdx = root.AndySourceHealth
        ? root.AndySourceHealth.pickBestAvailableSourceIndex(channel, Array.from(triedSourceIndices))
        : ((channel.currentSourceIndex || 0) + 1) % channel.sources.length;
      if (!triedSourceIndices.has(nextIdx)) {
        channel.currentSourceIndex = nextIdx;
        const nextSrc = channel.sources[nextIdx];
        hooks.onToast({ number: channel.number, name: channel.name, subtitle: `Cambiando a ${nextSrc.label || "respaldo"}...` });
        commitChannelPlay(currentIndex);
        return;
      }
    }

    hooks.onErrorNotice(
      `Señal de ${channel.name} no disponible`,
      `No pudimos conectar con las fuentes activas (${code}). Podés reintentar o cambiar de canal.`
    );
  }

  function switchChannelSourceManual() {
    const channel = channels[currentIndex];
    if (!channel || !channel.sources || channel.sources.length === 0) return;
    if (channel.sources.length === 1) {
      const only = channel.sources[0];
      // En canales simulados YouTube Playlist, el botón Señal/Amarillo salta al siguiente video!
      if (only.type === "youtube-playlist") {
        if (ytQueueActive && ytQueueActive.items && ytQueueActive.items.length > 1) {
          advancePlaylistQueue(false);
          const curItem = ytQueueActive.items[ytQueueActive.index];
          hooks.onToast({ number: channel.number, name: channel.name, subtitle: curItem ? curItem.title : "Siguiente video..." });
          return;
        }
        if (ytPlayer && ytPlayerReady && typeof ytPlayer.nextVideo === "function") {
          try {
            maskYtHostBriefly();
            ytPlayer.nextVideo();
            hooks.onToast({ number: channel.number, name: channel.name, subtitle: "Siguiente video..." });
            return;
          } catch (e) {}
        }
      }
      if (only.type === "youtube-live") {
        snapYouTubeToLiveEdge();
        hooks.onToast({ number: channel.number, name: channel.name, subtitle: "Sincronizando al borde en vivo..." });
        return;
      }
      hooks.onToast({
        number: channel.number,
        name: channel.name,
        subtitle: `Única fuente disponible (${only.label || "Recargando..."})`
      });
      triedSourceIndices = new Set();
      commitChannelPlay(currentIndex);
      return;
    }
    channel.currentSourceIndex = ((channel.currentSourceIndex || 0) + 1) % channel.sources.length;
    triedSourceIndices = new Set();
    const src = getCurrentSource(channel);
    hooks.onChannelSwitched(channel, currentIndex, previousIndex, false);
    hooks.onToast({ number: channel.number, name: channel.name, subtitle: src.label || `Señal ${channel.currentSourceIndex + 1}/${channel.sources.length}` });
    commitChannelPlay(currentIndex);
  }

  function stopPlayback() {
    clearTimeout(surfTimer);
    pauseYouTubeIfActive();
    clearWebMedia(false);
    setTransparentBackdrop(false);
    activeEngine = "none";
  }

  function cycleAspectRatio() {
    currentAspectIndex = (currentAspectIndex + 1) % ASPECT_MODES.length;
    const mode = ASPECT_MODES[currentAspectIndex];
    try { localStorage.setItem(STORAGE_ASPECT, String(currentAspectIndex)); } catch (e) {}
    const v = getVideoEl();
    if (v) v.style.objectFit = mode.id;
    if (root.AndroidBridge && typeof root.AndroidBridge.setVideoAspectMode === "function") {
      root.AndroidBridge.setVideoAspectMode(mode.id);
    }
    hooks.onToast({ number: "TV", name: `Formato: ${mode.label}` });
    return mode;
  }

  function setLoudnessGain(gainMb) {
    currentLoudnessMb = Number(gainMb) || 0;
    try { localStorage.setItem(STORAGE_LOUDNESS, String(currentLoudnessMb)); } catch (e) {}
    if (root.AndroidBridge && typeof root.AndroidBridge.setLoudnessGainMb === "function") {
      root.AndroidBridge.setLoudnessGainMb(currentLoudnessMb);
    }
  }

  function setMaxVideoHeight(maxH) {
    currentMaxHeight = Number(maxH) || 0;
    try { localStorage.setItem(STORAGE_MAX_HEIGHT, String(currentMaxHeight)); } catch (e) {}
    if (root.AndroidBridge && typeof root.AndroidBridge.setMaxVideoHeight === "function") {
      root.AndroidBridge.setMaxVideoHeight(currentMaxHeight);
    }
    if (activeEngine === "youtube" && ytPlayer && ytPlayerReady) {
      requestYtHdQuality(ytPlayer);
    }
  }

  function setYouTubeBrightness(pct) {
    currentYtBrightness = Math.max(100, Math.min(150, Number(pct) || 100));
    try { localStorage.setItem(STORAGE_YT_BRIGHTNESS, String(currentYtBrightness)); } catch (e) {}
    applyYtBrightnessFilter();
  }

  function restorePreferences() {
    try {
      const a = parseInt(localStorage.getItem(STORAGE_ASPECT) || "0", 10);
      if (a >= 0 && a < ASPECT_MODES.length) currentAspectIndex = a;
      const l = parseInt(localStorage.getItem(STORAGE_LOUDNESS) || "0", 10);
      if (!isNaN(l)) setLoudnessGain(l);
      const q = parseInt(localStorage.getItem(STORAGE_MAX_HEIGHT) || "0", 10);
      if (!isNaN(q)) setMaxVideoHeight(q);
      const b = parseInt(localStorage.getItem(STORAGE_YT_BRIGHTNESS) || "100", 10);
      if (!isNaN(b) && b >= 100 && b <= 150) currentYtBrightness = b;
      applyYtBrightnessFilter();
    } catch (e) {}
  }

  root.onNativeVideoPlaying = (info) => {
    const src = getCurrentSource(channels[currentIndex]);
    if (root.AndySourceHealth && src) root.AndySourceHealth.clearCooldown(src);
    if (info) { lastStreamInfo = info; hooks.onStreamInfo(info); }
    hooks.onPlaying({ engine: "exoplayer", info });
  };
  root.onNativeStreamInfo = (info) => { if (info) { lastStreamInfo = info; hooks.onStreamInfo(info); } };
  root.onNativeVideoError = (code) => handlePlaybackFailure(code || "NATIVE_ERR");

  function init(channelList, callbackHooks) {
    channels = channelList || [];
    hooks = Object.assign(hooks, callbackHooks || {});
    loadPlaylistCacheFromStorage();
    restorePreferences();
    ensureNativeYtHostLayout();
    // Precargar la API de YouTube en segundo plano al iniciar para que el primer canal YT cargue sin doble arranque
    setTimeout(ensureYtApi, 600);
    setTimeout(prewarmTelefeToken, 2000);
    setTimeout(() => prewarmPlaylistQueues(channels), 2400);
  }

  root.AndyPlayer = {
    init,
    setChannels: (list) => {
      channels = list || [];
      setTimeout(() => prewarmPlaylistQueues(channels), 900);
    },
    openChannel, commitChannelPlay, changeChannelRelative,
    switchChannelSourceManual, stopPlayback, cycleAspectRatio,
    setLoudnessGain, setMaxVideoHeight, setYouTubeBrightness, getProxiedUrl,
    getCurrentChannel: () => channels[currentIndex] || null,
    getCurrentSource: () => getCurrentSource(channels[currentIndex]),
    getCurrentIndex: () => currentIndex,
    getPreviousIndex: () => previousIndex,
    getEngine: () => activeEngine,
    getAspectMode: () => ASPECT_MODES[currentAspectIndex],
    getLoudnessGain: () => currentLoudnessMb,
    getMaxVideoHeight: () => currentMaxHeight,
    getYouTubeBrightness: () => currentYtBrightness,
    getStreamInfo: () => lastStreamInfo,
    snapYouTubeToLiveEdge,
    _internals: { parseYouTubePlaylistFeed, decodeXmlEntities },
    CLOUDFLARE_PROXY_URL
  };
})(typeof window !== "undefined" ? window : globalThis);
