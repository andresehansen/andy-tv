/**
 * ANDY-TV — Módulo EPG (Guía de Programación Electrónica)
 * Soporta:
 *  1. Datos reales cargados desde epg.json (XMLTV procesado diariamente por GitHub Action / Worker).
 *  2. Respaldo local preciso en formato HH:MM (sin errores decimales), diferenciando días hábiles
 *     y fines de semana, y con clave corregida "americatv" (más alias "america").
 *  3. Grilla horaria completa (getChannelDaySchedule) para la vista Guía TV.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AndyEpg = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  // Formato exacto: ["HH:MM", "HH:MM", "Título"]
  const SCHEDULES_WEEKDAY = {
    tn: [
      ["00:00", "06:00", "Re Despiertos / TN Madrugada"],
      ["06:00", "10:00", "TN de 6 a 10"],
      ["10:00", "13:00", "TN de 10 a 13"],
      ["13:00", "14:30", "Mediodía Noticias"],
      ["14:30", "17:00", "Está Pasando"],
      ["17:00", "20:00", "Nuestra Tarde"],
      ["20:00", "22:00", "TN Central"],
      ["22:00", "23:00", "Solo Una Vuelta Más"],
      ["23:00", "24:00", "TN de Noche"]
    ],
    telefe: [
      ["00:00", "07:00", "Staff Telefe / Trasnoche"],
      ["07:00", "09:30", "Buen Telefe"],
      ["09:30", "11:30", "A la Barbarossa"],
      ["11:30", "13:00", "Ariel en su Salsa"],
      ["13:00", "14:30", "El Noticiero de la Gente"],
      ["14:30", "17:00", "Cortá por Lozano"],
      ["17:00", "20:00", "Espacio Novelas Telefe"],
      ["20:00", "21:45", "Telefe Noticias"],
      ["21:45", "23:30", "Prime Time Telefe"],
      ["23:30", "24:00", "Staff de Noticias"]
    ],
    c5n: [
      ["00:00", "06:30", "Trasnoche C5N"],
      ["06:30", "10:00", "Mañanas Argentinas"],
      ["10:00", "13:00", "Nos Vemos"],
      ["13:00", "16:00", "De Una"],
      ["16:00", "18:00", "La Tarde x C5N"],
      ["18:00", "20:00", "El Diario"],
      ["20:00", "21:30", "Minuto Uno (M1)"],
      ["21:30", "23:30", "Duro de Domar"],
      ["23:30", "24:00", "La Voz de la Calle"]
    ],
    eltrece: [
      ["00:00", "07:00", "En Síntesis / Trasnoche"],
      ["07:00", "09:00", "Arriba Argentinos"],
      ["09:00", "10:30", "Mañanísima"],
      ["10:30", "13:00", "Puro Show / Espectáculos"],
      ["13:00", "14:30", "Mediodía Noticias"],
      ["14:30", "16:00", "Viviana en Vivo / Magazine"],
      ["16:00", "18:00", "Cuestión de Peso"],
      ["18:00", "20:00", "Ahora Caigo"],
      ["20:00", "21:30", "Telenoche"],
      ["21:30", "23:30", "Los 8 Escalones / Prime Time"],
      ["23:30", "24:00", "En Síntesis"]
    ],
    elnueve: [
      ["00:00", "07:00", "Trasnoche 9"],
      ["07:00", "10:00", "Telenueve al Amanecer"],
      ["10:00", "12:00", "Qué Mañana!"],
      ["12:00", "14:00", "Telenueve al Mediodía"],
      ["14:00", "16:00", "Todas las Tardes"],
      ["16:00", "17:30", "Los Profesionales de Siempre"],
      ["17:30", "19:00", "Escuela de Cocina"],
      ["19:00", "20:30", "Telenueve Central"],
      ["20:30", "22:00", "Bendita"],
      ["22:00", "23:00", "Bienvenidos a Ganar"],
      ["23:00", "24:00", "Telenueve al Cierre"]
    ],
    americatv: [
      ["00:00", "06:00", "Trasnoche América"],
      ["06:00", "10:00", "Buenos Días América (BDA)"],
      ["10:00", "12:30", "Desayuno Americano"],
      ["12:30", "15:00", "Intrusos"],
      ["15:00", "18:00", "DDM (El Diario de Mariana)"],
      ["18:00", "20:00", "América Noticias"],
      ["20:00", "22:00", "LAM"],
      ["22:00", "23:30", "Pasó en América / Noche"],
      ["23:30", "24:00", "Cierre América"]
    ],
    a24: [
      ["00:00", "06:00", "Madrugada A24"],
      ["06:00", "10:00", "A24 Primera Mañana"],
      ["10:00", "13:00", "Vivo el Día"],
      ["13:00", "15:00", "El Noticiero de A24"],
      ["15:00", "18:00", "Tarde a Tarde"],
      ["18:00", "21:00", "El Noticiero de la Tarde"],
      ["21:00", "23:00", "A24 Prime Time"],
      ["23:00", "24:00", "Último Momento A24"]
    ],
    tvpublica: [
      ["00:00", "06:00", "Trasnoche TV Pública"],
      ["06:00", "08:30", "TVP Noticias Mañana"],
      ["08:30", "12:00", "Mañanas Públicas"],
      ["12:00", "14:00", "TVP Noticias Mediodía"],
      ["14:00", "16:30", "Cultura y Federalismo"],
      ["16:30", "19:00", "Festival País / Deportes TVP"],
      ["19:00", "21:00", "TVP Noticias Central"],
      ["21:00", "23:00", "Documentales y Cine Argentino"],
      ["23:00", "24:00", "Resumen Federal"]
    ],
    lnmas: [
      ["00:00", "06:00", "LN+ Madrugada"],
      ["06:00", "10:00", "8 AM Noticias"],
      ["10:00", "13:00", "Buen Día Nación"],
      ["13:00", "15:00", "LN+ Mediodía"],
      ["15:00", "18:00", "Hora 17 / La Tarde LN+"],
      ["18:00", "20:00", "El Noticiero de LN+"],
      ["20:00", "22:00", "+Realidad"],
      ["22:00", "23:30", "+Nación"],
      ["23:30", "24:00", "LN+ Cierre"]
    ],
    cronica: [
      ["00:00", "06:00", "Crónica Madrugada"],
      ["06:00", "09:30", "Crónica Matinal"],
      ["09:30", "12:00", "Tiempo Real"],
      ["12:00", "14:00", "Crónica Mediodía"],
      ["14:00", "17:00", "La Tarde de Crónica"],
      ["17:00", "20:00", "Siempre Noticias"],
      ["20:00", "22:00", "Crónica Central"],
      ["22:00", "24:00", "Firme Junto al Pueblo"]
    ],
    canalrural: [
      ["00:00", "06:00", "Trasnoche de Campo"],
      ["06:00", "09:00", "Apertura de Mercados y Clima"],
      ["09:00", "13:00", "Actualidad Agropecuaria y Remates"],
      ["13:00", "15:00", "Noticiero Rural Mediodía"],
      ["15:00", "19:00", "Tecnología, Genética y Cosechas"],
      ["19:00", "21:00", "Cierre de Mercados Ganaderos"],
      ["21:00", "24:00", "Especiales del Campo Argentino"]
    ],
    canal26: [
      ["00:00", "06:00", "Canal 26 Trasnoche Internacional"],
      ["06:00", "10:00", "26 Mañana"],
      ["10:00", "13:00", "La Mañana de Canal 26"],
      ["13:00", "15:00", "26 Noticias Mediodía"],
      ["15:00", "18:00", "26 Tarde en Vivo"],
      ["18:00", "20:00", "El Diario de Canal 26"],
      ["20:00", "22:00", "26 Noticias Central"],
      ["22:00", "24:00", "26 Global / Resumen del Mundo"]
    ],
    fifaplus: [
      ["00:00", "06:00", "FIFA+ Archivo Histórico Mundial"],
      ["06:00", "09:00", "Partidos Legendarios de Copas del Mundo"],
      ["09:00", "12:00", "FIFA+ Documentales y Leyendas"],
      ["12:00", "15:00", "Finales Históricas del Mundial"],
      ["15:00", "18:00", "Los Mejores Goles FIFA"],
      ["18:00", "21:00", "FIFA+ Magazine Internacional"],
      ["21:00", "24:00", "Copa del Mundo: Edición de Oro"]
    ],
    quieromusica: [
      ["00:00", "06:00", "Trasnoche Musical QM"],
      ["06:00", "10:00", "Despertate con Música"],
      ["10:00", "14:00", "Ranking Quiero"],
      ["14:00", "18:00", "Tarde de Hits Argentinos"],
      ["18:00", "21:00", "Los Más Pedidos"],
      ["21:00", "24:00", "Especiales y Recitales QM"]
    ],
    inforio: [
      ["00:00", "24:00", "Estado de Ríos, Mareas y Clima en Tiempo Real"]
    ],
    natgeo: [
      ["00:00", "08:00", "NatGeo Madrugada: Ciencia y Exploración"],
      ["08:00", "14:00", "Alerta Aeropuerto / Seguridad Internacional"],
      ["14:00", "20:00", "Especiales National Geographic en Español"],
      ["20:00", "24:00", "Grandes Documentales NatGeo"]
    ],
    natgeo2: [
      ["00:00", "12:00", "Reino Salvaje: Fauna de África y América"],
      ["12:00", "24:00", "Noche de Pelea Animal / Depredadores"]
    ],
    natgeowild: [
      ["00:00", "12:00", "NatGeo Wild: Vida Salvaje en Alta Definición"],
      ["12:00", "24:00", "Predator Battles / Planeta Salvaje"]
    ],
    history: [
      ["00:00", "12:00", "Archivos Secretos e Historia Universal"],
      ["12:00", "24:00", "Los Casos Más Impactantes / Misterios de la Historia"]
    ],
    futbolvivo: [
      ["00:00", "12:00", "Fútbol 24hs: Resúmenes y Análisis Internacional"],
      ["12:00", "24:00", "ESPN Fans En Vivo: Cobertura, Debate y Reacciones"]
    ],
    formula1: [
      ["00:00", "12:00", "Maratón Fórmula 1: Grandes Premios y Evolución"],
      ["12:00", "24:00", "Fórmula 1 y Motorsport 24/7"]
    ],
    ewtn: [
      ["00:00", "08:00", "Adoración y Santo Rosario (EWTN)"],
      ["08:00", "12:00", "Santa Misa Diaria y Evangelio del Día"],
      ["12:00", "18:00", "EWTN Noticias, Formación Católica y Testimonios"],
      ["18:00", "24:00", "Santa Misa, Rosario y Programación Católica"]
    ],
    hitstendencia: [
      ["00:00", "12:00", "Top Pop Hits & Tendencias 2026"],
      ["12:00", "18:00", "Éxitos Latinos, Pop y Reggaeton En Vivo"],
      ["18:00", "24:00", "Hits Virales 24/7 Non-Stop"]
    ],
    discoverylat: [
      ["00:00", "12:00", "Discovery: Maratón Ciencia y Aventura"],
      ["12:00", "24:00", "Discovery Latinoamérica 24/7"]
    ],
    historyla: [
      ["00:00", "12:00", "History: Archivos Secretos y Civilizaciones"],
      ["12:00", "24:00", "History Latinoamérica: Grandes Misterios"]
    ],
    natgeola: [
      ["00:00", "12:00", "National Geographic: Exploración y Ciencia"],
      ["12:00", "24:00", "National Geographic Latinoamérica"]
    ],
    cartoonla: [
      ["00:00", "12:00", "Cartoon Network: Maratón Mañana"],
      ["12:00", "24:00", "Cartoon Network LA 24/7"]
    ],
    formula1_tv: [["00:00", "24:00", "Fórmula 1 Oficial: Resúmenes GP, Onboards y Clásicos"]],
    lpf: [["00:00", "24:00", "Liga Profesional Argentina: Resúmenes y Goles"]],
    libertadores: [["00:00", "24:00", "CONMEBOL Libertadores: Compactos y Finales"]],
    sudamericana: [["00:00", "24:00", "CONMEBOL Sudamericana: Resúmenes y Jugadas"]],
    copaargentina: [["00:00", "24:00", "Copa Argentina AXION: Partidos y Penales"]],
    afaseleccion: [["00:00", "24:00", "AFA Selección: Compactos y Entrenamientos"]],
    copaamerica: [["00:00", "24:00", "CONMEBOL Copa América: Goles e Históricos"]],
    conmebol: [["00:00", "24:00", "CONMEBOL: Eliminatorias y Juveniles"]],
    uefa: [["00:00", "24:00", "UEFA TV: Champions, Europa League y Euro"]],
    laliga: [["00:00", "24:00", "LALIGA: Resúmenes Oficiales de España"]],
    premierleague: [["00:00", "24:00", "Premier League: Resúmenes, Goles y Clásicos"]],
    seriea: [["00:00", "24:00", "Serie A: Resúmenes del Fútbol Italiano"]],
    bundesliga: [["00:00", "24:00", "Bundesliga: Resúmenes y Especiales"]],
    ligue1: [["00:00", "24:00", "Ligue 1 McDonald's: Resúmenes Oficiales"]],
    telemundodeportes: [["00:00", "24:00", "Telemundo Deportes: Premier, FIFA y Resúmenes"]],
    espnfans: [["00:00", "24:00", "ESPN Fans: Fútbol, Debate y Resúmenes"]]
  };

  // Fin de semana diferenciado para canales principales
  const SCHEDULES_WEEKEND = {
    tn: [
      ["00:00", "07:00", "TN Madrugada Fin de Semana"],
      ["07:00", "10:00", "TN Fin de Semana Mañana"],
      ["10:00", "14:00", "TN Fin de Semana"],
      ["14:00", "18:00", "TN Deportivo y Actualidad"],
      ["18:00", "21:00", "TN Fin de Semana Tarde"],
      ["21:00", "24:00", "Especiales TN"]
    ],
    telefe: [
      ["00:00", "09:00", "Trasnoche / Cine Telefe"],
      ["09:00", "12:00", "Los Simpson"],
      ["12:00", "16:30", "La Peña de Morfi / Cine"],
      ["16:30", "20:00", "Cine Telefe de la Tarde"],
      ["20:00", "22:00", "Escape Perfecto / Especiales"],
      ["22:00", "24:00", "Cine / Gala Especial Telefe"]
    ],
    eltrece: [
      ["00:00", "09:00", "Trasnoche El Trece"],
      ["09:00", "13:30", "Cine / Magazine Fin de Semana"],
      ["13:30", "16:00", "Almorzando con Juana / Cine"],
      ["16:00", "20:00", "Cine Shampoo"],
      ["20:00", "22:00", "La Noche de Mirtha / Cine"],
      ["22:00", "24:00", "Resto del Mundo / Cine"]
    ]
  };

  const EPG_CACHE_KEY = "andytv_xmltv_cache_v1";
  let xmltvData = null; // { generatedAt, channels: { [id]: [{ startMs, endMs, title, desc }] } }
  try {
    const cached = root.localStorage && root.localStorage.getItem(EPG_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.channels) xmltvData = parsed;
    }
  } catch (e) {}

  function hhmmToMinutes(str) {
    if (!str) return 0;
    const parts = String(str).split(":");
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  }

  function formatTime(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function resolveChannelKey(channelId) {
    if (!channelId) return "";
    if (channelId === "america") return "americatv";
    return channelId;
  }

  function setXmltvData(data) {
    if (data && data.channels && typeof data.channels === "object") {
      xmltvData = data;
    }
  }

  async function loadExternalEpg(urls) {
    const list = Array.isArray(urls) ? urls : [urls || "epg.json"];
    for (const u of list) {
      if (!u) continue;
      try {
        const res = await fetch(u, { cache: "no-store" });
        if (!res.ok) continue;
        const json = await res.json();
        if (json && json.channels && Object.keys(json.channels).length > 0) {
          xmltvData = json;
          try { if (root.localStorage) root.localStorage.setItem(EPG_CACHE_KEY, JSON.stringify(json)); } catch (e) {}
          return true;
        }
      } catch (e) {
        // continuar con siguiente URL o respaldo local
      }
    }
    return false;
  }

  function getFromXmltv(channelId, nowMs) {
    if (!xmltvData || !xmltvData.channels) return null;
    const key = resolveChannelKey(channelId);
    const progs = xmltvData.channels[key];
    if (!Array.isArray(progs) || progs.length === 0) return null;

    for (let i = 0; i < progs.length; i++) {
      const p = progs[i];
      if (nowMs >= p.startMs && nowMs < p.endMs) {
        const total = Math.max(1, p.endMs - p.startMs);
        const progress = Math.min(100, Math.max(0, Math.round(((nowMs - p.startMs) / total) * 100)));
        const nextP = progs[i + 1];
        return {
          source: "xmltv",
          now: {
            title: p.title,
            desc: p.desc || "",
            start: formatTime(p.startMs),
            end: formatTime(p.endMs),
            progress,
            durationSec: Math.round(total / 1000),
            elapsedSec: Math.max(0, Math.round((nowMs - p.startMs) / 1000))
          },
          next: nextP ? {
            title: nextP.title,
            start: formatTime(nextP.startMs),
            end: formatTime(nextP.endMs)
          } : { title: "Programación continua", start: "", end: "" }
        };
      }
    }
    return null;
  }

  function getStaticScheduleForDate(channelId, date) {
    const key = resolveChannelKey(channelId);
    const day = date.getDay();
    const isWeekend = day === 0 || day === 6;
    if (isWeekend && SCHEDULES_WEEKEND[key]) return SCHEDULES_WEEKEND[key];
    return SCHEDULES_WEEKDAY[key] || [
      ["00:00", "06:00", "Trasnoche en Vivo"],
      ["06:00", "12:00", "Programación de la Mañana"],
      ["12:00", "18:00", "Transmisión en Vivo de la Tarde"],
      ["18:00", "24:00", "Edición Central en Vivo"]
    ];
  }

  function getChannelEpg(channelId, customDate) {
    const now = customDate || new Date();
    const xmltvHit = getFromXmltv(channelId, now.getTime());
    if (xmltvHit) return xmltvHit;

    const list = getStaticScheduleForDate(channelId, now);
    const currentMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;

    for (let i = 0; i < list.length; i++) {
      const [startStr, endStr, title] = list[i];
      const startMin = hhmmToMinutes(startStr);
      const endMin = hhmmToMinutes(endStr);
      if (currentMin >= startMin && currentMin < endMin) {
        const dur = Math.max(1, endMin - startMin);
        const progress = Math.min(100, Math.max(0, Math.round(((currentMin - startMin) / dur) * 100)));
        const nextEntry = list[i + 1] || list[0];
        const cleanEnd = endStr === "24:00" ? "00:00" : endStr;
        const cleanNextEnd = nextEntry[1] === "24:00" ? "00:00" : nextEntry[1];
        return {
          source: "local",
          now: {
            title, desc: "", start: startStr, end: cleanEnd, progress,
            durationSec: Math.round(dur * 60),
            elapsedSec: Math.max(0, Math.round((currentMin - startMin) * 60))
          },
          next: { title: nextEntry[2], start: nextEntry[0], end: cleanNextEnd }
        };
      }
    }

    return {
      source: "fallback",
      now: { title: "Transmisión en Vivo", desc: "", start: "En vivo", end: "", progress: 50 },
      next: { title: "Programación Regular", start: "", end: "" }
    };
  }

  function getChannelDaySchedule(channelId, customDate) {
    const now = customDate || new Date();
    const nowMs = now.getTime();
    const key = resolveChannelKey(channelId);
    if (xmltvData && xmltvData.channels && Array.isArray(xmltvData.channels[key]) && xmltvData.channels[key].length > 0) {
      return xmltvData.channels[key]
        .filter(p => p.endMs >= nowMs - 30 * 60000 && p.startMs <= nowMs + 12 * 3600000)
        .slice(0, 8)
        .map(p => ({
          title: p.title,
          start: formatTime(p.startMs),
          end: formatTime(p.endMs),
          isCurrent: nowMs >= p.startMs && nowMs < p.endMs
        }));
    }

    const list = getStaticScheduleForDate(channelId, now);
    const currentMin = now.getHours() * 60 + now.getMinutes();
    return list.map(([startStr, endStr, title]) => {
      const s = hhmmToMinutes(startStr);
      const e = hhmmToMinutes(endStr);
      return {
        title,
        start: startStr,
        end: endStr === "24:00" ? "00:00" : endStr,
        isCurrent: currentMin >= s && currentMin < e
      };
    });
  }

  return {
    getChannelEpg,
    getChannelDaySchedule,
    loadExternalEpg,
    setXmltvData,
    _internals: { hhmmToMinutes, resolveChannelKey }
  };
});
