package com.andytv.next;

import androidx.annotation.NonNull;

import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Inyecta headers HTTP dinámicos (Referer, Origin, User-Agent, etc.) en el cliente OkHttp
 * compartido por ExoPlayer, permitiendo cambiar de canal sin destruir ni recrear ExoPlayer.
 */
public class DynamicHeaderInterceptor implements Interceptor {

    public static final String DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

    private final AtomicReference<Map<String, String>> currentHeaders =
            new AtomicReference<>(Collections.emptyMap());

    public void setHeaders(Map<String, String> headers) {
        if (headers == null || headers.isEmpty()) {
            currentHeaders.set(Collections.emptyMap());
            return;
        }
        Map<String, String> clean = new HashMap<>();
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getValue() != null) {
                String k = entry.getKey().trim();
                String v = entry.getValue().trim();
                if (!k.isEmpty() && !v.isEmpty()) {
                    clean.put(k, v);
                }
            }
        }
        currentHeaders.set(Collections.unmodifiableMap(clean));
    }

    public Map<String, String> getHeaders() {
        return currentHeaders.get();
    }

    @NonNull
    @Override
    public Response intercept(@NonNull Chain chain) throws IOException {
        Request original = chain.request();
        String host = original.url().host();
        // No inyectar headers externos en peticiones hacia el proxy local 127.0.0.1
        if ("127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host)) {
            return chain.proceed(original);
        }

        Request.Builder builder = original.newBuilder();
        Map<String, String> hdrs = currentHeaders.get();
        boolean hasCustomUa = false;
        for (Map.Entry<String, String> entry : hdrs.entrySet()) {
            String k = entry.getKey();
            if ("user-agent".equalsIgnoreCase(k)) {
                hasCustomUa = true;
            }
            builder.header(k, entry.getValue());
        }
        if (!hasCustomUa && original.header("User-Agent") == null) {
            builder.header("User-Agent", DEFAULT_USER_AGENT);
        }
        return chain.proceed(builder.build());
    }
}
