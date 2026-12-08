package com.andytv.next;

import android.webkit.JavascriptInterface;
import android.widget.Toast;

/**
 * Puente completo JavaScript <-> Android Nativo para ANDY-TV.
 */
public class WebAppInterface {
    private final MainActivity activity;

    public WebAppInterface(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void exitApp() {
        activity.runOnUiThread(activity::finish);
    }

    @JavascriptInterface
    public void showToast(String message) {
        activity.runOnUiThread(() -> Toast.makeText(activity, message, Toast.LENGTH_SHORT).show());
    }

    @JavascriptInterface
    public void playNativeHls(String url) {
        activity.playNativeHlsWithHeaders(url, null, true);
    }

    @JavascriptInterface
    public void playNativeHlsWithHeaders(String url, String headersJson) {
        activity.playNativeHlsWithHeaders(url, headersJson, true);
    }

    @JavascriptInterface
    public void playNativeHlsAdvanced(String url, String headersJson, boolean enableTimeshift) {
        activity.playNativeHlsWithHeaders(url, headersJson, enableTimeshift);
    }

    @JavascriptInterface
    public void stopNativeHls() {
        activity.stopNativeHls(true);
    }

    @JavascriptInterface
    public void setVideoAspectMode(String mode) {
        activity.setVideoAspectMode(mode);
    }

    @JavascriptInterface
    public void setVideoSqueezed(boolean squeezed) {
        activity.setVideoSqueezed(squeezed);
    }

    @JavascriptInterface
    public void setMaxVideoHeight(int maxHeight) {
        activity.setMaxVideoHeight(maxHeight);
    }

    /* -------- Controles Timeshift / DVR en vivo -------- */

    @JavascriptInterface
    public void seekByMs(long deltaMs) {
        activity.seekByMs(deltaMs);
    }

    @JavascriptInterface
    public void seekToMs(long positionMs) {
        activity.seekToMs(positionMs);
    }

    @JavascriptInterface
    public void seekToLive() {
        activity.seekToLive();
    }

    @JavascriptInterface
    public void togglePlayPause() {
        activity.togglePlayPause();
    }

    @JavascriptInterface
    public void setPaused(boolean paused) {
        activity.setPaused(paused);
    }

    @JavascriptInterface
    public String getPlaybackState() {
        return activity.getPlaybackStateJson();
    }

    @JavascriptInterface
    public String getStreamInfo() {
        return activity.getStreamInfoJson();
    }

    /* -------- Audio (Nivelación de volumen) y Sistema -------- */

    @JavascriptInterface
    public void setLoudnessGainMb(int gainMb) {
        activity.setLoudnessGainMb(gainMb);
    }

    @JavascriptInterface
    public void setKeepScreenOn(boolean keepOn) {
        activity.setKeepScreenOn(keepOn);
    }

    @JavascriptInterface
    public void enterPiP() {
        activity.enterPiPMode();
    }

    @JavascriptInterface
    public void reloadRemoteApp() {
        activity.reloadLocalApp();
    }

    /* -------- Blindaje de fuentes (Capa 2) y Prefetch -------- */

    @JavascriptInterface
    public void probeUrlNative(String requestId, String url, String headersJson) {
        activity.probeUrlNative(requestId, url, headersJson);
    }

    @JavascriptInterface
    public void prefetchUrls(String urlsJson) {
        activity.prefetchUrls(urlsJson);
    }

    /* -------- Información y Actualización APK -------- */

    @JavascriptInterface
    public String getAppVersion() {
        return activity.getDisplayVersion();
    }

    @JavascriptInterface
    public void checkOtaUpdate(boolean forceWebDownload) {
        activity.checkOtaUpdate(forceWebDownload);
    }

    @JavascriptInterface
    public String getOtaBaseUrl() {
        return activity.getOtaBaseUrl();
    }

    @JavascriptInterface
    public void setOtaBaseUrl(String url) {
        activity.setOtaBaseUrl(url);
    }

    @JavascriptInterface
    public void checkApkUpdate(String manifestUrl) {
        activity.checkApkUpdate(manifestUrl);
    }

    @JavascriptInterface
    public void downloadApkUpdate(String apkUrl) {
        activity.downloadApkUpdate(apkUrl);
    }

    @JavascriptInterface
    public String getLocalCompanionUrl(String pairCode) {
        return activity.getLocalCompanionUrl(pairCode);
    }

    @JavascriptInterface
    public String getLastLocalCompanionPayload() {
        return activity.getLastLocalCompanionPayload();
    }
}
