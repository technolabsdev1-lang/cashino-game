/**
 * Log out after 5 minutes with no mouse, keyboard, touch, or scroll.
 * Opening the tab, focusing it, or refreshing does not reset the clock.
 * A stamp older than 5 minutes logs the user out immediately.
 */
(function () {
  var IDLE_LIMIT_MS = 5 * 60 * 1000;
  var CHECK_EVERY_MS = 5000;
  var ACTIVITY_THROTTLE_MS = 1000;
  var BOOT_GRACE_MS = 15000;
  var LAST_ACTIVITY_KEY = 'lastActivityAt';
  var DEMO_TOKEN = 'local_jwt_token_demo_12345';
  var AUTH_KEYS = [
    'token',
    'userDetails',
    'user',
    'isLoggedin',
    LAST_ACTIVITY_KEY,
    'ap_open_tabs',
    'ap_pending_close',
  ];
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

  function readToken() {
    try {
      var vue = getVueRoot();
      if (vue && vue.$store && vue.$store.state && vue.$store.state.token) {
        return String(vue.$store.state.token);
      }
    } catch (ignore) {}
    try {
      return String(localStorage.getItem('token') || '');
    } catch (ignore) {
      return '';
    }
  }

  function isAuthenticated() {
    var token = readToken().trim();
    return !!token && token !== DEMO_TOKEN && token !== 'null' && token !== 'undefined';
  }

  function isDemoSession() {
    try {
      if (/(?:^|;\s*)ap_demo=1(?:;|$)/.test(document.cookie)) return true;
      var raw = String(localStorage.getItem('user') || '') + String(localStorage.getItem('userDetails') || '');
      return /"isDemoUser"\s*:\s*true/.test(raw) || /"isDemo"\s*:\s*1/.test(raw) || /"uname"\s*:\s*"demo(?:User)?"/i.test(raw);
    } catch (ignore) {
      return false;
    }
  }

  function clearAuthStorage() {
    if (isDemoSession()) {
      var keep = ['locale', 'admin_token', 'admin_user', 'adminLastActivityAt', 'admin_open_tabs', 'admin_pending_close'];
      var saved = {};
      keep.forEach(function (key) {
        try {
          var value = localStorage.getItem(key);
          if (value != null) saved[key] = value;
        } catch (ignore) {}
      });
      try { localStorage.clear(); } catch (ignore) {}
      Object.keys(saved).forEach(function (key) {
        try { localStorage.setItem(key, saved[key]); } catch (ignore) {}
      });
      try { sessionStorage.clear(); } catch (ignore) {}
    }
    AUTH_KEYS.forEach(function (key) {
      try {
        localStorage.removeItem(key);
      } catch (ignore) {}
    });
    ['ap_token', 'ap_demo', 'ap_user', 'ap_sess'].forEach(function (name) {
      try {
        document.cookie = name + '=; Path=/; Max-Age=0';
      } catch (ignore) {}
    });
    try {
      sessionStorage.removeItem('ap_tab_alive');
      sessionStorage.removeItem('ap_reloading');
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

  function readLastActivity() {
    try {
      return parseInt(localStorage.getItem(LAST_ACTIVITY_KEY) || '0', 10) || 0;
    } catch (ignore) {
      return 0;
    }
  }

  function clearActivityStamp() {
    try {
      localStorage.removeItem(LAST_ACTIVITY_KEY);
    } catch (ignore) {}
  }

  function performLogout() {
    if (loggingOut || !isAuthenticated()) return;
    loggingOut = true;

    var vue = getVueRoot();
    try {
      if (vue && vue.$store) vue.$store.commit('authLogout');
    } catch (ignore) {}
    try {
      if (window.fetch) {
        window.fetch('/api/front_open/logout', {
          method: 'POST',
          credentials: 'same-origin',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).catch(function () {});
      }
    } catch (ignore) {}

    clearAuthStorage();
    setTimeout(clearAuthStorage, 0);
    setTimeout(clearAuthStorage, 50);

    try {
      if (typeof IS_B2C !== 'undefined' && IS_B2C && typeof ORIGINAL_DOMAIN === 'string' && ORIGINAL_DOMAIN) {
        window.location.replace('https://' + ORIGINAL_DOMAIN);
        return;
      }
      window.location.replace('/');
    } catch (ignore) {
      window.location.href = '/';
    }
  }

  function checkIdle() {
    var authenticated = isAuthenticated();

    // A new login starts a fresh 5-minute clock. A reload keeps the old stamp.
    if (authenticated && !wasAuthenticated) {
      markActivity(true);
    }
    if (!authenticated && wasAuthenticated) {
      clearActivityStamp();
      wasAuthenticated = false;
      if (!loggingOut) window.location.replace('/');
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
    if (event.key === LAST_ACTIVITY_KEY || event.key === 'token') {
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
