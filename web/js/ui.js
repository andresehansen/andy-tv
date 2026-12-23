/**
 * ANDY-TV — Controlador de interfaz 10-Foot (sin category pills, sin PiP-en-Home, sin Modo Mamá)
 */
(function (root) {
  "use strict";

  const FAV_KEY = "andytv_next_favorites";
  const LAST_KEY = "andytv_next_last_channel";
  const M3U_KEY = "andytv_next_custom_m3u";
  const PAIR_CODE_KEY = "andytv_next_pair_code";
  const COMPANION_BASE_URL = "https://mi-tele-proxy.andresehansen.workers.dev/companion";

  let initialized = false;
  let channels = [];
  let overlayTimeout = null;
  let toastTimeout = null;
  let sleepTimerId = null;
  let sleepEndsAt = 0;
  let sleepMinutes = 0;
  let previewedChannelId = null;
  let miniGuideRendered = false;
  let miniGuideDirty = true;
  let lastActiveMiniBtn = null;
  let lastWatchedCardEl = null;
  let lastFocusedBeforeModal = null;
  let homeFavsDirty = false;

  function getFavorites() {
    try { return JSON.parse(localStorage.getItem(FAV_KEY) || "[]"); } catch (e) { return []; }
  }
  function saveFavorites(list) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(list)); } catch (e) {}
  }
  function isFavorite(id) { return getFavorites().includes(id); }

  function getLastChannelId() {
    try { return localStorage.getItem(LAST_KEY) || ""; } catch (e) { return ""; }
  }
  function setLastChannelId(id) {
    try { localStorage.setItem(LAST_KEY, id); } catch (e) {}
  }

  function getOrCreatePairCode() {
    try {
      let code = localStorage.getItem(PAIR_CODE_KEY);
      if (!code || code.length !== 4) {
        const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
        localStorage.setItem(PAIR_CODE_KEY, code);
      }
      return code;
    } catch (e) { return "TV42"; }
  }

  function updateClockAndEpg() {
    const now = new Date();
    const clockStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const clockHome = document.getElementById("tv-clock");
    const clockOsd = document.getElementById("osd-clock");
    if (clockHome) clockHome.textContent = clockStr;
    if (clockOsd) clockOsd.textContent = clockStr;

    refreshVisibleEpg();
    updateSleepBadge();

    const msToNextMin = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 50;
    setTimeout(updateClockAndEpg, Math.max(1000, msToNextMin));
  }

  function refreshVisibleEpg() {
    if (!root.AndyEpg) return;
    const vp = document.getElementById("view-player");
    const inPlayer = !!(vp && vp.style.display === "flex");
    const overlay = document.getElementById("player-overlay");
    const menuVisible = inPlayer && overlay && !overlay.classList.contains("hidden") && !overlay.classList.contains("osd-only");

    if (!inPlayer) {
      channels.forEach((ch, idx) => {
        const card = document.getElementById(`card-channel-${idx}`);
        if (!card) return;
        const epg = root.AndyEpg.getChannelEpg(ch.id);
        const t = card.querySelector(".epg-now-title");
        const tm = card.querySelector(".epg-time-pill");
        const b = card.querySelector(".card-epg-fill");
        const nx = card.querySelector(".epg-next");
        if (t) t.textContent = epg.now.title;
        if (tm) tm.textContent = epg.now.end ? `${epg.now.start} - ${epg.now.end}` : epg.now.start;
        if (b) b.style.width = `${epg.now.progress}%`;
        if (nx) nx.textContent = epg.next.start ? `Luego: ${epg.next.title} (${epg.next.start})` : `Luego: ${epg.next.title}`;
      });
    } else {
      if (menuVisible) {
        channels.forEach((ch) => {
          const barBtn = document.getElementById(`btn-bar-${ch.id}`);
          if (!barBtn) return;
          const epg = root.AndyEpg.getChannelEpg(ch.id);
          const sub = barBtn.querySelector(".mini-prog-title");
          const fill = barBtn.querySelector(".mini-prog-fill");
          if (sub) sub.textContent = epg.now.title;
          if (fill) fill.style.width = `${epg.now.progress}%`;
        });
      }
      updateOsdForChannel(previewedChannelId ? channels.find(c => c.id === previewedChannelId) : root.AndyPlayer.getCurrentChannel());
    }
  }

  let activeGenre = "all";
  const GENRE_FILTER_ORDER = ["all", "favs", "aire", "noticias", "deportes", "musica", "telenovelas", "entretenimiento", "documentales", "infantil", "fe", "extra"];
  const GENRE_LABELS = {
    all: "Todos",
    favs: "★ Favoritos",
    aire: "Aire",
    noticias: "Noticias",
    deportes: "Deportes",
    musica: "Música",
    telenovelas: "Telenovelas",
    entretenimiento: "Entretenimiento",
    documentales: "Documentales",
    infantil: "Infantil",
    fe: "Fe",
    extra: "Otros"
  };

  function normGenreKey(cat) {
    const k = String(cat || "extra").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    return GENRE_LABELS[k] ? k : "extra";
  }

  function renderGenreBar(favs) {
    const bar = document.getElementById("genre-filter-bar");
    if (!bar) return;
    const counts = { all: channels.length, favs: 0 };
    channels.forEach((ch) => {
      if (favs.includes(ch.id)) counts.favs++;
      const k = normGenreKey(ch.category);
      counts[k] = (counts[k] || 0) + 1;
    });
    if (activeGenre !== "all" && !counts[activeGenre]) activeGenre = "all";

    bar.innerHTML = "";
    const frag = document.createDocumentFragment();
    GENRE_FILTER_ORDER.forEach((key) => {
      if (key !== "all" && !counts[key]) return;
      const btn = document.createElement("button");
      btn.className = "genre-pill" + (activeGenre === key ? " active" : "");
      btn.id = `genre-pill-${key}`;
      btn.dataset.genre = key;
      btn.tabIndex = 0;
      btn.innerHTML = `<span>${GENRE_LABELS[key]}</span><span class="genre-pill-count">${counts[key]}</span>`;
      btn.addEventListener("click", () => {
        if (activeGenre === key) return;
        activeGenre = key;
        renderChannelsGrid();
        const sameBtn = document.getElementById(`genre-pill-${key}`);
        if (sameBtn) sameBtn.focus();
      });
      btn.addEventListener("focus", () => {
        try { btn.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "auto" }); } catch (e) {}
      });
      frag.appendChild(btn);
    });
    bar.appendChild(frag);
  }

  function renderChannelsGrid() {
    const container = document.getElementById("channels-container");
    if (!container) return;
    const activeId = document.activeElement ? document.activeElement.id : null;
    container.innerHTML = "";
    lastWatchedCardEl = null;

    const favs = getFavorites();
    const lastId = getLastChannelId();
    renderGenreBar(favs);

    const filtered = channels.map((ch, index) => ({ ch, index })).filter(({ ch }) => {
      if (activeGenre === "all") return true;
      if (activeGenre === "favs") return favs.includes(ch.id);
      return normGenreKey(ch.category) === activeGenre;
    });

    const ordered = filtered.sort((a, b) => {
      if (activeGenre === "all") {
        const af = favs.includes(a.ch.id) ? 0 : 1;
        const bf = favs.includes(b.ch.id) ? 0 : 1;
        return af !== bf ? af - bf : a.index - b.index;
      }
      return a.index - b.index;
    });

    const sectionCounts = {};
    ordered.forEach(({ ch }) => {
      const key = (activeGenre === "all" && favs.includes(ch.id)) ? "favs" : normGenreKey(ch.category);
      sectionCounts[key] = (sectionCounts[key] || 0) + 1;
    });

    const frag = document.createDocumentFragment();
    let lastSectionKey = null;
    ordered.forEach(({ ch, index }) => {
      const sectionKey = (activeGenre === "all" && favs.includes(ch.id)) ? "favs" : normGenreKey(ch.category);
      if (activeGenre === "all" && sectionKey !== lastSectionKey) {
        lastSectionKey = sectionKey;
        const header = document.createElement("div");
        header.className = "genre-section-header";
        header.innerHTML = `<span class="genre-section-title">${GENRE_LABELS[sectionKey] || "Otros"}</span><span class="genre-section-count">${sectionCounts[sectionKey] || 0}</span>`;
        frag.appendChild(header);
      }

      const card = document.createElement("div");
      card.className = "channel-card";
      card.id = `card-channel-${index}`;
      card.dataset.channelIndex = String(index);
      card.dataset.channelId = ch.id;
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `Canal ${ch.number} ${ch.name}`);
      card.style.setProperty("--ch-accent", ch.accent || "#38bdf8");

      const epg = root.AndyEpg ? root.AndyEpg.getChannelEpg(ch.id) : { now: { title: "En vivo", start: "", end: "", progress: 50 }, next: { title: "", start: "" } };
      const status = root.AndySourceHealth ? root.AndySourceHealth.getChannelStatus(ch.id) : "unknown";
      const fav = favs.includes(ch.id);
      const isLast = lastId === ch.id;

      card.innerHTML = `
        <div class="card-accent-bar"></div>
        <div class="card-top-row">
          <span class="channel-number-tag">${ch.number}</span>
          <div class="card-badges-right">
            <span class="last-watched-badge" style="display:${isLast ? "inline-flex" : "none"}">Último</span>
            <span class="fav-star-badge" style="display:${fav ? "inline-flex" : "none"}" title="Favorito">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="#facc15"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z"/></svg>
            </span>
            <span class="health-dot status-${status}" title="Estado de señal"></span>
          </div>
        </div>
        <div class="channel-header-row">
          <div class="logo-container">${ch.logoSvg || ""}</div>
          <div class="channel-id-info">
            <div class="channel-title">${ch.name}</div>
            <div class="channel-subtitle">${ch.subtitle || ""}</div>
          </div>
        </div>
        <div class="channel-epg-preview">
          <div class="epg-now-header">
            <span class="epg-now-label"><span class="epg-dot"></span>Ahora</span>
            <span class="epg-time-pill">${epg.now.end ? `${epg.now.start} - ${epg.now.end}` : epg.now.start}</span>
          </div>
          <div class="epg-now-title">${epg.now.title}</div>
          <div class="card-epg-track"><div class="card-epg-fill" style="width:${epg.now.progress}%"></div></div>
          <div class="epg-next">${epg.next.start ? `Luego: ${epg.next.title} (${epg.next.start})` : `Luego: ${epg.next.title}`}</div>
        </div>
      `;

      let pressTimer = null;
      let longPressed = false;
      card.addEventListener("click", () => {
        if (longPressed) { longPressed = false; return; }
        openPlayerForIndex(index);
      });
      card.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
          longPressed = false;
          clearTimeout(pressTimer);
          pressTimer = setTimeout(() => { longPressed = true; toggleFavorite(index); }, 600);
        }
      });
      card.addEventListener("keyup", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          clearTimeout(pressTimer);
          if (!longPressed) { e.preventDefault(); openPlayerForIndex(index); }
          longPressed = false;
        }
      });
      card.addEventListener("blur", () => { clearTimeout(pressTimer); longPressed = false; });
      card.addEventListener("focus", () => { card.scrollIntoView({ block: "nearest", behavior: "auto" }); });

      frag.appendChild(card);
    });

    container.appendChild(frag);
    if (lastId) {
      const idx = channels.findIndex(c => c.id === lastId);
      if (idx >= 0) lastWatchedCardEl = document.getElementById(`card-channel-${idx}`);
    }
    if (activeId) {
      const el = document.getElementById(activeId);
      if (el) el.focus();
    }
  }

  function updateCardHealthDots() {
    if (!root.AndySourceHealth) return;
    channels.forEach((ch, idx) => {
      const card = document.getElementById(`card-channel-${idx}`);
      if (!card) return;
      const dot = card.querySelector(".health-dot");
      if (dot) dot.className = `health-dot status-${root.AndySourceHealth.getChannelStatus(ch.id)}`;
    });
  }

  function updateLastWatchedBadge(newId) {
    if (lastWatchedCardEl && lastWatchedCardEl.dataset.channelId === newId) return;
    if (lastWatchedCardEl) {
      const prevBadge = lastWatchedCardEl.querySelector(".last-watched-badge");
      if (prevBadge) prevBadge.style.display = "none";
      lastWatchedCardEl = null;
    } else {
      document.querySelectorAll(".channel-card .last-watched-badge").forEach(b => { b.style.display = "none"; });
    }
    const idx = channels.findIndex(c => c.id === newId);
    const nextCard = idx >= 0 ? document.getElementById(`card-channel-${idx}`) : null;
    if (nextCard) {
      const badge = nextCard.querySelector(".last-watched-badge");
      if (badge) badge.style.display = "inline-flex";
      lastWatchedCardEl = nextCard;
    }
  }

  function toggleFavorite(channelIndex) {
    const ch = channels[channelIndex];
    if (!ch) return;
    const favs = getFavorites();
    const pos = favs.indexOf(ch.id);
    let added = false;
    if (pos >= 0) favs.splice(pos, 1);
    else { favs.push(ch.id); added = true; }
    saveFavorites(favs);

    const vp = document.getElementById("view-player");
    const inPlayer = !!(vp && vp.style.display === "flex");
    const card = document.getElementById(`card-channel-${channelIndex}`);
    if (card) {
      const badge = card.querySelector(".fav-star-badge");
      if (badge) badge.style.display = added ? "inline-flex" : "none";
    }
    if (!inPlayer) {
      homeFavsDirty = false;
      if (activeGenre === "all" || activeGenre === "favs") {
        renderChannelsGrid();
        const nextFocus = document.getElementById(`card-channel-${channelIndex}`) || document.querySelector(".channel-card");
        if (nextFocus) nextFocus.focus();
      } else {
        renderGenreBar(favs);
      }
    } else {
      homeFavsDirty = true;
    }
    updateFavPlayerButton();
    showToast({ number: ch.number, name: added ? `${ch.name} en Favoritos` : `Quitado: ${ch.name}` });
  }

  function ensureMiniGuideRendered() {
    if (miniGuideRendered && !miniGuideDirty) return;
    renderMiniGuide();
  }

  function renderMiniGuide() {
    const bar = document.getElementById("channel-selector-bar");
    if (!bar) return;
    bar.innerHTML = "";
    lastActiveMiniBtn = null;
    miniGuideRendered = true;
    miniGuideDirty = false;
    const frag = document.createDocumentFragment();
    let lastMiniGenre = null;
    channels.forEach((ch, index) => {
      const gk = normGenreKey(ch.category);
      if (gk !== lastMiniGenre) {
        lastMiniGenre = gk;
        const div = document.createElement("div");
        div.className = "mini-genre-divider";
        div.textContent = GENRE_LABELS[gk] || "Otros";
        frag.appendChild(div);
      }
      const epg = root.AndyEpg ? root.AndyEpg.getChannelEpg(ch.id) : { now: { title: "En vivo", progress: 50 } };
      const btn = document.createElement("button");
      btn.className = "btn-bar-channel";
      btn.id = `btn-bar-${ch.id}`;
      btn.dataset.channelIndex = String(index);
      btn.tabIndex = 0;
      btn.style.setProperty("--ch-accent", ch.accent || "#38bdf8");

      btn.innerHTML = `
        <span class="mini-num">${ch.number}</span>
        <span class="mini-logo">${ch.logoSvg || ""}</span>
        <span class="mini-meta">
          <span class="mini-name">${ch.name}</span>
          <span class="mini-prog-title">${epg.now.title}</span>
          <span class="mini-prog-track"><span class="mini-prog-fill" style="width:${epg.now.progress}%"></span></span>
        </span>
      `;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        previewedChannelId = null;
        root.AndyPlayer.openChannel(index);
        revealOverlay(false);
      });
      btn.addEventListener("focus", () => {
        try { btn.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" }); } catch (e) {}
        previewedChannelId = ch.id;
        updateOsdForChannel(ch, true);
      });
      frag.appendChild(btn);
    });
    bar.appendChild(frag);
  }

  function highlightActiveInMiniGuide(index) {
    ensureMiniGuideRendered();
    if (lastActiveMiniBtn) {
      lastActiveMiniBtn.classList.remove("active");
      lastActiveMiniBtn = null;
    }
    const ch = channels[index];
    const activeBtn = ch ? document.getElementById(`btn-bar-${ch.id}`) : null;
    if (activeBtn) {
      activeBtn.classList.add("active");
      lastActiveMiniBtn = activeBtn;
      requestAnimationFrame(() => {
        try { activeBtn.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" }); } catch (e) {}
      });
    }
  }

  function openPlayerForIndex(index) {
    ensureMiniGuideRendered();
    const viewHome = document.getElementById("view-home");
    const viewPlayer = document.getElementById("view-player");
    if (viewHome) viewHome.style.display = "none";
    if (viewPlayer) viewPlayer.style.display = "flex";
    previewedChannelId = null;
    root.AndyPlayer.openChannel(index);
  }

  function closePlayer() {
    clearTimeout(overlayTimeout);
    previewedChannelId = null;
    root.AndyPlayer.stopPlayback();

    const viewHome = document.getElementById("view-home");
    const viewPlayer = document.getElementById("view-player");
    if (viewPlayer) viewPlayer.style.display = "none";
    if (viewHome) viewHome.style.display = "flex";

    if (homeFavsDirty) {
      homeFavsDirty = false;
      renderChannelsGrid();
    }

    const curIdx = root.AndyPlayer.getCurrentIndex();
    const card = document.getElementById(`card-channel-${curIdx}`) || document.querySelector(".channel-card");
    if (card) { card.focus(); card.scrollIntoView({ block: "center", behavior: "auto" }); }
  }

  function updateOsdForChannel(channel, isPreview) {
    if (!channel) return;
    const epg = root.AndyEpg ? root.AndyEpg.getChannelEpg(channel.id) : { now: { title: "En Vivo", start: "", end: "", progress: 50 }, next: { title: "", start: "" } };
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set("osd-channel-num", channel.number);
    set("osd-channel-name", isPreview ? `${channel.name} (Vista previa · OK para ver)` : channel.name);
    set("osd-prog-title", epg.now.title);
    set("osd-prog-time", epg.now.end ? `${epg.now.start} - ${epg.now.end}` : "En Vivo");
    set("osd-start-time", epg.now.start || "");
    set("osd-end-time", epg.now.end || "");
    set("osd-prog-next", epg.next.start ? `${epg.next.title} (${epg.next.start})` : epg.next.title);
    const bar = document.getElementById("osd-prog-progress");
    if (bar) bar.style.width = `${epg.now.progress || 50}%`;
  }

  function updateStreamBadges(info) {
    const badge = document.getElementById("osd-tech-badge");
    if (!badge) return;
    const src = root.AndyPlayer.getCurrentSource();
    const parts = [];
    if (info && info.height > 0) parts.push(`${info.height}p`);
    if (info && info.fps >= 45) parts.push(`${info.fps}fps`);
    if (src && (src.type === "youtube-live" || src.type === "youtube-playlist")) parts.push("YouTube");
    else if (src && src.type === "hls") parts.push("HLS Nativo");
    badge.textContent = parts.join(" · ");
    badge.style.display = parts.length ? "inline-flex" : "none";
  }

  function updateFavPlayerButton() {
    const btn = document.getElementById("btn-toggle-fav");
    const ch = root.AndyPlayer.getCurrentChannel();
    if (!btn || !ch) return;
    const fav = isFavorite(ch.id);
    btn.classList.toggle("is-fav", fav);
    const lbl = btn.querySelector(".btn-lbl");
    if (lbl) lbl.textContent = fav ? "Favorito" : "Fav";
  }

  function revealOverlay(keepLonger, osdOnly) {
    const overlay = document.getElementById("player-overlay");
    const osdWrap = document.getElementById("player-bottom-stack");
    if (!overlay) return;
    const wasFullVisible = !overlay.classList.contains("hidden") && !overlay.classList.contains("osd-only");
    // Si el menú completo ya estaba abierto, un toque DVR lo mantiene abierto; si estaba cerrado, abre solo la barra compacta
    const useOsdOnly = !!osdOnly && !wasFullVisible;
    if (!useOsdOnly) ensureMiniGuideRendered();
    overlay.classList.toggle("osd-only", useOsdOnly);
    overlay.classList.remove("hidden");
    if (osdWrap) osdWrap.classList.remove("hidden");

    const ch = root.AndyPlayer.getCurrentChannel();
    if (!previewedChannelId && ch) updateOsdForChannel(ch, false);

    clearTimeout(overlayTimeout);
    overlayTimeout = setTimeout(() => hideOverlay(), keepLonger ? 6500 : 5000);
  }

  function hideOverlay() {
    const overlay = document.getElementById("player-overlay");
    const osdWrap = document.getElementById("player-bottom-stack");
    previewedChannelId = null;
    if (overlay) {
      overlay.classList.add("hidden");
      overlay.classList.remove("osd-only");
    }
    if (osdWrap) osdWrap.classList.add("hidden");
  }

  function isOverlayVisible() {
    const overlay = document.getElementById("player-overlay");
    return !!(overlay && !overlay.classList.contains("hidden"));
  }

  function isFullMenuVisible() {
    const overlay = document.getElementById("player-overlay");
    return !!(overlay && !overlay.classList.contains("hidden") && !overlay.classList.contains("osd-only"));
  }

  function showToast(data) {
    const toast = document.getElementById("zapping-toast");
    const num = document.getElementById("toast-num");
    const name = document.getElementById("toast-name");
    const sub = document.getElementById("toast-sub");
    if (!toast) return;
    if (num) num.textContent = data.number != null ? String(data.number) : "";
    if (name) name.textContent = data.name || "";
    if (sub) { sub.textContent = data.subtitle || ""; sub.style.display = data.subtitle ? "block" : "none"; }
    toast.classList.add("visible");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast.classList.remove("visible"), 2600);
  }

  function showLoading(text) {
    const box = document.getElementById("player-loading");
    const lbl = document.getElementById("loading-text");
    const notice = document.getElementById("channel-notice");
    if (lbl) lbl.textContent = text || "Conectando...";
    if (box) box.style.display = "flex";
    if (notice) notice.style.display = "none";
  }

  function hideLoading() {
    const box = document.getElementById("player-loading");
    if (box) box.style.display = "none";
  }

  function showErrorNotice(title, desc) {
    hideLoading();
    const notice = document.getElementById("channel-notice");
    const t = document.getElementById("notice-title");
    const d = document.getElementById("notice-desc");
    const btnSw = document.getElementById("btn-notice-switch-source");
    const btnRe = document.getElementById("btn-notice-retry");
    const ch = root.AndyPlayer.getCurrentChannel();
    if (t) t.textContent = title;
    if (d) d.textContent = desc;
    if (notice) notice.style.display = "flex";
    if (btnSw && ch && ch.sources && ch.sources.length > 1) {
      btnSw.style.display = "inline-flex";
      btnSw.focus();
    } else {
      if (btnSw) btnSw.style.display = "none";
      if (btnRe) btnRe.focus();
    }
  }

  let activeGuideGenre = "all";

  function renderGuideGenreBar(favs) {
    const bar = document.getElementById("guide-genre-bar");
    if (!bar) return;
    const counts = { all: channels.length, favs: 0 };
    channels.forEach((ch) => {
      if (favs.includes(ch.id)) counts.favs++;
      const k = normGenreKey(ch.category);
      counts[k] = (counts[k] || 0) + 1;
    });
    if (activeGuideGenre !== "all" && !counts[activeGuideGenre]) activeGuideGenre = "all";

    bar.innerHTML = "";
    const frag = document.createDocumentFragment();
    GENRE_FILTER_ORDER.forEach((key) => {
      if (key !== "all" && !counts[key]) return;
      const btn = document.createElement("button");
      btn.className = "genre-pill" + (activeGuideGenre === key ? " active" : "");
      btn.id = `guide-genre-pill-${key}`;
      btn.dataset.genre = key;
      btn.tabIndex = 0;
      btn.innerHTML = `<span>${GENRE_LABELS[key]}</span><span class="genre-pill-count">${counts[key]}</span>`;
      btn.addEventListener("click", () => {
        if (activeGuideGenre === key) return;
        activeGuideGenre = key;
        renderGuideBody();
        const sameBtn = document.getElementById(`guide-genre-pill-${key}`);
        if (sameBtn) sameBtn.focus();
      });
      btn.addEventListener("focus", () => {
        try { btn.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "auto" }); } catch (e) {}
      });
      frag.appendChild(btn);
    });
    bar.appendChild(frag);
  }

  function renderGuideBody() {
    const listEl = document.getElementById("guide-grid-body");
    if (!listEl || !root.AndyEpg) return;
    const favs = getFavorites();
    renderGuideGenreBar(favs);
    listEl.innerHTML = "";

    const filtered = channels.map((ch, idx) => ({ ch, idx })).filter(({ ch }) => {
      if (activeGuideGenre === "all") return true;
      if (activeGuideGenre === "favs") return favs.includes(ch.id);
      return normGenreKey(ch.category) === activeGuideGenre;
    });

    const frag = document.createDocumentFragment();
    let lastGuideGenre = null;
    filtered.forEach(({ ch, idx }) => {
      const gk = normGenreKey(ch.category);
      if (activeGuideGenre === "all" && gk !== lastGuideGenre) {
        lastGuideGenre = gk;
        const hdr = document.createElement("div");
        hdr.className = "guide-genre-header";
        hdr.textContent = GENRE_LABELS[gk] || "Otros";
        frag.appendChild(hdr);
      }
      const row = document.createElement("div");
      row.className = "guide-row";
      const slots = root.AndyEpg.getChannelDaySchedule(ch.id);
      const curIdx = Math.max(0, slots.findIndex(s => s.isCurrent));
      const slice = slots.slice(curIdx, curIdx + 4);
      const slotsHtml = slice.map(s => `
        <div class="guide-slot ${s.isCurrent ? "is-now" : ""}">
          <span class="guide-slot-time">${s.start} - ${s.end}</span>
          <span class="guide-slot-title">${s.title}</span>
        </div>
      `).join("");
      row.innerHTML = `
        <button class="guide-channel-btn" tabindex="0" data-idx="${idx}">
          <span class="guide-ch-num">${ch.number}</span>
          <span class="guide-ch-logo">${ch.logoSvg || ""}</span>
          <span class="guide-ch-name">${ch.name}</span>
        </button>
        <div class="guide-slots-wrap">${slotsHtml}</div>
      `;
      row.querySelector(".guide-channel-btn").addEventListener("click", () => {
        closeAllModals();
        openPlayerForIndex(idx);
      });
      frag.appendChild(row);
    });
    listEl.appendChild(frag);
  }

  function saveFocusBeforeModal() {
    if (!getOpenModal() && document.activeElement && document.activeElement !== document.body) {
      lastFocusedBeforeModal = document.activeElement;
    }
  }

  function openGuideModal() {
    const modal = document.getElementById("guide-modal");
    const listEl = document.getElementById("guide-grid-body");
    if (!modal || !listEl || !root.AndyEpg) return;
    saveFocusBeforeModal();
    activeGuideGenre = activeGenre || "all";
    renderGuideBody();
    modal.style.display = "flex";
    const activePill = document.querySelector("#guide-genre-bar .genre-pill.active");
    const first = listEl.querySelector(".guide-channel-btn") || activePill;
    if (first) first.focus();
  }

  function openM3uModal() {
    const modal = document.getElementById("m3u-modal");
    const gistInp = document.getElementById("input-gist-url");
    const input = document.getElementById("input-custom-m3u");
    const qrBox = document.getElementById("m3u-qr-box");
    const codeEl = document.getElementById("m3u-pair-code");
    const qrUrlEl = document.getElementById("m3u-qr-url");
    if (!modal) return;
    saveFocusBeforeModal();
    if (gistInp && root.AndyGist) gistInp.value = root.AndyGist.getSavedUrl() || "";
    if (input) input.value = localStorage.getItem(M3U_KEY) || "";
    const pairCode = getOrCreatePairCode();
    if (codeEl) codeEl.textContent = pairCode;
    let qrTarget = `${COMPANION_BASE_URL}?code=${pairCode}`;
    if (root.AndroidBridge && typeof root.AndroidBridge.getLocalCompanionUrl === "function") {
      try {
        const localUrl = root.AndroidBridge.getLocalCompanionUrl(pairCode);
        if (localUrl && localUrl.startsWith("http://")) qrTarget = localUrl;
      } catch (e) {}
    }
    if (qrUrlEl) qrUrlEl.textContent = qrTarget.replace(/\?code=.*$/, "");
    if (qrBox && root.AndyQR) qrBox.innerHTML = root.AndyQR.toSvg(qrTarget, 168);
    modal.style.display = "flex";
    const btn = document.getElementById("btn-save-m3u") || gistInp || input;
    if (btn) btn.focus();
  }

  function isLikelyGistOrJsonUrl(url) {
    const u = String(url || "").trim().toLowerCase();
    return u.includes("gist.github.com") || u.includes("gist.githubusercontent.com") || /\.json(\?|$)/i.test(u);
  }

  async function applyCompanionPayload(data) {
    if (!data || typeof data !== "object") return false;
    let gistUrl = String(data.gistUrl || "").trim();
    let m3uUrl = String(data.m3uUrl || "").trim();
    const otaUrl = String(data.otaUrl || "").trim();

    // Si enviaron un enlace de Gist/JSON en el campo M3U, detectarlo automáticamente
    if (!gistUrl && m3uUrl && isLikelyGistOrJsonUrl(m3uUrl)) {
      gistUrl = m3uUrl;
      m3uUrl = "";
    }

    let applied = false;
    if (otaUrl && root.AndroidBridge && typeof root.AndroidBridge.setOtaBaseUrl === "function") {
      root.AndroidBridge.setOtaBaseUrl(otaUrl);
      applied = true;
    }
    if (gistUrl && root.AndyGist) {
      root.AndyGist.setSavedUrl(gistUrl);
      const gistInp = document.getElementById("input-gist-url");
      if (gistInp) gistInp.value = root.AndyGist.getSavedUrl();
      await refreshGistChannels(false);
      applied = true;
    }
    if (m3uUrl) {
      localStorage.setItem(M3U_KEY, m3uUrl);
      const input = document.getElementById("input-custom-m3u");
      if (input) input.value = m3uUrl;
      await loadCustomM3u(m3uUrl, false);
      applied = true;
    }
    if (applied) closeAllModals();
    return applied;
  }

  function applyMergedChannels(extraList) {
    const base = Array.isArray(root.DEFAULT_CHANNELS) ? JSON.parse(JSON.stringify(root.DEFAULT_CHANNELS)) : [];
    channels = (root.AndyGist && Array.isArray(extraList) && extraList.length > 0)
      ? root.AndyGist.mergeIntoChannels(base, extraList)
      : base;
    if (root.AndyPlayer && typeof root.AndyPlayer.setChannels === "function") {
      root.AndyPlayer.setChannels(channels);
    }
    miniGuideDirty = true;
    renderChannelsGrid();
    const vp = document.getElementById("view-player");
    if (vp && vp.style.display === "flex") renderMiniGuide();
  }

  async function refreshGistChannels(silent) {
    if (!root.AndyGist) return 0;
    const url = root.AndyGist.getSavedUrl();
    if (!url) return 0;
    try {
      const result = typeof root.AndyGist.fetchGistChannelsWithMeta === "function"
        ? await root.AndyGist.fetchGistChannelsWithMeta(url, root.AndyPlayer && root.AndyPlayer.CLOUDFLARE_PROXY_URL)
        : { channels: await root.AndyGist.fetchGistChannels(url, root.AndyPlayer && root.AndyPlayer.CLOUDFLARE_PROXY_URL), changed: true };
      const extra = result.channels || [];
      if (result.changed) {
        applyMergedChannels(extra);
      }
      if (!silent) {
        showToast({
          number: "GIST",
          name: result.changed ? `Gist cargado (+${extra.length} canales)` : `Gist al día (${extra.length} canales)`
        });
      }
      return extra.length;
    } catch (e) {
      if (!silent) showToast({ number: "!", name: "No se pudo leer el Gist JSON" });
      return 0;
    }
  }

  function parseAndMergeM3uText(text, labelPrefix) {
    const lines = String(text || "").split(/\r?\n/);
    let matched = 0;
    let lastDisplay = "";
    let pendingHeaders = {};
    lines.forEach(raw => {
      const l = raw.trim();
      if (!l) return;
      if (l.startsWith("#EXTINF:")) {
        const commaIdx = l.lastIndexOf(",");
        lastDisplay = commaIdx >= 0 ? l.slice(commaIdx + 1).trim() : "Señal M3U";
        pendingHeaders = {};
        const uaM = l.match(/http-user-agent="([^"]+)"/i);
        const refM = l.match(/http-refer+er="([^"]+)"/i);
        if (uaM) pendingHeaders["User-Agent"] = uaM[1];
        if (refM) pendingHeaders["Referer"] = refM[1];
      } else if (l.toUpperCase().startsWith("#EXTVLCOPT:")) {
        const opt = l.slice(11).trim();
        const eq = opt.indexOf("=");
        if (eq > 0) {
          const k = opt.slice(0, eq).trim().toLowerCase();
          const v = opt.slice(eq + 1).trim();
          if (k === "http-user-agent") pendingHeaders["User-Agent"] = v;
          else if (k === "http-referrer" || k === "http-referer") pendingHeaders["Referer"] = v;
          else if (k === "http-origin") pendingHeaders["Origin"] = v;
        }
      } else if (l.startsWith("http://") || l.startsWith("https://")) {
        let cleanUrl = l;
        const pipeIdx = l.indexOf("|");
        if (pipeIdx > 0) cleanUrl = l.slice(0, pipeIdx).trim();
        const normDisplay = lastDisplay.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const hasHdr = Object.keys(pendingHeaders).length > 0;
        channels.forEach(ch => {
          const normCh = ch.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          if (normDisplay === normCh || normDisplay.startsWith(normCh + " ")) {
            if (!ch.sources.some(s => s.url === cleanUrl)) {
              ch.sources.unshift({
                label: `${labelPrefix || "M3U"}: ${lastDisplay}`,
                type: "hls", url: cleanUrl, useProxy: false, preferNativeAndroid: true,
                headers: hasHdr ? { ...pendingHeaders } : undefined
              });
              matched++;
            }
          }
        });
        lastDisplay = "";
        pendingHeaders = {};
      }
    });
    return matched;
  }

  async function loadCustomM3u(url, silent) {
    if (!url) return 0;
    try {
      let res = await fetch(url).catch(() => null);
      if ((!res || !res.ok) && root.AndyPlayer) res = await fetch(root.AndyPlayer.getProxiedUrl(url)).catch(() => null);
      if (!res || !res.ok) throw new Error("HTTP error");
      const count = parseAndMergeM3uText(await res.text(), "M3U Propia");
      if (!silent) showToast({ number: "M3U", name: `Lista integrada (${count} señales)` });
      return count;
    } catch (e) {
      if (!silent) showToast({ number: "!", name: "Error al leer lista M3U" });
      return 0;
    }
  }

  function openSettingsModal() {
    const modal = document.getElementById("settings-modal");
    if (!modal) return;
    saveFocusBeforeModal();
    syncSettingsButtons();
    const verEl = document.getElementById("settings-app-version");
    if (verEl) {
      verEl.textContent = (root.AndroidBridge && typeof root.AndroidBridge.getAppVersion === "function")
        ? `ANDY-TV v${root.AndroidBridge.getAppVersion()}` : "ANDY-TV v3.0.5 (Web)";
    }
    const otaInput = document.getElementById("input-ota-url");
    if (otaInput && root.AndroidBridge && typeof root.AndroidBridge.getOtaBaseUrl === "function") {
      otaInput.value = root.AndroidBridge.getOtaBaseUrl() || "";
    }
    modal.style.display = "flex";
    const first = modal.querySelector(".seg-btn");
    if (first) first.focus();
  }

  function syncSettingsButtons() {
    const gain = root.AndyPlayer ? root.AndyPlayer.getLoudnessGain() : 0;
    const maxH = root.AndyPlayer ? root.AndyPlayer.getMaxVideoHeight() : 0;
    const ytB = root.AndyPlayer && root.AndyPlayer.getYouTubeBrightness ? root.AndyPlayer.getYouTubeBrightness() : 100;
    document.querySelectorAll("[data-loudness]").forEach(b => b.classList.toggle("active", Number(b.dataset.loudness) === gain));
    document.querySelectorAll("[data-quality]").forEach(b => b.classList.toggle("active", Number(b.dataset.quality) === maxH));
    document.querySelectorAll("[data-yt-bright]").forEach(b => b.classList.toggle("active", Number(b.dataset.ytBright) === ytB));
    document.querySelectorAll("[data-sleep]").forEach(b => b.classList.toggle("active", Number(b.dataset.sleep) === sleepMinutes));
  }

  function setSleepTimer(mins) {
    clearTimeout(sleepTimerId);
    sleepTimerId = null;
    sleepMinutes = Number(mins) || 0;
    if (sleepMinutes > 0) {
      sleepEndsAt = Date.now() + sleepMinutes * 60 * 1000;
      if (root.AndroidBridge && typeof root.AndroidBridge.setKeepScreenOn === "function") root.AndroidBridge.setKeepScreenOn(true);
      sleepTimerId = setTimeout(() => {
        sleepMinutes = 0;
        sleepEndsAt = 0;
        updateSleepBadge();
        const vp = document.getElementById("view-player");
        if (vp && vp.style.display === "flex") closePlayer();
        if (root.AndroidBridge && typeof root.AndroidBridge.setKeepScreenOn === "function") root.AndroidBridge.setKeepScreenOn(false);
        showToast({ number: "ZZZ", name: "Temporizador finalizado · TV en espera" });
      }, sleepMinutes * 60 * 1000);
      showToast({ number: "⏱", name: `Apagado programado en ${sleepMinutes} min` });
    } else {
      sleepEndsAt = 0;
      if (root.AndroidBridge && typeof root.AndroidBridge.setKeepScreenOn === "function") root.AndroidBridge.setKeepScreenOn(true);
      showToast({ number: "⏱", name: "Temporizador desactivado" });
    }
    syncSettingsButtons();
    updateSleepBadge();
  }

  function updateSleepBadge() {
    const el = document.getElementById("header-sleep-badge");
    if (!el) return;
    if (sleepEndsAt > Date.now()) {
      el.textContent = `${Math.max(1, Math.ceil((sleepEndsAt - Date.now()) / 60000))}m`;
      el.style.display = "inline-flex";
    } else {
      el.style.display = "none";
    }
  }

  function getOpenModal() {
    for (const id of ["guide-modal", "m3u-modal", "settings-modal"]) {
      const el = document.getElementById(id);
      if (el && el.style.display === "flex") return el;
    }
    return null;
  }

  function closeAllModals() {
    ["guide-modal", "m3u-modal", "settings-modal"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    });
    const restoreEl = lastFocusedBeforeModal;
    lastFocusedBeforeModal = null;
    const vp = document.getElementById("view-player");
    const inPlayer = !!(vp && vp.style.display === "flex");
    if (restoreEl && restoreEl.isConnected && typeof restoreEl.focus === "function" && (!inPlayer || vp.contains(restoreEl))) {
      restoreEl.focus();
      return;
    }
    if (inPlayer) {
      const btn = document.getElementById("btn-back");
      if (btn) btn.focus();
    } else {
      const firstCard = document.querySelector(".channel-card");
      if (firstCard) firstCard.focus();
    }
  }

  function bindUiEvents() {
    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    on("btn-open-guide", openGuideModal);
    on("btn-open-m3u", openM3uModal);
    on("btn-open-settings", openSettingsModal);
    on("btn-close-guide", closeAllModals);
    on("btn-close-m3u", closeAllModals);
    on("btn-close-settings", closeAllModals);

    on("btn-save-ota-url", () => {
      const inp = document.getElementById("input-ota-url");
      const val = inp ? inp.value.trim() : "";
      if (root.AndroidBridge && typeof root.AndroidBridge.setOtaBaseUrl === "function") {
        root.AndroidBridge.setOtaBaseUrl(val);
        showToast({ number: "OTA", name: "Servidor de actualización guardado" });
      }
    });

    const epgUrls = () => [
      `https://andresehansen.github.io/andy-tv/epg.json?t=${Date.now()}`,
      "epg.json"
    ];

    root.onOtaUpdateResult = async function (res) {
      if (!res) return;
      if (res.status === "web_updated" || res.status === "apk_updating") {
        showToast({ number: "OTA", name: res.message || "Actualizando ANDY-TV..." });
        return;
      }
      // Refrescar Gist externo, EPG real desde la nube y salud de señales
      const gistCount = await refreshGistChannels(true);
      if (root.AndyEpg) await root.AndyEpg.loadExternalEpg(epgUrls());
      if (root.AndySourceHealth) await root.AndySourceHealth.scan();
      refreshVisibleEpg();
      updateCardHealthDots();
      showToast({
        number: "✓",
        name: gistCount > 0 ? `Actualizado (+${gistCount} canales del Gist)` : (res.status === "up_to_date" ? res.message : "Señales y guía actualizadas"),
        subtitle: res.status !== "up_to_date" ? (res.message || "") : ""
      });
    };

    on("btn-sync-cloud", async () => {
      showToast({ number: "↻", name: "Actualizando Gist, guía EPG y OTA..." });
      await refreshGistChannels(false);
      if (root.AndyEpg) await root.AndyEpg.loadExternalEpg(epgUrls());
      refreshVisibleEpg();
      if (root.AndroidBridge && typeof root.AndroidBridge.checkOtaUpdate === "function") {
        root.AndroidBridge.checkOtaUpdate(true);
        return;
      }
      if (root.AndySourceHealth) await root.AndySourceHealth.scan();
      updateCardHealthDots();
      showToast({ number: "✓", name: "Gist, señales y guía actualizados" });
    });

    on("btn-refresh-gist", async () => {
      const gistInp = document.getElementById("input-gist-url");
      const url = (gistInp && gistInp.value.trim()) || (root.AndyGist && root.AndyGist.getSavedUrl()) || "";
      if (!url) {
        showToast({ number: "!", name: "Primero pegá o escaneá la URL de tu Gist" });
        return;
      }
      if (root.AndyGist) root.AndyGist.setSavedUrl(url);
      if (gistInp && root.AndyGist) gistInp.value = root.AndyGist.getSavedUrl();
      showToast({ number: "↻", name: "Descargando última versión del Gist..." });
      await refreshGistChannels(false);
      closeAllModals();
    });

    on("btn-save-m3u", async () => {
      const gistInp = document.getElementById("input-gist-url");
      const input = document.getElementById("input-custom-m3u");
      const gistUrl = gistInp ? gistInp.value.trim() : "";
      const m3uUrl = input ? input.value.trim() : "";

      if (root.AndyGist) {
        root.AndyGist.setSavedUrl(gistUrl);
        if (gistUrl) await refreshGistChannels(false);
        else applyMergedChannels([]);
      }
      if (!m3uUrl) {
        localStorage.removeItem(M3U_KEY);
      } else {
        localStorage.setItem(M3U_KEY, m3uUrl);
        await loadCustomM3u(m3uUrl, false);
      }
      closeAllModals();
    });

    root.onCompanionPayload = async function (payload) {
      await applyCompanionPayload(payload);
    };

    on("btn-sync-companion", async () => {
      // 1. Revisar si ya llegó un envío por Wi-Fi local desde el QR
      if (root.AndroidBridge && typeof root.AndroidBridge.getLastLocalCompanionPayload === "function") {
        try {
          const rawLocal = root.AndroidBridge.getLastLocalCompanionPayload();
          if (rawLocal) {
            const ok = await applyCompanionPayload(JSON.parse(rawLocal));
            if (ok) return;
          }
        } catch (e) {}
      }
      // 2. Respaldo por Companion en la nube
      const code = getOrCreatePairCode();
      try {
        const res = await fetch(`${COMPANION_BASE_URL}/pull?code=${encodeURIComponent(code)}`, { cache: "no-store" });
        if (!res.ok) throw new Error("Sin datos");
        const data = await res.json();
        const ok = await applyCompanionPayload(data);
        if (!ok) throw new Error("Sin URL");
      } catch (e) {
        showToast({ number: "QR", name: "Escaneá el QR desde tu celular en el mismo Wi-Fi y tocá Enviar" });
      }
    });

    document.querySelectorAll("[data-loudness]").forEach(b => b.addEventListener("click", () => { root.AndyPlayer.setLoudnessGain(Number(b.dataset.loudness)); syncSettingsButtons(); }));
    document.querySelectorAll("[data-quality]").forEach(b => b.addEventListener("click", () => { root.AndyPlayer.setMaxVideoHeight(Number(b.dataset.quality)); syncSettingsButtons(); }));
    document.querySelectorAll("[data-yt-bright]").forEach(b => b.addEventListener("click", () => { root.AndyPlayer.setYouTubeBrightness(Number(b.dataset.ytBright)); syncSettingsButtons(); }));
    document.querySelectorAll("[data-sleep]").forEach(b => b.addEventListener("click", () => setSleepTimer(Number(b.dataset.sleep))));

    on("btn-back", (e) => { e.stopPropagation(); closePlayer(); });
    on("btn-recall", (e) => { e.stopPropagation(); const p = root.AndyPlayer.getPreviousIndex(); if (p !== null) root.AndyPlayer.openChannel(p); });
    on("btn-switch-source", (e) => { e.stopPropagation(); root.AndyPlayer.switchChannelSourceManual(); });
    on("btn-aspect-ratio", (e) => {
      e.stopPropagation();
      const mode = root.AndyPlayer.cycleAspectRatio();
      const lbl = document.querySelector("#btn-aspect-ratio .btn-lbl");
      if (lbl && mode) lbl.textContent = mode.label;
      revealOverlay(false);
    });
    on("btn-toggle-fav", (e) => { e.stopPropagation(); toggleFavorite(root.AndyPlayer.getCurrentIndex()); revealOverlay(false); });
    on("btn-player-settings", (e) => { e.stopPropagation(); openSettingsModal(); });
    on("btn-notice-switch-source", () => root.AndyPlayer.switchChannelSourceManual());
    on("btn-notice-retry", () => root.AndyPlayer.commitChannelPlay(root.AndyPlayer.getCurrentIndex()));
    on("btn-notice-back", closePlayer);

    const wrapper = document.getElementById("video-wrapper");
    if (wrapper) wrapper.addEventListener("click", () => { if (isOverlayVisible()) hideOverlay(); else revealOverlay(false); });

    // Si la TV vuelve de reposo/standby tras >45s con un canal en vivo abierto, volver automáticamente a EN VIVO
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const awayMs = hiddenAt ? (Date.now() - hiddenAt) : 0;
      hiddenAt = 0;
      const vp = document.getElementById("view-player");
      if (vp && vp.style.display === "flex" && awayMs > 45000 && root.AndyPlayer) {
        const curSrc = root.AndyPlayer.getCurrentSource ? root.AndyPlayer.getCurrentSource() : null;
        if (curSrc && curSrc.type !== "youtube-playlist") {
          setTimeout(() => {
            const eng = root.AndyPlayer.getEngine ? root.AndyPlayer.getEngine() : "none";
            if (eng === "youtube" && root.AndyPlayer.snapYouTubeToLiveEdge) {
              root.AndyPlayer.snapYouTubeToLiveEdge();
            } else if (eng === "exoplayer" && root.AndroidBridge && typeof root.AndroidBridge.seekToLive === "function") {
              root.AndroidBridge.seekToLive();
            }
          }, 350);
        }
      }
    });
  }

  async function bootApp() {
    if (initialized) return;
    initialized = true;

    const baseChannels = Array.isArray(root.DEFAULT_CHANNELS) ? JSON.parse(JSON.stringify(root.DEFAULT_CHANNELS)) : [];
    const cachedGist = root.AndyGist ? root.AndyGist.getCachedChannels() : [];
    channels = (root.AndyGist && cachedGist.length > 0)
      ? root.AndyGist.mergeIntoChannels(baseChannels, cachedGist)
      : baseChannels;
    renderChannelsGrid();
    // Mini-Guía se construye de forma diferida al abrir el reproductor o el menú lateral
    miniGuideDirty = true;
    bindUiEvents();
    updateClockAndEpg();

    root.AndyPlayer.init(channels, {
      onChannelSwitched: (ch, idx, prevIdx) => {
        setLastChannelId(ch.id);
        updateLastWatchedBadge(ch.id);
        const nameEl = document.getElementById("player-channel-name");
        if (nameEl) nameEl.textContent = `${ch.number}. ${ch.name}`;
        const btnRecall = document.getElementById("btn-recall");
        if (btnRecall && prevIdx !== null && channels[prevIdx]) {
          btnRecall.style.display = "inline-flex";
          const lbl = btnRecall.querySelector(".btn-lbl");
          if (lbl) lbl.textContent = channels[prevIdx].name;
        }
        const btnSw = document.getElementById("btn-switch-source");
        if (btnSw) {
          const totalSrc = (ch.sources && ch.sources.length) ? ch.sources.length : 1;
          const curSrc = ch.sources && ch.sources[ch.currentSourceIndex || 0];
          btnSw.style.display = "inline-flex";
          const lbl = btnSw.querySelector(".btn-lbl");
          if (lbl) {
            lbl.textContent = (totalSrc === 1 && curSrc && curSrc.type === "youtube-playlist")
              ? "Sig. Video"
              : ((totalSrc === 1 && curSrc && curSrc.type === "youtube-live")
                ? "↻ Al Vivo"
                : `Señal ${(ch.currentSourceIndex || 0) + 1}/${totalSrc}`);
          }
        }
        updateFavPlayerButton();
        highlightActiveInMiniGuide(idx);
        updateOsdForChannel(ch, false);
        updateStreamBadges({});
        // Al zappear mostrar solo la barra inferior compacta (no invasiva); OK/▲/▼ abre el menú completo
        revealOverlay(false, true);
      },
      onLoading: (txt) => showLoading(txt),
      onPlaying: (ev) => { hideLoading(); updateStreamBadges(ev && ev.info ? ev.info : root.AndyPlayer.getStreamInfo()); },
      onStreamInfo: (info) => updateStreamBadges(info),
      onVideoTitle: (title, nextTitle) => {
        const el = document.getElementById("osd-prog-title");
        if (el && title) el.textContent = title;
        const nx = document.getElementById("osd-prog-next");
        if (nx && nextTitle) nx.textContent = nextTitle;
      },
      onErrorNotice: (title, desc) => showErrorNotice(title, desc),
      onToast: (t) => showToast(t)
    });

    if (root.AndyRemote) {
      root.AndyRemote.init({
        getChannels: () => channels,
        openPlayerForIndex, closePlayer, toggleFavorite,
        revealOverlay, hideOverlay, isOverlayVisible, isFullMenuVisible,
        getOpenModal, closeAllModals, showToast
      });
    }

    const lastId = getLastChannelId();
    const lastIdx = lastId ? channels.findIndex(c => c.id === lastId) : 0;
    const focusCard = document.getElementById(`card-channel-${lastIdx >= 0 ? lastIdx : 0}`)
      || document.querySelector(".channel-card")
      || document.querySelector(".header-action-btn");
    if (focusCard) focusCard.focus();

    if (root.AndyEpg) {
      root.AndyEpg.loadExternalEpg([
        `https://andresehansen.github.io/andy-tv/epg.json?t=${Date.now()}`,
        "epg.json"
      ]).then(ok => { if (ok) refreshVisibleEpg(); });
    }
    refreshGistChannels(true);
    const savedM3u = localStorage.getItem(M3U_KEY);
    if (savedM3u) loadCustomM3u(savedM3u, true);

    if (root.AndySourceHealth) {
      root.AndySourceHealth.init({
        getChannels: () => channels,
        proxyUrl: root.AndyPlayer.CLOUDFLARE_PROXY_URL,
        healthUrl: "health.json",
        isBusy: () => {
          // Pausar cualquier escaneo de red en segundo plano mientras el usuario está viendo un canal
          const vp = document.getElementById("view-player");
          return !!(vp && vp.style.display === "flex");
        },
        onUpdate: () => updateCardHealthDots()
      });
      root.AndySourceHealth.startBackground(2800);
    }
  }

  root.AndyUI = {
    bootApp, openPlayerForIndex, closePlayer, revealOverlay, hideOverlay,
    isOverlayVisible, showToast, openGuideModal, openM3uModal, openSettingsModal,
    closeAllModals, getOpenModal, parseAndMergeM3uText
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootApp, { once: true });
  } else {
    bootApp();
  }
})(typeof window !== "undefined" ? window : globalThis);
