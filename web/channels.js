/* Canales base de ANDY-TV (ordenados por género) */
window.DEFAULT_CHANNELS = [
  {
    "id": "telefe",
    "number": 1,
    "category": "aire",
    "name": "Telefe",
    "subtitle": "Canal 11",
    "accent": "#0ea5e9",
    "type": "telefe-token",
    "currentSourceIndex": 0,
    "pinSources": true,
    "tokenApiUrl": "https://57j4mtvcjjf7siqnnvkixb5d3i0uvjei.lambda-url.us-east-1.on.aws/?stream_id=6a024684fd4ca6a938f3a118",
    "streamId": "6a024684fd4ca6a938f3a118",
    "playerId": "69f8d6e334a190b16647b23b",
    "sources": [
      {
        "label": "Telefe Oficial 1080p (ExoPlayer Nativo)",
        "type": "telefe-token",
        "streamId": "6a024684fd4ca6a938f3a118",
        "preferNativeAndroid": true
      },
      {
        "label": "Reproductor Web Oficial MiTelefe",
        "type": "telefe-official",
        "streamId": "6a024684fd4ca6a938f3a118",
        "playerId": "69f8d6e334a190b16647b23b"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#0f172a\"/><circle cx=\"28\" cy=\"46\" r=\"16\" fill=\"#2563eb\"/><circle cx=\"50\" cy=\"46\" r=\"16\" fill=\"#16a34a\"/><circle cx=\"72\" cy=\"46\" r=\"16\" fill=\"#dc2626\"/><text x=\"50\" y=\"84\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"16\" fill=\"#ffffff\" text-anchor=\"middle\">telefe</text></svg>"
  },
  {
    "id": "eltrece",
    "number": 2,
    "category": "aire",
    "name": "El Trece",
    "subtitle": "Canal 13",
    "accent": "#f97316",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "VodGC Directo 1080p",
        "type": "hls",
        "url": "https://livetrx01.vodgc.net/eltrecetv/index.m3u8",
        "useProxy": false
      },
      {
        "label": "VodGC vía Proxy",
        "type": "hls",
        "url": "https://livetrx01.vodgc.net/eltrecetv/index.m3u8",
        "useProxy": true
      },
      {
        "label": "Reproductor Web Oficial El Trece",
        "type": "embed",
        "url": "https://api.vodgc.net/player/v2/embed/playerId/PRZ9KU1515679151/contentId/1427089"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#2e1065\"/><circle cx=\"50\" cy=\"46\" r=\"34\" fill=\"#581c87\"/><circle cx=\"50\" cy=\"46\" r=\"23\" fill=\"#ea580c\"/><circle cx=\"50\" cy=\"46\" r=\"12\" fill=\"#facc15\"/><text x=\"50\" y=\"91\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"13\" fill=\"#ffffff\" text-anchor=\"middle\">el trece</text></svg>"
  },
  {
    "id": "elnueve",
    "number": 3,
    "category": "aire",
    "name": "El Nueve",
    "subtitle": "Canal 9",
    "accent": "#f43f5e",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "El Nueve YouTube Live Oficial (DVR)",
        "type": "youtube-live",
        "ytVideoId": "yGLVhAklLyM",
        "ytLivePageUrl": "https://www.youtube.com/@elnueve/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#9d174d\"/><circle cx=\"50\" cy=\"44\" r=\"27\" fill=\"#f43f5e\"/><text x=\"50\" y=\"59\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"44\" fill=\"#ffffff\" text-anchor=\"middle\">9</text><text x=\"50\" y=\"88\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"12\" fill=\"#ffffff\" text-anchor=\"middle\">EL NUEVE</text></svg>"
  },
  {
    "id": "americatv",
    "number": 4,
    "category": "aire",
    "name": "América TV",
    "subtitle": "Canal 2",
    "accent": "#0284c7",
    "type": "hls",
    "currentSourceIndex": 0,
    "pinSources": true,
    "sources": [
      {
        "label": "América TV Google DAI HD",
        "type": "hls",
        "url": "https://dai.google.com/linear/hls/event/OY2i_lL4SMyXE5Zaj4ULEg/master.m3u8",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "América TV 720p Directo",
        "type": "hls",
        "url": "https://prepublish.f.qaotic.net/a07/americahls-100056/playlist_720p.m3u8",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "Reproductor Web Oficial América",
        "type": "embed",
        "url": "https://vmf.edge-apps.net/embed/live.php?streamname=americahls-100056&autoplay=true"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#0284c7\"/><polygon points=\"50,18 82,78 18,78\" fill=\"#ea580c\"/><circle cx=\"50\" cy=\"54\" r=\"15\" fill=\"#facc15\"/><text x=\"50\" y=\"93\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"12\" fill=\"#ffffff\" text-anchor=\"middle\">AMÉRICA</text></svg>"
  },
  {
    "id": "tvpublica",
    "number": 5,
    "category": "aire",
    "name": "TV Pública",
    "subtitle": "Canal 7",
    "accent": "#0284c7",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "Canal 7 Directo HLS 720p",
        "type": "hls",
        "url": "https://g5.mc-hor.transport.edge-access.net/b16/ngrp:c7_vivo01_dai_source-20001_all/playlist.m3u8",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "Edge-Access Secundario HLS",
        "type": "hls",
        "url": "https://g5.vxral-hor.transport.edge-access.net/b16/ngrp:c7_vivo01_dai_source-20001_all/playlist.m3u8",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "YouTube Live Oficial TVP (DVR)",
        "type": "youtube-live",
        "ytVideoId": "K1pKD0IdC4Y",
        "ytLivePageUrl": "https://www.youtube.com/channel/UCs231K71Bnu5295_x0MB5Pg/live"
      },
      {
        "label": "Reproductor Web Oficial TVP",
        "type": "embed",
        "url": "https://vmf.edge-apps.net/embed/live.php?streamname=c7live01-20034&autoplay=true"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#0369a1\"/><rect x=\"0\" y=\"35\" width=\"100\" height=\"30\" fill=\"#ffffff\"/><circle cx=\"50\" cy=\"50\" r=\"11\" fill=\"#f59e0b\"/><text x=\"50\" y=\"88\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"12\" fill=\"#ffffff\" text-anchor=\"middle\">TV PÚBLICA</text></svg>"
  },
  {
    "id": "canalrural",
    "number": 6,
    "category": "aire",
    "name": "Canal Rural",
    "subtitle": "El campo en vivo",
    "accent": "#84cc16",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "YouTube Live Oficial Rural (DVR)",
        "type": "youtube-live",
        "ytVideoId": "w78Zr0J-dIs",
        "ytLivePageUrl": "https://www.youtube.com/@canalrural/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#14532d\"/><path d=\"M50 18 C65 33 65 63 50 78 C35 63 35 33 50 18 Z\" fill=\"#84cc16\"/><text x=\"50\" y=\"90\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"12\" fill=\"#ffffff\" text-anchor=\"middle\">RURAL</text></svg>"
  },
  {
    "id": "tn",
    "number": 7,
    "category": "noticias",
    "name": "TN",
    "subtitle": "Todo Noticias",
    "accent": "#ea580c",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "Artear Directo 1080p",
        "type": "hls",
        "url": "https://live-01-01-tn.vodgc.net/TN_DAI_Beta/index.m3u8",
        "useProxy": false
      },
      {
        "label": "Artear vía Proxy",
        "type": "hls",
        "url": "https://live-01-01-tn.vodgc.net/TN_DAI_Beta/index.m3u8",
        "useProxy": true
      },
      {
        "label": "YouTube Live Oficial TN",
        "type": "youtube-live",
        "ytVideoId": "cb12KmMMDJA",
        "ytLivePageUrl": "https://www.youtube.com/@todonoticias/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#0b2545\"/><path d=\"M15 15 L85 15 L60 85 L15 85 Z\" fill=\"#e65c00\" opacity=\"0.38\"/><text x=\"50\" y=\"65\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"44\" fill=\"#ffffff\" text-anchor=\"middle\">TN</text></svg>"
  },
  {
    "id": "c5n",
    "number": 8,
    "category": "noticias",
    "name": "C5N",
    "subtitle": "Noticias 24hs",
    "accent": "#dc2626",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "C5N YouTube Live 24hs (DVR)",
        "type": "youtube-live",
        "ytVideoId": "rZtTUCxpPuI",
        "ytLivePageUrl": "https://www.youtube.com/@c5n/live",
        "altLivePageUrl": "https://www.c5n.com/vivo"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#991b1b\"/><text x=\"50\" y=\"66\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"36\" fill=\"#ffffff\" text-anchor=\"middle\">C5N</text></svg>"
  },
  {
    "id": "a24",
    "number": 9,
    "category": "noticias",
    "name": "A24",
    "subtitle": "América 24",
    "accent": "#2563eb",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "A24 Google DAI HD",
        "type": "hls",
        "url": "https://dai.google.com/linear/hls/event/Txk1vDlZR2CCfDuUZ0ylpw/master.m3u8",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "A24 Directo HLS 720p",
        "type": "hls",
        "url": "http://g3.proy-hor.transport.edge-access.net/a12/ngrp:a24-100056_all/Playlist.m3u8?sense=true",
        "useProxy": false,
        "preferNativeAndroid": true,
        "headers": {
          "Referer": "https://vmf.edge-apps.net/"
        }
      },
      {
        "label": "YouTube Live Oficial A24 (DVR)",
        "type": "youtube-live",
        "ytVideoId": "ArKbAx1K-2U",
        "ytLivePageUrl": "https://www.youtube.com/@A24com/live"
      },
      {
        "label": "Reproductor Web Oficial A24",
        "type": "embed",
        "url": "https://vmf.edge-apps.net/embed/live.php?streamname=a24-100056&autoplay=true"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#1e3a8a\"/><path d=\"M15 80 L35 24 L52 24 L70 80 L52 80 L47 62 L32 62 L27 80 Z\" fill=\"#dc2626\"/><text x=\"73\" y=\"74\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"34\" fill=\"#ffffff\" text-anchor=\"middle\">24</text></svg>"
  },
  {
    "id": "lnmas",
    "number": 10,
    "category": "noticias",
    "name": "LN+",
    "subtitle": "La Nación +",
    "accent": "#38bdf8",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "YouTube Live Oficial LN+ (DVR)",
        "type": "youtube-live",
        "ytVideoId": "FEWZjXJ7M0c",
        "ytLivePageUrl": "https://www.youtube.com/@lanacion/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#091e3a\"/><text x=\"36\" y=\"66\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"42\" fill=\"#ffffff\" text-anchor=\"middle\">LN</text><text x=\"76\" y=\"66\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"48\" fill=\"#38bdf8\" text-anchor=\"middle\">+</text></svg>"
  },
  {
    "id": "cronica",
    "number": 11,
    "category": "noticias",
    "name": "Crónica",
    "subtitle": "Firme junto al pueblo",
    "accent": "#ef4444",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "YouTube Live Oficial Crónica (DVR)",
        "type": "youtube-live",
        "ytVideoId": "hw4uHyct4vg",
        "ytLivePageUrl": "https://www.youtube.com/@cronicatv/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#dc2626\"/><rect x=\"8\" y=\"24\" width=\"84\" height=\"42\" rx=\"10\" fill=\"#ffffff\"/><text x=\"50\" y=\"53\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"17\" fill=\"#dc2626\" text-anchor=\"middle\">CRÓNICA</text><text x=\"50\" y=\"86\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"13\" fill=\"#facc15\" text-anchor=\"middle\">EN VIVO</text></svg>"
  },
  {
    "id": "canal26",
    "number": 12,
    "category": "noticias",
    "name": "Canal 26",
    "subtitle": "Noticias en Vivo",
    "accent": "#e11d48",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "Telecentro HD 1080p",
        "type": "hls",
        "url": "https://stream-gtlc.telecentro.net.ar/hls/canal26hls/main.m3u8",
        "useProxy": false
      },
      {
        "label": "YouTube Live Canal 26 (DVR)",
        "type": "youtube-live",
        "ytVideoId": "5goeIV9zxvA",
        "ytLivePageUrl": "https://www.youtube.com/@canal26/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#dc2626\"/><text x=\"50\" y=\"66\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"44\" fill=\"#ffffff\" text-anchor=\"middle\">26</text></svg>"
  },
  {
    "id": "inforio",
    "number": 13,
    "category": "noticias",
    "name": "Info Río y Clima",
    "subtitle": "Ríos, Mareas y Tiempo",
    "accent": "#38bdf8",
    "type": "embed",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "Canal Interactivo 1080p",
        "type": "embed",
        "url": "https://andresehansen.github.io/hidrometros/canal.html"
      },
      {
        "label": "Señal Local APK",
        "type": "embed",
        "url": "file:///android_asset/www/canal.html"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#061826\"/><circle cx=\"50\" cy=\"28\" r=\"14\" fill=\"#ffb43a\"/><path d=\"M14 55 Q32 40 50 55 T86 55\" fill=\"none\" stroke=\"#5fd0e0\" stroke-width=\"7\" stroke-linecap=\"round\"/><path d=\"M14 70 Q32 55 50 70 T86 70\" fill=\"none\" stroke=\"#38bdf8\" stroke-width=\"7\" stroke-linecap=\"round\"/><text x=\"50\" y=\"90\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"11\" fill=\"#eef5f6\" text-anchor=\"middle\">INFO RÍO</text></svg>"
  },
  {
    "id": "fifaplus",
    "number": 14,
    "category": "deportes",
    "name": "FIFA+",
    "subtitle": "Fútbol y Archivo Oficial",
    "accent": "#eab308",
    "type": "hls",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "FIFA+ Español 1080p",
        "type": "hls",
        "url": "https://6c849fb3.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/TEctbXhfRklGQVBsdXNTcGFuaXNoLTFfSExT/playlist.m3u8",
        "useProxy": false
      },
      {
        "label": "FIFA+ Global (Inglés)",
        "type": "hls",
        "url": "https://a62dad94.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/UmFrdXRlblRWLWV1X0ZJRkFQbHVzRW5nbGlzaF9ITFM/playlist.m3u8",
        "useProxy": false
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#0284c7\"/><text x=\"50\" y=\"55\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"28\" fill=\"#ffffff\" text-anchor=\"middle\">FIFA</text><text x=\"50\" y=\"80\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"26\" fill=\"#facc15\" text-anchor=\"middle\">+</text></svg>"
  },
  {
    "id": "quieromusica",
    "number": 15,
    "category": "musica",
    "name": "Quiero Música TV",
    "subtitle": "Música Argentina 24hs",
    "accent": "#8b5cf6",
    "type": "youtube-live",
    "currentSourceIndex": 0,
    "sources": [
      {
        "label": "YouTube Live Oficial QM (DVR)",
        "type": "youtube-live",
        "ytVideoId": "vGNglKWqwcQ",
        "ytLivePageUrl": "https://www.youtube.com/@QuieroMusicaTV/live"
      }
    ],
    "logoSvg": "<svg viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" rx=\"20\" fill=\"#7c3aed\"/><text x=\"50\" y=\"52\" font-family=\"sans-serif\" font-weight=\"900\" font-size=\"28\" fill=\"#ffffff\" text-anchor=\"middle\">QM TV</text><text x=\"50\" y=\"80\" font-family=\"sans-serif\" font-weight=\"800\" font-size=\"11\" fill=\"#ddd6fe\" text-anchor=\"middle\">MÚSICA TV</text></svg>"
  }
];
