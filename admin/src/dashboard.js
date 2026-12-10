const { getPool } = require('./db');
const { getDownlineUsernames, inSql } = require('./security');
const { transferLedger, ledgerTotals, ledgerStart, openingBalances } = require('./ledger');

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function numOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** First finite numeric field from `obj`, else `fallback`. */
function pickFirst(obj, keys, fallback = 0) {
  const source = obj && typeof obj === 'object' ? obj : {};
  for (let i = 0; i < keys.length; i += 1) {
    const n = numOrNull(source[keys[i]]);
    if (n != null) return n;
  }
  const fb = numOrNull(fallback);
  return fb == null ? 0 : fb;
}

/**
 * Map API/mock/user payloads onto dashboard point cards.
 * Each card uses the first available alias; Vue still receives crebal/allbal/ubal/dbal/bal/exp.
 */
function normalizeDashboardPoints(payload = {}, user = {}) {
  const balance = pickFirst(
    payload,
    ['balance', 'availBalance', 'availableBalance', 'bal'],
    user.balance
  );
  const exposure = pickFirst(
    payload,
    ['exposure', 'ex', 'currentExposure', 'exp', 'expo'],
    user.exposure != null ? user.exposure : 0
  );
  const creditPts = pickFirst(
    payload,
    ['creditPts', 'credit_pts', 'credit', 'creditReference', 'crebal', 'creditLimit', 'creditAmount'],
    user.creditLimit != null ? user.creditLimit : user.creditAmount
  );
  const allPts = pickFirst(payload, ['allPts', 'all_pts', 'all', 'allbal'], balance);
  const settlementPts = pickFirst(
    payload,
    ['settlementPts', 'settlement_pts', 'settlement'],
    allPts - creditPts
  );
  const upperPts = pickFirst(
    payload,
    ['upperPts', 'upper_pts', 'uplinePts', 'upline', 'ubal'],
    0
  );
  const downPts = pickFirst(
    payload,
    ['downPts', 'down_pts', 'downlinePts', 'downline', 'dbal'],
    0
  );

  return {
    balance: round2(balance),
    exposure: round2(exposure),
    creditPts: round2(creditPts),
    allPts: round2(allPts),
    settlementPts: round2(settlementPts),
    upperPts: round2(upperPts),
    downPts: round2(downPts),
    // Vue home / header bindings
    crebal: round2(creditPts),
    allbal: round2(allPts),
    ubal: round2(upperPts),
    dbal: round2(downPts),
    bal: round2(balance),
    exp: round2(exposure),
  };
}

function classifyBet(bet, casinoNames) {
  const match = String(bet.matchName || '').toLowerCase();
  const market = String(bet.marketName || '').toLowerCase();
  const blob = `${match} ${market}`;
  if (casinoNames.has(match) || casinoNames.has(market)) return 'casino';
  if (/third|tembo|premium|ezugi|evolution|qtech|tvbet/.test(blob)) return 'third';
  if (
    /teen|dragon|tiger|baccarat|lucky|andar|bahar|worli|casino|poker|bollywood|card32|aaa\b|goal\s?\d|race\s?\d/.test(
      blob
    )
  ) {
    return 'casino';
  }
  return 'sports';
}

async function loadCasinoNames(db) {
  const names = new Set();
  try {
    const [rows] = await db.execute('SELECT name, code FROM local_casino_games');
    rows.forEach((row) => {
      if (row.name) names.add(String(row.name).toLowerCase());
      if (row.code) names.add(String(row.code).toLowerCase());
    });
  } catch (_) {}
  return names;
}

async function scopedUserFilter(db, actor) {
  const names = actor ? await getDownlineUsernames(db, actor, { includeSelf: true }) : null;
  if (names === null) return { sql: '', params: [], names: null };
  const { sql, params } = inSql(names);
  return {
    sql: names.length ? `username IN (${sql})` : '1=0',
    params: names.length ? params : [],
    names,
  };
}

// Demo logins are handed chips without a ledger entry, so they stay out of the book.
function isDemoAccount(row) {
  const name = String(row.username || '').toLowerCase();
  return Number(row.isDemo) === 1
    || name === 'demo'
    || name === 'demouser'
    || name.startsWith('demoip_')
    || String(row.id || '').startsWith('demoip_')
    || /^demo[0-9a-f]{8}$/.test(name);
}

async function bookMembers(db, actor) {
  const scope = await getDownlineUsernames(db, actor, { includeSelf: true });
  let rows;
  if (scope === null) {
    [rows] = await db.execute('SELECT id, username, isDemo FROM users');
  } else if (!scope.length) {
    return [];
  } else {
    const listed = inSql(scope);
    [rows] = await db.execute(`SELECT id, username, isDemo FROM users WHERE username IN (${listed.sql})`, listed.params);
  }
  return rows.filter((row) => !isDemoAccount(row)).map((row) => String(row.username));
}

async function openExposure(db, names) {
  if (!names.length) return 0;
  const listed = inSql(names);
  const [rows] = await db.execute(
    `SELECT COALESCE(SUM(COALESCE(NULLIF(potentialLoss, 0), stake)), 0) AS total
     FROM bets WHERE status = 'open' AND username IN (${listed.sql})`,
    listed.params
  );
  return round2(rows[0] && rows[0].total);
}

/**
 * Chips that entered this account's tree from outside it (an upline, Super Admin
 * system credits, the gateway), less what went back out, split by ledger.
 * Transfers between two accounts inside the tree move chips without changing the total.
 */
async function receivedFromOutside(db, names, start) {
  const totals = { credit: 0, pts: 0 };
  if (!names.length) return totals;
  const members = new Set(names.map((name) => name.toLowerCase()));
  const listed = inSql(names);
  const [rows] = await db.execute(
    `SELECT type, fromUser, toUser, amount, data FROM transactions
     WHERE type IN ('deposit', 'withdraw', 'withdrawal') AND username IN (${listed.sql})
       ${start ? 'AND createdAt > ?' : ''}`,
    start ? [...listed.params, start] : listed.params
  );
  if (start) {
    (await openingBalances(db, names)).forEach((balance) => {
      totals.credit += balance;
    });
  }
  rows.forEach((row) => {
    const inbound = row.type === 'deposit';
    const counterparty = String((inbound ? row.fromUser : row.toUser) || '').toLowerCase();
    if (counterparty && members.has(counterparty)) return;
    totals[transferLedger(row)] += inbound ? Number(row.amount || 0) : -Number(row.amount || 0);
  });
  return { credit: round2(totals.credit), pts: round2(totals.pts) };
}

// Net result of every settled player bet: wins add, losses subtract.
async function settledPnl(db, names, start) {
  if (!names.length) return 0;
  const listed = inSql(names);
  const params = start ? [...listed.params, start] : listed.params;
  const [betRows] = await db.execute(
    `SELECT COALESCE(SUM(pnl), 0) AS total FROM bets
     WHERE status IN ('won', 'lost') AND username IN (${listed.sql})
       ${start ? 'AND updatedAt > ?' : ''}`,
    params
  );
  // The Oxentech wallet moves balance per round without writing bet rows.
  const [walletRows] = await db.execute(
    `SELECT type, COALESCE(SUM(amount), 0) AS total FROM transactions
     WHERE type IN ('bet', 'win', 'refund')
       AND CASE WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.wallet')) END = 'oxentech'
       AND username IN (${listed.sql})
       ${start ? 'AND createdAt > ?' : ''}
     GROUP BY type`,
    params
  );
  let total = Number((betRows[0] && betRows[0].total) || 0);
  walletRows.forEach((row) => {
    total += row.type === 'bet' ? -Number(row.total || 0) : Number(row.total || 0);
  });
  return round2(total);
}

/**
 * Dashboard figures for the logged-in account, read from the ledgers in a single
 * snapshot:
 * - Credit: credit-ledger chips that entered the tree from above, plus the
 *   members' opening balances when the book was restarted
 * - All: Credit + pts that entered from above + player P/L (= chips held in the tree)
 * - Settlement: All - Credit
 * - Upper / Down: this account's own pts transfers with its upline / downline
 */
async function buildActorBook(pool, actor) {
  const conn = await pool.getConnection();
  try {
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const names = await bookMembers(conn, actor);
    const start = await ledgerStart(conn);
    const outside = await receivedFromOutside(conn, names, start);
    const pnl = await settledPnl(conn, names, start);
    const exposure = await openExposure(conn, names);
    const pts = await ledgerTotals(conn, actor.username, 'pts');
    await conn.commit();
    const all = round2(outside.credit + outside.pts + pnl);
    return {
      credit: outside.credit,
      all,
      settlement: round2(all - outside.credit),
      exposure,
      upper: round2(pts.upper),
      down: round2(pts.down),
    };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    throw err;
  } finally {
    conn.release();
  }
}

async function actorExposure(db, actor) {
  return openExposure(db, await bookMembers(db, actor));
}

async function loadActorRow(db, actor) {
  if (!actor || !actor.id) return actor || {};
  const [rows] = await db.execute(
    `SELECT id, username, role, balance, exposure, creditLimit, upline, createdBy
     FROM users WHERE id = ? LIMIT 1`,
    [String(actor.id)]
  );
  return rows[0] || actor;
}

/** Build the source payload for the logged-in account. */
async function buildActorPointsPayload(db, actor) {
  const user = await loadActorRow(db, actor);
  return {
    user,
    payload: {
      balance: user.balance,
      availBalance: Number(user.balance || 0) - Number(user.exposure || 0),
      availableBalance: Number(user.balance || 0) - Number(user.exposure || 0),
      exposure: user.exposure,
      currentExposure: user.exposure,
      creditPts: user.creditLimit,
      credit: user.creditLimit,
      creditReference: user.creditLimit,
      creditLimit: user.creditLimit,
      allPts: user.balance,
      all: user.balance,
    },
  };
}

async function handleHeaderBalance(actor) {
  if (!actor) return { status: 401, success: false, msg: 'Please login again', data: { login: false } };

  const db = await getPool();
  const user = await loadActorRow(db, actor);
  const exposure = await actorExposure(db, actor);

  return {
    status: 200,
    success: true,
    msg: 'success',
    data: {
      bal: round2(user.balance).toFixed(2),
      bcode: '',
      exp: exposure.toFixed(2),
    },
  };
}

async function handleDashboard(actor) {
  if (!actor) {
    return { status: 401, success: false, msg: 'Please login again', data: [] };
  }

  const db = await getPool();
  const { user, payload } = await buildActorPointsPayload(db, actor);
  const book = await buildActorBook(db, actor);
  const points = normalizeDashboardPoints({
    ...payload,
    exposure: book.exposure,
    creditPts: book.credit,
    allPts: book.all,
    settlementPts: book.settlement,
    upperPts: book.upper,
    downPts: book.down,
  }, user);

  const scope = await scopedUserFilter(db, actor);
  const casinoNames = await loadCasinoNames(db);
  const [bets] = await db.execute(
    `SELECT matchName, marketName, status, stake, pnl
     FROM bets
     WHERE LOWER(COALESCE(status,'')) IN ('won','lost','voided')${scope.sql ? ` AND ${scope.sql}` : ''}`,
    scope.params
  );

  let sbal = 0;
  let cbal = 0;
  let tpbal = 0;
  bets.forEach((bet) => {
    const house = -Number(bet.pnl || 0);
    const kind = classifyBet(bet, casinoNames);
    if (kind === 'third') tpbal += house;
    else if (kind === 'casino') cbal += house;
    else sbal += house;
  });

  return {
    status: 200,
    success: true,
    msg: 'success',
    data: [
      {
        sbal: round2(sbal),
        cbal: round2(cbal),
        tpbal: round2(tpbal),
        crebal: points.crebal,
        allbal: points.allbal,
        ubal: points.ubal,
        dbal: points.dbal,
        // aliases for any consumer using the long names
        creditPts: points.creditPts,
        allPts: points.allPts,
        settlementPts: points.settlementPts,
        upperPts: points.upperPts,
        downPts: points.downPts,
        balance: points.balance,
        exposure: points.exposure,
      },
    ],
  };
}

module.exports = {
  handleDashboard,
  handleHeaderBalance,
  classifyBet,
  loadCasinoNames,
  normalizeDashboardPoints,
};
