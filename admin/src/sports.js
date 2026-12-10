const fs = require('fs');
const path = require('path');
const CryptoJS = require('crypto-js');
const { SITE_DIR, DATA_DIR, ENC_KEY } = require('./config');
const { getPool } = require('./db');
const { loadSessionUser, isStaffActor, getDownlineUsernames, inSql } = require('./security');
const { panelDate } = require('./users');
const { excludeDemoBets } = require('./reports');
const { resolveSportGameDetail, resolveSportGameData, resolveSportTv } = require('../../lib/casino-live');

let treeDataCache = null;

function loadTreeData() {
  if (treeDataCache) return treeDataCache;
  const file = fs.existsSync(path.join(DATA_DIR, 'treedata.html'))
    ? path.join(DATA_DIR, 'treedata.html')
    : path.join(SITE_DIR, 'api', 'admin', 'treedata.html');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const payload = raw?.data
      ? JSON.parse(CryptoJS.AES.decrypt(raw.data, ENC_KEY).toString(CryptoJS.enc.Utf8))
      : raw;
    treeDataCache = payload?.data?.t1 || payload?.t1 || [];
  } catch (_) {
    treeDataCache = [];
  }
  return treeDataCache;
}

function findTreeEvent(gid) {
  const want = String(gid || '');
  let found = null;
  function walk(nodes, parent = null) {
    if (found || !nodes) return;
    for (const n of nodes) {
      if (String(n.gmid || n.gid || n.eid || '') === want) {
        found = { node: n, parent };
        return;
      }
      if (n.children) walk(n.children, n);
    }
  }
  walk(loadTreeData());
  return found;
}

function splitEventTeams(name) {
  const raw = String(name || 'Team A v Team B');
  const parts = raw.split(/\s+v(?:s\.?)?\s+/i).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) return [parts[0], parts[1]];
  return [raw || 'Team A', 'Team B'];
}

function buildSportGameDetail(reqPayload = {}) {
  const gid = Number(reqPayload.gid || reqPayload.gmid || 0);
  const etid = Number(reqPayload.etid || 4);
  const hit = findTreeEvent(gid);
  const name = hit?.node?.name || `Event ${gid}`;
  const parentCid = hit?.parent?.cid || hit?.parent?.gmid || 0;
  const isVirtualLeague =
    /virtual/i.test(hit?.parent?.name || '') || (etid === 4 && / XI|T10|\(e\)/i.test(name));

  return [
    {
      gmid: gid,
      gid,
      etid: Number(hit?.node?.etid || etid) || etid,
      cid: parentCid,
      ename: name,
      gname: name,
      m: 1,
      port: 0,
      gtv: 0,
      tv: 1,
      scard: 2,
      gtype: isVirtualLeague ? 'cricketv' : 'match',
      iplay: 1,
      oldgmid: String(gid),
      status: 1,
      visible: 1,
      iscc: hit?.node?.iscc ?? 0,
    },
  ];
}

function buildSportMarketList(reqPayload = {}) {
  const gid = Number(reqPayload.gid || reqPayload.gmid || 0);
  return {
    t1: [
      {
        mid: String(gid || '1'),
        mname: 'Match Odds',
        gmid: gid,
        gtype: 'match',
        status: 'OPEN',
        visible: 1,
      },
    ],
  };
}

function buildSportGameData(reqPayload = {}) {
  const gid = Number(reqPayload.gid || reqPayload.gmid || 0);
  const hit = findTreeEvent(gid);
  const name = hit?.node?.name || `Event ${gid}`;
  const [t1, t2] = splitEventTeams(name);
  const mid = String(reqPayload.mid || gid || '1');

  const runner = (nat, sno) => ({
    nat,
    sno,
    b1: '0',
    bs1: '0',
    l1: '0',
    ls1: '0',
    b2: '0',
    bs2: '0',
    l2: '0',
    ls2: '0',
    b3: '0',
    bs3: '0',
    l3: '0',
    ls3: '0',
    gstatus: '',
    status: '',
  });

  return [
    {
      gmid: gid,
      mid,
      mname: 'Match Odds',
      rem: '',
      gtype: 'match',
      status: 'OPEN',
      rc: 2,
      visible: 1,
      pid: 0,
      gscode: 0,
      maxb: 0,
      sno: 1,
      dtype: 1,
      ocnt: 2,
      m: Number(reqPayload.m || 1),
      max: 0,
      min: 0,
      biplay: 1,
      umaxbof: 0,
      boplay: 1,
      iplay: 1,
      btcnt: 0,
      company: 0,
      section: [runner(t1, 1), runner(t2, 2)],
    },
  ];
}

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

function normName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function betSides(row) {
  const stake = Math.abs(Number(row.stake || 0));
  const loss = Math.abs(Number(row.potentialLoss || 0)) || stake;
  const win = Math.abs(Number(row.potentialWin || 0));
  const lay = String(row.betType || '').toLowerCase().includes('lay');
  const profit = lay ? stake : (win > stake ? round2(win - stake) : 0);
  return { onHit: lay ? -loss : profit, onMiss: lay ? profit : -loss };
}

function betGtype(row, info) {
  const g = `${info.gType || ''} ${info.gameType || ''} ${row.marketName || ''}`.toLowerCase();
  if (/fancy|khado|meter|oddeven|normal|over run/.test(g)) return /odd/.test(g) ? 'oddeven' : 'fancy';
  if (/bookmaker|match1/.test(g)) return 'match1';
  return 'match';
}

function sectionHit(row, section) {
  if (row.selectionId && String(row.selectionId) === String(section.sid)) return true;
  const left = normName(row.selectionName);
  const right = normName(section.nat);
  return Boolean(left && right && left === right);
}

function betsForMarket(rows, market) {
  const byId = rows.filter((row) => row.marketId && String(row.marketId) === String(market.mid));
  if (byId.length) return byId;
  const name = normName(market.mname);
  if (!name) return [];
  return rows.filter((row) => normName(row.marketName) === name);
}

function sodaRow(row) {
  const info = parseJson(row.data);
  const gtype = betGtype(row, info);
  const btype = String(row.betType || 'back').toLowerCase().includes('lay') ? 'lay' : 'back';
  return {
    mname: row.marketName || 'Market',
    pdt: panelDate(row.createdAt),
    btype,
    gtype,
    uname: row.username,
    sname: row.selectionName || '',
    nat: row.selectionName || '',
    bhav: info.size || info.bhav || '',
    urate: row.odds,
    amt: Number(row.stake || 0),
    ip: info.ip || '',
    bdetail: info.browser || info.bdetail || '',
  };
}

async function loadEventBets(req, payload, gid) {
  const actor = await loadSessionUser(req, payload);
  if (!actor || !isStaffActor(actor)) return [];
  const db = await getPool();
  const names = await getDownlineUsernames(db, actor, { includeSelf: true });
  const where = [
    `LOWER(COALESCE(status,'')) IN ('open','unmatched','pending','void')`,
    excludeDemoBets('bets.username'),
  ];
  const params = [];
  const id = String(gid || '').trim();
  if (id) {
    where.push('(eventId = ? OR matchId = ?)');
    params.push(id, id);
  }
  if (names) {
    const listed = inSql(names);
    where.push(`username IN (${listed.sql})`);
    params.push(...listed.params);
  }
  const [rows] = await db.execute(
    `SELECT username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
            betType, odds, stake, potentialWin, potentialLoss, status, data, createdAt
     FROM bets
     WHERE ${where.join(' AND ')}
     ORDER BY createdAt DESC
     LIMIT 2000`,
    params
  );
  return rows;
}

function openRows(rows) {
  return rows.filter((row) => ['open', 'unmatched', 'pending'].includes(String(row.status || '').toLowerCase()));
}

function fancyBhav(row) {
  const info = parseJson(row.data);
  const size = Number(info.size || info.bhav || 0);
  return Number.isFinite(size) && size > 0 ? size : 100;
}

function fancyOutcome(row, runs) {
  const line = Number(row.odds);
  const stake = round2(Math.abs(Number(row.stake || 0)));
  const variable = round2((stake * fancyBhav(row)) / 100);
  const lay = String(row.betType || '').toLowerCase().includes('lay');
  const under = Number(runs) < line;
  if (lay) return under ? stake : round2(-variable);
  return under ? round2(-stake) : variable;
}

function fancyLadder(rows) {
  const lines = rows.map((row) => Number(row.odds)).filter((line) => Number.isFinite(line));
  if (!lines.length) return [];
  const start = Math.floor(Math.min(...lines)) - 1;
  const end = Math.floor(Math.max(...lines)) + 1;
  const ladder = [];
  for (let run = start; run <= end; run += 1) {
    ladder.push({
      run,
      amt: round2(rows.reduce((sum, row) => sum + fancyOutcome(row, run), 0)),
    });
  }
  return ladder;
}

function isLineMarket(market) {
  const kind = `${market.gtype || ''} ${market.mname || ''}`.toLowerCase();
  return /fancy|khado|meter|oddeven|normal|session/.test(kind);
}

function bookRows(rows, markets) {
  const books = [];
  const list = Array.isArray(markets) ? markets : [];
  for (const market of list) {
    const sections = Array.isArray(market.section) ? market.section : [];
    const bets = betsForMarket(rows, market);
    if (!sections.length || !bets.length) continue;
    // Fancy lines are separate markets that share one group. A bet on one
    // line must not be copied onto the other lines as a loss.
    const lineMarket = isLineMarket(market);
    for (const section of sections) {
      let book = 0;
      let used = false;
      for (const row of bets) {
        const hit = sectionHit(row, section);
        if (lineMarket) {
          if (!hit) continue;
          used = true;
          book += betSides(row).onHit;
          continue;
        }
        if (!sections.some((item) => sectionHit(row, item))) continue;
        used = true;
        const sides = betSides(row);
        book += hit ? sides.onHit : sides.onMiss;
      }
      if (used) books.push({ mid: market.mid, sid: section.sid, book: round2(book), uamt: 0 });
    }
  }
  return books;
}

function userBookPayload(rows, markets) {
  const active = openRows(rows);
  const matched = active.filter((row) => String(row.status || '').toLowerCase() !== 'unmatched').map(sodaRow);
  const unmatched = active.filter((row) => String(row.status || '').toLowerCase() === 'unmatched').map(sodaRow);
  const books = bookRows(active, markets);
  return { t1: books, t2: matched, t3: books, t4: unmatched };
}

function detailFromBets(rows, reqPayload) {
  const row = openRows(rows)[0] || rows[0];
  if (!row) return null;
  const gid = Number(reqPayload.gid || reqPayload.gmid || row.eventId || 0);
  return {
    status: 200,
    success: true,
    msg: 'success',
    data: [
      {
        gmid: gid,
        gid,
        etid: Number(reqPayload.etid || 4) || 4,
        cid: 0,
        cname: '',
        ename: row.matchName || `Event ${gid}`,
        gname: row.matchName || `Event ${gid}`,
        stime: panelDate(row.createdAt),
        m: 1,
        port: 0,
        gtv: 0,
        tv: 1,
        scard: Number(reqPayload.etid || 4) === 4 ? 1 : 2,
        gtype: 'match',
        iplay: 1,
        oldgmid: String(gid),
        status: 1,
        visible: 1,
        iscc: 0,
      },
    ],
  };
}

function marketsFromBets(rows, reqPayload) {
  const gid = Number(reqPayload.gid || reqPayload.gmid || 0);
  const groups = new Map();
  for (const row of openRows(rows)) {
    const info = parseJson(row.data);
    const key = String(row.marketId || row.marketName || 'market');
    if (!groups.has(key)) {
      const gtype = betGtype(row, info);
      groups.set(key, {
        gmid: gid,
        mid: row.marketId || key,
        mname: row.marketName || 'Market',
        gtype: gtype === 'fancy' ? 'fancy' : gtype,
        dtype: gtype === 'fancy' ? 6 : 4,
        status: 'OPEN',
        gscode: 1,
        visible: 1,
        rc: 0,
        min: 0,
        max: 0,
        section: new Map(),
      });
    }
    const market = groups.get(key);
    const sid = row.selectionId || row.selectionName;
    if (!market.section.has(String(sid))) {
      const odds = Number(row.odds || 0);
      market.section.set(String(sid), {
        nat: row.selectionName || 'Selection',
        sid,
        sno: market.section.size + 1,
        gstatus: 'ACTIVE',
        odds: [
          { odds, oname: 'back1', otype: 'back', tno: 0, size: 0 },
          { odds, oname: 'lay1', otype: 'lay', tno: 0, size: 0 },
        ],
      });
    }
  }
  const data = [...groups.values()].map((market) => ({
    ...market,
    rc: market.section.size,
    section: [...market.section.values()],
  }));
  return data.length ? { status: 200, success: true, msg: 'success', data } : null;
}

function allBookRows(rows, markets, mid) {
  const market = (markets || []).find((item) => String(item.mid) === String(mid))
    || (markets || []).find((item) => betsForMarket(rows, item).length);
  const sections = market && Array.isArray(market.section) ? market.section : [];
  const bets = market ? betsForMarket(openRows(rows), market) : openRows(rows);
  const byUser = new Map();
  for (const row of bets) {
    if (!byUser.has(row.username)) byUser.set(row.username, []);
    byUser.get(row.username).push(row);
  }
  const names = sections.length
    ? sections.map((section) => section.nat)
    : [...new Set(bets.map((row) => row.selectionName).filter(Boolean))];
  const lineMarket = market ? isLineMarket(market) : false;
  return [...byUser.entries()].map(([username, userBets]) => {
    const node = {
      userid: username,
      subid: '0',
      levelno: 1,
      Username: username,
    };
    for (const name of names) {
      let book = 0;
      const runners = sections.length ? sections : names.map((nat) => ({ nat, sid: nat }));
      for (const row of userBets) {
        const hit = runners.find((section) => section.nat === name);
        const onThis = hit && sectionHit(row, hit);
        if (lineMarket) {
          if (!onThis) continue;
          book += betSides(row).onHit;
          continue;
        }
        if (!runners.some((section) => sectionHit(row, section))) continue;
        const sides = betSides(row);
        book += onThis ? sides.onHit : sides.onMiss;
      }
      node[name] = round2(book);
    }
    return node;
  });
}

async function liveMarkets(reqPayload) {
  try {
    const live = await resolveSportGameData(reqPayload);
    if (live && Array.isArray(live.data) && live.data.length) return live.data;
  } catch (_) {}
  return [];
}

async function handleSportGameApi(apiPath, reqPayload = {}, req) {
  const p = String(apiPath || '').replace(/\/+$/, '');
  const gid = reqPayload.gid || reqPayload.gmid || 0;

  if (p === 'game/gameDetailPrivate' || p === 'game/gamedetailprivate') {
    try {
      const live = await resolveSportGameDetail(reqPayload);
      if (live && Array.isArray(live.data) && live.data.length) {
        if (Number(reqPayload.etid || live.data[0].etid || 0) === 4) {
          live.data.forEach((row) => {
            if (row && typeof row === 'object') row.tv = 1;
          });
        }
        return live;
      }
    } catch (_) {}
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    return detailFromBets(rows, reqPayload) || {
      status: 200,
      success: true,
      msg: 'success',
      data: buildSportGameDetail(reqPayload),
    };
  }
  if (p === 'game/marketlist') {
    const markets = await liveMarkets(reqPayload);
    const data = markets.length
      ? markets
      : ((req && marketsFromBets(await loadEventBets(req, reqPayload, gid).catch(() => []), reqPayload)) || {}).data || [];
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: {
        t1: (Array.isArray(data) ? data : []).map((market) => ({
          mid: market.mid,
          mname: market.mname,
          gmid: market.gmid || gid,
          gtype: market.gtype || 'match',
          status: market.status || 'OPEN',
          visible: 1,
        })),
      },
    };
  }
  if (
    p === 'h_p/game/gameDataPrivate' ||
    p === 'game/gameDataPrivate' ||
    p === 'h_p/game/gamedataprivate'
  ) {
    try {
      const live = await resolveSportGameData(reqPayload);
      if (live && Array.isArray(live.data) && live.data.length) return live;
    } catch (_) {}
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    return marketsFromBets(rows, reqPayload) || {
      status: 200,
      success: true,
      msg: 'success',
      data: buildSportGameData(reqPayload),
    };
  }
  if (p === 'h_p/game/getcricketvdata2' || p === 'game/getcricketvdata2') {
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: { t1: { card: '', ft: 30, lt: 0, mid: reqPayload.gmid || reqPayload.gid || 0 } },
    };
  }
  if (p === 'game/buttonlistmst' || p === 'game/buttonlistmstcs') {
    return {
      status: 200,
      success: true,
      msg: 'Success',
      data: { t1: [{ brate: 1, bratemin: 1, bratemul: 1 }] },
    };
  }
  if (p === 'm_p/game/userbook' || p === 'game/userbook') {
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    const markets = await liveMarkets(reqPayload);
    const book = userBookPayload(rows, markets.length ? markets : (marketsFromBets(rows, reqPayload) || {}).data || []);
    return { status: 200, success: true, msg: 'success', data: book };
  }
  if (p === 'game/getbetmarketlist') {
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    const seen = new Map();
    for (const row of openRows(rows)) {
      const mid = row.marketId || row.marketName;
      if (!seen.has(String(mid))) seen.set(String(mid), { mid, mname: row.marketName || 'Market' });
    }
    return { status: 200, success: true, msg: 'success', data: { t1: [...seen.values()] } };
  }
  if (p === 'game/getmarketbets') {
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    const mid = String(reqPayload.mid || '');
    const kind = String(reqPayload.type || 'matched').toLowerCase();
    const list = rows.filter((row) => {
      if (mid && String(row.marketId || row.marketName) !== mid) return false;
      const status = String(row.status || '').toLowerCase();
      if (kind === 'unmatched') return status === 'unmatched';
      if (kind === 'deleted') return status === 'void';
      return status === 'open' || status === 'pending';
    });
    return { status: 200, success: true, msg: 'success', data: { t1: list.map(sodaRow) } };
  }
  if (p === 'game/fancybookdata' || p === 'h_p/game/fancybookdata' || p === 'm_p/game/fancybookdata') {
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    const mid = String(reqPayload.mid || '');
    const sid = String(reqPayload.sid || '');
    const matched = openRows(rows).filter((row) => {
      if (String(row.status || '').toLowerCase() === 'unmatched') return false;
      if (mid && String(row.marketId || '') !== mid) return false;
      if (sid && String(row.selectionId || '') !== sid) return false;
      return true;
    });
    return { status: 200, success: true, msg: 'Success', data: fancyLadder(matched) };
  }
  if (p === 'game/allbook') {
    const rows = req ? await loadEventBets(req, reqPayload, gid).catch(() => []) : [];
    const markets = await liveMarkets(reqPayload);
    const source = markets.length ? markets : (marketsFromBets(rows, reqPayload) || {}).data || [];
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: { t1: allBookRows(rows, source, reqPayload.mid) },
    };
  }
  if (p === 'game/tv') {
    const id = String(gid || '').replace(/[^\d]/g, '');
    try {
      const live = await resolveSportTv({
        gmid: id || gid,
        gid: id || gid,
        etid: reqPayload.etid,
        cid: reqPayload.cid,
      });
      if (live && live.data && live.data.url) return live;
    } catch (_) {}
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: { url: id ? `/sporttv/${id}?id=${id}` : '' },
    };
  }
  return null;
}

module.exports = { handleSportGameApi, loadTreeData };
