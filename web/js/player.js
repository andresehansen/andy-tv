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

  let hlsScriptPromise = null;
  let hlsInstance = null;
  let embedTimeout = null;

  let currentAspectIndex = 0;
  let currentLoudnessMb = 0;
  let currentMaxHeight = 0;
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

  function mountOrLoadYouTube(videoId) {
    const host = getYtHostEl();
    const iframe = getIframeEl();
    if (!host) return;

    // Evitar recargar el mismo videoId que ya está activo
    if (activeEngine === "youtube" && !ytCurrentPlaylistId && ytCurrentVideoId === videoId && (ytPlayerReady || ytFallbackActive)) {
      host.style.display = ytFallbackActive ? "none" : "block";
      revealYtHost();
      return;
    }
    clearTimeout(ytPlayingFallbackTimer);
    ytCurrentVideoId = videoId;
    ytCurrentPlaylistId = null;

    if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadVideoById === "function") {
      // Asegurar que no haya ningún iframe fallback corriendo en paralelo
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      maskYtHostBriefly();
      try {
        // loadVideoById ya inicia reproducción automática; NO llamar playVideo() encima para evitar tartamudeo
        ytPlayer.loadVideoById({ videoId });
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
      maskYtHostBriefly();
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
            try {
              const ifr = ev.target.getIframe && ev.target.getIframe();
              if (ifr) {
                ifr.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
                ifr.setAttribute("tabindex", "-1");
              }
              ev.target.unMute();
              const st = ev.target.getPlayerState ? ev.target.getPlayerState() : -1;
              if (st === -1 || st === 5 || st === 2) ev.target.playVideo();
            } catch (e) {}
            ytPlayingFallbackTimer = setTimeout(() => { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); }, 900);
          },
          onStateChange: (ev) => {
            if (ev.data === 1) {
              clearTimeout(ytPlayingFallbackTimer);
              revealYtHost();
              hooks.onPlaying({ engine: "youtube" });
              try {
                const vd = ev.target.getVideoData && ev.target.getVideoData();
                if (vd && vd.title && ytCurrentPlaylistId) hooks.onVideoTitle(vd.title);
              } catch (e) {}
            } else if ((ev.data === -1 || ev.data === 5) && ytCurrentPlaylistId) {
              // Ocultar brevemente la transición entre videos de playlist para evitar destellos de UI
              maskYtHostBriefly();
            }
            if (root.AndyTimeshift) root.AndyTimeshift.pollState();
          },
          onError: (ev) => handlePlaybackFailure("YT_ERROR_" + ev.data, "Señal YouTube no disponible")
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

  function mountOrLoadYouTubePlaylist(playlistId) {
    const host = getYtHostEl();
    const iframe = getIframeEl();
    if (!host || !playlistId) return;

    if (activeEngine === "youtube" && ytCurrentPlaylistId === playlistId && (ytPlayerReady || ytFallbackActive)) {
      host.style.display = ytFallbackActive ? "none" : "block";
      revealYtHost();
      return;
    }
    clearTimeout(ytPlayingFallbackTimer);
    ytCurrentVideoId = null;
    ytCurrentPlaylistId = playlistId;

    if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadPlaylist === "function") {
      if (iframe) { iframe.src = ""; iframe.style.display = "none"; }
      ytFallbackActive = false;
      host.style.display = "block";
      maskYtHostBriefly();
      try {
        ytPlayer.loadPlaylist({ listType: "playlist", list: playlistId, index: 0 });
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
      maskYtHostBriefly();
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
            try {
              const ifr = ev.target.getIframe && ev.target.getIframe();
              if (ifr) {
                ifr.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
                ifr.setAttribute("tabindex", "-1");
              }
              ev.target.unMute();
              const st = ev.target.getPlayerState ? ev.target.getPlayerState() : -1;
              if (st === -1 || st === 5 || st === 2) ev.target.playVideo();
            } catch (e) {}
            ytPlayingFallbackTimer = setTimeout(() => { revealYtHost(); hooks.onPlaying({ engine: "youtube" }); }, 1400);
          },
          onStateChange: (ev) => {
            if (ev.data === 1) {
              clearTimeout(ytPlayingFallbackTimer);
              revealYtHost();
              hooks.onPlaying({ engine: "youtube" });
              try {
                const vd = ev.target.getVideoData && ev.target.getVideoData();
                if (vd && vd.title) hooks.onVideoTitle(vd.title);
              } catch (e) {}
            } else if ((ev.data === -1 || ev.data === 5) && ytCurrentPlaylistId) {
              maskYtHostBriefly();
            }
            if (root.AndyTimeshift) root.AndyTimeshift.pollState();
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
    const host = getYtHostEl();
    ytCurrentVideoId = null;
    ytCurrentPlaylistId = null;
    ytFallbackActive = false;
    if (ytPlayer && ytPlayerReady) {
      try {
        // stopVideo libera el decodificador hardware de YouTube antes de iniciar ExoPlayer
        if (typeof ytPlayer.stopVideo === "function") ytPlayer.stopVideo();
        else if (typeof ytPlayer.pauseVideo === "function") ytPlayer.pauseVideo();
      } catch (e) {}
    }
    if (host) {
      host.style.opacity = "1";
      host.style.display = "none";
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
      mountOrLoadYouTubePlaylist(source.ytPlaylistId);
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

    if (root.AndyTimeshift) root.AndyTimeshift.startPolling();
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
        const alreadyPlaying = !mustResolveNow && ytPlayer && ytPlayerReady && ytPlayer.getPlayerState && ytPlayer.getPlayerState() === 1;
        if (currentIndex === targetIdx && activeEngine === "youtube" && !alreadyPlaying) {
          mountOrLoadYouTube(detected);
        }
      } else if (mustResolveNow) {
        handlePlaybackFailure("YT_OFFLINE", "El canal no está transmitiendo en vivo ahora");
      }
    } catch (e) {
      if (mustResolveNow) handlePlaybackFailure("YT_RESOLVE_ERR", e.message);
    }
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
      if (only.type === "youtube-playlist" && ytPlayer && ytPlayerReady && typeof ytPlayer.nextVideo === "function") {
        try {
          maskYtHostBriefly();
          ytPlayer.nextVideo();
          hooks.onToast({ number: channel.number, name: channel.name, subtitle: "Siguiente video..." });
          return;
        } catch (e) {}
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
    if (root.AndyTimeshift) root.AndyTimeshift.stopPolling();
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
  }

  function restorePreferences() {
    try {
      const a = parseInt(localStorage.getItem(STORAGE_ASPECT) || "0", 10);
      if (a >= 0 && a < ASPECT_MODES.length) currentAspectIndex = a;
      const l = parseInt(localStorage.getItem(STORAGE_LOUDNESS) || "0", 10);
      if (!isNaN(l)) setLoudnessGain(l);
      const q = parseInt(localStorage.getItem(STORAGE_MAX_HEIGHT) || "0", 10);
      if (!isNaN(q)) setMaxVideoHeight(q);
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
    restorePreferences();
    // Precargar la API de YouTube en segundo plano al iniciar para que el primer canal YT cargue sin doble arranque
    setTimeout(ensureYtApi, 600);
    setTimeout(prewarmTelefeToken, 2000);
    if (root.AndyTimeshift) {
      root.AndyTimeshift.init({
        getEngine: () => activeEngine,
        getYtPlayer: () => ytPlayer,
        getVideoEl: () => getVideoEl(),
        onRevealBar: () => { if (root.AndyUI) root.AndyUI.revealOverlay(true, true); }
      });
    }
  }

  root.AndyPlayer = {
    init, setChannels: (list) => { channels = list || []; },
    openChannel, commitChannelPlay, changeChannelRelative,
    switchChannelSourceManual, stopPlayback, cycleAspectRatio,
    setLoudnessGain, setMaxVideoHeight, getProxiedUrl,
    getCurrentChannel: () => channels[currentIndex] || null,
    getCurrentSource: () => getCurrentSource(channels[currentIndex]),
    getCurrentIndex: () => currentIndex,
    getPreviousIndex: () => previousIndex,
    getEngine: () => activeEngine,
    getAspectMode: () => ASPECT_MODES[currentAspectIndex],
    getLoudnessGain: () => currentLoudnessMb,
    getMaxVideoHeight: () => currentMaxHeight,
    getStreamInfo: () => lastStreamInfo,
    CLOUDFLARE_PROXY_URL
  };
})(typeof window !== "undefined" ? window : globalThis);
