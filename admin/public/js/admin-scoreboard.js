/* Cricket match page: score is the default panel. The Live TV header swaps
   that panel for the stream and brings the score back when it is closed. */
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
      if (!vm || depth > 12 || seen.has(vm) || found) return;
      seen.add(vm);
      var data = vm.$data;
      if (data && data.gameDetail && data.gameDetail.gmid && Object.prototype.hasOwnProperty.call(data, 'scoreboardData')) {
        found = vm;
      }
      (vm.$children || []).forEach(function (child) { walk(child, depth + 1, seen); });
    })(root, 0, new Set());
    return found;
  }

  function fallbackHeight() {
    var width = window.innerWidth || 1200;
    if (width <= 768) return 168;
    return 210;
  }

  function applyHeight(height) {
    if (!frame) return;
    frame.style.height = height + 'px';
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
      box.className = 'admin-live-score';
      box.style.cssText = 'width:100%;margin:0 0 10px;background:#0b1220;overflow:hidden;';
      frame = document.createElement('iframe');
      frame.title = 'Live Match';
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.style.cssText = 'width:100%;border:0;display:block;background:#0b1220;';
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

  function tvCard() {
    var header = document.querySelector('.detail-page-container .right-sidebar [data-target=".video-tv"]');
    return header ? header.closest('.card') : null;
  }

  function labelTv() {
    var header = document.querySelector('.detail-page-container .right-sidebar [data-target=".video-tv"]');
    if (!header) return;
    var walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (/live match/i.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(/live match/ig, 'Live TV');
      }
    }
  }

  function syncPanel(vm) {
    var showTv = !!(vm && vm.showTv);
    if (box) box.style.display = showTv ? 'none' : '';
    var panels = document.querySelectorAll('.detail-page-container .right-sidebar .video-tv');
    for (var i = 0; i < panels.length; i++) {
      var panel = panels[i];
      if (showTv) {
        panel.classList.add('show');
        panel.style.height = 'auto';
        panel.style.display = 'block';
      } else {
        panel.classList.remove('show');
        panel.style.height = '';
        panel.style.display = '';
      }
    }
  }

  function mountScore() {
    var side = document.querySelector('.detail-page-container .right-sidebar');
    var vm = gameVm();
    var game = vm && vm.$data && vm.$data.gameDetail;
    var gmid = game && game.gmid;
    var etid = String((game && game.etid) || '');
    if (!side || !gmid || etid !== '4') {
      if (box && box.parentNode) box.parentNode.removeChild(box);
      return;
    }
    ensureFrame(gmid);
    labelTv();
    var card = tvCard();
    var header = card && card.querySelector('[data-target=".video-tv"]');
    if (header && header.nextSibling !== box) {
      card.insertBefore(box, header.nextSibling);
    } else if (!card && box.parentNode !== side) {
      side.insertBefore(box, side.firstChild);
    }
    syncPanel(vm);
  }

  setInterval(mountScore, 400);
})();
