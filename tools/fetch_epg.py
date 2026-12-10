#!/usr/bin/env python3
"""
ANDY-TV — Generador diario de EPG real de TV Argentina y Latam.
Combina:
  1. mi.tv/ar (grilla oficial de hoy para Telefe, El Nueve, El Trece, C5N)
  2. epgshare01 AR1 + UY1 XMLTV (TN, América TV, A24, TV Pública, LN+, Crónica,
     Canal Rural, Canal 26, Quiero Música, Discovery LA, History LA, NatGeo, Cartoon Network, EWTN)
Produce web/epg.json con la programación real de las próximas ~30 horas.
"""
import gzip
import html as html_lib
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "web" / "epg.json"
ART_TZ = timezone(timedelta(hours=-3))
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"}

# 1. Canales de aire argentinos desde mi.tv/ar (horarios exactos de Argentina)
MITV_SLUGS = {
    "telefe": "telefe",
    "elnueve": "canal-9",
    "eltrece": "el-trece",
    "c5n": "c5n",
}

# 2. Fuentes XMLTV públicas en el mismo huso horario (UTC-3)
XMLTV_SOURCES = [
    "https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz",
    "https://epgshare01.online/epgshare01/epg_ripper_UY1.xml.gz",
]

# Patrones ordenados por prioridad para mapear IDs de XMLTV -> IDs internos de ANDY-TV
CHANNEL_PATTERNS = {
    "tn": [r"^tn\.hd\.uy$", r"todo\.noticias", r"^tn\.\.uy$", r"todo\s*noticias"],
    "telefe": [r"telefe\.ar", r"telefe\.internacional\.hd", r"^telefe$"],
    "c5n": [r"\[c5narg\]", r"^c5n\.\.uy$", r"\bc5n\b"],
    "eltrece": [r"canal\.13\.de\.argentina", r"el\.trece\.inter", r"eltrece"],
    "elnueve": [r"el\.nueve", r"canal\.9\.ar", r"\belnueve\b"],
    "americatv": [r"canal\.america\.tv\.\(argentina\)", r"^america\.tv\.uy$", r"^america\.2\."],
    "a24": [r"^a24\.hd\.uy$", r"^a24\.\.uy$", r"\ba24\b"],
    "tvpublica": [r"^tv\.publica\.uy$", r"^canal\.7\.hd\.uy$", r"tv\s*p[uú]blica"],
    "lnmas": [r"^la\.nacion\.hd\.uy$", r"\[nacpsd\]", r"^ln\+\."],
    "cronica": [r"^cronica\.tv\.\.uy$", r"\[cron\]\.cronica", r"^cronica\.uy$"],
    "canalrural": [r"^canal\.rural\.uy$", r"\[rural\]", r"\[cru\]"],
    "canal26": [r"^26\.tv\.hd\.\.uy$", r"\[can26sd\]", r"^26\.tv\.uy$"],
    "quieromusica": [r"\[qmmihd\]", r"^quiero\.hd\.uy$", r"^quiero\.\.uy$"],
    "discoverylat": [r"\[discch\]\.discovery\.channel", r"^discovery\.hd\.uy$", r"^discovery\.\.uy$"],
    "historyla": [r"\[hcli\]\.history\.uy$", r"^history\.hd\.uy$", r"^history\.\.uy$"],
    "natgeola": [r"\[ngcarg\]", r"\[ngcla\]", r"^natgeo\.hd\.uy$", r"^nat\.geo\.hd\.uy$"],
    "natgeo": [r"\[ngcarg\]", r"\[ngcla\]", r"^natgeo\.hd\.uy$"],
    "cartoonla": [r"canal\.cartoon\.network\.\(argentina\)", r"\[toonarg\]", r"^cartoon\.network\.hd\.uy$"],
    "ewtn": [r"canal\.ewtn\.en\.espa", r"\[ewtnl\]", r"^ewtn\.uy$"],
}


def parse_xmltv_time(raw: str) -> int:
    m = re.match(r"(\d{14})\s*([+-]\d{4})?", (raw or "").strip())
    if not m:
        return 0
    dt = datetime.strptime(m.group(1), "%Y%m%d%H%M%S")
    tz_str = m.group(2) or "+0000"
    sign = 1 if tz_str[0] == "+" else -1
    tz = timezone(timedelta(hours=sign * int(tz_str[1:3]), minutes=sign * int(tz_str[3:5])))
    return int(dt.replace(tzinfo=tz).timestamp() * 1000)


def fetch_mitv_channel(slug: str):
    """Descarga la programación real de hoy desde mi.tv/ar/async/channel/<slug>/-180."""
    url = f"https://mi.tv/ar/async/channel/{slug}/-180"
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=12) as r:
        body = r.read().decode("utf-8", "ignore")

    pairs = re.findall(
        r'<span class="time">(\d{1,2}:\d{2})</span>[\s\S]*?<h2>([\s\S]*?)</h2>',
        body,
    )
    if not pairs:
        return []

    today_art = datetime.now(ART_TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    entries = []
    prev_min = -1
    day_offset = 0

    for time_str, raw_title in pairs:
        h, m = map(int, time_str.split(":"))
        cur_min = h * 60 + m
        if prev_min >= 0 and cur_min < prev_min - 60:
            day_offset += 1
        prev_min = cur_min
        title = re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", "", raw_title))).strip()
        if not title:
            continue
        start_dt = today_art + timedelta(days=day_offset, hours=h, minutes=m)
        entries.append({"startMs": int(start_dt.timestamp() * 1000), "title": title, "desc": ""})

    result = []
    for i, item in enumerate(entries):
        if i + 1 < len(entries):
            end_ms = entries[i + 1]["startMs"]
        else:
            end_ms = item["startMs"] + 60 * 60 * 1000
        if end_ms > item["startMs"]:
            result.append({
                "startMs": item["startMs"],
                "endMs": end_ms,
                "title": item["title"],
                "desc": item["desc"],
            })
    return result


def load_xmltv_channels(url: str, min_ms: int, max_ms: int):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
    xml_bytes = gzip.decompress(raw) if url.endswith(".gz") else raw
    root = ET.fromstring(xml_bytes)

    all_channels = [
        (c.attrib.get("id", ""), (c.findtext("display-name") or "").strip())
        for c in root.findall("channel")
    ]

    # Contar programas válidos por channel-id primero para elegir el feed con programación real
    progs_by_xml = {}
    for prog in root.findall("programme"):
        cid = prog.attrib.get("channel", "")
        start_ms = parse_xmltv_time(prog.attrib.get("start", ""))
        end_ms = parse_xmltv_time(prog.attrib.get("stop", ""))
        if end_ms < min_ms or start_ms > max_ms or end_ms <= start_ms:
            continue
        title = (prog.findtext("title") or "").strip()
        if not title:
            continue
        desc = (prog.findtext("desc") or "").strip()[:160]
        progs_by_xml.setdefault(cid, []).append({
            "startMs": start_ms,
            "endMs": end_ms,
            "title": title,
            "desc": desc,
        })

    # Mapear cada internal_id al mejor xml_id que efectivamente tenga programas
    progs_by_internal = {}
    for internal_id, patterns in CHANNEL_PATTERNS.items():
        chosen_cid = None
        best_count = 0
        for pat in patterns:
            for cid, dn in all_channels:
                cnt = len(progs_by_xml.get(cid, []))
                if cnt == 0:
                    continue
                if re.search(pat, cid, re.IGNORECASE) or re.search(pat, dn, re.IGNORECASE):
                    if cnt > best_count:
                        chosen_cid = cid
                        best_count = cnt
            if chosen_cid:
                break
        if chosen_cid:
            items = list(progs_by_xml[chosen_cid])
            items.sort(key=lambda x: x["startMs"])
            progs_by_internal[internal_id] = items

    return progs_by_internal


def main():
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    min_ms = now_ms - 6 * 3600 * 1000
    max_ms = now_ms + 30 * 3600 * 1000

    out_channels = {}

    # 1. Priorizar mi.tv Argentina para canales de aire principales (horarios locales exactos)
    for internal_id, slug in MITV_SLUGS.items():
        try:
            progs = fetch_mitv_channel(slug)
            if len(progs) >= 4:
                out_channels[internal_id] = progs
        except Exception as e:
            print(f"Aviso mi.tv {slug}: {e}", file=sys.stderr)

    # 2. Completar todos los demás canales desde XMLTV AR1 + UY1
    for url in XMLTV_SOURCES:
        try:
            found = load_xmltv_channels(url, min_ms, max_ms)
            for internal_id, progs in found.items():
                if internal_id not in out_channels and len(progs) >= 2:
                    out_channels[internal_id] = progs
        except Exception as e:
            print(f"Aviso XMLTV {url}: {e}", file=sys.stderr)

    if not out_channels:
        print("No se pudo descargar ninguna fuente EPG; se conserva respaldo local.")
        return

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "channels": out_channels,
    }
    OUT_FILE.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"EPG generado: {len(out_channels)} canales en {OUT_FILE}")
    for k in sorted(out_channels.keys()):
        print(f"  - {k}: {len(out_channels[k])} programas")


if __name__ == "__main__":
    main()
