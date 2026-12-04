/*
 * Safety net for old TV browsers (e.g. Android 9 WebView inside Fully Kiosk): they claim to support
 * modern "module" scripts, but loading them fails. If that happens – or the app hasn't started after
 * a while – load the classic build that the page already lists (nomodule tags) instead.
 * Plain ES5 on purpose. Runs before the module scripts (classic scripts in <head> run first).
 */
(function () {
  var tried = false;
  function booted() {
    return !!window.__pizzaBooted;
  }
  function loadClassic(reason) {
    if (tried || booted()) return;
    var poly = document.getElementById('vite-legacy-polyfill');
    var entry = document.getElementById('vite-legacy-entry');
    if (!poly || !entry) return;
    tried = true;
    window.__pizzaBootFallback = reason;
    var s = document.createElement('script');
    s.src = poly.getAttribute('src');
    s.onload = function () {
      if (!booted() && window.System) window.System.import(entry.getAttribute('data-src'));
    };
    document.head.appendChild(s);
  }
  window.addEventListener(
    'error',
    function (e) {
      var t = e && e.target;
      // Only our own app files count. The build's tiny feature checks (data: module scripts that the
      // security policy blocks on purpose) also fire "error" – those must not load the classic build.
      var src = t && t.getAttribute ? t.getAttribute('src') || '' : '';
      if (t && t.tagName === 'SCRIPT' && t.type === 'module' && src.indexOf('/assets/') !== -1 && src.indexOf('data:') !== 0) loadClassic('module-error');
    },
    true
  );
  // Slow phone on a slow network: if the app's file already arrived it is still starting – give it
  // more time instead of loading a second copy of the site next to it.
  var waited = 0;
  function check() {
    waited += 8000;
    if (booted()) return;
    var arrived = false;
    try {
      var list = performance.getEntriesByType('resource');
      for (var i = 0; i < list.length; i++) {
        if (/\/assets\/index-[^/]*\.js/.test(list[i].name) && list[i].name.indexOf('-legacy') === -1) arrived = true;
      }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- old TVs don't support catch without (e)
    } catch (e) {
      /* no performance API – old browser, use the classic build */
    }
    if (arrived && waited < 32000) setTimeout(check, 8000);
    else loadClassic('timeout');
  }
  setTimeout(check, 8000);
})();
