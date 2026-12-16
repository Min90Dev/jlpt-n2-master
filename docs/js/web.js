/* Web-only additions (GitHub Pages). The Android app never loads this file. */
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
