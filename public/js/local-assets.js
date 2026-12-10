/**
 * Force images, icons, and theme files to load from local folders
 * instead of live CDN hosts.
 */
(function () {
  try {
    var path = window.location.pathname || '';
    var prefix = path.match(/^(\/sport\/(?:game|detail|virtualcricket|virtualgame|tpVirtual)\/)/i);
    if (prefix) {
      var parts = path.slice(prefix[1].length).split('/').filter(Boolean);
      if (parts.length > 2) {
        var etid;
        var gameId;
        // Both AES tokens can contain '/', so a decoded path has 3–4 segments.
        // Keep the first token as etid (one slash) and the rest as gameId.
        if (parts.length >= 4) {
          etid = parts.slice(0, 2).join('/');
          gameId = parts.slice(2).join('/');
        } else {
          gameId = parts.pop();
          etid = parts.join('/');
        }
        var next = prefix[1] + encodeURIComponent(etid) + '/' + encodeURIComponent(gameId);
        if (next !== path) {
          window.history.replaceState(null, '', next + window.location.search + window.location.hash);
        }
      }
    }
  } catch (ignore) {}

  var CLEAN_LANGUAGES = [
    { _id: 'en', name: 'English', code: 'en' },
    { _id: 'hi', name: 'हिंदी', code: 'hi' },
    { _id: 'mr', name: 'मराठी', code: 'mr' },
    { _id: 'gu', name: 'ગુજરાતી', code: 'gu' },
    { _id: 'ta', name: 'தமிழ்', code: 'ta' },
  ];
  var allowedLocale = { en: 1, hi: 1, mr: 1, gu: 1, ta: 1 };

  function copyLanguages() {
    return CLEAN_LANGUAGES.map(function (item) {
      return { _id: item._id, name: item.name, code: item.code };
    });
  }

  try {
    Object.defineProperty(window, 'LANGUAGES_LIST', {
      configurable: true,
      enumerable: true,
      get: copyLanguages,
      set: function () {},
    });
    if (!allowedLocale[localStorage.getItem('locale')]) {
      localStorage.setItem('locale', 'en');
    }
    var AUTH_KEYS = ['token', 'user', 'userDetails', 'isLoggedin', 'lastActivityAt'];
    var FAKE_TOKEN = 'local_jwt_token_demo_12345';
    function parseStoredUser(raw) {
      if (!raw) return null;
      try {
        var parsedUser = JSON.parse(raw);
        return parsedUser && typeof parsedUser === 'object' ? parsedUser : null;
      } catch (ignore) {
        return null;
      }
    }
    var storedUser = parseStoredUser(localStorage.getItem('user')) || parseStoredUser(localStorage.getItem('userDetails')) || {};
    var storedToken = String(localStorage.getItem('token') || storedUser.token || '').trim();
    var fakeDemoSession = !storedToken
      || storedToken === 'null'
      || storedToken === 'undefined'
      || storedToken === FAKE_TOKEN;
    if (fakeDemoSession) {
      AUTH_KEYS.forEach(function (key) {
        localStorage.removeItem(key);
      });
      document.cookie = 'ap_token=; Path=/; Max-Age=0';
      document.cookie = 'ap_demo=; Path=/; Max-Age=0';
      document.cookie = 'ap_user=; Path=/; Max-Age=0';
      document.cookie = 'ap_sess=; Path=/; Max-Age=0';
    }
  } catch (err) {}

  var HOSTS = [
    ['https://sitethemedata.com', '/sitethemedata.com'],
    ['http://sitethemedata.com', '/sitethemedata.com'],
    ['//sitethemedata.com', '/sitethemedata.com'],
    ['https://wver.sprintstaticdata.com', '/wver.sprintstaticdata.com'],
    ['http://wver.sprintstaticdata.com', '/wver.sprintstaticdata.com'],
    ['//wver.sprintstaticdata.com', '/wver.sprintstaticdata.com'],
  ];

  var EMPTY_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

  function isBrokenAssetUrl(url) {
    return typeof url === 'string' && /undefined/i.test(url);
  }

  function rewriteUrl(url) {
    if (!url || typeof url !== 'string') return url;
    if (isBrokenAssetUrl(url)) return EMPTY_IMAGE;
    for (var i = 0; i < HOSTS.length; i++) {
      if (url.indexOf(HOSTS[i][0]) === 0) {
        return HOSTS[i][1] + url.slice(HOSTS[i][0].length);
      }
    }
    return url;
  }

  function rewriteText(text) {
    if (!text || typeof text !== 'string') return text;
    return text
      .replace(/https?:\/\/sitethemedata\.com/g, '/sitethemedata.com')
      .replace(/\/\/sitethemedata\.com/g, '/sitethemedata.com')
      .replace(/https?:\/\/wver\.sprintstaticdata\.com/g, '/wver.sprintstaticdata.com')
      .replace(/\/\/wver\.sprintstaticdata\.com/g, '/wver.sprintstaticdata.com');
  }

  window.rewriteLocalAssetUrl = rewriteUrl;
  window.BUCKET_PATH = '/sitethemedata.com/';
  window.IMG_PATH = '/wver.sprintstaticdata.com/v238/static/';
  window.HOME_THEME_BANNERS_FROM = '/sitethemedata.com/sitethemes/common1/front/';
  window.HOME_THEME_SIDE_BANNERS_FROM = '/sitethemedata.com/sitethemes/common1/front/';

  function patchProperty(proto, prop) {
    var desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (!desc || !desc.set) return;
    Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: desc.enumerable,
      get: function () {
        return desc.get.call(this);
      },
      set: function (value) {
        desc.set.call(this, rewriteUrl(value));
      },
    });
  }

  if (window.HTMLImageElement) {
    patchProperty(HTMLImageElement.prototype, 'src');
    patchProperty(HTMLImageElement.prototype, 'srcset');
  }
  if (window.HTMLSourceElement) {
    patchProperty(HTMLSourceElement.prototype, 'src');
    patchProperty(HTMLSourceElement.prototype, 'srcset');
  }
  if (window.HTMLLinkElement) {
    patchProperty(HTMLLinkElement.prototype, 'href');
  }

  var origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    var key = String(name).toLowerCase();
    if (key === 'src' || key === 'srcset' || key === 'href' || key === 'poster' || key === 'data-src' || key === 'data-lazy') {
      if (isBrokenAssetUrl(value)) value = EMPTY_IMAGE;
      else value = rewriteUrl(value);
    }
    return origSetAttribute.call(this, name, value);
  };

  if (window.CSSStyleDeclaration) {
    var bg = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'backgroundImage');
    if (bg && bg.set) {
      Object.defineProperty(CSSStyleDeclaration.prototype, 'backgroundImage', {
        configurable: true,
        enumerable: bg.enumerable,
        get: function () {
          return bg.get.call(this);
        },
        set: function (value) {
          bg.set.call(this, rewriteText(value));
        },
      });
    }
  }

  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      if (typeof input === 'string') {
        input = rewriteUrl(input);
      } else if (input && typeof Request !== 'undefined' && input instanceof Request) {
        var nextUrl = rewriteUrl(input.url);
        if (nextUrl !== input.url) {
          input = new Request(nextUrl, input);
        }
      }
      return origFetch.call(this, input, init).then(function (res) {
        var contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.indexOf('json') !== -1 || contentType.indexOf('text') !== -1) {
          return res.text().then(function (text) {
            return new Response(rewriteText(text), {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers,
            });
          });
        }
        return res;
      });
    };
  }

  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    arguments[1] = rewriteUrl(url);
    return origOpen.apply(this, arguments);
  };

  if (window.MutationObserver && document.documentElement) {
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        if (mutation.type === 'attributes' && mutation.target && mutation.attributeName) {
          var attr = mutation.attributeName;
          if (attr === 'src' || attr === 'srcset' || attr === 'href') {
            var current = mutation.target.getAttribute(attr);
            var next = rewriteUrl(current);
            if (next !== current) {
              origSetAttribute.call(mutation.target, attr, next);
            }
          }
        }
        (mutation.addedNodes || []).forEach(function (node) {
          if (!node || node.nodeType !== 1) return;
          if (node.getAttribute) {
            ['src', 'srcset', 'href', 'data-src'].forEach(function (attr) {
              var current = node.getAttribute(attr);
              var next = rewriteUrl(current);
              if (current && next !== current) {
                origSetAttribute.call(node, attr, next);
              }
            });
          }
          if (node.querySelectorAll) {
            node.querySelectorAll('img[src], source[src], image[href], link[href]').forEach(function (el) {
              var attr = el.hasAttribute('src') ? 'src' : 'href';
              var current = el.getAttribute(attr);
              var next = rewriteUrl(current);
              if (current && next !== current) {
                origSetAttribute.call(el, attr, next);
              }
            });
          }
        });
      });
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'srcset', 'href', 'data-src'],
    });
  }

  var allowedNames = {};
  CLEAN_LANGUAGES.forEach(function (item) {
    allowedNames[item.name] = 1;
  });

  function sanitizeLanguageList(root) {
    var lists = (root || document).querySelectorAll
      ? (root.querySelectorAll ? root.querySelectorAll('.language-list') : document.querySelectorAll('.language-list'))
      : [];
    if (root && root.classList && root.classList.contains('language-list')) {
      lists = [root];
    }
    Array.prototype.forEach.call(lists, function (list) {
      Array.prototype.slice.call(list.children || []).forEach(function (item) {
        var label = (item.textContent || '').replace(/\s+/g, ' ').trim();
        if (!allowedNames[label]) item.remove();
      });
    });
  }

  function watchLanguageList() {
    sanitizeLanguageList(document);
    if (!window.MutationObserver || !document.documentElement) return;
    var langObserver = new MutationObserver(function () {
      sanitizeLanguageList(document);
    });
    langObserver.observe(document.documentElement, { subtree: true, childList: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchLanguageList);
  } else {
    watchLanguageList();
  }

  if (window !== window.top) {
    document.documentElement.classList.add('in-iframe');
  }

  function safeFrameUrl(url) {
    if (!url || url === window.location.href || url === window.location.pathname) {
      return 'about:blank';
    }
    return url;
  }

  if (window.HTMLIFrameElement) {
    var frameSrc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    if (frameSrc && frameSrc.set) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        enumerable: frameSrc.enumerable,
        get: function () {
          return frameSrc.get.call(this);
        },
        set: function (value) {
          frameSrc.set.call(this, safeFrameUrl(value));
        },
      });
    }
  }

  function wrapBannerList(name) {
    var base = [];
    var extra = [];
    var merged = [];
    function rebuild() {
      merged.splice(0, merged.length);
      base.forEach(function (item) { merged.push(item); });
      extra.forEach(function (item) { merged.push(item); });
    }
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: function () { return merged; },
        set: function (next) {
          base = Array.isArray(next) ? next.slice() : [];
          rebuild();
        },
      });
    } catch (ignore) {}
    return {
      add: function (items) {
        (items || []).forEach(function (item) { extra.push(item); });
        rebuild();
      },
    };
  }

  var homeBanners = wrapBannerList('HOME_THEME_BANNERS');
  var sideBanners = wrapBannerList('HOME_THEME_SIDE_BANNERS');
  fetch('/local/banners', { credentials: 'same-origin' })
    .then(function (res) { return res.json(); })
    .then(function (data) {
      homeBanners.add(data.home || []);
      sideBanners.add(data.sidebar || []);
    })
    .catch(function () {});
})();
