/**
 * Wire B st / U st switches on Users & Active Users.
 * Bundle marks them disabled; static.js patch removes disabled and adds
 * data-ap-lock. This script posts to /local/users/lock on change.
 */
(function () {
  if (window.__apUsersLockToggles) return;
  window.__apUsersLockToggles = true;

  var busyGuids = {};

  function authHeaders(extra) {
    var headers = extra ? Object.assign({}, extra) : {};
    try {
      var raw = localStorage.getItem('admin_user');
      var user = raw ? JSON.parse(raw) : null;
      if (user && user.value) user = typeof user.value === 'string' ? JSON.parse(user.value) : user.value;
      var token = localStorage.getItem('admin_token') || (user && user.token) || '';
      if (token) headers.Authorization = 'Bearer ' + token;
    } catch (e) {}
    return headers;
  }

  function findUsersVm() {
    try {
      var root = document.querySelector('#app') && document.querySelector('#app').__vue__;
      if (!root) return null;
      var stack = [root];
      while (stack.length) {
        var vm = stack.pop();
        if (
          vm &&
          typeof vm.getUserList === 'function' &&
          Array.isArray(vm.userList) &&
          Array.isArray(vm.fields) &&
          vm.fields.some(function (f) {
            return f && (f.key === 'bact' || f.key === 'uact');
          })
        ) {
          return vm;
        }
        if (vm && vm.$children && vm.$children.length) {
          for (var i = 0; i < vm.$children.length; i++) stack.push(vm.$children[i]);
        }
      }
    } catch (e) {}
    return null;
  }

  function toast(ok, text) {
    try {
      var root = document.querySelector('#app') && document.querySelector('#app').__vue__;
      if (root && root.$swal) {
        root.$swal({
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 2800,
          icon: ok ? 'success' : 'error',
          text: text,
        });
        return;
      }
    } catch (e) {}
    if (!ok) window.alert(text);
  }

  function postLock(payload) {
    return fetch('/local/users/lock', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }).then(function (res) {
      return res.json().then(function (data) {
        return { ok: res.ok, data: data };
      });
    });
  }

  function activeFlag(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
  }

  function headerIndexes(table) {
    var map = { bact: -1, uact: -1 };
    if (!table) return map;
    var heads = table.querySelectorAll('thead th');
    heads.forEach(function (th, i) {
      var text = String(th.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (text === 'b st' || text === 'bst') map.bact = i;
      if (text === 'u st' || text === 'ust') map.uact = i;
    });
    return map;
  }

  function rowItemFromTr(vm, tr) {
    if (!vm || !Array.isArray(vm.userList) || !tr) return null;
    // Prefer b-table's internal item if present
    try {
      if (tr.__vue__ && tr.__vue__.item && tr.__vue__.item.guid) return tr.__vue__.item;
      if (tr.__vue__ && tr.__vue__.$parent && tr.__vue__.$parent.item && tr.__vue__.$parent.item.guid) {
        return tr.__vue__.$parent.item;
      }
    } catch (e) {}
    var idx = tr.sectionRowIndex;
    if (typeof idx === 'number' && vm.userList[idx]) return vm.userList[idx];
    var rows = tr.parentNode ? tr.parentNode.querySelectorAll('tr') : [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] === tr && vm.userList[i]) return vm.userList[i];
    }
    return null;
  }

  function enableInput(input, field, item) {
    if (!input) return;
    input.disabled = false;
    input.removeAttribute('disabled');
    input.style.pointerEvents = 'auto';
    input.style.cursor = 'pointer';
    input.title = field === 'bact' ? 'Toggle bet lock (B st)' : 'Toggle user lock (U st)';
    input.dataset.apLockField = field;
    if (item && item.guid) input.dataset.apLockGuid = String(item.guid);
    var locked = field === 'bact' ? !activeFlag(item && item.bact) : !activeFlag(item && item.uact);
    var key = (item && item.guid ? item.guid : '') + ':' + field;
    if (!busyGuids[key] && input.checked !== locked) input.checked = locked;
  }

  function syncSwitches(vm) {
    if (!vm || !vm.$el) return;
    var tables = vm.$el.querySelectorAll('table');
    tables.forEach(function (table) {
      var cols = headerIndexes(table);
      if (cols.bact < 0 && cols.uact < 0) {
        // Fallback: data-ap-lock from bundle patch
        table.querySelectorAll('input[type="checkbox"]').forEach(function (input) {
          var wrap = input.closest('.ap-lock-switch') || input.parentElement;
          var field =
            (input.getAttribute('data-ap-lock') ||
              (wrap && wrap.getAttribute('data-ap-lock')) ||
              '') || '';
          if (field !== 'bact' && field !== 'uact') return;
          var tr = input.closest('tr');
          var item = rowItemFromTr(vm, tr);
          if (!item) return;
          enableInput(input, field, item);
        });
        return;
      }
      table.querySelectorAll('tbody tr').forEach(function (tr) {
        var item = rowItemFromTr(vm, tr);
        if (!item || !item.guid) return;
        var cells = tr.children;
        [
          [cols.bact, 'bact'],
          [cols.uact, 'uact'],
        ].forEach(function (pair) {
          var idx = pair[0];
          var field = pair[1];
          if (idx < 0 || !cells[idx]) return;
          var input = cells[idx].querySelector('input[type="checkbox"]');
          enableInput(input, field, item);
        });
      });
    });
  }

  function findFieldFromEvent(input) {
    if (input.dataset.apLockField) return input.dataset.apLockField;
    var attr = input.getAttribute('data-ap-lock');
    if (attr === 'bact' || attr === 'uact') return attr;
    var wrap = input.closest('.ap-lock-switch');
    if (wrap) {
      var w = wrap.getAttribute('data-ap-lock');
      if (w === 'bact' || w === 'uact') return w;
    }
    var td = input.closest('td');
    var table = input.closest('table');
    if (td && table) {
      var cols = headerIndexes(table);
      var cellIndex = Array.prototype.indexOf.call(td.parentNode.children, td);
      if (cellIndex === cols.bact) return 'bact';
      if (cellIndex === cols.uact) return 'uact';
    }
    return '';
  }

  function onChange(ev) {
    var input = ev.target;
    if (!input || input.tagName !== 'INPUT' || input.type !== 'checkbox') return;
    var field = findFieldFromEvent(input);
    if (field !== 'bact' && field !== 'uact') return;

    var vm = findUsersVm();
    if (!vm) return;
    var tr = input.closest('tr');
    var rowItem = rowItemFromTr(vm, tr);
    if ((!rowItem || !rowItem.guid) && input.dataset.apLockGuid && Array.isArray(vm.userList)) {
      for (var i = 0; i < vm.userList.length; i++) {
        if (String(vm.userList[i].guid) === String(input.dataset.apLockGuid)) {
          rowItem = vm.userList[i];
          break;
        }
      }
    }
    if (!rowItem || !rowItem.guid) {
      toast(false, 'Unable to find user for this row');
      input.checked = !input.checked;
      return;
    }

    var locked = !!input.checked;
    var key = rowItem.guid + ':' + field;
    var mpassword = '';
    try {
      if (vm.LockData && vm.LockData.mpassword) mpassword = String(vm.LockData.mpassword);
    } catch (e) {}
    if (!mpassword) {
      var typed = window.prompt('Enter Transaction Code (leave blank if not set)');
      if (typed == null) {
        input.checked = !locked;
        return;
      }
      mpassword = String(typed);
    }

    var payload = {
      guid: String(rowItem.guid),
      isbet: field === 'bact' ? locked : !activeFlag(rowItem.bact),
      isuser: field === 'uact' ? locked : !activeFlag(rowItem.uact),
      mpassword: mpassword,
      betOnly: field === 'bact',
    };

    busyGuids[key] = true;
    input.disabled = true;
    postLock(payload)
      .then(function (result) {
        input.disabled = false;
        delete busyGuids[key];
        var data = result.data || {};
        if (!result.ok || data.success === false || (data.status && Number(data.status) >= 400)) {
          input.checked = !locked;
          toast(false, data.msg || 'Unable to update lock');
          return;
        }
        if (field === 'bact') rowItem.bact = !locked;
        if (field === 'uact') rowItem.uact = !locked;
        toast(
          true,
          data.msg ||
            (field === 'uact' && locked ? 'User locked (may leave active list)' : 'Updated')
        );
        if (typeof vm.getUserList === 'function') {
          try {
            vm.getUserList(vm.currentPage || 1);
          } catch (e) {}
        }
      })
      .catch(function () {
        input.disabled = false;
        delete busyGuids[key];
        input.checked = !locked;
        toast(false, 'Unable to update lock');
      });
  }

  // Label clicks on disabled switches do nothing — force-enable first.
  function onPointerDown(ev) {
    var t = ev.target;
    if (!t) return;
    var input =
      (t.tagName === 'INPUT' && t.type === 'checkbox' && t) ||
      (t.closest && t.closest('.custom-switch') && t.closest('.custom-switch').querySelector('input[type="checkbox"]'));
    if (!input) return;
    var field = findFieldFromEvent(input);
    if (field !== 'bact' && field !== 'uact') {
      // Still try header-based detection after sync
      var vm = findUsersVm();
      if (vm) syncSwitches(vm);
      field = findFieldFromEvent(input);
    }
    if (field !== 'bact' && field !== 'uact') return;
    if (input.disabled) {
      input.disabled = false;
      input.removeAttribute('disabled');
    }
  }

  function tick() {
    var path = String(location.pathname || '');
    if (!/\/admin\/(users|activeusers|child|childactive)/i.test(path)) {
      // still try — SPA may lag
    }
    var vm = findUsersVm();
    if (vm) syncSwitches(vm);
  }

  function boot() {
    document.addEventListener('change', onChange, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    tick();
    setInterval(tick, 400);
    window.addEventListener('hashchange', tick);
    window.addEventListener('popstate', tick);
    document.addEventListener('click', function () {
      setTimeout(tick, 150);
    });
    try {
      var obs = new MutationObserver(function () {
        tick();
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
