# Mantener puente JavaScript
-keepclassmembers class com.andytv.next.WebAppInterface {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes *Annotation*

# Mantener Media3 ExoPlayer, HLS y decodificador FFmpeg
-keep class androidx.media3.** { *; }
-keep class org.jellyfin.media3.** { *; }
-dontwarn androidx.media3.**
-dontwarn org.jellyfin.media3.**

# OkHttp
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
