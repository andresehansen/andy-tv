#!/usr/bin/env python3
"""
ANDY-TV — Capa 1 de Blindaje (Deep-probe HLS + Resolvedor YouTube Live)
Verifica cada canal en web/channels.json y genera web/health.json con:
  - Estado real de fuentes HLS (master -> sub-playlist -> HEAD último segmento)
  - Detección de YouTube videoId EN VIVO actual (verificando "isLive":true)
"""
import json
import re
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHANNELS_FILE = ROOT / "web" / "channels.json"
OUT_FILE = ROOT / "web" / "health.json"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def http_get(url, headers=None, timeout=10, method="GET"):
    hdrs = {"User-Agent": UA}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = "" if method == "HEAD" else r.read().decode("utf-8", "replace")
        return r.status, r.geturl(), body


def deep_probe_hls(url, headers=None):
    try:
        status, final_url, text = http_get(url, headers=headers, timeout=8)
        if status >= 400 or "#EXTM3U" not in text:
            return False, f"http-{status}"
        lines = [l.strip() for l in text.splitlines() if l.strip() and not l.startswith("#")]
        if not lines:
            return False, "empty"
        child = urllib.parse.urljoin(final_url, lines[0])
        if "#EXT-X-STREAM-INF" in text:
            c_status, c_final, c_text = http_get(child, headers=headers, timeout=8)
            if c_status >= 400 or "#EXTINF" not in c_text:
                return False, f"child-{c_status}"
            segs = [l.strip() for l in c_text.splitlines() if l.strip() and not l.startswith("#")]
            if segs:
                seg_url = urllib.parse.urljoin(c_final, segs[-1])
                s_status, _, _ = http_get(seg_url, headers=headers, timeout=6, method="HEAD")
                if s_status >= 400 and s_status != 405:
                    return False, f"seg-{s_status}"
        return True, "ok"
    except Exception as e:
        return False, type(e).__name__


def resolve_yt_live(page_url):
    if not page_url:
        return False, None
    try:
        status, _, html = http_get(page_url, timeout=10)
        if status >= 400:
            return False, None
        is_live = bool(re.search(r'"isLive"\s*:\s*true|"isLiveNow"\s*:\s*true', html, re.I))
        m = re.search(r'<link rel="canonical" href="https://www\.youtube\.com/watch\?v=([a-zA-Z0-9_-]{11})"', html)
        return is_live, (m.group(1) if m else None)
    except Exception:
        return False, None


def main():
    channels = json.loads(CHANNELS_FILE.read_text(encoding="utf-8"))
    result = {"generatedAt": datetime.now(timezone.utc).isoformat(), "channels": {}}

    for ch in channels:
        alive_any = False
        first_alive = False
        live_yt = None
        for idx, src in enumerate(ch.get("sources", [])):
            t = src.get("type")
            ok = False
            if t == "hls" and src.get("url"):
                ok, _ = deep_probe_hls(src["url"], src.get("headers"))
            elif t == "youtube-live" and src.get("ytLivePageUrl"):
                ok, vid = resolve_yt_live(src["ytLivePageUrl"])
                if ok and vid:
                    live_yt = vid
            elif t == "telefe-token":
                ok = True
            if ok:
                alive_any = True
                if idx == 0:
                    first_alive = True

        status = "alive" if first_alive else ("backup" if alive_any else "unknown")
        entry = {"status": status}
        if live_yt:
            entry["liveYtVideoId"] = live_yt
        result["channels"][ch["id"]] = entry
        print(f"{ch['number']:2d} {ch['name']:18s} -> {status} {f'(YT:{live_yt})' if live_yt else ''}")

    OUT_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Health guardado en {OUT_FILE}")


if __name__ == "__main__":
    main()
