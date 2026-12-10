/**
 * Local admin report handlers that power on-screen tables and Excel/PDF export.
 * Shapes match what the admin Vue bundle expects from each report/* API.
 */

const { getPool } = require('./db');
const { loadSessionUser, isStaffActor, getDownlineUsernames, inSql } = require('./security');
const { panelDate } = require('./users');
const { normalizeRole, authMethodLabel } = require('../../lib/roles');
const { classifyBet, loadCasinoNames } = require('./dashboard');
const { transferLedger, transferView, loadAccountTransfers } = require('./ledger');
const { resolveSportGameDetail } = require('../../lib/casino-live');

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const MAX_ROWS = 5000;

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function toSqlLocal(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function istBoundary(text, endOfDay) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(text || '').trim());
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

function dateRange(payload, days = 7) {
  const to = istBoundary(payload.tdt, true) || new Date();
  const from =
    istBoundary(payload.fdt, false) ||
    new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: toSqlLocal(from), to: toSqlLocal(to) };
}

function parseJson(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw) || {};
  } catch (_) {
    return {};
  }
}

function isCasinoBet(row, casinoNames) {
  return classifyBet(row, casinoNames) === 'casino' || classifyBet(row, casinoNames) === 'third';
}

async function resolveTargetUsernames(db, actor, payload = {}) {
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: true });
  const uid = String(payload.uid || payload.guid || '').trim();
  if (uid) {
    const [rows] = await db.execute('SELECT username FROM users WHERE id = ? LIMIT 1', [uid]);
    const username = rows[0] && rows[0].username;
    if (!username) return [];
    if (allowed && !allowed.includes(username)) return [];
    return [username];
  }
  if (allowed) return allowed;
  return null; // unrestricted (admin/owner)
}

function bookSection(market, key, name) {
  const id = String(key || name || 'selection');
  if (!market.section.has(id)) {
    market.section.set(id, {
      sname: name || 'Selection',
      srno: market.section.size + 1,
      amt: 0,
    });
  }
  return market.section.get(id);
}

function betBookSides(row) {
  const stake = Math.abs(Number(row.stake || 0));
  const loss = Math.abs(Number(row.potentialLoss || 0)) || stake;
  const win = Math.abs(Number(row.potentialWin || 0));
  const lay = String(row.betType || '').toLowerCase() === 'lay';
  const profit = lay ? stake : (win > stake ? round2(win - stake) : 0);
  return {
    onHit: lay ? -loss : profit,
    onMiss: lay ? profit : -loss,
  };
}

function runnerMatchesBet(runner, row) {
  const selectionId = String(row.selectionId || '');
  const selectionName = String(row.selectionName || '');
  return (
    (selectionId && runner.key === selectionId) ||
    (selectionName && (runner.name === selectionName || runner.key === selectionName))
  );
}

function rememberRunner(market, key, name) {
  const id = String(key || name || '').trim();
  if (!id || market.runners.has(id)) return;
  market.runners.set(id, { key: id, name: name || id });
}

// Net downline result if that runner wins. Back profit sits on the selection
// and the stake is lost on the other runners in the same market; a lay is the reverse.
function fillMarketBook(market) {
  const runners = [...market.runners.values()];
  for (const row of market.bets) {
    const { onHit, onMiss } = betBookSides(row);
    const known = runners.some((runner) => runnerMatchesBet(runner, row));
    if (!known) {
      const section = bookSection(market, row.selectionId || row.selectionName, row.selectionName);
      section.amt = round2(section.amt + onHit);
      continue;
    }
    for (const runner of runners) {
      const section = bookSection(market, runner.key, runner.name);
      section.amt = round2(section.amt + (runnerMatchesBet(runner, row) ? onHit : onMiss));
    }
  }
}

// Demo logins share the bets table. Live books and My Bets stay on real players.
function excludeDemoBets(column = 'username') {
  return `(
    IFNULL((SELECT u.isDemo FROM users u WHERE u.username = ${column} LIMIT 1), 0) = 0
    AND LOWER(${column}) NOT IN ('demo', 'demouser')
    AND LOWER(${column}) NOT LIKE 'demoip\\_%'
    AND LOWER(${column}) NOT REGEXP '^demo[0-9a-f]{8}$'
  )`;
}

function marketAnalysisBucket(row, info) {
  const name = `${row.matchName || ''} ${row.marketName || ''} ${info.gType || ''} ${info.gameType || ''} ${info.cType || ''}`.toLowerCase();
  if (/player\s*battle|playerbattle|pbattle/.test(name)) return 't2';
  if (/diam\s*11|diamond\s*11|diam11/.test(name)) return 't3';
  return 't1';
}

// Cricket, football, tennis. Older bets were saved without a sport id.
const SPORT_ETIDS = [4, 1, 2];
const LIVE_CHECK_MS = 5000;

// Bets carry no match start time, so the sports feed decides what is still
// live or upcoming: a finished event comes back with no detail row. A slow
// feed keeps the event rather than hiding a live book.
async function liveSportEvent(eid, etid) {
  if (!/^\d+$/.test(String(eid))) return null;
  for (const id of etid ? [etid] : SPORT_ETIDS) {
    let timer;
    const res = await Promise.race([
      resolveSportGameDetail({ gmid: eid, etid: id }).catch(() => null),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), LIVE_CHECK_MS);
      }),
    ]);
    clearTimeout(timer);
    if (res === 'timeout') return { etid: id };
    const row = res && Array.isArray(res.data) ? res.data[0] : null;
    if (row) return { etid: Number(row.etid) || id, stime: row.stime };
  }
  return null;
}

// Same cards as the reference Market Analysis page: open books grouped by
// event, then market, then runner. Player Battle and Diam 11 are separate.
// Only sports events that are still live or upcoming are listed.
async function handleMarketAnalysis(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [] } };
  }

  const db = await getPool();
  const names = await resolveTargetUsernames(db, actor, payload);
  if (Array.isArray(names) && !names.length) {
    return { status: 200, success: true, msg: 'Success', data: { t1: [] } };
  }

  const casinoNames = await loadCasinoNames(db);
  const where = [
    `LOWER(COALESCE(status,'')) IN ('open','unmatched','pending')`,
    excludeDemoBets('bets.username'),
  ];
  const params = [];
  if (names) {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
            betType, stake, potentialWin, potentialLoss, data, createdAt
     FROM bets
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt DESC
     LIMIT ${MAX_ROWS}`,
    params
  );

  const groups = { t1: new Map(), t2: new Map(), t3: new Map() };
  for (const row of rows) {
    if (isCasinoBet(row, casinoNames)) continue;
    const info = parseJson(row.data);
    const bucket = marketAnalysisBucket(row, info);
    const eid = String(row.eventId || row.matchId || row.matchName || 'event');
    if (!groups[bucket].has(eid)) {
      const etidRaw = info.etid != null && info.etid !== '' ? info.etid : info.sportId;
      const etidNum = Number(etidRaw);
      const knownEtid = Number.isFinite(etidNum) && etidNum > 0 && String(etidRaw) !== '' ? etidNum : 0;
      groups[bucket].set(eid, {
        ename: row.matchName || 'Event',
        etid: knownEtid || 4,
        knownEtid,
        eid,
        gstime: panelDate(info.stime || info.eventTime) || panelDate(row.createdAt),
        iscc: 0,
        shlight: /virtual/.test(String(row.matchName || info.gType || '')) ? 1 : 0,
        market: new Map(),
      });
    }
    const event = groups[bucket].get(eid);
    const marketKey = String(row.marketId || row.marketName || 'market');
    if (!event.market.has(marketKey)) {
      event.market.set(marketKey, {
        mname: row.marketName || 'Market',
        section: new Map(),
        runners: new Map(),
        bets: [],
      });
    }
    const market = event.market.get(marketKey);
    market.bets.push(row);
    rememberRunner(market, row.selectionId || row.selectionName, row.selectionName);
    if (Array.isArray(info.market)) {
      for (const runner of info.market) {
        if (runner && (runner.sid || runner.nat)) {
          rememberRunner(market, runner.sid || runner.nat, runner.nat || runner.sid);
        }
      }
    }
  }

  const checks = [];
  for (const bucket of Object.values(groups)) {
    for (const [eid, event] of bucket) {
      checks.push(liveSportEvent(eid, event.knownEtid).then((live) => {
        if (!live) {
          bucket.delete(eid);
          return;
        }
        event.etid = live.etid;
        if (live.stime) event.gstime = String(live.stime);
      }));
    }
  }
  await Promise.all(checks);

  for (const bucket of Object.values(groups)) {
    for (const event of bucket.values()) {
      for (const market of event.market.values()) fillMarketBook(market);
    }
  }

  function pack(map, flat) {
    return [...map.values()].map((event) => ({
      ename: event.ename,
      etid: event.etid,
      eid: event.eid,
      gstime: event.gstime,
      iscc: event.iscc,
      shlight: event.shlight,
      market: [...event.market.values()].map((market) => {
        if (flat) {
          const amt = [...market.section.values()].reduce((sum, section) => sum + Number(section.amt || 0), 0);
          return { mname: market.mname, amt: round2(amt) };
        }
        return {
          mname: market.mname,
          section: [...market.section.values()],
        };
      }),
    }));
  }

  const t2 = pack(groups.t2, true);
  const t3 = pack(groups.t3, true);
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: {
      t1: pack(groups.t1, false),
      t2: t2.length ? t2 : null,
      t3: t3.length ? t3 : null,
    },
  };
}

async function handleReportCurrentBets(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [] } };
  }

  const db = await getPool();
  const names = await resolveTargetUsernames(db, actor, payload);
  if (Array.isArray(names) && !names.length) {
    return { success: true, status: 200, msg: 'Success', data: { t1: [] } };
  }

  const casinoNames = await loadCasinoNames(db);
  const gtype = Number(payload.gtype || 1); // 1 sports, 2 casino
  const where = [`LOWER(COALESCE(status,'')) IN ('open','unmatched','pending')`];
  const params = [];
  if (names) {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT id, username, eventId, matchId, matchName, marketName, marketId,
            selectionName, selectionId, betType, odds, stake, status, pnl, data, createdAt
     FROM bets
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt DESC
     LIMIT ${MAX_ROWS}`,
    params
  );

  const t1 = rows
    .filter((row) => {
      const casino = isCasinoBet(row, casinoNames);
      return gtype === 2 ? casino : !casino;
    })
    .map((row) => {
      const info = parseJson(row.data);
      return {
        etype: isCasinoBet(row, casinoNames) ? 'Casino' : String(row.matchName || info.sport || 'Sports'),
        ename: row.matchName || '',
        uname: row.username,
        mname: row.marketName || '',
        sname: row.selectionName || '',
        urate: Number(row.odds || 0),
        amt: round2(row.stake),
        pdt: panelDate(row.createdAt),
        ip: info.ip || '',
        bdetail: info.userAgent || info.browser || '',
        btype: String(row.betType || 'back').toLowerCase(),
        gmid: row.eventId || row.matchId || '',
        mid: row.marketId || '',
        bt: String(row.betType || '').toLowerCase().includes('lay') ? 'lay' : 'back',
      };
    });

  return { success: true, status: 200, msg: 'Success', data: { t1 } };
}

function signedTxAmount(row) {
  const type = String(row.type || '').toLowerCase();
  const amount = Number(row.amount || 0);
  if (type === 'deposit' || type === 'credit_deposit' || type === 'win' || type === 'won') {
    return round2(amount);
  }
  if (
    type === 'withdraw' ||
    type === 'withdrawal' ||
    type === 'credit_withdraw' ||
    type === 'loss' ||
    type === 'lost' ||
    type === 'bet'
  ) {
    return round2(-Math.abs(amount));
  }
  // Prefer balance delta when present.
  if (row.balanceAfter != null && row.balanceBefore != null) {
    return round2(Number(row.balanceAfter) - Number(row.balanceBefore));
  }
  return round2(amount);
}

function txGtype(row) {
  const type = String(row.type || '').toLowerCase();
  const rem = String(row.remarks || '').toLowerCase();
  if (/casino|teen|roulette|dragon|lucky|andar|worli|slot/i.test(rem + type)) return 'casino';
  if (/sport|cricket|football|tennis|soccer|match|fancy/i.test(rem + type)) return 'sport';
  if (type.includes('credit')) return 'a';
  if (type.includes('deposit') || type.includes('withdraw')) return 'a';
  return '';
}

// Account Statement "Credit - / pts -" filters: one account's transfers in one ledger.
const LEDGER_STATEMENTS = {
  allcredit: { ledger: 'credit' },
  creditupper: { ledger: 'credit', side: 'upper' },
  creditdown: { ledger: 'credit', side: 'down' },
  allbalance: { ledger: 'pts' },
  balanceupper: { ledger: 'pts', side: 'upper' },
  balancedown: { ledger: 'pts', side: 'down' },
};

async function ledgerStatement(db, actor, payload, { ledger, side }) {
  const empty = { success: true, status: 200, msg: 'Success', data: { t1: { ope: 0 }, t2: [] } };
  const names = await resolveTargetUsernames(db, actor, payload);
  const uid = String(payload.uid || payload.guid || '').trim();
  const account = uid ? names && names[0] : actor.username;
  if (!account) return empty;

  const { from, to } = dateRange(payload);
  let opening = 0;
  const t2 = [];
  (await loadAccountTransfers(db, account)).forEach((row) => {
    if (transferLedger(row) !== ledger) return;
    const view = transferView(row, account);
    if (!view || (side && view.side !== side)) return;
    const at = toSqlLocal(new Date(row.createdAt));
    if (at < from) {
      opening += view.amount;
      return;
    }
    if (at > to) return;
    t2.push({
      amt: round2(view.amount),
      edt: panelDate(row.createdAt),
      gmid: 0,
      gtype: 'a',
      mid: 0,
      rem: row.remarks || String(row.type || ''),
      dserver: 'a',
      rpopup: 0,
      uname: account,
      eby: view.other,
    });
  });
  return { ...empty, data: { t1: { ope: round2(opening) }, t2 } };
}

async function handleReportAccountStatement(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return {
      success: false,
      status: 401,
      msg: 'Please login again',
      data: { t1: { ope: 0 }, t2: [] },
    };
  }

  const db = await getPool();
  const ledgerFilter = LEDGER_STATEMENTS[String(payload.sta || '').toLowerCase()];
  if (ledgerFilter && Number(payload.type || 1) === 1) {
    return ledgerStatement(db, actor, payload, ledgerFilter);
  }
  const names = await resolveTargetUsernames(db, actor, payload);
  if (Array.isArray(names) && !names.length) {
    return { success: true, status: 200, msg: 'Success', data: { t1: { ope: 0 }, t2: [] } };
  }

  const { from, to } = dateRange(payload);
  const where = ['createdAt >= ?', 'createdAt <= ?'];
  const params = [from, to];
  if (names) {
    if (names.length === 1) {
      where.push('username = ?');
      params.push(names[0]);
    } else {
      const listed = inSql(names);
      where.push(`username IN (${listed.sql})`);
      params.push(...listed.params);
    }
  }

  const [rows] = await db.execute(
    `SELECT username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt
     FROM transactions
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt ASC, id ASC
     LIMIT ${MAX_ROWS}`,
    params
  );

  const opening = rows.length ? Number(rows[0].balanceBefore || 0) : 0;
  const t2 = rows.map((row) => {
    const info = parseJson(row.data);
    const amt = signedTxAmount(row);
    return {
      amt,
      edt: panelDate(row.createdAt),
      gmid: info.matchId || info.eventId || info.gmid || 0,
      gtype: txGtype(row),
      mid: info.marketId || info.mid || 0,
      rem: row.remarks || String(row.type || ''),
      dserver: typeIsChip(row.type) ? 'a' : '',
      rpopup: info.betId ? 1 : 0,
      uname: row.username || '',
      eby: row.fromUser || row.toUser || info.processedBy || '',
    };
  });

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: { t1: { ope: round2(opening) }, t2 },
  };
}

function typeIsChip(type) {
  return /deposit|withdraw|credit/i.test(String(type || ''));
}

async function aggregateUserPl(db, actor, payload = {}) {
  const names = await resolveTargetUsernames(db, actor, payload);
  if (Array.isArray(names) && !names.length) return [];

  const { from, to } = dateRange(payload, 30);
  const casinoNames = await loadCasinoNames(db);
  const where = [
    `LOWER(COALESCE(status,'')) IN ('won','lost','voided','void')`,
    'createdAt >= ?',
    'createdAt <= ?',
  ];
  const params = [from, to];
  if (names) {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT username, matchName, marketName, pnl, data, createdAt
     FROM bets
     WHERE ${where.join(' AND ')}
     LIMIT ${MAX_ROWS}`,
    params
  );

  const byUser = new Map();
  rows.forEach((row) => {
    const uname = row.username;
    if (!byUser.has(uname)) {
      byUser.set(uname, {
        uname,
        casino: 0,
        sports: 0,
        thirdparty: 0,
        sportbook: 0,
        pl: 0,
      });
    }
    const bucket = byUser.get(uname);
    const amount = Number(row.pnl || 0);
    const kind = classifyBet(row, casinoNames);
    if (kind === 'third') bucket.thirdparty += amount;
    else if (kind === 'casino') bucket.casino += amount;
    else bucket.sports += amount;
    bucket.pl += amount;
  });

  return Array.from(byUser.values()).map((row) => ({
    ...row,
    casino: round2(row.casino),
    sports: round2(row.sports),
    thirdparty: round2(row.thirdparty),
    sportbook: round2(row.sportbook),
    pl: round2(row.pl),
  }));
}

async function handleReportUserWinLoss(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: [] };
  }
  const db = await getPool();
  const data = await aggregateUserPl(db, actor, payload);
  return { success: true, status: 200, msg: 'Success', data };
}

async function handleReportProfitLoss(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [] } };
  }
  const db = await getPool();
  const data = await aggregateUserPl(db, actor, payload);
  return { success: true, status: 200, msg: 'Success', data: { t1: data } };
}

async function handleReportTotalProfitLoss(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return {
      success: false,
      status: 401,
      msg: 'Please login again',
      data: { sports: [], casino: [], thirdparty: [], sportbook: [] },
    };
  }

  const db = await getPool();
  const names = await resolveTargetUsernames(db, actor, payload);
  if (Array.isArray(names) && !names.length) {
    return {
      success: true,
      status: 200,
      msg: 'Success',
      data: { sports: [], casino: [], thirdparty: [], sportbook: [] },
    };
  }

  const { from, to } = dateRange(payload, 30);
  const casinoNames = await loadCasinoNames(db);
  const where = [
    `LOWER(COALESCE(status,'')) IN ('won','lost','voided','void')`,
    'createdAt >= ?',
    'createdAt <= ?',
  ];
  const params = [from, to];
  if (names) {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT username, matchName, marketName, pnl, stake, data, createdAt
     FROM bets
     WHERE ${where.join(' AND ')}
     LIMIT ${MAX_ROWS}`,
    params
  );

  const sports = [];
  const casino = [];
  const thirdparty = [];
  const sportbook = [];

  rows.forEach((row) => {
    const item = {
      uname: row.username,
      ename: row.matchName || '',
      mname: row.marketName || '',
      amt: round2(row.stake),
      pl: round2(row.pnl),
      edt: panelDate(row.createdAt),
    };
    const kind = classifyBet(row, casinoNames);
    if (kind === 'third') thirdparty.push(item);
    else if (kind === 'casino') casino.push(item);
    else sports.push(item);
  });

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: { sports, casino, thirdparty, sportbook },
  };
}

async function handleReportUserRegister(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: { t1: [] } };
  }

  const db = await getPool();
  const { from, to } = dateRange(payload, 30);
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: false });
  const where = ['createdAt >= ?', 'createdAt <= ?'];
  const params = [from, to];
  if (allowed) {
    if (!allowed.length) {
      return { success: true, status: 200, msg: 'Success', data: { t1: [] } };
    }
    where.push(`(upline IN (${allowed.map(() => '?').join(',')}) OR createdBy IN (${allowed.map(() => '?').join(',')}) OR username IN (${allowed.map(() => '?').join(',')}))`);
    params.push(...allowed, ...allowed, ...allowed);
  }

  const [rows] = await db.execute(
    `SELECT username, name, role, phone, city, upline, createdBy, createdAt
     FROM users
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt DESC
     LIMIT ${MAX_ROWS}`,
    params
  );

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: {
      t1: rows.map((row) => ({
        Username: row.username,
        Name: row.name || row.username,
        Role: row.role || '',
        Mobile: row.phone || '',
        City: row.city || '',
        Upline: row.upline || row.createdBy || '',
        'Created At': panelDate(row.createdAt),
        uname: row.username,
        fname: row.name || row.username,
        mono: row.phone || '',
        cdt: panelDate(row.createdAt),
      })),
    },
  };
}

async function handleReportTurnover(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return {
      success: false,
      status: 401,
      msg: 'Please login again',
      data: { t1: [{ tamt: 0, ltamt: 0 }], t2: [{ tamt: 0, ltamt: 0 }] },
    };
  }

  const db = await getPool();
  const names = await resolveTargetUsernames(db, actor, payload);
  const { from, to } = dateRange(payload, 7);
  const casinoNames = await loadCasinoNames(db);

  const where = ['createdAt >= ?', 'createdAt <= ?'];
  const params = [from, to];
  if (Array.isArray(names)) {
    if (!names.length) {
      return {
        success: true,
        status: 200,
        msg: 'Success',
        data: { t1: [{ tamt: 0, ltamt: 0 }], t2: [{ tamt: 0, ltamt: 0 }] },
      };
    }
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  const [rows] = await db.execute(
    `SELECT matchName, marketName, stake, pnl, status, data
     FROM bets
     WHERE ${where.join(' AND ')}
     LIMIT ${MAX_ROWS}`,
    params
  );

  let sportAmt = 0;
  let sportPl = 0;
  let casinoAmt = 0;
  let casinoPl = 0;
  rows.forEach((row) => {
    const stake = Number(row.stake || 0);
    const pnl = Number(row.pnl || 0);
    if (isCasinoBet(row, casinoNames)) {
      casinoAmt += stake;
      casinoPl += pnl;
    } else {
      sportAmt += stake;
      sportPl += pnl;
    }
  });

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: {
      t1: [{ tamt: round2(sportAmt), ltamt: round2(sportPl) }],
      t2: [{ tamt: round2(casinoAmt), ltamt: round2(casinoPl) }],
    },
  };
}

async function handleReportBonus() {
  return { success: true, status: 200, msg: 'Success', data: [] };
}

async function handleFraudList() {
  return { success: true, status: 200, msg: 'Success', data: { t1: [] } };
}

async function handleReportUserAuthList(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) {
    return { success: false, status: 401, msg: 'Please login again', data: [] };
  }

  const db = await getPool();
  const allowed = await getDownlineUsernames(db, actor, { includeSelf: true });
  const where = [];
  const params = [];
  if (allowed) {
    if (!allowed.length) return { success: true, status: 200, msg: 'Success', data: [] };
    const listed = inSql(allowed);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }

  let rows;
  try {
    const [found] = await db.execute(
      `SELECT username, name, role, twofactorauth, status, createdAt
       FROM users
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY username
       LIMIT ${MAX_ROWS}`,
      params
    );
    rows = found;
  } catch (_) {
    const [found] = await db.execute(
      `SELECT username, name, role, status, createdAt
       FROM users
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY username
       LIMIT ${MAX_ROWS}`,
      params
    );
    rows = found.map((row) => ({ ...row, twofactorauth: 0 }));
  }

  return {
    success: true,
    status: 200,
    msg: 'Success',
    data: rows
      .filter((row) => normalizeRole(row.role) !== 'user')
      .map((row) => ({
        uname: row.username,
        fname: row.name || row.username,
        auth: authMethodLabel(row.twofactorauth),
        status: row.status || '',
        cdt: panelDate(row.createdAt),
      })),
  };
}

module.exports = {
  handleMarketAnalysis,
  handleReportCurrentBets,
  handleReportAccountStatement,
  handleReportUserWinLoss,
  handleReportProfitLoss,
  handleReportTotalProfitLoss,
  handleReportUserRegister,
  handleReportTurnover,
  handleReportBonus,
  handleFraudList,
  handleReportUserAuthList,
  excludeDemoBets,
};
