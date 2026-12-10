/**
 * Admin session helpers only — do NOT auto-logout on refresh.
 * Explicit logout (UI) still handles real sign-out.
 *
 * Previous logic used pagehide + admin_pending_close and falsely logged
 * admins out on refresh when sessionStorage was cleared.
 */
(function () {
  try {
    if (window.top !== window) return;
  } catch (ignore) {
    return;
  }

  var TAB_COUNT_KEY = 'admin_open_tabs';
  var TAB_ALIVE_KEY = 'admin_tab_alive';
  var RELOAD_KEY = 'admin_reloading';
  var PENDING_CLOSE_KEY = 'admin_pending_close';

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
  window.addEventListener('beforeunload', function () {
    try {
      sessionStorage.setItem(RELOAD_KEY, '1');
    } catch (ignore) {}
  });
  window.addEventListener('pagehide', function (event) {
    if (event && event.persisted) return;
    try {
      sessionStorage.setItem(RELOAD_KEY, '1');
    } catch (ignore) {}
    // Do not set PENDING_CLOSE / do not call logout APIs.
  });
})();
