const { getPool } = require('./db');
const { loadSessionUser, isStaffActor, getDownlineUsernames, inSql } = require('./security');
const { panelDate } = require('./users');
const { ensureLoginLogColumns } = require('./settings-schema');
const { lookupPlace, isPrivateIp } = require('../../lib/ip-place');

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DEFAULT_RANGE_DAYS = 7;
const MAX_ROWS = 1000;
const PASS_ACTION_PREFIX = 'changepass:';

function toSqlLocal(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

// The report pickers send MM/DD/YYYY meant as IST days, while createdAt is
// written in the server's own timezone, so boundaries are converted via UTC.
function istBoundary(text, endOfDay) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(text || '').trim());
  if (!parts) return null;
  const wall = Date.UTC(
    Number(parts[3]),
    Number(parts[1]) - 1,
    Number(parts[2]),
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0
  );
  return new Date(wall - IST_OFFSET_MS);
}

function dateRange(payload) {
  const to = istBoundary(payload.tdt, true) || new Date();
  const from =
    istBoundary(payload.fdt, false) ||
    new Date(to.getTime() - DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1000);
  return { from: toSqlLocal(from), to: toSqlLocal(to) };
}

// null means "no restriction"; anything else is the list this actor may read.
async function visibleUsernames(db, actor) {
  return getDownlineUsernames(db, actor, { includeSelf: true });
}

async function loadClientLogs(req, payload, match) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { error: { success: false, msg: 'Please login again', status: 401, data: { t1: [] } } };
  }

  const db = await getPool();
  await ensureLoginLogColumns(db);
  const { from, to } = dateRange(payload);
  const where = [match.clause, 'createdAt >= ?', 'createdAt <= ?'];
  const params = [...match.params, from, to];
  const allowed = await visibleUsernames(db, actor);
  const guid = String(payload.guid || '').trim();

  if (guid) {
    const [rows] = await db.execute('SELECT username FROM users WHERE id = ? LIMIT 1', [guid]);
    const username = rows[0] && rows[0].username;
    if (!username || (allowed && !allowed.includes(username))) {
      return { error: { success: false, msg: 'User not found', status: 404, data: { t1: [] } } };
    }
    where.push('username = ?');
    params.push(username);
  } else if (allowed) {
    if (!allowed.length) {
      return { error: { success: false, msg: 'Success', status: 200, data: { t1: [] } } };
    }
    where.push(`username IN (${allowed.map(() => '?').join(',')})`);
    params.push(...allowed);
  }

  const [rows] = await db.execute(
    `SELECT username, ip, city, country, action, user_agent, createdAt
     FROM local_client_logs
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt DESC, id DESC
     LIMIT ${MAX_ROWS}`,
    params
  );
  return { rows };
}

async function handleLoginHistory(req, payload = {}) {
  const { error, rows } = await loadClientLogs(req, payload, {
    clause: 'action = ?',
    params: ['login'],
  });
  if (error) return error;

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: rows.map((row) => ({
        uname: row.username,
        edt: panelDate(row.createdAt),
        ip: row.ip || '',
        city: row.city || '',
        country: row.country || '',
        action: 'login',
        bdetail: row.user_agent || '',
      })),
    },
  };
}

async function handlePassHistory(req, payload = {}) {
  const { error, rows } = await loadClientLogs(req, payload, {
    clause: 'action LIKE ?',
    params: [`${PASS_ACTION_PREFIX}%`],
  });
  if (error) return error;

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: rows.map((row) => ({
        // The table prints "cuname (luname/luname)": whose password changed,
        // then who changed it.
        cuname: row.username,
        luname: String(row.action || '').slice(PASS_ACTION_PREFIX.length) || row.username,
        uname: row.username,
        edt: panelDate(row.createdAt),
        ip: row.ip || '',
        city: row.city || '',
        country: row.country || '',
        action: 'changepass',
        bdetail: row.user_agent || '',
      })),
    },
  };
}

async function handleSearchAllUser(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401, data: { t1: [] } };
  }

  const term = String(payload.uname || '').trim();
  if (term.length < 2) {
    return { success: true, msg: 'Success', status: 200, data: { t1: [] } };
  }

  const db = await getPool();
  const where = ['username LIKE ?'];
  const params = [`%${term}%`];
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: true });
  if (allowed) {
    if (!allowed.length) {
      return { success: true, msg: 'Success', status: 200, data: { t1: [] } };
    }
    const listed = inSql(allowed);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT id, username, name FROM users WHERE ${where.join(' AND ')} ORDER BY username LIMIT 50`,
    params
  );

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: rows.map((row) => ({
        uguid: String(row.id),
        uname: row.username,
        fname: row.name || row.username,
      })),
    },
  };
}

// The IP modal reads query/city/country/mobile, which is ip-api.com's response
// shape. Private addresses never resolve there, so they are answered locally.
async function handleCheckIp(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401, data: {} };
  }

  const ip = String(payload.ip || '').trim().replace(/^::ffff:/, '');
  if (!ip) {
    return { success: false, msg: 'No IP address on this entry', status: 400, data: {} };
  }

  const info = await lookupPlace(ip);
  const known = info.city || isPrivateIp(ip);
  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      query: info.query || ip,
      city: info.city || (known ? 'Local' : 'Unknown'),
      country: info.country || '-',
      mobile: Boolean(info.mobile),
    },
  };
}

module.exports = {
  PASS_ACTION_PREFIX,
  handleLoginHistory,
  handlePassHistory,
  handleSearchAllUser,
  handleCheckIp,
};
