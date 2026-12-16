package com.min.jlptn2;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Home screen flash-card widget.
 *
 * Reads SharedPreferences "jlpt":
 *   widget_pool  JSON array of {"id","t","f","s","b"} written by the web app
 * Writes:
 *   widget_log   JSON array of {"id","ok","ts"} (one per 알아요/몰라요 tap)
 *   widget_state {"q":[ids in rotation], "flip":bool, "day":"yyyy-MM-dd", "n":count, "sig":..}
 */
public class ReviewWidget extends AppWidgetProvider {
    static final String ACTION_FLIP = "com.min.jlptn2.widget.FLIP";
    static final String ACTION_KNOW = "com.min.jlptn2.widget.KNOW";
    static final String ACTION_DONT = "com.min.jlptn2.widget.DONT";
    static final String ACTION_REFRESH = "com.min.jlptn2.widget.REFRESH";

    static final String KEY_POOL = "widget_pool";
    static final String KEY_LOG = "widget_log";
    static final String KEY_STATE = "widget_state";
    static final int LOG_MAX = 5000;
    /** a "몰라요" card comes back after this many other cards */
    static final int RETRY_GAP = 3;

    static final Object LOCK = new Object();

    static final String EMPTY_HINT = "앱에서 첫 유닛을 학습하면 복습 카드가 여기에 나와요";

    private static final String[][] FALLBACK = {
            {"단어", "締め切り", "しめきり", "마감 · レポートの締め切りは金曜日です。"},
            {"단어", "把握", "はあく", "파악 · 状況を正確に把握する必要がある。"},
            {"단어", "傾向", "けいこう", "경향 · 最近、若者の読書離れの傾向が見られる。"},
            {"단어", "怠る", "おこたる", "게을리하다 · 準備を怠ると失敗する。"},
            {"단어", "曖昧", "あいまい", "애매함 · 彼の返事はいつも曖昧だ。"},
            {"단어", "妥協", "だきょう", "타협 · 品質については妥協できない。"},
            {"단어", "著しい", "いちじるしい", "현저하다 · 技術の進歩が著しい。"},
            {"단어", "頼もしい", "たのもしい", "믿음직하다 · 彼は頼もしい先輩だ。"},
            {"단어", "見当", "けんとう", "짐작, 예상 · 犯人の見当がつかない。"},
            {"단어", "抱える", "かかえる", "안다, 떠안다 · 多くの問題を抱えている。"},
            {"단어", "補う", "おぎなう", "보충하다 · 不足分を補う。"},
            {"단어", "一旦", "いったん", "일단 · 一旦家に帰ってから出かけます。"},
    };

    static final class Card {
        String id, t, f, s, b;
    }

    static final class Pool {
        List<Card> cards = new ArrayList<Card>();
        Map<String, Card> byId = new HashMap<String, Card>();
        boolean fallback;
        String sig;
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        render(ctx, mgr, ids);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager mgr, int id,
                                          Bundle newOptions) {
        render(ctx, mgr, new int[]{id});
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (ACTION_FLIP.equals(a) || ACTION_KNOW.equals(a) || ACTION_DONT.equals(a)) {
            handle(ctx, a);
            refreshAll(ctx);
        } else if (ACTION_REFRESH.equals(a)) {
            refreshAll(ctx);
        } else {
            super.onReceive(ctx, intent);
        }
    }

    /** Redraw every placed instance (called from the app via Android.updateWidget()). */
    static void refreshAll(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            if (mgr == null) return;
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, ReviewWidget.class));
            if (ids != null && ids.length > 0) render(ctx, mgr, ids);
        } catch (Exception ignored) {
        }
    }

    /** Returns the answer log and clears it (atomic with respect to widget taps). */
    static String takeLog(Context ctx) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(ctx);
            String s = p.getString(KEY_LOG, null);
            p.edit().remove(KEY_LOG).commit();
            return s == null ? "[]" : s;
        }
    }

    // ------------------------------------------------------------------ state

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(Bridge.PREFS, Context.MODE_PRIVATE);
    }

    static Pool loadPool(SharedPreferences p) {
        Pool pool = new Pool();
        String raw = p.getString(KEY_POOL, null);
        if (raw != null && raw.length() > 2) {
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    Card c = new Card();
                    c.id = o.optString("id", "");
                    c.f = o.optString("f", "");
                    if (c.id.length() == 0 || c.f.length() == 0 || pool.byId.containsKey(c.id)) {
                        continue;
                    }
                    c.t = o.optString("t", "");
                    c.s = o.optString("s", "");
                    c.b = o.optString("b", "");
                    pool.cards.add(c);
                    pool.byId.put(c.id, c);
                }
            } catch (Exception ignored) {
                pool.cards.clear();
                pool.byId.clear();
            }
        }
        if (pool.cards.isEmpty()) {
            pool.fallback = true;
            for (int i = 0; i < FALLBACK.length; i++) {
                Card c = new Card();
                c.id = "fallback:" + i;
                c.t = FALLBACK[i][0];
                c.f = FALLBACK[i][1];
                c.s = FALLBACK[i][2];
                c.b = FALLBACK[i][3];
                pool.cards.add(c);
                pool.byId.put(c.id, c);
            }
            pool.sig = "fallback";
        } else {
            pool.sig = raw.length() + ":" + raw.hashCode();
        }
        return pool;
    }

    private static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    /** Loads (and repairs) the rotation state for the current pool. */
    static JSONObject loadState(SharedPreferences p, Pool pool) {
        JSONObject st;
        try {
            st = new JSONObject(p.getString(KEY_STATE, "{}"));
        } catch (Exception e) {
            st = new JSONObject();
        }
        try {
            JSONArray q = st.optJSONArray("q");
            if (!pool.sig.equals(st.optString("sig")) || q == null) {
                q = new JSONArray();
                st.put("flip", false);
                st.put("sig", pool.sig);
            }
            // drop ids that are no longer in the pool
            JSONArray clean = new JSONArray();
            for (int i = 0; i < q.length(); i++) {
                String id = q.optString(i);
                if (pool.byId.containsKey(id)) clean.put(id);
            }
            if (clean.length() == 0) {           // start a new rotation
                for (Card c : pool.cards) clean.put(c.id);
                st.put("flip", false);
            }
            st.put("q", clean);
            String d = today();
            if (!d.equals(st.optString("day"))) {
                st.put("day", d);
                st.put("n", 0);
            }
        } catch (Exception ignored) {
        }
        return st;
    }

    static void handle(Context ctx, String action) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(ctx);
            Pool pool = loadPool(p);
            JSONObject st = loadState(p, pool);
            try {
                JSONArray q = st.getJSONArray("q");
                String head = q.optString(0);
                if (ACTION_FLIP.equals(action)) {
                    st.put("flip", !st.optBoolean("flip"));
                } else {
                    boolean ok = ACTION_KNOW.equals(action);
                    if (!pool.fallback) appendLog(p, head, ok);
                    List<String> list = new ArrayList<String>();
                    for (int i = 1; i < q.length(); i++) list.add(q.optString(i));
                    if (!ok) list.add(Math.min(RETRY_GAP, list.size()), head);
                    JSONArray nq = new JSONArray();
                    for (String id : list) nq.put(id);
                    if (nq.length() == 0) {
                        for (Card c : pool.cards) nq.put(c.id);
                    }
                    st.put("q", nq);
                    st.put("flip", false);
                    st.put("n", st.optInt("n") + 1);
                }
            } catch (Exception ignored) {
            }
            p.edit().putString(KEY_STATE, st.toString()).commit();
        }
    }

    private static void appendLog(SharedPreferences p, String id, boolean ok) {
        JSONArray log;
        try {
            log = new JSONArray(p.getString(KEY_LOG, "[]"));
        } catch (Exception e) {
            log = new JSONArray();
        }
        try {
            JSONObject e = new JSONObject();
            e.put("id", id);
            e.put("ok", ok);
            e.put("ts", System.currentTimeMillis());
            log.put(e);
            if (log.length() > LOG_MAX) {
                JSONArray cut = new JSONArray();
                for (int i = log.length() - LOG_MAX; i < log.length(); i++) cut.put(log.get(i));
                log = cut;
            }
        } catch (Exception ignored) {
        }
        p.edit().putString(KEY_LOG, log.toString()).commit();
    }

    // ------------------------------------------------------------------ drawing

    private static float frontSize(String f, boolean flipped) {
        int n = f.length();
        float sp = n <= 4 ? 28 : n <= 8 ? 24 : n <= 14 ? 20 : 17;
        return flipped ? sp - 6 : sp;
    }

    static void render(Context ctx, AppWidgetManager mgr, int[] ids) {
        Card card;
        boolean flipped;
        int count;
        boolean fallback;
        synchronized (LOCK) {
            SharedPreferences p = prefs(ctx);
            Pool pool = loadPool(p);
            JSONObject st = loadState(p, pool);
            p.edit().putString(KEY_STATE, st.toString()).commit();
            JSONArray q = st.optJSONArray("q");
            card = pool.byId.get(q == null ? "" : q.optString(0));
            if (card == null) card = pool.cards.get(0);
            flipped = st.optBoolean("flip");
            count = st.optInt("n");
            fallback = pool.fallback;
        }

        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_review);
        rv.setTextViewText(R.id.title, "JLPT N2 복습 · 오늘 " + count + "개");
        rv.setTextViewText(R.id.type, card.t.length() > 0 ? card.t : "복습");
        rv.setTextViewText(R.id.front, card.f);
        rv.setTextViewTextSize(R.id.front, TypedValue.COMPLEX_UNIT_SP, frontSize(card.f, flipped));
        rv.setTextViewText(R.id.sub, card.s);
        rv.setTextViewText(R.id.back, card.b);
        rv.setViewVisibility(R.id.sub, flipped && card.s.length() > 0 ? View.VISIBLE : View.GONE);
        rv.setViewVisibility(R.id.back, flipped && card.b.length() > 0 ? View.VISIBLE : View.GONE);
        rv.setTextViewText(R.id.hint, EMPTY_HINT);
        rv.setViewVisibility(R.id.hint, fallback && !flipped ? View.VISIBLE : View.GONE);
        rv.setTextViewText(R.id.btn_flip, flipped ? "숨기기" : "정답");

        Intent open = new Intent(ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent openPi = PendingIntent.getActivity(ctx, 100, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.header, openPi);
        rv.setOnClickPendingIntent(R.id.hint, openPi);
        PendingIntent flipPi = broadcast(ctx, ACTION_FLIP, 101);
        rv.setOnClickPendingIntent(R.id.card, flipPi);
        rv.setOnClickPendingIntent(R.id.btn_flip, flipPi);
        rv.setOnClickPendingIntent(R.id.btn_know, broadcast(ctx, ACTION_KNOW, 102));
        rv.setOnClickPendingIntent(R.id.btn_dont, broadcast(ctx, ACTION_DONT, 103));

        mgr.updateAppWidget(ids, rv);
    }

    private static PendingIntent broadcast(Context ctx, String action, int code) {
        Intent i = new Intent(ctx, ReviewWidget.class);
        i.setAction(action);
        return PendingIntent.getBroadcast(ctx, code, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
