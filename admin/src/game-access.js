const crypto = require('crypto');
const { getPool } = require('./db');
const { isStaffRole, normalizeRole } = require('./config');
const { getDownlineUsernames } = require('./security');

function newId() {
  return `ug_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

async function loadCatalog() {
  const db = await getPool();
  let sports = [];
  let casino = [];
  let platforms = [];
  try {
    const [rows] = await db.execute(
      `SELECT name, code, status FROM local_sports ORDER BY sort_order, name`
    );
    sports = rows;
  } catch (_) {}
  try {
    const [rows] = await db.execute(
      `SELECT name, code, platform, status FROM local_casino_games ORDER BY platform, name`
    );
    casino = rows;
  } catch (_) {}
  try {
    const [rows] = await db.execute(
      `SELECT name, status FROM local_casino_platforms ORDER BY name`
    );
    platforms = rows;
  } catch (_) {}
  return { sports, casino, platforms };
}

async function loadUserRows(username) {
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT scope, code, allowed FROM local_user_games WHERE username = ?`,
    [username]
  );
  return rows;
}

async function parentUsername(username) {
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT upline, createdBy FROM users WHERE username = ? LIMIT 1`,
    [username]
  );
  const parent = rows[0]?.upline || rows[0]?.createdBy || '';
  return parent && parent !== username ? parent : '';
}

async function resolveAllowSet(username, seen = new Set()) {
  if (!username || seen.has(username)) {
    return { custom: false, set: { sport: new Set(), casino: new Set(), platform: new Set() } };
  }
  seen.add(username);
  const rows = await loadUserRows(username);
  if (rows.length) {
    const set = { sport: new Set(), casino: new Set(), platform: new Set() };
    rows.forEach((row) => {
      if (Number(row.allowed)) {
        const scope = row.scope === 'platform' ? 'platform' : row.scope === 'sport' ? 'sport' : 'casino';
        set[scope].add(norm(row.code));
      }
    });
    return { custom: true, set };
  }
  const parent = await parentUsername(username);
  if (parent) return resolveAllowSet(parent, seen);
  return { custom: false, set: { sport: new Set(), casino: new Set(), platform: new Set() } };
}

function globallyActive(catalog, scope, code, name) {
  const c = norm(code);
  const n = norm(name);
  if (scope === 'sport') {
    const row = catalog.sports.find((item) => norm(item.code) === c || norm(item.name) === n || norm(item.name) === c);
    return row ? String(row.status).toLowerCase() === 'active' : true;
  }
  if (scope === 'platform') {
    const row = catalog.platforms.find((item) => norm(item.name) === c || norm(item.name) === n);
    return row ? String(row.status).toLowerCase() === 'active' : true;
  }
  const row = catalog.casino.find((item) => norm(item.code) === c || norm(item.name) === n || norm(item.name) === c);
  return row ? String(row.status).toLowerCase() === 'active' : true;
}

function inAllowSet(allow, scope, code, name) {
  if (!allow.custom) return true;
  const bucket = allow.set[scope] || new Set();
  return bucket.has(norm(code)) || bucket.has(norm(name));
}

function itemCodes(item) {
  return [
    item.gid,
    item.gmid,
    item.gtype,
    item.code,
    item.sid,
    item.sname,
    item.ename,
    item.gname,
    item.name,
    item.platform,
  ]
    .filter(Boolean)
    .map(norm);
}

async function canSeeGame(username, scope, item) {
  const catalog = await loadCatalog();
  const allow = await resolveAllowSet(username);
  const codes = itemCodes(item);
  const active = codes.some((code) => globallyActive(catalog, scope, code, item.gname || item.sname || item.name));
  if (!active && catalog[scope === 'sport' ? 'sports' : scope === 'platform' ? 'platforms' : 'casino'].length) {
    const known = codes.some((code) =>
      (scope === 'sport' ? catalog.sports : scope === 'platform' ? catalog.platforms : catalog.casino).some(
        (row) => norm(row.code) === code || norm(row.name) === code
      )
    );
    if (known) return false;
  }
  if (!active && codes.length && (scope === 'casino' || scope === 'sport')) {
    const listed = (scope === 'sport' ? catalog.sports : catalog.casino).some(
      (row) => codes.includes(norm(row.code)) || codes.includes(norm(row.name))
    );
    if (listed) return false;
  }
  return codes.some((code) => inAllowSet(allow, scope, code, item.gname || item.sname || item.name));
}

async function filterGameList(username, list, scope) {
  if (!username || !Array.isArray(list)) return list;
  const catalog = await loadCatalog();
  const allow = await resolveAllowSet(username);
  return list.filter((item) => {
    const codes = itemCodes(item);
    const name = item.gname || item.sname || item.name || '';
    const listed = (scope === 'sport' ? catalog.sports : scope === 'platform' ? catalog.platforms : catalog.casino).some(
      (row) => codes.includes(norm(row.code)) || codes.includes(norm(row.name))
    );
    if (listed && !codes.some((code) => globallyActive(catalog, scope, code, name))) return false;
    return codes.some((code) => inAllowSet(allow, scope, code, name)) || !allow.custom;
  });
}

function usernameFromRequest(req, payload = {}) {
  try {
    const { getSession } = require('./security');
    const session = getSession(req, payload);
    if (session?.username) return session.username;
  } catch (_) {}
  return '';
}

async function shouldFilter(req, payload = {}) {
  const username = usernameFromRequest(req, payload);
  if (!username) return { filter: false, username: '' };
  try {
    const db = await getPool();
    const [rows] = await db.execute('SELECT role FROM users WHERE username = ? LIMIT 1', [username]);
    const role = rows[0]?.role || payload.role;
    if (isStaffRole(role, username) || normalizeRole(role) === 'supermaster') {
      return { filter: false, username };
    }
  } catch (_) {}
  return { filter: true, username };
}

async function applyGameAccess(req, payload, apiPath, response) {
  const { filter, username } = await shouldFilter(req, payload);
  if (!filter || !response) return response;

  const path = String(apiPath || '').replace(/\/+$/, '');
  const data = response.data;
  const filterT1 = async (scope) => {
    if (data && Array.isArray(data.t1)) {
      response.data = { ...data, t1: await filterGameList(username, data.t1, scope) };
    } else if (Array.isArray(data)) {
      response.data = await filterGameList(username, data, scope);
    }
  };

  if (
    path === 'casinolist' ||
    path === 'acccasinolist' ||
    path === 'casino/tablelist' ||
    path === 'getcasinotablelist' ||
    path === 'vcasino/list' ||
    path === 'report/casino'
  ) {
    await filterT1('casino');
  } else if (path === 'sportlist') {
    await filterT1('sport');
  } else if (path === 'casino/tablist') {
    await filterT1('platform');
  }
  return response;
}

async function allowedSummary(username) {
  const catalog = await loadCatalog();
  const allow = await resolveAllowSet(username);
  const pick = (items, scope, codeKey, nameKey) =>
    items
      .filter((item) => String(item.status).toLowerCase() === 'active')
      .filter((item) => inAllowSet(allow, scope, item[codeKey] || item[nameKey], item[nameKey]))
      .map((item) => item[codeKey] || item[nameKey]);
  return {
    sports: pick(catalog.sports, 'sport', 'code', 'name'),
    casino: pick(catalog.casino, 'casino', 'code', 'name'),
    platforms: pick(catalog.platforms, 'platform', 'name', 'name'),
    all: !allow.custom,
  };
}

async function buildUserGameAccessPage(username, actor) {
  const db = await getPool();
  const [allUsers] = await db.execute(
    `SELECT username, name, role FROM users ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username`
  );
  const allowed = actor ? await getDownlineUsernames(db, actor, { includeSelf: true }) : null;
  const users = allowed ? allUsers.filter((row) => allowed.includes(row.username)) : allUsers;
  const selected =
    (username && users.some((row) => row.username === username) && username) ||
    users.find((row) => normalizeRole(row.role) === 'user')?.username ||
    users[0]?.username ||
    '';
  const catalog = await loadCatalog();
  const allow = selected ? await resolveAllowSet(selected) : { custom: false, set: {} };
  const assigned = selected ? await loadUserRows(selected) : [];
  const hasCustom = assigned.length > 0;

  const mark = (scope, code, name, status) => {
    const active = String(status || 'Active').toLowerCase() === 'active';
    let allowed = active;
    if (hasCustom) {
      const row = assigned.find((item) => item.scope === scope && norm(item.code) === norm(code));
      allowed = row ? Boolean(Number(row.allowed)) : false;
    } else if (allow.custom) {
      allowed = inAllowSet(allow, scope, code, name) && active;
    }
    return { scope, code, name, allowed, active };
  };

  return {
    layout: 'game-access',
    users: users.map((row) => ({
      username: row.username,
      label: `${row.username} (${row.role})`,
    })),
    selectedUser: selected,
    inherited: Boolean(allow.custom && !hasCustom),
    groups: [
      {
        title: 'Sports',
        items: catalog.sports.map((row) => mark('sport', row.code, row.name, row.status)),
      },
      {
        title: 'Casino games',
        items: catalog.casino.map((row) => mark('casino', row.code, `${row.name} · ${row.platform || 'Casino'}`, row.status)),
      },
      {
        title: 'Casino platforms',
        items: catalog.platforms.map((row) => mark('platform', row.name, row.name, row.status)),
      },
    ],
  };
}

async function saveUserGameAccess(username, items) {
  if (!username) throw new Error('Select a user');
  const db = await getPool();
  await db.execute('DELETE FROM local_user_games WHERE username = ?', [username]);
  for (const item of items || []) {
    await db.execute(
      `INSERT INTO local_user_games (id, username, scope, code, allowed, updatedAt)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [newId(), username, item.scope, item.code, item.allowed ? 1 : 0]
    );
  }
}

module.exports = {
  loadCatalog,
  resolveAllowSet,
  filterGameList,
  applyGameAccess,
  allowedSummary,
  buildUserGameAccessPage,
  saveUserGameAccess,
  canSeeGame,
};
