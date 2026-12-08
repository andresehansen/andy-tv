#!/usr/bin/env python3
"""
ANDY-TV — Genera web/ota-manifest.json para actualizaciones OTA (Web + APK) sin pendrive.
Lee versionCode y versionName desde app/build.gradle y lista todos los archivos de web/.
"""
import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
GRADLE = ROOT / "app" / "build.gradle"
OUT = WEB_DIR / "ota-manifest.json"


def read_gradle_version():
    text = GRADLE.read_text(encoding="utf-8")
    mc = re.search(r"versionCode\s+(\d+)", text)
    mn = re.search(r'versionName\s+"([^"]+)"', text)
    return (int(mc.group(1)) if mc else 305), (mn.group(1) if mn else "3.0.5")


def main(apk_url="ANDY-TV-release.apk"):
    code, name = read_gradle_version()
    files = []
    for p in sorted(WEB_DIR.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(WEB_DIR).as_posix()
        if rel in ("ota-manifest.json", "ANDY-TV-release.apk"):
            continue
        files.append(rel)

    manifest = {
        "webVersion": f"{name}-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M')}",
        "apkVersionCode": code,
        "apkVersionName": name,
        "apkUrl": apk_url,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "files": files,
    }
    OUT.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Generado {OUT} (APK v{name} / code {code}, {len(files)} archivos web)")


if __name__ == "__main__":
    main()
