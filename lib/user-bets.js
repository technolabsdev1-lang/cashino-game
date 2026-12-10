const db = require('../db');
const { getPool } = require('./mysql');

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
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

function isCasinoName(...values) {
  return /teen|lucky|\bdragon(?![a-z])|\btiger(?![a-z])|baccarat|andar|bahar|worli|poker|card32|\bwar(?![a-z])|bollywood|\brace|lottery|casino|dt\d*|\bball(?![a-z])|roulette|\bgoal(?![a-z])|\bqueen(?![a-z])|joker|matka|sicbo|trio|poison|muflis|aaa|cmeter|lott|dum10|trap|paasa|kbc|mogambo|doli|instant|virtual|slot|cricketv|superover|notenum|patti|aviator|abj|\bab\d*|dtl|3card|btable|roullete|cmatch|holdem/i.test(
    values.filter(Boolean).join(' ')
  );
}

function formatPdt(value) {
  const date = !value ? new Date() : (value instanceof Date ? value : new Date(value));
  if (Number.isNaN(date.getTime())) return String(value || '');
  // Current bets and bet soda parse this exact string with moment-timezone:
  // moment.tz(value, "MM-DD-YYYY hh:mm:ss A", "Asia/Calcutta")
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const get = (type) => (parts.find((part) => part.type === type) || {}).value || '';
  const hour = get('hour').padStart(2, '0');
  const ampm = get('dayPeriod').toUpperCase();
  return `${get('month')}-${get('day')}-${get('year')} ${hour}:${get('minute')}:${get('second')} ${ampm}`;
}

function formatEdt(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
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

function parseDay(text, endOfDay) {
  const raw = String(text || '').trim();
  const mdY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (mdY) {
    const date = new Date(Number(mdY[3]), Number(mdY[1]) - 1, Number(mdY[2]));
    if (endOfDay) date.setHours(23, 59, 59, 999);
    else date.setHours(0, 0, 0, 0);
    return date;
  }
  const iso = new Date(raw);
  if (!Number.isNaN(iso.getTime())) return iso;
  const fallback = new Date();
  if (endOfDay) fallback.setHours(23, 59, 59, 999);
  else fallback.setHours(0, 0, 0, 0);
  return fallback;
}

function normalizeBet(row) {
  const info = parseJson(row.data);
  const matchName = String(row.matchName || row.eventName || row.gameName || info.gameType || '');
  const marketName = String(row.marketName || row.market || 'Market');
  const selectionName = String(row.selectionName || row.selection || row.runner || 'Selection');
  let gameType = String(info.gameType || row.gameType || row.sport || row.gameName || '').trim();
  if (!gameType || gameType.toLowerCase() === 'match') {
    if (isCasinoName(matchName, row.eventId, marketName)) {
      gameType = String(matchName || row.eventId || marketName || 'casino');
    } else {
      gameType = gameType || 'match';
    }
  }
  const marketRunners = Array.isArray(info.market)
    ? info.market
        .map((row) => ({
          nat: String(row.nat || row.selectionName || ''),
          sid: String(row.sid || row.sectionId || ''),
        }))
        .filter((row) => row.sid)
    : [];
  return {
    id: String(row.id),
    username: row.username,
    eventId: String(row.eventId || row.matchId || ''),
    matchId: String(row.matchId || row.eventId || ''),
    matchName: matchName || gameType,
    marketName,
    marketId: String(row.marketId || row.matchId || row.eventId || ''),
    selectionName,
    selectionId: String(row.selectionId || ''),
    betType: String(row.betType || row.type || 'back').toLowerCase().includes('lay') ? 'lay' : 'back',
    odds: Number(row.odds || 0),
    size: Number(info.size || 0),
    stake: Number(row.stake != null ? row.stake : row.amount || 0),
    potentialWin: Number(row.potentialWin || 0),
    potentialLoss: Number(row.potentialLoss || row.stake || row.amount || 0),
    status: String(row.status || 'open').toLowerCase(),
    pnl: Number(row.pnl || 0),
    createdAt: row.createdAt || row.created_at || new Date(),
    gameType,
    gType: String(info.gType || ''),
    casino: isCasinoName(gameType, matchName, marketName, row.eventId),
    market: marketRunners,
  };
}

function fancySize(bet) {
  const size = Number(bet && bet.size);
  return Number.isFinite(size) && size > 0 ? size : 100;
}

function toCurrentRow(bet) {
  const fancy = isSessionFancyBet(bet);
  return {
    amt: round2(bet.stake),
    btype: bet.betType,
    bv: bet.odds,
    ename: bet.matchName,
    etype: bet.casino ? 'Casino' : bet.gameType,
    gtype: fancy ? 'fancy' : bet.casino ? bet.gameType : 'match',
    mname: bet.marketName,
    nat: bet.selectionName,
    pdt: formatPdt(bet.createdAt),
    urate: bet.odds,
    bhav: fancy ? fancySize(bet) : bet.odds,
  };
}

function toSoda(bet) {
  const status = String(bet.status || 'open').toLowerCase();
  const settled = status === 'won' || status === 'lost';
  const pnl = settled ? round2(bet.pnl) : 0;
  const fancy = isSessionFancyBet(bet);
  return {
    pid: bet.id,
    mid: bet.marketId || bet.matchId || bet.eventId,
    sid: bet.selectionId,
    nat: bet.selectionName,
    urate: bet.odds,
    amt: round2(bet.stake),
    btype: bet.betType,
    gtype: fancy
      ? 'fancy'
      : bet.casino
        ? String(bet.gameType && bet.gameType !== 'match' ? bet.gameType : bet.matchName || 'casino')
        : 'match',
    mname: bet.marketName,
    ename: bet.matchName,
    bhav: fancy ? fancySize(bet) : bet.odds,
    match: status !== 'cancelled' && status !== 'void' && status !== 'deleted',
    result: settled ? status : '',
    winloss: settled ? pnl : 0,
    wl: settled ? pnl : 0,
    pdt: formatPdt(bet.createdAt),
    ip: '',
  };
}

function groupByMarket(bets) {
  const groups = new Map();
  bets.forEach((bet) => {
    const mid = String(bet.marketId || bet.matchId || bet.eventId || bet.id);
    if (!groups.has(mid)) {
      groups.set(mid, { mid, mname: bet.marketName, sdata: [] });
    }
    groups.get(mid).sdata.push(toSoda(bet));
  });
  return Array.from(groups.values());
}

function bookId(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (/^\d+$/.test(text)) {
    const num = Number(text);
    if (Number.isSafeInteger(num)) return num;
  }
  return text;
}

function extraRunnersForEvent(gmid) {
  const map = new Map();
  const id = String(gmid || '').trim();
  if (!id) return map;
  let markets = [];
  try {
    const { getCachedOdds } = require('./odds-cache');
    const cached = getCachedOdds('gamedata', id);
    if (Array.isArray(cached)) markets = cached;
  } catch (_) {
    markets = [];
  }
  markets.forEach((market) => {
    if (!market || (market.gtype !== 'match' && market.gtype !== 'match1')) return;
    const mid = bookId(market.mid);
    if (mid === '' || mid === 0) return;
    const sids = [];
    (market.section || []).forEach((row) => {
      const sid = bookId(row && row.sid);
      if (sid === '' || sid === 0) return;
      if (!sids.includes(sid)) sids.push(sid);
    });
    if (sids.length) map.set(String(mid), sids);
  });
  return map;
}

function sportBook(bets, extraRunners = new Map()) {
  const markets = new Map();
  const runnersByMarket = new Map();

  bets.forEach((bet) => {
    const mid = bookId(bet.marketId || bet.matchId || '');
    if (mid === '' || mid === 0) return;
    const midKey = String(mid);
    if (!markets.has(midKey)) markets.set(midKey, new Map());
    if (!runnersByMarket.has(midKey)) runnersByMarket.set(midKey, new Set());
    const runners = runnersByMarket.get(midKey);
    const sid = bookId(bet.selectionId || bet.selectionName || '');
    if (sid !== '' && sid !== 0) runners.add(sid);
    (extraRunners.get(midKey) || []).forEach((id) => runners.add(id));
    (Array.isArray(bet.market) ? bet.market : []).forEach((row) => {
      const other = bookId(row.sid || row.sectionId || '');
      if (other !== '' && other !== 0) runners.add(other);
    });
  });

  bets.forEach((bet) => {
    const mid = bookId(bet.marketId || bet.matchId || '');
    const sid = bookId(bet.selectionId || bet.selectionName || '');
    if (mid === '' || mid === 0 || sid === '' || sid === 0) return;
    const midKey = String(mid);
    const runners = markets.get(midKey);
    const allSids = runnersByMarket.get(midKey) || new Set([sid]);
    allSids.forEach((id) => {
      if (!runners.has(id)) runners.set(id, 0);
    });

    const stake = round2(bet.stake);
    const odds = Number(bet.odds || 0);
    const isLay = bet.betType === 'lay';
    if (isLay) {
      const liability = round2(bet.potentialLoss || Math.max(odds - 1, 0) * stake);
      runners.set(sid, round2(Number(runners.get(sid) || 0) - liability));
      allSids.forEach((id) => {
        if (id === sid) return;
        runners.set(id, round2(Number(runners.get(id) || 0) + stake));
      });
      return;
    }

    const profit = round2(Math.max(odds - 1, 0) * stake);
    runners.set(sid, round2(Number(runners.get(sid) || 0) + profit));
    allSids.forEach((id) => {
      if (id === sid) return;
      runners.set(id, round2(Number(runners.get(id) || 0) - stake));
    });
  });

  return Array.from(markets.entries()).map(([mid, runners]) => ({
    mid: bookId(mid),
    sdata: Array.from(runners.entries()).map(([sid, amt]) => ({ sid, amt })),
  }));
}

/** Flat sid→amount book for casino UI (v-casinobook / lock-top overlay).
 *  Amounts are negative for back stakes so the UI shows e.g. -100 in book-red. */
function casinoPositionBook(bets) {
  const bySid = new Map();
  bets.forEach((bet) => {
    const st = String(bet.status || '').toLowerCase();
    if (st !== 'open' && st !== 'unmatched') return;
    const sid = bet.selectionId != null && bet.selectionId !== ''
      ? bet.selectionId
      : null;
    if (sid == null || sid === '') return;
    const key = String(sid);
    const prev = Number(bySid.get(key) || 0);
    const stake = round2(Number(bet.stake || 0));
    const signed = bet.betType === 'lay' ? stake : -stake;
    bySid.set(key, round2(prev + signed));
  });
  return Array.from(bySid.entries()).map(([sid, amt]) => {
    const num = Number(sid);
    return { sid: Number.isFinite(num) && String(num) === String(sid) ? num : sid, amt };
  });
}

/** Fancybook shape used by v-casinofancybook: { sid, subid, amt }. */
function casinoFancyPositionBook(bets) {
  return casinoPositionBook(bets).map((row) => ({
    sid: row.sid,
    subid: 0,
    amt: row.amt,
  }));
}

function isSessionFancyBet(bet) {
  return /^(fancy|fancy1|fancy2|khado|meter)$/i.test(String(bet && bet.gType || ''))
    || /fancy|khado|meter/i.test(String(bet && bet.marketName || ''));
}

function fancyBhav(bet) {
  const size = Number(bet && bet.size);
  return Number.isFinite(size) && size > 0 ? size : 100;
}

/** P/L if the session finishes on this run. Lay wins below the line. */
function fancyOutcome(bet, runs) {
  const line = Number(bet.odds);
  const stake = round2(bet.stake);
  const variable = round2((stake * fancyBhav(bet)) / 100);
  const under = Number(runs) < line;
  if (bet.betType === 'lay') return under ? stake : round2(-variable);
  return under ? round2(-stake) : variable;
}

function fancyLadder(bets) {
  const lines = bets
    .map((bet) => Number(bet.odds))
    .filter((line) => Number.isFinite(line));
  if (!lines.length) return [];
  // One run below the lowest line through one run above the highest, every
  // step included. A repeated amount is still its own row.
  const start = Math.floor(Math.min(...lines)) - 1;
  const end = Math.floor(Math.max(...lines)) + 1;
  const rows = [];
  for (let run = start; run <= end; run += 1) {
    rows.push({
      run,
      amt: round2(bets.reduce((sum, bet) => sum + fancyOutcome(bet, run), 0)),
    });
  }
  return rows;
}

function fancyBook(bets) {
  const bySelection = new Map();
  bets.filter(isSessionFancyBet).forEach((bet) => {
    const mid = bookId(bet.marketId || bet.matchId || '');
    const sid = bookId(bet.selectionId || '');
    if (mid === '' || mid === 0 || sid === '' || sid === 0) return;
    const key = `${mid}|${sid}`;
    if (!bySelection.has(key)) bySelection.set(key, { mid, sid, bets: [] });
    bySelection.get(key).bets.push(bet);
  });

  const byMarket = new Map();
  bySelection.forEach((group) => {
    const ladder = fancyLadder(group.bets);
    const amt = ladder.length ? round2(Math.min(...ladder.map((row) => row.amt))) : 0;
    const midKey = String(group.mid);
    if (!byMarket.has(midKey)) byMarket.set(midKey, { mid: group.mid, sdata: [] });
    byMarket.get(midKey).sdata.push({ sid: group.sid, amt });
  });
  return Array.from(byMarket.values());
}

async function handleFancyBookData(user, payload = {}) {
  const mid = bookId(payload.mid || payload.marketId || '');
  const sid = bookId(payload.sid || payload.sectionId || '');
  const bets = filterByEvent(openBets(await loadBets(user.username)), payload)
    .filter((bet) => bet.status !== 'unmatched')
    .filter(isSessionFancyBet)
    .filter((bet) => {
      if (mid !== '' && mid !== 0 && String(bookId(bet.marketId)) !== String(mid)) return false;
      if (sid !== '' && sid !== 0 && String(bookId(bet.selectionId)) !== String(sid)) return false;
      return true;
    });
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: fancyLadder(bets),
  };
}

async function loadMysqlBets(username) {
  const pool = getPool();
  if (!pool || !username) return null;
  try {
    const [rows] = await pool.execute(
      `SELECT id, username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
              betType, odds, stake, potentialWin, potentialLoss, status, pnl, data, createdAt
       FROM bets WHERE username = ? ORDER BY createdAt DESC, id DESC LIMIT 2000`,
      [username]
    );
    return rows.map(normalizeBet);
  } catch (_) {
    return null;
  }
}

function loadLocalBets(username) {
  return (db.getBets() || [])
    .filter((row) => String(row.username || '').toLowerCase() === String(username || '').toLowerCase())
    .map(normalizeBet);
}

async function loadBets(username) {
  const mysqlBets = await loadMysqlBets(username);
  if (mysqlBets && mysqlBets.length) return mysqlBets;
  return loadLocalBets(username);
}

function filterByEvent(bets, payload = {}) {
  const gmid = String(payload.gmid || payload.gid || payload.gameId || payload.eventId || '').trim();
  const mid = String(payload.mid || payload.marketId || '').trim();
  return bets.filter((bet) => {
    if (gmid && ![bet.eventId, bet.matchId, bet.marketId].includes(gmid) && String(parseInt(gmid, 10)) !== bet.eventId) {
      if (gmid !== 'NaN' && gmid && !Number.isNaN(Number(gmid))) {
        const num = String(parseInt(gmid, 10));
        if (![bet.eventId, bet.matchId, bet.marketId].includes(num) && ![bet.eventId, bet.matchId, bet.marketId].includes(gmid)) {
          return false;
        }
      } else if (gmid) {
        return false;
      }
    }
    if (mid && bet.marketId && bet.marketId !== mid && bet.matchId !== mid) return false;
    return true;
  });
}

function openBets(bets) {
  return bets.filter((bet) => bet.status === 'open' || bet.status === 'unmatched');
}

async function handleCurrentBets(user, payload = {}) {
  const bets = openBets(await loadBets(user.username));
  const reportType = Number(payload.gtype || payload.reportType || 1);
  const filtered = bets.filter((bet) => (reportType === 2 ? bet.casino : !bet.casino));
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: filtered.map(toCurrentRow),
  };
}

async function handleUserBook(user, payload = {}) {
  const bets = filterByEvent(openBets(await loadBets(user.username)), payload);
  const matched = bets.filter((bet) => bet.status !== 'unmatched');
  const unmatched = bets.filter((bet) => bet.status === 'unmatched');
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: {
      bet: groupByMarket(matched),
      bfbet: groupByMarket(unmatched),
      sportbet: sportBook(
        matched.filter((bet) => !/fancy|khado/i.test(bet.marketName) && !/^(fancy|fancy1|fancy2|khado|meter)$/i.test(String(bet.gType || ''))),
        extraRunnersForEvent(payload.gmid || payload.gid || payload.gameId)
      ),
      fancy: fancyBook(matched),
    },
  };
}

async function handleCasinoBook(user, payload = {}) {
  const gType = String(payload.gType || payload.gtype || payload.type || '').trim();
  // Settle in background — book UI must stay snappy (SPA polls with data2).
  Promise.resolve().then(async () => {
    try {
      const { settleOpenBetsForUser, settleFromAnyPayload } = require('./settlement');
      const { proxyUserCasinoApi } = require('./casino-live');
      if (gType) {
        const results = await proxyUserCasinoApi('api/front/casino/lastresults2', {
          gType,
          type: gType,
        });
        if (results && results.data) {
          await settleFromAnyPayload(results.data, { gameType: gType });
        }
      }
      await settleOpenBetsForUser(user.username);
    } catch (err) {
      console.error('[casinobook settle]', err.message);
    }
  });

  const mid = String(payload.mid || '').trim();
  const all = (await loadBets(user.username)).filter((bet) => bet.casino || gType);
  // Include open bets, and settled bets for the requested mid so in-game soda shows win/loss.
  let forBook = all.filter((bet) => {
    const st = String(bet.status || '').toLowerCase();
    if (st === 'open' || st === 'unmatched') return true;
    if (mid && (st === 'won' || st === 'lost')) {
      return String(bet.marketId || '') === mid || String(bet.matchId || '') === mid;
    }
    return false;
  });
  forBook = filterByEvent(forBook, {
    ...payload,
    gmid: mid || payload.gmid,
    mid,
  });
  if (gType) {
    forBook = forBook.filter((bet) => {
      const gt = String(bet.gameType || bet.matchName || '').toLowerCase();
      return !gt || gt === gType.toLowerCase() || gt.includes(gType.toLowerCase());
    });
  }
  if (mid) {
    forBook = forBook.filter((bet) => String(bet.marketId || '') === mid || String(bet.matchId || '') === mid);
  }
  const soda = forBook.map(toSoda);
  const openForMid = forBook.filter((bet) => {
    const st = String(bet.status || '').toLowerCase();
    return st === 'open' || st === 'unmatched';
  });
  const sportbet = casinoPositionBook(openForMid);
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: {
      bet: soda,
      // teen20 / baccarat / lucky7 etc. use v-casinofancybook → data.fancy
      fancy: casinoFancyPositionBook(openForMid),
      // Flat [{sid, amt}] — required by v-casinobook when position is locked/suspended
      sportbet,
    },
  };
}

async function handleCasinoResultSoda(user, payload = {}) {
  if (!user) return [];
  const mid = String(payload.mid || payload.marketId || '').trim();
  const gType = String(payload.gtype || payload.gType || payload.type || '').trim();
  if (!mid && !gType) return [];

  try {
    // Settle in background so soda/book stay fast.
    Promise.resolve().then(async () => {
      try {
        const { settleFromAnyPayload, settleOpenBetsForUser } = require('./settlement');
        const { proxyUserCasinoApi } = require('./casino-live');
        if (gType) {
          const results = await proxyUserCasinoApi('api/front/casino/lastresults2', {
            gType,
            type: gType,
          });
          if (results && results.data) {
            await settleFromAnyPayload(results.data, { gameType: gType });
          }
        }
        await settleOpenBetsForUser(user.username);
      } catch (err) {
        console.error('[casinosoda settle]', err.message);
      }
    });
  } catch (err) {
    console.error('[casinosoda settle]', err.message);
  }

  let bets = (await loadBets(user.username)).filter((bet) => bet.casino || gType);
  if (mid) {
    bets = bets.filter((bet) => {
      const ids = [bet.marketId, bet.matchId, bet.eventId].map((v) => String(v || ''));
      return ids.includes(mid);
    });
  } else if (gType) {
    bets = bets.filter((bet) => {
      const gt = String(bet.gameType || bet.matchName || '').toLowerCase();
      return gt === gType.toLowerCase() || gt.includes(gType.toLowerCase());
    });
  }
  return bets.map(toSoda);
}


async function loadMysqlTransactions(username) {
  const pool = getPool();
  if (!pool || !username) return null;
  try {
    const [rows] = await pool.execute(
      `SELECT type, amount, remarks, data, createdAt, balanceBefore, balanceAfter
       FROM transactions WHERE username = ? ORDER BY createdAt ASC, id ASC LIMIT 3000`,
      [username]
    );
    return rows;
  } catch (_) {
    return null;
  }
}

function txGtype(row) {
  const info = parseJson(row.data);
  if (info.gameType) return info.gameType;
  const type = String(row.type || '').toLowerCase();
  if (type === 'deposit' || type === 'withdraw' || type === 'withdrawal') return 'Account';
  return 'Game';
}

function signedLedgerAmount(row) {
  const type = String(row.type || '').toLowerCase();
  const amount = Math.abs(Number(row.amount || 0));
  if (type === 'deposit' || type === 'win' || type === 'credit_deposit') return round2(amount);
  if (type === 'withdraw' || type === 'withdrawal' || type === 'bet' || type === 'credit_withdraw') return round2(-amount);
  if (type === 'loss') return 0;
  if (type === 'void' || type === 'refund' || type === 'exposure_release') return round2(amount);
  return round2(Number(row.amount || 0));
}

function exposureHold(row) {
  const info = parseJson(row.data);
  const delta = Number(info.exposureAfter) - Number(info.exposureBefore);
  if (Number.isFinite(delta) && delta > 0) return round2(delta);
  return round2(Math.abs(Number(row.amount || 0)));
}

async function loadVoidBets(username) {
  const pool = getPool();
  if (!pool || !username) return [];
  try {
    const [rows] = await pool.execute(
      `SELECT id, potentialLoss, stake, matchName, marketName, selectionName, updatedAt
       FROM bets WHERE username = ? AND status = 'void'`,
      [username]
    );
    return rows;
  } catch (_) {
    return [];
  }
}

async function handleAccountStatement(user, payload = {}) {
  const from = parseDay(payload.dateFrom || payload.fdt, false);
  const to = parseDay(payload.dateTo || payload.tdt, true);
  const txs = (await loadMysqlTransactions(user.username)) || [];
  const holdByBet = new Map();
  const released = new Set();
  for (const row of txs) {
    const type = String(row.type || '').toLowerCase();
    const info = parseJson(row.data);
    const betId = String(info.betId || '');
    if (type === 'bet' && betId) holdByBet.set(betId, exposureHold(row));
    if (['void', 'refund', 'exposure_release'].includes(type) && betId) released.add(betId);
  }

  const events = txs.map((row) => {
    const info = parseJson(row.data);
    const type = String(row.type || '').toLowerCase();
    return {
      at: new Date(row.createdAt),
      rank: type === 'win' ? 1 : 2,
      amt: signedLedgerAmount(row),
      rem: row.remarks || String(row.type || ''),
      row,
      info,
    };
  });

  for (const row of txs) {
    const info = parseJson(row.data);
    const type = String(row.type || '').toLowerCase();
    const betId = String(info.betId || '');
    if (type !== 'win' || info.walletModel !== 'exposure' || !betId || released.has(betId)) continue;
    const hold = holdByBet.get(betId) || 0;
    if (!(hold > 0)) continue;
    events.push({
      at: new Date(row.createdAt),
      rank: 2,
      amt: hold,
      rem: `Exposure released ${String(row.remarks || '').replace(/^Won\s+/i, '')}`.trim(),
      row,
      info,
    });
  }

  const voids = await loadVoidBets(user.username);
  for (const bet of voids) {
    const betId = String(bet.id || '');
    if (!betId || released.has(betId) || !holdByBet.has(betId)) continue;
    const hold = round2(bet.potentialLoss || bet.stake || holdByBet.get(betId) || 0);
    if (!(hold > 0)) continue;
    events.push({
      at: new Date(bet.updatedAt),
      rank: 2,
      amt: hold,
      rem: `Exposure released ${bet.matchName || ''} ${bet.marketName || ''} ${bet.selectionName || ''}`.replace(/\s+/g, ' ').trim(),
      row: { type: 'void', data: { betId } },
      info: { betId },
    });
  }

  events.sort((a, b) => a.at - b.at || a.rank - b.rank);

  let available = 0;
  if (txs.length) {
    const first = txs.slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))[0];
    const info = parseJson(first.data);
    const exposureBefore = Number(info.exposureBefore);
    available = round2(Number(first.balanceBefore || 0) - (Number.isFinite(exposureBefore) ? exposureBefore : 0));
  }

  const t2 = [];
  let rangeOpening = available;
  let seenInRange = false;
  for (const ev of events) {
    const at = ev.at;
    const inRange = at >= from && at <= to;
    if (inRange && !seenInRange) {
      rangeOpening = available;
      seenInRange = true;
    }
    if (inRange && (ev.amt !== 0 || /won|lost|win|loss|released/i.test(ev.rem))) {
      t2.push({
        amt: ev.amt,
        edt: formatEdt(at),
        gmid: ev.info.matchId || ev.info.eventId || 0,
        gtype: txGtype(ev.row || { type: '', data: ev.info }),
        mid: ev.info.marketId || 0,
        rem: ev.rem,
        dserver: '',
        rpopup: ev.info.betId ? 1 : 0,
      });
    }
    available = round2(available + ev.amt);
  }

  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: {
      t1: { ope: round2(seenInRange ? rangeOpening : available) },
      t2,
    },
  };
}

module.exports = {
  handleCurrentBets,
  handleUserBook,
  handleFancyBookData,
  handleCasinoBook,
  handleCasinoResultSoda,
  handleAccountStatement,
};
