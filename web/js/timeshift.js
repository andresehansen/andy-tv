/**
 * ANDY-TV — Motor unificado de Timeshift / DVR en vivo
 *
 * Controles:
 *  - ⏮ / ⏭: -15s / +15s; mantener apretado acelera a 1m (60s) -> 5m (300s)
 *  - ▶ / ❚❚: Reproducir / Pausa
 *  - 🔴: Volver instantáneamente al contenido EN VIVO
 *  - Aviso explícito cuando se alcanza el tope de retroceso permitido por la fuente.
 */
(function (root) {
  "use strict";

  // Escalado exponencial por clics consecutivos: 1 clic = 15s, 2 = 30s, 3 = 60s, 4 = 2m, 5 = 4m, 6 = 8m, 7+ = 15m
  const BURST_WINDOW_MS = 1800;
  const MAX_EXPONENTIAL_STEP_SEC = 900; // 15 min máx por salto

  let state = {
    engine: "none",
    isPlaying: true,
    isLive: true,
    isSeekable: false,
    positionSec: 0,
    durationSec: 0,
    liveOffsetSec: 0,
    dvrWindowSec: 0,
    atMinLimit: false
  };

  let burstDirection = null;
  let burstTapCount = 0;
  let burstResetTimer = null;
  let holdInterval = null;
  let pollTimer = null;
  let jumpBadgeTimer = null;
  let limitNoticeTimer = null;
  let overlayVisible = false;

  let adapters = {
    getEngine: () => "none",
    getYtPlayer: () => null,
    getVideoEl: () => null,
    isSimulatedStream: () => false,
    onYouTubeSeekToLive: null,
    onUiUpdate: () => {},
    onRevealBar: () => {}
  };

  function formatOffset(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(rem).padStart(2, "0");
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatWindowHuman(sec) {
    if (!sec || sec < 15) return "pocos segundos";
    if (sec < 90) return `${Math.round(sec)} seg`;
    const mins = Math.round(sec / 60);
    if (mins < 60) return `${mins} min`;
    const hrs = (mins / 60).toFixed(1).replace(/\.0$/, "");
    return `${hrs} hs`;
  }

  function computeExponentialStep(tapCount) {
    const n = Math.max(1, Math.floor(tapCount || 1));
    const sec = 15 * Math.pow(2, n - 1);
    return Math.min(MAX_EXPONENTIAL_STEP_SEC, sec);
  }

  function stepLabel(deltaSec) {
    const abs = Math.abs(deltaSec);
    const sign = deltaSec < 0 ? "-" : "+";
    if (abs >= 60) return `${sign}${Math.round(abs / 60)}m`;
    return `${sign}${abs}s`;
  }

  function resetBurst() {
    burstDirection = null;
    burstTapCount = 0;
    clearTimeout(burstResetTimer);
    burstResetTimer = null;
  }

  function stepInDirection(direction) {
    const sign = direction === "rewind" ? -1 : 1;
    if (burstDirection !== direction) {
      burstDirection = direction;
      burstTapCount = 0;
    }
    burstTapCount++;
    clearTimeout(burstResetTimer);
    burstResetTimer = setTimeout(resetBurst, BURST_WINDOW_MS);

    const stepSec = computeExponentialStep(burstTapCount);
    seekBySeconds(sign * stepSec);
    return stepSec;
  }

  function pollState() {
    const engine = adapters.getEngine();
    state.engine = engine;

    if (engine === "exoplayer" && root.AndroidBridge && typeof root.AndroidBridge.getPlaybackState === "function") {
      try {
        const raw = root.AndroidBridge.getPlaybackState();
        const data = raw ? JSON.parse(raw) : null;
        if (data && data.active) {
          applyNativeState(data);
          return;
        }
      } catch (e) {}
    }

    if (engine === "youtube") {
      const yt = adapters.getYtPlayer();
      if (yt && typeof yt.getDuration === "function" && typeof yt.getCurrentTime === "function") {
        try {
          const dur = Number(yt.getDuration()) || 0;
          const cur = Number(yt.getCurrentTime()) || 0;
          const pState = typeof yt.getPlayerState === "function" ? yt.getPlayerState() : 1;
          const offset = Math.max(0, dur - cur);
          // Solo marcar PAUSADO si el usuario pausó explícitamente (pState === 2); -1/3 es cargando/buffering
          state.isPlaying = pState !== 2;
          state.isLive = true;
          state.isSeekable = dur > 5;
          state.positionSec = cur;
          state.durationSec = dur;
          state.liveOffsetSec = offset;
          state.dvrWindowSec = dur;
          state.atMinLimit = state.isSeekable && cur <= 3 && dur > 15;
          renderToUi();
          return;
        } catch (e) {}
      }
    }

    if (engine === "hlsjs") {
      const v = adapters.getVideoEl();
      if (v && v.seekable && v.seekable.length > 0) {
        const start = v.seekable.start(0);
        const end = v.seekable.end(v.seekable.length - 1);
        const dur = Math.max(0, end - start);
        const pos = Math.max(0, v.currentTime - start);
        const offset = Math.max(0, end - v.currentTime);
        state.isPlaying = !v.paused;
        state.isLive = true;
        state.isSeekable = dur > 5;
        state.positionSec = pos;
        state.durationSec = dur;
        state.liveOffsetSec = offset;
        state.dvrWindowSec = dur;
        state.atMinLimit = state.isSeekable && pos <= 2 && dur > 10;
        renderToUi();
        return;
      }
    }

    state.isSeekable = false;
    state.isPlaying = true;
    state.durationSec = 0;
    state.liveOffsetSec = 0;
    state.dvrWindowSec = 0;
    state.atMinLimit = false;
    renderToUi();
  }

  function applyNativeState(data) {
    if (!data) return;
    state.engine = "exoplayer";
    state.isPlaying = !!data.isPlaying;
    state.isLive = data.isLive !== false;
    state.isSeekable = !!data.isSeekable;
    state.positionSec = (data.positionMs || 0) / 1000;
    state.durationSec = (data.durationMs || 0) / 1000;
    state.liveOffsetSec = (data.liveOffsetMs || 0) / 1000;
    state.dvrWindowSec = Math.max(state.durationSec, data.dvrWindowSec || 0);
    state.atMinLimit = !!data.atMinLimit;
    renderToUi();
  }

  function showJumpFeedback(label) {
    const el = typeof document !== "undefined" ? document.getElementById("dvr-jump-pill") : null;
    if (!el) return;
    el.textContent = label;
    el.classList.add("visible");
    clearTimeout(jumpBadgeTimer);
    jumpBadgeTimer = setTimeout(() => el.classList.remove("visible"), 1300);
  }

  function showLimitNotice(customMsg) {
    const el = typeof document !== "undefined" ? document.getElementById("dvr-limit-notice") : null;
    if (!el) return;
    const winText = state.dvrWindowSec >= 10
      ? `Tope de retroceso alcanzado (máx. ${formatWindowHuman(state.dvrWindowSec)} disponibles en esta señal)`
      : `Esta señal no permite retroceder más atrás en este momento`;
    el.textContent = customMsg || winText;
    el.classList.add("visible");
    clearTimeout(limitNoticeTimer);
    limitNoticeTimer = setTimeout(() => el.classList.remove("visible"), 4500);
  }

  function hideLimitNotice() {
    const el = typeof document !== "undefined" ? document.getElementById("dvr-limit-notice") : null;
    if (el) el.classList.remove("visible");
  }

  function seekBySeconds(deltaSec) {
    adapters.onRevealBar();
    const engine = adapters.getEngine();
    showJumpFeedback(stepLabel(deltaSec));

    if (engine === "embed" || engine === "none") {
      showLimitNotice("Esta fuente embebida no soporta retroceso en vivo");
      return;
    }

    if (engine === "exoplayer") {
      showLimitNotice("Retroceso en vivo disponible solo en canales de YouTube (esta señal HLS reproduce en directo para máxima fluidez)");
      return;
    }

    if (engine === "youtube") {
      const yt = adapters.getYtPlayer();
      if (yt && typeof yt.seekTo === "function" && typeof yt.getCurrentTime === "function") {
        const cur = Number(yt.getCurrentTime()) || 0;
        const dur = Number(yt.getDuration()) || 0;
        let target = cur + deltaSec;
        if (target <= 0) {
          target = 0;
          if (deltaSec < 0) showLimitNotice();
        } else {
          hideLimitNotice();
        }
        if (dur > 0 && target > dur) target = dur;
        yt.seekTo(target, true);
        setTimeout(pollState, 220);
      } else {
        showLimitNotice("Esperando inicialización del reproductor YouTube...");
      }
      return;
    }

    if (engine === "hlsjs") {
      const v = adapters.getVideoEl();
      if (v && v.seekable && v.seekable.length > 0) {
        const start = v.seekable.start(0);
        const end = v.seekable.end(v.seekable.length - 1);
        let target = v.currentTime + deltaSec;
        if (target <= start + 0.5) {
          target = start;
          if (deltaSec < 0) showLimitNotice();
        } else {
          hideLimitNotice();
        }
        if (target > end) target = end;
        v.currentTime = target;
        setTimeout(pollState, 180);
      } else {
        showLimitNotice();
      }
    }
  }

  function seekToLive() {
    resetBurst();
    adapters.onRevealBar();
    hideLimitNotice();
    const engine = adapters.getEngine();
    showJumpFeedback("EN VIVO");

    if (engine === "exoplayer" && root.AndroidBridge && typeof root.AndroidBridge.seekToLive === "function") {
      root.AndroidBridge.seekToLive();
      setTimeout(pollState, 250);
      return;
    }
    if (engine === "youtube") {
      if (adapters.isSimulatedStream && adapters.isSimulatedStream()) {
        showLimitNotice("Canal de videos continuos · Usá 🟡 Sig. Video para pasar al siguiente");
        return;
      }
      if (typeof adapters.onYouTubeSeekToLive === "function") {
        adapters.onYouTubeSeekToLive();
        setTimeout(pollState, 350);
        setTimeout(pollState, 1200);
        return;
      }
      const yt = adapters.getYtPlayer();
      if (yt && typeof yt.seekTo === "function") {
        const dur = Number(yt.getDuration && yt.getDuration()) || 0;
        if (dur > 0) yt.seekTo(Math.max(0, dur - 1), true);
        if (typeof yt.playVideo === "function") yt.playVideo();
        setTimeout(pollState, 350);
      }
      return;
    }
    if (engine === "hlsjs") {
      const v = adapters.getVideoEl();
      if (v && v.seekable && v.seekable.length > 0) {
        v.currentTime = v.seekable.end(v.seekable.length - 1);
        v.play().catch(() => {});
        setTimeout(pollState, 200);
      }
    }
  }

  function togglePlayPause(forceCmd) {
    adapters.onRevealBar();
    const engine = adapters.getEngine();

    if (engine === "exoplayer" && root.AndroidBridge) {
      if (forceCmd === "play") root.AndroidBridge.setPaused(false);
      else if (forceCmd === "pause") root.AndroidBridge.setPaused(true);
      else root.AndroidBridge.togglePlayPause();
      setTimeout(pollState, 180);
      return;
    }
    if (engine === "youtube") {
      const yt = adapters.getYtPlayer();
      if (yt) {
        if (forceCmd === "play" || (!forceCmd && !state.isPlaying)) yt.playVideo();
        else yt.pauseVideo();
        setTimeout(pollState, 180);
      }
      return;
    }
    if (engine === "hlsjs") {
      const v = adapters.getVideoEl();
      if (v) {
        if (forceCmd === "play" || (!forceCmd && v.paused)) v.play().catch(() => {});
        else v.pause();
        setTimeout(pollState, 150);
      }
    }
  }

  function handleHoldStep(direction) {
    stepInDirection(direction);
  }

  function startButtonHold(direction) {
    stopButtonHold();
    stepInDirection(direction);
    holdInterval = setInterval(() => {
      stepInDirection(direction);
    }, 520);
  }

  function stopButtonHold() {
    if (holdInterval) { clearInterval(holdInterval); holdInterval = null; }
  }

  function getCurrentProgramTiming() {
    const ch = root.AndyPlayer && typeof root.AndyPlayer.getCurrentChannel === "function"
      ? root.AndyPlayer.getCurrentChannel() : null;
    if (ch && root.AndyEpg && typeof root.AndyEpg.getChannelEpg === "function") {
      const epg = root.AndyEpg.getChannelEpg(ch.id);
      if (epg && epg.now) {
        return {
          livePct: Math.max(2, Math.min(100, Number(epg.now.progress) || 50)),
          progDurSec: Math.max(60, Number(epg.now.durationSec) || 3600)
        };
      }
    }
    return { livePct: 100, progDurSec: Math.max(60, state.dvrWindowSec || 3600) };
  }

  function seekToPercent(pct) {
    const clickPct = Math.max(0, Math.min(100, pct * 100));
    const engine = adapters.getEngine();
    if (state.durationSec <= 0) {
      showLimitNotice();
      return;
    }
    const { livePct, progDurSec } = getCurrentProgramTiming();
    const wantedOffsetSec = Math.max(0, ((livePct - clickPct) / 100) * progDurSec);
    const maxOffsetSec = state.durationSec;
    const clampedOffset = Math.min(maxOffsetSec, wantedOffsetSec);
    const targetSec = Math.max(0, state.durationSec - clampedOffset);

    adapters.onRevealBar();
    if (engine === "exoplayer") {
      showLimitNotice("Retroceso en vivo disponible solo en canales de YouTube (esta señal HLS reproduce en directo para máxima fluidez)");
      return;
    } else if (engine === "youtube") {
      const yt = adapters.getYtPlayer();
      if (yt && typeof yt.seekTo === "function") yt.seekTo(targetSec, true);
    } else if (engine === "hlsjs") {
      const v = adapters.getVideoEl();
      if (v && v.seekable && v.seekable.length > 0) v.currentTime = v.seekable.start(0) + targetSec;
    }
    if (wantedOffsetSec >= maxOffsetSec - 1) showLimitNotice();
    else hideLimitNotice();
    setTimeout(pollState, 200);
  }

  function renderToUi() {
    if (typeof document === "undefined") return;
    const isNearLive = state.liveOffsetSec < 12;
    const { livePct, progDurSec } = getCurrentProgramTiming();

    // Calcular zona retrocedible DVR y posición del cursor sobre la MISMA barra del programa
    const rawDvrSpanPct = state.dvrWindowSec > 0 ? (state.dvrWindowSec / progDurSec) * 100 : 0;
    const dvrSpanPct = state.dvrWindowSec >= 10
      ? Math.min(livePct, Math.max(2, rawDvrSpanPct))
      : 0;
    const dvrStartPct = Math.max(0, livePct - dvrSpanPct);
    const offsetPct = (state.liveOffsetSec / progDurSec) * 100;
    const cursorPct = isNearLive
      ? livePct
      : Math.max(dvrStartPct, Math.min(livePct, livePct - offsetPct));

    const progBarEl = document.getElementById("osd-prog-progress");
    const dvrZoneEl = document.getElementById("dvr-window-zone");
    const liveMarkerEl = document.getElementById("dvr-live-marker");
    const thumbEl = document.getElementById("dvr-timeline-thumb");
    const statusEl = document.getElementById("dvr-offset-label");
    const windowEl = document.getElementById("dvr-window-label");
    const btnPlayPause = document.getElementById("btn-dvr-playpause");
    const btnRecLive = document.getElementById("btn-dvr-live");
    const liveBadgeTop = document.getElementById("player-live-badge");

    if (progBarEl) progBarEl.style.width = `${livePct.toFixed(1)}%`;
    if (dvrZoneEl) {
      dvrZoneEl.style.left = `${dvrStartPct.toFixed(1)}%`;
      dvrZoneEl.style.width = `${dvrSpanPct.toFixed(1)}%`;
    }
    if (liveMarkerEl) liveMarkerEl.style.left = `${livePct.toFixed(1)}%`;
    if (thumbEl) thumbEl.style.left = `${cursorPct.toFixed(1)}%`;

    if (statusEl) {
      if (!state.isPlaying) {
        statusEl.textContent = `PAUSA · -${formatOffset(state.liveOffsetSec)}`;
        statusEl.classList.add("delayed");
      } else if (isNearLive) {
        statusEl.textContent = "EN VIVO";
        statusEl.classList.remove("delayed");
      } else {
        statusEl.textContent = `-${formatOffset(state.liveOffsetSec)}`;
        statusEl.classList.add("delayed");
      }
    }

    if (windowEl) {
      if (state.engine === "embed") windowEl.textContent = "Sin retroceso";
      else if (state.engine === "exoplayer") windowEl.textContent = "Señal directa HD (sin buffer DVR)";
      else if (state.dvrWindowSec >= 15) windowEl.textContent = `DVR: ${formatWindowHuman(state.dvrWindowSec)}`;
      else windowEl.textContent = "DVR cargando...";
    }

    if (btnPlayPause) {
      const iconPlay = btnPlayPause.querySelector(".icon-play");
      const iconPause = btnPlayPause.querySelector(".icon-pause");
      const label = btnPlayPause.querySelector(".btn-dvr-text");
      if (iconPlay) iconPlay.style.display = state.isPlaying ? "none" : "inline-flex";
      if (iconPause) iconPause.style.display = state.isPlaying ? "inline-flex" : "none";
      if (label) label.textContent = state.isPlaying ? "Pausa" : "Reproducir";
    }

    if (btnRecLive) btnRecLive.classList.toggle("is-behind", !isNearLive || !state.isPlaying);

    if (liveBadgeTop) {
      if (!state.isPlaying) {
        liveBadgeTop.textContent = "PAUSADO";
        liveBadgeTop.classList.add("badge-delayed");
      } else if (!isNearLive) {
        liveBadgeTop.textContent = `-${formatOffset(state.liveOffsetSec)}`;
        liveBadgeTop.classList.add("badge-delayed");
      } else {
        liveBadgeTop.textContent = "VIVO";
        liveBadgeTop.classList.remove("badge-delayed");
      }
    }

    adapters.onUiUpdate(state);
  }

  function setOverlayVisible(visible) {
    overlayVisible = !!visible;
    if (overlayVisible) pollState();
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      // Ahorro de CPU/GPU: no consultar ni repintar el OSD cuando la barra está oculta
      // ni en canales HLS directos (ExoPlayer empuja cambios de pausa/vivo de forma nativa)
      if (!overlayVisible) return;
      if (adapters.getEngine && adapters.getEngine() === "exoplayer") return;
      pollState();
    }, 900);
    if (overlayVisible) pollState();
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    stopButtonHold();
    hideLimitNotice();
  }

  function init(opts) { adapters = Object.assign(adapters, opts || {}); }

  root.onNativePlaybackState = (data) => applyNativeState(data);

  root.AndyTimeshift = {
    init, startPolling, stopPolling, pollState, setOverlayVisible,
    seekBySeconds, seekToPercent, seekToLive, togglePlayPause,
    stepInDirection, resetBurst, handleHoldStep, startButtonHold, stopButtonHold, showLimitNotice,
    getState: () => ({ ...state }),
    _internals: { computeExponentialStep, stepLabel, formatOffset, formatWindowHuman }
  };
})(typeof window !== "undefined" ? window : globalThis);
