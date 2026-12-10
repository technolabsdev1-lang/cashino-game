$(window).scroll(function () {
  var winScrollTop = $(window).scrollTop();
  var winHeight = $(window).height();
  var fromBottom = (winHeight * 50) / 100;
  var top = winScrollTop + fromBottom;
  $("#floater").css({
    top: top + "px",
  });
});

const appHeight = () => {
  const doc = document.documentElement;
  doc.style.setProperty("--app-height", `${window.innerHeight}px`);
};
window.addEventListener("resize", appHeight);
appHeight();

$(window).scroll(function () {
  if ($(this).scrollTop() > 6) {
    $(".right-sidebar").addClass("sticky");
  }
  if ($(this).scrollTop() < 6) {
    $(".right-sidebar").removeClass("sticky");
  }
});

// game detail market sticky
$(window).scroll(function () {
  if ($(this).scrollTop() > 90) {
    $(".market-scroll").addClass("sticky");
  }
  if ($(this).scrollTop() < 90) {
    $(".market-scroll").removeClass("sticky");
  }
});

$(document).on("click", ".nav-tabs .nav-item", function () {
  centerItFixedWidth($(this), $(this).parent());
});

$(document).on("click", ".nav-pills .nav-item", function () {
  centerItFixedWidth($(this), $(this).parent());
});

function centerItFixedWidth(target, outer) {
  var out = $(outer);
  var tar = $(target);
  var x = out.width();
  var y = tar.outerWidth(true);
  var z = tar.index();
  var q = 0;
  var m = out.find("li");
  //Just need to add up the width of all the elements before our target.
  for (var i = 0; i < z; i++) {
    q += $(m[i]).outerWidth(true);
  }
  out.animate(
    {
      scrollLeft: Math.max(0, q - (x - y) / 2),
    },
    300
  );
}

$(document).click(function (e) {
  if (!$(e.target).is(".user-dropdown")) {
    $(".user-dropdown.collapse").collapse("hide");
  }
});

// $(document).click(function (e) {
//   if (
//     !$(e.target).is(".casino-search i") &&
//     !$(e.target).is(".casino-search .search-icon") &&
//     !$(e.target).is(".casino-search .form-control")
//   ) {
//     $(".casino-search").removeClass("open-search");
//     $(".casino-search").addClass("close-search");
//   }
// });

$(document).on("mouseenter", ".ifTooltip", function () {
  var $this = $(this);
  //- console.log($this.text())
  //- console.log(this.offsetWidth, this.scrollWidth)
  if (this.offsetWidth < this.scrollWidth) {
    //- console.log('here')
    $this.tooltip({
      title: $this.text(),
      placement: "bottom",
    });
    $this.tooltip("show");
  }
});

$(".home-new .menu-button-mobile").click(function () {
  $(".login-mobile-menu").show();
});

$(".home-new .close-mobile-menu").click(function () {
  $(".login-mobile-menu").hide();
});

(function () {
  const initializedBars = new WeakSet();
  const resizeObservers = new WeakMap();

  function setupNewsBar(newsBar) {
    if (!newsBar || initializedBars.has(newsBar)) return;

    const oldMarquee = newsBar.querySelector("marquee");
    if (!oldMarquee) return;

    // Create wrapper
    const wrapper = document.createElement("div");
    wrapper.className = "marquee-wrapper";

    // Create moving text
    const newMarquee = document.createElement("div");
    newMarquee.className = "marquee-content";
    newMarquee.innerHTML = oldMarquee.innerHTML;

    wrapper.appendChild(newMarquee);
    oldMarquee.replaceWith(wrapper);

    const updateSpeed = () => {
      const pixelsPerSecond = 75;
      const textWidth = newMarquee.scrollWidth;
      const wrapperWidth = wrapper.clientWidth;

      // No animation if text fits inside
      if (textWidth <= wrapperWidth) {
        newMarquee.style.animationDuration = "0s";
        newMarquee.classList.add("no-marquee");
        return;
      }

      newMarquee.classList.remove("no-marquee");

      // total travel distance = text width + visible area
      const totalDistance = textWidth + wrapperWidth;
      const time = totalDistance / pixelsPerSecond;

      newMarquee.style.animationDuration = `${time}s`;
    };

    updateSpeed();

    const observer = new ResizeObserver(() => {
      updateSpeed();
    });

    observer.observe(newMarquee);
    observer.observe(wrapper);

    resizeObservers.set(newsBar, observer);
    initializedBars.add(newsBar);
  }

  function initAllNewsBars() {
    document.querySelectorAll(".news-bar, .casino-remark, .threecardj-cards").forEach(setupNewsBar);
  }

  // first load
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAllNewsBars);
  } else {
    initAllNewsBars();
  }

  // watch Vue route/component DOM updates
  const pageObserver = new MutationObserver(() => {
    initAllNewsBars();
  });

  pageObserver.observe(document.body, {
    childList: true,
    subtree: true,
  });
})();

/**
 * Profit and Loss on the sports bet slip.
 * Match odds / odd-even: decimal price. Back profit (odds-1)*stake, lay profit = stake.
 * Bookmaker (match1): price is percent. Back profit = stake*price/100, lay profit = stake.
 * Session fancy: the big number is the run line. Size is bhav per 100.
 *   Yes profit = stake*bhav/100, No profit = stake. Loss is the other side.
 */
(function () {
  function getVueRoot() {
    var el = document.getElementById('app');
    return el && el.__vue__ ? el.__vue__.$root : null;
  }

  function round2(n) {
    var x = Number(n);
    if (!isFinite(x)) return 0;
    return Math.round(x * 100) / 100;
  }

  function isRunFancy(gType) {
    return /^(fancy|fancy1|fancy2|khado|meter)$/.test(gType);
  }

  function calcPnL(bet) {
    if (!bet) return { profit: 0, loss: 0 };
    var amount = Number(bet.amount);
    var rate = Number(bet.uRate != null ? bet.uRate : bet.oRate);
    if (!isFinite(amount) || amount <= 0 || !isFinite(rate)) return { profit: 0, loss: 0 };
    var isLay = String(bet.betType || '').toLowerCase().indexOf('lay') !== -1;
    var gType = String(bet.gType || '').toLowerCase();

    if (isRunFancy(gType)) {
      var size = Number(bet.size);
      var bhav = isFinite(size) && size > 0 ? size : 100;
      var variable = round2((amount * bhav) / 100);
      if (isLay) return { profit: round2(amount), loss: variable };
      return { profit: variable, loss: round2(amount) };
    }

    if (gType === 'match1') {
      var percent = round2((rate * amount) / 100);
      if (isLay) return { profit: round2(amount), loss: percent };
      return { profit: percent, loss: round2(amount) };
    }

    if (isLay) return { profit: round2(amount), loss: round2(Math.max(rate - 1, 0) * amount) };
    return { profit: round2(Math.max(rate - 1, 0) * amount), loss: round2(amount) };
  }

  function formatLoss(value) {
    var n = round2(value);
    if (!n) return '0';
    return String(parseFloat(n.toFixed(2)));
  }

  function ensureLossNodes() {
    var stale = document.querySelectorAll('.possible-loss');
    for (var s = 0; s < stale.length; s++) {
      var prev = stale[s].previousElementSibling;
      if (!prev || !prev.classList.contains('possible-win')) stale[s].parentNode.removeChild(stale[s]);
    }
    var wins = document.querySelectorAll('.possible-win');
    for (var i = 0; i < wins.length; i++) {
      var win = wins[i];
      var parent = win.parentElement;
      if (!parent) continue;
      if (parent.querySelector('.possible-loss')) continue;
      var loss = document.createElement('div');
      loss.className = 'possible-loss';
      loss.innerHTML = '<span>Loss:</span> <b class="mb-0 possible-loss-value">0</b>';
      if (win.nextSibling) parent.insertBefore(loss, win.nextSibling);
      else parent.appendChild(loss);
    }
  }

  function paintLoss(lossText) {
    ensureLossNodes();
    var nodes = document.querySelectorAll('.possible-loss-value');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = lossText;
  }

  function updateLossDisplay() {
    var vue = getVueRoot();
    var bet = vue && vue.$store && vue.$store.state ? vue.$store.state.bet : null;
    var pnl = calcPnL(bet);
    var lossText = formatLoss(pnl.loss);
    if (bet && Number(bet.profit) !== pnl.profit) {
      bet.profit = pnl.profit;
      setTimeout(function () { paintLoss(lossText); }, 0);
      setTimeout(function () { paintLoss(lossText); }, 50);
    }
    paintLoss(lossText);
  }

  var lastKey = '';
  function tick() {
    var vue = getVueRoot();
    var bet = vue && vue.$store && vue.$store.state ? vue.$store.state.bet : null;
    var key = bet
      ? [bet.amount, bet.uRate, bet.oRate, bet.size, bet.betType, bet.gType, bet.profit].join('|')
      : '';
    if (key !== lastKey) {
      lastKey = key;
      updateLossDisplay();
      var after = bet
        ? [bet.amount, bet.uRate, bet.oRate, bet.size, bet.betType, bet.gType, bet.profit].join('|')
        : '';
      lastKey = after;
    } else {
      var pnl = calcPnL(bet);
      paintLoss(formatLoss(pnl.loss));
    }
  }

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t) return;
    if (
      t.matches &&
      (t.matches('.stakeinput') ||
        t.matches('#placebetAmountWeb1') ||
        t.matches('input[type="number"]') ||
        (t.className && String(t.className).indexOf('stake') !== -1))
    ) {
      setTimeout(updateLossDisplay, 0);
    }
  }, true);

  document.addEventListener('click', function () {
    setTimeout(updateLossDisplay, 0);
  }, true);

  setInterval(tick, 300);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateLossDisplay);
  } else {
    updateLossDisplay();
  }

  var obs = new MutationObserver(function () {
    ensureLossNodes();
  });
  if (document.body) {
    obs.observe(document.body, { childList: true, subtree: true });
  }
})();

/**
 * MATCH_ODDS runner book: show profit (green) on selected runner and
 * loss (red) on the others — both live (pending stake) and after place.
 * Overrides v-sportbook so desktop themes without v-livebook still work.
 */
(function () {
  function getStore() {
    var el = document.getElementById('app');
    var vue = el && el.__vue__;
    return vue && (vue.$store || (vue.$root && vue.$root.$store)) || null;
  }

  function round2(n) {
    var x = Number(n);
    if (!isFinite(x)) return 0;
    return Math.round(x * 100) / 100;
  }

  function applyBookClass(el, amt) {
    if (amt > 0) {
      el.classList.remove('book-red');
      el.classList.add('book-green');
    } else if (amt < 0) {
      el.classList.remove('book-green');
      el.classList.add('book-red');
    } else {
      el.classList.remove('book-red');
      el.classList.remove('book-green');
    }
  }

  function formatBook(amt) {
    if (!isFinite(amt) || amt === 0) return '';
    return Number(amt).toLocaleString('EN-IN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }

  function eachSodaBet(store, mid, fn) {
    var lists = []
      .concat(store.state.betSoda || [])
      .concat(store.state.unmatchBetSoda || [])
      .concat(store.state.unsettleBetSoda || []);
    for (var i = 0; i < lists.length; i++) {
      var m = lists[i];
      if (!m || String(m.mid) !== String(mid)) continue;
      var rows = m.sdata || [];
      for (var j = 0; j < rows.length; j++) fn(rows[j]);
    }
  }

  function calcFromSoda(store, mid, sid) {
    var total = 0;
    var found = false;
    eachSodaBet(store, mid, function (bet) {
      var gtype = String(bet.gtype || '').toLowerCase();
      if (gtype === 'fancy' || /fancy|khado/i.test(String(bet.mname || ''))) return;
      found = true;
      var stake = Number(bet.amt) || 0;
      var odds = Number(bet.urate != null ? bet.urate : bet.bhav) || 0;
      var isLay = String(bet.btype || '').toLowerCase().indexOf('lay') !== -1;
      var isThis = String(bet.sid) === String(sid);
      if (isLay) {
        total += isThis ? -Math.max(odds - 1, 0) * stake : stake;
      } else {
        total += isThis ? Math.max(odds - 1, 0) * stake : -stake;
      }
    });
    return { amt: round2(total), found: found };
  }

  function calcFromSportbetBook(store, mid, sid) {
    var books = store.state.sportbetBook || [];
    for (var i = 0; i < books.length; i++) {
      var book = books[i];
      if (!book || String(book.mid) !== String(mid)) continue;
      var rows = book.sdata || [];
      for (var j = 0; j < rows.length; j++) {
        if (String(rows[j].sid) === String(sid)) return round2(rows[j].amt);
      }
    }
    return 0;
  }

  function calcPending(store, mid, sid) {
    var bet = store.state.bet;
    if (!bet) return 0;
    if (bet.amount === '' || bet.amount == null || isNaN(Number(bet.amount))) return 0;
    if (String(bet.marketId) !== String(mid)) return 0;
    var gType = String(bet.gType || '').toLowerCase();
    if (gType !== 'match' && gType !== 'cricketcasino') return 0;
    var amount = Number(bet.amount);
    var rate = Number(bet.uRate != null ? bet.uRate : bet.oRate);
    var isLay = String(bet.betType || '').toLowerCase().indexOf('lay') !== -1;
    var isThis = String(bet.sectionId) === String(sid);
    if (isThis) {
      if (isLay) return round2(Math.max(rate - 1, 0) * amount * -1);
      var profit = Number(bet.profit);
      if (isFinite(profit) && profit !== 0) return round2(profit);
      return round2(Math.max(rate - 1, 0) * amount);
    }
    return isLay ? round2(amount) : round2(-amount);
  }

  function sportbookHandler(el, binding) {
    var store = getStore();
    if (!store || !binding || !binding.value) return;
    var mid = binding.value.mid;
    var sid = binding.value.sid;
    var soda = calcFromSoda(store, mid, sid);
    var amt = soda.found ? soda.amt : calcFromSportbetBook(store, mid, sid);
    amt = round2(amt + calcPending(store, mid, sid));
    applyBookClass(el, amt);
    el.innerHTML = formatBook(amt);
  }

  function walkVue(vm, visit) {
    if (!vm) return;
    visit(vm);
    var kids = vm.$children || [];
    for (var i = 0; i < kids.length; i++) walkVue(kids[i], visit);
  }

  function findMarketSections(marketId) {
    var store = getStore();
    var el = document.getElementById('app');
    var root = el && el.__vue__;
    if (!root) return [];
    var found = [];
    walkVue(root, function (vm) {
      var md = vm.marketDataNew;
      if (!md && vm.$props) md = vm.$props.marketDataNew;
      if (!md || String(md.mid) !== String(marketId)) return;
      var sections = md.section || md.sections || [];
      if (!Array.isArray(sections) || !sections.length) return;
      found = sections
        .map(function (s) {
          return { nat: s.nat || s.nation || '', sid: s.sid };
        })
        .filter(function (s) {
          return s.sid != null && s.sid !== '';
        });
    });
    return found;
  }

  function enrichBetMarket() {
    var store = getStore();
    var bet = store && store.state && store.state.bet;
    if (!bet || !bet.marketId) return;
    var gType = String(bet.gType || '').toLowerCase();
    if (gType !== 'match' && gType !== 'match1' && gType !== 'cricketcasino') return;
    if (Array.isArray(bet.market) && bet.market.length) return;
    var sections = findMarketSections(bet.marketId);
    if (sections.length) bet.market = sections;
  }

  var tracked = [];

  function trackEl(el, binding) {
    for (var i = 0; i < tracked.length; i++) {
      if (tracked[i].el === el) {
        tracked[i].binding = binding;
        return;
      }
    }
    tracked.push({ el: el, binding: binding });
  }

  function refreshTracked() {
    enrichBetMarket();
    for (var i = tracked.length - 1; i >= 0; i--) {
      var item = tracked[i];
      if (!item.el || !document.body.contains(item.el)) {
        tracked.splice(i, 1);
        continue;
      }
      sportbookHandler(item.el, item.binding);
    }
  }

  function installDirective() {
    var Vue = window.Vue;
    if (!Vue || typeof Vue.directive !== 'function') {
      setTimeout(installDirective, 50);
      return;
    }
    Vue.directive('sportbook', function (el, binding) {
      trackEl(el, binding);
      sportbookHandler(el, binding);
    });
  }

  installDirective();
  setInterval(refreshTracked, 250);
  document.addEventListener('input', function () {
    setTimeout(refreshTracked, 0);
  }, true);
  document.addEventListener('click', function () {
    setTimeout(refreshTracked, 0);
  }, true);
})();

// Automatically ensure Casino Live TV iframe always uses stream.trubets365.com/?id=...
(function () {
  function getGameIdFromPage() {
    try {
      var path = window.location.pathname || '';
      var m = path.match(/\/casino\/([^/?#]+)/i);
      if (m && m[1]) return m[1];
    } catch (_) {}
    return '';
  }

  function patchCasinoIframe(iframe) {
    if (!iframe) return;
    var src = iframe.getAttribute('src') || '';
    if (src.indexOf('/casinotv') !== -1) return;
    var m = src.match(/[?&]id=([^&#]+)/i) || src.match(/\/(?:newmediaplayer|mediaplayer)(?:casino)?\/(?:virtual\/)?([^/]+)/i);
    var id = (m && m[1]) ? m[1] : '';
    if (!id) return;
    var cleanId = decodeURIComponent(id).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) return;
    var target = '/casinotv?id=' + cleanId;
    if (src !== target) iframe.setAttribute('src', target);
  }

  function patchSportIframe(iframe) {
    if (!iframe) return;
    var src = iframe.getAttribute('src') || '';
    if (src.indexOf('allpanelex') !== -1 || src.indexOf('cricketv') !== -1) {
      var m = src.match(/(\d{6,})/);
      if (m && m[1]) {
        iframe.setAttribute('src', '/sporttv/' + m[1] + '?id=' + m[1]);
      }
    }
  }

  function scanIframes() {
    var iframes = document.querySelectorAll('.casino-video iframe, .video-box iframe, iframe[src*="newmediaplayer"], iframe[src*="mediaplayer"]');
    for (var i = 0; i < iframes.length; i++) {
      patchCasinoIframe(iframes[i]);
    }
    var sportIframes = document.querySelectorAll('.video-tv iframe, iframe[src*="cricketv"], iframe[src*="allpanelex"]');
    for (var j = 0; j < sportIframes.length; j++) {
      patchSportIframe(sportIframes[j]);
    }
  }

  if (typeof MutationObserver !== 'undefined') {
    var observer = new MutationObserver(function () {
      scanIframes();
    });
    try {
      observer.observe(document.documentElement || document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      });
    } catch (_) {}
  }
  setInterval(scanIframes, 250);
  window.addEventListener('DOMContentLoaded', scanIframes);
  window.addEventListener('load', scanIframes);
})();


// desktop live tv injector
// Vue only mounts the live iframe when isTablet is true, so desktop game pages
// open the TV panel with an empty box. Insert the player iframe ourselves.
(function () {
  function getStore() {
    var el = document.getElementById('app');
    var vue = el && el.__vue__;
    return vue && (vue.$store || (vue.$root && vue.$root.$store)) || null;
  }

  var openedFor = '';

  function boxVisible(box) {
    if (!box || !box.isConnected) return false;
    var node = box;
    while (node && node !== document.documentElement) {
      var cs = window.getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      node = node.parentElement;
    }
    return box.getClientRects().length > 0 && box.offsetWidth > 8 && box.offsetHeight > 8;
  }

  function demoLiveLocked() {
    try {
      var raw = localStorage.getItem('user');
      var user = raw ? JSON.parse(raw) : null;
      if (!user) return false;
      if (user.isDemoUser === true || user.isDemoUser === 1 || user.isDemoUser === '1') return true;
      var name = String(user.uname || user.username || '').toLowerCase();
      return name === 'demo';
    } catch (err) {
      return false;
    }
  }

function syncDesktopTv() {
    var store = getStore();
    var state = store && store.state;
    var onSport = /\/sport\/game\//.test(location.pathname || '');
    if (onSport && state && openedFor !== location.pathname) {
      openedFor = location.pathname;
      state.showTv = false;
      state.tvUrl = '';
    }
    var show = !!(state && state.showTv && state.tvUrl);
    var url = show ? String(state.tvUrl) : '';
    if (show && demoLiveLocked()) {
      url = '/demo-tv-lock.html?v=20261025tvdemo1';
      if (state.tvUrl !== url) state.tvUrl = url;
    }
    var boxes = document.querySelectorAll('.video-tv');
    var visibleVue = false;
    for (var v = 0; v < boxes.length; v++) {
      if (!boxVisible(boxes[v])) continue;
      var existing = boxes[v].querySelector('iframe:not([data-desktop-tv])');
      var existingSrc = existing && existing.getAttribute('src');
      if (existingSrc && existingSrc !== 'about:blank') visibleVue = true;
    }
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var frame = box.querySelector('iframe[data-desktop-tv]');
      var vueFrame = box.querySelector('iframe:not([data-desktop-tv])');
      // Never start a second player in a hidden box. Phones already have the
      // visible mobile iframe; the sidebar box is display:none and was still
      // loading the same commentary.
      if (!show || !boxVisible(box) || vueFrame || visibleVue) {
        if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
        continue;
      }
      if (!frame) {
        frame = document.createElement('iframe');
        frame.setAttribute('data-desktop-tv', '1');
        frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
        frame.setAttribute('allowfullscreen', 'true');
        box.appendChild(frame);
      }
      if (frame.getAttribute('src') !== url) frame.setAttribute('src', url);
    }
    silenceHiddenSportPlayers();
  }

  function silenceHiddenSportPlayers() {
    var frames = document.querySelectorAll('.video-tv iframe');
    for (var i = 0; i < frames.length; i++) {
      var frame = frames[i];
      var box = frame.closest ? frame.closest('.video-tv') : frame.parentNode;
      var src = frame.getAttribute('src') || '';
      if (!boxVisible(box)) {
        if (src && src !== 'about:blank') {
          frame.setAttribute('data-held-src', src);
          frame.setAttribute('src', 'about:blank');
        }
      } else if ((!src || src === 'about:blank') && frame.getAttribute('data-held-src')) {
        frame.setAttribute('src', frame.getAttribute('data-held-src'));
        frame.removeAttribute('data-held-src');
      }
    }
  }

  setInterval(syncDesktopTv, 500);
  window.addEventListener('resize', syncDesktopTv);
  window.addEventListener('pageshow', syncDesktopTv);
  if (window.MutationObserver && document.documentElement) {
    var queued = false;
    new MutationObserver(function () {
      if (queued) return;
      queued = true;
      setTimeout(function () {
        queued = false;
        syncDesktopTv();
      }, 60);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
})();

// On a phone, the live-TV expand control opens a floating window and the
// player fullscreen covers the odds. Keep the picture in the same box and
// only make that box larger, so the markets stay on the page.
(function () {
  var expanded = false;

  function isPhone() {
    return window.matchMedia && window.matchMedia('(max-width: 991px)').matches;
  }

  function visibleBox() {
    var boxes = document.querySelectorAll('.video-tv');
    var i;
    for (i = 0; i < boxes.length; i++) {
      if (boxes[i].classList.contains('hide-tv')) continue;
      var rect = boxes[i].getBoundingClientRect();
      if (rect.width > 8 && rect.height > 8) return boxes[i];
    }
    return document.querySelector('.video-tv');
  }

  function setExpanded(on) {
    var boxes = document.querySelectorAll('.video-tv');
    var i;
    for (i = 0; i < boxes.length; i++) boxes[i].classList.remove('tv-inline-full');
    expanded = !!on && isPhone();
    if (expanded) {
      var box = visibleBox();
      if (box) {
        box.classList.remove('hide-tv');
        box.classList.add('tv-inline-full');
        try { box.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }
    paintButtons();
  }

  function paintButtons() {
    if (!isPhone()) return;
    if (expanded) {
      var current = visibleBox();
      if (current && !current.classList.contains('tv-inline-full')) current.classList.add('tv-inline-full');
    }
    var boxes = document.querySelectorAll('.video-tv');
    var i;
    for (i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var hidden = box.classList.contains('hide-tv') && !box.classList.contains('tv-inline-full');
      var btn = box.querySelector('.tv-inline-zoom');
      if (hidden || box.getBoundingClientRect().height < 8) {
        if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
        continue;
      }
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tv-inline-zoom';
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          var host = ev.currentTarget.closest('.video-tv');
          setExpanded(!(host && host.classList.contains('tv-inline-full')));
        });
        box.appendChild(btn);
      }
      var on = box.classList.contains('tv-inline-full');
      btn.setAttribute('aria-label', on ? 'Shrink video' : 'Enlarge video');
      btn.innerHTML = on
        ? '<i class="fas fa-compress"></i>'
        : '<i class="fas fa-expand"></i>';
    }
  }

  document.addEventListener('click', function (e) {
    if (!isPhone()) return;
    var icon = e.target && e.target.closest && e.target.closest('.tv-expand');
    if (!icon) return;
    e.preventDefault();
    e.stopPropagation();
    var host = icon.closest('.video-tv') || visibleBox();
    var storeEl = document.getElementById('app');
    var vue = storeEl && storeEl.__vue__;
    var store = vue && (vue.$store || (vue.$root && vue.$root.$store));
    if (store && store.state) {
      store.state.showTv = true;
      store.state.showTvTo = 'sidebar';
    }
    setExpanded(!(host && host.classList.contains('tv-inline-full')));
  }, true);

  function onFullscreen() {
    if (!isPhone()) return;
    var fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fs) return;
    var box = fs.closest && fs.closest('.video-tv');
    if (!box && fs.tagName === 'IFRAME' && fs.parentElement && fs.parentElement.classList.contains('video-tv')) {
      box = fs.parentElement;
    }
    if (!box) return;
    var exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) {
      try { exit.call(document); } catch (err) {}
    }
    setExpanded(true);
  }

  document.addEventListener('fullscreenchange', onFullscreen);
  document.addEventListener('webkitfullscreenchange', onFullscreen);
  var zoomLevel = 1;

  function activeFrame(box) {
    var frames = box.querySelectorAll('iframe');
    var i;
    for (i = 0; i < frames.length; i++) {
      if (frames[i].getBoundingClientRect().height > 20) return frames[i];
    }
    return frames[0] || null;
  }

  function applyZoom(box) {
    var frame = activeFrame(box);
    if (!frame) return;
    box.classList.remove('tv-inline-full');
    frame.style.transformOrigin = 'center center';
    frame.style.transform = zoomLevel > 1 ? 'scale(' + zoomLevel + ')' : '';
    box.style.overflow = 'hidden';
  }

  function playerVideo(box) {
    var frame = activeFrame(box);
    var doc = null;
    try { doc = frame && frame.contentDocument; } catch (err) { doc = null; }
    if (!doc) return null;
    var nodes = doc.querySelectorAll('video');
    var i, best = null;
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i].videoWidth > 0) best = nodes[i];
    }
    return best || nodes[0] || null;
  }

  var savedVolume = 1;
  var volumeDir = 1;

  function volumeNow(box) {
    var node = playerVideo(box);
    if (!node || node.muted || node.volume === 0) return 0;
    return node.volume;
  }

  function paintVolumeIcon(box, value) {
    var icon = box.querySelector('.tv-speaker i');
    if (icon) {
      if (value <= 0) icon.className = 'fas fa-volume-mute';
      else if (value < 0.6) icon.className = 'fas fa-volume-down';
      else icon.className = 'fas fa-volume-up';
    }
    var pct = box.querySelector('.tv-vol-pct');
    if (pct) pct.textContent = Math.round((value || 0) * 100) + '%';
    var speaker = box.querySelector('.tv-speaker');
    if (speaker) speaker.setAttribute('aria-label', 'Volume ' + Math.round((value || 0) * 100) + '%');
  }

  function applyTvVolume(box, value) {
    var next = Math.max(0, Math.min(1, Math.round(value * 10) / 10));
    if (next > 0) savedVolume = next;
    var frame = activeFrame(box);
    var doc = null;
    try { doc = frame && frame.contentDocument; } catch (err) { doc = null; }
    var nodes = doc ? doc.querySelectorAll('video') : [];
    var i;
    for (i = 0; i < nodes.length; i++) {
      nodes[i].volume = next;
      nodes[i].muted = next === 0;
      if (next > 0) {
        var play = nodes[i].play();
        if (play && play.catch) play.catch(function () {});
      }
      try {
        if (nodes[i].player && next === 0 && nodes[i].player.mute) nodes[i].player.mute();
        if (nodes[i].player && next > 0 && nodes[i].player.unMute) nodes[i].player.unMute();
        if (nodes[i].player && nodes[i].player.setVolume) nodes[i].player.setVolume(next);
      } catch (err) {}
    }
    paintVolumeIcon(box, next);
    return next;
  }

  function paintMobileControls() {
    if (!isPhone()) return;
    var box = visibleBox();
    if (!box || box.getBoundingClientRect().height < 20) return;
    var bar = box.querySelector('.tv-mobile-controls');
    if (bar && bar.querySelector('.tv-vol-up, .tv-vol-down')) {
      bar.parentNode.removeChild(bar);
      bar = null;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'tv-mobile-controls';
      bar.innerHTML = '<button type="button" class="tv-speaker" aria-label="Volume"><i class="fas fa-volume-up"></i><span class="tv-vol-pct">0%</span></button>';
      bar.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest && ev.target.closest('button');
        if (!btn || !btn.classList.contains('tv-speaker')) return;
        ev.preventDefault();
        ev.stopPropagation();
        var host = btn.closest('.video-tv');
        var current = volumeNow(host);
        if (current >= 1) volumeDir = -1;
        if (current <= 0) volumeDir = 1;
        var next = Math.round((current + volumeDir * 0.2) * 10) / 10;
        if (next >= 1) { next = 1; volumeDir = -1; }
        if (next <= 0) { next = 0; volumeDir = 1; }
        applyTvVolume(host, next);
      });
      box.appendChild(bar);
    }
    paintVolumeIcon(box, volumeNow(box));
  }

  setInterval(paintMobileControls, 800);
  setInterval(paintButtons, 800);
})();


// Round header balances that JS prints as long floats.
(function () {
  var longFloat = /-?\d+\.\d{8,}/g;
  function tidyText(text) {
    if (!text || text.indexOf('.') < 0 || !/\d+\.\d{8,}/.test(text)) return text;
    return text.replace(longFloat, function (num) {
      var n = Number(num);
      return Number.isFinite(n) ? n.toFixed(2) : num;
    });
  }
  function tidyNode(node) {
    if (!node || node.nodeType !== 3) return;
    var next = tidyText(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
  }
  function walk(root) {
    if (!root || !root.querySelectorAll) return;
    var roots = root.querySelectorAll('.balance, .balance-value, .bal-point, .header-right, .banner-user-bal, .menu-scrolable');
    Array.prototype.forEach.call(roots, function (el) {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(tidyNode);
    });
  }
  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(function () {
      queued = false;
      walk(document.body);
    }, 200);
  }
  function boot() {
    walk(document.body);
    if (!window.MutationObserver || !document.body) return;
    var obs = new MutationObserver(schedule);
    obs.observe(document.body, { subtree: true, childList: true, characterData: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();


// User-panel header shows only the product menu.
(function () {
  var allow = {
    crash: "Crash",
    lottery: "Lottery",
    exchange: "Exchange",
    "live casino": "Live Casino",
    slot: "Slot",
    "fantasy game": "Fantasy Game",
    "fantasy games": "Fantasy Game"
  };

  function norm(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function label(li) {
    return norm(li.innerText || li.textContent);
  }

  function setLabel(li, text) {
    var link = li.querySelector("a, span") || li;
    var walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      if (norm(node.nodeValue)) {
        if (norm(node.nodeValue) !== norm(text)) node.nodeValue = text;
        return;
      }
    }
  }

  function apply() {
    var lists = document.querySelectorAll("ul");
    var i, j;
    for (i = 0; i < lists.length; i++) {
      var ul = lists[i];
      var items = [];
      var hasCrash = false;
      for (j = 0; j < ul.children.length; j++) {
        var child = ul.children[j];
        if (!child || child.tagName !== "LI") continue;
        items.push(child);
        if (label(child) === "crash") hasCrash = true;
      }
      if (!hasCrash) continue;
      for (j = 0; j < items.length; j++) {
        var li = items[j];
        var key = label(li);
        if (!key) continue;
        if (allow[key]) {
          li.style.removeProperty("display");
          if (key === "fantasy games") setLabel(li, "Fantasy Game");
        } else {
          li.style.display = "none";
        }
      }
    }
  }

  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(function () {
      queued = false;
      apply();
    }, 50);
  }

  function boot() {
    apply();
    if (!window.MutationObserver || !document.body) return;
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();


// Show the fresh demo balance in the header after logout and login.
// The header reads store.state.user.bal, while demo login writes userDetails.
(function () {
  function getStore() {
    var el = document.getElementById("app");
    var vue = el && el.__vue__;
    if (!vue) return null;
    return vue.$store || (vue.$root && vue.$root.$store) || null;
  }

  function syncDemoHeader() {
    var store = getStore();
    if (!store || !store.state) return;
    var details = store.state.userDetails;
    if (!details || details.isDemoUser !== true || !details.token) return;
    var shown = store.state.user || {};
    if (shown.token === details.token) return;
    store.state.user = Object.assign({}, shown, details, {
      uname: "demo",
      username: "demo",
      balance: 1500,
      bal: 1500,
      availBal: 1500,
      exposure: 0,
      exp: 0
    });
  }

  setInterval(syncDemoHeader, 250);
})();


/* header-balance-layout */
(function () {
  var css = ".balance.d-none-mobile .balance-value{display:block;line-height:1.25;white-space:nowrap}.text-center.d-none-desktop.bal-point{white-space:nowrap}";
  var tag = document.createElement("style");
  tag.id = "header-balance-layout";
  tag.textContent = css;
  document.head.appendChild(tag);
})();

/* reference-lobby-banners */
(function () {
  var SIDE = "https://sitethemedata.com/sitethemes/common1/front/sidebanners/";
  var MAIN = "/public/banners/";
  var TRENDING = [
    { image: "1790001571221.webp", gtype: "slot", pid: 64, catid: 173, gmid: "859" },
    { image: "1792403076500.webp", gtype: "fantasy", gmid: "aviator", ftype: "spribe" },
    { image: "1792491283262.jpg", gtype: "Casino", ctype: 1, gmid: "221000", tabId: 2, ename: "Speed Roulette" },
    { image: "1792742442003.webp", gtype: "fantasy", gmid: "pilot-chicken", ftype: "spribe" },
    { image: "1790057041808.webp", gtype: "slot", pid: 64, catid: 173, gmid: "807" },
    { image: "1792766241897.webp", gtype: "fantasy", gmid: "goal", ftype: "spribe" },
    { image: "1790055456776.webp", gtype: "slot", pid: 64, catid: 173, gmid: "302" },
    { image: "1792769932912.webp", gtype: "fantasy", gmid: "mines", ftype: "spribe" },
    { image: "1791954497592.jpg", gtype: "Casino", ctype: 1, gmid: "72100", tabId: 203, ename: "Big Cock Knockout" },
    { image: "1784278387922.webp", gtype: "Casino", ctype: 4, gmid: "poker20", tabId: 21, ename: "20-20 Poker" },
    { image: "1790401470571.png", gtype: "Casino", ctype: 4, gmid: "superover2", tabId: 35, ename: "Super Over2" },
    { image: "1786954491579.webp", gtype: "Casino", ctype: 4, gmid: "dt20", tabId: 23, ename: "20-20 Dragon Tiger" },
    { image: "1790401501582.png", gtype: "Casino", ctype: 4, gmid: "ourroullete", tabId: 35, ename: "Unique Roulette" },
    { image: "1784280839868.webp", gtype: "Casino", ctype: 4, gmid: "queen", tabId: 40, ename: "Queen" },
    { image: "1790401671450.webp", gtype: "Casino", ctype: 4, gmid: "aaa", tabId: 35, ename: "Amar Akbar Anthony" },
    { image: "1786954469213.webp", gtype: "Casino", ctype: 4, gmid: "card32", tabId: 24, ename: "32 Cards A" },
    { image: "1790401718572.webp", gtype: "Casino", ctype: 4, gmid: "baccarat", tabId: 35, ename: "Baccarat" },
    { image: "1790401741506.png", gtype: "Casino", ctype: 4, gmid: "dolidana", tabId: 35, ename: "Dolidana" },
    { image: "1790401764477.png", gtype: "Casino", ctype: 4, gmid: "ab4", tabId: 35, ename: "ANDAR BAHAR 150 cards" }
  ];
  var HOME = [
    { image: "1792954544509.webp", gtype: "fantasy", gmid: "mines", ftype: "spribe" },
    { image: "1792993660347.webp", gtype: "" },
    { image: "1792954529479.webp", gtype: "Casino", ctype: 4, gmid: "joker120", tabId: 20, ename: "Unlimited Joker 20-20" },
    { image: "1791956801622.jpg", gtype: "Casino", ctype: 1, gmid: "221000", tabId: 203, ename: "Speed Roulette" },
    { image: "1792954681005.webp", gtype: "Casino", ctype: 4, gmid: "ab4", tabId: 26, ename: "ANDAR BAHAR 150 cards" },
    { image: "1792991891934.webp", gtype: "fantasy", gmid: "color_prediction", ftype: "Dim Fantasy" },
    { image: "1792954551990.webp", gtype: "" },
    { image: "1792991913735.webp", gtype: "slot", pid: 64, catid: 173, gmid: "302" },
    { image: "1792954561194.webp", gtype: "" }
  ];

  fetch("/public/banners/reference-banners.json", { cache: "no-store" })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (data) {
      if (!data) return;
      if (Array.isArray(data.home) && data.home.length) HOME = data.home;
      if (Array.isArray(data.trending) && data.trending.length) TRENDING = data.trending;
      if (data.homePath) MAIN = data.homePath;
      if (data.sidePath) SIDE = data.sidePath;
    })
    .catch(function () {});

  function applyBanners(root) {
    function walk(vm, depth) {
      if (!vm || depth > 8) return;
      var data = vm.$data;
      if (data) {
        if (Array.isArray(data.themeSideBanners)) {
          var sideNow = data.themeSideBanners[0] && data.themeSideBanners[0].image;
          if (sideNow !== TRENDING[0].image || data.themeSideBanners.length !== TRENDING.length) data.themeSideBanners = TRENDING.slice();
          if (data.themeSideBannerPath) data.themeSideBannerPath = SIDE;
          if (!data.themeBanners || !data.themeBanners.length) data.themeBannerPath = SIDE;
          else if (data.themeBannerPath && String(data.themeBannerPath).indexOf("sidebanners") >= 0) data.themeBannerPath = SIDE;
        }
        if (Array.isArray(data.themeBanners) && data.themeBanners.length) {
          var mainNow = data.themeBanners[0] && data.themeBanners[0].image;
          if (mainNow !== HOME[0].image || data.themeBanners.length !== HOME.length) data.themeBanners = HOME.slice();
          data.themeBannerPath = MAIN;
        }
      }
      (vm.$children || []).forEach(function (child) { walk(child, depth + 1); });
    }
    walk(root, 0);
  }

  function showGamePopup() {
    if (window.phbjlWelcomeAlreadySeen && window.phbjlWelcomeAlreadySeen()) {
      if (localStorage.getItem("isLoggedin") === "true") localStorage.setItem("isLoggedin", "false");
      return;
    }
    if (document.querySelector(".home-modal.show")) {
      setTimeout(function () {
        if (document.querySelector(".home-modal.show") && window.phbjlMarkWelcomeSeen) window.phbjlMarkWelcomeSeen();
      }, 400);
      return;
    }
    if (localStorage.getItem("isLoggedin") !== "true") return;
    var app = document.querySelector("#app");
    var root = app && app.__vue__;
    if (!root) return;
    var host = null;
    (function walk(vm, depth, seen) {
      if (!vm || depth > 8 || seen.has(vm) || host) return;
      seen.add(vm);
      if (vm.$refs && vm.$refs.welcomeBannerModal) host = vm;
      (vm.$children || []).forEach(function (child) { walk(child, depth + 1, seen); });
    })(root, 0, new Set());
    if (!host || host._welcomeOpening) return;
    host._welcomeOpening = true;
    fetch("/api/front_open/welcomebanners", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }).then(function (res) { return res.json(); }).then(function (body) {
      var banner = body && body.data && body.data.welcome_banner;
      var mobile = window.innerWidth < 1280;
      var file = banner && (mobile ? (banner.img_mobile || banner.img_desktop) : (banner.img_desktop || banner.img_mobile));
      if (!file) { host._welcomeOpening = false; return; }
      host.welcomebanner = "/sitethemedata.com/common/wel-banner/" + file;
      host.welcomeMsg = banner.bdesc || "";
      host.showModal = true;
      host.$nextTick(function () {
        if (host.$refs.welcomeBannerModal && host.$refs.welcomeBannerModal.show) host.$refs.welcomeBannerModal.show();
        setTimeout(function () {
          var open = document.querySelector(".home-modal.show");
          if (open && window.phbjlMarkWelcomeSeen) window.phbjlMarkWelcomeSeen();
          else localStorage.setItem("isLoggedin", "false");
        }, 400);
      });
    }).catch(function () { host._welcomeOpening = false; });
  }

  function tick() {
    var app = document.querySelector("#app");
    var root = app && app.__vue__;
    if (!root) return;
    applyBanners(root);
    if (localStorage.getItem("isLoggedin") === "true" || (root.$store && root.$store.state && root.$store.state.token)) {
      showGamePopup();
    }
  }
  setInterval(tick, 1000);
})();

/* live cricket scoreboard. Does not change the live TV iframe. */
(function () {
  var ORIGIN = 'https://dzfytm4o128av.cloudfront.net';
  var box = null;
  var frame = null;
  var awaiting = false;
  var attempts = 0;
  var timer = null;

  function gameVm() {
    var app = document.querySelector('#app');
    var root = app && app.__vue__;
    if (!root) return null;
    var found = null;
    (function walk(vm, depth, seen) {
      if (!vm || depth > 8 || seen.has(vm) || found) return;
      seen.add(vm);
      var data = vm.$data;
      if (data && data.gameDetail && data.gameDetail.gmid) found = vm;
      (vm.$children || []).forEach(function (child) { walk(child, depth + 1, seen); });
    })(root, 0, new Set());
    return found;
  }

  function fallbackHeight() {
    var width = window.innerWidth || 1200;
    if (width <= 480) return 130;
    if (width <= 768) return 162;
    if (width < 1100) return 180;
    return 240;
  }

  function applyHeight(height) {
    if (!frame) return;
    frame.style.height = height + 'px';
    frame.setAttribute('height', String(height));
  }

  function requestResize() {
    if (!frame || !frame.contentWindow || !awaiting) return;
    try {
      frame.contentWindow.postMessage({ type: 'scoreboard:resize:connect', version: 1 }, ORIGIN);
    } catch (err) {}
    if (++attempts < 20) timer = setTimeout(requestResize, 500);
  }

  function connectResize() {
    clearTimeout(timer);
    attempts = 0;
    awaiting = true;
    applyHeight(fallbackHeight());
    requestResize();
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== ORIGIN || !frame || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.type !== 'scoreboard:resize' || data.version !== 1) return;
    var height = data.height;
    if (!Number.isInteger(height) || height < 48 || height > 1400) return;
    clearTimeout(timer);
    awaiting = false;
    applyHeight(height);
  });

  function ensureFrame(gmid) {
    if (!box) {
      box = document.createElement('div');
      box.className = 'scoreboard-embed-container';
      box.setAttribute('data-added', '1');
      box.style.cssText = 'width:100%;flex:0 0 100%;display:block;min-width:0;position:relative;z-index:2;';
    }
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'scoreboard-embed-frame';
      frame.title = 'Live cricket scoreboard';
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.width = '100%';
      frame.style.cssText = 'width:100%;border:0;display:block;background:#0b1220';
      frame.addEventListener('load', connectResize);
      box.appendChild(frame);
      applyHeight(fallbackHeight());
    }
    if (frame.getAttribute('data-gmid') !== String(gmid)) {
      frame.setAttribute('data-gmid', String(gmid));
      applyHeight(fallbackHeight());
      frame.src = ORIGIN + '/embed/' + encodeURIComponent(gmid) + '?theme=dark';
    }
  }

  function mountScore() {
    var detail = document.querySelector('.detail-page-container');
    if (!detail) return;
    var vm = gameVm();
    var game = vm && vm.$data && vm.$data.gameDetail;
    var gmid = game && game.gmid;
    var etid = String((game && game.etid) || '');
    var cricket = etid === '4' || detail.classList.contains('cricket-detail') || !!detail.querySelector('.sport4');
    var live = Number(game && game.scard) > 0 || Number(game && game.iplay) > 0;
    if (!(cricket && gmid && live)) {
      if (box && box.parentNode) box.parentNode.removeChild(box);
      return;
    }
    var banner = detail.querySelector('.scorecard-banner');
    if (banner) banner.remove();
    ensureFrame(gmid);
    if (box.parentNode !== detail) detail.insertBefore(box, detail.firstChild);
  }

  setInterval(mountScore, 1000);
})();

/* Score animation for every sport except cricket, which uses the embed above.
   The match page only fills this iframe after the eye icon is clicked, so
   start it as soon as the match has a graphic id. */
(function () {
  var mountedKey = '';
  var ownedUrl = '';

  function uuid() {
    if (window.crypto && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().toUpperCase();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      var v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    }).toUpperCase();
  }

  function gameVm() {
    var app = document.querySelector('#app');
    var root = app && app.__vue__;
    if (!root) return null;
    var found = null;
    (function walk(vm, depth, seen) {
      if (!vm || depth > 12 || seen.has(vm) || found) return;
      seen.add(vm);
      var data = vm.$data;
      if (data && data.gameDetail && data.gameDetail.gmid && Object.prototype.hasOwnProperty.call(data, 'animationUrl')) found = vm;
      (vm.$children || []).forEach(function (child) { walk(child, depth + 1, seen); });
    })(root, 0, new Set());
    return found;
  }

  function clearOwned(vm) {
    if (vm && ownedUrl && vm.animationUrl === ownedUrl) {
      vm.animationUrl = '';
      if (vm.slideTo === 'animation') vm.slideTo = 'none';
    }
    ownedUrl = '';
    mountedKey = '';
  }

  function mountAnimation() {
    var detail = document.querySelector('.detail-page-container');
    var vm = gameVm();
    if (!detail || !vm) return;
    var game = vm.$data.gameDetail;
    var etid = String((game && game.etid) || '');
    var gtv = Number(game && game.gtv || 0);
    var gmid = game && game.gmid;
    var cricket = etid === '4' || detail.classList.contains('cricket-detail') || !!detail.querySelector('.sport4');
    if (!gmid || !gtv || cricket) {
      clearOwned(vm);
      return;
    }
    if (!gtv) {
      if (!vm.__scoreLookup) vm.__scoreLookup = {};
      if (!vm.__scoreLookup[gmid]) {
        vm.__scoreLookup[gmid] = true;
        fetch('/api/front/gamedetailPrivate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gmid: Number(gmid), etid: Number(etid) || etid })
        }).then(function (res) { return res.json(); }).then(function (json) {
          var row = json && json.data && json.data[0];
          if (row && Number(row.gtv) && vm.$data.gameDetail && String(vm.$data.gameDetail.gmid) === String(gmid)) {
            vm.$data.gameDetail.gtv = Number(row.gtv);
            if (row.scard != null) vm.$data.gameDetail.scard = row.scard;
          } else {
            vm.__scoreLookup[gmid] = false;
          }
        }).catch(function () { vm.__scoreLookup[gmid] = false; });
      }
      return;
    }
    var key = String(gmid) + ':' + String(gtv);
    if (mountedKey === key && vm.animationUrl) return;
    ownedUrl = '/sport-score/' + encodeURIComponent(String(gtv)) + '/1';
    vm.animationUrl = ownedUrl;
    if (!vm.slideTo || vm.slideTo === 'none') vm.slideTo = 'animation';
    mountedKey = key;
  }

  setInterval(mountAnimation, 1000);
})();

(function () {
  var POKI = "https://sitethemedata.com/casino_icons/other/bcslot/creedroomz/500000203.jpg?v=20261025img";
  var BONUS = "https://sitethemedata.com/casino_icons/slot/Jili/261.jpg?v=20261025img";
  function swapArt(value) {
    if (!value) return value;
    var next = value;
    if (next.indexOf("500000203") !== -1 && next.indexOf("v=20261025img") === -1) {
      next = next.replace(/url\((['"]?)[^)'"]*500000203(?:v2)?\.jpg(?:\?[^)'"]*)?\1\)/g, 'url("' + POKI + '")');
    }
    if (next.indexOf("Jili/261.jpg") !== -1 && next.indexOf("v=20261025img") === -1) {
      next = next.replace(/url\((['"]?)[^)'"]*Jili\/261\.jpg(?:\?[^)'"]*)?\1\)/g, 'url("' + BONUS + '")');
    }
    return next;
  }
  function fixCrashArt() {
    var nodes = document.querySelectorAll(".casino-banner-item div, .casino-banner-item img");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var bg = el.style.backgroundImage || "";
      var next = swapArt(bg);
      if (next !== bg) el.style.backgroundImage = next;
      if (el.tagName === "IMG" && el.getAttribute("src")) {
        var src = el.getAttribute("src");
        if (src.indexOf("500000203") !== -1 && src.indexOf("v=20261025img") === -1) el.src = POKI;
        if (src.indexOf("Jili/261.jpg") !== -1 && src.indexOf("v=20261025img") === -1) el.src = BONUS;
      }
    }
  }
  fixCrashArt();
  setInterval(fixCrashArt, 1000);
})();


(function () {
  var openSlip = null;
  var lockedY = null;
  var pendingY = null;

  function pageY() {
    if (lockedY != null) return lockedY;
    return window.scrollY || document.documentElement.scrollTop || 0;
  }

  function lockPage(y) {
    var body = document.body;
    if (!body) return;
    if (lockedY == null) lockedY = y;
    body.classList.add("phbjl-slip-lock");
    body.style.setProperty("position", "fixed", "important");
    body.style.setProperty("left", "0", "important");
    body.style.setProperty("right", "0", "important");
    body.style.setProperty("width", "100%", "important");
    body.style.setProperty("top", (-lockedY) + "px", "important");
  }

  function unlockPage() {
    if (lockedY == null && !(document.body && document.body.classList.contains("phbjl-slip-lock"))) return;
    var y = lockedY || 0;
    lockedY = null;
    var body = document.body;
    if (body) {
      body.classList.remove("phbjl-slip-lock");
      body.style.position = "";
      body.style.left = "";
      body.style.right = "";
      body.style.width = "";
      body.style.top = "";
    }
    window.scrollTo(0, y);
  }

  document.addEventListener("pointerdown", function (ev) {
    if (window.innerWidth >= 1280) return;
    var t = ev.target && ev.target.closest && ev.target.closest(
      ".detail-page-container .bl-box, .detail-page-container .phbjl-cashout, .detail-page-container .bet-odds"
    );
    if (!t) return;
    pendingY = pageY();
    var ticks = 0;
    var watch = setInterval(function () {
      ticks += 1;
      fitMobileSlip();
      if (document.querySelector(".modal-placebet.show") || ticks > 15) clearInterval(watch);
    }, 40);
  }, true);

  function fitMobileSlip() {
    var detail = document.querySelector(".detail-page-container");
    var modal = document.querySelector(".modal-placebet.show");
    var mobile = window.innerWidth < 1280;
    if (detail && detail.getAttribute("data-slip-pad")) {
      detail.style.paddingTop = "";
      detail.removeAttribute("data-slip-pad");
    }
    var score = document.querySelector(".scoreboard-embed-container");
    if (!mobile || !modal) {
      openSlip = null;
      unlockPage();
      if (score && score.getAttribute("data-slip-z")) {
        score.style.zIndex = "2";
        score.removeAttribute("data-slip-z");
      }
      var stale = document.querySelector(".modal-placebet");
      if (stale) {
        stale.style.top = "";
        stale.style.zIndex = "";
        if (stale.parentElement && stale.parentElement !== document.body) stale.parentElement.style.zIndex = "";
      }
      var oldBack = document.querySelector(".modal-backdrop");
      if (oldBack) oldBack.style.zIndex = "";
      return;
    }
    if (openSlip !== modal) {
      openSlip = modal;
      lockPage(pendingY != null ? pendingY : pageY());
    }
    modal.style.setProperty("top", "50px", "important");
    modal.style.setProperty("z-index", "20050", "important");
    if (modal.parentElement && modal.parentElement !== document.body) {
      modal.parentElement.style.setProperty("z-index", "20050", "important");
    }
    if (score) {
      score.style.zIndex = "1";
      score.setAttribute("data-slip-z", "1");
    }
    var backdrop = document.querySelector(".modal-backdrop");
    if (backdrop) backdrop.style.setProperty("z-index", "20040", "important");
  }
  window.addEventListener("resize", fitMobileSlip);
  setInterval(fitMobileSlip, 300);
})();

// The event page highlight is the blinking diamondx link above the match title.
// The built page opens the fantasy list. Send that link to the DiamondX game.
(function () {
  var HREF = "/fantasy/Dim%20Fantasy/diamondx";

  function diamondLink(node) {
    if (!node || !node.closest) return null;
    var box = node.closest(".blink-message");
    if (!box) {
      var anchor = node.closest("a");
      box = anchor && anchor.querySelector(".blink-message");
    }
    if (!box) return null;
    var label = (box.textContent || "").replace(/\s+/g, "").toLowerCase();
    if (label !== "diamondx") return null;
    return box.closest("a") || box;
  }

  function go(event) {
    var link = diamondLink(event.target);
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    var app = document.getElementById("app");
    var vm = app && app.__vue__;
    var router = vm && vm.$router;
    if (router) router.push({ name: "fantacy", params: { fType: "Dim Fantasy", gmId: "diamondx" } });
    else window.location.href = HREF;
  }

  document.addEventListener("click", go, true);

  function pointLinks() {
    var boxes = document.querySelectorAll(".blink-message");
    for (var i = 0; i < boxes.length; i++) {
      var label = (boxes[i].textContent || "").replace(/\s+/g, "").toLowerCase();
      if (label !== "diamondx") continue;
      var link = boxes[i].closest("a");
      if (link && link.getAttribute("href") !== HREF) link.setAttribute("href", HREF);
    }
  }

  setInterval(pointLinks, 500);
})();
