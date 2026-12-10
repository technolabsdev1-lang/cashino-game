const { getPool } = require('./db');
const { ROLE_UTYPE, normalizeRole } = require('./config');
const { withdrawRequiresSecureAuth } = require('../../lib/roles');
const { getUserByGuid, panelDate } = require('./users');
const {
  loadSessionUser,
  canManageTarget,
  isStaffActor,
  canSeeAllUsers,
  canMoveChips,
  getDownlineUsernames,
  inSql,
} = require('./security');
const { ledgerTotals } = require('./ledger');
const { transactionPasswordMatches, transactionPasswordError } = require('./tx-password');

function toDipoRow(row) {
  return {
    guid: String(row.id),
    uname: row.username,
    fname: row.name || row.username,
    bal: Number(row.balance || 0),
    pl: 0,
    expo: Number(row.exposure || 0),
    crebal: Number(row.creditLimit || 0),
    utype: ROLE_UTYPE[normalizeRole(row.role)] || row.role || 'User',
  };
}

async function handleDipoWidrawData(req, reqPayload = {}) {
  const actor = await loadSessionUser(req, reqPayload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401, data: { t1: [] } };
  }

  const db = await getPool();
  const target = await getUserByGuid(db, reqPayload.guid);

  if (!target) {
    return {
      success: false,
      msg: 'User not found',
      status: 300,
      data: { t1: [] },
    };
  }
  const isSelf = String(target.id) === String(actor.id) || target.username === actor.username;
  if (isSelf && !canSeeAllUsers(actor.role, actor.username)) {
    return {
      success: false,
      msg: 'You can only add chips to accounts below you',
      status: 300,
      data: { t1: [] },
    };
  }
  if (!isSelf && (!(await canManageTarget(actor, target, db)) || !canMoveChips(actor, target))) {
    return {
      success: false,
      msg: 'User not found',
      status: 300,
      data: { t1: [] },
    };
  }

  // Always re-read both sides so Credit/D-W modals show live balances after transfers.
  const [freshRows] = await db.execute(
    `SELECT id, username, name, role, balance, exposure, creditLimit
     FROM users WHERE id IN (?, ?)`,
    [actor.id, target.id]
  );
  const actorRow = freshRows.find((r) => String(r.id) === String(actor.id)) || actor;
  const targetRow = freshRows.find((r) => String(r.id) === String(target.id)) || target;

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: { t1: [toDipoRow(actorRow), toDipoRow(targetRow)] },
  };
}

/**
 * Credit Activity modal binds amounts to `crebal`, while D/W binds to `bal`.
 * Return the same parent→downline chip balances as Deposit/Withdraw, with
 * crebal mirrored from bal so the Credit UI shows and moves the same pool.
 */
async function handleCreditData(req, reqPayload = {}) {
  const result = await handleDipoWidrawData(req, reqPayload);
  if (!result || !result.success || !result.data || !Array.isArray(result.data.t1)) {
    return result;
  }
  return {
    ...result,
    data: {
      ...result.data,
      t1: result.data.t1.map((row) => ({
        ...row,
        crebal: Number(row.bal || 0),
      })),
    },
  };
}

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

const MAX_CHIP_AMOUNT = 1000000000;

function parseChipAmount(value) {
  const amount = round2(value);
  if (!(amount > 0) || !Number.isFinite(amount) || amount > MAX_CHIP_AMOUNT) return 0;
  return amount;
}

const DUPLICATE_WINDOW_SECONDS = 5;
const DUPLICATE_TRANSFER = {
  success: false,
  msg: 'This transfer was already processed a moment ago',
  status: 409,
};

// Call only while holding the account row locks: a double-submitted transfer
// then waits for the first request to commit and finds its ledger row here.
async function isDuplicateTransfer(conn, { username, type, fromUser, toUser, amount, ledger }) {
  const [rows] = await conn.execute(
    `SELECT id FROM transactions
     WHERE username = ? AND type = ? AND fromUser <=> ? AND toUser <=> ?
       AND (amount = ? OR CASE WHEN JSON_VALID(data) THEN JSON_EXTRACT(data, '$.requestAmount') END = ?)
       AND COALESCE(CASE WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.requestLedger')) END, 'credit') = ?
       AND createdAt >= NOW() - INTERVAL ${DUPLICATE_WINDOW_SECONDS} SECOND
     LIMIT 1`,
    [username, type, fromUser, toUser, amount, amount, ledger]
  );
  return rows.length > 0;
}

async function creditOwnBalance(conn, actor, amount, remark) {
  const [locked] = await conn.execute(
    'SELECT id, username, balance FROM users WHERE id = ? FOR UPDATE',
    [actor.id]
  );
  const row = locked[0];
  if (!row) {
    return { success: false, msg: 'Account not found', status: 404 };
  }
  if (await isDuplicateTransfer(conn, {
    username: actor.username, type: 'deposit', fromUser: 'system', toUser: actor.username, amount, ledger: 'credit',
  })) {
    return DUPLICATE_TRANSFER;
  }
  const before = Number(row.balance || 0);
  const after = round2(before + amount);
  await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [after, actor.id]);
  const txId = `id_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const note = remark || `System credit by ${actor.username}`;
  await conn.execute(
    `INSERT INTO transactions
      (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
     VALUES (?, ?, ?, 'system', ?, 'deposit', ?, ?, ?, ?, ?, NOW())`,
    [
      txId,
      String(actor.id),
      actor.username,
      actor.username,
      amount,
      before,
      after,
      note,
      JSON.stringify({
        _id: txId,
        username: actor.username,
        type: 'deposit',
        amount,
        ledger: 'credit',
        remarks: note,
        balanceAfter: after,
        status: 'approved',
        processedBy: actor.username,
        source: 'system',
      }),
    ]
  );
  return {
    success: true,
    msg: `Added ${amount.toFixed(2)} to ${actor.username}`,
    status: 200,
    data: { bal: after },
  };
}

async function handleSystemCredit(actor, amount, remark) {
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401 };
  }
  if (!canSeeAllUsers(actor.role, actor.username)) {
    return { success: false, msg: 'Only Super Admin can add their own balance', status: 403 };
  }
  const parsed = parseChipAmount(amount);
  if (!parsed) {
    return { success: false, msg: 'Enter a valid amount up to 1,000,000,000', status: 400 };
  }

  const db = await getPool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await creditOwnBalance(conn, actor, parsed, String(remark || '').trim().slice(0, 250));
    if (!result.success) {
      await conn.rollback();
      return result;
    }
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function handleChipTransfer(req, reqPayload = {}, type, { ledger = 'credit' } = {}) {
  const actor = await loadSessionUser(req, reqPayload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401 };
  }

  const db = await getPool();
  if (!(await transactionPasswordMatches(db, actor, reqPayload.mpassword || reqPayload.mpass))) {
    return {
      success: false,
      msg: transactionPasswordError(reqPayload.mpassword || reqPayload.mpass),
      status: 400,
    };
  }
  const amount = parseChipAmount(reqPayload.amount);
  const guid = String(reqPayload.guid || '');
  const remark = String(reqPayload.remark || reqPayload.remarks || '').trim().slice(0, 250);
  const isDeposit = type === 'deposit' || type === 'cg';

  if (!guid || !amount) {
    return { success: false, msg: 'Valid amount and user are required', status: 400 };
  }

  const target = await getUserByGuid(db, guid);
  if (!target) {
    return { success: false, msg: 'User not found', status: 404 };
  }

  const isSelf = String(target.id) === String(actor.id) || target.username === actor.username;
  if (isSelf) {
    if (!isDeposit) {
      return { success: false, msg: 'Cannot withdraw from your own account this way', status: 400 };
    }
    return handleSystemCredit(actor, amount, remark);
  }

  if (!(await canManageTarget(actor, target, db)) || !canMoveChips(actor, target)) {
    return {
      success: false,
      msg: 'You can only move chips to or from lower-level accounts in your downline',
      status: 403,
    };
  }

  if (!isDeposit && withdrawRequiresSecureAuth(target.role)) {
    const [authRows] = await db.execute(
      `SELECT twofactorauth FROM users WHERE id = ? LIMIT 1`,
      [target.id]
    );
    const authId = Number(authRows[0] && authRows[0].twofactorauth) || 0;
    if (authId !== 1 && authId !== 2 && authId !== 3) {
      return {
        success: false,
        msg: `${target.username} must enable Google Auth, the Secure Auth app, or Telegram before withdrawal.`,
        status: 400,
      };
    }
  }

  const admin = actor;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [locked] = await conn.execute(
      `SELECT id, username, balance, creditLimit FROM users WHERE id IN (?, ?) FOR UPDATE`,
      [admin.id, target.id]
    );
    const adminRow = locked.find((r) => String(r.id) === String(admin.id));
    const targetRow = locked.find((r) => String(r.id) === String(target.id));
    const isDepositMove = type === 'deposit' || type === 'cg';
    const txType = isDepositMove ? 'deposit' : 'withdraw';
    const fromUser = isDepositMove ? admin.username : target.username;
    const toUser = isDepositMove ? target.username : admin.username;
    if (await isDuplicateTransfer(conn, { username: target.username, type: txType, fromUser, toUser, amount, ledger })) {
      await conn.rollback();
      return DUPLICATE_TRANSFER;
    }
    const adminBal = Number(adminRow.balance || 0);
    const targetBal = Number(targetRow.balance || 0);
    const adminCredit = Number(adminRow.creditLimit || 0);
    const targetCredit = Number(targetRow.creditLimit || 0);
    const lockedAdminCredit = adminCredit > 0 ? adminCredit : adminBal;
    if (adminCredit <= 0 && adminBal > 0) {
      await conn.execute('UPDATE users SET creditLimit = ? WHERE id = ?', [lockedAdminCredit, admin.id]);
    }

    if (isDepositMove ? adminBal < amount : targetBal < amount) {
      await conn.rollback();
      return {
        success: false,
        msg: isDepositMove ? 'Insufficient admin balance' : 'Insufficient user balance',
        status: 400,
      };
    }

    // A credit withdrawal can only take back as much credit as was given; the
    // rest comes out of the account's pts.
    const parts = [];
    if (ledger === 'pts') {
      parts.push({ ledger: 'pts', amount });
    } else if (isDepositMove) {
      parts.push({ ledger: 'credit', amount });
    } else {
      const creditGiven = (await ledgerTotals(conn, target.username, 'credit')).upper;
      const creditPart = round2(Math.min(amount, Math.max(0, creditGiven)));
      if (creditPart > 0) parts.push({ ledger: 'credit', amount: creditPart });
      if (amount - creditPart > 0) parts.push({ ledger: 'pts', amount: round2(amount - creditPart) });
    }
    const creditMoved = parts.filter((part) => part.ledger === 'credit').reduce((sum, part) => sum + part.amount, 0);

    const newAdminBal = round2(isDepositMove ? adminBal - amount : adminBal + amount);
    const newTargetBal = round2(isDepositMove ? targetBal + amount : targetBal - amount);
    let newTargetCredit = targetCredit;
    if (creditMoved > 0) {
      newTargetCredit = round2(isDepositMove ? targetCredit + creditMoved : Math.max(0, targetCredit - creditMoved));
    }

    await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [newAdminBal, admin.id]);
    await conn.execute(`UPDATE users SET balance = ?, creditLimit = ? WHERE id = ?`, [
      newTargetBal,
      newTargetCredit,
      target.id,
    ]);

    let runningBal = targetBal;
    for (const part of parts) {
      const before = runningBal;
      runningBal = round2(isDepositMove ? runningBal + part.amount : runningBal - part.amount);
      const txId = `id_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const note = remark || `${txType} by ${admin.username}`;
      await conn.execute(
        `INSERT INTO transactions
          (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          txId,
          String(target.id),
          target.username,
          fromUser,
          toUser,
          txType,
          part.amount,
          before,
          runningBal,
          note,
          JSON.stringify({
            _id: txId,
            username: target.username,
            type: txType,
            amount: part.amount,
            requestAmount: amount,
            requestLedger: ledger,
            ledger: part.ledger,
            remarks: note,
            balanceAfter: runningBal,
            creditAfter: newTargetCredit,
            status: 'approved',
            processedBy: admin.username,
          }),
        ]
      );
    }

    await conn.commit();
    return {
      success: true,
      msg: `${txType === 'deposit' ? 'Deposit' : 'Withdraw'} successful`,
      status: 200,
      data: {
        bal: newAdminBal,
        targetBal: newTargetBal,
        crebal: lockedAdminCredit,
        targetCrebal: newTargetCredit,
      },
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function masterPasswordOk(db, actor, supplied) {
  return transactionPasswordMatches(db, actor, supplied);
}

async function handleCreditTransfer(req, reqPayload = {}, type) {
  // Same mechanics as Deposit (cg) / Withdraw (wg): parent ↔ downline chip balance.
  const chipType = type === 'add' || type === 'deposit' || type === 'cg' ? 'deposit' : 'withdraw';
  return handleChipTransfer(req, reqPayload, chipType);
}

// Chip transfers are recorded by handleChipTransfer; older rows came from the
// user panel's own deposit requests and carry no counterparty columns.
function processedBy(raw) {
  if (!raw) return '';
  try {
    return String(JSON.parse(raw).processedBy || '');
  } catch (_) {
    return '';
  }
}

async function handleAccountHistory(req, reqPayload = {}) {
  const actor = await loadSessionUser(req, reqPayload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401, data: { t1: [] } };
  }

  const db = await getPool();
  const target = await getUserByGuid(db, reqPayload.guid);
  if (!target || !(await canManageTarget(actor, target))) {
    return { success: false, msg: 'User not found', status: 404, data: { t1: [] } };
  }

  const [rows] = await db.execute(
    `SELECT fromUser, toUser, type, amount, remarks, data, createdAt
     FROM transactions
     WHERE username = ? AND type IN ('deposit', 'withdraw', 'withdrawal')
     ORDER BY createdAt DESC, id DESC
     LIMIT 200`,
    [target.username]
  );

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: rows.map((row) => {
        const credited = row.type === 'deposit';
        const counterparty =
          (credited ? row.fromUser : row.toUser) || processedBy(row.data) || target.upline || '';
        return {
          sauname: counterparty,
          uname: target.username,
          tfrom: row.fromUser || counterparty,
          // Withdrawals show negative so the direction reads at a glance.
          amt: round2(credited ? row.amount : -Number(row.amount || 0)),
          rmk: row.remarks || '',
          edt: panelDate(row.createdAt),
        };
      }),
    },
  };
}

async function handleCreditHistory(req, reqPayload = {}) {
  const actor = await loadSessionUser(req, reqPayload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, msg: 'Please login again', status: 401, data: { t1: [] } };
  }

  const db = await getPool();
  const target = await getUserByGuid(db, reqPayload.guid);
  if (!target || !(await canManageTarget(actor, target))) {
    return { success: false, msg: 'User not found', status: 404, data: { t1: [] } };
  }

  const [rows] = await db.execute(
    `SELECT fromUser, toUser, type, amount, remarks, createdAt
     FROM transactions
     WHERE username = ? AND type IN ('credit_deposit', 'credit_withdraw')
     ORDER BY createdAt DESC, id DESC
     LIMIT 200`,
    [target.username]
  );

  return {
    success: true,
    msg: 'Success',
    status: 200,
    data: {
      t1: rows.map((row) => {
        const added = row.type === 'credit_deposit';
        return {
          // Credit taken back shows as a negative amount so direction is obvious.
          sauname: added ? row.fromUser : row.toUser,
          uname: target.username,
          tfrom: row.fromUser,
          amt: round2(added ? row.amount : -Number(row.amount || 0)),
          rmk: row.remarks || '',
          edt: panelDate(row.createdAt),
        };
      }),
    },
  };
}

function mapBankRow(row) {
  const role = normalizeRole(row.role || 'user');
  const balance = Number(row.balance || 0);
  const exposure = Number(row.exposure || 0);
  const pl = Number(row.profit_loss != null ? row.profit_loss : row.pl || 0);
  return {
    guid: String(row.id),
    uname: row.username,
    fname: row.name || row.username,
    crebal: Number(row.creditLimit || 0),
    subgen: round2(balance),
    pl: round2(pl),
    expo: round2(exposure),
    bal: round2(balance - exposure),
    utype: ROLE_UTYPE[role] || row.role || 'User',
    amount: '',
  };
}

async function loadBankUsers(db, actor, payload = {}, { pdf = false } = {}) {
  const page = Math.max(1, Number(payload.pno || 1));
  const perPage = Math.max(1, Math.min(1000, Number(payload.row || 25)));
  const search = String(payload.uname || '').trim();
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: false });

  const where = [];
  const params = [];
  if (allowed) {
    if (!allowed.length) {
      return { rows: [], total: 0 };
    }
    const listed = inSql(allowed);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  } else {
    where.push('username != ?');
    params.push(actor.username);
  }
  if (search) {
    where.push('(username LIKE ? OR name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [countRows] = await db.execute(`SELECT COUNT(*) AS total FROM users ${whereSql}`, params);
  const total = Number(countRows[0]?.total || 0);
  const limit = pdf ? Math.min(Math.max(total, 1), 5000) : perPage;
  const offset = pdf ? 0 : (page - 1) * perPage;

  let rows;
  try {
    const [found] = await db.execute(
      `SELECT id, username, name, role, status, balance, exposure, creditLimit, profit_loss
       FROM users ${whereSql}
       ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    rows = found;
  } catch (_) {
    const [found] = await db.execute(
      `SELECT id, username, name, role, status, balance, exposure, creditLimit
       FROM users ${whereSql}
       ORDER BY FIELD(role,'admin','superadmin','subadmin','supermaster','master','agent','user'), username
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    rows = found;
  }
  return { rows, total };
}

async function handleBankUserList(req, payload = {}, { pdf = false } = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return {
      success: false,
      status: 401,
      msg: 'Please login again',
      data: pdf ? [] : { t1: [], t2: { trow: 0 } },
    };
  }

  const db = await getPool();
  const { rows, total } = await loadBankUsers(db, actor, payload, { pdf });
  const mapped = rows.map(mapBankRow);
  if (pdf) {
    return { success: true, status: 200, msg: 'Success', data: mapped };
  }
  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: { t1: mapped, t2: { trow: total } },
  };
}

async function handleBankDepoWithdraw(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again' };
  }

  const db = await getPool();
  if (!(await masterPasswordOk(db, actor, payload.mpass || payload.mpassword))) {
    return {
      success: false,
      status: 400,
      msg: transactionPasswordError(payload.mpass || payload.mpassword),
    };
  }

  const state = String(payload.state || '').toLowerCase();
  const type = state.startsWith('dep') ? 'deposit' : 'withdraw';
  return handleChipTransfer(req, {
    ...payload,
    amount: payload.amt != null ? payload.amt : payload.amount,
    guid: payload.guid,
    remark: payload.remark || `Bank ${type}`,
  }, type, { ledger: 'pts' });
}

module.exports = {
  handleDipoWidrawData,
  handleCreditData,
  handleChipTransfer,
  handleSystemCredit,
  handleCreditTransfer,
  handleCreditHistory,
  handleAccountHistory,
  handleBankUserList,
  handleBankDepoWithdraw,
};
