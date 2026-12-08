# ANDY-TV (v3.0.0)

Reproductor personal de TV en vivo para **Android TV / Google TV**, compilado como aplicación independiente (`com.andytv.next`, nombre visible **ANDY-TV**) para convivir lado a lado sin sobrescribir ni alterar la versión anterior.

## Novedades principales
- **Rendimiento nativo**: `ExoPlayer` singleton reutilizable + `OkHttpDataSource` (pool HTTP/2 y headers dinámicos sin destruir codecs al cambiar de canal), Telefe en ExoPlayer nativo, carga diferida de `hls.min.js`, arranque *offline-first* sin cache-busting forzado y UI 10-Foot sin `backdrop-filter`.
- **Zapping veloz**: `setKeepContentOnPlayerReset(true)` (cero pantallazo negro entre canales HLS), buffer afinado (`600ms`), `HlsMediaSource` *chunkless preparation*, pre-warming de canales adyacentes (`CH+1`, `CH-1`, `Último`) + token Telefe pre-cacheado, `YT.Player` persistente (`loadVideoById`), teclado numérico inteligente y debounce de *channel surfing* a partir de la 3ra pulsación rápida de `CH+`/`CH-`.
- **Timeshift / DVR en vivo**:
  - Línea de tiempo interactiva debajo del OSD inferior de programación.
  - Botones `⏮` / `⏭` (`-15s` / `+15s`; mantener presionado acelera a `1m` y `5m`), `▶` / `❚❚` y `🔴` (volver al VIVO).
  - 3 niveles combinados: DVR de YouTube (horas) + ventana HLS del servidor + back-buffer RAM (3 min) + proxy ring-buffer local en disco (`LocalTimeshiftProxy`, hasta 45 min).
  - Aviso claro en pantalla cuando se alcanza el tope de retroceso permitido por la señal.
- **Blindaje de fuentes en 4 capas**: `tools/check_sources.py` (deep-probe + resolvedor YouTube Live), sondeo nativo desde Android con headers (`NativeProbeService`), Watchdog + Circuit Breaker con cooldown de 30 min, e indicador discreto de estado por canal.
- **Extras**: Guía TV horaria completa + pipeline XMLTV (`tools/fetch_epg.py`), Mini-Guía lateral con vista previa sin cortar, nivelador de volumen (`LoudnessEnhancer`), `MediaSession`, límite de calidad ABR, Sleep Timer y carga de listas M3U por QR desde el celular (`worker/index.js`).

## Pruebas y compilación
```bash
node --test tests/andy-tv.test.js
gradle assembleRelease
```
