/**
 * Log out an admin after 5 minutes with no mouse, keyboard, touch, or scroll.
 * Opening the tab, focusing it, or refreshing does not reset the clock.
 * A stamp older than 5 minutes logs the admin out immediately.
 */
(function () {
  var IDLE_LIMIT_MS = 5 * 60 * 1000;
  var CHECK_EVERY_MS = 5000;
  var ACTIVITY_THROTTLE_MS = 1000;
  var BOOT_GRACE_MS = 15000;
  var LAST_ACTIVITY_KEY = 'adminLastActivityAt';
  var AUTH_KEYS = ['admin_token', 'admin_user', LAST_ACTIVITY_KEY, 'admin_open_tabs', 'admin_pending_close'];
  var ACTIVITY_EVENTS = [
    'mousedown',
    'mousemove',
    'mouseup',
    'click',
    'keydown',
    'keyup',
    'scroll',
    'wheel',
    'touchstart',
    'touchmove',
    'pointerdown',
  ];

  var lastWrite = 0;
  var loggingOut = false;
  var wasAuthenticated = false;
  var readyAt = Date.now();

  function getVueRoot() {
    var el = document.getElementById('app');
    return el && el.__vue__ ? el.__vue__.$root : null;
  }

  function unwrapStorage(raw) {
    if (!raw) return '';
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (Object.prototype.hasOwnProperty.call(parsed, 'value')) {
          parsed = parsed.value;
        }
        if (parsed && typeof parsed === 'object' && parsed.token) {
          return String(parsed.token);
        }
        if (typeof parsed === 'string') return parsed;
      }
      if (typeof parsed === 'string') return parsed;
    } catch (ignore) {}
    return String(raw).replace(/^"+|"+$/g, '');
  }

  function readToken() {
    try {
      var vue = getVueRoot();
      if (vue && vue.$auth && typeof vue.$auth.token === 'function') {
        var authToken = vue.$auth.token();
        if (authToken) return String(authToken);
      }
      if (vue && vue.$store && vue.$store.state && vue.$store.state.adminUser && vue.$store.state.adminUser.token) {
        return String(vue.$store.state.adminUser.token);
      }
    } catch (ignore) {}
    try {
      return unwrapStorage(localStorage.getItem('admin_token'))
        || unwrapStorage(localStorage.getItem('admin_user'));
    } catch (ignore) {
      return '';
    }
  }

  function isAuthenticated() {
    return !!String(readToken() || '').trim();
  }

  function clearAuthStorage() {
    AUTH_KEYS.forEach(function (key) {
      try {
        localStorage.removeItem(key);
      } catch (ignore) {}
    });
    try {
      var vue = getVueRoot();
      if (vue && vue.$ls) {
        vue.$ls.remove('admin_token');
        vue.$ls.remove('admin_user');
      }
    } catch (ignore) {}
    ['admin_session', 'admin_sess', 'ap_admin', 'ap_admin_sess'].forEach(function (name) {
      try {
        document.cookie = name + '=; Path=/; Max-Age=0';
      } catch (ignore) {}
    });
    try {
      sessionStorage.removeItem('admin_tab_alive');
      sessionStorage.removeItem('admin_reloading');
    } catch (ignore) {}
  }

  function markActivity(force) {
    if (!isAuthenticated()) return;
    var now = Date.now();
    if (!force && now - lastWrite < ACTIVITY_THROTTLE_MS) return;
    lastWrite = now;
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    } catch (ignore) {}
  }

  function clearActivityStamp() {
    try {
      localStorage.removeItem(LAST_ACTIVITY_KEY);
    } catch (ignore) {}
  }

  function readLastActivity() {
    try {
      return parseInt(localStorage.getItem(LAST_ACTIVITY_KEY) || '0', 10) || 0;
    } catch (ignore) {
      return 0;
    }
  }

  function performLogout() {
    if (loggingOut || !isAuthenticated()) return;
    loggingOut = true;

    var token = readToken();
    try {
      if (window.fetch) {
        var headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        window.fetch('/api/admin/logout', {
          method: 'POST',
          credentials: 'same-origin',
          keepalive: true,
          headers: headers,
          body: '{}',
        }).catch(function () {});
      }
    } catch (ignore) {}

    clearAuthStorage();
    setTimeout(clearAuthStorage, 0);
    setTimeout(clearAuthStorage, 50);

    try {
      window.location.replace('/admin');
    } catch (ignore) {
      window.location.href = '/admin';
    }
  }

  function checkIdle() {
    var authenticated = isAuthenticated();

    if (authenticated && !wasAuthenticated) {
      markActivity(true);
    }
    if (!authenticated && wasAuthenticated) {
      clearActivityStamp();
      wasAuthenticated = false;
      if (!loggingOut) window.location.replace('/admin');
      return;
    }
    wasAuthenticated = authenticated;
    if (!authenticated) return;

    var last = readLastActivity();
    var idleFor = last ? Date.now() - last : 0;

    if (Date.now() - readyAt < BOOT_GRACE_MS) {
      if (!last) markActivity(true);
      else if (idleFor >= IDLE_LIMIT_MS) performLogout();
      return;
    }

    if (!last) {
      markActivity(true);
      return;
    }

    if (idleFor >= IDLE_LIMIT_MS) performLogout();
  }

  function onActivity() {
    markActivity(false);
  }

  function bindTarget(target) {
    if (!target || target.__idleLogoutBound) return;
    target.__idleLogoutBound = true;
    ACTIVITY_EVENTS.forEach(function (eventName) {
      target.addEventListener(eventName, onActivity, true);
    });
  }

  function bindSameOriginFrames() {
    var frames = document.getElementsByTagName('iframe');
    for (var i = 0; i < frames.length; i++) {
      try {
        var frameDoc = frames[i].contentDocument;
        if (frameDoc) bindTarget(frameDoc);
      } catch (ignore) {}
    }
  }

  if (isAuthenticated()) {
    wasAuthenticated = true;
    if (!readLastActivity()) markActivity(true);
  }

  window.addEventListener('pageshow', function () {
    checkIdle();
  });

  bindTarget(document);
  window.addEventListener('focus', function () {
    checkIdle();
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) checkIdle();
  });
  window.addEventListener('storage', function (event) {
    if (event.key === LAST_ACTIVITY_KEY || event.key === 'admin_token' || event.key === 'admin_user') {
      checkIdle();
    }
  });

  setInterval(function () {
    bindSameOriginFrames();
    checkIdle();
  }, CHECK_EVERY_MS);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      checkIdle();
    });
  } else {
    checkIdle();
  }
})();
