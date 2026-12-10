/**
 * Superadmin header Deposit: click points/balance → Amount modal → system credit.
 */
(function () {
  if (window.__apHeaderDepositInit) return;
  window.__apHeaderDepositInit = true;

  function readAdminUser() {
    try {
      var raw = localStorage.getItem('admin_user');
      var user = raw ? JSON.parse(raw) : null;
      if (user && user.value) {
        user = typeof user.value === 'string' ? JSON.parse(user.value) : user.value;
      }
      return user || null;
    } catch (e) {
      return null;
    }
  }

  function authHeaders(extra) {
    var headers = extra ? Object.assign({}, extra) : {};
    try {
      var user = readAdminUser();
      var token = localStorage.getItem('admin_token') || (user && user.token) || '';
      if (token) headers.Authorization = 'Bearer ' + token;
    } catch (e) {}
    return headers;
  }

  function isSuperAdmin() {
    var user = readAdminUser();
    if (!user) return false;
    var role = String(user.role || user.urole || '').toLowerCase().trim();
    var uname = String(user.uname || user.username || '').toLowerCase().trim();
    var lvl = Number(user.lvl || user.level || 0);
    if (role === 'owner' || role === 'superadmin' || role === 'sadmin' || role === 'sadm') return true;
    if (uname === 'sadmin' || uname === 'superadmin' || uname === 'owner') return true;
    if (lvl === 1) return true;
    return false;
  }

  function ensureStyles() {
    if (document.getElementById('apHeaderDepositStyles')) return;
    var style = document.createElement('style');
    style.id = 'apHeaderDepositStyles';
    style.textContent =
      '.ap-header-points-click{cursor:pointer!important}' +
      '.ap-header-points-click:hover .balance-value{text-decoration:underline}' +
      '#apHeaderDepositBackdrop{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:20000;display:none;align-items:center;justify-content:center;padding:16px}' +
      '#apHeaderDepositBackdrop.ap-open{display:flex}' +
      '#apHeaderDepositModal{background:#fff;width:100%;max-width:420px;border-radius:4px;box-shadow:0 12px 40px rgba(0,0,0,.28);overflow:hidden}' +
      '#apHeaderDepositModal .ap-hd-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #eee}' +
      '#apHeaderDepositModal .ap-hd-title{font-size:18px;font-weight:700;color:#111;margin:0}' +
      '#apHeaderDepositModal .ap-hd-close{width:28px;height:28px;border:0;border-radius:50%;background:#0d6efd;color:#fff;font-size:16px;line-height:1;cursor:pointer}' +
      '#apHeaderDepositModal .ap-hd-body{padding:18px 16px 22px}' +
      '#apHeaderDepositModal .ap-hd-input{width:100%;height:42px;border:1px solid #ced4da;border-radius:4px;padding:8px 12px;font-size:15px;outline:none;box-sizing:border-box}' +
      '#apHeaderDepositModal .ap-hd-input:focus{border-color:#86b7fe;box-shadow:0 0 0 .2rem rgba(13,110,253,.2)}' +
      '#apHeaderDepositModal .ap-hd-btn{width:100%;margin-top:14px;height:42px;border:0;border-radius:4px;background:#212529;color:#fff;font-size:15px;font-weight:600;cursor:pointer}' +
      '#apHeaderDepositModal .ap-hd-btn:disabled{opacity:.65;cursor:not-allowed}' +
      '#apHeaderDepositModal .ap-hd-msg{margin-top:10px;font-size:13px;min-height:18px}' +
      '#apHeaderDepositModal .ap-hd-msg.err{color:#dc3545}' +
      '#apHeaderDepositModal .ap-hd-msg.ok{color:#198754}';
    document.head.appendChild(style);
  }

  function ensureModal() {
    if (document.getElementById('apHeaderDepositBackdrop')) return;
    var backdrop = document.createElement('div');
    backdrop.id = 'apHeaderDepositBackdrop';
    backdrop.innerHTML =
      '<div id="apHeaderDepositModal" role="dialog" aria-modal="true" aria-labelledby="apHeaderDepositTitle">' +
      '  <div class="ap-hd-head">' +
      '    <h5 class="ap-hd-title" id="apHeaderDepositTitle">Deposit</h5>' +
      '    <button type="button" class="ap-hd-close" aria-label="Close">&times;</button>' +
      '  </div>' +
      '  <div class="ap-hd-body">' +
      '    <input class="ap-hd-input" id="apHeaderDepositAmount" type="number" min="1" step="1" placeholder="Amount" />' +
      '    <button type="button" class="ap-hd-btn" id="apHeaderDepositSubmit">Deposit</button>' +
      '    <div class="ap-hd-msg" id="apHeaderDepositMsg"></div>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) closeModal();
    });
    backdrop.querySelector('.ap-hd-close').addEventListener('click', closeModal);
    backdrop.querySelector('#apHeaderDepositSubmit').addEventListener('click', submitDeposit);
    backdrop.querySelector('#apHeaderDepositAmount').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submitDeposit();
    });
  }

  function openModal() {
    ensureStyles();
    ensureModal();
    var backdrop = document.getElementById('apHeaderDepositBackdrop');
    var input = document.getElementById('apHeaderDepositAmount');
    var msg = document.getElementById('apHeaderDepositMsg');
    msg.textContent = '';
    msg.className = 'ap-hd-msg';
    input.value = '';
    backdrop.classList.add('ap-open');
    setTimeout(function () {
      input.focus();
    }, 30);
  }

  function closeModal() {
    var backdrop = document.getElementById('apHeaderDepositBackdrop');
    if (backdrop) backdrop.classList.remove('ap-open');
  }

  function refreshHeaderBalance() {
    try {
      var root = document.querySelector('#app') && document.querySelector('#app').__vue__;
      var vm = root;
      var stack = root ? [root] : [];
      while (stack.length) {
        vm = stack.pop();
        if (vm && typeof vm.getUserData === 'function') {
          vm.getUserData();
          return;
        }
        if (vm && vm.$children && vm.$children.length) {
          for (var i = 0; i < vm.$children.length; i++) stack.push(vm.$children[i]);
        }
      }
    } catch (e) {}
  }

  function submitDeposit() {
    var input = document.getElementById('apHeaderDepositAmount');
    var btn = document.getElementById('apHeaderDepositSubmit');
    var msg = document.getElementById('apHeaderDepositMsg');
    var amount = Number(input && input.value);
    if (!(amount > 0)) {
      msg.className = 'ap-hd-msg err';
      msg.textContent = 'Enter a valid amount';
      return;
    }
    btn.disabled = true;
    msg.className = 'ap-hd-msg';
    msg.textContent = 'Depositing...';
    fetch('/local/settings/add-balance', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action: 'credit', amount: amount, remark: 'Header deposit' }),
    })
      .then(function (res) {
        return res.json().then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .then(function (result) {
        btn.disabled = false;
        var data = result.data || {};
        if (!result.ok || (data.status && data.status >= 400) || data.success === false) {
          msg.className = 'ap-hd-msg err';
          msg.textContent = data.msg || 'Unable to deposit';
          return;
        }
        msg.className = 'ap-hd-msg ok';
        msg.textContent = data.msg || 'Deposit successful';
        refreshHeaderBalance();
        setTimeout(closeModal, 700);
      })
      .catch(function () {
        btn.disabled = false;
        msg.className = 'ap-hd-msg err';
        msg.textContent = 'Unable to deposit';
      });
  }

  function markBalanceClickable() {
    if (!isSuperAdmin()) return;
    document.querySelectorAll('.balance.nowrap, span.balance').forEach(function (el) {
      if (el.dataset.apDepositBound === '1') return;
      el.dataset.apDepositBound = '1';
      el.classList.add('ap-header-points-click');
      el.title = 'Click to deposit points';
      var open = function (e) {
        e.preventDefault();
        e.stopPropagation();
        openModal();
      };
      el.addEventListener('click', open);
      var btn = el.closest('button.header-item, .bal-box, .dropdown');
      if (btn && btn.dataset.apDepositBound !== '1') {
        btn.dataset.apDepositBound = '1';
        btn.classList.add('ap-header-points-click');
        btn.title = 'Click to deposit points';
        btn.addEventListener('click', open);
      }
    });
  }

  function boot() {
    ensureStyles();
    markBalanceClickable();
    // Header mounts after Vue boot; keep watching briefly.
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      markBalanceClickable();
      if (tries >= 40) clearInterval(timer);
    }, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
