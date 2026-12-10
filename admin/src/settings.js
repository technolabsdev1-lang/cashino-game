const crypto = require('crypto');
const nodeFs = require('fs');
const nodePath = require('path');
const { getPool } = require('./db');
const { sendJson, readBody } = require('./http');
const { ensureSettingsSchema, PCODE_LABELS } = require('./settings-schema');
const { buildUserGameAccessPage, saveUserGameAccess } = require('./game-access');
const { loadSessionUser, publicError, canSeeAllUsers, canManageTarget, getDownlineUsernames, inSql } = require('./security');
const { handleSystemCredit } = require('./banking');
const { isStaffRole } = require('./config');
const { applyBannerUpload, deleteBannerRecord, listPublicBanners, welcomeBannerPayload } = require('./banners');

const SETTINGS_ITEMS = [
  { key: 'privilege', title: 'Privilege', desc: 'Enable or disable permission codes used across the panel.' },
  { key: 'payment-gateway', title: 'Manage Payment Gateway', desc: 'Enable and configure deposit/withdraw gateways.' },
  { key: 'withdrawal', title: 'Manage Withdrawal Request', desc: 'Review and process withdrawal requests.' },
  { key: 'deposit', title: 'Manage Deposit Request', desc: 'Review and process deposit requests.' },
  { key: 'add-balance', title: 'Add Super Admin Balance', desc: 'Super Admin can credit their own chips, then deposit down to Admin, Master and Agent.' },
  { key: 'exposure-calc', title: 'Exposure Calc', desc: 'Current user exposure totals from open bets.' },
  { key: 'exposure-audit', title: 'Exposure Audit', desc: 'Audit trail of exposure and stake changes.' },
  { key: 'balance-audit', title: 'Balance Audit', desc: 'Audit trail of balance changes.' },
  { key: 'balance-sheet', title: 'User Balance Sheet', desc: 'User-wise balance, credit and exposure.' },
  { key: 'disabled-accounts', title: 'Disabled Account List', desc: 'Lock, unlock, and restore accounts.' },
  { key: 'delete-user', title: 'Delete User', desc: 'Permanently remove a user account and everything attached to it.' },
  { key: 'sports', title: 'Sports', desc: 'Sports available on the panel.' },
  { key: 'casino', title: 'Casino', desc: 'Casino products available on the panel.' },
  { key: 'casino-main-market', title: 'Casino Main Market', desc: 'Main casino markets and status.' },
  { key: 'casino-platform', title: 'Casino Platform Management', desc: 'Third-party casino platform controls.' },
  { key: 'user-game-access', title: 'User Game Access', desc: 'Choose which sports and casino games each user can see after login.' },
  { key: 'sport-main-market', title: 'Sport Main Market', desc: 'Main sports markets and status.' },
  { key: 'match-result-registry', title: 'Match Result Registry', desc: 'Declared match results.' },
  { key: 'manage-match', title: 'Manage Match', desc: 'Create, suspend, and settle matches.' },
  { key: 'match-history', title: 'Match History', desc: 'Completed match history.' },
  { key: 'manage-fancy', title: 'Manage Fancy', desc: 'Create and manage fancy markets.' },
  { key: 'fancy-history', title: 'Fancy History', desc: 'Settled fancy markets.' },
  { key: 'manage-privilege', title: 'Manage Privilege', desc: 'Assign privileges to downline roles.' },
  { key: 'manage-prefix', title: 'Manage Prefix', desc: 'Username prefixes for account creation.' },
  { key: 'manage-banner', title: 'Manage Banner', desc: 'Home and welcome banners.' },
  { key: 'update-settings', title: 'Update Settings', desc: 'General site settings stored in the database.' },
  { key: 'client-tracker', title: 'Client Tracker', desc: 'Logins and activity, with the IP address and city.' },
  { key: 'cheat-bet', title: 'Cheat Bet', desc: 'Flagged or high-stake bets.' },
  { key: 'open-bets', title: 'Open Bet Settlement', desc: 'Settle a stuck bet from the round result, or mark it won, lost or void.' },
];

const SIMPLE_PAGES = {
  privilege: {
    table: 'local_privileges',
    columns: [
      { key: 'code', label: 'Code' },
      { key: 'label', label: 'Label' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'code', label: 'Code', type: 'text', required: true },
      { key: 'label', label: 'Label', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({
      id: row.id,
      code: row.code,
      label: row.label,
      status: row.status,
      _actions: ['toggle', 'edit', 'delete'],
    }),
    insert: ['id', 'code', 'label', 'status'],
    update: ['code', 'label', 'status'],
    order: 'sort_order ASC, code ASC',
    canAdd: true,
  },
  'payment-gateway': {
    table: 'local_payment_gateways',
    columns: [
      { key: 'name', label: 'Gateway' },
      { key: 'type', label: 'Type' },
      { key: 'min_amount', label: 'Min' },
      { key: 'max_amount', label: 'Max' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'details', label: 'Details' },
    ],
    fields: [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'type', label: 'Type', type: 'select', options: ['upi', 'bank', 'wallet', 'other'] },
      { key: 'min_amount', label: 'Min amount', type: 'number' },
      { key: 'max_amount', label: 'Max amount', type: 'number' },
      { key: 'details', label: 'Details', type: 'text' },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ ...row, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'name', 'type', 'status', 'min_amount', 'max_amount', 'details'],
    update: ['name', 'type', 'status', 'min_amount', 'max_amount', 'details'],
    order: 'name ASC',
    canAdd: true,
  },
  sports: {
    table: 'local_sports',
    columns: [
      { key: 'name', label: 'Sport' },
      { key: 'code', label: 'Code' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'code', label: 'Code', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ id: row.id, name: row.name, code: row.code, status: row.status, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'name', 'code', 'status'],
    update: ['name', 'code', 'status'],
    order: 'sort_order ASC, name ASC',
    canAdd: true,
  },
  casino: {
    table: 'local_casino_games',
    columns: [
      { key: 'name', label: 'Game' },
      { key: 'code', label: 'Code' },
      { key: 'platform', label: 'Platform' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'name', label: 'Game', type: 'text', required: true },
      { key: 'code', label: 'Code', type: 'text', required: true },
      { key: 'platform', label: 'Platform', type: 'text' },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ ...row, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'name', 'code', 'platform', 'status'],
    update: ['name', 'code', 'platform', 'status'],
    order: 'platform ASC, name ASC',
    canAdd: true,
  },
  'casino-main-market': {
    table: 'local_casino_markets',
    columns: [
      { key: 'name', label: 'Market' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'name', label: 'Market', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ id: row.id, name: row.name, status: row.status, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'name', 'status'],
    update: ['name', 'status'],
    order: 'name ASC',
    canAdd: true,
  },
  'casino-platform': {
    table: 'local_casino_platforms',
    columns: [
      { key: 'name', label: 'Platform' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'name', label: 'Platform', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ id: row.id, name: row.name, status: row.status, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'name', 'status'],
    update: ['name', 'status'],
    order: 'name ASC',
    canAdd: true,
  },
  'sport-main-market': {
    table: 'local_sport_markets',
    columns: [
      { key: 'sport', label: 'Sport' },
      { key: 'market', label: 'Market' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'sport', label: 'Sport', type: 'text', required: true },
      { key: 'market', label: 'Market', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ ...row, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'sport', 'market', 'status'],
    update: ['sport', 'market', 'status'],
    order: 'sport ASC, market ASC',
    canAdd: true,
  },
  'manage-prefix': {
    table: 'local_prefixes',
    columns: [
      { key: 'prefix', label: 'Prefix' },
      { key: 'role', label: 'Role' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'prefix', label: 'Prefix', type: 'text', required: true },
      { key: 'role', label: 'Role', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ ...row, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'prefix', 'role', 'status'],
    update: ['prefix', 'role', 'status'],
    order: 'role ASC',
    canAdd: true,
  },
  'manage-banner': {
    table: 'local_banners',
    columns: [
      { key: 'title', label: 'Title' },
      { key: 'image_path', label: 'Image', image: true },
      { key: 'position', label: 'Position' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'title', label: 'Title', type: 'text', required: true },
      { key: 'image_path', label: 'Banner image', type: 'file', required: true, accept: 'image/png,image/jpeg,image/gif,image/webp' },
      { key: 'position', label: 'Position', type: 'select', options: ['home', 'welcome', 'sidebar'] },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    map: (row) => ({ ...row, _actions: ['toggle', 'edit', 'delete'] }),
    insert: ['id', 'title', 'image_path', 'position', 'status', 'sort_order'],
    update: ['title', 'image_path', 'position', 'status'],
    order: 'sort_order ASC, title ASC',
    canAdd: true,
  },
};

let schemaReady = false;

async function ready() {
  if (schemaReady) return;
  await ensureSettingsSchema();
  schemaReady = true;
}

function newId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function itemByKey(key) {
  return SETTINGS_ITEMS.find((item) => item.key === key) || null;
}

function parseTxStatus(row) {
  try {
    const data = typeof row.data === 'string' ? JSON.parse(row.data || '{}') : row.data || {};
    return data.status || 'approved';
  } catch (_) {
    return 'approved';
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

async function loadRolePcode(role) {
  try {
    await ready();
    const db = await getPool();
    const [rows] = await db.execute(
      `SELECT pcode FROM local_role_privileges WHERE role = ? AND status = 'Active' LIMIT 1`,
      [String(role || '').toLowerCase()]
    );
    return rows[0]?.pcode || null;
  } catch (_) {
    return null;
  }
}

async function logClientActivity(username, req, action = 'login') {
  const { recordActivity } = require('../../lib/login-activity');
  await recordActivity(req, username, action);
}

function pageMeta(item, extra = {}) {
  return {
    status: 200,
    title: item.title,
    desc: item.desc,
    columns: extra.columns || [],
    rows: extra.rows || [],
    fields: extra.fields || [],
    canAdd: Boolean(extra.canAdd),
    extraActions: extra.extraActions || [],
    notice: extra.notice || '',
    privilegeOptions: extra.privilegeOptions || [],
    layout: extra.layout || '',
    users: extra.users || [],
    selectedUser: extra.selectedUser || '',
    groups: extra.groups || [],
    inherited: Boolean(extra.inherited),
    currentBalance: extra.currentBalance || '',
    canCredit: Boolean(extra.canCredit),
  };
}

async function listSimple(key) {
  const item = itemByKey(key);
  const cfg = SIMPLE_PAGES[key];
  const db = await getPool();
  const [rows] = await db.execute(`SELECT * FROM ${cfg.table} ORDER BY ${cfg.order}`);
  return pageMeta(item, {
    columns: cfg.columns,
    fields: cfg.fields,
    canAdd: cfg.canAdd,
    rows: rows.map(cfg.map),
  });
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Image is too large (max 4 MB)');
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid request'));
      }
    });
    req.on('error', reject);
  });
}

async function mutateSimple(key, action, body) {
  const cfg = SIMPLE_PAGES[key];
  const db = await getPool();
  let data = body.data || {};
  if (key === 'manage-banner' && (action === 'create' || action === 'update')) {
    data = await applyBannerUpload(data, action, body.id);
  }
  if (key === 'manage-banner' && action === 'delete') {
    await deleteBannerRecord(body.id);
  }
  if (action === 'create') {
    const id = newId(key.replace(/[^a-z]/g, '').slice(0, 8) || 'row');
    const values = cfg.insert.map((field) => (field === 'id' ? id : field === 'sort_order' ? 0 : data[field] ?? ''));
    await db.execute(
      `INSERT INTO ${cfg.table} (${cfg.insert.join(',')}) VALUES (${cfg.insert.map(() => '?').join(',')})`,
      values
    );
    return { msg: 'Created' };
  }
  if (action === 'update') {
    const sets = cfg.update.map((field) => `${field} = ?`).join(', ');
    await db.execute(`UPDATE ${cfg.table} SET ${sets} WHERE id = ?`, [...cfg.update.map((field) => data[field] ?? ''), body.id]);
    return { msg: 'Updated' };
  }
  if (action === 'delete') {
    await db.execute(`DELETE FROM ${cfg.table} WHERE id = ?`, [body.id]);
    return { msg: 'Deleted' };
  }
  if (action === 'toggle') {
    await db.execute(
      `UPDATE ${cfg.table} SET status = CASE WHEN status = 'Active' THEN 'Inactive' ELSE 'Active' END WHERE id = ?`,
      [body.id]
    );
    return { msg: 'Status updated' };
  }
  throw new Error('Unsupported action');
}

async function listMoney(type) {
  const item = itemByKey(type === 'withdraw' ? 'withdrawal' : 'deposit');
  const db = await getPool();
  const [requests] = await db.execute(
    `SELECT * FROM local_money_requests WHERE type = ? ORDER BY FIELD(status,'pending','approved','rejected'), createdAt DESC LIMIT 200`,
    [type]
  );
  const txType = type === 'withdraw' ? ['withdraw', 'withdrawal'] : ['deposit'];
  const [txs] = await db.execute(
    `SELECT * FROM transactions WHERE type IN (${txType.map(() => '?').join(',')}) ORDER BY createdAt DESC LIMIT 200`,
    txType
  );
  const rows = [
    ...requests.map((row) => ({
      id: row.id,
      username: row.username,
      amount: row.amount,
      method: row.method || '',
      remarks: row.remarks || '',
      status: row.status,
      processed_by: row.processed_by || '',
      createdAt: formatDate(row.createdAt),
      source: 'request',
      _actions: row.status === 'pending' ? ['approve', 'reject'] : [],
    })),
    ...txs.map((row) => ({
      id: row.id,
      username: row.username,
      amount: row.amount,
      method: 'ledger',
      remarks: row.remarks || '',
      status: parseTxStatus(row),
      processed_by: '',
      createdAt: formatDate(row.createdAt),
      source: 'transaction',
      _actions: [],
    })),
  ];
  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'User' },
      { key: 'amount', label: 'Amount' },
      { key: 'method', label: 'Method' },
      { key: 'remarks', label: 'Remarks' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'processed_by', label: 'Processed by' },
      { key: 'createdAt', label: 'Created' },
    ],
    fields: [
      { key: 'username', label: 'Username', type: 'text', required: true },
      { key: 'amount', label: 'Amount', type: 'number', required: true },
      { key: 'method', label: 'Method', type: 'text' },
      { key: 'remarks', label: 'Remarks', type: 'text' },
    ],
    canAdd: true,
    rows,
  });
}

async function handleMoneyAction(type, action, body) {
  const db = await getPool();
  const data = body.data || {};
  if (action === 'create') {
    const username = String(data.username || '').trim();
    const amount = Number(data.amount || 0);
    if (!username || !(amount > 0)) throw new Error('Username and amount are required');
    const [users] = await db.execute('SELECT id, username FROM users WHERE username = ? LIMIT 1', [username]);
    if (!users[0]) throw new Error('User not found in local database');
    await db.execute(
      `INSERT INTO local_money_requests
        (id, username, userId, type, amount, method, account_info, status, remarks, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, '', 'pending', ?, NOW(), NOW())`,
      [newId('req'), username, users[0].id, type, amount, data.method || '', data.remarks || '']
    );
    return { msg: 'Request created' };
  }
  if (action !== 'approve' && action !== 'reject') throw new Error('Unsupported action');
  const [rows] = await db.execute('SELECT * FROM local_money_requests WHERE id = ? LIMIT 1', [body.id]);
  const req = rows[0];
  if (!req) throw new Error('Request not found');
  if (req.status !== 'pending') throw new Error('Request already processed');
  if (action === 'reject') {
    await db.execute(
      `UPDATE local_money_requests SET status = 'rejected', processed_by = 'admin', updatedAt = NOW() WHERE id = ?`,
      [req.id]
    );
    return { msg: 'Request rejected' };
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [users] = await conn.execute('SELECT id, username, balance FROM users WHERE username = ? FOR UPDATE', [req.username]);
    const user = users[0];
    if (!user) throw new Error('User not found');
    const before = Number(user.balance || 0);
    const amount = Number(req.amount || 0);
    let after = before;
    if (type === 'deposit') {
      after = before + amount;
    } else {
      if (before < amount) throw new Error('Insufficient user balance');
      after = before - amount;
    }
    await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [after, user.id]);
    const txId = newId('tx');
    await conn.execute(
      `INSERT INTO transactions
        (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        txId,
        String(user.id),
        user.username,
        type === 'deposit' ? 'gateway' : user.username,
        type === 'deposit' ? user.username : 'gateway',
        type === 'withdraw' ? 'withdraw' : 'deposit',
        amount,
        before,
        after,
        req.remarks || `${type} request approved`,
        JSON.stringify({ status: 'approved', processedBy: 'admin', requestId: req.id }),
      ]
    );
    await conn.execute(
      `UPDATE local_money_requests SET status = 'approved', processed_by = 'admin', updatedAt = NOW() WHERE id = ?`,
      [req.id]
    );
    await conn.commit();
    return { msg: 'Request approved and ledger updated' };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function listUsersSheet(key, actor) {
  const item = itemByKey(key);
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, bettingStatus, balance, exposure, creditLimit
     FROM users
     ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username`
  );
  const allowed = actor ? await getDownlineUsernames(db, actor, { includeSelf: true }) : null;
  const scoped = allowed ? rows.filter((row) => allowed.includes(row.username)) : rows;
  const mapped = scoped.map((row) => ({
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role,
    status: row.status,
    bettingStatus: row.bettingStatus,
    balance: row.balance,
    exposure: row.exposure,
    creditLimit: row.creditLimit,
    _actions: key === 'disabled-accounts' ? ['enable', 'disable', 'betlock', 'betunlock'] : [],
  }));
  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'Username' },
      { key: 'name', label: 'Name' },
      { key: 'role', label: 'Role' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'bettingStatus', label: 'Betting' },
      { key: 'balance', label: 'Balance' },
      { key: 'exposure', label: 'Exposure' },
      { key: 'creditLimit', label: 'Credit' },
    ],
    rows: mapped,
    extraActions: key === 'exposure-calc' ? [{ action: 'recalc', label: 'Recalculate exposure' }] : [],
    canAdd: false,
  });
}

async function listAudits(key) {
  const item = itemByKey(key);
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, type, amount, balanceBefore, balanceAfter, remarks, createdAt
     FROM transactions ORDER BY createdAt DESC LIMIT 200`
  );
  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'User' },
      { key: 'type', label: 'Type' },
      { key: 'amount', label: 'Amount' },
      { key: 'balanceBefore', label: 'Before' },
      { key: 'balanceAfter', label: 'After' },
      { key: 'remarks', label: 'Remarks' },
      { key: 'createdAt', label: 'Time' },
    ],
    rows: rows.map((row) => ({ ...row, createdAt: formatDate(row.createdAt) })),
  });
}

async function listMatches(key) {
  const item = itemByKey(key);
  const db = await getPool();
  let where = '1=1';
  if (key === 'match-result-registry') where = `result IS NOT NULL AND result != ''`;
  if (key === 'match-history') where = `status IN ('completed','cancelled')`;
  const [rows] = await db.execute(`SELECT * FROM local_matches WHERE ${where} ORDER BY updatedAt DESC LIMIT 200`);
  const canManage = key === 'manage-match';
  return pageMeta(item, {
    columns: [
      { key: 'sport', label: 'Sport' },
      { key: 'event_name', label: 'Event' },
      { key: 'event_id', label: 'Event ID' },
      { key: 'start_time', label: 'Start' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'result', label: 'Result' },
    ],
    fields: canManage
      ? [
          { key: 'sport', label: 'Sport', type: 'text', required: true },
          { key: 'event_name', label: 'Event name', type: 'text', required: true },
          { key: 'event_id', label: 'Event ID', type: 'text' },
          { key: 'start_time', label: 'Start time', type: 'text' },
          { key: 'status', label: 'Status', type: 'select', options: ['upcoming', 'live', 'completed', 'cancelled'] },
          { key: 'result', label: 'Result', type: 'text' },
        ]
      : [],
    canAdd: canManage,
    rows: rows.map((row) => ({
      ...row,
      start_time: formatDate(row.start_time),
      createdAt: formatDate(row.createdAt),
      _actions: canManage ? ['edit', 'declare', 'delete'] : [],
    })),
  });
}

async function listFancies(key) {
  const item = itemByKey(key);
  const db = await getPool();
  const where = key === 'fancy-history' ? `status = 'settled'` : `status != 'settled'`;
  const [rows] = await db.execute(`SELECT * FROM local_fancies WHERE ${where} ORDER BY updatedAt DESC LIMIT 200`);
  const canManage = key === 'manage-fancy';
  return pageMeta(item, {
    columns: [
      { key: 'match_name', label: 'Match' },
      { key: 'fancy_name', label: 'Fancy' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'result', label: 'Result' },
    ],
    fields: canManage
      ? [
          { key: 'match_name', label: 'Match', type: 'text', required: true },
          { key: 'fancy_name', label: 'Fancy', type: 'text', required: true },
          { key: 'status', label: 'Status', type: 'select', options: ['open', 'suspended', 'settled'] },
          { key: 'result', label: 'Result', type: 'text' },
        ]
      : [],
    canAdd: canManage,
    rows: rows.map((row) => ({
      ...row,
      _actions: canManage ? ['edit', 'declare', 'delete'] : [],
    })),
  });
}

async function listRolePrivileges() {
  const item = itemByKey('manage-privilege');
  const db = await getPool();
  const [rows] = await db.execute('SELECT * FROM local_role_privileges ORDER BY role');
  const [codes] = await db.execute(`SELECT code, label FROM local_privileges WHERE status = 'Active' ORDER BY sort_order, code`);
  return pageMeta(item, {
    columns: [
      { key: 'role', label: 'Role' },
      { key: 'pcode', label: 'Privileges' },
      { key: 'status', label: 'Status', badge: true },
    ],
    fields: [
      { key: 'role', label: 'Role', type: 'text', required: true },
      { key: 'pcode', label: 'Privilege codes', type: 'pcode' },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'] },
    ],
    canAdd: true,
    rows: rows.map((row) => ({
      ...row,
      _actions: ['edit', 'delete'],
    })),
    privilegeOptions: codes,
  });
}

async function listSiteSettings() {
  const item = itemByKey('update-settings');
  const db = await getPool();
  const [rows] = await db.execute('SELECT `key`, `value`, updatedAt FROM settings ORDER BY `key`');
  return pageMeta(item, {
    columns: [
      { key: 'key', label: 'Key' },
      { key: 'value', label: 'Value' },
      { key: 'updatedAt', label: 'Updated' },
    ],
    fields: [
      { key: 'key', label: 'Key', type: 'text', required: true },
      { key: 'value', label: 'Value', type: 'text', required: true },
    ],
    canAdd: true,
    rows: rows.map((row) => ({
      id: row.key,
      key: row.key,
      value: row.value,
      updatedAt: formatDate(row.updatedAt),
      _actions: ['edit', 'delete'],
    })),
  });
}

async function listClientTracker() {
  const item = itemByKey('client-tracker');
  const db = await getPool();
  const [rows] = await db.execute('SELECT * FROM local_client_logs ORDER BY createdAt DESC LIMIT 300');
  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'User' },
      { key: 'action', label: 'Action' },
      { key: 'ip', label: 'IP' },
      { key: 'city', label: 'City' },
      { key: 'country', label: 'Country' },
      { key: 'user_agent', label: 'Device' },
      { key: 'createdAt', label: 'Time' },
    ],
    rows: rows.map((row) => ({ ...row, createdAt: formatDate(row.createdAt) })),
  });
}

async function listCheatBets() {
  const item = itemByKey('cheat-bet');
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT * FROM bets
     WHERE flagged = 1 OR stake >= 25000 OR status = 'open'
     ORDER BY flagged DESC, stake DESC, createdAt DESC LIMIT 200`
  );
  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'User' },
      { key: 'matchName', label: 'Match' },
      { key: 'marketName', label: 'Market' },
      { key: 'stake', label: 'Stake' },
      { key: 'odds', label: 'Odds' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'flagged', label: 'Flagged' },
      { key: 'flag_reason', label: 'Reason' },
    ],
    rows: rows.map((row) => ({
      ...row,
      flagged: Number(row.flagged) ? 'Yes' : 'No',
      createdAt: formatDate(row.createdAt),
      _actions: Number(row.flagged) ? ['clear', 'void'] : ['flag', 'void'],
    })),
  });
}

async function listOpenBets() {
  const item = itemByKey('open-bets');
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT b.id, b.username, b.matchName, b.marketName, b.selectionName, b.betType,
            b.odds, b.stake, b.potentialWin, b.createdAt, u.balance, u.exposure
     FROM bets b
     LEFT JOIN users u ON u.username = b.username
     WHERE b.status = 'open'
     ORDER BY b.createdAt DESC
     LIMIT 300`
  );
  return pageMeta(item, {
    extraActions: [{ action: 'settle-all', label: 'Settle all from results' }],
    columns: [
      { key: 'username', label: 'User' },
      { key: 'matchName', label: 'Game' },
      { key: 'marketName', label: 'Market' },
      { key: 'selectionName', label: 'Selection' },
      { key: 'betType', label: 'Side' },
      { key: 'odds', label: 'Odds' },
      { key: 'stake', label: 'Stake' },
      { key: 'exposure', label: 'User exposure' },
      { key: 'createdAt', label: 'Placed' },
    ],
    rows: rows.map((row) => ({
      id: row.id,
      username: row.username,
      matchName: row.matchName,
      marketName: row.marketName,
      selectionName: row.selectionName,
      betType: row.betType,
      odds: row.odds,
      stake: Number(row.stake || 0).toFixed(2),
      exposure: Number(row.exposure || 0).toFixed(2),
      createdAt: formatDate(row.createdAt),
      _actions: ['settle', 'won', 'lost', 'void'],
    })),
    notice: rows.length
      ? 'Settle uses the finished round. Won, Lost and Void are manual and clear the exposure.'
      : 'No open bets.',
  });
}


const PROTECTED_USERNAMES = new Set(['admin', 'sadmin', 'superadmin']);

// Every table that stores rows owned by a single user; all of it goes when the
// account is deleted.
const USER_OWNED_TABLES = [
  { table: 'bets', where: 'username = ?', params: (user) => [user.username], label: 'bets' },
  { table: 'transactions', where: 'userId = ? OR username = ?', params: (user) => [String(user.id), user.username], label: 'ledger entries' },
  { table: 'local_money_requests', where: 'userId = ? OR username = ?', params: (user) => [String(user.id), user.username], label: 'money requests' },
  { table: 'local_user_games', where: 'username = ?', params: (user) => [user.username], label: 'game access rows' },
  { table: 'local_client_logs', where: 'username = ?', params: (user) => [user.username], label: 'activity logs' },
];

// publicError() only forwards messages flagged this way; everything else is
// replaced by a generic fallback.
function deleteBlocked(message) {
  const err = new Error(message);
  err.code = 'LIMIT';
  return err;
}

function isProtectedAccount(user) {
  return PROTECTED_USERNAMES.has(String(user.username || '').toLowerCase());
}

function dropPanelSessions(userId) {
  try {
    const { sessions, persistSessions } = require('./auth');
    let removed = 0;
    for (const [token, session] of sessions.entries()) {
      if (session && String(session.userId) === String(userId)) {
        sessions.delete(token);
        removed += 1;
      }
    }
    if (removed) persistSessions();
  } catch (_) {}
}

async function listDeleteUsers(actor) {
  const item = itemByKey('delete-user');
  if (!canSeeAllUsers(actor.role, actor.username)) {
    return pageMeta(item, {
      notice: 'Only a super admin account can permanently delete users.',
    });
  }

  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, balance, exposure, upline, createdBy
     FROM users
     ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username`
  );

  const downline = new Map();
  rows.forEach((row) => {
    const parent = String(row.upline || row.createdBy || '').toLowerCase();
    if (parent) downline.set(parent, (downline.get(parent) || 0) + 1);
  });

  const [openBets] = await db.execute(
    `SELECT username, COUNT(*) AS c FROM bets WHERE status = 'open' GROUP BY username`
  );
  const openByUser = new Map(openBets.map((row) => [String(row.username || '').toLowerCase(), Number(row.c || 0)]));

  const mapped = rows
    .filter((row) => String(row.id) !== String(actor.id) && !isProtectedAccount(row))
    .map((row) => {
      const key = String(row.username || '').toLowerCase();
      const children = downline.get(key) || 0;
      const open = openByUser.get(key) || 0;
      let blocked = '';
      if (children) blocked = `${children} downline account(s)`;
      else if (open) blocked = `${open} open bet(s)`;
      return {
        id: row.id,
        username: row.username,
        name: row.name || row.username,
        role: row.role,
        status: row.status,
        balance: Number(row.balance || 0).toFixed(2),
        upline: row.upline || row.createdBy || '',
        downline: children,
        blocked: blocked || 'Ready to delete',
        _actions: blocked ? [] : ['purge'],
      };
    });

  return pageMeta(item, {
    columns: [
      { key: 'username', label: 'Username' },
      { key: 'name', label: 'Name' },
      { key: 'role', label: 'Role' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'balance', label: 'Balance' },
      { key: 'upline', label: 'Created by' },
      { key: 'downline', label: 'Downline' },
      { key: 'blocked', label: 'Delete check' },
    ],
    rows: mapped,
    canAdd: false,
    notice: 'Deleting is permanent: the account plus its bets, ledger entries, money requests, game access and activity logs are removed and cannot be restored.',
  });
}

async function deleteUserPermanently(actor, id) {
  if (!canSeeAllUsers(actor.role, actor.username)) {
    throw deleteBlocked('Only a super admin account can permanently delete users');
  }

  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, name, role, balance FROM users WHERE id = ? LIMIT 1`,
    [String(id || '')]
  );
  const target = rows[0];
  if (!target) throw deleteBlocked('User not found');
  if (String(target.id) === String(actor.id)) throw deleteBlocked('You cannot delete your own account');
  if (isProtectedAccount(target)) throw deleteBlocked(`${target.username} is a protected account and cannot be deleted`);

  const [children] = await db.execute(
    `SELECT COUNT(*) AS c FROM users WHERE upline = ? OR createdBy = ?`,
    [target.username, target.username]
  );
  const childCount = Number(children[0]?.c || 0);
  if (childCount) {
    throw deleteBlocked(`${target.username} still has ${childCount} downline account(s). Delete or move them first.`);
  }

  const [open] = await db.execute(
    `SELECT COUNT(*) AS c FROM bets WHERE username = ? AND status = 'open'`,
    [target.username]
  );
  const openCount = Number(open[0]?.c || 0);
  if (openCount) {
    throw deleteBlocked(`${target.username} has ${openCount} open bet(s). Settle or void them first.`);
  }

  const removed = [];
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    for (const owned of USER_OWNED_TABLES) {
      const [result] = await conn.execute(
        `DELETE FROM ${owned.table} WHERE ${owned.where}`,
        owned.params(target)
      );
      if (result.affectedRows) removed.push(`${result.affectedRows} ${owned.label}`);
    }
    const [result] = await conn.execute('DELETE FROM users WHERE id = ?', [String(target.id)]);
    if (!result.affectedRows) throw new Error('User not found');
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  dropPanelSessions(target.id);

  const balance = Number(target.balance || 0);
  const detail = removed.length ? ` Also removed ${removed.join(', ')}.` : '';
  const chips = balance > 0 ? ` Balance of ${balance.toFixed(2)} was written off.` : '';
  return { msg: `${target.username} deleted permanently.${detail}${chips}` };
}

async function listAddBalance(actor) {
  const item = itemByKey('add-balance');
  const allowed = canSeeAllUsers(actor.role, actor.username);
  const db = await getPool();
  const [me] = await db.execute('SELECT balance FROM users WHERE id = ? LIMIT 1', [actor.id]);
  const currentBalance = Number((me[0] && me[0].balance) || actor.balance || 0).toFixed(2);
  if (!allowed) {
    return pageMeta(item, {
      layout: 'add-balance',
      currentBalance,
      canCredit: false,
      notice: 'Only Super Admin can add their own balance. Admin, Master and Agent use Users → Deposit to send chips down to their own accounts.',
    });
  }

  let rows = [];
  try {
    const [tx] = await db.execute(
      `SELECT amount, remarks, balanceAfter, createdAt
       FROM transactions
       WHERE username = ? AND type = 'deposit' AND fromUser = 'system'
       ORDER BY createdAt DESC, id DESC
       LIMIT 20`,
      [actor.username]
    );
    rows = tx.map((row) => ({
      amount: Number(row.amount || 0).toFixed(2),
      remarks: row.remarks || '',
      balanceAfter: Number(row.balanceAfter || 0).toFixed(2),
      createdAt: formatDate(row.createdAt),
    }));
  } catch (_) {}

  return pageMeta(item, {
    layout: 'add-balance',
    currentBalance,
    canCredit: true,
    columns: [
      { key: 'createdAt', label: 'Date' },
      { key: 'amount', label: 'Added' },
      { key: 'balanceAfter', label: 'Balance after' },
      { key: 'remarks', label: 'Remark' },
    ],
    rows,
    notice: 'This credits Super Admin only. Then use Users → Deposit to send chips to Admin, Master or Agent.',
  });
}

async function loadPage(key, actor) {
  const item = itemByKey(key);
  if (!item) return { status: 404, title: 'Settings', columns: [], rows: [], msg: 'Unknown settings page' };
  if (SIMPLE_PAGES[key]) return listSimple(key);
  if (key === 'withdrawal') return listMoney('withdraw');
  if (key === 'deposit') return listMoney('deposit');
  if (key === 'exposure-calc' || key === 'balance-sheet' || key === 'disabled-accounts') return listUsersSheet(key, actor);
  if (key === 'delete-user') return listDeleteUsers(actor);
  if (key === 'add-balance') return listAddBalance(actor);
  if (key === 'exposure-audit' || key === 'balance-audit') return listAudits(key);
  if (key === 'manage-match' || key === 'match-history' || key === 'match-result-registry') return listMatches(key);
  if (key === 'manage-fancy' || key === 'fancy-history') return listFancies(key);
  if (key === 'manage-privilege') return listRolePrivileges();
  if (key === 'update-settings') return listSiteSettings();
  if (key === 'client-tracker') return listClientTracker();
  if (key === 'cheat-bet') return listCheatBets();
  if (key === 'open-bets') return listOpenBets();
  if (key === 'user-game-access') {
    const extra = await buildUserGameAccessPage('', actor);
    return pageMeta(item, extra);
  }
  return pageMeta(item);
}

async function handleAction(key, body, actor, req) {
  const action = String(body.action || '').toLowerCase();
  const db = await getPool();

  if (key === 'add-balance') {
    if (action !== 'credit') throw new Error('Unsupported action');
    const result = await handleSystemCredit(actor, body.amount, body.remark);
    if (!result.success) throw new Error(result.msg || 'Unable to add balance');
    await logClientActivity(actor.username, req, `system-credit ${result.data && result.data.bal}`);
    return { msg: result.msg, page: await listAddBalance(actor) };
  }

  if (key === 'delete-user') {
    if (action !== 'purge') throw new Error('Unsupported action');
    const result = await deleteUserPermanently(actor, body.id);
    await logClientActivity(actor.username, req, `delete-user ${body.id}`);
    return result;
  }

  if (key === 'user-game-access') {
    const username = String(body.username || '').trim();
    if (username && !(await canManageTarget(actor, { username }, db))) {
      throw new Error('User not found');
    }
    if (action === 'save') {
      await saveUserGameAccess(username, body.games || []);
      return { msg: 'Game access saved', page: pageMeta(itemByKey(key), await buildUserGameAccessPage(username, actor)) };
    }
    return { page: pageMeta(itemByKey(key), await buildUserGameAccessPage(username, actor)) };
  }

  if (SIMPLE_PAGES[key]) return mutateSimple(key, action, body);
  if (key === 'withdrawal') return handleMoneyAction('withdraw', action, body);
  if (key === 'deposit') return handleMoneyAction('deposit', action, body);

  if (key === 'exposure-calc' && action === 'recalc') {
    const allowed = await getDownlineUsernames(db, actor, { includeSelf: true });
    if (allowed) {
      if (!allowed.length) return { msg: 'Exposure recalculated from open bets' };
      const listed = inSql(allowed);
      await db.execute(
        `UPDATE users u SET exposure = (
           SELECT COALESCE(SUM(potentialLoss), 0) FROM bets b
           WHERE b.username = u.username AND b.status = 'open'
         ) WHERE u.username IN (${listed.sql})`,
        listed.params
      );
    } else {
      await db.execute(
        `UPDATE users u SET exposure = (
           SELECT COALESCE(SUM(potentialLoss), 0) FROM bets b
           WHERE b.username = u.username AND b.status = 'open'
         )`
      );
    }
    return { msg: 'Exposure recalculated from open bets' };
  }

  if (key === 'disabled-accounts') {
    const [targetRows] = await db.execute(
      'SELECT id, username, upline, createdBy FROM users WHERE id = ? LIMIT 1',
      [String(body.id || '')]
    );
    if (!targetRows[0] || !(await canManageTarget(actor, targetRows[0], db))) {
      throw new Error('User not found');
    }
    const field = action === 'betlock' || action === 'betunlock' ? 'bettingStatus' : 'status';
    const value = action === 'enable' || action === 'betunlock' ? 'active' : 'locked';
    await db.execute(`UPDATE users SET ${field} = ? WHERE id = ?`, [value, body.id]);
    return { msg: 'Account updated' };
  }

  if (key === 'manage-match' || key === 'match-result-registry') {
    const data = body.data || {};
    if (action === 'create') {
      await db.execute(
        `INSERT INTO local_matches (id, sport, event_name, event_id, start_time, status, result, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [newId('match'), data.sport || 'Sports', data.event_name, data.event_id || '', data.start_time || null, data.status || 'upcoming', data.result || '']
      );
      return { msg: 'Match created' };
    }
    if (action === 'update') {
      await db.execute(
        `UPDATE local_matches SET sport=?, event_name=?, event_id=?, start_time=?, status=?, result=? WHERE id=?`,
        [data.sport, data.event_name, data.event_id || '', data.start_time || null, data.status, data.result || '', body.id]
      );
      return { msg: 'Match updated' };
    }
    if (action === 'declare') {
      await db.execute(
        `UPDATE local_matches SET status='completed', result=?, updatedAt=NOW() WHERE id=?`,
        [data.result || body.result || 'Settled', body.id]
      );
      return { msg: 'Result declared' };
    }
    if (action === 'delete') {
      await db.execute('DELETE FROM local_matches WHERE id = ?', [body.id]);
      return { msg: 'Match deleted' };
    }
  }

  if (key === 'manage-fancy') {
    const data = body.data || {};
    if (action === 'create') {
      await db.execute(
        `INSERT INTO local_fancies (id, match_id, match_name, fancy_name, status, result, createdAt, updatedAt)
         VALUES (?, '', ?, ?, ?, ?, NOW(), NOW())`,
        [newId('fancy'), data.match_name, data.fancy_name, data.status || 'open', data.result || '']
      );
      return { msg: 'Fancy created' };
    }
    if (action === 'update') {
      await db.execute(
        `UPDATE local_fancies SET match_name=?, fancy_name=?, status=?, result=? WHERE id=?`,
        [data.match_name, data.fancy_name, data.status, data.result || '', body.id]
      );
      return { msg: 'Fancy updated' };
    }
    if (action === 'declare') {
      await db.execute(
        `UPDATE local_fancies SET status='settled', result=?, updatedAt=NOW() WHERE id=?`,
        [data.result || body.result || 'Settled', body.id]
      );
      return { msg: 'Fancy settled' };
    }
    if (action === 'delete') {
      await db.execute('DELETE FROM local_fancies WHERE id = ?', [body.id]);
      return { msg: 'Fancy deleted' };
    }
  }

  if (key === 'manage-privilege') {
    const data = body.data || {};
    if (action === 'create') {
      await db.execute(
        `INSERT INTO local_role_privileges (id, role, pcode, status) VALUES (?, ?, ?, ?)`,
        [newId('role'), String(data.role || '').toLowerCase(), data.pcode || '', data.status || 'Active']
      );
      return { msg: 'Role privilege created' };
    }
    if (action === 'update') {
      await db.execute(
        `UPDATE local_role_privileges SET role=?, pcode=?, status=? WHERE id=?`,
        [String(data.role || '').toLowerCase(), data.pcode || '', data.status || 'Active', body.id]
      );
      return { msg: 'Role privilege updated' };
    }
    if (action === 'delete') {
      await db.execute('DELETE FROM local_role_privileges WHERE id = ?', [body.id]);
      return { msg: 'Deleted' };
    }
  }

  if (key === 'update-settings') {
    const data = body.data || {};
    if (action === 'create' || action === 'update') {
      if (!data.key) throw new Error('Key is required');
      await db.execute(
        'INSERT INTO settings (`key`, `value`, updatedAt) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), updatedAt = NOW()',
        [data.key, String(data.value ?? '')]
      );
      return { msg: 'Setting saved' };
    }
    if (action === 'delete') {
      await db.execute('DELETE FROM settings WHERE `key` = ?', [body.id]);
      return { msg: 'Setting deleted' };
    }
  }

  if (key === 'open-bets') {
    if (action === 'settle-all') {
      const { settleAllOpenBets } = require('../../lib/settlement');
      const done = await settleAllOpenBets();
      return { msg: `Settled ${Number(done && done.settled) || 0} bet(s) from results` };
    }
    const { adminCloseBet } = require('../../lib/settlement');
    const result = await adminCloseBet(body.id, action);
    if (!result || !result.ok) {
      const err = new Error((result && result.msg) || 'Unable to settle');
      err.code = 'LIMIT';
      throw err;
    }
    return { msg: result.msg };
  }

  if (key === 'cheat-bet') {
    if (action === 'flag') {
      await db.execute(`UPDATE bets SET flagged = 1, flag_reason = ? WHERE id = ?`, [body.reason || 'Manual flag', body.id]);
      return { msg: 'Bet flagged' };
    }
    if (action === 'clear') {
      await db.execute(`UPDATE bets SET flagged = 0, flag_reason = '' WHERE id = ?`, [body.id]);
      return { msg: 'Flag cleared' };
    }
    if (action === 'void') {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const [bets] = await conn.execute('SELECT * FROM bets WHERE id = ? FOR UPDATE', [body.id]);
        const bet = bets[0];
        if (!bet) throw new Error('Bet not found');
        if (bet.status === 'open') {
          const [users] = await conn.execute('SELECT id, balance FROM users WHERE username = ? FOR UPDATE', [bet.username]);
          if (users[0]) {
            const before = Number(users[0].balance || 0);
            const after = before + Number(bet.stake || 0);
            await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [after, users[0].id]);
            await conn.execute(
              `INSERT INTO transactions
                (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
               VALUES (?, ?, ?, ?, ?, 'refund', ?, ?, ?, ?, ?, NOW())`,
              [
                newId('tx'),
                String(users[0].id),
                bet.username,
                'admin',
                bet.username,
                Number(bet.stake || 0),
                before,
                after,
                `Voided bet ${bet.id}`,
                JSON.stringify({ status: 'approved', betId: bet.id }),
              ]
            );
          }
        }
        await conn.execute(`UPDATE bets SET status = 'voided', flagged = 1, flag_reason = 'voided' WHERE id = ?`, [bet.id]);
        await conn.commit();
        return { msg: 'Bet voided' };
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }
  }

  throw new Error('Unsupported action');
}

async function pendingCounts() {
  const db = await getPool();
  const [withdraw] = await db.execute(`SELECT COUNT(*) AS c FROM local_money_requests WHERE type='withdraw' AND status='pending'`);
  const [deposit] = await db.execute(`SELECT COUNT(*) AS c FROM local_money_requests WHERE type='deposit' AND status='pending'`);
  return {
    withdraw: Number(withdraw[0]?.c || 0),
    deposit: Number(deposit[0]?.c || 0),
  };
}

async function handleLocalSettings(req, res, reqPath) {
  await ready();
  const actor = await loadSessionUser(req, {});
  const staff = actor && isStaffRole(actor.role, actor.username);

  let key = '';
  try {
    key = decodeURIComponent(reqPath.replace(/^\/local\/settings\/?/, '')).replace(/\/+$/, '');
  } catch (_) {
    return sendJson(res, 400, { status: 400, msg: 'Invalid settings page' });
  }
  if (key.includes('..') || key.includes('/') || key.includes('\\')) {
    return sendJson(res, 400, { status: 400, msg: 'Invalid settings page' });
  }

  if (key === 'menu' || key === '') {
    const counts = staff ? await pendingCounts() : { withdraw: 0, deposit: 0 };
    const items = SETTINGS_ITEMS.map((item) => {
      let title = item.title;
      if (item.key === 'withdrawal') title = `${item.title} (${counts.withdraw})`;
      if (item.key === 'deposit') title = `${item.title} (${counts.deposit})`;
      return { ...item, title, path: `/admin/settings/${item.key}` };
    });
    return sendJson(res, 200, { status: 200, items });
  }

  if (!staff) {
    return sendJson(res, 200, { status: 401, msg: 'Please login again', rows: [], columns: [] });
  }

  if (req.method === 'POST') {
    let body = {};
    try {
      body = key === 'manage-banner'
        ? await readJsonBody(req, 6 * 1024 * 1024)
        : await readBody(req);
    } catch (err) {
      return sendJson(res, 400, { status: 400, msg: err.message || 'Invalid request' });
    }
    try {
      const result = await handleAction(key, body, actor, req);
      const page = result.page || (await loadPage(key, actor));
      const msg = result.msg === undefined ? 'Saved' : result.msg;
      return sendJson(res, 200, { status: 200, ...page, msg, notice: msg || page.notice || '' });
    } catch (err) {
      return sendJson(res, 400, { status: 400, msg: publicError(err, 'Unable to save settings') });
    }
  }

  return sendJson(res, 200, await loadPage(key, actor));
}

function buildSettingsMenuRender() {
  const items = SETTINGS_ITEMS.map((item) => {
    const to = `/admin/settings/${item.key}`;
    return (
      `t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:${JSON.stringify(to)}},` +
      `nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},` +
      `[a._v(${JSON.stringify(item.title)})])],1)`
    );
  }).join(',a._v(" "),');

  return (
    `t("li",[t("a",{staticClass:"has-arrow",attrs:{href:"javascript:void(0);"}},` +
    `[t("i",{staticClass:"bx bx-cog"}),a._v(" "),t("span",[a._v("Settings")])])` +
    `,a._v(" "),t("ul",{staticClass:"sub-menu",attrs:{"aria-expanded":"false"}},[${items}])])`
  );
}

function buildSettingsPageScript() {
  // /js is served immutable, so the src carries the file mtime as a cache buster.
  let version = '1';
  try {
    const file = nodePath.join(__dirname, '..', 'public', 'js', 'local-settings-page.js');
    version = String(Math.floor(nodeFs.statSync(file).mtimeMs));
  } catch (_) {}
  return `<script id="localSettingsPage" src="/js/local-settings-page.js?v=${version}"></script>`;
}

module.exports = {
  SETTINGS_ITEMS,
  PCODE_LABELS,
  handleLocalSettings,
  buildSettingsMenuRender,
  buildSettingsPageScript,
  ensureSettingsSchema,
  loadRolePcode,
  logClientActivity,
  listPublicBanners,
  welcomeBannerPayload,
};
