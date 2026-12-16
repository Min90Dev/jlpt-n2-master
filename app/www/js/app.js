/* JLPT N2 마스터 — offline single-page app */
(function () {
'use strict';
var D = window.N2;
var UNITS = D.units;
var SECS = [
  ['vocab', '어휘'], ['kanji', '한자'], ['grammar', '문법'], ['talk', '회화'],
  ['reading', '독해'], ['listen', '청해'], ['test', '테스트']
];
var STUDY_SECS = ['vocab', 'kanji', 'grammar', 'talk', 'reading', 'listen'];
var PASS = 70;
var BOX_DAYS = [0, 1, 2, 4, 7, 15, 30];
var LV_OF = function (u) { return Math.ceil(u / 15); };

/* ------------------------------------------------------------ helpers */
function $(s, el) { return (el || document).querySelector(s); }
function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function ul(s) { return esc(s).replace(/\{\{(.+?)\}\}/g, '<u>$1</u>'); }
function plain(s) { return String(s == null ? '' : s).replace(/\{\{|\}\}/g, ''); }
function paras(s) { return String(s).split('\n').filter(function (p) { return p.trim(); }).map(function (p) { return '<p>' + ul(p) + '</p>'; }).join(''); }
function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function pick(a, n) { return shuffle(a).slice(0, n); }
function today() { var d = new Date(); return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 864e5); }
function dayKey(n) { var d = new Date(n * 864e5); return d.toISOString().slice(0, 10); }
function toast(m) { var t = document.createElement('div'); t.className = 'toast'; t.textContent = m; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 1800); }
function pad2(n) { return (n < 10 ? '0' : '') + n; }

/* ------------------------------------------------------------ storage */
var Store = {
  get: function (k) { try { if (window.Android) return Android.load(k); } catch (e) { } try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: function (k, v) { try { if (window.Android) { Android.save(k, v); return; } } catch (e) { } try { localStorage.setItem(k, v); } catch (e) { } }
};
function defState() {
  return { v: 1, units: {}, srs: {}, wrong: [], days: {}, mocks: [], start: today(),
    settings: { rate: 0.95, unlockAll: false, showKo: false, hideMode: 0 } };
}
var S;
try { S = JSON.parse(Store.get('state') || 'null'); } catch (e) { S = null; }
if (!S || S.v !== 1) S = defState();
['units', 'srs', 'days', 'settings'].forEach(function (k) { if (!S[k]) S[k] = defState()[k]; });
if (!S.wrong) S.wrong = []; if (!S.mocks) S.mocks = [];
var saveT = null;
function save(now) {
  clearTimeout(saveT);
  if (now) { Store.set('state', JSON.stringify(S)); return; }
  saveT = setTimeout(function () { Store.set('state', JSON.stringify(S)); }, 500);
}
function U(u) { if (!S.units[u]) S.units[u] = { done: {} }; return S.units[u]; }
function markDay() { var k = dayKey(today()); S.days[k] = (S.days[k] || 0) + 1; }

/* ------------------------------------------------------------ progress */
function unitPassed(u) { var x = S.units[u]; return !!(x && x.test && x.test.passed); }
function unitOpen(u) { return u === 1 || S.settings.unlockAll || unitPassed(u - 1) || unitPassed(u); }
function doneCount(u) { var x = S.units[u]; if (!x) return 0; return STUDY_SECS.filter(function (s) { return x.done[s]; }).length; }
function currentUnit() { for (var u = 1; u <= 60; u++) if (!unitPassed(u)) return u; return 60; }
function streak() {
  var t = today(), n = 0;
  if (!S.days[dayKey(t)]) t--;
  while (S.days[dayKey(t)]) { n++; t--; }
  return n;
}
function levelProgress(lv) {
  var a = (lv - 1) * 15 + 1, p = 0;
  for (var u = a; u < a + 15; u++) p += unitPassed(u) ? 1 : 0;
  return p;
}

/* ------------------------------------------------------------ SRS */
function itemOf(id) {
  var p = id.split(':'), t = p[0], u = +p[1], i = +p[2], d = UNITS[u - 1];
  if (!d) return null;
  if (t === 'v') { var w = d.vocab.words[i]; return w && { id: id, t: '단어', f: w.w, s: w.r, b: w.m, e: plain(w.ex), ek: w.exk, say: w.w === w.r ? w.w : w.r }; }
  if (t === 'k') { var k = d.kanji.kanji[i]; return k && { id: id, t: '한자', f: k.k, s: [k.on, k.kun].filter(Boolean).join(' / '), b: k.m, e: k.words.map(function (x) { return x[0] + '(' + x[1] + ') ' + x[2]; }).join('  ') }; }
  if (t === 'g') { var g = d.grammar.items[i]; return g && { id: id, t: '문법', f: g.p, s: g.c, b: g.m, e: g.ex[0][0], ek: g.ex[0][1], say: g.ex[0][0] }; }
  return null;
}
function addSrs(u, sec) {
  var d = UNITS[u - 1], t = today(), list = [];
  if (sec === 'vocab') list = d.vocab.words.map(function (_, i) { return 'v:' + u + ':' + i; });
  if (sec === 'kanji') list = d.kanji.kanji.map(function (_, i) { return 'k:' + u + ':' + i; });
  if (sec === 'grammar') list = d.grammar.items.map(function (_, i) { return 'g:' + u + ':' + i; });
  list.forEach(function (id) { if (!S.srs[id]) S.srs[id] = { b: 0, due: t + 1, n: 0, w: 0 }; });
}
function grade(id, ok, half) {
  var r = S.srs[id]; if (!r) r = S.srs[id] = { b: 0, due: today(), n: 0, w: 0 };
  r.n++;
  if (ok) { r.b = Math.min(BOX_DAYS.length - 1, r.b + (half ? 0 : 1)); r.due = today() + Math.max(1, BOX_DAYS[r.b]); }
  else { r.b = 0; r.w++; r.due = today(); }
}
function dueList() {
  var t = today();
  return Object.keys(S.srs).filter(function (id) { return S.srs[id].due <= t; })
    .sort(function (a, b) { return S.srs[a].due - S.srs[b].due || S.srs[b].w - S.srs[a].w; });
}
function mergeWidgetLog() {
  if (!window.Android || !Android.takeWidgetLog) return;
  var log = [];
  try { log = JSON.parse(Android.takeWidgetLog() || '[]'); } catch (e) { }
  if (!log.length) return;
  log.forEach(function (x) { if (x && x.id && S.srs[x.id]) grade(x.id, !!x.ok); });
  markDay(); save(); pushWidget();
}
function pushWidget() {
  var ids = Object.keys(S.srs);
  if (!ids.length) { Store.set('widget_pool', '[]'); try { Android.updateWidget(); } catch (e) { } return; }
  var due = dueList();
  var rest = shuffle(ids.filter(function (id) { return due.indexOf(id) < 0; }))
    .sort(function (a, b) { return S.srs[b].w - S.srs[a].w; });
  var pool = shuffle(due.slice(0, 50)).concat(rest).slice(0, 80).map(function (id) {
    var it = itemOf(id); if (!it) return null;
    var back = it.b + (it.e ? ' · ' + it.e : '');
    return { id: id, t: it.t, f: it.f, s: it.s, b: back.slice(0, 120) };
  }).filter(Boolean);
  Store.set('widget_pool', JSON.stringify(pool));
  try { Android.updateWidget(); } catch (e) { }
}

/* ------------------------------------------------------------ TTS */
var TTS = {
  rate: function () { return S.settings.rate || 0.95; },
  ok: function () {
    if (window.Android) { try { return Android.ttsReady(); } catch (e) { return false; } }
    return !!window.speechSynthesis;
  },
  status: function () { if (window.Android) { try { return Android.ttsStatus(); } catch (e) { } return 'no_engine'; } return window.speechSynthesis ? 'ok' : 'no_engine'; },
  pitch: function (g) { return g === 'm' ? 0.82 : g === 'f' ? 1.22 : 1.0; },
  speak: function (text) {
    text = plain(text);
    if (window.Android) { try { Android.speak(text, TTS.rate(), 1.0); } catch (e) { } return; }
    if (!window.speechSynthesis) return;
    speechSynthesis.cancel(); var u = new SpeechSynthesisUtterance(text); u.lang = 'ja-JP'; u.rate = TTS.rate(); speechSynthesis.speak(u);
  },
  seq: function (lines, done) {   // lines: [[gender, text], ...]
    window.onTtsDone = function () { window.onTtsDone = null; if (done) done(); };
    var arr = lines.map(function (l) { return [TTS.pitch(l[0]), TTS.rate(), plain(l[1])]; });
    if (window.Android) { try { Android.speakSeq(JSON.stringify(arr)); } catch (e) { if (done) done(); } return; }
    if (!window.speechSynthesis) { if (done) done(); return; }
    speechSynthesis.cancel();
    arr.forEach(function (a, i) {
      var u = new SpeechSynthesisUtterance(a[2]); u.lang = 'ja-JP'; u.pitch = a[0]; u.rate = a[1];
      if (i === arr.length - 1) u.onend = function () { if (window.onTtsDone) window.onTtsDone(); };
      speechSynthesis.speak(u);
    });
  },
  stop: function () { window.onTtsDone = null; if (window.Android) { try { Android.stopTts(); } catch (e) { } } else if (window.speechSynthesis) speechSynthesis.cancel(); }
};
function ttsWarn() {
  if (TTS.ok()) return '';
  var st = TTS.status();
  if (st === 'init') return '<div class="warn">음성 엔진을 준비하고 있어요. 잠시 후 다시 눌러 주세요.</div>';
  return '<div class="warn"><b>일본어 음성을 쓸 수 없어요.</b><br>청해와 발음 듣기는 휴대폰의 일본어 음성(TTS)으로 읽어요. 설정에서 Google 음성 엔진과 일본어 음성 데이터를 받아 주세요. 그동안은 스크립트를 보며 풀 수 있어요.' +
    (window.Android ? '<div class="btns mt"><button class="btn ghost" data-act="ttsinstall">음성 데이터 받기</button><button class="btn ghost" data-act="ttsset">TTS 설정 열기</button></div>' : '') + '</div>';
}

/* ------------------------------------------------------------ router */
var main, stack = [], cur = null, tab = 'home';
function go(view, p, replace) {
  TTS.stop();
  if (cur && !replace) stack.push(cur);
  cur = { v: view, p: p || {} };
  render();
}
function back() {
  TTS.stop();
  if (!stack.length) { if (cur && cur.v !== 'home') { cur = { v: 'home', p: {} }; render(); return true; } return false; }
  cur = stack.pop(); render(); return true;
}
function goTab(t) { stack = []; cur = null; go(t); }
window.onAndroidBack = function () { if (Quiz.active && !Quiz.done) { if (!confirm('시험을 그만둘까요? 진행한 답은 저장되지 않아요.')) return true; Quiz.active = false; } return back(); };
window.onAndroidPause = function () { TTS.stop(); save(true); };
window.onAndroidResume = function () { mergeWidgetLog(); if (cur && (cur.v === 'home' || cur.v === 'review')) render(); };

function setTitle(t, showBack) {
  $('#title').textContent = t;
  $('#backBtn').style.visibility = showBack ? 'visible' : 'hidden';
}
function render() {
  var v = cur.v, p = cur.p;
  var tabFor = { home: 'home', levels: 'levels', level: 'levels', unit: 'levels', review: 'review', flash: 'review', mock: 'mock', quiz: 'mock', result: 'mock', more: 'more', wrong: 'more', search: 'more', settings: 'more', guide: 'more', stats: 'more' };
  tab = tabFor[v] || 'home';
  $$('#nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.t === tab); });
  $('#nav').style.display = (v === 'quiz' || v === 'flash') ? 'none' : 'flex';
  main.innerHTML = '';
  window.scrollTo(0, 0);
  (Views[v] || Views.home)(p);
}

/* ------------------------------------------------------------ question builders */
var KANA_DAKU = { 'か': 'が', 'き': 'ぎ', 'く': 'ぐ', 'け': 'げ', 'こ': 'ご', 'さ': 'ざ', 'し': 'じ', 'す': 'ず', 'せ': 'ぜ', 'そ': 'ぞ', 'た': 'だ', 'ち': 'ぢ', 'て': 'で', 'と': 'ど', 'は': 'ば', 'ひ': 'び', 'ふ': 'ぶ', 'へ': 'べ', 'ほ': 'ぼ' };
var DAKU_REV = {}; Object.keys(KANA_DAKU).forEach(function (k) { DAKU_REV[KANA_DAKU[k]] = k; });
var HANDAKU = { 'は': 'ぱ', 'ひ': 'ぴ', 'ふ': 'ぷ', 'へ': 'ぺ', 'ほ': 'ぽ', 'ば': 'ぱ', 'び': 'ぴ', 'ぶ': 'ぷ', 'べ': 'ぺ', 'ぼ': 'ぽ' };
var O_ROW = 'おこごそぞとどのほぼぽもよろょ', U_ROW = 'うくぐすずつぬふぶぷむゆるゅ', E_ROW = 'えけげせぜてでねへべぺめれ';
var SMALL = { 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ' };
var SOKU_OK = 'かきくけこさしすせそたちつてとぱぴぷぺぽ';
function mutations(r) {
  var out = {}, ch = r.split(''), i, s;
  function add(x) { if (x && x !== r && /^[ぁ-ゖー]+$/.test(x)) out[x] = 1; }
  for (i = 0; i < ch.length; i++) {
    var c = ch[i], nx = ch[i + 1];
    // voicing
    if (KANA_DAKU[c]) { s = ch.slice(); s[i] = KANA_DAKU[c]; add(s.join('')); }
    if (DAKU_REV[c]) { s = ch.slice(); s[i] = DAKU_REV[c]; add(s.join('')); }
    if (HANDAKU[c] && i > 0) { s = ch.slice(); s[i] = HANDAKU[c]; add(s.join('')); }
    // long vowels
    if (nx === 'う' && O_ROW.indexOf(c) >= 0) { s = ch.slice(); s.splice(i + 1, 1); add(s.join('')); }
    if (nx === 'う' && U_ROW.indexOf(c) >= 0) { s = ch.slice(); s.splice(i + 1, 1); add(s.join('')); }
    if (nx === 'い' && E_ROW.indexOf(c) >= 0) { s = ch.slice(); s.splice(i + 1, 1); add(s.join('')); }
    if (nx !== 'う' && nx !== 'い' && (O_ROW.indexOf(c) >= 0 || U_ROW.indexOf(c) >= 0) && i < ch.length - 1) { s = ch.slice(); s.splice(i + 1, 0, 'う'); add(s.join('')); }
    if (nx !== 'い' && nx !== 'う' && E_ROW.indexOf(c) >= 0 && i < ch.length - 1) { s = ch.slice(); s.splice(i + 1, 0, 'い'); add(s.join('')); }
    // sokuon
    if (c === 'っ') { s = ch.slice(); s.splice(i, 1); add(s.join('')); s = ch.slice(); s[i] = 'つ'; add(s.join('')); }
    if (i > 0 && SOKU_OK.indexOf(c) >= 0 && ch[i - 1] !== 'っ' && ch[i - 1] !== 'ん') { s = ch.slice(); s.splice(i, 0, 'っ'); add(s.join('')); }
    // small kana
    if (SMALL[c]) { s = ch.slice(); s[i] = SMALL[c]; add(s.join('')); }
    if (c === 'ん' && i < ch.length - 1) { s = ch.slice(); s.splice(i, 1); add(s.join('')); }
  }
  return Object.keys(out);
}
function kanjiReadQs(u) {
  var d = UNITS[u - 1], qs = [];
  d.vocab.words.forEach(function (w, i) {
    var m = /\{\{(.+?)\}\}/.exec(w.ex); if (!m) return;
    if (!/[一-鿿]/.test(m[1])) return;
    if (!/^[ぁ-ゖー]+$/.test(w.exr || '')) return;
    var mu = shuffle(mutations(w.exr));
    if (mu.length < 3) return;
    var opts = shuffle([w.exr].concat(mu.slice(0, 3)));
    qs.push({ kind: '漢字読み', sec: 'lang', stem: ul(w.ex), opts: opts.map(esc), a: opts.indexOf(w.exr),
      x: '「' + esc(m[1]) + '」은(는) ' + esc(w.exr) + '라고 읽어요. 뜻: ' + esc(w.m), src: 'v:' + u + ':' + i, u: u });
  });
  return qs;
}
var VT_KIND = { '文脈': '文脈規定', '言い換え': '言い換え類義', '用法': '用法', '語形成': '語形成' };
var VT_LEAD = {
  '文脈規定': '（　　）に入れるのに最もよいものを選びなさい。',
  '言い換え類義': '＿＿の言葉に意味が最も近いものを選びなさい。',
  '用法': '次の言葉の使い方として最もよいものを選びなさい。',
  '語形成': '（　　）に入れるのに最もよいものを選びなさい。',
  '漢字読み': '＿＿の言葉の読み方として最もよいものを選びなさい。',
  '表記': '＿＿の言葉を漢字で書くとき、最もよいものを選びなさい。',
  '文法形式の判断': '次の文の（　　）に入れるのに最もよいものを選びなさい。',
  '文の組み立て': '次の文の ★ に入る最もよいものを選びなさい。',
  '読解': '文章を読んで、質問に答えなさい。',
  '聴解': '話を聞いて、正しい答えを選びなさい。',
  '即時応答': '話を聞いて、最もよい返事を選びなさい。'
};
function vocabTestQs(u) {
  return UNITS[u - 1].vocab.test.map(function (t, i) {
    var k = VT_KIND[t.t] || '文脈規定';
    var stem = k === '用法' ? '<span class="gp">' + esc(t.w) + '</span>' : ul(t.s);
    return { kind: k, sec: 'lang', stem: stem, opts: t.o.map(ul), a: t.a, x: esc(t.x), u: u, key: 'vt:' + u + ':' + i };
  });
}
function kanjiTestQs(u) {
  return UNITS[u - 1].kanji.test.map(function (t, i) {
    return { kind: t.t === '表記' ? '表記' : '漢字読み', sec: 'lang', stem: ul(t.s), opts: t.o.map(esc), a: t.a, x: esc(t.x), u: u, key: 'kt:' + u + ':' + i };
  });
}
function grammarQ(u, i) {
  var g = UNITS[u - 1].grammar.items[i], q = g.q;
  return { kind: '文法形式の判断', sec: 'lang', stem: esc(q.s), opts: q.o.map(esc), a: q.a, x: '<b>' + esc(g.p) + '</b> ' + esc(g.m) + '<br>' + esc(q.x), u: u, src: 'g:' + u + ':' + i, key: 'gq:' + u + ':' + i };
}
function grammarR(u, i) {
  var g = UNITS[u - 1].grammar.items[i], r = g.r;
  var opts = shuffle(r.ch);
  var stem = '<div class="narabe">' + esc(r.pre) + '<span class="bl">＿＿</span><span class="bl">＿＿</span><span class="bl star">★</span><span class="bl">＿＿</span>' + esc(r.post) + '</div>';
  return { kind: '文の組み立て', sec: 'lang', stem: stem, opts: opts.map(esc), a: opts.indexOf(r.ch[2]),
    x: '정답 순서: ' + r.ch.map(esc).join(' → ') + '<br>' + esc(r.x), u: u, src: 'g:' + u + ':' + i, key: 'gr:' + u + ':' + i };
}
function readingQs(u) {
  var r = UNITS[u - 1].reading;
  return r.qs.map(function (q, i) {
    return { kind: '読解', sec: 'read', passage: { title: r.title, type: r.type, text: r.text, ko: r.ko, key: 'rd:' + u },
      stem: esc(q.q), opts: q.o.map(esc), a: q.a, x: esc(q.x), u: u, key: 'rq:' + u + ':' + i };
  });
}
function listenQs(u) {
  var t = UNITS[u - 1].talk, out = [];
  t.listen.forEach(function (l, i) {
    var audio = [['n', l.intro]].concat(l.script).concat([['n', l.q]]);
    out.push({ kind: '聴解', sub: l.type, sec: 'listen', audio: audio, stem: esc(l.q), opts: l.o.map(esc), a: l.a,
      x: esc(l.x), script: l.script, intro: l.intro, ko: l.ko, u: u, key: 'ls:' + u + ':' + i });
  });
  t.quick.forEach(function (q, i) {
    out.push({ kind: '即時応答', sec: 'listen', audio: [q.say], stem: '（音声を聞いて答えてください）', opts: q.o.map(esc), a: q.a,
      x: esc(q.x), script: [q.say], u: u, key: 'qk:' + u + ':' + i });
  });
  return out;
}
function unitTest(u) {
  var gs = UNITS[u - 1].grammar.items;
  var lang = pick(kanjiReadQs(u), 5)
    .concat(kanjiTestQs(u))
    .concat(vocabTestQs(u))
    .concat(gs.map(function (_, i) { return grammarQ(u, i); }))
    .concat(gs.map(function (_, i) { return grammarR(u, i); }));
  return lang.concat(readingQs(u)).concat(listenQs(u));
}
function sampleOf(arr, n) { return pick(arr, Math.min(n, arr.length)); }
function mockTest(units, cfg) {
  var kr = [], hy = [], kyomi = [], vt = { '文脈規定': [], '言い換え類義': [], '用法': [], '語形成': [] }, gq = [], gr = [];
  units.forEach(function (u) {
    kr = kr.concat(kanjiReadQs(u));
    kanjiTestQs(u).forEach(function (q) { (q.kind === '表記' ? hy : kyomi).push(q); });
    vocabTestQs(u).forEach(function (q) { vt[q.kind].push(q); });
    UNITS[u - 1].grammar.items.forEach(function (_, i) { gq.push([u, i]); gr.push([u, i]); });
  });
  var qs = sampleOf(kr.concat(kyomi), cfg.kr).concat(sampleOf(hy, cfg.hy)).concat(sampleOf(vt['語形成'], cfg.go))
    .concat(sampleOf(vt['文脈規定'], cfg.bm)).concat(sampleOf(vt['言い換え類義'], cfg.ii)).concat(sampleOf(vt['用法'], cfg.yo))
    .concat(sampleOf(gq, cfg.gq).map(function (x) { return grammarQ(x[0], x[1]); }))
    .concat(sampleOf(gr, cfg.gr).map(function (x) { return grammarR(x[0], x[1]); }));
  sampleOf(units, cfg.rd).sort(function (a, b) { return a - b; }).forEach(function (u) { qs = qs.concat(readingQs(u)); });
  var ls = [], qk = [];
  units.forEach(function (u) { listenQs(u).forEach(function (q) { (q.kind === '聴解' ? ls : qk).push(q); }); });
  return qs.concat(sampleOf(ls, cfg.ls)).concat(sampleOf(qk, cfg.qk));
}
var MOCK_LV = { kr: 6, hy: 4, go: 2, bm: 6, ii: 4, yo: 3, gq: 10, gr: 5, rd: 3, ls: 5, qk: 6 };
var MOCK_FULL = { kr: 5, hy: 5, go: 5, bm: 7, ii: 5, yo: 5, gq: 12, gr: 5, rd: 4, ls: 10, qk: 11 };

/* ------------------------------------------------------------ quiz runner */
var Quiz = { active: false };
function startQuiz(title, qs, opts) {
  Quiz = { active: true, done: false, title: title, qs: qs, ans: qs.map(function () { return -1; }), i: 0, t0: Date.now(), opts: opts || {} };
  go('quiz', {});
}
var SEC_NAME = { lang: '언어지식(문자·어휘·문법)', read: '독해', listen: '청해' };
function passageHtml(p, showKo) {
  return '<div class="card passage"><div class="row"><span class="chip acc">' + esc(p.type) + '</span><b class="sp">' + esc(p.title) + '</b></div>' +
    '<div class="mt">' + paras(p.text) + '</div>' + (showKo ? '<div class="ko-tr mt">' + paras(p.ko) + '</div>' : '') + '</div>';
}
function audioBox(q, idAttr) {
  return ttsWarn() + '<div class="audio"><button data-act="play" ' + (idAttr || '') + '>▶</button><div class="sp"><b>' + esc(q.sub || q.kind) + '</b><div class="small" style="color:#c7d2fe">버튼을 눌러 음성을 들으세요. 여러 번 들을 수 있어요.</div></div></div>';
}
function scriptHtml(q) {
  var h = (q.intro ? '<div class="small muted">' + esc(q.intro) + '</div>' : '') + q.script.map(function (l) {
    return '<div class="line"><div class="who ' + l[0] + '">' + (l[0] === 'm' ? '男' : l[0] === 'f' ? '女' : '') + '</div><div class="ja">' + esc(l[1]) + '</div></div>';
  }).join('');
  if (q.ko) h += '<div class="expl">' + esc(q.ko) + '</div>';
  return h;
}
function qBody(q, chosen, reveal) {
  var h = '<div class="kind">' + esc(q.kind) + (q.sub && q.sub !== q.kind ? ' · ' + esc(q.sub) : '') + '</div>' +
    '<div class="muted small">' + esc(VT_LEAD[q.kind] || '') + '</div>';
  h += '<div class="q"><div class="stem">' + q.stem + '</div>';
  q.opts.forEach(function (o, i) {
    var c = 'opt';
    if (reveal) { if (i === q.a) c += ' ok'; else if (i === chosen) c += ' ng'; }
    else if (i === chosen) c += ' sel';
    h += '<button class="' + c + '" data-opt="' + i + '"><span class="no">' + (i + 1) + '</span><span>' + o + '</span></button>';
  });
  h += '</div>';
  if (reveal) {
    h += '<div class="expl ' + (chosen === q.a ? 'ok' : 'ng') + '"><b>' + (chosen === q.a ? '정답이에요' : '정답은 ' + (q.a + 1) + '번') + '</b><br>' + q.x + '</div>';
    if (q.script) h += '<details class="mt"><summary>스크립트 보기</summary>' + scriptHtml(q) + '</details>';
  }
  return h;
}
function bindAudio(root, q) {
  $$('[data-act=play]', root).forEach(function (b) {
    b.onclick = function () { b.textContent = '■'; TTS.seq(q.audio, function () { b.textContent = '▶'; }); };
  });
  bindCommon(root);
}
function bindCommon(root) {
  $$('[data-act=ttsinstall]', root).forEach(function (b) { b.onclick = function () { try { Android.installTtsData(); } catch (e) { } }; });
  $$('[data-act=ttsset]', root).forEach(function (b) { b.onclick = function () { try { Android.openTtsSettings(); } catch (e) { } }; });
  $$('[data-say]', root).forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); TTS.speak(b.getAttribute('data-say')); }; });
}

/* ------------------------------------------------------------ views */
var Views = {};
Views.home = function () {
  setTitle('JLPT N2 마스터', false);
  var cu = currentUnit(), d = UNITS[cu - 1], lv = LV_OF(cu), dc = doneCount(cu);
  var passed = 0; for (var u = 1; u <= 60; u++) if (unitPassed(u)) passed++;
  var due = dueList().length, learned = Object.keys(S.srs).length;
  var h = '<div class="card hero"><div class="sub small">' + esc(D.levels[lv - 1].name) + ' · Day ' + cu + ' / 60</div>' +
    '<div class="h2" style="margin:2px 0 4px">유닛 ' + cu + ' · ' + esc(d.theme) + '</div>' +
    '<div class="sub small" style="margin-bottom:10px">문법: ' + d.grammar.items.map(function (g) { return esc(g.p); }).join(' · ') + '</div>' +
    '<div class="bar"><i style="width:' + Math.round(dc / 6 * 100) + '%"></i></div><div class="sub small" style="margin:4px 0 12px">오늘 학습 ' + dc + ' / 6 영역' + (unitPassed(cu) ? ' · 테스트 통과' : '') + '</div>' +
    '<button class="btn acc w" data-go="unit" data-u="' + cu + '">' + (dc ? '이어서 학습하기' : '오늘의 유닛 시작') + '</button></div>';
  h += '<div class="card hero" style="background:linear-gradient(135deg,#1e1b4b,#312e81)"><div class="stat">' +
    '<div><b>' + streak() + '</b><span>연속 학습일</span></div><div><b>' + passed + '</b><span>통과한 유닛</span></div><div><b>' + learned + '</b><span>익힌 항목</span></div></div></div>';
  h += '<div class="card"><div class="row"><div class="sp"><div class="h3" style="margin:0">오늘의 복습</div><div class="muted">' +
    (learned ? '복습할 카드 ' + due + '개' : '유닛의 어휘·한자·문법을 마치면 복습 카드가 생겨요') + '</div></div>' +
    '<button class="btn ' + (due ? '' : 'ghost') + '" data-go="review">복습</button></div></div>';
  h += '<div class="card"><div class="h3" style="margin-top:0">레벨 진도</div>';
  D.levels.forEach(function (L) {
    var p = levelProgress(L.id);
    h += '<div class="row" style="margin:8px 0" data-go="level" data-lv="' + L.id + '"><div class="lv-badge lv' + L.id + '">' + L.id + '</div><div class="sp"><div class="row"><b>' + esc(L.name) + '</b><span class="sp"></span><span class="muted small">' + p + '/15</span></div><div class="bar"><i style="width:' + (p / 15 * 100) + '%"></i></div></div></div>';
  });
  h += '</div>';
  h += '<div class="btns"><button class="btn line" data-go="mock">모의고사</button><button class="btn line" data-go="wrong">오답노트 ' + S.wrong.length + '</button></div>';
  main.innerHTML = h;
  bindGo(main);
};
Views.levels = function () {
  setTitle('학습', false);
  var h = '';
  D.levels.forEach(function (L) {
    var p = levelProgress(L.id);
    h += '<div class="card" data-go="level" data-lv="' + L.id + '"><div class="row"><div class="lv-badge lv' + L.id + '">' + L.id + '</div><div class="sp"><div class="h2" style="margin:0">' + esc(L.name) + '</div><div class="muted">' + esc(L.desc) + ' · 유닛 ' + L.units[0] + '–' + L.units[1] + '</div></div><b>' + p + '/15</b></div><div class="bar mt"><i style="width:' + (p / 15 * 100) + '%"></i></div></div>';
  });
  h += '<div class="card muted small">하루 한 유닛씩: 어휘 20 · 한자 8 · 문법 4 · 회화 · 독해 · 청해를 학습하고 실전형 단원 테스트에서 ' + PASS + '점 이상이면 다음 유닛이 열려요. 60일이면 N2 범위를 한 바퀴 돌 수 있어요.</div>';
  main.innerHTML = h; bindGo(main);
};
Views.level = function (p) {
  var L = D.levels[p.lv - 1];
  setTitle(L.name + ' 레벨', true);
  var h = '<div class="card"><div class="row"><div class="lv-badge lv' + L.id + '">' + L.id + '</div><div class="sp"><b>' + esc(L.name) + '</b><div class="muted small">' + esc(L.desc) + '</div></div><button class="btn ghost" data-act="lvmock">레벨 모의고사</button></div></div><div class="card list">';
  for (var u = L.units[0]; u <= L.units[1]; u++) {
    var open = unitOpen(u), x = S.units[u], dc = doneCount(u), dots = '';
    for (var i = 0; i < 6; i++) dots += '<i class="' + (x && x.done[STUDY_SECS[i]] ? 'on' : '') + '"></i>';
    h += '<div class="it ' + (open ? '' : 'lock') + (unitPassed(u) ? ' passed' : '') + '" data-u="' + u + '"><div class="n">' + (open ? u : '🔒') + '</div><div class="sp"><b>' + esc(UNITS[u - 1].theme) + '</b><div class="dots">' + dots + '</div></div>' +
      (x && x.test ? '<span class="chip ' + (x.test.passed ? 'ok' : 'ng') + '">' + x.test.best + '점</span>' : '') + '</div>';
  }
  h += '</div>';
  main.innerHTML = h;
  $$('.it', main).forEach(function (el) {
    el.onclick = function () { var u = +el.dataset.u; if (!unitOpen(u)) { toast('앞 유닛 테스트를 ' + PASS + '점 이상 통과하면 열려요'); return; } go('unit', { u: u }); };
  });
  $('[data-act=lvmock]', main).onclick = function () {
    var us = []; for (var u = L.units[0]; u <= L.units[1]; u++) us.push(u);
    startQuiz(L.name + ' 레벨 모의고사', mockTest(us, MOCK_LV), { mock: 'lv' + L.id });
  };
};

Views.unit = function (p) {
  var u = p.u, d = UNITS[u - 1], sec = p.sec || firstTodo(u), x = U(u);
  cur.p.sec = sec;
  setTitle('유닛 ' + u + ' · ' + d.theme, true);
  var h = '<div class="tabs">' + SECS.map(function (s) {
    var c = (s[0] === sec ? 'on' : '') + (x.done[s[0]] || (s[0] === 'test' && unitPassed(u)) ? ' done' : '');
    return '<button class="' + c + '" data-sec="' + s[0] + '">' + (x.done[s[0]] || (s[0] === 'test' && unitPassed(u)) ? '✓ ' : '') + s[1] + '</button>';
  }).join('') + '</div><div id="secBody"></div>';
  main.innerHTML = h;
  $$('.tabs button', main).forEach(function (b) { b.onclick = function () { TTS.stop(); cur.p.sec = b.dataset.sec; render(); }; });
  var on = $('.tabs .on', main); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
  Sec[sec]($('#secBody'), u, d);
};
function firstTodo(u) { var x = S.units[u]; if (!x) return 'vocab'; for (var i = 0; i < STUDY_SECS.length; i++) if (!x.done[STUDY_SECS[i]]) return STUDY_SECS[i]; return 'test'; }
function doneBtn(u, sec) {
  var x = U(u);
  return '<button class="btn w ' + (x.done[sec] ? 'ghost' : 'ok') + ' mt" data-act="done">' + (x.done[sec] ? '✓ 학습 완료 · 다음 영역으로' : '이 영역 학습 완료 ✓') + '</button>';
}
function bindDone(root, u, sec) {
  var b = $('[data-act=done]', root); if (!b) return;
  b.onclick = function () {
    var x = U(u);
    if (!x.done[sec]) { x.done[sec] = Date.now(); addSrs(u, sec); markDay(); save(); pushWidget(); toast('학습 완료! 복습 카드에 추가했어요'); }
    var i = SECS.map(function (s) { return s[0]; }).indexOf(sec);
    cur.p.sec = SECS[Math.min(i + 1, SECS.length - 1)][0]; render();
  };
}
function inlineQ(root, q, onAns) {
  var box = document.createElement('div'); root.appendChild(box);
  function draw(ch) {
    box.innerHTML = qBody(q, ch, ch >= 0);
    if (ch < 0) $$('[data-opt]', box).forEach(function (b) { b.onclick = function () { var c = +b.dataset.opt; draw(c); if (onAns) onAns(c === q.a, q, c); }; });
    if (q.audio) bindAudio(box, q); else bindCommon(box);
  }
  draw(-1);
  return box;
}
function recordWrong(q, ch) {
  if (ch === q.a || !q.key) return;
  S.wrong = S.wrong.filter(function (w) { return w.key !== q.key; });
  S.wrong.unshift({ key: q.key, u: q.u, kind: q.kind, ts: Date.now(), q: slimQ(q), ch: ch });
  if (S.wrong.length > 200) S.wrong.length = 200;
}
function slimQ(q) { var o = {}; for (var k in q) if (k !== 'passage') o[k] = q[k]; if (q.passage) o.passage = q.passage; return o; }

var Sec = {};
Sec.vocab = function (el, u, d) {
  var hm = S.settings.hideMode || 0;
  var h = '<div class="card"><div class="row"><div class="sp"><b>어휘 ' + d.vocab.words.length + '개</b><div class="muted small">주제: ' + esc(d.theme) + '</div></div>' +
    '<button class="btn ghost" data-act="hide">' + ['가리기: 없음', '뜻 가리기', '읽기 가리기'][hm] + '</button></div></div><div class="card ' + ['', 'hid', 'hidr'][hm] + '">';
  d.vocab.words.forEach(function (w) {
    h += '<div class="word"><div class="sp"><div class="row" style="gap:8px;align-items:baseline;flex-wrap:wrap"><span class="w">' + esc(w.w) + '</span><span class="r">' + (w.r !== w.w ? esc(w.r) : '') + '</span><span class="chip">' + esc(w.pos) + '</span></div>' +
      '<div class="m">' + esc(w.m) + '</div><div class="ex">' + ul(w.ex) + '</div><div class="exk">' + esc(w.exk) + '</div></div>' +
      '<button class="say" data-say="' + esc(w.r) + '">🔊</button></div>';
  });
  h += '</div><div class="card"><b>단어 확인 퀴즈</b><div class="muted small">漢字読み 실전형 5문항 (정답 위치·오답은 매번 바뀌어요)</div><div id="vq"></div></div>' + doneBtn(u, 'vocab');
  el.innerHTML = h;
  $('[data-act=hide]', el).onclick = function () { S.settings.hideMode = (hm + 1) % 3; save(); render(); };
  $$('.hid .word, .hidr .word', el).forEach(function (w) { w.onclick = function () { w.classList.toggle('peek'); w.style.filter = ''; $$('.r,.m,.exk', w).forEach(function (x) { x.style.filter = x.style.filter ? '' : 'none'; }); }; });
  var vq = $('#vq', el);
  pick(kanjiReadQs(u), 5).forEach(function (q) { inlineQ(vq, q, function (ok, q, c) { if (!ok) { recordWrong(q, c); if (q.src) grade(q.src, false); save(); } }); });
  bindCommon(el); bindDone(el, u, 'vocab');
};
Sec.kanji = function (el, u, d) {
  var h = '<div class="card"><b>한자 ' + d.kanji.kanji.length + '자</b><div class="muted small">음독은 가타카나, 훈독은 히라가나 (- 뒤는 오쿠리가나)</div></div><div class="card">';
  d.kanji.kanji.forEach(function (k) {
    h += '<div class="kj"><div class="big">' + esc(k.k) + '</div><div class="sp"><div><b style="font-size:16px">' + esc(k.m) + '</b></div>' +
      '<div class="kv"><b>音</b>' + (esc(k.on) || '—') + '</div><div class="kv"><b>訓</b>' + (esc(k.kun) || '—') + '</div>' +
      k.words.map(function (w) { return '<div class="row small" style="gap:6px"><span style="font-size:15px">' + esc(w[0]) + '</span><span style="color:var(--pri)">' + esc(w[1]) + '</span><span class="muted">' + esc(w[2]) + '</span><button class="say" style="width:26px;height:26px;font-size:11px" data-say="' + esc(w[1]) + '">🔊</button></div>'; }).join('') +
      '</div></div>';
  });
  h += '</div><div class="card"><b>한자 실전 문제</b><div class="muted small">表記 · 漢字読み</div><div id="kq"></div></div>' + doneBtn(u, 'kanji');
  el.innerHTML = h;
  var kq = $('#kq', el);
  kanjiTestQs(u).forEach(function (q) { inlineQ(kq, q, function (ok, q, c) { if (!ok) { recordWrong(q, c); save(); } }); });
  bindCommon(el); bindDone(el, u, 'kanji');
};
Sec.grammar = function (el, u, d) {
  var h = '';
  d.grammar.items.forEach(function (g, i) {
    h += '<div class="card"><div class="muted small">문법 ' + (i + 1) + ' / 4</div><div class="gp">' + esc(g.p) + '</div><div style="font-weight:700">' + esc(g.m) + '</div>' +
      '<div class="conn">접속: ' + esc(g.c) + '</div><div style="font-size:15px">' + esc(g.e) + '</div><div class="h3">예문</div>' +
      g.ex.map(function (e) { return '<div class="ex1"><div class="sp"><div class="ja">' + esc(e[0]) + '</div><div class="ko">' + esc(e[1]) + '</div></div><button class="say" data-say="' + esc(e[0]) + '">🔊</button></div>'; }).join('') +
      '<div class="h3">실전 연습</div><div class="gq" data-i="' + i + '"></div></div>';
  });
  el.innerHTML = h + doneBtn(u, 'grammar');
  $$('.gq', el).forEach(function (box) {
    var i = +box.dataset.i;
    [grammarQ(u, i), grammarR(u, i)].forEach(function (q) { inlineQ(box, q, function (ok, q, c) { if (!ok) { recordWrong(q, c); if (q.src) grade(q.src, false); save(); } }); });
  });
  bindCommon(el); bindDone(el, u, 'grammar');
};
Sec.talk = function (el, u, d) {
  var c = d.talk.conv, showKo = S.settings.showKo;
  var h = ttsWarn() + '<div class="card"><div class="h2" style="margin-top:0">' + esc(c.title) + '</div><div class="muted">' + esc(c.scene) + '</div>' +
    '<div class="btns mt"><button class="btn" data-act="playall">▶ 전체 듣기</button><button class="btn ghost" data-act="ko">' + (showKo ? '번역 숨기기' : '번역 보기') + '</button></div></div><div class="card">';
  c.lines.forEach(function (l, i) {
    h += '<div class="line" data-i="' + i + '"><div class="who ' + l[1] + '">' + esc(l[0]) + '</div><div class="sp"><div class="ja">' + esc(l[2]) + '</div>' + (showKo ? '<div class="ko">' + esc(l[3]) + '</div>' : '') + '</div></div>';
  });
  h += '</div><div class="card"><div class="h3" style="margin-top:0">표현 포인트</div>' + c.points.map(function (pt) { return '<div class="ex1"><div><b>' + esc(pt[0]) + '</b><div class="ko" style="font-size:14px">' + esc(pt[1]) + '</div></div></div>'; }).join('') + '</div>' + doneBtn(u, 'talk');
  el.innerHTML = h;
  $('[data-act=ko]', el).onclick = function () { S.settings.showKo = !showKo; save(); render(); };
  $('[data-act=playall]', el).onclick = function () { TTS.seq(c.lines.map(function (l) { return [l[1], l[2]]; })); };
  $$('.line', el).forEach(function (ln) { ln.onclick = function () { var l = c.lines[+ln.dataset.i]; $$('.line', el).forEach(function (x) { x.classList.remove('playing'); }); ln.classList.add('playing'); TTS.seq([[l[1], l[2]]], function () { ln.classList.remove('playing'); }); }; });
  bindCommon(el); bindDone(el, u, 'talk');
};
Sec.reading = function (el, u, d) {
  var r = d.reading, showKo = false;
  function draw() {
    var h = passageHtml(r, showKo) + '<div class="btns" style="margin-bottom:12px"><button class="btn ghost" data-act="ko">' + (showKo ? '번역 숨기기' : '전체 번역 보기') + '</button></div>' +
      '<div class="card"><div class="h3" style="margin-top:0">핵심 어휘</div>' + r.voc.map(function (v) { return '<div class="row small" style="gap:8px;padding:3px 0"><b style="font-size:15px">' + esc(v[0]) + '</b><span style="color:var(--pri)">' + esc(v[1]) + '</span><span class="muted">' + esc(v[2]) + '</span></div>'; }).join('') + '</div>' +
      '<div class="card"><div class="h3" style="margin-top:0">문제</div><div id="rq"></div></div>' + doneBtn(u, 'reading');
    el.innerHTML = h;
    $('[data-act=ko]', el).onclick = function () { showKo = !showKo; draw(); };
    var rq = $('#rq', el);
    readingQs(u).forEach(function (q) { q.passage = null; inlineQ(rq, q, function (ok, q2, c) { if (!ok) { q.passage = { title: r.title, type: r.type, text: r.text, ko: r.ko }; recordWrong(q, c); save(); } }); });
    bindDone(el, u, 'reading');
  }
  draw();
};
Sec.listen = function (el, u, d) {
  el.innerHTML = '<div class="card muted small">실제 N2 청해처럼 상황 설명 → 대화 → 질문 순서로 들려줘요. 먼저 듣고 답을 고른 뒤 스크립트와 번역을 확인하세요.</div><div id="lq"></div>' + doneBtn(u, 'listen');
  var lq = $('#lq', el);
  listenQs(u).forEach(function (q, i) {
    var c = document.createElement('div'); c.className = 'card'; lq.appendChild(c);
    c.innerHTML = (i === 0 || q.kind === '即時応答' && i === d.talk.listen.length ? '' : '') + audioBox(q);
    inlineQ(c, q, function (ok, q, ch) { if (!ok) { recordWrong(q, ch); save(); } });
    bindAudio(c, q);
  });
  bindDone(el, u, 'listen');
};
Sec.test = function (el, u, d) {
  var x = U(u), n = unitTest(u).length;
  var notDone = STUDY_SECS.filter(function (s) { return !x.done[s]; }).map(function (s) { return SECS.filter(function (z) { return z[0] === s; })[0][1]; });
  var h = '<div class="card center"><div class="h2">유닛 ' + u + ' 실전 테스트</div><div class="muted">JLPT N2 형식 ' + n + '문항 · 문자·어휘 / 문법 / 독해 / 청해</div>' +
    (x.test ? '<div class="mt"><span class="chip ' + (x.test.passed ? 'ok' : 'ng') + '">최고 ' + x.test.best + '점</span><span class="chip">' + x.test.tries + '회 응시</span></div>' : '') +
    '<div class="muted small mt">' + PASS + '점 이상이면 통과하고 다음 유닛이 열려요.</div>' +
    (notDone.length ? '<div class="warn mt" style="text-align:left">아직 학습하지 않은 영역: ' + notDone.join(', ') + '. 먼저 학습하면 더 좋아요.</div>' : '') +
    '<button class="btn w mt" data-act="start">테스트 시작</button></div>' +
    '<div class="card small muted"><b>구성</b><br>漢字読み 5+2 · 表記 3 · 文脈規定 4 · 言い換え類義 2 · 用法 2 · 語形成 1 · 文法形式の判断 4 · 文の組み立て 4 · 読解 ' + d.reading.qs.length + ' · 聴解 ' + d.talk.listen.length + ' · 即時応答 ' + d.talk.quick.length + '</div>';
  el.innerHTML = h;
  $('[data-act=start]', el).onclick = function () { startQuiz('유닛 ' + u + ' 테스트', unitTest(u), { unit: u }); };
};

Views.quiz = function () {
  var Q = Quiz;
  if (!Q.active) { back(); return; }
  var q = Q.qs[Q.i], n = Q.qs.length;
  setTitle(Q.title, true);
  var h = '<div class="row small muted" style="margin-bottom:6px"><span>' + (Q.i + 1) + ' / ' + n + '</span><span class="sp"></span><span>' + esc(SEC_NAME[q.sec]) + '</span></div><div class="bar" style="margin-bottom:12px"><i style="width:' + ((Q.i + 1) / n * 100) + '%"></i></div>';
  if (q.passage) h += '<details ' + (Q.lastPassage === q.passage.key ? '' : 'open') + '><summary>지문 ' + (Q.lastPassage === q.passage.key ? '다시 보기' : '') + '</summary>' + passageHtml(q.passage, false) + '</details>';
  if (q.audio) h += audioBox(q);
  h += '<div class="card" id="qc"></div><div class="btns"><button class="btn line" data-act="prev" ' + (Q.i ? '' : 'disabled') + '>이전</button><button class="btn" data-act="next">' + (Q.i === n - 1 ? '채점하기' : '다음') + '</button></div>';
  main.innerHTML = h;
  if (q.passage) Q.lastPassage = q.passage.key;
  var qc = $('#qc', main);
  function draw() {
    qc.innerHTML = qBody(q, Q.ans[Q.i], false);
    $$('[data-opt]', qc).forEach(function (b) { b.onclick = function () { Q.ans[Q.i] = +b.dataset.opt; draw(); }; });
  }
  draw();
  if (q.audio) bindAudio(main, q); else bindCommon(main);
  $('[data-act=prev]', main).onclick = function () { TTS.stop(); if (Q.i) { Q.i--; render(); } };
  $('[data-act=next]', main).onclick = function () {
    TTS.stop();
    if (Q.i < n - 1) { Q.i++; render(); return; }
    var left = Q.ans.filter(function (a) { return a < 0; }).length;
    if (left && !confirm('안 푼 문제가 ' + left + '개 있어요. 채점할까요?')) return;
    finishQuiz();
  };
};
function finishQuiz() {
  var Q = Quiz, by = { lang: [0, 0], read: [0, 0], listen: [0, 0] }, ok = 0;
  Q.qs.forEach(function (q, i) {
    var c = Q.ans[i] === q.a; by[q.sec][1]++; if (c) { by[q.sec][0]++; ok++; }
    if (!c) recordWrong(q, Q.ans[i]);
    if (q.src) grade(q.src, c);
  });
  Q.done = true; Q.active = false;
  var score = Math.round(ok / Q.qs.length * 100);
  var sec60 = {}; Object.keys(by).forEach(function (k) { sec60[k] = by[k][1] ? Math.round(by[k][0] / by[k][1] * 60) : 0; });
  var total = sec60.lang + sec60.read + sec60.listen;
  Q.result = { ok: ok, n: Q.qs.length, score: score, by: by, sec60: sec60, total: total, sec: Math.round((Date.now() - Q.t0) / 1000) };
  if (Q.opts.unit) {
    var x = U(Q.opts.unit), was = unitPassed(Q.opts.unit);
    x.test = x.test || { best: 0, tries: 0, passed: false };
    x.test.tries++; x.test.last = score; x.test.best = Math.max(x.test.best, score);
    if (score >= PASS) x.test.passed = true;
    Q.result.newPass = !was && x.test.passed;
  }
  if (Q.opts.mock) { S.mocks.unshift({ id: Q.opts.mock, title: Q.title, ts: Date.now(), score: score, total: total }); if (S.mocks.length > 50) S.mocks.length = 50; }
  markDay(); save(); pushWidget();
  cur = { v: 'result', p: {} }; render();
}
Views.result = function () {
  var Q = Quiz, R = Q.result;
  if (!R) { goTab('home'); return; }
  setTitle(Q.title + ' 결과', true);
  var pass = Q.opts.unit ? R.score >= PASS : (R.total >= 90 && R.sec60.lang >= 19 && R.sec60.read >= 19 && R.sec60.listen >= 19);
  var h = '<div class="card center"><div class="muted">' + R.ok + ' / ' + R.n + ' 정답 · ' + Math.floor(R.sec / 60) + '분 ' + (R.sec % 60) + '초</div><div class="big-score" style="color:' + (pass ? 'var(--ok)' : 'var(--ng)') + '">' + R.score + '점</div>' +
    '<div class="h2">' + (Q.opts.unit ? (pass ? (R.newPass ? '통과! 다음 유닛이 열렸어요' : '통과했어요') : PASS + '점 이상이면 통과예요') : (pass ? '합격권이에요 (추정)' : '조금 더 힘내요 (추정 불합격)')) + '</div></div>';
  h += '<div class="card"><div class="h3" style="margin-top:0">영역별 결과</div>';
  Object.keys(R.by).forEach(function (k) {
    var b = R.by[k]; if (!b[1]) return;
    h += '<div class="sec-score"><span>' + SEC_NAME[k] + '</span><b>' + b[0] + '/' + b[1] + ' · ' + R.sec60[k] + '/60</b></div>';
  });
  h += '<div class="sec-score"><span>환산 총점</span><b>' + R.total + ' / 180</b></div><div class="muted small mt">실제 N2는 180점 만점에 90점 이상, 영역별 19점 이상이면 합격이에요. 여기 점수는 정답률을 단순 환산한 추정치예요.</div></div>';
  h += '<div class="card"><div class="h3" style="margin-top:0">문제 다시 보기</div><div id="rv"></div></div>';
  h += '<div class="btns">' + (Q.opts.unit ? (R.newPass || pass ? '<button class="btn" data-act="nextunit">다음 유닛</button>' : '<button class="btn" data-act="retry">다시 풀기</button>') : '<button class="btn" data-act="retry">새 문제로 다시</button>') + '<button class="btn line" data-act="home">홈으로</button></div>';
  main.innerHTML = h;
  var rv = $('#rv', main);
  Q.qs.forEach(function (q, i) {
    var d = document.createElement('details'); var okq = Q.ans[i] === q.a;
    d.innerHTML = '<summary><span class="chip ' + (okq ? 'ok' : 'ng') + '">' + (okq ? 'O' : 'X') + '</span>' + (i + 1) + '. ' + esc(q.kind) + '</summary>' + (q.passage ? '<details><summary>지문</summary>' + passageHtml(q.passage, true) + '</details>' : '') + qBody(q, Q.ans[i], true);
    rv.appendChild(d); bindCommon(d);
  });
  var b;
  if ((b = $('[data-act=nextunit]', main))) b.onclick = function () { stack = []; cur = null; go('unit', { u: Math.min(60, Q.opts.unit + 1), sec: 'vocab' }); };
  if ((b = $('[data-act=retry]', main))) b.onclick = function () {
    if (Q.opts.unit) startQuiz(Q.title, unitTest(Q.opts.unit), Q.opts);
    else Views.mock.start(Q.opts.mock);
  };
  $('[data-act=home]', main).onclick = function () { goTab('home'); };
};

Views.review = function () {
  setTitle('복습', false);
  var due = dueList(), all = Object.keys(S.srs);
  var cnt = { '단어': 0, '한자': 0, '문법': 0 };
  due.forEach(function (id) { cnt[{ v: '단어', k: '한자', g: '문법' }[id[0]]]++; });
  var boxes = [0, 0, 0, 0, 0, 0, 0]; all.forEach(function (id) { boxes[S.srs[id].b]++; });
  var h = '<div class="card hero"><div class="sub small">간격 반복(SRS) 복습</div><div class="h2" style="margin:2px 0 10px">오늘 복습할 카드 ' + due.length + '개</div>' +
    '<div class="stat"><div><b>' + cnt['단어'] + '</b><span>단어</span></div><div><b>' + cnt['한자'] + '</b><span>한자</span></div><div><b>' + cnt['문법'] + '</b><span>문법</span></div></div>' +
    '<button class="btn acc w mt" data-act="go" ' + (due.length ? '' : 'disabled') + '>복습 시작 (최대 30장)</button></div>';
  h += '<div class="card"><div class="h3" style="margin-top:0">기억 단계</div><div class="muted small">알아요를 누를수록 다음 복습까지 간격이 1→2→4→7→15→30일로 늘어나요.</div>' +
    boxes.map(function (b, i) { return '<div class="row small" style="margin:5px 0"><span style="width:62px">' + (i === 0 ? '새/틀림' : i + '단계') + '</span><div class="bar sp"><i style="width:' + (all.length ? b / all.length * 100 : 0) + '%"></i></div><span style="width:34px;text-align:right">' + b + '</span></div>'; }).join('') + '</div>';
  h += '<div class="card"><div class="row"><div class="sp"><b>자유 복습</b><div class="muted small">익힌 카드 ' + all.length + '개 중 무작위 20장</div></div><button class="btn ghost" data-act="free" ' + (all.length ? '' : 'disabled') + '>시작</button></div></div>';
  h += '<div class="card muted small"><b>홈 화면 위젯</b><br>홈 화면을 길게 누르고 위젯 → "JLPT N2 마스터"를 추가하면, 앱을 열지 않아도 복습 카드를 넘기며 알아요/몰라요로 복습할 수 있어요. 위젯 결과는 앱을 열 때 복습 기록에 합쳐져요.</div>';
  main.innerHTML = h;
  $('[data-act=go]', main).onclick = function () { go('flash', { ids: due.slice(0, 30), srs: true }); };
  $('[data-act=free]', main).onclick = function () { go('flash', { ids: pick(all, 20), srs: false }); };
};
Views.flash = function (p) {
  if (!p.q) { p.q = p.ids.slice(); p.i = 0; p.ok = 0; p.ng = 0; }
  setTitle('복습 카드', true);
  if (!p.q.length) {
    main.innerHTML = '<div class="card center"><div class="h2">복습 끝!</div><div class="big-score">' + p.ok + ' / ' + (p.ok + p.ng) + '</div><div class="muted">알아요 ' + p.ok + ' · 몰라요 ' + p.ng + '</div><button class="btn w mt" data-act="b">돌아가기</button></div>';
    $('[data-act=b]', main).onclick = function () { back(); };
    markDay(); save(); pushWidget(); return;
  }
  var id = p.q[0], it = itemOf(id), flip = false;
  function draw() {
    var h = '<div class="muted small center">남은 카드 ' + p.q.length + '장</div><div class="card flash" id="fc"><span class="chip">' + it.t + '</span><div class="f ' + (it.t === '문법' ? 'g' : '') + '">' + esc(it.f) + '</div>';
    if (flip) h += '<div class="s">' + esc(it.s) + '</div><div class="b"><b>' + esc(it.b) + '</b></div>' + (it.e ? '<div class="e">' + esc(it.e) + (it.ek ? '<br>' + esc(it.ek) : '') + '</div>' : '') + (it.say ? '<button class="say mt" data-say="' + esc(it.say) + '">🔊</button>' : '');
    else h += '<div class="muted small mt">떠올려 본 뒤 카드를 누르세요</div>';
    h += '</div>';
    h += flip ? '<div class="btns"><button class="btn ng" data-g="0">몰라요</button><button class="btn line" data-g="1">애매해요</button><button class="btn ok" data-g="2">알아요</button></div>' : '<button class="btn w" data-act="flip">정답 보기</button>';
    main.innerHTML = h;
    bindCommon(main);
    $('#fc').onclick = function () { if (!flip) { flip = true; draw(); } };
    var f = $('[data-act=flip]', main); if (f) f.onclick = function () { flip = true; draw(); };
    $$('[data-g]', main).forEach(function (b) {
      b.onclick = function () {
        var g = +b.dataset.g; p.q.shift();
        if (p.srs || g === 0) grade(id, g > 0, g === 1);
        if (g === 0) { p.ng++; if (p.q.length > 3) p.q.splice(3, 0, id); else p.q.push(id); } else p.ok++;
        save(); Views.flash(p);
      };
    });
  }
  draw();
};

Views.mock = function () {
  setTitle('모의고사', false);
  var h = '<div class="card hero"><div class="h2" style="margin-top:0">N2 종합 모의고사</div><div class="sub small">60유닛 전체에서 실제 시험 구성 비율로 출제 (약 ' + countMock(MOCK_FULL) + '문항). 매번 새로 섞여요.</div><button class="btn acc w mt" data-m="full">종합 모의고사 시작</button></div>';
  h += '<div class="card"><div class="h3" style="margin-top:0">레벨 모의고사</div>';
  D.levels.forEach(function (L) { h += '<div class="row" style="margin:8px 0"><div class="lv-badge lv' + L.id + '">' + L.id + '</div><div class="sp"><b>' + esc(L.name) + '</b><div class="muted small">유닛 ' + L.units[0] + '–' + L.units[1] + ' · 약 ' + countMock(MOCK_LV) + '문항</div></div><button class="btn ghost" data-m="lv' + L.id + '">시작</button></div>'; });
  h += '</div><div class="card"><div class="h3" style="margin-top:0">영역 집중 훈련</div><div class="btns">' +
    '<button class="btn line" data-m="t:lang">문자·어휘·문법 30</button><button class="btn line" data-m="t:read">독해 5지문</button><button class="btn line" data-m="t:listen">청해 15</button></div><div class="muted small mt">지금까지 연 유닛 범위에서 출제해요.</div></div>';
  if (S.mocks.length) {
    h += '<div class="card"><div class="h3" style="margin-top:0">최근 기록</div>' + S.mocks.slice(0, 10).map(function (m) { var d = new Date(m.ts); return '<div class="sec-score"><span>' + esc(m.title) + ' <span class="muted small">' + (d.getMonth() + 1) + '/' + d.getDate() + '</span></span><b>' + m.score + '점 · ' + m.total + '/180</b></div>'; }).join('') + '</div>';
  }
  main.innerHTML = h;
  $$('[data-m]', main).forEach(function (b) { b.onclick = function () { Views.mock.start(b.dataset.m); }; });
};
function countMock(c) { return c.kr + c.hy + c.go + c.bm + c.ii + c.yo + c.gq + c.gr + c.rd * 3 + c.ls + c.qk; }
function openUnits() { var a = []; for (var u = 1; u <= 60; u++) if (unitOpen(u)) a.push(u); return a; }
Views.mock.start = function (m) {
  var all = []; for (var u = 1; u <= 60; u++) all.push(u);
  if (m === 'full') return startQuiz('N2 종합 모의고사', mockTest(all, MOCK_FULL), { mock: 'full' });
  if (/^lv/.test(m)) { var L = D.levels[+m.slice(2) - 1], us = []; for (u = L.units[0]; u <= L.units[1]; u++) us.push(u); return startQuiz(L.name + ' 레벨 모의고사', mockTest(us, MOCK_LV), { mock: m }); }
  var ou = openUnits(), qs = [];
  if (m === 't:lang') qs = mockTest(ou, { kr: 5, hy: 3, go: 2, bm: 5, ii: 3, yo: 2, gq: 6, gr: 4, rd: 0, ls: 0, qk: 0 });
  if (m === 't:read') { pick(ou, 5).sort(function (a, b) { return a - b; }).forEach(function (u) { qs = qs.concat(readingQs(u)); }); }
  if (m === 't:listen') qs = mockTest(ou, { kr: 0, hy: 0, go: 0, bm: 0, ii: 0, yo: 0, gq: 0, gr: 0, rd: 0, ls: 7, qk: 8 });
  startQuiz({ 't:lang': '문자·어휘·문법 훈련', 't:read': '독해 훈련', 't:listen': '청해 훈련' }[m], qs, { mock: m });
};

Views.more = function () {
  setTitle('더보기', false);
  var h = '<div class="card list">' +
    [['wrong', '오답노트', S.wrong.length + '문제'], ['search', '사전 검색', '단어·한자·문법'], ['stats', '학습 기록', ''], ['guide', '학습 가이드', 'N2 시험 구성과 공부법'], ['settings', '설정', '음성·잠금·백업']]
      .map(function (x) { return '<div class="it" data-go="' + x[0] + '"><div class="sp"><b>' + x[1] + '</b><div class="muted small">' + x[2] + '</div></div><span class="muted">›</span></div>'; }).join('') + '</div>';
  var nv = 0, nk = 0, ng = 0, nr = 0, nl = 0;
  UNITS.forEach(function (d) { nv += d.vocab.words.length; nk += d.kanji.kanji.length; ng += d.grammar.items.length; nr += 1; nl += d.talk.listen.length + d.talk.quick.length; });
  h += '<div class="card small muted"><b>수록 내용</b><br>4레벨 · 60유닛 · 어휘 ' + nv + ' · 한자 ' + nk + ' · 문법 ' + ng + ' · 독해 지문 ' + nr + ' · 회화 60 · 청해 ' + nl + '문항<br>앱 ' + (window.Android && Android.appVersion ? esc(Android.appVersion()) : '1.0') + ' · 오프라인 전용</div>';
  main.innerHTML = h; bindGo(main);
};
Views.wrong = function () {
  setTitle('오답노트', true);
  if (!S.wrong.length) { main.innerHTML = '<div class="card center muted">틀린 문제가 여기에 모여요.</div>'; return; }
  var h = '<div class="card"><div class="row"><div class="sp"><b>틀린 문제 ' + S.wrong.length + '개</b><div class="muted small">다시 맞히면 목록에서 빠져요</div></div><button class="btn" data-act="retry">다시 풀기 (최대 20)</button></div></div><div class="card" id="wl"></div>';
  main.innerHTML = h;
  var wl = $('#wl', main);
  S.wrong.slice(0, 100).forEach(function (w) {
    var d = document.createElement('details');
    d.innerHTML = '<summary>' + esc(w.kind) + ' <span class="muted small">유닛 ' + w.u + '</span></summary>' + (w.q.passage ? '<details><summary>지문</summary>' + passageHtml(w.q.passage, true) + '</details>' : '') + qBody(w.q, w.ch, true);
    wl.appendChild(d); bindCommon(d);
  });
  $('[data-act=retry]', main).onclick = function () {
    var qs = S.wrong.slice(0, 20).map(function (w) { return w.q; });
    startQuiz('오답 다시 풀기', qs, { wrong: true });
  };
};
// remove corrected wrong-notes after a wrong retry
var _finish = finishQuiz;
finishQuiz = function () {
  var Q = Quiz;
  if (Q.opts.wrong) {
    var okKeys = {}; Q.qs.forEach(function (q, i) { if (Q.ans[i] === q.a) okKeys[q.key] = 1; });
    _finish();
    S.wrong = S.wrong.filter(function (w) { return !okKeys[w.key]; }); save(); render(); return;
  }
  _finish();
};
Views.search = function (p) {
  setTitle('사전 검색', true);
  main.innerHTML = '<input type="text" id="sq" placeholder="일본어·읽기·한국어 뜻으로 검색" value="' + esc(p.q || '') + '"><div id="sr" class="mt"></div>';
  var inp = $('#sq', main), sr = $('#sr', main), tmr;
  function run() {
    var q = inp.value.trim(); cur.p.q = q;
    if (!q) { sr.innerHTML = '<div class="muted small center">예: 締め切り · しめきり · 마감 · ように</div>'; return; }
    var res = [];
    UNITS.forEach(function (d, ui) {
      d.vocab.words.forEach(function (w) { if ((w.w + w.r + w.m).indexOf(q) >= 0) res.push(['단어', ui + 1, 'vocab', '<b>' + esc(w.w) + '</b> <span style="color:var(--pri)">' + esc(w.r) + '</span> · ' + esc(w.m)]); });
      d.kanji.kanji.forEach(function (k) { if ((k.k + k.on + k.kun + k.m + k.words.map(function (x) { return x.join(''); }).join('')).indexOf(q) >= 0) res.push(['한자', ui + 1, 'kanji', '<b style="font-size:20px">' + esc(k.k) + '</b> ' + esc(k.m) + ' · ' + esc(k.on) + ' ' + esc(k.kun)]); });
      d.grammar.items.forEach(function (g) { if ((g.p + g.m).indexOf(q) >= 0 || (q.length > 1 && g.p.replace(/〜/g, '').indexOf(q.replace(/〜/g, '')) >= 0)) res.push(['문법', ui + 1, 'grammar', '<b>' + esc(g.p) + '</b> · ' + esc(g.m)]); });
    });
    sr.innerHTML = res.length ? '<div class="card list">' + res.slice(0, 80).map(function (r) { return '<div class="it" data-u="' + r[1] + '" data-s="' + r[2] + '"><span class="chip">' + r[0] + '</span><div class="sp">' + r[3] + '</div><span class="muted small">U' + r[1] + '</span></div>'; }).join('') + '</div>' + (res.length > 80 ? '<div class="muted small center">' + res.length + '개 중 80개 표시</div>' : '') : '<div class="muted center">검색 결과가 없어요</div>';
    $$('.it', sr).forEach(function (el) { el.onclick = function () { var u = +el.dataset.u; if (!unitOpen(u)) { toast('아직 잠긴 유닛이에요 (설정에서 모두 열 수 있어요)'); return; } go('unit', { u: u, sec: el.dataset.s }); }; });
  }
  inp.oninput = function () { clearTimeout(tmr); tmr = setTimeout(run, 250); };
  run();
};
Views.stats = function () {
  setTitle('학습 기록', true);
  var t = today(), cells = '';
  for (var i = 34; i >= 0; i--) { var k = dayKey(t - i), n = S.days[k] || 0; cells += '<i title="' + k + '" style="display:inline-block;width:12.5%;max-width:30px;aspect-ratio:1;margin:2px;border-radius:5px;background:' + (n ? (n > 5 ? '#4f46e5' : '#a5b4fc') : '#e5e7eb') + '"></i>'; }
  var passed = 0, best = 0, secs = 0;
  for (var u = 1; u <= 60; u++) { if (unitPassed(u)) passed++; secs += doneCount(u); }
  S.mocks.forEach(function (m) { if (m.id === 'full') best = Math.max(best, m.total); });
  main.innerHTML = '<div class="card"><div class="h3" style="margin-top:0">최근 5주 학습</div><div>' + cells + '</div><div class="muted small">연속 ' + streak() + '일 · 학습한 날 ' + Object.keys(S.days).length + '일</div></div>' +
    '<div class="card"><div class="sec-score"><span>통과한 유닛</span><b>' + passed + ' / 60</b></div><div class="sec-score"><span>완료한 학습 영역</span><b>' + secs + ' / 360</b></div><div class="sec-score"><span>복습 카드</span><b>' + Object.keys(S.srs).length + '</b></div><div class="sec-score"><span>종합 모의고사 최고</span><b>' + (best ? best + ' / 180' : '—') + '</b></div></div>';
};
Views.guide = function () {
  setTitle('학습 가이드', true);
  main.innerHTML = '<div class="card"><div class="h3" style="margin-top:0">JLPT N2 시험 구성</div>' +
    '<div class="sec-score"><span>언어지식(문자·어휘·문법)·독해</span><b>105분</b></div><div class="sec-score"><span>청해</span><b>50분</b></div>' +
    '<div class="muted small mt">합격: 총점 180점 중 90점 이상 + 언어지식·독해·청해 각 19점 이상. 시험 시간·문항 수는 시행처 공지를 꼭 다시 확인하세요.</div></div>' +
    '<div class="card"><div class="h3" style="margin-top:0">문제 유형</div><div class="small">' +
    '<b>문자·어휘</b> 漢字読み · 表記 · 語形成 · 文脈規定 · 言い換え類義 · 用法<br><b>문법</b> 文法形式の判断 · 文の組み立て(★) · 文章の文法<br><b>독해</b> 内容理解(短文·中文·長文) · 統合理解 · 主張理解 · 情報検索<br><b>청해</b> 課題理解 · ポイント理解 · 概要理解 · 即時応答 · 統合理解</div></div>' +
    '<div class="card"><div class="h3" style="margin-top:0">이 앱으로 공부하는 법</div><div class="small">1. 하루 한 유닛: 어휘 → 한자 → 문법 → 회화 → 독해 → 청해 순서로 학습하고 "학습 완료"를 눌러요.<br>2. 단원 테스트 ' + PASS + '점 이상이면 다음 날 유닛이 열려요.<br>3. 매일 복습 탭(또는 홈 위젯)에서 SRS 카드를 정리해요.<br>4. 레벨이 끝날 때마다 레벨 모의고사, 마지막엔 종합 모의고사를 여러 번 풀어요.<br>5. 오답노트는 시험 전 최종 점검용이에요.</div></div>' +
    '<div class="card small muted"><b>알아 두세요</b><br>모든 문장과 문제는 이 앱을 위해 새로 쓴 것이고 원어민 검수는 아직 거치지 않았어요. 어색하거나 틀린 부분이 보이면 알려 주세요. 청해 음성은 휴대폰의 일본어 TTS로 읽어서 실제 시험 음성과 억양이 달라요.</div>';
};
Views.settings = function () {
  setTitle('설정', true);
  var st = S.settings;
  var h = '<div class="card"><div class="h3" style="margin-top:0">음성</div><div class="muted small">상태: ' + esc({ ok: '일본어 음성 사용 가능', init: '준비 중', no_engine: '음성 엔진 없음', missing_data: '일본어 음성 데이터 없음' }[TTS.status()] || TTS.status()) + '</div>' +
    '<div class="sw"><span>읽기 속도 <b id="rv">' + st.rate.toFixed(2) + '</b></span><input type="range" id="rate" min="0.6" max="1.3" step="0.05" value="' + st.rate + '"></div>' +
    '<div class="btns"><button class="btn ghost" data-act="test">들어 보기</button>' + (window.Android ? '<button class="btn ghost" data-act="ttsset">TTS 설정</button><button class="btn ghost" data-act="ttsinstall">음성 데이터</button>' : '') + '</div></div>' +
    '<div class="card"><div class="sw"><div><b>모든 유닛 열기</b><div class="muted small">테스트 통과 없이 원하는 유닛부터 학습</div></div><div class="tg ' + (st.unlockAll ? 'on' : '') + '" data-tg="unlockAll"></div></div>' +
    '<div class="sw"><div><b>회화 번역 기본 표시</b></div><div class="tg ' + (st.showKo ? 'on' : '') + '" data-tg="showKo"></div></div></div>' +
    '<div class="card"><div class="h3" style="margin-top:0">백업 · 복원</div><div class="muted small">학습 기록은 이 휴대폰 안에만 저장돼요. 기기를 바꿀 때 백업 코드를 복사해 두세요.</div>' +
    '<div class="btns mt"><button class="btn ghost" data-act="exp">백업 코드 보기</button><button class="btn ghost" data-act="imp">복원하기</button></div><textarea id="bk" style="display:none"></textarea><button class="btn w mt" id="impgo" style="display:none">이 코드로 복원</button></div>' +
    '<div class="card"><button class="btn ng w" data-act="reset">학습 기록 모두 지우기</button></div>';
  main.innerHTML = h;
  bindCommon(main);
  $('#rate').oninput = function (e) { st.rate = +e.target.value; $('#rv').textContent = st.rate.toFixed(2); save(); };
  $('[data-act=test]', main).onclick = function () { TTS.speak('日本語能力試験N2の合格を目指して、毎日少しずつ勉強しましょう。'); };
  $$('[data-tg]', main).forEach(function (t) { t.onclick = function () { var k = t.dataset.tg; st[k] = !st[k]; save(); render(); }; });
  $('[data-act=exp]', main).onclick = function () { var b = $('#bk'); b.style.display = 'block'; b.value = JSON.stringify(S); b.select(); $('#impgo').style.display = 'none'; };
  $('[data-act=imp]', main).onclick = function () { var b = $('#bk'); b.style.display = 'block'; b.value = ''; b.placeholder = '백업 코드를 붙여 넣으세요'; $('#impgo').style.display = 'block'; };
  $('#impgo').onclick = function () {
    try { var o = JSON.parse($('#bk').value); if (!o || o.v !== 1 || !o.units) throw 0; S = o; save(true); pushWidget(); toast('복원했어요'); goTab('home'); }
    catch (e) { toast('올바른 백업 코드가 아니에요'); }
  };
  $('[data-act=reset]', main).onclick = function () { if (confirm('모든 진도와 복습 기록을 지울까요? 되돌릴 수 없어요.')) { S = defState(); save(true); pushWidget(); goTab('home'); } };
};

function bindGo(root) {
  $$('[data-go]', root).forEach(function (el) {
    el.onclick = function (e) {
      e.stopPropagation();
      var v = el.dataset.go, p = {};
      if (el.dataset.u) p.u = +el.dataset.u;
      if (el.dataset.lv) p.lv = +el.dataset.lv;
      if (v === 'review' || v === 'mock' || v === 'levels') goTab(v); else go(v, p);
    };
  });
}

/* ------------------------------------------------------------ boot */
var booted = false;
function boot() {
  if (booted) return; booted = true;
  main = $('#main');
  $('#backBtn').onclick = function () { window.onAndroidBack(); };
  $('#srchBtn').onclick = function () { go('search', {}); };
  $$('#nav button').forEach(function (b) { b.onclick = function () { if (Quiz.active && !Quiz.done) return; goTab(b.dataset.t); }; });
  mergeWidgetLog();
  pushWidget();
  goTab('home');
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
window.__N2 = { S: function () { return S; }, unitTest: unitTest, mockTest: mockTest, mutations: mutations, kanjiReadQs: kanjiReadQs, MOCK_FULL: MOCK_FULL };
})();
