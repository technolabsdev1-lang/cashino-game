const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getPool } = require('./db');
const {
  ROLE_LEVEL,
  ROLE_UTYPE,
  normalizeRole,
  PANEL_USER_TYPES,
  panelLvlForRole,
  roleFromLvlno,
  pcodeForRole,
} = require('./config');
const { loadSessionUser, canSeeAllUsers, canManageTarget, getDownlineUsernames, inSql, clearDownlineCache, publicError } = require('./security');
const { readBody, sendJson } = require('./http');
const { classifyBet, loadCasinoNames } = require('./dashboard');
const { transactionPasswordMatches, transactionPasswordError } = require('./tx-password');

function mapUserRow(row) {
  const role = normalizeRole(row.role || 'user');
  const balance = Number(row.balance || 0);
  const credit = Number(row.creditLimit || 0);
  const exposure = Number(row.exposure || 0);
  const pl = Number(row.profit_loss != null ? row.profit_loss : row.pl || 0);
  const info = parseUserData(row.data);
  const share = role === 'user'
    ? 0
    : Number(info.spart1 != null ? info.spart1 : info.spart != null ? info.spart : 0);
  return {
    guid: String(row.id),
    uname: row.username,
    fname: row.name || row.username,
    crebal: credit,
    // List "Pts" column — same meaning as profile subgen (chip balance).
    subgen: balance,
    pl,
    bal: balance - exposure,
    expo: exposure,
    utype: ROLE_UTYPE[role] || row.role || 'User',
    pname: 'Partnership With No Return',
    // Export PDF/Excel parses "NN PNR" via pship.split(" ")[0].
    pship: `${Number.isFinite(share) ? share : 0} PNR`,
    bact: String(row.bettingStatus || 'active').toLowerCase() === 'active',
    uact: String(row.status || 'active').toLowerCase() === 'active',
    plname: 'All Product',
    llt: panelDate(row.lastLogin || row.updatedAt || row.createdAt),
    role,
    upline: row.upline || row.createdBy || null,
  };
}

async function getUserByGuid(db, guid) {
  if (!guid) return null;
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, balance, exposure, creditLimit, bettingStatus, upline, createdBy
     FROM users WHERE id = ? LIMIT 1`,
    [String(guid)]
  );
  return rows[0] || null;
}

async function getAdminUser(db) {
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, balance, exposure, creditLimit, bettingStatus, upline, createdBy
     FROM users
     WHERE username = 'admin'
     LIMIT 1`
  );
  if (rows[0]) return rows[0];
  const [fallback] = await db.execute(
    `SELECT id, username, name, role, status, balance, exposure, creditLimit, bettingStatus, upline, createdBy
     FROM users
     WHERE role = 'admin'
     LIMIT 1`
  );
  return fallback[0] || null;
}

async function buildBreadcrumb(db, guid, actor) {
  const crumbs = [];
  if (!guid) return crumbs;

  let currentId = guid;
  const seen = new Set();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const [rows] = await db.execute(
      `SELECT id, username, role, upline, createdBy FROM users WHERE id = ? LIMIT 1`,
      [currentId]
    );
    const row = rows[0];
    if (!row) break;
    crumbs.unshift({
      uname: row.username,
      guid: String(row.id),
      lvlno: ROLE_LEVEL[normalizeRole(row.role)] || 10,
    });
    if (actor && !canSeeAllUsers(actor.role, actor.username) && row.username === actor.username) {
      break;
    }
    if (!row.upline && !row.createdBy) break;
    const parentName = row.upline || row.createdBy;
    const [parents] = await db.execute(
      `SELECT id FROM users WHERE username = ? LIMIT 1`,
      [parentName]
    );
    currentId = parents[0] ? String(parents[0].id) : null;
  }
  return crumbs;
}

function passwordListMode(req, mode) {
  if (mode === 'pending' || mode === 'active' || mode === 'downline') return mode;
  const ref = String((req.headers && (req.headers.referer || req.headers.referrer)) || '');
  if (/\/admin\/activeusers|\/admin\/childactive/.test(ref)) return 'active';
  if (/\/admin\/users|\/admin\/child\//.test(ref)) return 'pending';
  return '';
}

async function handleUserList(req, reqPayload = {}, { pdf = false, mode = '' } = {}) {
  const emptyList = { t1: [], t2: { trow: 0 }, t3: [] };
  const actor = await loadSessionUser(req, reqPayload);
  if (!actor) {
    return {
      success: false,
      status: 401,
      msg: 'Please login again',
      data: pdf ? [] : emptyList,
    };
  }

  const db = await getPool();
  const page = Math.max(1, Number(reqPayload.pno || 1));
  const perPage = Math.max(1, Math.min(200, Number(reqPayload.row || 25)));
  const search = String(reqPayload.uname || '').trim();
  const guid = reqPayload.guid ? String(reqPayload.guid) : '';

  let parentUsername = null;
  if (guid) {
    const [parents] = await db.execute(
      `SELECT username FROM users WHERE id = ? LIMIT 1`,
      [guid]
    );
    parentUsername = parents[0]?.username || null;
  }

  const where = ["LOWER(COALESCE(status,'')) = 'active'"];
  const params = [];
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: true });

  if (parentUsername && allowed && !allowed.includes(parentUsername)) {
    return {
      success: true,
      msg: 'Success',
      status: 200,
      data: pdf ? [] : emptyList,
    };
  }

  // Every level under this account, not only the next one.
  // Opening a child lists that child's whole downline.
  const rootName = parentUsername || actor.username;
  const downline = await getDownlineUsernames(
    db,
    { username: rootName, role: 'agent' },
    { includeSelf: false, force: true }
  );
  const names = Array.isArray(downline) ? downline.filter((name) => name && name !== actor.username) : [];
  if (!names.length) {
    where.push('1=0');
  } else {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  if (search) {
    where.push('(username LIKE ? OR name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  // /admin/users lists accounts that have changed the password they were created with.
  // /admin/activeusers lists every active account in the downline.
  const listMode = passwordListMode(req, mode);
  if (listMode === 'pending') where.push('COALESCE(firstLogin, 0) = 1');
  else if (listMode === 'active') where.push('COALESCE(firstLogin, 0) = 0');
  if ((listMode === 'active' || listMode === 'downline') && actor.username) {
    where.push('username <> ?');
    params.push(actor.username);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [countRows] = await db.execute(
    `SELECT COUNT(*) AS total FROM users ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);
  const limit = pdf ? Math.min(Math.max(total, 1), 5000) : perPage;
  const offset = pdf ? 0 : (page - 1) * perPage;

  let rows;
  try {
    const [found] = await db.execute(
      `SELECT id, username, name, role, status, balance, exposure, creditLimit,
              bettingStatus, upline, createdBy, profit_loss, data, createdAt, updatedAt
       FROM users
       ${whereSql}
       ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    rows = found;
  } catch (_) {
    const [found] = await db.execute(
      `SELECT id, username, name, role, status, balance, exposure, creditLimit,
              bettingStatus, upline, createdBy, data, createdAt, updatedAt
       FROM users
       ${whereSql}
       ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    rows = found;
  }

  const mapped = rows.map(mapUserRow);
  if (pdf) {
    return { success: true, msg: 'Success', status: 200, data: mapped };
  }

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: mapped,
      t2: { trow: total },
      t3: await buildBreadcrumb(db, guid, actor),
    },
  };
}

const DEFAULT_PTYPES = [
  { ptid: '1', pname: 'Partnership With Return', ptname: 'Partnership With Return', ptval: 100 },
  { ptid: '2', pname: 'Partnership With No Return', ptname: 'Partnership With No Return', ptval: 100 },
  { ptid: '3', pname: 'Commission', ptname: 'Commission', ptval: 2 },
  { ptid: '4', pname: 'Commission %', ptname: 'Commission %', ptval: 2 },
];

async function loadPartnershipTypes() {
  try {
    const db = await getPool();
    const [rows] = await db.execute(
      `SELECT ptid, pname, ptval FROM local_partnership_types WHERE status = 'Active' ORDER BY sort_order ASC, ptid ASC`
    );
    if (rows.length) {
      return rows.map((row) => ({
        ptid: String(row.ptid),
        pname: row.pname,
        ptname: row.pname,
        ptval: Number(row.ptval || 0),
      }));
    }
  } catch (_) {}
  return DEFAULT_PTYPES;
}

async function loadCreator(req, payload = {}) {
  return loadSessionUser(req, payload);
}

async function loadUserTypes() {
  try {
    const db = await getPool();
    const [rows] = await db.execute(
      `SELECT lvlno, lname, role FROM local_user_types WHERE status = 'Active' ORDER BY sort_order ASC, lvlno ASC`
    );
    if (rows.length) {
      return rows.map((row) => ({
        lvlno: Number(row.lvlno),
        lname: row.lname,
        role: normalizeRole(row.role),
      }));
    }
  } catch (_) {}
  return PANEL_USER_TYPES;
}

async function typesForCreator(role, username) {
  const all = await loadUserTypes();
  const lvl = panelLvlForRole(role, username);
  const current = all.find((item) => item.role === normalizeRole(role));
  const creatorLvl = current ? current.lvlno : lvl;
  return {
    creatorLvl,
    types: all.filter((item) => item.lvlno > creatorLvl),
    all,
  };
}

async function handleAccCreateLoad(req, payload = {}) {
  const creator = await loadCreator(req, payload);
  if (!creator) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [], t2: [], t3: [], t4: [] } };
  }
  const role = normalizeRole(creator.role);
  const username = creator.username;
  const { creatorLvl, types } = await typesForCreator(role, username);
  const ptypes = await loadPartnershipTypes();

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: {
      t1: [{ lvlno: creatorLvl, uname: username, utype: ROLE_UTYPE[role] || role }],
      t2: ptypes,
      t3: ptypes,
      t4: types.map((item) => ({ lvlno: item.lvlno, lname: item.lname })),
    },
  };
}

async function handleCheckUsername(req, payload = {}) {
  const actor = await loadCreator(req, payload);
  if (!actor) {
    return { success: false, status: 401, msg: 'Please login again' };
  }

  const username = String(payload.username || payload.uname || '').trim();
  if (!username || username.length < 4) {
    return { success: false, status: 400, msg: 'Username must be at least 4 characters' };
  }
  if (!/^[a-zA-Z0-9_]+$/.test(username)) {
    return { success: false, status: 400, msg: 'Username must be alphanumeric' };
  }

  const db = await getPool();
  const [exists] = await db.execute('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
  if (exists[0]) {
    return { success: false, status: 400, msg: 'Username already exists' };
  }

  return { success: true, status: 200, msg: 'Username available' };
}

async function handleInsertUser(req, payload = {}) {
  const creator = await loadCreator(req, payload);
  if (!creator) {
    return { success: false, status: 401, msg: 'Please login again' };
  }

  const username = String(payload.username || payload.uname || '').trim();
  const password = String(payload.password || '');
  const fullname = String(payload.fullname || payload.fname || username).trim();
  const newlvlno = Number(payload.newlvlno || 0);
  const { types: allowed } = await typesForCreator(creator.role, creator.username);
  const type = allowed.find((item) => Number(item.lvlno) === newlvlno);

  if (!username || username.length < 4) {
    return { success: false, status: 400, msg: 'Username must be at least 4 characters' };
  }
  if (!password || password.length < 8) {
    return { success: false, status: 400, msg: 'Password must be at least 8 characters' };
  }
  if (payload.cpassword && String(payload.cpassword) !== password) {
    return { success: false, status: 400, msg: 'Passwords do not match' };
  }
  if (!type) {
    return { success: false, status: 403, msg: 'You cannot create this user type' };
  }

  const db = await getPool();
  const txCode = String(payload.mpassword || payload.mpass || '').trim();
  if (!txCode) {
    return { success: false, status: 400, msg: 'Transaction Code is required' };
  }
  if (!(await actorMasterPasswordOk(db, creator, txCode))) {
    return { success: false, status: 400, msg: 'Invalid Transaction Code' };
  }

  const [exists] = await db.execute('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
  if (exists[0]) {
    return { success: false, status: 400, msg: 'Username already exists' };
  }

  const amount = Math.max(0, round2(String(payload.camt || payload.creditAmount || '').replace(/,/g, '')));
  const hash = bcrypt.hashSync(password, 10);
  const id = `id_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const role = type.role;
  const data = JSON.stringify({
    pcode: pcodeForRole(role, username),
    ptype: payload.ptype || '',
    spart: role === 'user' ? 0 : (payload.spart || ''),
    spart1: role === 'user' ? 0 : (payload.spart1 || ''),
    comm: payload.comm || '',
    plock: Boolean(payload.plock),
    createdByLvl: panelLvlForRole(creator.role, creator.username),
  });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    let startBal = 0;
    if (amount > 0) {
      const [locked] = await conn.execute(
        'SELECT id, username, balance, creditLimit FROM users WHERE id = ? FOR UPDATE',
        [creator.id]
      );
      const creatorBal = Number(locked[0]?.balance || 0);
      const creatorCredit = Number(locked[0]?.creditLimit || 0);
      if (creatorBal < amount) {
        await conn.rollback();
        return { success: false, status: 400, msg: 'Insufficient balance to assign chips' };
      }
      // Lock the creator's Credit/All at the points they hold now, then only
      // the remaining Total Balance is reduced by the new user's opening amount.
      if (creatorCredit <= 0 && creatorBal > 0) {
        await conn.execute('UPDATE users SET creditLimit = ? WHERE id = ?', [creatorBal, creator.id]);
      }
      await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [creatorBal - amount, creator.id]);
      startBal = amount;
      const txId = `id_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      await conn.execute(
        `INSERT INTO transactions
          (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
         VALUES (?, ?, ?, ?, ?, 'deposit', ?, 0, ?, ?, ?, NOW())`,
        [
          txId,
          id,
          username,
          creator.username,
          username,
          amount,
          amount,
          payload.remark || `Opening chips from ${creator.username}`,
          JSON.stringify({ status: 'approved', processedBy: creator.username }),
        ]
      );
    }

    await conn.execute(
      `INSERT INTO users
        (id, username, password, name, role, balance, creditLimit, exposure, status, bettingStatus,
         firstLogin, createdBy, upline, phone, city, notes, txPassword, data, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active', 'active', 1, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        id,
        username,
        hash,
        fullname,
        role,
        startBal,
        amount,
        creator.username,
        creator.username,
        payload.mono || '',
        payload.city || '',
        payload.remark || '',
        '',
        data,
      ]
    );
    await conn.commit();
    clearDownlineCache();
    return { success: true, status: 200, msg: `${type.lname} created`, data: { guid: id, uname: username } };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// The panel's v-formatDate / v-format-datetime directives parse dates with
// moment using "MM/DD/YYYY hh:mm:ss A" and read them as Asia/Calcutta time, so
// every timestamp handed to the frontend has to be shaped that way.
function panelDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date
    .toLocaleString('en-US', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    })
    .replace(',', '');
}

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function parseUserData(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw) || {};
  } catch (_) {
    return {};
  }
}

// Which stored field holds the account's share, per partnership type.
const PTYPE_SHARE_FIELD = { 1: 'spart', 2: 'spart1', 4: 'comm' };

async function handleProfileData(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [] } };
  }

  const guid = String(payload.guid || '').trim();
  if (!guid) {
    return { success: false, status: 400, msg: 'User not found', data: { t1: [] } };
  }

  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, balance, exposure, creditLimit, bettingStatus,
            upline, createdBy, phone, city, notes, data, createdAt
     FROM users WHERE id = ? LIMIT 1`,
    [guid]
  );
  const row = rows[0];
  if (!row) {
    return { success: false, status: 404, msg: 'User not found', data: { t1: [] } };
  }
  if (row.username !== actor.username && !(await canManageTarget(actor, row, db))) {
    return { success: false, status: 403, msg: 'You cannot view this user', data: { t1: [] } };
  }

  const info = parseUserData(row.data);
  const ptype = String(info.ptype || '');
  const partnership = (await loadPartnershipTypes()).find((item) => String(item.ptid) === ptype);
  const profileRole = normalizeRole(row.role || 'user');
  const ourPart = profileRole === 'user'
    ? 0
    : (partnership ? Number(info[PTYPE_SHARE_FIELD[ptype]] || 0) : 0);

  const casinoNames = await loadCasinoNames(db);
  const [bets] = await db.execute(
    `SELECT matchName, marketName, pnl FROM bets
     WHERE username = ? AND LOWER(COALESCE(status, '')) IN ('won', 'lost', 'voided')`,
    [row.username]
  );
  let casino = 0;
  let sports = 0;
  let third = 0;
  bets.forEach((bet) => {
    const amount = Number(bet.pnl || 0);
    const kind = classifyBet(bet, casinoNames);
    if (kind === 'third') third += amount;
    else if (kind === 'casino') casino += amount;
    else sports += amount;
  });

  const role = normalizeRole(row.role || 'user');
  const balance = Number(row.balance || 0);
  const exposure = Number(row.exposure || 0);
  const bact = String(row.bettingStatus || 'active').toLowerCase() === 'active';
  const uact = String(row.status || 'active').toLowerCase() === 'active';

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: {
      t1: [
        {
          guid: String(row.id),
          uname: row.username,
          fname: row.name || row.username,
          mno: row.phone || '',
          ct: row.city || '',
          utype: ROLE_UTYPE[role] || 'User',
          // The profile card hides the partnership rows when pname is empty.
          pname: partnership ? partnership.pname : '',
          part: partnership ? round2(ourPart) : '',
          opart: partnership ? round2(Number(partnership.ptval || 0) - ourPart) : '',
          rem: row.notes || '',
          crebal: round2(row.creditLimit),
          subgen: round2(balance),
          avabal: round2(balance - exposure),
          exp: round2(exposure),
          pl: round2(casino + sports + third),
          cbal: round2(casino),
          sbal: round2(sports),
          tparty: round2(third),
          cdt: panelDate(row.createdAt),
          bact,
          uact,
        },
      ],
    },
  };
}

function truthyFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

async function actorMasterPasswordOk(db, actor, supplied) {
  return transactionPasswordMatches(db, actor, supplied);
}

/**
 * LockData from admin UI:
 * - isuser=true  → lock account (status=locked)
 * - isbet=true   → lock betting (bettingStatus=locked)
 */
async function handleUserLock(req, payload = {}, { betOnly = false } = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor) {
    return { success: false, status: 401, msg: 'Please login again' };
  }

  const guid = String(payload.guid || '').trim();
  if (!guid) {
    return { success: false, status: 400, msg: 'User not found' };
  }

  const db = await getPool();
  const target = await getUserByGuid(db, guid);
  if (!target || !(await canManageTarget(actor, target, db))) {
    return { success: false, status: 404, msg: 'User not found' };
  }
  if (String(target.id) === String(actor.id) || target.username === actor.username) {
    return { success: false, status: 400, msg: 'Cannot lock your own account' };
  }
  if (!(await actorMasterPasswordOk(db, actor, payload.mpassword || payload.mpass))) {
    return {
      success: false,
      status: 400,
      msg: transactionPasswordError(payload.mpassword || payload.mpass),
    };
  }

  const isbet = truthyFlag(payload.isbet);
  const isuser = truthyFlag(payload.isuser);
  const bettingStatus = isbet ? 'locked' : 'active';
  const status = isuser ? 'locked' : 'active';

  if (betOnly) {
    await db.execute(`UPDATE users SET bettingStatus = ? WHERE id = ?`, [bettingStatus, guid]);
    return {
      success: true,
      status: 200,
      msg: isbet ? 'Betting locked' : 'Betting unlocked',
      data: { guid, bact: !isbet },
    };
  }

  await db.execute(`UPDATE users SET status = ?, bettingStatus = ? WHERE id = ?`, [
    status,
    bettingStatus,
    guid,
  ]);
  return {
    success: true,
    status: 200,
    msg: 'Lock status updated',
    data: { guid, uact: !isuser, bact: !isbet },
  };
}

async function handleBetLock(req, payload = {}) {
  return handleUserLock(req, payload, { betOnly: true });
}

/**
 * Plain JSON endpoint for row B st / U st toggles (users-lock-toggles.js).
 * Body: { guid, isuser, isbet, mpassword, betOnly? }
 */
async function handleLocalUserLock(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, status: 405, msg: 'Method not allowed' });
  }
  let body = {};
  try {
    body = await readBody(req);
  } catch (err) {
    return sendJson(res, 400, { success: false, status: 400, msg: err.message || 'Invalid request' });
  }
  try {
    const betOnly = truthyFlag(body.betOnly);
    const result = await handleUserLock(req, body, { betOnly });
    const httpStatus =
      result && result.success === false && Number(result.status) >= 400 ? Number(result.status) : 200;
    return sendJson(res, httpStatus, result);
  } catch (err) {
    console.error('[local/users/lock]', err);
    return sendJson(res, 500, {
      success: false,
      status: 500,
      msg: publicError(err, 'Unable to update lock status'),
    });
  }
}

module.exports = {
  mapUserRow,
  getUserByGuid,
  getAdminUser,
  handleUserList,
  handleProfileData,
  handleUserLock,
  handleBetLock,
  handleLocalUserLock,
  panelDate,
  handleAccCreateLoad,
  handleCheckUsername,
  handleInsertUser,
};
