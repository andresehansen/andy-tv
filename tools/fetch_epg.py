#!/usr/bin/env python3
"""
ANDY-TV — Generador diario de EPG real desde XMLTV público de Argentina.
Produce web/epg.json con la programación de las próximas 24 horas para cada canal.
Si la descarga falla, conserva el archivo previo o la app usa web/js/epg.js como respaldo.
"""
import gzip
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "web" / "epg.json"

XMLTV_SOURCES = [
    "https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz",
]

# Mapeo flexible de channel-id XMLTV -> id interno de ANDY-TV
CHANNEL_PATTERNS = {
    "tn": [r"todo\s*noticias", r"^tn\.", r"tn\.ar"],
    "telefe": [r"telefe\.ar", r"telefe\s*hd", r"^telefe$"],
    "c5n": [r"c5n"],
    "eltrece": [r"el\s*trece", r"eltrece", r"canal\s*13"],
    "elnueve": [r"el\s*nueve", r"elnueve", r"canal\s*9"],
    "americatv": [r"am[eé]rica\s*tv", r"americatv\.ar", r"^america\.ar"],
    "a24": [r"^a24", r"america\s*24"],
    "tvpublica": [r"tv\s*p[uú]blica", r"television\s*publica", r"canal\s*7"],
    "lnmas": [r"ln\+", r"la\s*naci[oó]n"],
    "cronica": [r"cr[oó]nica"],
    "canalrural": [r"canal\s*rural"],
    "canal26": [r"canal\s*26"],
    "quieromusica": [r"quiero\s*m[uú]sica"],
}


def parse_xmltv_time(raw: str) -> int:
    # Formato: YYYYMMDDHHMMSS +HHMM
    m = re.match(r"(\d{14})\s*([+-]\d{4})?", (raw or "").strip())
    if not m:
        return 0
    dt = datetime.strptime(m.group(1), "%Y%m%d%H%M%S")
    tz_str = m.group(2) or "+0000"
    sign = 1 if tz_str[0] == "+" else -1
    tz = timezone(timedelta(hours=sign * int(tz_str[1:3]), minutes=sign * int(tz_str[3:5])))
    return int(dt.replace(tzinfo=tz).timestamp() * 1000)


def match_channel(xml_id: str, display_name: str):
    hay = f"{xml_id} {display_name}".lower()
    for internal_id, pats in CHANNEL_PATTERNS.items():
        if any(re.search(p, hay, re.IGNORECASE) for p in pats):
            return internal_id
    return None


def main():
    raw_xml = None
    for url in XMLTV_SOURCES:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ANDY-TV-EPG/3.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
                raw_xml = gzip.decompress(data) if url.endswith(".gz") else data
                break
        except Exception as e:
            print(f"Aviso: fallo {url}: {e}", file=sys.stderr)

    if not raw_xml:
        print("No se pudo descargar XMLTV; se conserva respaldo local.")
        return

    root = ET.fromstring(raw_xml)
    xml_to_internal = {}
    for ch in root.findall("channel"):
        cid = ch.attrib.get("id", "")
        dn = (ch.findtext("display-name") or "").strip()
        mapped = match_channel(cid, dn)
        if mapped and mapped not in xml_to_internal.values():
            xml_to_internal[cid] = mapped

    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    min_ms = now_ms - 2 * 3600 * 1000
    max_ms = now_ms + 30 * 3600 * 1000

    out_channels = {}
    for prog in root.findall("programme"):
        cid = prog.attrib.get("channel", "")
        internal = xml_to_internal.get(cid)
        if not internal:
            continue
        start_ms = parse_xmltv_time(prog.attrib.get("start", ""))
        end_ms = parse_xmltv_time(prog.attrib.get("stop", ""))
        if end_ms < min_ms or start_ms > max_ms or end_ms <= start_ms:
            continue
        title = (prog.findtext("title") or "").strip()
        desc = (prog.findtext("desc") or "").strip()[:160]
        if not title:
            continue
        out_channels.setdefault(internal, []).append({
            "startMs": start_ms,
            "endMs": end_ms,
            "title": title,
            "desc": desc,
        })

    for cid in out_channels:
        out_channels[cid].sort(key=lambda x: x["startMs"])

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "channels": out_channels,
    }
    OUT_FILE.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"EPG generado: {len(out_channels)} canales en {OUT_FILE}")


if __name__ == "__main__":
    main()
