const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { getPool } = require('./mysql');
const { getMatchResult, reportPlacedBet, providerUnreachable } = require('./allapistore');

const RESULT_STORE = path.join(__dirname, '..', 'data', 'round-results.json');

// Main outcomes only. Side markets (color, odd/even, rank) are not in these groups,
// so a single win code must not mark them lost.
const MAIN_OUTCOME_GROUPS = [
  { types: /^(v?dtl\d*|dtl20)$/i, sids: [1, 21, 41] },
  { types: /^(card32|card32eu|card32b)$/i, sids: [1, 2, 3, 4] },
  { types: /^(aaa)$/i, sids: [1, 2, 3] },
  { types: /^(baccarat\d*|teensin)$/i, sids: [1, 2, 3] },
  { types: /^(teen\d*[a-z]*|teenmuf|poker\d*|dt\d+|lucky\d+|lucky7eu|lucky7eu2)$/i, sids: [1, 2] },
  // One winning box. Side bets sit on higher ids and stay out of the group.
  { types: /^queen$/i, sids: [1, 2, 3, 4] },
  { types: /^v?btable2?$/i, sids: [1, 2, 3, 4, 5, 6] },
  { types: /^race20$/i, sids: [1, 2, 3, 4] },
  { types: /^cmatch20$/i, sids: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { types: /^goal2$/i, sids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  { types: /^goal$/i, sids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { types: /^(superover\d*|cricketv3)$/i, sids: [1, 2] },
];

function newId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

function marketLabel(value) {
  return String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function runnerName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(women|woman)\b/g, 'w')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTeamMarket(bet) {
  const info = betInfo(bet);
  const gType = String(info.gType || '');
  if (isRunFancy(gType) || /fancy|oddeven|meter|khado/i.test(gType)) return false;
  const label = marketLabel(`${bet.marketName || ''} ${info.marketName || ''}`);
  if (/fancy|session|meter|over\/under|odd even|oddeven|khado/.test(label)) return false;
  if (label.includes('match odds') || label.startsWith('bookmaker')) return true;
  return /^(match|match1)$/i.test(gType) && !label;
}

function selectionResult(bet, result) {
  const info = betInfo(bet);
  const label = marketLabel(`${bet.marketName || ''} ${info.marketName || ''}`);
  if (label.includes('tied match') || label === 'tied') {
    const text = `${result && result.resultText || ''} ${result && result.result || ''}`;
    const selection = runnerName(bet.selectionName || bet.selection || '');
    let yesWins = null;
    if (/\bwon by\b/i.test(text)) yesWins = false;
    else if (/\b(tie|tied|draw)\b/i.test(text)) yesWins = true;
    else if (runnerName(result && (result.nat || result.winnat))) yesWins = false;
    if (yesWins == null) return null;
    if (selection === 'yes') return yesWins;
    if (selection === 'no') return !yesWins;
    return null;
  }
  const direct = didBetWin(bet, result);
  if (direct != null) return direct;
  const winnerName = runnerName(result && (result.nat || result.winnat));
  const selection = runnerName(bet.selectionName || bet.selection || '');
  if (!winnerName || !isTeamMarket(bet)) return null;
  if (selection && (selection === winnerName || teamSideMatches(selection, winnerName))) return true;
  return false;
}

function teamSideMatches(left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  const words = (value) => value.split(' ').filter((word) => word.length > 2);
  const a = words(left);
  const b = words(right);
  if (!a.length || !b.length) return false;
  const close = (x, y) => x === y || x.startsWith(y) || y.startsWith(x);
  return a.some((word) => b.some((other) => close(word, other)));
}

function sameEventName(actual, expected) {
  const clean = (value) => runnerName(String(value || '').replace(/\s+v(?:s\.?|ersus)?\s+/gi, ' v '));
  const left = clean(actual);
  const right = clean(expected);
  if (!left || !right) return false;
  if (left === right) return true;
  // The book shortens names ("Royal Champs") that the scoreboard spells out
  // ("Royal Desert Champions"). Both sides still have to be the same teams.
  const a = left.split(' v ').map((side) => side.trim()).filter(Boolean);
  const b = right.split(' v ').map((side) => side.trim()).filter(Boolean);
  if (a.length !== 2 || b.length !== 2) return false;
  return (teamSideMatches(a[0], b[0]) && teamSideMatches(a[1], b[1]))
    || (teamSideMatches(a[0], b[1]) && teamSideMatches(a[1], b[0]));
}

function scoreboardDecisive(card) {
  if (!card || !card.winner || /^team\s*\d+$/i.test(String(card.winner).trim())) return false;
  const event = String(card.event || '').toLowerCase();
  const text = String(card.resultText || '');
  const result = String(card.result || '').toUpperCase();
  const completed = event === 'match.completed' || event === 'match.finished';
  const phrase = /\b(won by|defeated|beats?|walkover|retired|full time)\b/i.test(text);
  if (!completed && !phrase) return false;
  if (result && !/^(WIN|WON|FINAL|FINISHED|COMPLETED|FULL[ _]?TIME)$/.test(result)) return false;
  return true;
}

function matchOddsStillListed(markets) {
  if (!Array.isArray(markets) || !markets.length) return false;
  return markets.some((market) => {
    const label = marketLabel(market.mname || market.marketName || '');
    const isMatch = label.includes('match odds') || String(market.gtype || '') === 'match';
    if (!isMatch) return false;
    const sections = market.section || market.runners || [];
    if (!sections.length) return true;
    return sections.some((section) => !/WIN|WON|WINNER/.test(String(section.gstatus || section.status || '').toUpperCase()));
  });
}

function isCasinoType(type) {
  return /teen|lucky|\bdragon(?![a-z])|\btiger(?![a-z])|baccarat|andar|bahar|worli|poker|card32|\bwar(?![a-z])|bollywood|\brace|lottery|casino|dt\d*|\bball(?![a-z])|roulette|\bgoal(?![a-z])|\bqueen(?![a-z])|joker|matka|sicbo|trio|poison|muflis|aaa|cmeter|lott|dum10|trap|paasa|kbc|mogambo|doli|instant|virtual|slot|cricketv|superover|notenum|patti|abj|\bab\d*|dtl|3card|btable|roullete|cmatch|holdem/i.test(String(type || ''));
}

function normalizeQuotedOdds(odds, marketName, gType) {
  const value = Number(odds);
  if (!Number.isFinite(value) || value < 10) return value;
  // Bookmaker prices are quoted as 68 for 1.68. Match-odds decimals stay as sent.
  const bookmaker = /bookmaker/i.test(String(marketName || '')) || /^match1$/i.test(String(gType || ''));
  if (!bookmaker) return value;
  return round2(1 + value / 100);
}

function parseBetRequest(body) {
  const rawType = String(body.betType || body.type || 'back').toLowerCase();
  const betType = rawType.includes('lay') ? 'lay' : 'back';
  const stake = parseFloat(body.amount || body.stake);
  const gTypeRaw = String(body.gType || body.gtype || '').slice(0, 40);
  const cType = String(body.cType || body.gameType || '').slice(0, 40);
  const marketName = String(body.marketName || body.mname || body.subType || 'Market').slice(0, 120);
  const rawOdds = parseFloat(body.uRate || body.rate || body.odds || body.oRate);
  const odds = normalizeQuotedOdds(rawOdds, marketName, gTypeRaw);
  const gameType = String(cType || body.gameType || gTypeRaw || body.sportName || 'casino').slice(0, 40);
  const eventName = String(body.eventName || body.ename || body.matchName || gameType).slice(0, 120);
  const selectionName = String(body.sectionName || body.nation || body.runnerName || body.nat || body.selectionName || 'Selection').slice(0, 80);
  const marketId = String(body.marketId || body.mid || '').slice(0, 80);
  const selectionId = String(body.sectionId || body.sid || body.subId || '').slice(0, 80);
  const eventId = String(body.gameId || body.gmid || body.eventId || gameType).slice(0, 80);
  const matchId = String(body.gameId || body.gmid || body.matchId || marketId).slice(0, 80);
  const etid = String(body.etid || body.sportId || '').slice(0, 12);
  const min = parseFloat(body.min);
  const max = parseFloat(body.max);
  const market = Array.isArray(body.market)
    ? body.market
        .map((row) => ({
          nat: String(row.nat || row.selectionName || '').slice(0, 80),
          sid: String(row.sid || row.sectionId || '').slice(0, 80),
        }))
        .filter((row) => row.sid)
    : [];
  const size = parseFloat(body.size);
  return {
    stake, odds, rawOdds, betType, gameType, cType, gType: gTypeRaw, size,
    eventName, marketName, selectionName,
    marketId, selectionId, eventId, matchId, etid, min, max, market,
  };
}

function isRunFancy(gType) {
  return /^(fancy|fancy1|fancy2|khado|meter)$/i.test(String(gType || ''));
}

function sizing(stake, odds, betType, extra = {}) {
  const isLay = betType === 'lay';
  // Session fancy: uRate is the run line (27 / 88). The price is size (bhav per 100).
  // A lay must lock stake * bhav / 100, not (run line - 1) * stake.
  if (isRunFancy(extra.gType)) {
    const rate = Number(extra.size);
    const bhav = Number.isFinite(rate) && rate > 0 ? rate : 100;
    const variable = round2((stake * bhav) / 100);
    if (isLay) {
      return { hold: variable, potentialWin: round2(variable + stake), potentialLoss: variable };
    }
    return { hold: round2(stake), potentialWin: round2(variable + stake), potentialLoss: round2(stake) };
  }
  const hold = isLay ? round2(Math.max(odds - 1, 0.01) * stake) : round2(stake);
  const potentialWin = isLay ? round2(hold + stake) : round2(stake * (odds >= 1 ? odds : 1 + odds));
  return { hold, potentialWin, potentialLoss: hold };
}

function isExchangeBet(bet) {
  const info = betInfo(bet);
  return /^(match|match1|cricketcasino)$/i.test(String(info.gType || info.gameType || ''));
}

function betStake(bet) {
  const stake = Number(bet.stake != null ? bet.stake : bet.amount);
  return Number.isFinite(stake) ? stake : 0;
}

function runnerDelta(bet, sid) {
  const stake = betStake(bet);
  const odds = Number(bet.odds) || 0;
  const isLay = String(bet.betType || bet.type || '').toLowerCase().includes('lay');
  const mine = String(bet.selectionId) === String(sid);
  if (isLay) return mine ? -Math.max(odds - 1, 0) * stake : stake;
  return mine ? Math.max(odds - 1, 0) * stake : -stake;
}

function marketBook(bets) {
  const runners = new Set();
  bets.forEach((bet) => {
    const info = betInfo(bet);
    (Array.isArray(info.market) ? info.market : []).forEach((row) => {
      if (row && row.sid != null && row.sid !== '') runners.add(String(row.sid));
    });
    if (bet.selectionId != null && bet.selectionId !== '') runners.add(String(bet.selectionId));
  });
  if (runners.size < 2) return null;
  let worst = Infinity;
  runners.forEach((sid) => {
    let total = 0;
    bets.forEach((bet) => { total += runnerDelta(bet, sid); });
    if (total < worst) worst = total;
  });
  worst = round2(worst);
  return {
    worst,
    exposure: worst < 0 ? round2(-worst) : 0,
    locked: worst > 0 ? worst : 0,
  };
}

function exposureOf(bets) {
  const groups = new Map();
  bets.forEach((bet, index) => {
    const exchange = isExchangeBet(bet);
    const key = exchange && bet.marketId ? `m:${bet.marketId}` : `b:${bet.id || index}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bet);
  });
  let exposure = 0;
  groups.forEach((rows, key) => {
    if (key.startsWith('m:')) {
      const book = marketBook(rows);
      if (book) {
        exposure += book.exposure;
        return;
      }
    }
    rows.forEach((bet) => {
      const info = betInfo(bet);
      exposure += round2(bet.potentialLoss || info.hold || betStake(bet));
    });
  });
  return round2(exposure);
}

function quoteWallet(openBets, incoming) {
  const all = openBets.concat([incoming]);
  const sameMarket = all.filter((bet) => String(bet.marketId) === String(incoming.marketId) && isExchangeBet(bet));
  const book = marketBook(sameMarket);
  const locked = book ? book.locked : 0;
  // Same as the reference event page: cashout does not pay the green figure
  // into the balance. Points are balance minus exposure, and exposure is the
  // worst loss still open. A locked profit only releases exposure.
  return {
    exposure: exposureOf(all),
    prepaidDelta: 0,
    locked,
  };
}

function winnerCodes(result) {
  const values = [
    result.win,
    result.r,
    result.res,
    result.result,
    result.sid,
    result.nat,
    result.winnat,
    result.nation,
  ].filter((v) => v !== undefined && v !== null && v !== '');
  return values.map((v) => String(v));
}

function betInfo(bet) {
  if (!bet) return {};
  if (bet._info && typeof bet._info === 'object') return bet._info;
  try {
    const parsed = typeof bet.data === 'string' ? JSON.parse(bet.data || '{}') : (bet.data || {});
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function betGameType(bet) {
  const info = betInfo(bet);
  return String(info.cType || info.gameType || bet.gameType || bet.matchName || bet.eventId || '');
}

function mainOutcomeGroup(gameType) {
  const type = String(gameType || '');
  for (const group of MAIN_OUTCOME_GROUPS) {
    if (group.types.test(type)) return group.sids;
  }
  return null;
}


const ROULETTE_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

function roulettePocket(win) {
  // Last results publish the pocket itself: "00", "02", "36". Not a 1-based id.
  const text = String(win == null ? '' : win).trim();
  if (!/^\d+$/.test(text)) return null;
  const pocket = Number(text);
  if (!Number.isInteger(pocket) || pocket < 0 || pocket > 36) return null;
  return pocket;
}

function rouletteRange(from, to) {
  const pockets = [];
  for (let n = from; n <= to; n += 1) pockets.push(n);
  return pockets;
}

function rouletteColumn(start) {
  const pockets = [];
  for (let n = start; n <= 36; n += 3) pockets.push(n);
  return pockets;
}

function rouletteCoveredPockets(name) {
  const text = String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return null;
  if (text === "red") return [...ROULETTE_RED];
  if (text === "black") return rouletteRange(1, 36).filter((n) => !ROULETTE_RED.has(n));
  if (text === "odd") return rouletteRange(1, 36).filter((n) => n % 2 === 1);
  if (text === "even") return rouletteRange(1, 36).filter((n) => n % 2 === 0);
  if (text === "1 to 18") return rouletteRange(1, 18);
  if (text === "19 to 36") return rouletteRange(19, 36);
  if (text === "1st 12") return rouletteRange(1, 12);
  if (text === "2nd 12") return rouletteRange(13, 24);
  if (text === "3rd 12") return rouletteRange(25, 36);
  if (text === "1st column") return rouletteColumn(1);
  if (text === "2nd column") return rouletteColumn(2);
  if (text === "3rd column") return rouletteColumn(3);
  const compact = text.replace(/\s/g, "");
  if (/^(?:0|[1-9]|[12]\d|3[0-6])$/.test(compact)) return [Number(compact)];
  if (/^(?:0|[1-9]|[12]\d|3[0-6])(?:,(?:0|[1-9]|[12]\d|3[0-6]))+$/.test(compact)) {
    return compact.split(",").map(Number);
  }
  return null;
}

function rouletteBetWon(selectionId, selectionName, win) {
  const pocket = roulettePocket(win);
  if (pocket == null) return null;
  const sid = Number(selectionId);
  // Straight-up cells are indexed 1..37 for pockets 0..36.
  if (Number.isInteger(sid) && sid >= 1 && sid <= 37) return sid === pocket + 1;
  const covered = rouletteCoveredPockets(selectionName);
  if (!covered) return null;
  return covered.includes(pocket);
}

function worliDigitWon(selectionName, win) {
  const text = String(win == null ? '' : win).trim();
  if (!/^\d$/.test(text)) return null;
  const single = String(selectionName || '').trim().toLowerCase().match(/^(\d)\s+single$/);
  if (!single) return null;
  return single[1] === text;
}

// 20-20 Teenpatti result text, split by # :
// Player A | 3 Baccarat | card total | pair plus | colour
function parseTeen20Desc(rdesc) {
  const parts = String(rdesc || '').split('#').map((part) => part.trim());
  const main = parts[0] || '';
  if (!/^Player [AB]$/i.test(main) && !/^Tie$/i.test(main)) return null;
  const winners = [];
  const losers = [];
  const voids = [];
  const put = (bucket, sid) => { bucket.push(String(sid)); };
  if (/^Player A$/i.test(main)) { put(winners, 1); put(losers, 2); }
  else if (/^Player B$/i.test(main)) { put(winners, 2); put(losers, 1); }
  else { put(voids, 1); put(voids, 2); }

  const baccarat = parts[1] || '';
  if (/^Player A\b/i.test(baccarat)) { put(winners, 5); put(losers, 6); }
  else if (/^Player B\b/i.test(baccarat)) { put(winners, 6); put(losers, 5); }
  else if (/^Tie\b/i.test(baccarat)) { put(voids, 5); put(voids, 6); }

  const total = parts[2] || '';
  if (/^Player A\b/i.test(total)) { put(winners, 11); put(losers, 12); }
  else if (/^Player B\b/i.test(total)) { put(winners, 12); put(losers, 11); }
  else if (/^Tie\b/i.test(total)) { put(voids, 11); put(voids, 12); }

  if (parts.length > 3) {
    const pair = parts[3] || '';
    if (/(?:^|\|)\s*A\s*:/i.test(pair)) put(winners, 3);
    else put(losers, 3);
    if (/(?:^|\|)\s*B\s*:/i.test(pair)) put(winners, 4);
    else put(losers, 4);
  }

  const color = parts[4] || '';
  const colorA = (color.match(/A\s*:\s*(Red|Black)/i) || [])[1];
  const colorB = (color.match(/B\s*:\s*(Red|Black)/i) || [])[1];
  if (colorA) {
    if (/red/i.test(colorA)) { put(winners, 8); put(losers, 7); }
    else { put(winners, 7); put(losers, 8); }
  }
  if (colorB) {
    if (/red/i.test(colorB)) { put(winners, 10); put(losers, 9); }
    else { put(winners, 9); put(losers, 10); }
  }
  return { winners, losers, voids };
}

// Andar Bahar Joker: "Bahar#Diamond#Even#4"
function parseAbjDesc(rdesc) {
  const parts = String(rdesc || '').split('#').map((part) => part.trim());
  if (parts.length < 4) return null;
  const [side, suit, parity, rank] = parts;
  if (!/^(andar|bahar)$/i.test(side)) return null;
  const winners = [];
  const losers = [];
  if (/^andar$/i.test(side)) { winners.push('1'); losers.push('4'); }
  else { winners.push('4'); losers.push('1'); }

  const suits = { spade: '20', club: '21', heart: '22', diamond: '23' };
  const suitSid = suits[String(suit).toLowerCase()];
  if (suitSid) {
    winners.push(suitSid);
    Object.values(suits).forEach((sid) => { if (sid !== suitSid) losers.push(sid); });
  }
  if (/^odd$/i.test(parity)) { winners.push('24'); losers.push('25'); }
  else if (/^even$/i.test(parity)) { winners.push('25'); losers.push('24'); }

  const ranks = {
    a: '7', 2: '8', 3: '9', 4: '10', 5: '11', 6: '12', 7: '13',
    8: '14', 9: '15', 10: '16', j: '17', q: '18', k: '19',
  };
  const rankSid = ranks[String(rank).toLowerCase()];
  if (rankSid) {
    winners.push(rankSid);
    Object.values(ranks).forEach((sid) => { if (sid !== rankSid) losers.push(sid); });
  }
  return { winners, losers, voids: [] };
}

function parseGoalRound(detail, gameType) {
  if (!detail) return null;
  const parts = String(detail.rdesc || '').split('#').map((part) => part.trim());
  if (parts.length < 2) return null;
  const goal2 = /goal2/i.test(gameType);
  const methods = goal2
    ? { 'shot goal': '21', 'header goal': '22', 'penalty goal': '23', 'free kick goal': '24', 'no goal': '25' }
    : { 'shot goal': '11', 'header goal': '12', 'penalty goal': '13', 'free kick goal': '14', 'no goal': '15' };
  const methodSid = methods[parts[1].toLowerCase()];
  const playerCount = goal2 ? 12 : 10;
  const winNum = Number(detail.win);
  const winners = [];
  const losers = [];
  if (Number.isInteger(winNum) && winNum >= 1 && winNum <= playerCount) {
    winners.push(String(winNum));
    for (let i = 1; i <= playerCount; i += 1) {
      if (i !== winNum) losers.push(String(i));
    }
  }
  if (methodSid) {
    winners.push(methodSid);
    Object.values(methods).forEach((sid) => { if (sid !== methodSid) losers.push(sid); });
  }
  if (!winners.length) return null;
  return { winners, losers, voids: [] };
}

function parseTwoRunnerRound(detail) {
  if (!detail) return null;
  const win = String(detail.win == null ? '' : detail.win).trim();
  const label = String(detail.winnat || '');
  if (win === '0' || /^tie$/i.test(label)) return { winners: [], losers: [], voids: ['1', '2'] };
  if (win === '1' || win === '2') {
    return { winners: [win], losers: [win === '1' ? '2' : '1'], voids: [] };
  }
  return null;
}

function didBetWin(bet, result) {
  if (!result) return null;
  const selectionId = String(bet.selectionId || '');
  const selectionName = norm(bet.selectionName || bet.selection || '');

  if (Array.isArray(result.winnerSids)) {
    const winners = result.winnerSids.map(String);
    const voids = Array.isArray(result.voidSids) ? result.voidSids.map(String) : [];
    const losers = Array.isArray(result.loserSids) ? result.loserSids.map(String) : [];
    if (selectionId && winners.includes(selectionId)) return true;
    if (selectionId && voids.includes(selectionId)) return 'void';
    if (selectionId && losers.includes(selectionId)) return false;
    if (selectionName && winners.some((sid) => norm(sid) === selectionName)) return true;
    return null;
  }

  if (result.sid != null && selectionId && String(result.sid) === selectionId) return true;
  if (result.nat && selectionName && norm(result.nat) === selectionName) return true;
  if (result.winnat && selectionName && norm(result.winnat) === selectionName) return true;

  const codes = winnerCodes(result);
  for (const code of codes) {
    if (selectionId && code === selectionId) return true;
    if (selectionName && norm(code) === selectionName) return true;
  }

  const win = result.win != null && result.win !== '' ? result.win : result.result;
  if (win == null || win === '') return null;

  if (/roul+et+e/i.test(betGameType(bet))) {
    return rouletteBetWon(selectionId, selectionName, win);
  }
  if (/worli/i.test(betGameType(bet))) {
    const digit = worliDigitWon(selectionName, win);
    if (digit != null) return digit;
  }

  const sidNum = Number(selectionId);
  const winNum = Number(win);
  const name = selectionName.replace(/[^a-z0-9]+/g, ' ').trim();
  const game = betGameType(bet);
  const group = mainOutcomeGroup(game);
  // Super Over and Cricket V3 publish 0 when the two scores are level.
  // There is no Tie runner, so both team bets are void and the stake is released.
  const tieLabel = String((result && (result.winnat || result.nat)) || '');
  if (/^(superover\d*|cricketv3)$/i.test(game) && (String(win).trim() === '0' || /^tie$/i.test(tieLabel))) {
    if (sidNum === 1 || sidNum === 2) return 'void';
    return null;
  }

  // Settle only the mutually exclusive main runners (Player A/B, Dragon/Tiger/Lion, …).
  // A last-result win code is not enough to decide color, odd/even, or rank side bets.
  if (group && Number.isFinite(winNum) && group.includes(winNum)) {
    if (!Number.isFinite(sidNum) || !group.includes(sidNum)) return null;
    return sidNum === winNum;
  }

  if (Number.isFinite(sidNum) && Number.isFinite(winNum) && sidNum === winNum) return true;

  if (winNum === 1 || winNum === 2) {
    if (/^(a|player a|player1|teen a|dragon|andar)$/.test(name)) return winNum === 1;
    if (/^(b|player b|player2|teen b|tiger|bahar)$/.test(name)) return winNum === 2;
    return null;
  }

  if (winNum === 0 || winNum === 3) {
    if (/^(t|tie|draw)$/.test(name)) return true;
    if (group && Number.isFinite(sidNum) && group.includes(sidNum)) return false;
    return null;
  }

  return null;
}

function resultHasWinner(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.win != null && row.win !== '') return true;
  if (row.result != null && row.result !== '') return true;
  if (row.res != null && row.res !== '') return true;
  if (row.nat || row.winnat || row.sid != null) return true;
  return false;
}

function resultForBet(bet, results) {
  const marketId = String(bet.marketId || '');
  const matchId = String(bet.matchId || bet.eventId || '');
  const list = Array.isArray(results) ? results : [];
  if (!list.length) return null;
  // Match on market/round id only — never on marketName alone (too loose).
  const info = betInfo(bet);
  const betLabel = marketLabel(`${bet.marketName || ''} ${info.marketName || ''}`);
  return list.find((row) => {
    if (!resultHasWinner(row)) return false;
    const rowMid = String(row.mid || row.marketId || '');
    const rowMatch = String(row.gmid || row.matchId || row.eventId || '');
    if (marketId && rowMid && rowMid === marketId) return true;
    if (!(matchId && rowMatch && rowMatch === matchId)) return false;
    const rowLabel = marketLabel(row.marketName || '');
    if (betLabel.includes('match odds') && rowLabel.includes('match odds')) return true;
    if (betLabel.startsWith('bookmaker') && rowLabel.includes('match odds') && runnerName(row.nat || row.winnat)) return true;
    if ((betLabel.includes('tied match') || betLabel === 'tied') && rowLabel.includes('match odds') && runnerName(row.nat || row.winnat)) return true;
    return false;
  }) || null;
}

async function writeTransaction(conn, { userId, username, type, amount, before, after, remarks, extra }) {
  await conn.execute(
    `INSERT INTO transactions
      (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      newId('tx'),
      String(userId || ''),
      username,
      type === 'bet' ? username : 'system',
      type === 'bet' ? 'house' : username,
      type,
      round2(amount),
      round2(before),
      round2(after),
      remarks,
      JSON.stringify(extra || {}),
    ]
  );
}

function bookBetFromRow(row) {
  let data = row.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data || '{}'); } catch (_) { data = {}; }
  }
  return {
    id: row.id,
    marketId: row.marketId || '',
    selectionId: row.selectionId || '',
    selectionName: row.selectionName || row.selection || '',
    betType: row.betType || row.type || 'back',
    odds: Number(row.odds) || 0,
    stake: Number(row.stake != null ? row.stake : row.amount) || 0,
    potentialLoss: Number(row.potentialLoss) || 0,
    data: data && typeof data === 'object' ? data : {},
  };
}

async function loadOpenBets(conn, username) {
  const [rows] = await conn.execute(
    `SELECT id, marketId, selectionId, selectionName, betType, odds, stake, potentialLoss, data
     FROM bets WHERE username = ? AND status = 'open'`,
    [username]
  );
  return rows.map(bookBetFromRow);
}

async function placeMysqlBet(user, parsed) {
  const pool = getPool();
  if (!pool) return null;
  const {
    stake, odds, betType, gameType, eventName, marketName, selectionName,
    marketId, selectionId, eventId, matchId, market,
  } = parsed;
  const { hold, potentialWin, potentialLoss } = sizing(stake, odds, betType, parsed);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      `SELECT id, username, balance, exposure, bettingStatus, status
       FROM users WHERE username = ? LIMIT 1 FOR UPDATE`,
      [user.username]
    );
    const row = rows[0];
    if (!row) {
      await conn.rollback();
      return { ok: false, msg: 'Account not found' };
    }
    if (String(row.status || '').toLowerCase() !== 'active') {
      await conn.rollback();
      return { ok: false, msg: 'Account is locked' };
    }
    if (String(row.bettingStatus || '').toLowerCase() !== 'active') {
      await conn.rollback();
      return { ok: false, msg: 'Betting is locked' };
    }
    const before = round2(row.balance);
    const exposure = round2(row.exposure);
    const openBets = await loadOpenBets(conn, user.username);
    const incoming = {
      id: 'incoming',
      marketId,
      selectionId,
      selectionName,
      betType,
      odds,
      stake,
      potentialLoss: hold,
      data: {
        gType: parsed.gType || '',
        gameType,
        market: market || [],
        hold,
        walletModel: 'exposure',
      },
    };
    const quote = quoteWallet(openBets, incoming);
    const nextBalance = round2(before + quote.prepaidDelta);
    const nextExposure = quote.exposure;
    // Available points = balance - exposure. Exposure is the worst open loss.
    // Cashout does not add the green book profit to the balance.
    if (round2(nextBalance - nextExposure) < 0) {
      await conn.rollback();
      return { ok: false, msg: 'Insufficient balance' };
    }
    await conn.execute(
      'UPDATE users SET balance = ?, exposure = ? WHERE id = ?',
      [nextBalance, nextExposure, row.id]
    );
    const betId = newId('bet');
    await conn.execute(
      `INSERT INTO bets
        (id, username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
         betType, odds, stake, potentialWin, potentialLoss, status, pnl, data, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, NOW(), NOW())`,
      [
        betId,
        user.username,
        eventId,
        matchId,
        eventName,
        marketName,
        marketId,
        selectionName,
        selectionId,
        betType,
        odds,
        stake,
        potentialWin,
        potentialLoss,
        JSON.stringify({
          gameType,
          cType: parsed.cType || '',
          gType: parsed.gType || '',
          rawOdds: parsed.rawOdds,
          size: parsed.size,
          eventName,
          marketName,
          hold,
          market: market || [],
          etid: parsed.etid || '',
          walletModel: 'exposure',
          cashoutPrepaid: quote.prepaidDelta || 0,
        }),
      ]
    );
    await writeTransaction(conn, {
      userId: row.id,
      username: user.username,
      type: quote.prepaidDelta > 0 ? 'win' : 'bet',
      amount: quote.prepaidDelta !== 0 ? Math.abs(quote.prepaidDelta) : Math.abs(round2(nextExposure - exposure)),
      before,
      after: nextBalance,
      remarks: quote.prepaidDelta > 0
        ? `Cashout profit on ${eventName} ${marketName}`
        : `Exposure lock on ${eventName} ${marketName} ${selectionName}`,
      extra: {
        betId,
        marketId,
        selectionId,
        gameType,
        matchId,
        exposureBefore: exposure,
        exposureAfter: nextExposure,
        cashoutPrepaid: quote.prepaidDelta || 0,
        walletModel: 'exposure',
      },
    });
    await conn.commit();
    return {
      ok: true,
      bet: {
        id: betId,
        username: user.username,
        gameType,
        eventName,
        marketName,
        selectionName,
        stake,
        odds,
        status: 'open',
      },
      balance: nextBalance,
      exposure: nextExposure,
      availBal: round2(nextBalance - nextExposure),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function placeLocalBet(user, parsed) {
  const { stake, odds, betType, gameType, eventName, marketName, selectionName, marketId, selectionId, matchId, eventId, market } = parsed;
  const { hold, potentialWin, potentialLoss } = sizing(stake, odds, betType, parsed);
  const acc = db.findAccount(user.username);
  if (!acc) return { ok: false, msg: 'Account not found' };
  if (acc.user_status === 0) return { ok: false, msg: 'Account is locked' };
  const before = round2(acc.balance);
  const openBets = (db.getBets() || [])
    .filter((bet) => String(bet.username) === String(acc.username) && bet.status === 'open')
    .map(bookBetFromRow);
  const quote = quoteWallet(openBets, {
    id: 'incoming',
    marketId,
    selectionId,
    selectionName,
    betType,
    odds,
    stake,
    potentialLoss: hold,
    data: { gType: parsed.gType || '', gameType, market: market || [], hold, walletModel: 'exposure' },
  });
  const nextBalance = round2(before + quote.prepaidDelta);
  if (round2(nextBalance - quote.exposure) < 0) return { ok: false, msg: 'Insufficient balance' };
  acc.balance = nextBalance;
  acc.exposure = quote.exposure;
  const bet = db.createBet({
    userId: acc.id,
    username: acc.username,
    sport: gameType,
    market: `${eventName} ${marketName}`.trim(),
    runner: selectionName,
    type: betType,
    stake,
    odds,
    potential_profit: round2(potentialWin - hold),
    status: 'open',
    marketId,
    selectionId,
    matchId,
    eventId,
    etid: parsed.etid || '',
    potentialWin,
    potentialLoss,
    data: {
      gameType,
      cType: parsed.cType || '',
      gType: parsed.gType || '',
      rawOdds: parsed.rawOdds,
      size: parsed.size,
      eventName,
      marketName,
      hold,
      market: market || [],
      matchId,
      eventId,
      etid: parsed.etid || '',
      walletModel: 'exposure',
      cashoutPrepaid: quote.prepaidDelta || 0,
    },
  });
  db.save();
  insertMysqlBetOnly(acc.username, parsed).catch(() => {});
  return {
    ok: true,
    bet,
    balance: nextBalance,
    exposure: acc.exposure,
    availBal: round2(nextBalance - acc.exposure),
  };
}

async function insertMysqlBetOnly(username, parsed) {
  const pool = getPool();
  if (!pool) return;
  const { hold, potentialWin, potentialLoss } = sizing(parsed.stake, parsed.odds, parsed.betType, parsed);
  await pool.execute(
    `INSERT INTO bets
      (id, username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
       betType, odds, stake, potentialWin, potentialLoss, status, pnl, data, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, NOW(), NOW())`,
    [
      newId('bet'),
      username,
      parsed.eventId,
      parsed.matchId,
      parsed.eventName,
      parsed.marketName,
      parsed.marketId,
      parsed.selectionName,
      parsed.selectionId,
      parsed.betType,
      parsed.odds,
      parsed.stake,
      potentialWin,
      potentialLoss,
      JSON.stringify({
        gameType: parsed.gameType,
        cType: parsed.cType || '',
        gType: parsed.gType || '',
        rawOdds: parsed.rawOdds,
        size: parsed.size,
        eventName: parsed.eventName,
        marketName: parsed.marketName,
        hold,
        market: parsed.market || [],
        source: 'local',
        walletModel: 'exposure',
      }),
    ]
  );
}

async function placeUserBet(user, body) {
  const parsed = parseBetRequest(body);
  if (!Number.isFinite(parsed.stake) || parsed.stake <= 0 || parsed.stake > 1e7) {
    return { ok: false, msg: 'Invalid bet' };
  }
  if (!Number.isFinite(parsed.odds) || parsed.odds <= 0) {
    return { ok: false, msg: 'Invalid odds' };
  }
  if (Number.isFinite(parsed.min) && parsed.stake < parsed.min) {
    return { ok: false, msg: `Minimum bet is ${parsed.min}` };
  }
  if (Number.isFinite(parsed.max) && parsed.max > 0 && parsed.stake > parsed.max) {
    return { ok: false, msg: `Maximum bet is ${parsed.max}` };
  }
  if (user.user_status === 0 || user.bet_status === 0) {
    return { ok: false, msg: 'Betting is locked' };
  }
  // Credit any win we already know about before checking the balance.
  // A dead provider must not block the next bet, so the live lookup is capped.
  try {
    await settleStoredForUser(user.username || user.uname);
  } catch (err) {
    console.error('[settle before bet]', err.message);
  }
  if (isCasinoType(parsed.gameType) || isCasinoType(parsed.cType)) {
    try {
      await Promise.race([
        settleOpenBetsForUser(user.username || user.uname),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    } catch (err) {
      console.error('[casino settle before bet]', err.message);
    }
  }
  const finish = (result) => {
    if (result && result.ok) {
      reportPlacedBet(user, parsed).catch((err) => console.error('[allapistore bet feed]', err.message));
    }
    return result;
  };
  if (user.source === 'mysql') {
    return finish((await placeMysqlBet(user, parsed)) || { ok: false, msg: 'Account not found' });
  }
  if (getPool()) {
    try {
      const mysqlResult = await placeMysqlBet(user, parsed);
      if (mysqlResult && mysqlResult.ok) return finish(mysqlResult);
      if (mysqlResult && mysqlResult.msg && mysqlResult.msg !== 'Account not found') return mysqlResult;
    } catch (err) {
      // Pool is configured but the database is refusing connections. Local accounts
      // still have a book in database.json; do not turn that into "Unable to place bet".
      console.error('MySQL place bet unavailable, using local book:', err.message);
    }
  }
  return finish(placeLocalBet(user, parsed));
}

function applyLocalWallet(username, bet, won, prevData) {
  const acc = db.findAccount(username);
  if (!acc) return false;
  const hold = round2(bet.potentialLoss || bet.stake || bet.amount || 0);
  const potentialWin = round2(bet.potentialWin || 0);
  const exposureOnly = !prevData || prevData.walletModel !== 'legacy';
  const prepaid = round2((prevData && prevData.cashoutPrepaid) || 0);
  if (exposureOnly) {
    const pnl = won ? round2(potentialWin - hold) : round2(-hold);
    acc.balance = round2((acc.balance || 0) + pnl - prepaid);
    acc.profit_loss = round2((acc.profit_loss || 0) + pnl);
  } else {
    const winCredit = won ? potentialWin : 0;
    acc.balance = round2((acc.balance || 0) + winCredit);
    acc.profit_loss = round2((acc.profit_loss || 0) + (won ? winCredit - hold : -hold));
  }
  acc.exposure = Math.max(0, round2((acc.exposure || 0) - hold));
  db.save();
  return true;
}

async function settleMysqlBet(conn, bet, won, result) {
  const [users] = await conn.execute(
    'SELECT id, username, balance, exposure, profit_loss FROM users WHERE username = ? LIMIT 1 FOR UPDATE',
    [bet.username]
  );
  const user = users[0];
  if (!user) {
    let prevData = {};
    try {
      prevData = typeof bet.data === 'string' ? JSON.parse(bet.data || '{}') : (bet.data || {});
    } catch (_) {
      prevData = {};
    }
    // Demo / local wallets are not MySQL users. Settle the JSON bet once
    // instead of voiding the round.
    if (prevData.source === 'local') {
      const wonLocal = Boolean(won);
      const localBet = (db.getBets() || []).find((row) => (
        row.status === 'open'
        && String(row.username) === String(bet.username)
        && String(row.marketId || '') === String(bet.marketId || '')
        && String(row.selectionId || '') === String(bet.selectionId || '')
      ));
      if (localBet) {
        localBet.data = { ...(localBet.data || {}), ...prevData, gameType: betGameType(bet) };
        settleLocalBet(localBet, wonLocal);
      } else {
        applyLocalWallet(bet.username, bet, wonLocal, prevData);
      }
      const hold = round2(bet.potentialLoss || bet.stake || 0);
      const potentialWin = round2(bet.potentialWin || 0);
      const pnl = wonLocal ? round2(potentialWin - hold) : round2(-hold);
      await conn.execute(
        `UPDATE bets SET status = ?, pnl = ?, data = ?, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
        [
          wonLocal ? 'won' : 'lost',
          pnl,
          JSON.stringify({ ...prevData, result, settledAt: new Date().toISOString(), wallet: 'local' }),
          bet.id,
        ]
      );
      return { ok: true, won: wonLocal, pnl };
    }
    await conn.execute(
      `UPDATE bets SET status = 'void', pnl = 0, data = ?, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
      [
        JSON.stringify({
          ...prevData,
          result,
          voidReason: 'user_missing',
          settledAt: new Date().toISOString(),
        }),
        bet.id,
      ]
    );
    return { ok: false, voided: true };
  }
  let prevData = {};
  try {
    prevData = typeof bet.data === 'string' ? JSON.parse(bet.data || '{}') : (bet.data || {});
  } catch (_) {
    prevData = {};
  }
  const hold = round2(bet.potentialLoss || bet.stake || 0);
  const potentialWin = round2(bet.potentialWin || 0);
  const exposureOnly = prevData.walletModel === 'exposure';
  const prepaid = round2(prevData.cashoutPrepaid || 0);
  const before = round2(user.balance);
  let after;
  let pnl;
  let txAmount;
  if (exposureOnly) {
    // Stake was locked in exposure only; apply P/L to balance on settle.
    // Profit already credited at cashout is not added again.
    if (won) {
      const profit = round2(potentialWin - hold);
      pnl = profit;
    } else {
      pnl = round2(-hold);
    }
    const walletChange = round2(pnl - prepaid);
    after = round2(before + walletChange);
    txAmount = Math.abs(walletChange);
  } else {
    // Legacy bets: stake already deducted from balance at place time.
    const winCredit = won ? potentialWin : 0;
    after = round2(before + winCredit);
    pnl = won ? round2(winCredit - hold) : round2(-hold);
    txAmount = won ? winCredit : hold;
  }
  const [betUpdate] = await conn.execute(
    `UPDATE bets SET status = ?, pnl = ?, data = ?, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
    [
      won ? 'won' : 'lost',
      pnl,
      JSON.stringify({
        ...prevData,
        result,
        settledAt: new Date().toISOString(),
        settledBy: (result && result.source) || 'local',
        gameType: prevData.gameType || bet.matchName || bet.eventId || '',
      }),
      bet.id,
    ]
  );
  if (!betUpdate || !betUpdate.affectedRows) {
    return { ok: false, duplicate: true, after: before };
  }
  const remaining = await loadOpenBets(conn, bet.username);
  const nextExposure = exposureOf(remaining);
  await conn.execute(
    'UPDATE users SET balance = ?, exposure = ?, profit_loss = ? WHERE id = ?',
    [after, nextExposure, round2(Number(user.profit_loss || 0) + pnl), user.id]
  );
  await writeTransaction(conn, {
    userId: user.id,
    username: bet.username,
    type: won ? 'win' : 'loss',
    amount: txAmount,
    before,
    after,
    remarks: `${won ? 'Won' : 'Lost'} ${bet.matchName || ''} ${bet.marketName || ''} ${bet.selectionName || ''}`.trim(),
    extra: { betId: bet.id, result, pnl, status: won ? 'won' : 'lost', walletModel: prevData.walletModel || 'legacy' },
  });
  return { ok: true, won, pnl, after };
}

function settleLocalBet(bet, won) {
  const acc = db.findAccount(bet.username);
  if (!acc) return;
  const hold = round2(bet.potentialLoss || bet.amount || bet.stake || 0);
  const potentialWin = round2(bet.potentialWin || (Number(bet.odds || 0) * Number(bet.amount || bet.stake || 0)));
  const data = bet.data && typeof bet.data === 'object' ? bet.data : {};
  const exposureOnly = data.walletModel === 'exposure';
  const prepaid = round2(data.cashoutPrepaid || 0);
  if (exposureOnly) {
    const pnl = won ? round2(potentialWin - hold) : round2(-hold);
    acc.balance = round2((acc.balance || 0) + pnl - prepaid);
    acc.profit_loss = round2((acc.profit_loss || 0) + pnl);
  } else {
    const winCredit = won ? potentialWin : 0;
    acc.balance = round2((acc.balance || 0) + winCredit);
    acc.profit_loss = round2((acc.profit_loss || 0) + (won ? winCredit - hold : -hold));
  }
  bet.status = won ? 'won' : 'lost';
  const open = (db.getBets() || [])
    .filter((row) => String(row.username) === String(bet.username) && row.status === 'open')
    .map(bookBetFromRow);
  acc.exposure = exposureOf(open);
  db.save();
}

function extractResultList(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload.filter(resultHasWinner);
  if (Array.isArray(payload.res)) return payload.res.filter(resultHasWinner);
  // Live data2 often has mid + sub without a declared winner — ignore it.
  if (Array.isArray(payload.t1) && payload.t1[0] && resultHasWinner(payload.t1[0])) {
    return payload.t1.filter(resultHasWinner);
  }
  if (payload.mid && resultHasWinner(payload)) {
    return [payload];
  }
  return [];
}

function asList(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  const inner = payload.data !== undefined ? payload.data : payload;
  if (Array.isArray(inner)) return inner;
  return [].concat(inner?.t1 || [], inner?.t2 || [], inner?.markets || [], inner?.res || []);
}

function extractSportsResults(payload) {
  const results = [];
  for (const market of asList(payload)) {
    if (!market || typeof market !== 'object') continue;
    const mid = market.mid || market.marketId;
    const gmid = market.gmid || market.gameId || market.matchId;
    const sections = market.section || market.runners || market.sub || [];
    const marketStatus = String(market.status || market.gstatus || '').toUpperCase();
    for (const section of sections) {
      const gs = String(section.gstatus || section.status || '').toUpperCase();
      if (/WIN|WON|WINNER/.test(gs) && !/LOST|LOSE/.test(gs)) {
        results.push({
          mid,
          gmid,
          marketId: mid,
          matchId: gmid,
          sid: section.sid,
          nat: section.nat,
          win: section.sid,
          marketName: market.mname || market.marketName,
        });
      }
    }
    if (!results.some((row) => String(row.mid) === String(mid)) && /CLOSED|SETTLED|COMPLETE|WINNER/.test(marketStatus)) {
      if (market.result || market.win || market.winnat || market.res) {
        results.push({
          mid,
          gmid,
          marketId: mid,
          matchId: gmid,
          win: market.win,
          nat: market.winnat || market.result,
          result: market.result || market.res,
          marketName: market.mname || market.marketName,
        });
      }
    }
  }
  return results;
}

async function loadAdminDeclaredResults() {
  const pool = getPool();
  if (!pool) return [];
  const results = [];
  try {
    const [matches] = await pool.execute(
      `SELECT event_id, event_name, result, status FROM local_matches
       WHERE result IS NOT NULL AND result != ''`
    );
    matches.forEach((row) => {
      results.push({
        mid: row.event_id,
        gmid: row.event_id,
        matchId: row.event_id,
        nat: row.result,
        result: row.result,
        marketName: 'MATCH_ODDS',
      });
    });
  } catch (_) {}
  try {
    const [fancies] = await pool.execute(
      `SELECT match_id, match_name, fancy_name, result, status FROM local_fancies
       WHERE result IS NOT NULL AND result != '' AND LOWER(status) IN ('settled','completed','closed')`
    );
    fancies.forEach((row) => {
      results.push({
        mid: row.match_id,
        gmid: row.match_id,
        matchId: row.match_id,
        nat: row.result,
        result: row.result,
        marketName: row.fancy_name,
      });
    });
  } catch (_) {}
  return results;
}

async function settleFromCasinoResults(gameType, payload) {
  return settleFromAnyPayload(payload, { gameType });
}

function readResultStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(RESULT_STORE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function rememberResults(results) {
  if (!Array.isArray(results) || !results.length) return;
  const store = readResultStore();
  let changed = false;
  results.forEach((row) => {
    const mid = String(row.mid || row.marketId || '');
    if (!mid || !resultHasWinner(row)) return;
    store[mid] = {
      mid,
      gmid: row.gmid || row.matchId || '',
      win: row.win,
      sid: row.sid,
      nat: row.nat || row.winnat || '',
      result: row.result || row.res || '',
      marketName: row.marketName || '',
      at: Date.now(),
    };
    changed = true;
  });
  if (!changed) return;
  const keys = Object.keys(store);
  if (keys.length > 4000) {
    keys.sort((a, b) => Number(store[a].at || 0) - Number(store[b].at || 0))
      .slice(0, keys.length - 4000)
      .forEach((key) => { delete store[key]; });
  }
  try {
    fs.writeFileSync(RESULT_STORE, JSON.stringify(store));
  } catch (err) {
    console.error('[result store]', err.message);
  }
}

function storedResultsFor(ids) {
  const wanted = new Set((ids || []).map((id) => String(id || '')).filter(Boolean));
  if (!wanted.size) return [];
  const store = readResultStore();
  return Object.values(store).filter((row) => wanted.has(String(row.mid)) || wanted.has(String(row.gmid)));
}

async function settleFromAnyPayload(payload, hint = {}) {
  const gameType = hint.gameType || '';
  const results = [
    ...extractResultList(payload),
    ...extractSportsResults(payload),
    ...(hint.includeAdmin ? await loadAdminDeclaredResults() : []),
  ];
  rememberResults(results);
  if (!results.length) return { settled: 0 };

  let settled = 0;
  const pool = getPool();
  if (pool) {
    const mids = results.map((row) => String(row.mid || row.marketId || '')).filter(Boolean);
    let open = [];
    if (gameType) {
      const [rows] = await pool.execute(
        `SELECT * FROM bets
         WHERE status = 'open' AND (matchName = ? OR eventId = ?)
         ORDER BY createdAt ASC`,
        [gameType, gameType]
      );
      open = rows;
    }
    const gmids = results.map((row) => String(row.gmid || row.matchId || '')).filter(Boolean);
    if (gmids.length) {
      const placeholders = gmids.map(() => '?').join(',');
      const [byMatch] = await pool.execute(
        `SELECT * FROM bets WHERE status = 'open' AND (matchId IN (${placeholders}) OR eventId IN (${placeholders}))`,
        [...gmids, ...gmids]
      );
      const seenMatch = new Set(open.map((row) => row.id));
      byMatch.forEach((row) => { if (!seenMatch.has(row.id)) open.push(row); });
    }
    if (mids.length) {
      const placeholders = mids.map(() => '?').join(',');
      const [byMid] = await pool.execute(
        `SELECT * FROM bets WHERE status = 'open' AND marketId IN (${placeholders})`,
        mids
      );
      const seen = new Set(open.map((row) => row.id));
      byMid.forEach((row) => { if (!seen.has(row.id)) open.push(row); });
    }
    const conn = await pool.getConnection();
    try {
      for (const bet of open) {
        bet._info = betInfo(bet);
        const result = resultForBet(bet, results);
        if (!result) continue;
        const selectionWon = selectionResult(bet, result);
        if (selectionWon === 'void') {
          await voidOpenBetsForMarket(bet.username, bet.marketId, String(bet.selectionId || ''));
          settled += 1;
          continue;
        }
        if (selectionWon == null) continue;
        const won = String(bet.betType || '').toLowerCase() === 'lay' ? !selectionWon : selectionWon;
        await conn.beginTransaction();
        const [fresh] = await conn.execute(`SELECT * FROM bets WHERE id = ? AND status = 'open' FOR UPDATE`, [bet.id]);
        if (!fresh[0]) {
          await conn.rollback();
          continue;
        }
        const settleResult = await settleMysqlBet(conn, fresh[0], won, result);
        await conn.commit();
        if (settleResult && settleResult.ok) settled += 1;
      }
    } catch (err) {
      try { await conn.rollback(); } catch (_) {}
      throw err;
    } finally {
      conn.release();
    }
  }

  const localOpen = (db.getBets() || []).filter((bet) => {
    if (bet.status !== 'open') return false;
    const name = String(bet.gameName || bet.marketName || '');
    return !gameType || name.includes(gameType) || name === gameType;
  });
  for (const bet of localOpen) {
    const mapped = {
      ...bet,
      marketId: bet.marketId || '',
      selectionId: bet.selectionId || '',
      selectionName: bet.selection || bet.selectionName,
    };
    mapped._info = betInfo(mapped);
    const result = resultForBet(mapped, results);
    if (!result) continue;
    const selectionWon = selectionResult(mapped, result);
    if (selectionWon === 'void' || selectionWon == null) continue;
    const won = String(mapped.type || mapped.betType || '').toLowerCase() === 'lay' ? !selectionWon : selectionWon;
    settleLocalBet(mapped, won);
    settled += 1;
  }

  return { settled };
}

async function voidOpenBetsForUser(username) {
  if (!username) return { voided: 0 };
  let voided = 0;
  const pool = getPool();
  if (pool) {
    try {
      const [result] = await pool.execute(
        `UPDATE bets SET status = 'void', pnl = 0, updatedAt = NOW()
         WHERE username = ? AND status = 'open'`,
        [username]
      );
      voided += Number(result && result.affectedRows) || 0;
    } catch (err) {
      console.error('[voidOpenBets mysql]', err.message);
    }
  }
  const local = db.getBets() || [];
  local.forEach((bet) => {
    if (String(bet.username || '') === String(username) && bet.status === 'open') {
      bet.status = 'void';
      voided += 1;
    }
  });
  if (voided) {
    try {
      db.save();
    } catch (_) {}
  }
  return { voided };
}

const settleInFlight = new Map();


function sportKeyForBet(bet) {
  const info = betInfo(bet);
  const gmid = String(bet.matchId || bet.eventId || info.matchId || info.eventId || info.gmid || '');
  if (!gmid || isCasinoType(gmid)) return null;
  const etid = String(bet.etid || info.etid || '');
  return { gmid, etid, eventName: String(info.eventName || bet.matchName || bet.eventName || '') };
}

function trustworthyWinner(payload) {
  if (!payload || payload.success === false) return null;
  const eventName = String(payload.eventName || '').trim();
  if (!eventName || /^match(\s|$)/i.test(eventName)) return null;
  const winner = String(
    payload.winner || payload.winner_runner || (payload.result && payload.result.winner) || ''
  ).trim();
  if (!winner || /^team\s*\d+$/i.test(winner)) return null;
  const declared = payload.result_declared === true || payload.settled === true || payload.is_settled === true;
  if (!declared) return null;
  const runners = Array.isArray(payload.runners) ? payload.runners : [];
  const named = runners.find((row) => norm(row.name || row.nat) === norm(winner));
  if (named && /^team\s*\d+$/i.test(String(named.name || ''))) return null;
  return {
    mid: String(payload.marketId || ''),
    marketId: String(payload.marketId || ''),
    gmid: String(payload.eventId || ''),
    matchId: String(payload.eventId || ''),
    nat: named ? named.name : winner,
    winnat: named ? named.name : winner,
    sid: named ? named.sid : payload.winner_sid,
    win: named ? named.sid : payload.winner_sid,
    marketName: 'Match Odds',
  };
}

function unwrapProvider(payload) {
  if (payload && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    if (payload.data.eventId || payload.data.eventName || payload.data.success != null) return payload.data;
  }
  return payload;
}

function eventNameMatches(actual, expected) {
  const left = norm(actual);
  const right = norm(expected);
  if (!right) return true;
  return left === right || left.includes(right) || right.includes(left);
}

async function declaredMatchResult(eventId, etid, expectedName) {
  const sportIds = [];
  if (etid) sportIds.push(etid);
  [4, 1, 2, 8, 66].forEach((id) => {
    if (!sportIds.map(String).includes(String(id))) sportIds.push(id);
  });
  for (const sportId of sportIds) {
    try {
      const res = await getMatchResult(eventId, sportId);
      if (res && res.down) return null;
      const payload = unwrapProvider(res);
      if (expectedName && !eventNameMatches(payload && payload.eventName, expectedName)) continue;
      const row = trustworthyWinner(payload);
      if (row) return row;
    } catch (_) {}
  }
  return null;
}


async function matchResultAbandoned(eventId, etid, expectedName) {
  const sportIds = [];
  if (etid) sportIds.push(etid);
  [4, 1, 2, 8, 66].forEach((id) => {
    if (!sportIds.map(String).includes(String(id))) sportIds.push(id);
  });
  for (const sportId of sportIds) {
    try {
      const res = await getMatchResult(eventId, sportId);
      if (res && res.down) return false;
      const payload = unwrapProvider(res);
      if (!payload || payload.success === false) continue;
      // The provider answers unknown events with "Match {id}" / winner "Team 1" / COMPLETED.
      // That is not an abandoned match, and voiding on it unlocks live exposure by mistake.
      if (!trustworthyWinner(payload)) continue;
      const eventName = String(payload.eventName || '');
      if (expectedName && !eventNameMatches(eventName, expectedName)) continue;
      const status = String(payload.status || '').toUpperCase();
      if (/ABANDON|CANCEL|VOID|POSTPON/.test(status)) return true;
    } catch (_) {}
  }
  return false;
}

async function voidUnusableSportBets(username, gmid) {
  const marketIds = new Set();
  const pool = getPool();
  if (pool) {
    const [rows] = await pool.execute(
      `SELECT id, marketId, potentialLoss, data FROM bets
       WHERE username = ? AND status = 'open' AND (matchId = ? OR eventId = ?)`,
      [username, String(gmid), String(gmid)]
    );
    let claw = 0;
    for (const row of rows) {
      marketIds.add(String(row.marketId || ''));
      let info = {};
      try { info = JSON.parse(row.data || '{}'); } catch (_) {}
      await pool.execute(
        `UPDATE bets SET status = 'void', pnl = 0, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
        [row.id]
      );
      if (info.source !== 'local') claw = round2(claw + Number(info.cashoutPrepaid || 0));
    }
    if (rows.length) {
      const conn = await pool.getConnection();
      try {
        const open = await loadOpenBets(conn, username);
        await conn.execute(
          'UPDATE users SET balance = balance - ?, exposure = ? WHERE username = ?',
          [claw, exposureOf(open), username]
        );
      } finally {
        conn.release();
      }
    }
  }
  let changed = false;
  (db.getBets() || []).forEach((bet) => {
    if (String(bet.username || '') !== String(username) || bet.status !== 'open') return;
    const info = bet.data && typeof bet.data === 'object' ? bet.data : {};
    const mid = String(bet.matchId || info.matchId || '');
    const marketId = String(bet.marketId || '');
    if (mid !== String(gmid) && !marketIds.has(marketId)) return;
    const acc = db.findAccount(username);
    if (acc) acc.balance = round2((acc.balance || 0) - round2(info.cashoutPrepaid || 0));
    bet.status = 'void';
    changed = true;
  });
  if (changed) {
    const acc = db.findAccount(username);
    if (acc) {
      const open = (db.getBets() || [])
        .filter((row) => String(row.username) === String(username) && row.status === 'open')
        .map(bookBetFromRow);
      acc.exposure = exposureOf(open);
    }
    db.save();
  }
}


async function settleStoredForUser(username) {
  if (!username) return { settled: 0 };
  const open = [];
  const pool = getPool();
  if (pool) {
    const [rows] = await pool.execute(
      `SELECT marketId, matchId, eventId FROM bets WHERE username = ? AND status = 'open'`,
      [username]
    );
    open.push(...rows);
  }
  (db.getBets() || []).forEach((bet) => {
    if (bet.username === username && bet.status === 'open') open.push(bet);
  });
  if (!open.length) return { settled: 0 };
  const ids = open.flatMap((bet) => [bet.marketId, bet.matchId, bet.eventId]);
  let settled = 0;
  const stored = storedResultsFor(ids);
  if (stored.length) {
    const done = await settleFromAnyPayload(stored);
    settled += Number(done && done.settled) || 0;
  }
  try {
    const admin = await settleFromAnyPayload({}, { includeAdmin: true });
    settled += Number(admin && admin.settled) || 0;
  } catch (err) {
    console.error('[stored settle]', err.message);
  }
  return { settled };
}

async function teen20RoundResult(gameType, marketId) {
  const type = String(gameType || '');
  let parse = null;
  if (/teen20/i.test(type)) parse = (detail) => parseTeen20Desc(detail && detail.rdesc);
  else if (/^abj$/i.test(type)) parse = (detail) => parseAbjDesc(detail && detail.rdesc);
  else if (/^goal2?$/i.test(type)) parse = (detail) => parseGoalRound(detail, type);
  else if (/^(superover\d*|cricketv3)$/i.test(type)) parse = (detail) => parseTwoRunnerRound(detail);
  if (!parse) return null;
  const { proxyUserCasinoApi } = require('./casino-live');
  const json = await proxyUserCasinoApi('api/front/accstatepopup', {
    gmid: 0,
    mid: marketId,
    gtype: gameType,
    dtype: 'cs',
  });
  const detail = json && json.data && json.data.t1;
  const parsed = parse(detail);
  if (!parsed) return null;
  return {
    mid: String(marketId),
    marketId: String(marketId),
    win: detail.win,
    nat: detail.winnat || '',
    winnat: detail.winnat || '',
    rdesc: detail.rdesc,
    winnerSids: parsed.winners,
    loserSids: parsed.losers,
    voidSids: parsed.voids,
    source: 'round-detail',
  };
}

function marketTarget(bet) {
  const info = betInfo(bet);
  const gType = String(info.gType || bet.gType || '').toLowerCase();
  if (gType && !/^fancy/.test(gType) && gType !== 'oddeven') return null;
  const name = String(bet.selectionName || bet.selection || '').trim();
  const market = String(bet.marketName || info.marketName || '').trim();
  const whole = (value) => {
    const over = Number(value);
    return Number.isInteger(over) && over >= 1 && over <= 250 ? over : null;
  };

  let match = name.match(/^(\d+)\.(\d+)\s+ball\s+runs?\s+([a-z]+)\b/i);
  if (match) return { kind: 'ball', key: `${Number(match[1])}.${Number(match[2])}`, team: match[3] };

  match = name.match(/^only\s+(\d+)\s+over\s+boundaries\s+([a-z]+)\b/i);
  if (match && whole(match[1])) return { kind: 'boundaries', over: whole(match[1]), team: match[2] };

  match = name.match(/^only\s+(\d+)\s+over\s+runs?(?:\s+bhav)?\s+([a-z]+)\b/i);
  if (match && whole(match[1]) && !/^odd$/i.test(match[2])) {
    return { kind: 'over', over: whole(match[1]), team: match[2] };
  }

  match = name.match(/^(\d+)\s+over\s+runs?\s+odd\s+even\s+([a-z]+)\b/i);
  if (match && whole(match[1])) return { kind: 'parity', over: whole(match[1]), team: match[2] };

  match = name.match(/^(\d+)\s+over\s+runs?(?:\s+bhav)?\s+([a-z]+)\b/i);
  if (match && whole(match[1]) && !/^odd$/i.test(match[2])) {
    return { kind: 'total', over: whole(match[1]), team: match[2] };
  }

  match = market.match(/(\d+)(?:st|nd|rd|th)\s+innings\s+(\d+)\s+over\s+line/i);
  if (match && /total\s*runs/i.test(name) && whole(match[2])) {
    return { kind: 'total', over: whole(match[2]), innings: Number(match[1]) };
  }
  return null;
}

function rowsForTarget(card, target) {
  return (card.completed || []).filter((row) => (
    !row.voided
    && Number(row.overNumber) === target.over
    && (target.innings
      ? Number(row.inningsNumber) === target.innings
      : overTeamMatches(target.team, row))
  ));
}

function runsBeforeOver(card, row) {
  const overNumber = Number(row && row.overNumber);
  if (overNumber <= 1) return 0;
  const prev = (card.completed || []).find((item) => (
    item
    && !item.voided
    && Number(item.inningsNumber) === Number(row.inningsNumber)
    && Number(item.overNumber) === overNumber - 1
    && Number.isFinite(Number(item.cumulativeRuns))
  ));
  return prev ? Number(prev.cumulativeRuns) : null;
}

function scoreAtBall(card, row, key) {
  const start = runsBeforeOver(card, row);
  if (start == null) return null;
  let total = start;
  let seen = false;
  for (const ball of row.balls || []) {
    total += Number(ball.runs) || 0;
    if (ball.key === key) {
      seen = true;
      break;
    }
  }
  return seen ? total : null;
}

function figureForTarget(card, target) {
  if (target.kind === 'ball') {
    const pools = (card.completed || []).concat(card.live ? [card.live] : []);
    const scores = [];
    pools.forEach((row) => {
      if (!row || row.voided || !overTeamMatches(target.team, row)) return;
      const score = scoreAtBall(card, row, target.key);
      if (Number.isFinite(score)) scores.push(score);
    });
    const unique = [...new Set(scores)];
    return unique.length === 1 ? unique[0] : null;
  }
  const hits = rowsForTarget(card, target);
  if (hits.length !== 1) return null;
  const row = hits[0];
  if (target.kind === 'over') return Number.isFinite(Number(row.overRuns)) ? Number(row.overRuns) : null;
  if (target.kind === 'boundaries') return Number.isFinite(Number(row.boundaries)) ? Number(row.boundaries) : null;
  if (target.kind === 'total' || target.kind === 'parity') {
    return Number.isFinite(Number(row.cumulativeRuns)) ? Number(row.cumulativeRuns) : null;
  }
  return null;
}

function overTeamMatches(token, over) {
  const clean = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const team = clean(token);
  if (!team || team.length < 2) return false;
  const code = clean(over && over.battingCode);
  const name = clean(over && over.battingName);
  if (team === code || team === name) return true;
  // The board shortens Royal Desert Champions to RC. The scoreboard code is RDC.
  if (code && (code.startsWith(team) || team.startsWith(code))) return true;
  if (name && (name.startsWith(team) || team.startsWith(name))) return true;
  const words = String((over && over.battingName) || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((word) => word.length > 1);
  if (!words.length) return false;
  const initials = words.map((word) => word[0]).join('');
  const ends = words[0][0] + words[words.length - 1][0];
  return team === initials || team === ends;
}

async function settleCompletedSessionOvers(username, gmid, eventName) {
  const { cricketSessionScores } = require('./cricket-result');
  const card = await cricketSessionScores(gmid);
  const hasOvers = card && Array.isArray(card.completed) && card.completed.length;
  if (!card || (!hasOvers && !card.live)) return { settled: 0 };
  if (eventName && card.eventName && !sameEventName(card.eventName, eventName)) return { settled: 0 };
  const pool = getPool();
  if (!pool) return { settled: 0 };
  const [bets] = await pool.execute(
    `SELECT * FROM bets WHERE username = ? AND status = 'open' AND (matchId = ? OR eventId = ?)`,
    [username, String(gmid), String(gmid)]
  );
  let settled = 0;
  const conn = await pool.getConnection();
  try {
    for (const bet of bets) {
      const target = marketTarget(bet);
      if (!target) continue;
      const runs = figureForTarget(card, target);
      if (!Number.isFinite(runs)) continue;
      const line = Number(bet.odds);
      if (!Number.isFinite(line)) continue;
      const isLay = /lay/i.test(String(bet.betType || ''));
      // Odd/even is priced at about 1.96. Back is odd, lay is even, on the
      // team total when that over ends. A run line still uses under/over.
      const won = target.kind === 'parity'
        ? (isLay ? runs % 2 === 0 : runs % 2 === 1)
        : (isLay ? runs < line : runs >= line);
      await conn.beginTransaction();
      const [fresh] = await conn.execute(
        `SELECT * FROM bets WHERE id = ? AND status = 'open' FOR UPDATE`,
        [bet.id]
      );
      if (!fresh[0]) {
        await conn.rollback();
        continue;
      }
      const done = await settleMysqlBet(conn, fresh[0], won, {
        runs,
        source: 'scoreboard',
        marketName: bet.selectionName,
        nat: String(runs),
      });
      await conn.commit();
      if (done && done.ok) settled += 1;
    }
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    throw err;
  } finally {
    conn.release();
  }
  return { settled };
}

async function settleOpenBetsForUser(username) {
  if (!username) return { settled: 0 };
  const key = String(username);
  if (settleInFlight.get(key)) return settleInFlight.get(key);

  const work = (async () => {
    const open = [];
    const pool = getPool();
    if (pool) {
      const [rows] = await pool.execute(
        `SELECT * FROM bets WHERE username = ? AND status = 'open'`,
        [username]
      );
      open.push(...rows);
    }
    (db.getBets() || []).forEach((bet) => {
      if (bet.username === username && bet.status === 'open') open.push(bet);
    });
    if (!open.length) return { settled: 0 };

    const { proxyUserCasinoApi } = require('./casino-live');
    let settled = 0;
    const casinoTypes = new Set();
    const sportIds = new Set();
    open.forEach((bet) => {
      const info = betInfo(bet);
      const cType = String(info.cType || '').trim();
      const gameType = String(info.gameType || bet.matchName || bet.eventId || bet.gameName || '').trim();
      const title = `${bet.matchName || ''} ${bet.eventName || ''}`;
      if (/super\s*over\s*3/i.test(title)) casinoTypes.add('superover3');
      else if (/super\s*over\s*2/i.test(title)) casinoTypes.add('superover2');
      else if (/super\s*over/i.test(title)) casinoTypes.add('superover');
      else if (/cricketv|5\s*five|ball\s*by\s*ball/i.test(title)) casinoTypes.add(cType || gameType || 'cricketv3');
      if (cType && isCasinoType(cType)) casinoTypes.add(cType);
      if (isCasinoType(gameType) || isCasinoType(bet.marketName) || isCasinoType(bet.matchName)) {
        casinoTypes.add(String((isCasinoType(gameType) ? gameType : bet.matchName) || '').trim());
      } else if (!casinoTypes.size || (!isCasinoType(cType) && !/super\s*over|cricketv/i.test(title))) {
        const sportKey = sportKeyForBet(bet);
        if (sportKey) sportIds.add(JSON.stringify(sportKey));
      }
    });

    const withTimeout = (p, ms = 4000) => Promise.race([
      p,
      new Promise((_, rej) => setTimeout(() => rej(new Error('settle timeout')), ms)),
    ]);

    for (const gameType of casinoTypes) {
      if (!gameType) continue;
      try {
        const json = await withTimeout(
          proxyUserCasinoApi('api/front/casino/lastresults2', { gType: gameType, type: gameType })
        );
        // proxy may settle results shape itself; also settle explicitly from payload.
        if (json && json.data) {
          const done = await settleFromAnyPayload(json.data, { gameType });
          settled += Number(done && done.settled) || 0;
        }
        settled += Number(json && json._settled) || 0;
        const live = await withTimeout(
          proxyUserCasinoApi('api/front/casino/data2', { gType: gameType, type: gameType })
        );
        const liveData = live && live.data;
        if (liveData && (liveData.t2 || liveData.sub)) {
          const doneLive = await settleFromAnyPayload(liveData, { gameType });
          settled += Number(doneLive && doneLive.settled) || 0;
        }
      } catch (_) {}
    }
    const teenMids = new Map();
    open.forEach((bet) => {
      const info = betInfo(bet);
      const gameType = String(info.cType || info.gameType || bet.matchName || bet.eventId || '').trim();
      const mid = String(bet.marketId || '');
      if (!mid || !(/teen20/i.test(gameType) || /^abj$/i.test(gameType) || /^goal2?$/i.test(gameType) || /^(superover\d*|cricketv3)$/i.test(gameType))) return;
      teenMids.set(mid, gameType);
    });
    const teenResults = [];
    for (const [mid, gameType] of teenMids) {
      try {
        const row = await withTimeout(teen20RoundResult(gameType, mid), 5000);
        if (row) teenResults.push(row);
      } catch (_) {}
    }
    if (teenResults.length) {
      try {
        const doneTeen = await settleFromAnyPayload(teenResults);
        settled += Number(doneTeen && doneTeen.settled) || 0;
      } catch (err) {
        console.error('[teen20 settle]', err.message);
      }
    }
    for (const raw of sportIds) {
      let sportKey = null;
      try { sportKey = JSON.parse(raw); } catch (_) { sportKey = { gmid: raw, etid: '' }; }
      const gmid = sportKey && sportKey.gmid;
      if (!gmid || isCasinoType(gmid)) continue;
      let markets = null;
      let bookKnown = false;
      try {
        const { resolveSportGameData } = require('./casino-live');
        const json = await withTimeout(resolveSportGameData({
          gmid,
          gid: gmid,
          etid: sportKey.etid || undefined,
          m: 1,
          fresh: true,
        }), 8000);
        if (json && Array.isArray(json.data)) {
          markets = json.data;
          // A listed book is known. An empty book counts only when the feed
          // said the match is gone. A timeout must not look like a result.
          bookKnown = markets.length > 0 || json.bookKnown === true;
        }
        if (markets && markets.length) {
          const done = await settleFromAnyPayload(markets, { gameType: gmid });
          settled += Number(done && done.settled) || 0;
        }
      } catch (_) {}
      try {
        const doneFancy = await withTimeout(
          settleCompletedSessionOvers(username, gmid, sportKey.eventName),
          8000
        );
        settled += Number(doneFancy && doneFancy.settled) || 0;
      } catch (err) {
        console.error('[session settle]', err.message);
      }
      if (bookKnown && !matchOddsStillListed(markets)) {
        try {
          const { cricketMatchResult } = require('./cricket-result');
          const card = await withTimeout(cricketMatchResult(gmid), 8000);
          const named = card && sameEventName(card.eventName, sportKey.eventName);
          const abandoned = named && /ABANDON|CANCEL|NO RESULT|NO_RESULT|POSTPON/.test(`${card.result} ${card.resultText} ${card.event}`);
          if (named && scoreboardDecisive(card)) {
            const doneCard = await settleFromAnyPayload([{
              mid: `mo:${gmid}`,
              gmid,
              matchId: gmid,
              nat: card.winner,
              winnat: card.winner,
              result: card.result,
              resultText: card.tied ? `${card.resultText} tied` : card.resultText,
              marketName: 'Match Odds',
              source: 'scoreboard',
            }]);
            settled += Number(doneCard && doneCard.settled) || 0;
          } else if (abandoned) {
            await voidUnusableSportBets(username, gmid);
          }
        } catch (_) {}
      }
      if (providerUnreachable()) continue;
      try {
        const declared = await withTimeout(declaredMatchResult(gmid, sportKey.etid, sportKey.eventName), 15000);
        if (declared) {
          const doneResult = await settleFromAnyPayload([declared]);
          settled += Number(doneResult && doneResult.settled) || 0;
        } else if (!providerUnreachable() && await withTimeout(matchResultAbandoned(gmid, sportKey.etid, sportKey.eventName), 15000)) {
          await voidUnusableSportBets(username, gmid);
        }
      } catch (_) {}
    }
    try {
      const ids = open.flatMap((bet) => [bet.marketId, bet.matchId, bet.eventId]);
      const stored = storedResultsFor(ids);
      if (stored.length) {
        const doneStored = await settleFromAnyPayload(stored);
        settled += Number(doneStored && doneStored.settled) || 0;
      }
    } catch (_) {}
    try {
      const admin = await settleFromAnyPayload({}, { includeAdmin: true });
      settled += Number(admin && admin.settled) || 0;
    } catch (_) {}
    return { settled };
  })().finally(() => {
    settleInFlight.delete(key);
  });

  settleInFlight.set(key, work);
  return work;
}

async function voidOpenBetsForMarket(username, marketId, selectionType, betId) {
  if (!username) return { voided: 0 };
  const mid = String(marketId || '');
  const selection = String(selectionType || 'all');
  const onlyId = betId != null && String(betId) !== '' ? String(betId) : '';
  let voided = 0;
  const pool = getPool();
  if (pool && mid) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const sql = onlyId
        ? `SELECT id, potentialLoss, data FROM bets WHERE username = ? AND status = 'open' AND marketId = ? AND id = ? FOR UPDATE`
        : selection === 'all'
          ? `SELECT id, potentialLoss, data FROM bets WHERE username = ? AND status = 'open' AND marketId = ? FOR UPDATE`
          : `SELECT id, potentialLoss, data FROM bets WHERE username = ? AND status = 'open' AND marketId = ? AND selectionId = ? FOR UPDATE`;
      const params = onlyId ? [username, mid, onlyId] : selection === 'all' ? [username, mid] : [username, mid, selection];
      const [rows] = await conn.execute(sql, params);
      let claw = 0;
      for (const row of rows) {
        let info = {};
        try { info = JSON.parse(row.data || '{}'); } catch (_) {}
        await conn.execute(
          `UPDATE bets SET status = 'void', pnl = 0, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
          [row.id]
        );
        voided += 1;
        if (info.source === 'local') continue;
        claw = round2(claw + Number(info.cashoutPrepaid || 0));
      }
      if (rows.length) {
        const open = await loadOpenBets(conn, username);
        await conn.execute(
          'UPDATE users SET balance = balance - ?, exposure = ? WHERE username = ?',
          [claw, exposureOf(open), username]
        );
      }
      await conn.commit();
    } catch (err) {
      try { await conn.rollback(); } catch (_) {}
      throw err;
    } finally {
      conn.release();
    }
  }
  let changed = false;
  (db.getBets() || []).forEach((bet) => {
    if (bet.username !== username || bet.status !== 'open') return;
    if (mid && String(bet.marketId || '') !== mid) return;
    if (onlyId && String(bet.id) !== onlyId) return;
    if (!onlyId && selection !== 'all' && String(bet.selectionId || '') !== selection) return;
    const acc = db.findAccount(username);
    if (acc && bet.data) acc.balance = round2((acc.balance || 0) - round2(bet.data.cashoutPrepaid || 0));
    bet.status = 'void';
    voided += 1;
    changed = true;
  });
  if (changed) {
    const acc = db.findAccount(username);
    if (acc) {
      const open = (db.getBets() || [])
        .filter((row) => String(row.username) === String(username) && row.status === 'open')
        .map(bookBetFromRow);
      acc.exposure = exposureOf(open);
    }
    db.save();
  }
  return { voided };
}

async function countOpenBets(username) {
  if (!username) return 0;
  let count = 0;
  const pool = getPool();
  if (pool) {
    const [rows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM bets WHERE username = ? AND status = 'open'`,
      [username]
    );
    count += Number(rows[0] && rows[0].c) || 0;
  }
  count += (db.getBets() || []).filter((bet) => bet.username === username && bet.status === 'open').length;
  return count;
}

let sweepInFlight = null;
async function settleAllOpenBets() {
  if (sweepInFlight) return sweepInFlight;
  sweepInFlight = (async () => {
    const names = new Set();
    const pool = getPool();
    if (pool) {
      const [rows] = await pool.execute(`SELECT DISTINCT username FROM bets WHERE status = 'open'`);
      rows.forEach((row) => { if (row.username) names.add(row.username); });
    }
    (db.getBets() || []).forEach((bet) => {
      if (bet.status === 'open' && bet.username) names.add(bet.username);
    });
    let settled = 0;
    for (const name of names) {
      try {
        const done = await settleOpenBetsForUser(name);
        settled += Number(done && done.settled) || 0;
      } catch (err) {
        console.error('[settlement]', name, err.message);
      }
    }
    return { settled, users: names.size };
  })().finally(() => {
    sweepInFlight = null;
  });
  return sweepInFlight;
}

async function adminCloseBet(betId, action) {
  const pool = getPool();
  if (!pool) return { ok: false, msg: 'Database is not configured' };
  const mode = String(action || '').toLowerCase();
  if (!['settle', 'won', 'lost', 'void'].includes(mode)) {
    return { ok: false, msg: 'Unknown action' };
  }

  const conn = await pool.getConnection();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    conn.release();
  };
  try {
    await conn.beginTransaction();
    const [bets] = await conn.execute('SELECT * FROM bets WHERE id = ? FOR UPDATE', [betId]);
    const bet = bets[0];
    if (!bet) {
      await conn.rollback();
      return { ok: false, msg: 'Bet not found' };
    }
    if (String(bet.status) !== 'open') {
      await conn.rollback();
      return { ok: false, msg: `Bet is already ${bet.status}` };
    }

    if (mode === 'settle') {
      await conn.rollback();
      release();
      await settleOpenBetsForUser(bet.username);
      const [again] = await pool.execute('SELECT status FROM bets WHERE id = ?', [betId]);
      const status = again[0] && again[0].status;
      if (status && status !== 'open') return { ok: true, msg: `Settled as ${status}` };
      return { ok: false, msg: 'No result is available yet. Use Won, Lost or Void.' };
    }

    if (mode === 'void') {
      let prevData = {};
      try { prevData = JSON.parse(bet.data || '{}'); } catch (_) { prevData = {}; }
      const exposureOnly = prevData.walletModel === 'exposure';
      const prepaid = round2(prevData.cashoutPrepaid || 0);
      const [updated] = await conn.execute(
        `UPDATE bets SET status = 'void', pnl = 0, data = ?, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
        [JSON.stringify({ ...prevData, voidReason: 'admin', settledAt: new Date().toISOString() }), bet.id]
      );
      if (!updated || !updated.affectedRows) {
        await conn.rollback();
        return { ok: false, msg: 'Bet is already closed' };
      }
      const [users] = await conn.execute(
        'SELECT id, username, balance FROM users WHERE username = ? LIMIT 1 FOR UPDATE',
        [bet.username]
      );
      const user = users[0];
      if (user) {
        const remaining = await loadOpenBets(conn, bet.username);
        const before = round2(user.balance);
        let after = before;
        if (!exposureOnly) after = round2(after + Number(bet.stake || 0));
        after = round2(after - prepaid);
        await conn.execute(
          'UPDATE users SET balance = ?, exposure = ? WHERE id = ?',
          [after, exposureOf(remaining), user.id]
        );
        await writeTransaction(conn, {
          userId: user.id,
          username: bet.username,
          type: 'void',
          amount: Math.abs(round2(after - before)),
          before,
          after,
          remarks: `Voided ${bet.matchName || ''} ${bet.marketName || ''} ${bet.selectionName || ''}`.trim(),
          extra: { betId: bet.id, walletModel: prevData.walletModel || 'legacy', source: 'admin' },
        });
      }
      await conn.commit();
      return { ok: true, msg: 'Bet voided and exposure cleared' };
    }

    const settled = await settleMysqlBet(conn, bet, mode === 'won', { source: 'admin', nat: mode });
    if (!settled || !settled.ok) {
      await conn.rollback();
      return { ok: false, msg: 'Bet could not be settled' };
    }
    await conn.commit();
    return { ok: true, msg: mode === 'won' ? 'Marked won' : 'Marked lost' };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    return { ok: false, msg: err.message || 'Unable to settle' };
  } finally {
    release();
  }
}

async function repeatCasinoBet(user, body) {
  const mid = String((body && (body.mid || body.marketId)) || '');
  if (!user || !mid) return { ok: false, msg: 'No bet to repeat' };
  const pool = getPool();
  let bet = null;
  if (pool) {
    const [rows] = await pool.execute(
      `SELECT * FROM bets WHERE username = ? AND marketId = ? ORDER BY id DESC LIMIT 1`,
      [user.username || user.uname, mid]
    );
    bet = rows && rows[0];
  }
  if (!bet) {
    bet = (db.getBets() || []).slice().reverse().find((row) => (
      row.username === (user.username || user.uname) && String(row.marketId || '') === mid
    ));
  }
  if (!bet) return { ok: false, msg: 'No bet to repeat' };
  let info = {};
  try { info = typeof bet.data === 'string' ? JSON.parse(bet.data || '{}') : (bet.data || {}); } catch (_) {}
  return placeUserBet(user, {
    amount: bet.stake,
    uRate: bet.odds,
    betType: bet.betType || 'back',
    gameType: info.gameType || info.cType || body.gtype,
    cType: info.cType || body.gtype,
    gType: info.gType || '',
    subType: bet.marketName,
    marketName: bet.marketName,
    nation: bet.selectionName || bet.selection,
    marketId: bet.marketId,
    sectionId: bet.selectionId,
    gameId: bet.eventId,
    matchId: bet.matchId,
    min: info.min,
    max: info.max,
    size: info.size,
  });
}

module.exports = {
  placeUserBet,
  repeatCasinoBet,
  quoteWallet,
  exposureOf,
  marketBook,
  settleFromCasinoResults,
  settleFromAnyPayload,
  settleOpenBetsForUser,
  settleStoredForUser,
  settleAllOpenBets,
  countOpenBets,
  voidOpenBetsForUser,
  voidOpenBetsForMarket,
  settleMysqlBet,
  adminCloseBet,
  didBetWin,
  parseBetRequest,
  isCasinoType,
};
