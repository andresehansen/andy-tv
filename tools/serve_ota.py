#!/usr/bin/env python3
"""
ANDY-TV — Servidor OTA WiFi local (sin pendrive!).
Uso:
    python tools/serve_ota.py

Expone web/ + ota-manifest.json + el último APK firmado en http://<IP_DE_TU_PC>:8765/
Solo poné esa URL una vez en Ajustes -> Servidor OTA en tu TV y apretá "Actualizar"!
"""
import http.server
import shutil
import socket
import socketserver
from pathlib import Path

from build_ota_manifest import main as build_manifest

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
PORT = 8765


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def main():
    # Copiar último APK release a web/ANDY-TV-release.apk si existe
    rel_apk = ROOT / "app" / "build" / "outputs" / "apk" / "release" / "app-release.apk"
    if rel_apk.exists():
        shutil.copyfile(rel_apk, WEB_DIR / "ANDY-TV-release.apk")

    build_manifest(apk_url="ANDY-TV-release.apk")
    ip = get_lan_ip()
    print("=" * 62)
    print(f"  ANDY-TV Servidor OTA WiFi activo en: http://{ip}:{PORT}/")
    print("  1) En tu TV: Ajustes -> Servidor OTA -> pegar esa URL")
    print("  2) Tocá 'Actualizar' en el menú principal (sin pendrive!)")
    print("  Ctrl+C para detener.")
    print("=" * 62)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(WEB_DIR), **kwargs)

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

    with socketserver.TCPServer(("0.0.0.0", PORT), Handler) as httpd:
        httpd.serve_forever()


if __name__ == "__main__":
    main()
