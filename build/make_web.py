#!/usr/bin/env python3
"""Build the GitHub Pages web version into docs/ from app/www.

  python3 build/make_data.py && python3 build/make_web.py

Adds what only the browser needs, without touching the Android app:
  - web.js / web.css: Japanese voice pick for the Web Speech API, save on
    page hide, iPhone safe areas, service worker registration
  - manifest.webmanifest + icons so the page can go on the home screen
  - sw.js: caches every file so the app works offline after the first visit
"""
import hashlib
import json
import os
import shutil
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'app', 'www')
OUT = os.path.join(ROOT, 'docs')
ICON = os.path.join(ROOT, 'app', 'res', 'mipmap-xxxhdpi', 'ic_launcher_fg.png')

WEB_JS = r"""/* Web-only additions (GitHub Pages). The Android app never loads this file. */
(function () {
  if (window.Android) return;
  // Pick a Japanese voice explicitly: some browsers ignore lang alone.
  var jaVoice = null;
  function pickVoice() {
    if (!window.speechSynthesis) return;
    var vs = speechSynthesis.getVoices() || [];
    var ja = vs.filter(function (v) { return /^ja(-|_|$)/i.test(v.lang); });
    jaVoice = ja.filter(function (v) { return v.localService; })[0] || ja[0] || null;
  }
  if (window.speechSynthesis) {
    pickVoice();
    if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', pickVoice);
    var origSpeak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = function (u) {
      if (!jaVoice) pickVoice();
      if (jaVoice && u && (!u.lang || /^ja/i.test(u.lang))) u.voice = jaVoice;
      return origSpeak(u);
    };
  }
  // Save progress when the tab is hidden or closed (the app saves with a short delay).
  function flush() { try { if (window.onAndroidPause) window.onAndroidPause(); } catch (e) { } }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
  // Offline cache.
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { }); });
  }
})();
"""

WEB_CSS = """/* Web-only additions (GitHub Pages) */
#top{padding-top:calc(10px + env(safe-area-inset-top));padding-left:calc(12px + env(safe-area-inset-left));padding-right:calc(12px + env(safe-area-inset-right))}
#nav{padding-bottom:env(safe-area-inset-bottom);max-width:760px;margin:0 auto}
#main{padding-bottom:calc(90px + env(safe-area-inset-bottom))}
"""

HEAD_ADD = """<meta name="theme-color" content="#1e1b4b">
<meta name="description" content="오프라인 JLPT N2 종합 학습: 어휘·한자·문법·독해·회화·청해, 유닛 테스트와 모의고사, 간격 반복 복습">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="N2 마스터">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/png" sizes="192x192" href="icons/icon-192.png">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<link rel="stylesheet" href="css/web.css">
"""

MANIFEST = {
    "name": "JLPT N2 마스터",
    "short_name": "N2 마스터",
    "description": "오프라인 JLPT N2 종합 학습 앱",
    "lang": "ko",
    "start_url": "./",
    "scope": "./",
    "display": "standalone",
    "background_color": "#f4f4fb",
    "theme_color": "#1e1b4b",
    "icons": [
        {"src": "icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
        {"src": "icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
        {"src": "icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
    ],
}

SW = """/* Cache-first service worker. VERSION changes whenever any file changes. */
var VERSION = '%(ver)s';
var FILES = %(files)s;
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (r) {
    return r || fetch(e.request);
  }));
});
"""


def icons(dst):
    os.makedirs(dst, exist_ok=True)
    fg = Image.open(ICON).convert('RGBA')          # 432x432 adaptive foreground
    bg = (49, 46, 129, 255)                        # same indigo as the launcher
    def square(size, mark):
        im = Image.new('RGBA', (size, size), bg)
        m = fg.resize((int(size * mark), int(size * mark)), Image.LANCZOS)
        off = (size - m.size[0]) // 2
        im.alpha_composite(m, (off, off))
        return im
    square(192, 1.25).save(os.path.join(dst, 'icon-192.png'))
    square(512, 1.25).save(os.path.join(dst, 'icon-512.png'))
    square(512, 1.0).save(os.path.join(dst, 'icon-maskable-512.png'))
    square(180, 1.25).convert('RGB').save(os.path.join(dst, 'apple-touch-icon.png'))


def main():
    if not os.path.exists(os.path.join(SRC, 'js', 'data.js')):
        sys.exit('app/www/js/data.js is missing: run python3 build/make_data.py first')
    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    shutil.copytree(SRC, OUT)
    with open(os.path.join(OUT, 'js', 'web.js'), 'w', encoding='utf-8') as f:
        f.write(WEB_JS)
    with open(os.path.join(OUT, 'css', 'web.css'), 'w', encoding='utf-8') as f:
        f.write(WEB_CSS)
    icons(os.path.join(OUT, 'icons'))
    with open(os.path.join(OUT, 'manifest.webmanifest'), 'w', encoding='utf-8') as f:
        json.dump(MANIFEST, f, ensure_ascii=False, indent=2)

    idx = os.path.join(OUT, 'index.html')
    html = open(idx, encoding='utf-8').read()
    assert '</head>' in html and '<script src="js/app.js"></script>' in html
    html = html.replace('</head>', HEAD_ADD + '</head>', 1)
    html = html.replace('<script src="js/app.js"></script>',
                        '<script src="js/app.js"></script>\n<script src="js/web.js"></script>', 1)
    open(idx, 'w', encoding='utf-8').write(html)
    open(os.path.join(OUT, '.nojekyll'), 'w').close()

    files, h = ['./'], hashlib.sha256()
    for dp, dn, fn in os.walk(OUT):
        dn.sort()
        for n in sorted(fn):
            if n in ('.nojekyll', 'sw.js'):
                continue
            p = os.path.join(dp, n)
            rel = os.path.relpath(p, OUT).replace(os.sep, '/')
            files.append(rel)
            h.update(rel.encode())
            h.update(open(p, 'rb').read())
    with open(os.path.join(OUT, 'sw.js'), 'w', encoding='utf-8') as f:
        f.write(SW % {'ver': 'n2-' + h.hexdigest()[:12], 'files': json.dumps(files, indent=0)})
    print('docs/ ready:', len(files), 'files')


if __name__ == '__main__':
    main()
