package com.min.jlptn2;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONArray;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.List;
import java.util.Locale;

/**
 * JavaScript bridge, exposed to the page as window.Android.
 * All @JavascriptInterface methods are called on the WebView's JavaBridge thread.
 */
public class Bridge {
    static final String PREFS = "jlpt";
    private static final String GOOGLE_TTS = "com.google.android.tts";

    private final Context ctx;
    private final WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;

    private TextToSpeech tts;
    private volatile String ttsStatus = "init";
    private volatile int seqGen = 0;          // bumps on every speak/stop to drop stale callbacks
    private volatile String lastSeqId = null;
    private volatile String lastSpeakId = null;
    private boolean triedGoogle = false;

    Bridge(Context context, WebView webView) {
        ctx = context.getApplicationContext();
        web = webView;
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        initTts(null);
    }

    // ------------------------------------------------------------------ storage

    @JavascriptInterface
    public String load(String key) {
        if (key == null) return null;
        return prefs.getString(key, null);
    }

    @JavascriptInterface
    public void save(String key, String value) {
        if (key == null) return;
        if (value == null) {
            prefs.edit().remove(key).apply();
        } else {
            prefs.edit().putString(key, value).apply();
        }
    }

    @JavascriptInterface
    public void remove(String key) {
        if (key != null) prefs.edit().remove(key).apply();
    }

    /** Returns the widget answer log (JSON array string) and clears it atomically. */
    @JavascriptInterface
    public String takeWidgetLog() {
        return ReviewWidget.takeLog(ctx);
    }

    /** Reads a text file bundled under assets/www/ (e.g. "data/unit01.json"); null if missing. */
    @JavascriptInterface
    public String asset(String path) {
        if (path == null || path.contains("..")) return null;
        InputStream in = null;
        try {
            in = ctx.getAssets().open("www/" + path);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) { }
            }
        }
    }

    // ------------------------------------------------------------------ widget

    @JavascriptInterface
    public void updateWidget() {
        ReviewWidget.refreshAll(ctx);
    }

    // ------------------------------------------------------------------ misc

    @JavascriptInterface
    public void toast(final String msg) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    @JavascriptInterface
    public String appVersion() {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return pi.versionName;
        } catch (Exception e) {
            return "";
        }
    }

    // ------------------------------------------------------------------ TTS

    private void initTts(final String engine) {
        TextToSpeech.OnInitListener l = new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                onTtsInit(status, engine);
            }
        };
        try {
            tts = engine == null ? new TextToSpeech(ctx, l) : new TextToSpeech(ctx, l, engine);
        } catch (Exception e) {
            tts = null;
            ttsStatus = "no_engine";
        }
    }

    private synchronized void onTtsInit(int status, String engine) {
        if (tts == null) return;
        if (status != TextToSpeech.SUCCESS) {
            if (retryWithGoogle(engine)) return;
            ttsStatus = "no_engine";
            notifyTtsStatus();
            return;
        }
        List<TextToSpeech.EngineInfo> engines = null;
        try { engines = tts.getEngines(); } catch (Exception ignored) { }
        if (engines != null && engines.isEmpty()) {
            ttsStatus = "no_engine";
            notifyTtsStatus();
            return;
        }
        int r = TextToSpeech.LANG_NOT_SUPPORTED;
        try {
            r = tts.setLanguage(Locale.JAPAN);
            if (r < 0) r = tts.setLanguage(Locale.JAPANESE);
        } catch (Exception ignored) { }
        if (r < 0) {
            if (retryWithGoogle(engine)) return;
            ttsStatus = "missing_data";
            notifyTtsStatus();
            return;
        }
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String id) { }

            @Override
            public void onDone(String id) {
                finished(id);
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onError(String id) {
                finished(id);
            }

            @Override
            public void onError(String id, int code) {
                finished(id);
            }

            @Override
            public void onStop(String id, boolean interrupted) { }
        });
        ttsStatus = "ok";
        notifyTtsStatus();
    }

    /** If the default engine has no Japanese voice but Google TTS is installed, try it. */
    private boolean retryWithGoogle(String engine) {
        if (triedGoogle || GOOGLE_TTS.equals(engine)) return false;
        triedGoogle = true;
        boolean has = false;
        try {
            for (TextToSpeech.EngineInfo e : tts.getEngines()) {
                if (GOOGLE_TTS.equals(e.name)) has = true;
            }
            if (has && GOOGLE_TTS.equals(tts.getDefaultEngine())) has = false;
        } catch (Exception ignored) {
            has = false;
        }
        if (!has) return false;
        try { tts.shutdown(); } catch (Exception ignored) { }
        ttsStatus = "init";
        initTts(GOOGLE_TTS);
        return true;
    }

    private void notifyTtsStatus() {
        js("window.onTtsStatus&&window.onTtsStatus(" + JSONArray_quote(ttsStatus) + ")");
    }

    private void finished(String id) {
        if (id == null) return;
        if (id.equals(lastSeqId)) {
            lastSeqId = null;
            js("window.onTtsDone&&window.onTtsDone()");
        } else if (id.equals(lastSpeakId)) {
            lastSpeakId = null;
            js("window.onSpeakDone&&window.onSpeakDone()");
        }
    }

    @JavascriptInterface
    public boolean ttsReady() {
        return "ok".equals(ttsStatus) && tts != null;
    }

    /** "init" (still starting), "ok", "no_engine" or "missing_data". */
    @JavascriptInterface
    public String ttsStatus() {
        return ttsStatus;
    }

    @JavascriptInterface
    public void speak(String text, float rate, float pitch) {
        if (!ttsReady() || text == null) return;
        int gen = ++seqGen;
        lastSeqId = null;
        String id = "s" + gen;
        lastSpeakId = id;
        tts.setSpeechRate(clamp(rate, 0.1f, 4f, 1f));
        tts.setPitch(clamp(pitch, 0.1f, 4f, 1f));
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(), id);
    }

    /** jsonArray = [[pitch, rate, text], ...]; window.onTtsDone() fires after the last line. */
    @JavascriptInterface
    public void speakSeq(String jsonArray) {
        if (!ttsReady()) {
            js("window.onTtsDone&&window.onTtsDone()");
            return;
        }
        JSONArray arr;
        try {
            arr = new JSONArray(jsonArray);
        } catch (Exception e) {
            js("window.onTtsDone&&window.onTtsDone()");
            return;
        }
        int gen = ++seqGen;
        lastSpeakId = null;
        String last = "q" + gen + "_end";
        lastSeqId = last;
        tts.stop();
        java.util.ArrayList<JSONArray> items = new java.util.ArrayList<JSONArray>();
        for (int i = 0; i < arr.length(); i++) {
            JSONArray item = arr.optJSONArray(i);
            if (item != null) items.add(item);
        }
        int n = items.size();
        boolean first = true;
        for (int i = 0; i < n; i++) {
            JSONArray item = items.get(i);
            float pitch = (float) item.optDouble(0, 1.0);
            float rate = (float) item.optDouble(1, 1.0);
            String text = item.optString(2, "");
            boolean isLast = (i == n - 1);
            String id = isLast ? last : ("q" + gen + "_" + i);
            if (!first) {
                tts.playSilentUtterance(400, TextToSpeech.QUEUE_ADD, "q" + gen + "_gap" + i);
            }
            tts.setPitch(clamp(pitch, 0.1f, 4f, 1f));
            tts.setSpeechRate(clamp(rate, 0.1f, 4f, 1f));
            tts.speak(text.length() == 0 ? " " : text,
                    first ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, new Bundle(), id);
            first = false;
        }
        if (first) { // nothing queued
            lastSeqId = null;
            js("window.onTtsDone&&window.onTtsDone()");
        }
    }

    @JavascriptInterface
    public void stopTts() {
        ++seqGen;
        lastSeqId = null;
        lastSpeakId = null;
        if (tts != null) {
            try { tts.stop(); } catch (Exception ignored) { }
        }
    }

    @JavascriptInterface
    public void openTtsSettings() {
        try {
            Intent i = new Intent("com.android.settings.TTS_SETTINGS");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) { }
        }
    }

    @JavascriptInterface
    public void installTtsData() {
        try {
            Intent i = new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            openTtsSettings();
        }
    }

    /** Re-check the TTS engine (e.g. after the user installed Japanese voice data). */
    @JavascriptInterface
    public void reinitTts() {
        ui.post(new Runnable() {
            @Override
            public void run() {
                synchronized (Bridge.this) {
                    if (tts != null) {
                        try { tts.shutdown(); } catch (Exception ignored) { }
                    }
                    triedGoogle = false;
                    ttsStatus = "init";
                    initTts(null);
                }
            }
        });
    }

    void shutdown() {
        stopTts();
        if (tts != null) {
            try { tts.shutdown(); } catch (Exception ignored) { }
            tts = null;
        }
    }

    // ------------------------------------------------------------------ helpers

    private static float clamp(float v, float lo, float hi, float dflt) {
        if (Float.isNaN(v) || v <= 0) return dflt;
        return Math.max(lo, Math.min(hi, v));
    }

    private static String JSONArray_quote(String s) {
        return org.json.JSONObject.quote(s == null ? "" : s);
    }

    private void js(final String code) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                try {
                    web.evaluateJavascript("try{" + code + "}catch(e){}", null);
                } catch (Exception ignored) { }
            }
        });
    }
}
