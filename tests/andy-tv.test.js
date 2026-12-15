const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const epg = require("../web/js/epg.js");
const health = require("../web/js/source-health.js");
const qr = require("../web/js/qr.js");
const gist = require("../web/js/gist-loader.js");
require("../web/js/timeshift.js");
const ts = globalThis.AndyTimeshift;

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

test("Timeshift: retroceso/avance exponencial por clics (15s -> 30s -> 60s -> 2m -> 4m -> 8m -> 15m)", () => {
  assert.equal(ts._internals.computeExponentialStep(1), 15);
  assert.equal(ts._internals.computeExponentialStep(2), 30);
  assert.equal(ts._internals.computeExponentialStep(3), 60);
  assert.equal(ts._internals.computeExponentialStep(4), 120);
  assert.equal(ts._internals.computeExponentialStep(5), 240);
  assert.equal(ts._internals.computeExponentialStep(6), 480);
  assert.equal(ts._internals.computeExponentialStep(7), 900);
  assert.equal(ts._internals.stepLabel(-15), "-15s");
  assert.equal(ts._internals.stepLabel(-30), "-30s");
  assert.equal(ts._internals.stepLabel(-60), "-1m");
  assert.equal(ts._internals.stepLabel(120), "+2m");
  assert.equal(ts._internals.formatOffset(258), "04:18");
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

test("Timeshift seekToLive: invoca onYouTubeSeekToLive en vivos y protege canales simulados", () => {
  let liveCalled = 0;
  ts.init({
    getEngine: () => "youtube",
    isSimulatedStream: () => false,
    onYouTubeSeekToLive: () => { liveCalled++; },
    onRevealBar: () => {}
  });
  ts.seekToLive();
  assert.equal(liveCalled, 1);

  ts.init({
    getEngine: () => "youtube",
    isSimulatedStream: () => true,
    onYouTubeSeekToLive: () => { liveCalled++; },
    onRevealBar: () => {}
  });
  ts.seekToLive();
  assert.equal(liveCalled, 1); // No debe saltar al final en canales simulados VOD
});
