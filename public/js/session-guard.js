/**
 * Session helpers only — do NOT auto-logout on refresh.
 * Explicit logout (UI) and idle-logout.js still handle real sign-out.
 *
 * Previous logic used pagehide + ap_pending_close and falsely logged users
 * out on refresh (especially on live/sport pages when sessionStorage dropped).
 */
(function () {
  try {
    if (window.top !== window) return;
  } catch (ignore) {
    return;
  }

  var TAB_COUNT_KEY = 'ap_open_tabs';
  var TAB_ALIVE_KEY = 'ap_tab_alive';
  var RELOAD_KEY = 'ap_reloading';
  var PENDING_CLOSE_KEY = 'ap_pending_close';

  function keepSessionFlags() {
    try {
      localStorage.removeItem(PENDING_CLOSE_KEY);
    } catch (ignore) {}
    try {
      sessionStorage.setItem(TAB_ALIVE_KEY, '1');
      sessionStorage.removeItem(RELOAD_KEY);
    } catch (ignore) {}
    try {
      var n = parseInt(localStorage.getItem(TAB_COUNT_KEY) || '0', 10) || 0;
      if (n < 1) localStorage.setItem(TAB_COUNT_KEY, '1');
    } catch (ignore) {}
  }

  // Always keep auth across refresh / revisit. Never beacon logout here.
  keepSessionFlags();

  window.addEventListener('pageshow', function () {
    keepSessionFlags();
  });
  function markReload() {
    try { sessionStorage.setItem(RELOAD_KEY, '1'); } catch (ignore) {}
    try { localStorage.setItem('ap_reload_at', String(Date.now())); } catch (ignore) {}
    try { localStorage.removeItem(PENDING_CLOSE_KEY); } catch (ignore) {}
  }
  window.addEventListener('beforeunload', markReload);
  window.addEventListener('pagehide', function (event) {
    if (event && event.persisted) return;
    markReload();
  });
})();
