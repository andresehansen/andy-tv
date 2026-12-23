const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const epg = require("../web/js/epg.js");
const health = require("../web/js/source-health.js");
const qr = require("../web/js/qr.js");
const gist = require("../web/js/gist-loader.js");

const channels = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "web", "channels.json"), "utf8"));

test("channels.json: integridad, sin duplicados y HLS priorizado en A24/TVP", () => {
  const ids = new Set();
  for (const ch of channels) {
    assert.ok(!ids.has(ch.id), `ID duplicado: ${ch.id}`);
    ids.add(ch.id);
    assert.ok(Array.isArray(ch.sources) && ch.sources.length >= 1, `${ch.id} sin fuentes`);
    const keys = new Set(ch.sources.map(s => `${s.type}|${s.url || s.ytVideoId || s.streamId}|${!!s.useProxy}`));
    assert.equal(keys.size, ch.sources.length, `Fuentes duplicadas en ${ch.id}`);
  }
  const a24 = channels.find(c => c.id === "a24");
  const tvp = channels.find(c => c.id === "tvpublica");
  assert.equal(a24.sources[0].type, "hls");
  assert.equal(tvp.sources[0].type, "hls");
});

test("EPG: corrige clave americatv y horarios exactos 21:45 / 20:30", () => {
  // Miércoles 2026-12-09 21:00
  const wed21 = new Date(2026, 11, 9, 21, 0, 0);
  const am = epg.getChannelEpg("americatv", wed21);
  assert.equal(am.now.title, "LAM");

  const telefe = epg.getChannelEpg("telefe", wed21);
  assert.equal(telefe.now.title, "Telefe Noticias");
  assert.equal(telefe.now.end, "21:45");

  const nueve = epg.getChannelEpg("elnueve", wed21);
  assert.equal(nueve.now.title, "Bendita");
  assert.equal(nueve.now.start, "20:30");

  // Fin de semana diferenciado (Domingo 10:30)
  const sun1030 = new Date(2026, 11, 13, 10, 30, 0);
  const telefeSun = epg.getChannelEpg("telefe", sun1030);
  assert.equal(telefeSun.now.title, "Los Simpson");
});

test("EPG: soporte XMLTV externo tiene prioridad sobre grilla local", () => {
  const now = Date.now();
  epg.setXmltvData({
    generatedAt: new Date().toISOString(),
    channels: {
      tn: [{ startMs: now - 600000, endMs: now + 600000, title: "Programa XMLTV Real", desc: "Test" }]
    }
  });
  const res = epg.getChannelEpg("tn", new Date(now));
  assert.equal(res.source, "xmltv");
  assert.equal(res.now.title, "Programa XMLTV Real");
  epg.setXmltvData({ channels: {} });
});

test("SourceHealth: Circuit Breaker pone fuente en cooldown tras 2 fallos y elige respaldo", () => {
  const mem = {};
  const storage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
  const mockCh = {
    id: "testch",
    sources: [
      { type: "hls", url: "https://a.example/live.m3u8" },
      { type: "hls", url: "https://b.example/live.m3u8" }
    ]
  };
  health.init({ getChannels: () => [mockCh], storage });
  assert.equal(health.pickBestAvailableSourceIndex(mockCh), 0);

  health.recordRuntimeFailure(mockCh, mockCh.sources[0], "HTTP_404");
  assert.equal(health.isInCooldown(mockCh.sources[0]), false); // 1er fallo aún no bloquea

  health.recordRuntimeFailure(mockCh, mockCh.sources[0], "HTTP_404");
  assert.equal(health.isInCooldown(mockCh.sources[0]), true); // 2do fallo activa cooldown 30m
  assert.equal(health.pickBestAvailableSourceIndex(mockCh), 1); // salta automático a fuente B

  health.clearCooldown(mockCh.sources[0]);
  assert.equal(health.isInCooldown(mockCh.sources[0]), false);
});

test("Sin DVR/rebobinado: timeshift.js eliminado y barra de controles liviana sin botones de retroceso", () => {
  assert.equal(fs.existsSync(path.join(__dirname, "..", "web", "js", "timeshift.js")), false);
  const html = fs.readFileSync(path.join(__dirname, "..", "web", "index.html"), "utf8");
  assert.equal(html.includes("timeshift.js"), false);
  assert.equal(html.includes("btn-dvr-rewind"), false);
  assert.equal(html.includes("btn-dvr-forward"), false);
  assert.equal(html.includes("btn-dvr-playpause"), false);
  assert.equal(html.includes("btn-dvr-live"), false);
  assert.equal(html.includes("dvr-jump-pill"), false);
  assert.ok(html.includes("osd-prog-progress"), "Debe conservar la barra de progreso EPG");
  assert.ok(html.includes("btn-back"), "Debe conservar botones de control del reproductor");
});

test("Optimización Web OTA (1-7): scroll instantáneo, guía virtualizada, CSS limpio y navegación geométrica", () => {
  const uiCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "ui.js"), "utf8");
  const remoteCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "remote.js"), "utf8");
  const cssCode = fs.readFileSync(path.join(__dirname, "..", "web", "css", "app.css"), "utf8");

  assert.equal(uiCode.includes('behavior: "smooth"'), false, "ui.js no debe animar scrollIntoView con smooth");
  assert.equal(remoteCode.includes('behavior: "smooth"'), false, "remote.js no debe animar scrollIntoView con smooth");
  assert.ok(uiCode.includes("lastFocusedBeforeModal"), "Debe restaurar el foco previo al cerrar modales");
  assert.ok(uiCode.includes("ensureMiniGuideRendered"), "Mini-Guía debe renderizarse de forma diferida");
  assert.ok(uiCode.includes("fetchGistChannelsWithMeta"), "Debe evitar reconstruir el DOM si el Gist no cambió");
  assert.ok(/\.guide-row\s*\{[^}]*content-visibility:\s*auto/.test(cssCode), ".guide-row debe usar content-visibility: auto");
  const cardBlock = cssCode.match(/\.channel-card\s*\{[^}]*\}/);
  assert.ok(cardBlock, "Debe existir .channel-card");
  assert.equal((cardBlock[0].match(/content-visibility:\s*auto/g) || []).length, 1, ".channel-card no debe duplicar content-visibility");

  // Probar navegación vertical geométrica con fila de Favoritos de 2 tarjetas sobre fila de Aire de 4 tarjetas
  const ctx = { window: {}, document: {}, addEventListener: () => {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(remoteCode, ctx);
  const findV = ctx.window.AndyRemote._internals.findVerticalNeighborIndex;
  const rects = [
    { left: 0, right: 300, top: 0, bottom: 150 },     // 0: Fav 1
    { left: 314, right: 614, top: 0, bottom: 150 },   // 1: Fav 2
    { left: 0, right: 300, top: 200, bottom: 350 },   // 2: Aire 1
    { left: 314, right: 614, top: 200, bottom: 350 }, // 3: Aire 2
    { left: 628, right: 928, top: 200, bottom: 350 }, // 4: Aire 3
    { left: 942, right: 1242, top: 200, bottom: 350 } // 5: Aire 4
  ];
  assert.equal(findV(rects, 0, "down"), 2);
  assert.equal(findV(rects, 1, "down"), 3);
  assert.equal(findV(rects, 4, "up"), 1);
  assert.equal(findV(rects, 5, "up"), 1);
  assert.equal(findV(rects, 0, "up"), -1);
});

test("AndyGist fetchGistChannelsWithMeta: detecta si el JSON del Gist cambió o es idéntico", async () => {
  const sample = { canales: [{ id: "demo1", nombre: "Demo 1", fuentes: [{ tipo: "hls", url: "https://ejemplo.invalid/1.m3u8" }] }] };
  const sampleChanged = { canales: [{ id: "demo1", nombre: "Demo 1 HD", fuentes: [{ tipo: "hls", url: "https://ejemplo.invalid/1.m3u8" }] }] };
  const mem = {};
  const ctx = {
    window: {},
    localStorage: {
      getItem: k => mem[k] ?? null,
      setItem: (k, v) => { mem[k] = v; },
      removeItem: k => { delete mem[k]; }
    },
    fetch: async () => ({ ok: true, json: async () => currentPayload })
  };
  let currentPayload = sample;
  ctx.globalThis = ctx;
  const gistCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "gist-loader.js"), "utf8");
  vm.runInNewContext(gistCode, ctx);

  const r1 = await ctx.window.AndyGist.fetchGistChannelsWithMeta("https://ejemplo.invalid/gist.json");
  assert.equal(r1.changed, true);
  assert.equal(r1.channels.length, 1);

  const r2 = await ctx.window.AndyGist.fetchGistChannelsWithMeta("https://ejemplo.invalid/gist.json");
  assert.equal(r2.changed, false);

  currentPayload = sampleChanged;
  const r3 = await ctx.window.AndyGist.fetchGistChannelsWithMeta("https://ejemplo.invalid/gist.json");
  assert.equal(r3.changed, true);
  assert.equal(r3.channels[0].name, "Demo 1 HD");
});

test("QR SVG: genera código QR válido sin dependencias externas", () => {
  const svg = qr.toSvg("https://mi-tele-proxy.andresehansen.workers.dev/companion?code=AB12", 160);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes("</svg>"));
  assert.ok(svg.length > 500);
});

test("AndyGist: parsea formato español canales[], youtube-playlist y headers case-insensitive", () => {
  const payload = {
    canales: [
      {
        id: "formula1_tv",
        nombre: "Fórmula 1 Oficial",
        subtitulo: "Resúmenes GP",
        categoria: "deportes",
        fuentes: [
          { etiqueta: "F1 Stream", tipo: "youtube-playlist", ytPlaylistId: "UUB_qr75-ydFVKSF9Dmo6izg" }
        ]
      },
      {
        nombre: "Canal HLS Custom",
        fuentes: [
          {
            etiqueta: "HLS Directo",
            tipo: "hls",
            url: "https://example.com/live.m3u8",
            referer: "https://ref.example.com/",
            headers: { "Referer": "https://override.example.com/", "User-Agent": "TestUA" }
          }
        ]
      }
    ]
  };
  const parsed = gist.normalizeGistPayload(payload);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, "formula1_tv");
  assert.equal(parsed[0].type, "youtube-playlist");
  assert.equal(parsed[0].sources[0].ytPlaylistId, "UUB_qr75-ydFVKSF9Dmo6izg");
  assert.ok(parsed[0].logoSvg.startsWith("<svg "));

  assert.equal(parsed[1].sources[0].type, "hls");
  assert.equal(parsed[1].sources[0].headers.Referer, "https://ref.example.com/");
  assert.equal(parsed[1].sources[0].headers["User-Agent"], "TestUA");
  assert.equal(Object.keys(parsed[1].sources[0].headers).length, 2);

  const merged = gist.mergeIntoChannels(channels, parsed);
  assert.equal(merged.length, channels.length + 2);
  assert.equal(merged[0].number, 1);
  assert.equal(merged[merged.length - 1].number, merged.length);
  const f1Idx = merged.findIndex(c => c.id === "formula1_tv");
  const fifaIdx = merged.findIndex(c => c.id === "fifaplus");
  assert.ok(f1Idx > fifaIdx && f1Idx < merged.findIndex(c => c.id === "quieromusica"), "Deportes del Gist deben agruparse junto a Deportes");

  assert.equal(
    gist.resolveRawGistUrl("https://gist.github.com/demo/0123456789abcdef0123456789abcdef"),
    "https://gist.githubusercontent.com/demo/0123456789abcdef0123456789abcdef/raw"
  );
  assert.equal(
    gist.resolveRawGistUrl("https://gist.githubusercontent.com/demo/0123456789abcdef0123456789abcdef/raw"),
    "https://gist.githubusercontent.com/demo/0123456789abcdef0123456789abcdef/raw"
  );
});

test("channels.js y scripts web: exporta window.DEFAULT_CHANNELS sincronizado con channels.json y sin errores de sintaxis", () => {
  const chJsPath = path.join(__dirname, "..", "web", "channels.js");
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(chJsPath, "utf8"), ctx);
  assert.ok(Array.isArray(ctx.window.DEFAULT_CHANNELS), "channels.js debe exportar window.DEFAULT_CHANNELS");
  assert.equal(ctx.window.DEFAULT_CHANNELS.length, channels.length);

  const jsDir = path.join(__dirname, "..", "web", "js");
  for (const file of fs.readdirSync(jsDir).filter(f => f.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(jsDir, file), "utf8");
    new vm.Script(code, { filename: file });
  }
});

test("AndyPlayer RSS queue: parsea videos de feed YouTube Atom, filtra Reels/Shorts y decodifica entidades", () => {
  const playerCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "player.js"), "utf8");
  const ctx = { window: {}, setTimeout: () => 0, clearTimeout: () => {}, localStorage: { getItem: () => null, setItem: () => {} } };
  ctx.globalThis = ctx;
  vm.runInNewContext(playerCode, ctx);
  const sampleXml = `
    <feed>
      <entry><yt:videoId>tanMSD59hc8</yt:videoId><title>Top 10 Onboards &amp; Radio | Abu Dhabi GP</title><link rel="alternate" href="https://www.youtube.com/watch?v=tanMSD59hc8"/></entry>
      <entry><yt:videoId>oZuhCQAJiVQ</yt:videoId><title>Pit Stop Reel!</title><link rel="alternate" href="https://www.youtube.com/shorts/oZuhCQAJiVQ"/></entry>
      <entry><yt:videoId>S4MbM0MZ2BU</yt:videoId><title>Golazo #shorts</title><link rel="alternate" href="https://www.youtube.com/watch?v=S4MbM0MZ2BU"/></entry>
      <entry><yt:videoId>_95aLN4dezE</yt:videoId><title>GP On &#39;Relentless&#39; Verstappen</title><link rel="alternate" href="https://www.youtube.com/watch?v=_95aLN4dezE"/></entry>
      <entry><yt:videoId>tanMSD59hc8</yt:videoId><title>Duplicado</title><link rel="alternate" href="https://www.youtube.com/watch?v=tanMSD59hc8"/></entry>
    </feed>`;
  const items = ctx.window.AndyPlayer._internals.parseYouTubePlaylistFeed(sampleXml);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "tanMSD59hc8");
  assert.equal(items[0].title, "Top 10 Onboards & Radio | Abu Dhabi GP");
  assert.equal(items[1].id, "_95aLN4dezE");
  assert.equal(items[1].title, "GP On 'Relentless' Verstappen");
});

test("AndyPlayer YouTube audio: reactiva unMute() y volumen 100 al reutilizar ytPlayer tras pasar por HLS", () => {
  const playerCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "player.js"), "utf8");
  const mockHost = { style: {}, innerHTML: "" };
  const mockVideo = { style: {}, pause() {}, removeAttribute() {}, load() {} };
  const mockIframe = { style: {}, src: "" };
  let ytInstance = null;
  class MockYTPlayer {
    constructor(elId, opts) {
      this.muted = false;
      this.volume = 100;
      this.loadedIds = [];
      this.events = opts.events || {};
      ytInstance = this;
      if (this.events.onReady) this.events.onReady({ target: this });
    }
    mute() { this.muted = true; }
    unMute() { this.muted = false; }
    isMuted() { return this.muted; }
    setVolume(v) { this.volume = v; }
    getVolume() { return this.volume; }
    stopVideo() {}
    playVideo() {}
    getPlayerState() { return 1; }
    loadVideoById(arg) { this.loadedIds.push(typeof arg === "string" ? arg : arg.videoId); }
  }
  const timers = [];
  const ctx = {
    window: {},
    document: {
      documentElement: { style: {} },
      body: { style: {} },
      head: { appendChild() {} },
      createElement: () => ({}),
      getElementById: (id) => {
        if (id === "yt-player-host") return mockHost;
        if (id === "tv-video") return mockVideo;
        if (id === "tv-iframe") return mockIframe;
        return null;
      }
    },
    AndroidBridge: {
      playNativeHlsAdvanced() {},
      stopNativeHls() {}
    },
    YT: { Player: MockYTPlayer },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: { getItem: () => null, setItem: () => {} }
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(playerCode, ctx);

  const testChannels = [
    { id: "canalrural", number: 1, name: "Canal Rural", sources: [{ type: "youtube-live", ytVideoId: "w78Zr0J-dIs" }] },
    { id: "tn", number: 2, name: "TN", sources: [{ type: "hls", url: "https://ejemplo.invalid/tn.m3u8" }] },
    { id: "c5n", number: 3, name: "C5N", sources: [{ type: "youtube-live", ytVideoId: "rZtTUCxpPuI" }] },
    { id: "lnmas", number: 4, name: "LN+", sources: [{ type: "youtube-live", ytVideoId: "FEWZjXJ7M0c" }] }
  ];
  ctx.AndyPlayer.init(testChannels, {});
  // Ejecutar el timer de precarga ensureYtApi (600ms) y disparar onYouTubeIframeAPIReady
  timers.find(t => t.ms === 600).fn();
  ctx.onYouTubeIframeAPIReady();

  // 1. Abrir Canal Rural (crea ytPlayer, desmuteado)
  ctx.AndyPlayer.openChannel(0);
  assert.ok(ytInstance, "Debe crear YT.Player");
  assert.equal(ytInstance.muted, false);

  // 2. Pasar a TN (HLS) -> pauseYouTubeIfActive() silencia ytPlayer para evitar audio mezclado
  ctx.AndyPlayer.openChannel(1);
  assert.equal(ytInstance.muted, true, "Debe silenciar ytPlayer al pasar a HLS");

  // 3. Pasar a C5N (YouTube reutilizando ytPlayer) -> DEBE reactivar audio (unMute + vol 100)
  ctx.AndyPlayer.openChannel(2);
  assert.equal(ytInstance.muted, false, "C5N no debe quedar silenciado al reutilizar ytPlayer");
  assert.equal(ytInstance.volume, 100);

  // 4. Simular que YouTube internamente quedó muteado al disparar onStateChange(1) -> DEBE desmutear
  ytInstance.muted = true;
  ytInstance.events.onStateChange({ target: ytInstance, data: 1 });
  assert.equal(ytInstance.muted, false, "onStateChange(PLAYING) debe garantizar audio activo");

  // 5. Volver a Inicio (stopPlayback silencia) y abrir LN+ -> DEBE sonar
  ctx.AndyPlayer.stopPlayback();
  assert.equal(ytInstance.muted, true);
  ctx.AndyPlayer.openChannel(3);
  assert.equal(ytInstance.muted, false, "LN+ debe sonar al abrirse tras volver al inicio");
  assert.equal(ytInstance.volume, 100);
});

test("AndyPlayer Canal 9 / YouTube Live: salta al borde en vivo si arranca >3 min atrás (12h DVR) y NO toca vivos normales", () => {
  const playerCode = fs.readFileSync(path.join(__dirname, "..", "web", "js", "player.js"), "utf8");
  const mockHost = { style: {}, innerHTML: "" };
  const mockVideo = { style: {}, pause() {}, removeAttribute() {}, load() {} };
  const mockIframe = { style: {}, src: "" };
  let ytInstance = null;
  let mockDur = 0;
  let mockCur = 0;
  let timers = [];
  class MockYTPlayer {
    constructor(elId, opts) {
      this.muted = false;
      this.volume = 100;
      this.seeks = [];
      this.events = opts.events || {};
      ytInstance = this;
      if (this.events.onReady) this.events.onReady({ target: this });
    }
    mute() { this.muted = true; }
    unMute() { this.muted = false; }
    isMuted() { return this.muted; }
    setVolume(v) { this.volume = v; }
    getVolume() { return this.volume; }
    stopVideo() {}
    playVideo() {}
    getPlayerState() { return 1; }
    getDuration() { return mockDur; }
    getCurrentTime() { return mockCur; }
    seekTo(t, allow) { this.seeks.push({ t, allow }); mockCur = t; }
    loadVideoById() {}
    destroy() {}
  }
  const ctx = {
    window: {},
    document: {
      documentElement: { style: {} },
      body: { style: {} },
      head: { appendChild() {} },
      createElement: () => ({}),
      getElementById: (id) => {
        if (id === "yt-player-host") return mockHost;
        if (id === "tv-video") return mockVideo;
        if (id === "tv-iframe") return mockIframe;
        return null;
      }
    },
    YT: { Player: MockYTPlayer },
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: (id) => { const t = timers.find(x => x.id === id); if (t) t.cleared = true; },
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: { getItem: () => null, setItem: () => {} }
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(playerCode, ctx);

  const testChannels = [
    { id: "elnueve", number: 3, name: "El Nueve", sources: [{ type: "youtube-live", ytVideoId: "yGLVhAklLyM" }] },
    { id: "c5n", number: 8, name: "C5N", sources: [{ type: "youtube-live", ytVideoId: "rZtTUCxpPuI" }] }
  ];
  ctx.AndyPlayer.init(testChannels, {});
  timers.find(t => t.ms === 600).fn();
  ctx.onYouTubeIframeAPIReady();

  // Caso 1: Canal 9 arranca con dur=0 en t=1200ms y luego dur=43200 (12h), cur=12s -> DEBE saltar a 43198
  timers = [];
  mockDur = 0; mockCur = 0;
  ctx.AndyPlayer.openChannel(0);
  ytInstance.events.onStateChange({ target: ytInstance, data: 1 });
  const t1200 = timers.find(t => t.ms === 1200 && !t.cleared);
  assert.ok(t1200, "Debe programar chequeo diferido a 1200ms");
  t1200.fn(); // dur=0 -> programa reintento a 1600ms
  assert.equal(ytInstance.seeks.length, 0);

  mockDur = 43200; mockCur = 12;
  const t1600 = timers.find(t => t.ms === 1600 && !t.cleared);
  assert.ok(t1600, "Debe reintentar chequeo si dur era 0");
  t1600.fn();
  assert.equal(ytInstance.seeks.length, 1);
  assert.equal(ytInstance.seeks[0].t, 43198);

  // Caso 2: C5N arranca normal (dur=3600, cur=3565 -> 35s detrás) -> NO debe hacer seekTo
  timers = [];
  ytInstance.seeks = [];
  mockDur = 3600; mockCur = 3565;
  ctx.AndyPlayer.openChannel(1);
  ytInstance.events.onStateChange({ target: ytInstance, data: 1 });
  const tNorm = timers.find(t => t.ms === 1200 && !t.cleared);
  assert.ok(tNorm);
  tNorm.fn();
  assert.equal(ytInstance.seeks.length, 0, "No debe hacer seekTo innecesario en vivos con atraso normal (<3 min)");
});
