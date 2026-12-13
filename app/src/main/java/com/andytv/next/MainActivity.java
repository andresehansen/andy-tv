package com.andytv.next;

import android.annotation.SuppressLint;
import android.app.PictureInPictureParams;
import android.graphics.Color;
import android.media.audiofx.LoudnessEnhancer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Log;
import android.util.Rational;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.session.MediaSession;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.ConnectionPool;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

@OptIn(markerClass = UnstableApi.class)
public class MainActivity extends AppCompatActivity {

    private static final String TAG = "ANDY-TV";
    private static final long FIRST_FRAME_WATCHDOG_MS = 6500L;
    private static final long BUFFERING_WATCHDOG_MS = 10000L;
    private static final long STATE_POLL_ACTIVE_MS = 1000L;
    private static final long STATE_POLL_IDLE_MS = 2500L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private FrameLayout rootLayout;
    private PlayerView exoPlayerView;
    private WebView webView;

    // Singleton ExoPlayer + OkHttp + MediaSession + Timeshift + Probe + Updater
    private DynamicHeaderInterceptor headerInterceptor;
    private OkHttpClient sharedHttpClient;
    private OkHttpClient cleanHttpClient;
    private final ConcurrentHashMap<String, byte[]> patchedYtCssCache = new ConcurrentHashMap<>();
    private volatile String cachedYtJsUrl = null;
    private volatile byte[] cachedYtJsBytes = null;
    private static final String YT_HD_LIVE_HELPER_JS = "\n;/* ANDY-TV Native YouTube HD & Live-Head Enforcer */\n"
            + "(function(){if(window.__andyYtHelperInstalled)return;window.__andyYtHelperInstalled=true;"
            + "var targetMaxHeight=0,lastVid='',snapDeadline=0,bufSince=0,softCap720=false;"
            + "function persistQ(m){try{var q=m===480?480:(m===720?720:1080),p=m===480?480:720,n=Date.now();"
            + "localStorage.setItem('yt-player-quality',JSON.stringify({data:JSON.stringify({quality:q,previousQuality:p}),expiration:n+31104000000,creation:n}));}catch(e){}}"
            + "function qRank(q){switch(String(q||'').toLowerCase()){"
            + "case 'highres':case 'hd2160':return 2160;case 'hd1440':return 1440;case 'hd1080':return 1080;"
            + "case 'hd720':return 720;case 'large':return 480;case 'medium':return 360;case 'small':return 240;case 'tiny':return 144;default:return 0;}}"
            + "function pickLockQ(av){"
            + "if(targetMaxHeight===480)return av.indexOf('large')!==-1?'large':av[0];"
            + "if(targetMaxHeight===720||softCap720){if(av.indexOf('hd720')!==-1)return 'hd720';if(av.indexOf('large')!==-1)return 'large';return av[0];}"
            + "if(av.indexOf('hd1080')!==-1)return 'hd1080';if(av.indexOf('hd720')!==-1)return 'hd720';if(av.indexOf('large')!==-1)return 'large';return av[0];}"
            + "function enforceHd(mp,force){if(!mp||typeof mp.setPlaybackQualityRange!=='function')return;try{"
            + "var av=typeof mp.getAvailableQualityLevels==='function'?(mp.getAvailableQualityLevels()||[]):[];if(!av.length)return;"
            + "var cur=typeof mp.getPlaybackQuality==='function'?mp.getPlaybackQuality():'',ch=qRank(cur);"
            + "var q=pickLockQ(av),qh=qRank(q);"
            + "if(q&&(force||ch===0||ch<qh||(targetMaxHeight>0&&ch>targetMaxHeight))){mp.setPlaybackQualityRange(q,q);}"
            + "}catch(e){}}"
            + "function snapLive(mp,force){if(!mp)return;try{"
            + "var vd=typeof mp.getVideoData==='function'?mp.getVideoData():null;if(!vd||!vd.isLive)return;"
            + "var hasHeadFn=typeof mp.isAtLiveHead==='function';"
            + "var atHead=hasHeadFn?mp.isAtLiveHead():true;"
            + "if(force||!atHead){if(typeof mp.seekToLiveHead==='function')mp.seekToLiveHead();}"
            + "}catch(e){}}"
            + "persistQ(0);"
            + "window.addEventListener('message',function(ev){try{var d=ev&&ev.data;"
            + "if(typeof d==='string'&&d.indexOf('ANDY_YT_CMD')!==-1)d=JSON.parse(d);"
            + "if(!d||d.type!=='ANDY_YT_CMD')return;var mp=document.getElementById('movie_player');"
            + "if(typeof d.maxHeight==='number'){targetMaxHeight=d.maxHeight;softCap720=false;persistQ(targetMaxHeight);enforceHd(mp,true);}"
            + "if(d.snapLive){snapLive(mp,true);}}catch(e){}});"
            + "setInterval(function(){var mp=document.getElementById('movie_player');if(!mp)return;try{"
            + "var st=typeof mp.getPlayerState==='function'?mp.getPlayerState():-1;"
            + "var vd=typeof mp.getVideoData==='function'?mp.getVideoData():null;"
            + "var vid=(vd&&vd.video_id)?String(vd.video_id):'';"
            + "if(vid&&vid!==lastVid){lastVid=vid;softCap720=false;bufSince=0;snapDeadline=Date.now()+9000;enforceHd(mp,true);}"
            + "if(st===3){if(!bufSince)bufSince=Date.now();else if(!softCap720&&targetMaxHeight===0&&(Date.now()-bufSince)>7500){softCap720=true;enforceHd(mp,true);}}else{bufSince=0;}"
            + "if(st===1){enforceHd(mp,false);if(Date.now()<snapDeadline){snapLive(mp,false);}}"
            + "}catch(e){}},2500);})();\n";
    private static final String YT_CLEAN_TV_CSS = "\n/* ANDY-TV Clean TV Kiosk CSS */\n"
            + ".ytp-chrome-top,.ytp-gradient-top,.ytp-gradient-bottom,"
            + ".ytp-pause-overlay,.ytp-pause-overlay-container,.ytp-scroll-min,"
            + ".ytp-suggestion-set,.ytp-show-cards-title,.ytp-share-button,"
            + ".ytp-watch-later-button,.ytp-copylink-button,.ytp-watermark,"
            + ".ytp-youtube-button,.ytp-impression-link,.ytp-ce-element,"
            + ".ytp-endscreen-content,.ytp-videowall-still,.ytp-cards-teaser,"
            + ".ytp-cards-button,.ytp-bezel,.ytp-bezel-text-wrapper,"
            + ".ytp-large-play-button,.ytp-cued-thumbnail-overlay,.ytp-chrome-bottom,"
            + ".ytp-title,.ytp-title-channel,.ytp-mobile-controls,"
            + ".player-controls-content,.player-controls-top,.player-controls-middle,"
            + ".player-controls-bottom,.player-controls-background,.ytm-autonav-bar,"
            + ".ytp-spinner,.ytp-scrim,.ytp-paid-content-overlay,.ytp-contextmenu,"
            + ".ytp-pause-overlay-backdrop,.ytp-miniplayer-scrim,.ytp-ce-covering-shadow-top,"
            + ".ytp-gated-actions-overlay-background-overlay,.ytp-ad-player-overlay-top-bar-gradients{"
            + "display:none!important;opacity:0!important;visibility:hidden!important;pointer-events:none!important;}\n"
            + "video.html5-main-video{opacity:1!important;}\n";
    private OkHttpDataSource.Factory okHttpDataSourceFactory;
    private HlsMediaSource.Factory hlsMediaSourceFactory;
    private DefaultMediaSourceFactory defaultMediaSourceFactory;
    private DefaultTrackSelector trackSelector;
    private ExoPlayer exoPlayer;
    private MediaSession mediaSession;
    private LocalTimeshiftProxy timeshiftProxy;
    private NativeProbeService probeService;
    private ApkUpdater apkUpdater;
    private WebOtaManager otaManager;
    private LocalCompanionServer companionServer;
    private LoudnessEnhancer loudnessEnhancer;
    private int targetLoudnessGainMb = 0;

    // Estado del stream activo (para fallback sin proxy y Watchdog)
    private String currentUpstreamUrl = null;
    private Map<String, String> currentHeadersMap = new HashMap<>();
    private boolean currentPlayingViaProxy = false;
    private boolean firstFrameRendered = false;
    private boolean hitMinSeekLimit = false;
    private volatile boolean userPausedExo = false;
    private long lastBackPressTime = 0;

    // Snapshots thread-safe para llamadas síncronas desde WebView JS thread
    private volatile String cachedPlaybackStateJson = "{}";
    private volatile String cachedStreamInfoJson = "{}";

    private final Runnable firstFrameWatchdog = () -> {
        if (exoPlayer != null && exoPlayerView != null && exoPlayerView.getVisibility() == View.VISIBLE && !firstFrameRendered) {
            Log.w(TAG, "Watchdog: primer frame no recibido a tiempo para " + currentUpstreamUrl);
            if (currentPlayingViaProxy && currentUpstreamUrl != null) {
                Log.w(TAG, "Reintentando directo sin proxy Timeshift local...");
                playDirectWithoutProxy();
            } else {
                notifyJsNativeError("TIMEOUT", "Tiempo de espera agotado al conectar la señal");
            }
        }
    };

    private final Runnable bufferingWatchdog = () -> {
        if (exoPlayer != null && exoPlayer.getPlaybackState() == Player.STATE_BUFFERING && exoPlayer.getPlayWhenReady()) {
            Log.w(TAG, "Watchdog: buffering prolongado en " + currentUpstreamUrl);
            notifyJsNativeError("BUFFER_TIMEOUT", "La señal se congeló al cargar");
        }
    };

    private final Runnable stateSnapshotUpdater = new Runnable() {
        @Override
        public void run() {
            boolean exoVisible = exoPlayerView != null && exoPlayerView.getVisibility() == View.VISIBLE;
            if (exoVisible) {
                refreshCachedSnapshots();
                mainHandler.postDelayed(this, STATE_POLL_ACTIVE_MS);
            } else {
                mainHandler.postDelayed(this, STATE_POLL_IDLE_MS);
            }
        }
    };

    private void cleanupLegacyCachesAsync() {
        new Thread(() -> {
            try {
                deleteDirQuietly(new File(getCacheDir(), "timeshift"));
                deleteDirQuietly(new File(getCacheDir(), "updates"));
            } catch (Throwable ignored) {}
        }, "andy-cache-clean").start();
    }

    private static void deleteDirQuietly(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File c : kids) deleteDirQuietly(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            Log.e(TAG, "FATAL CRASH DETECTED", throwable);
            runOnUiThread(() -> showErrorScreen("Error Inesperado en ANDY-TV", throwable));
        });

        try {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

            rootLayout = new FrameLayout(this);
            rootLayout.setBackgroundColor(Color.parseColor("#070B14"));

            // PlayerView nativo debajo del WebView; conserva el último frame en cambios de canal
            exoPlayerView = new PlayerView(this);
            exoPlayerView.setLayoutParams(new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    Gravity.CENTER
            ));
            exoPlayerView.setUseController(false);
            exoPlayerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
            exoPlayerView.setKeepContentOnPlayerReset(true);
            exoPlayerView.setShutterBackgroundColor(Color.TRANSPARENT);
            exoPlayerView.setVisibility(View.GONE);

            initNetworkingAndSingletonPlayer();

            // WebView principal (UI 10-Foot + YouTube IFrame API + OSD + DVR Bar)
            webView = new WebView(this);
            webView.setLayoutParams(new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
            ));
            webView.setBackgroundColor(Color.parseColor("#070B14"));

            rootLayout.addView(exoPlayerView);
            rootLayout.addView(webView);
            setContentView(rootLayout);

            safeHideSystemUI();
            configureWebView();

            // Arranque Offline-First 100% aislado (sin tocar el Worker OTA de la app anterior)
            cleanupLegacyCachesAsync();
            webView.loadUrl(BuildConfig.LOCAL_ENTRY_URL);
            mainHandler.postDelayed(stateSnapshotUpdater, STATE_POLL_IDLE_MS);

        } catch (Throwable t) {
            Log.e(TAG, "Excepción durante onCreate", t);
            showErrorScreen("No se pudo iniciar ANDY-TV", t);
        }
    }

    private void initNetworkingAndSingletonPlayer() {
        headerInterceptor = new DynamicHeaderInterceptor();
        sharedHttpClient = new OkHttpClient.Builder()
                .connectionPool(new ConnectionPool(10, 5, TimeUnit.MINUTES))
                .connectTimeout(7, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .addInterceptor(headerInterceptor)
                .build();

        // Cliente limpio para el proxy local, sondas y CSS limpio de YouTube (sin interceptor de headers globales)
        cleanHttpClient = new OkHttpClient.Builder()
                .connectionPool(new ConnectionPool(10, 5, TimeUnit.MINUTES))
                .connectTimeout(7, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .build();

        // Sin proxy DVR en disco para HLS (Telefe/América/A24 usan Google DAI con segmentos de 10-13s y discontinuidades)
        timeshiftProxy = null;

        probeService = new NativeProbeService(cleanHttpClient);
        apkUpdater = new ApkUpdater(this, cleanHttpClient);
        otaManager = new WebOtaManager(this, cleanHttpClient, apkUpdater);
        companionServer = new LocalCompanionServer(payload -> mainHandler.post(() -> {
            if (payload != null) {
                evalJs("if(window.onCompanionPayload) window.onCompanionPayload(" + payload.toString() + ");");
            }
        }));

        okHttpDataSourceFactory = new OkHttpDataSource.Factory(sharedHttpClient);
        hlsMediaSourceFactory = new HlsMediaSource.Factory(okHttpDataSourceFactory)
                .setAllowChunklessPreparation(true);
        defaultMediaSourceFactory = new DefaultMediaSourceFactory(this)
                .setDataSourceFactory(okHttpDataSourceFactory);

        // ABR estable (evita saltos constantes 720p<->1080p que causan microcortes en Telefe/HLS)
        AdaptiveTrackSelection.Factory adaptiveFactory = new AdaptiveTrackSelection.Factory(
                6_000,  // minDurationForQualityIncreaseMs
                18_000, // maxDurationForQualityDecreaseMs
                15_000, // minDurationToRetainAfterDiscardMs
                0.68f   // bandwidthFraction (margen seguro para Wi-Fi TV)
        );
        trackSelector = new DefaultTrackSelector(this, adaptiveFactory);
        trackSelector.setParameters(trackSelector.buildUponParameters()
                .setExceedRendererCapabilitiesIfNecessary(false)
                .build());

        // Buffer estable para HLS directo (sin back-buffer en disco ni conflictos con Google DAI)
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                        18_000, // minBufferMs (colchón firme ante picos de CDN/Wi-Fi)
                        45_000, // maxBufferMs
                        1_500,  // bufferForPlaybackMs (arranque ágil sin quedarse seco)
                        3_500   // bufferForPlaybackAfterRebufferMs (evita microcortes repetidos)
                )
                .build();

        AudioAttributes audioAttributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build();

        // handleAudioFocus = false: evita que Chromium WebView (YouTube) y ExoPlayer compitan por
        // AudioFocus dentro de la misma app y auto-pausen el canal al zappear de YouTube -> HLS.
        exoPlayer = new ExoPlayer.Builder(this)
                .setTrackSelector(trackSelector)
                .setMediaSourceFactory(defaultMediaSourceFactory)
                .setLoadControl(loadControl)
                .setAudioAttributes(audioAttributes, false)
                .setHandleAudioBecomingNoisy(true)
                .build();

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onRenderedFirstFrame() {
                firstFrameRendered = true;
                mainHandler.removeCallbacks(firstFrameWatchdog);
                mainHandler.removeCallbacks(bufferingWatchdog);
                refreshCachedSnapshots();
                evalJs("if(window.onNativeVideoPlaying) window.onNativeVideoPlaying(" + cachedStreamInfoJson + ");");
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_READY) {
                    mainHandler.removeCallbacks(bufferingWatchdog);
                    if (!userPausedExo && exoPlayer != null && exoPlayerView != null
                            && exoPlayerView.getVisibility() == View.VISIBLE && !exoPlayer.getPlayWhenReady()) {
                        exoPlayer.setPlayWhenReady(true);
                    }
                    attachLoudnessEnhancerIfNeeded();
                    refreshCachedSnapshots();
                    if (!firstFrameRendered) {
                        evalJs("if(window.onNativeVideoPlaying) window.onNativeVideoPlaying(" + cachedStreamInfoJson + ");");
                    }
                } else if (playbackState == Player.STATE_BUFFERING) {
                    mainHandler.removeCallbacks(bufferingWatchdog);
                    mainHandler.postDelayed(bufferingWatchdog, BUFFERING_WATCHDOG_MS);
                }
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                refreshCachedSnapshots();
                evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
            }

            @Override
            public void onVideoSizeChanged(@NonNull VideoSize videoSize) {
                refreshCachedSnapshots();
                evalJs("if(window.onNativeStreamInfo) window.onNativeStreamInfo(" + cachedStreamInfoJson + ");");
            }

            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                attachLoudnessEnhancerIfNeeded();
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                mainHandler.removeCallbacks(firstFrameWatchdog);
                mainHandler.removeCallbacks(bufferingWatchdog);
                String code = classifyPlaybackError(error);
                Log.e(TAG, "ExoPlayer error [" + code + "]: " + error.getMessage(), error);

                // Si falló usando el proxy Timeshift local, reintentar 1 vez directo sin proxy
                if (currentPlayingViaProxy && currentUpstreamUrl != null && !firstFrameRendered) {
                    Log.w(TAG, "Fallo con proxy Timeshift, reintentando stream directo...");
                    playDirectWithoutProxy();
                    return;
                }
                notifyJsNativeError(code, error.getMessage() != null ? error.getMessage() : "Error de reproducción");
            }
        });

        exoPlayerView.setPlayer(exoPlayer);

        // MediaSession nativa para teclas multimedia de Android TV y PiP
        try {
            mediaSession = new MediaSession.Builder(this, exoPlayer).build();
        } catch (Throwable t) {
            Log.w(TAG, "No se pudo inicializar MediaSession:", t);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        // Desactivar Force Dark / Algorithmic Darkening del WebView y la ventana (evita que el video se vea oscuro en Android TV)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            webView.setForceDarkAllowed(false);
            if (getWindow() != null && getWindow().getDecorView() != null) {
                getWindow().getDecorView().setForceDarkAllowed(false);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                //noinspection deprecation
                settings.setForceDark(WebSettings.FORCE_DARK_OFF);
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        }

        // User-Agent nativo de Android Chrome limpio (quita "; wv", "Version/4.0" y "Mobile"):
        // 1) Mantiene la decodificación hardware nativa de Android TV (H.264/VP9, cero YT_ERROR_5)
        // 2) Quitar "Version/4.0" y "Mobile" evita que YouTube lo trate como WebView móvil con tope 360p/480p
        String defaultUa = settings.getUserAgentString();
        if (defaultUa != null) {
            settings.setUserAgentString(defaultUa
                    .replace("; wv)", ")")
                    .replace(" wv ", " ")
                    .replace("Version/4.0 ", "")
                    .replace(" Mobile ", " "));
        }

        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(webView, true);
        } catch (Throwable ignored) {}

        webView.addJavascriptInterface(new WebAppInterface(this), "AndroidBridge");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.d(TAG, "[Web] " + cm.message());
                return super.onConsoleMessage(cm);
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                return false; // Bloquea popups emergentes
            }
        });

        // Sirve assets/www/ en origen HTTPS local priorizando archivos OTA descargados (filesDir/ota_www/)
        // Esto proporciona un Referer HTTPS válido para YouTube (elimina Error 153) y habilita OTA instantáneo sin pendrive
        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/www/", otaManager.createAssetPathHandler())
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    WebResourceResponse localResp = assetLoader.shouldInterceptRequest(request.getUrl());
                    if (localResp != null) return localResp;

                    // Parchear únicamente la hoja de estilos estática de YouTube (www-player.css)
                    // para eliminar barra de título, compartir, "Más videos", logo YT, botón pausa y velos oscuros,
                    // y mejorar el brillo del video sin tocar cookies, HTML ni API (0 riesgo de Error 153).
                    String u = request.getUrl().toString();
                    if (u.contains("youtube.com/s/player/") && u.endsWith(".css")) {
                        WebResourceResponse cssResp = fetchPatchedYouTubeCss(u);
                        if (cssResp != null) return cssResp;
                    }
                    if (u.contains("youtube.com/s/player/") && u.endsWith("/base.js")) {
                        WebResourceResponse jsResp = fetchPatchedYouTubeJs(u);
                        if (jsResp != null) return jsResp;
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    String url = request.getUrl().toString();
                    String lower = url.toLowerCase(Locale.ROOT);
                    if (!lower.startsWith("http://") && !lower.startsWith("https://") && !lower.startsWith("file://")) {
                        return true;
                    }
                    if (request.isForMainFrame()
                            && !lower.startsWith("https://appassets.androidplatform.net/")
                            && !lower.startsWith("file:///android_asset/")) {
                        Log.w(TAG, "Navegación externa bloqueada en frame principal: " + url);
                        return true;
                    }
                }
                    return false;
                }
            });
    }

    private WebResourceResponse fetchPatchedYouTubeCss(String url) {
        try {
            byte[] cached = patchedYtCssCache.get(url);
            if (cached == null && cleanHttpClient != null) {
                Request req = new Request.Builder()
                        .url(url)
                        .header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
                        .build();
                try (Response resp = cleanHttpClient.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) return null;
                    String origCss = resp.body().string();
                    cached = (origCss + YT_CLEAN_TV_CSS).getBytes(StandardCharsets.UTF_8);
                    patchedYtCssCache.put(url, cached);
                }
            }
            if (cached == null) return null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "public, max-age=86400");
            return new WebResourceResponse("text/css", "UTF-8", 200, "OK", headers, new ByteArrayInputStream(cached));
        } catch (Throwable t) {
            Log.w(TAG, "No se pudo parchear CSS de YouTube, usando original", t);
            return null;
        }
    }

    private WebResourceResponse fetchPatchedYouTubeJs(String url) {
        try {
            byte[] cached = url.equals(cachedYtJsUrl) ? cachedYtJsBytes : null;
            if (cached == null && cleanHttpClient != null) {
                Request req = new Request.Builder()
                        .url(url)
                        .header("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
                        .build();
                try (Response resp = cleanHttpClient.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) return null;
                    byte[] origBytes = resp.body().bytes();
                    byte[] helperBytes = YT_HD_LIVE_HELPER_JS.getBytes(StandardCharsets.UTF_8);
                    cached = new byte[origBytes.length + helperBytes.length];
                    System.arraycopy(origBytes, 0, cached, 0, origBytes.length);
                    System.arraycopy(helperBytes, 0, cached, origBytes.length, helperBytes.length);
                    cachedYtJsUrl = url;
                    cachedYtJsBytes = cached;
                    Log.i(TAG, "base.js de YouTube parcheado (" + cached.length + " B)");
                }
            }
            if (cached == null) return null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "public, max-age=86400");
            return new WebResourceResponse("application/javascript", "UTF-8", 200, "OK", headers, new ByteArrayInputStream(cached));
        } catch (Throwable t) {
            Log.w(TAG, "No se pudo parchear base.js de YouTube, usando original", t);
            return null;
        }
    }

    /* =========================================================================
       REPRODUCCIÓN NATIVA (SIN RECREAR EXOPLAYER)
       ========================================================================= */

    public void playNativeHlsWithHeaders(String url, String headersJson, boolean enableTimeshift) {
        runOnUiThread(() -> {
            try {
                if (exoPlayer == null || exoPlayerView == null) return;

                mainHandler.removeCallbacks(firstFrameWatchdog);
                mainHandler.removeCallbacks(bufferingWatchdog);
                firstFrameRendered = false;
                hitMinSeekLimit = false;
                userPausedExo = false;

                Map<String, String> headersMap = parseHeadersJson(headersJson);
                currentUpstreamUrl = url;
                currentHeadersMap = headersMap;

                // Actualizar headers dinámicos en el interceptor compartido (SIN recrear ExoPlayer)
                headerInterceptor.setHeaders(headersMap);

                if (webView != null) {
                    webView.setBackgroundColor(Color.TRANSPARENT);
                }
                if (rootLayout != null) {
                    rootLayout.setBackgroundColor(Color.BLACK);
                }
                exoPlayerView.setVisibility(View.VISIBLE);

                // Reproducción HLS directa (sin proxy local ni targetOffset fijo que choque con segmentos de 10-13s)
                currentPlayingViaProxy = false;
                MediaItem mediaItem = MediaItem.fromUri(Uri.parse(url));
                MediaSource mediaSource = isLikelyHls(url)
                        ? hlsMediaSourceFactory.createMediaSource(mediaItem)
                        : defaultMediaSourceFactory.createMediaSource(mediaItem);

                exoPlayer.setMediaSource(mediaSource);
                exoPlayer.prepare();
                exoPlayer.setPlayWhenReady(true);

                mainHandler.postDelayed(firstFrameWatchdog, FIRST_FRAME_WATCHDOG_MS);
                if (webView != null) webView.requestFocus();
            } catch (Throwable t) {
                Log.e(TAG, "Error en playNativeHlsWithHeaders", t);
                notifyJsNativeError("INIT_ERROR", t.getMessage());
            }
        });
    }

    private void playDirectWithoutProxy() {
        runOnUiThread(() -> {
            try {
                if (exoPlayer == null || currentUpstreamUrl == null) return;
                currentPlayingViaProxy = false;
                firstFrameRendered = false;
                headerInterceptor.setHeaders(currentHeadersMap);

                MediaItem mediaItem = MediaItem.fromUri(Uri.parse(currentUpstreamUrl));
                MediaSource mediaSource = isLikelyHls(currentUpstreamUrl)
                        ? hlsMediaSourceFactory.createMediaSource(mediaItem)
                        : defaultMediaSourceFactory.createMediaSource(mediaItem);

                exoPlayer.setMediaSource(mediaSource);
                exoPlayer.prepare();
                exoPlayer.setPlayWhenReady(true);
                mainHandler.removeCallbacks(firstFrameWatchdog);
                mainHandler.postDelayed(firstFrameWatchdog, FIRST_FRAME_WATCHDOG_MS);
            } catch (Throwable t) {
                notifyJsNativeError("DIRECT_RETRY_ERROR", t.getMessage());
            }
        });
    }

    public void stopNativeHls(boolean hideView) {
        runOnUiThread(() -> {
            try {
                mainHandler.removeCallbacks(firstFrameWatchdog);
                mainHandler.removeCallbacks(bufferingWatchdog);
                firstFrameRendered = false;
                currentUpstreamUrl = null;
                currentPlayingViaProxy = false;
                if (timeshiftProxy != null) {
                    timeshiftProxy.clearActiveSession();
                }
                if (exoPlayer != null) {
                    exoPlayer.stop();
                    exoPlayer.clearMediaItems();
                }
                if (hideView && exoPlayerView != null) {
                    exoPlayerView.animate().cancel();
                    exoPlayerView.setScaleX(1f);
                    exoPlayerView.setScaleY(1f);
                    exoPlayerView.setTranslationX(0f);
                    exoPlayerView.setTranslationY(0f);
                    exoPlayerView.setVisibility(View.GONE);
                }
                if (hideView && webView != null) {
                    webView.setBackgroundColor(Color.parseColor("#070B14"));
                }
                refreshCachedSnapshots();
            } catch (Throwable t) {
                Log.w(TAG, "Error en stopNativeHls", t);
            }
        });
    }

    /* =========================================================================
       CONTROLES TIMESHIFT / DVR EN VIVO
       ========================================================================= */

    public void seekByMs(long deltaMs) {
        runOnUiThread(() -> {
            if (exoPlayer == null || exoPlayer.getPlaybackState() == Player.STATE_IDLE) return;
            long pos = exoPlayer.getCurrentPosition();
            long dur = exoPlayer.getDuration();
            long target = pos + deltaMs;
            boolean reachedMin = false;

            if (target <= 0) {
                target = 0;
                if (deltaMs < 0) reachedMin = true;
            }
            if (dur != C.TIME_UNSET && dur > 0 && target > dur) {
                target = dur;
            }
            hitMinSeekLimit = reachedMin;

            if (exoPlayer.isCurrentMediaItemSeekable()) {
                exoPlayer.seekTo(target);
            } else {
                hitMinSeekLimit = true;
            }
            refreshCachedSnapshots();
            evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
        });
    }

    public void seekToMs(long positionMs) {
        runOnUiThread(() -> {
            if (exoPlayer == null || !exoPlayer.isCurrentMediaItemSeekable()) return;
            long dur = exoPlayer.getDuration();
            long clamped = Math.max(0, dur != C.TIME_UNSET ? Math.min(positionMs, dur) : positionMs);
            hitMinSeekLimit = (clamped <= 1000 && positionMs <= 0);
            exoPlayer.seekTo(clamped);
            refreshCachedSnapshots();
            evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
        });
    }

    public void seekToLive() {
        runOnUiThread(() -> {
            if (exoPlayer == null) return;
            hitMinSeekLimit = false;
            userPausedExo = false;
            exoPlayer.seekToDefaultPosition();
            exoPlayer.setPlayWhenReady(true);
            refreshCachedSnapshots();
            evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
        });
    }

    public void togglePlayPause() {
        runOnUiThread(() -> {
            if (exoPlayer == null) return;
            boolean nextPlay = !exoPlayer.getPlayWhenReady();
            userPausedExo = !nextPlay;
            exoPlayer.setPlayWhenReady(nextPlay);
            refreshCachedSnapshots();
            evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
        });
    }

    public void setPaused(boolean paused) {
        runOnUiThread(() -> {
            if (exoPlayer == null) return;
            userPausedExo = paused;
            exoPlayer.setPlayWhenReady(!paused);
            refreshCachedSnapshots();
            evalJs("if(window.onNativePlaybackState) window.onNativePlaybackState(" + cachedPlaybackStateJson + ");");
        });
    }

    public String getPlaybackStateJson() {
        return cachedPlaybackStateJson;
    }

    public String getStreamInfoJson() {
        return cachedStreamInfoJson;
    }

    private void refreshCachedSnapshots() {
        try {
            JSONObject st = new JSONObject();
            boolean visible = exoPlayerView != null && exoPlayerView.getVisibility() == View.VISIBLE;
            if (exoPlayer != null && visible) {
                long pos = Math.max(0, exoPlayer.getCurrentPosition());
                long dur = exoPlayer.getDuration();
                long safeDur = (dur != C.TIME_UNSET && dur > 0) ? dur : 0;
                long liveOffset = Math.max(0, safeDur > 0 ? (safeDur - pos) : 0);
                boolean seekable = exoPlayer.isCurrentMediaItemSeekable();
                boolean isLive = exoPlayer.isCurrentMediaItemLive();
                LocalTimeshiftProxy.DvrStats dvr = timeshiftProxy != null ? timeshiftProxy.getDvrStats() : null;
                long windowSec = safeDur > 0 ? (safeDur / 1000) : (dvr != null ? (long) dvr.bufferedSeconds : 0);

                st.put("active", true);
                st.put("engine", currentPlayingViaProxy ? "exoplayer-dvr" : "exoplayer");
                st.put("isPlaying", exoPlayer.getPlayWhenReady() && exoPlayer.getPlaybackState() != Player.STATE_ENDED);
                st.put("isBuffering", exoPlayer.getPlaybackState() == Player.STATE_BUFFERING);
                st.put("isLive", isLive);
                st.put("isSeekable", seekable);
                st.put("positionMs", pos);
                st.put("durationMs", safeDur);
                st.put("liveOffsetMs", liveOffset);
                st.put("dvrWindowSec", windowSec);
                st.put("atMinLimit", hitMinSeekLimit || (seekable && pos <= 2000 && safeDur > 5000));
            } else {
                st.put("active", false);
            }
            cachedPlaybackStateJson = st.toString();

            JSONObject info = new JSONObject();
            if (exoPlayer != null && visible) {
                Format vf = exoPlayer.getVideoFormat();
                Format af = exoPlayer.getAudioFormat();
                VideoSize vs = exoPlayer.getVideoSize();
                int w = vs.width > 0 ? vs.width : (vf != null ? vf.width : 0);
                int h = vs.height > 0 ? vs.height : (vf != null ? vf.height : 0);
                info.put("width", w);
                info.put("height", h);
                info.put("fps", vf != null && vf.frameRate > 0 ? Math.round(vf.frameRate) : 0);
                info.put("bitrateKbps", vf != null && vf.bitrate > 0 ? (vf.bitrate / 1000) : 0);
                info.put("audioCodec", af != null && af.sampleMimeType != null ? af.sampleMimeType : "");
                info.put("timeshiftActive", currentPlayingViaProxy);
            }
            cachedStreamInfoJson = info.toString();
        } catch (Throwable ignored) {}
    }

    /* =========================================================================
       VIDEO, AUDIO (LOUDNESS), CALIDAD, PROBE, PREFETCH Y UPDATER
       ========================================================================= */

    public void setVideoAspectMode(String mode) {
        runOnUiThread(() -> {
            if (exoPlayerView == null || mode == null) return;
            switch (mode.toLowerCase(Locale.ROOT)) {
                case "fill":
                    exoPlayerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FILL);
                    break;
                case "cover":
                case "zoom":
                    exoPlayerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
                    break;
                default:
                    exoPlayerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
                    break;
            }
        });
    }

    /**
     * Mantiene siempre el SurfaceView de ExoPlayer al 100% en su plano hardware (Hardware Composer)
     * para garantizar máxima fluidez y cero microcortes al abrir/cerrar menús.
     */
    public void setVideoSqueezed(boolean squeezed) {
        // Intencionalmente sin escalado dinámico sobre SurfaceView para evitar microcortes en Android TV
    }

    public void setMaxVideoHeight(int maxHeight) {
        runOnUiThread(() -> {
            if (trackSelector == null) return;
            TrackSelectionParameters.Builder b = trackSelector.buildUponParameters();
            if (maxHeight > 0) {
                b.setMaxVideoSize(Integer.MAX_VALUE, maxHeight);
            } else {
                b.clearVideoSizeConstraints();
            }
            trackSelector.setParameters(b.build());
        });
    }

    public void setLoudnessGainMb(int gainMb) {
        runOnUiThread(() -> {
            targetLoudnessGainMb = Math.max(0, Math.min(gainMb, 1200)); // 0 a +12 dB seguro
            attachLoudnessEnhancerIfNeeded();
        });
    }

    private void attachLoudnessEnhancerIfNeeded() {
        try {
            if (exoPlayer == null) return;
            int sessionId = exoPlayer.getAudioSessionId();
            if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId == 0) return;

            if (loudnessEnhancer == null) {
                loudnessEnhancer = new LoudnessEnhancer(sessionId);
            }
            loudnessEnhancer.setTargetGain(targetLoudnessGainMb);
            loudnessEnhancer.setEnabled(targetLoudnessGainMb > 0);
        } catch (Throwable t) {
            Log.d(TAG, "LoudnessEnhancer no soportado en este dispositivo: " + t.getMessage());
        }
    }

    public void setKeepScreenOn(boolean keepOn) {
        runOnUiThread(() -> {
            if (keepOn) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }

    public void enterPiPMode() {
        runOnUiThread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    PictureInPictureParams params = new PictureInPictureParams.Builder()
                            .setAspectRatio(new Rational(16, 9))
                            .build();
                    enterPictureInPictureMode(params);
                } else {
                    Toast.makeText(this, "PiP requiere Android 8.0 o superior", Toast.LENGTH_SHORT).show();
                }
            } catch (Throwable t) {
                Log.w(TAG, "No se pudo iniciar modo PiP", t);
            }
        });
    }

    public void reloadLocalApp() {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.loadUrl(BuildConfig.LOCAL_ENTRY_URL);
            }
        });
    }

    public void probeUrlNative(String requestId, String url, String headersJson) {
        if (probeService == null) return;
        probeService.probeHlsAsync(requestId, url, headersJson, (id, result) ->
                evalJs("if(window.onNativeProbeResult) window.onNativeProbeResult("
                        + JSONObject.quote(id) + ", " + result.toString() + ");"));
    }

    public void prefetchUrls(String urlsJson) {
        if (probeService != null) {
            probeService.prefetchUrlsAsync(urlsJson);
        }
    }

    public String getDisplayVersion() {
        String webV = otaManager != null ? otaManager.getInstalledWebVersion() : BuildConfig.VERSION_NAME;
        return webV + " (APK " + BuildConfig.VERSION_NAME + ")";
    }

    public String getOtaBaseUrl() {
        return otaManager != null ? otaManager.getOtaBaseUrl() : BuildConfig.OTA_BASE_URL;
    }

    public void setOtaBaseUrl(String url) {
        if (otaManager != null) otaManager.setOtaBaseUrl(url);
    }

    public String getLocalCompanionUrl(String pairCode) {
        if (companionServer == null) return "";
        return companionServer.getCompanionUrl(pairCode);
    }

    public String getLastLocalCompanionPayload() {
        if (companionServer == null) return "";
        return companionServer.getLastPayloadJson();
    }

    public void checkOtaUpdate(boolean forceWebDownload) {
        if (otaManager == null) return;
        otaManager.checkAndApplyUpdate(forceWebDownload, result -> runOnUiThread(() -> {
            String status = result.optString("status", "");
            String msg = result.optString("message", "");
            evalJs("if(window.onOtaUpdateResult) window.onOtaUpdateResult(" + result.toString() + ");");
            if ("web_updated".equals(status) && webView != null) {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
                webView.clearCache(true);
                webView.loadUrl(BuildConfig.LOCAL_ENTRY_URL);
            } else if ("apk_updating".equals(status)) {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
            }
        }));
    }

    public void checkApkUpdate(String manifestUrl) {
        if (apkUpdater != null) {
            apkUpdater.checkForUpdate(manifestUrl, info ->
                    evalJs("if(window.onApkUpdateInfo) window.onApkUpdateInfo(" + info.toString() + ");"));
        }
    }

    public void downloadApkUpdate(String apkUrl) {
        if (apkUpdater != null) {
            apkUpdater.downloadAndInstall(apkUrl);
        }
    }

    /* =========================================================================
       CONTROL REMOTO ANDROID TV (CH+/CH-, REW/FF, PLAY/PAUSE, REC 🔴, BACK)
       ========================================================================= */

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (webView != null && event != null) {
            int keyCode = event.getKeyCode();
            int action = event.getAction();
            int repeat = event.getRepeatCount();

            boolean isChUp = (keyCode == KeyEvent.KEYCODE_CHANNEL_UP || keyCode == KeyEvent.KEYCODE_PAGE_UP);
            boolean isChDown = (keyCode == KeyEvent.KEYCODE_CHANNEL_DOWN || keyCode == KeyEvent.KEYCODE_PAGE_DOWN);
            if (isChUp || isChDown) {
                if (action == KeyEvent.ACTION_DOWN && repeat == 0) {
                    evalJs(isChUp
                            ? "if(window.onAndroidChannelUp) window.onAndroidChannelUp();"
                            : "if(window.onAndroidChannelDown) window.onAndroidChannelDown();");
                }
                return true;
            }

            // Teclas multimedia físicas de control remoto para Timeshift (⏮ / ⏭ / ▶ / ❚❚ / 🔴)
            if (keyCode == KeyEvent.KEYCODE_MEDIA_REWIND || keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
                if (action == KeyEvent.ACTION_DOWN) {
                    evalJs("if(window.onAndroidMediaKey) window.onAndroidMediaKey('rewind', " + repeat + ");");
                } else if (action == KeyEvent.ACTION_UP) {
                    evalJs("if(window.onAndroidMediaKeyUp) window.onAndroidMediaKeyUp('rewind');");
                }
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD || keyCode == KeyEvent.KEYCODE_MEDIA_NEXT) {
                if (action == KeyEvent.ACTION_DOWN) {
                    evalJs("if(window.onAndroidMediaKey) window.onAndroidMediaKey('forward', " + repeat + ");");
                } else if (action == KeyEvent.ACTION_UP) {
                    evalJs("if(window.onAndroidMediaKeyUp) window.onAndroidMediaKeyUp('forward');");
                }
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                    || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY
                    || keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                if (action == KeyEvent.ACTION_DOWN && repeat == 0) {
                    String cmd = keyCode == KeyEvent.KEYCODE_MEDIA_PLAY ? "play"
                            : (keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE ? "pause" : "playpause");
                    evalJs("if(window.onAndroidMediaKey) window.onAndroidMediaKey('" + cmd + "', 0);");
                }
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_MEDIA_RECORD) {
                if (action == KeyEvent.ACTION_DOWN && repeat == 0) {
                    evalJs("if(window.onAndroidMediaKey) window.onAndroidMediaKey('live', 0);");
                }
                return true;
            }
            // Botones de colores del control remoto de TV (Amarillo = Cambiar señal, Rojo = Vivo/Fav, Verde = Último, Azul = Formato)
            if (keyCode == KeyEvent.KEYCODE_PROG_YELLOW
                    || keyCode == KeyEvent.KEYCODE_PROG_RED
                    || keyCode == KeyEvent.KEYCODE_PROG_GREEN
                    || keyCode == KeyEvent.KEYCODE_PROG_BLUE) {
                if (action == KeyEvent.ACTION_DOWN && repeat == 0) {
                    String color = keyCode == KeyEvent.KEYCODE_PROG_YELLOW ? "yellow"
                            : (keyCode == KeyEvent.KEYCODE_PROG_RED ? "red"
                            : (keyCode == KeyEvent.KEYCODE_PROG_GREEN ? "green" : "blue"));
                    evalJs("if(window.onAndroidColorKey) window.onAndroidColorKey('" + color + "');");
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            handleBackKey();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void handleBackKey() {
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript("window.onAndroidBackPressed ? window.onAndroidBackPressed() : false;", value -> {
            boolean handledInWeb = "true".equalsIgnoreCase(value);
            if (!handledInWeb) {
                long now = System.currentTimeMillis();
                if (now - lastBackPressTime < 2500) {
                    stopNativeHls(true);
                    finish();
                } else {
                    lastBackPressTime = now;
                    Toast.makeText(MainActivity.this, "Presioná Atrás de nuevo para salir de ANDY-TV", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    /* =========================================================================
       UTILIDADES & CICLO DE VIDA
       ========================================================================= */

    private void notifyJsNativeError(String code, String message) {
        String safeCode = JSONObject.quote(code != null ? code : "UNKNOWN");
        String safeMsg = JSONObject.quote(message != null ? message : "");
        evalJs("if(window.onNativeVideoError) window.onNativeVideoError(" + safeCode + ", " + safeMsg + ");");
    }

    private void evalJs(String script) {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private static String classifyPlaybackError(PlaybackException error) {
        int ec = error.errorCode;
        if (ec == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) {
            String msg = error.getMessage() != null ? error.getMessage() : "";
            if (msg.contains("403")) return "HTTP_403";
            if (msg.contains("404") || msg.contains("410")) return "HTTP_404";
            return "HTTP_ERROR";
        }
        if (ec == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
                || ec == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT) {
            return "NETWORK_TIMEOUT";
        }
        if (ec == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
                || ec == PlaybackException.ERROR_CODE_DECODING_FAILED) {
            return "DECODE_ERROR";
        }
        return "ERROR_" + ec;
    }

    private static boolean isLikelyHls(String url) {
        if (url == null) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.contains(".m3u8") || lower.contains("/hls/") || lower.contains("playlist");
    }

    private static Map<String, String> parseHeadersJson(String headersJson) {
        Map<String, String> map = new HashMap<>();
        if (headersJson == null || headersJson.trim().isEmpty()) return map;
        try {
            JSONObject json = new JSONObject(headersJson);
            Iterator<String> keys = json.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = json.optString(k, "");
                if (!v.isEmpty()) map.put(k, v);
            }
        } catch (Throwable ignored) {}
        return map;
    }

    private void safeHideSystemUI() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller = getWindow().getInsetsController();
                if (controller != null) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                //noinspection deprecation
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                );
            }
        } catch (Throwable ignored) {}
    }

    private void showErrorScreen(String title, Throwable t) {
        try {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            ScrollView scrollView = new ScrollView(this);
            scrollView.setBackgroundColor(Color.parseColor("#070B14"));
            scrollView.setPadding(40, 40, 40, 40);
            TextView tv = new TextView(this);
            tv.setTextColor(Color.WHITE);
            tv.setTextSize(16);
            tv.setText(title + "\n\n" + t.getMessage() + "\n\n" + sw);
            scrollView.addView(tv);
            setContentView(scrollView);
        } catch (Throwable ignored) {
            finish();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) safeHideSystemUI();
    }

    @Override
    protected void onResume() {
        super.onResume();
        safeHideSystemUI();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode()) {
            return;
        }
        if (exoPlayer != null && exoPlayer.isPlaying()) {
            exoPlayer.setPlayWhenReady(false);
        }
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (loudnessEnhancer != null) {
            try { loudnessEnhancer.release(); } catch (Throwable ignored) {}
            loudnessEnhancer = null;
        }
        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }
        if (exoPlayer != null) {
            exoPlayer.release();
            exoPlayer = null;
        }
        if (timeshiftProxy != null) {
            timeshiftProxy.shutdown();
            timeshiftProxy = null;
        }
        if (probeService != null) {
            probeService.shutdown();
            probeService = null;
        }
        if (otaManager != null) {
            otaManager.shutdown();
            otaManager = null;
        }
        if (companionServer != null) {
            companionServer.shutdown();
            companionServer = null;
        }
        if (apkUpdater != null) {
            apkUpdater.shutdown();
            apkUpdater = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
