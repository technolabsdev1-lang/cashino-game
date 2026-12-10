const fs = require('fs');
const path = require('path');
const { DATA_DIR, REMOTE_GAME_API, REMOTE_ORIGIN, REMOTE_REFERER } = require('./config');
const { encryptRemotePayload, decryptRemotePayload, decryptPayload } = require('./crypto');
const {
  CASINO_VARIANT_CATALOG,
  normalizeCasinoGames,
  unwrapCasinoPayload,
  mapVariantCasinoGames,
  extractCasinoList,
  formatCasinoTableList,
  gidsForCasinoTab,
  variantTypeForTab,
  pickCasinoGid,
} = require('./casino');

const CASINO_TABLE_CACHE = path.join(DATA_DIR, 'casino-tablelist.json');

function loadSnapshotCasinoList() {
  const files = [
    path.join(DATA_DIR, 'casino', 'tablelist.html'),
    path.join(DATA_DIR, 'getcasinotablelist.html'),
  ];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const inner = typeof parsed.data === 'string' ? decryptPayload(parsed.data) : parsed;
      const list = extractCasinoList(inner);
      if (list.length) return list;
    } catch (_) {}
  }
  return [];
}

function loadCachedCasinoList() {
  try {
    const raw = JSON.parse(fs.readFileSync(CASINO_TABLE_CACHE, 'utf8'));
    const list = extractCasinoList(raw);
    if (list.length) return list;
  } catch (_) {}
  return loadSnapshotCasinoList();
}

function saveCachedCasinoList(list) {
  if (!Array.isArray(list) || !list.length) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CASINO_TABLE_CACHE, JSON.stringify({ t1: list }));
  } catch (_) {}
}

async function loadCasinoTableList(apiPath, reqPayload, reqHeaders) {
  const bare = String(apiPath || '').replace(/\/+$/, '');
  const asArray = bare === 'casino/tablelist';
  const gmid = Number(reqPayload?.gmid || reqPayload?.type || 0);
  const variantType = variantTypeForTab(gmid) || (CASINO_VARIANT_CATALOG[gmid] ? gmid : 0);

  let list = [];
  if (variantType) {
    list = mapVariantCasinoGames([], variantType);
  } else {
    try {
      const remote = await proxyGameApi(bare, reqPayload || { gmid: 35 }, reqHeaders || {});
      list = extractCasinoList(remote);
      if (list.length) saveCachedCasinoList(list);
    } catch (err) {
      console.error('[casino-tablelist]', err.message);
    }
    if (!list.length) list = loadCachedCasinoList();
  }

  const allowed = gidsForCasinoTab(gmid);
  if (allowed) {
    const byGid = new Map();
    list.forEach((game) => {
      const gid = pickCasinoGid(game);
      if (gid && !byGid.has(gid)) byGid.set(gid, game);
    });
    list = allowed.map((gid, index) => {
      const found = byGid.get(gid);
      if (found) return found;
      return {
        gid,
        gmid: gid,
        gtype: gid,
        gname: gid,
        imgpath: `${gid}.jpg`,
        srno: index + 1,
        tabno: 6,
      };
    });
  }
  return formatCasinoTableList(list, { asArray });
}

function isGameApi(apiPath) {
  const p = String(apiPath || '').replace(/\/+$/, '');
  if (!p || p.includes('..') || p.includes('\\') || p.includes('\0')) return false;
  return (
    p === 'getcasinotablelist' ||
    p === 'casinolist' ||
    p === 'acccasinolist' ||
    p === 'sportlist' ||
    p === 'gametypelist' ||
    p === 'fixturedata2' ||
    p === 'getmid' ||
    p === 'worli3calendar' ||
    p === 'accstatepopup' ||
    p.startsWith('game/') ||
    p.startsWith('casino/') ||
    p.startsWith('vcasino/') ||
    p.startsWith('h_p/casino/') ||
    p.startsWith('h_p/game/') ||
    p.startsWith('m_p/game/') ||
    p.startsWith('report/casino') ||
    p.startsWith('report/marketanalysis')
  );
}

function mapGameApiPath(apiPath) {
  const p = String(apiPath || '').replace(/\/+$/, '');
  const map = {
    getcasinotablelist: { path: '/front/casino/tablelist', method: 'POST', shape: 't1' },
    'casino/tablelist': { path: '/front/casino/tablelist', method: 'POST', shape: 't1Array' },
    casinolist: { path: '/front/casino/alllist', method: 'POST', shape: 't1' },
    acccasinolist: { path: '/front/casino/alllist', method: 'POST', shape: 't1' },
    'casino/tablist': { path: '/front/casino/alllist', method: 'POST', shape: 't1Array' },
    sportlist: { path: '/front/tablist', method: 'POST', shape: 'sportlist' },
    fixturedata2: { path: '/front/highlighthomePrivate', method: 'POST', shape: 'passthrough' },
    'casino/lastresults2': { path: '/front/casino/lastresults2', method: 'POST', shape: 'casinoResults' },
    'vcasino/lastresults2': { path: '/front/casino/lastresults2', method: 'POST', shape: 'casinoResults' },
    'report/casinoresult': { path: '/report/casinoresult', method: 'POST', shape: 'casinoResultReport' },
    casinoresults: { path: '/front/casinoresults', method: 'POST', shape: 'casinoResultReport' },
    accstatepopup: { path: '/front/accstatepopup', method: 'POST', shape: 'accstatepopup' },
    'h_p/casino/data2': { path: '/front/casino/data2', method: 'POST', shape: 'casinoLive' },
    'vcasino/data2': { path: '/front/casino/data2', method: 'POST', shape: 'casinoLive' },
    'h_p/casino/book': { path: '/front/casino/book', method: 'POST', shape: 'casinoBook' },
    'vcasino/book': { path: '/front/casino/book', method: 'POST', shape: 'casinoBook' },
    'h_p/casino/tabdata': { path: '/front/casino/tabdata', method: 'POST', shape: 't1Array' },
    'vcasino/list': { path: '/front/casino/alllist', method: 'POST', shape: 't1' },
    'report/casino': { path: '/front/casino/alllist', method: 'POST', shape: 't1Array' },
  };
  if (map[p]) return map[p];

  if (p.startsWith('casino/') || p.startsWith('vcasino/')) {
    return { path: `/front/${p.replace(/^v/, '')}`, method: 'POST', shape: 'passthrough' };
  }
  if (p.startsWith('h_p/casino/')) {
    const rest = p.replace(/^h_p\//, '');
    return { path: `/front/${rest}`, method: 'POST', shape: 'passthrough' };
  }
  if (p.startsWith('h_p/game/')) {
    return { path: `/${p}`, method: 'POST', shape: 'passthrough', tryFront: true };
  }
  if (p.startsWith('game/')) {
    return { path: `/${p}`, method: 'POST', shape: 'passthrough', tryFront: true };
  }

  return { path: `/${p}`, method: 'POST', shape: 'passthrough' };
}

function shapeGameResponse(remoteJson, shape, shapeMeta = {}) {
  const raw = remoteJson && typeof remoteJson === 'object' ? remoteJson : {};
  const inner = raw.data !== undefined ? raw.data : raw;

  if (shape === 't1') {
    const t1 = normalizeCasinoGames(inner?.t1 || (Array.isArray(inner) ? inner : []));
    return { status: 200, success: true, msg: 'success', data: { t1 } };
  }
  if (shape === 't1Array') {
    const rawList = inner?.t1 || (Array.isArray(inner) ? inner : []);
    const t1 = mapVariantCasinoGames(rawList, shapeMeta?.variantType);
    return { status: 200, success: true, msg: 'success', data: t1 };
  }
  if (shape === 'dataObject') {
    if (inner && Array.isArray(inner.t1)) {
      return {
        status: 200,
        success: true,
        msg: 'success',
        data: { ...inner, t1: normalizeCasinoGames(inner.t1) },
      };
    }
    return { status: 200, success: true, msg: 'success', data: inner };
  }
  if (shape === 'sportlist') {
    const list = Array.isArray(inner) ? inner : inner?.t1 || [];
    const t1 = list.map((s, idx) => ({
      sid: s.eid ?? s.sid ?? idx,
      sname: s.ename ?? s.sname ?? s.name ?? '',
      oid: s.oid ?? s.eid ?? idx,
      ...s,
    }));
    return { status: 200, success: true, msg: 'success', data: { t1 } };
  }
  if (shape === 'casinoResultReport') {
    const rows = [];
    const inner = unwrapCasinoPayload(raw) || {};
    const list = Array.isArray(inner) ? inner
      : Array.isArray(inner.res) ? inner.res
      : Array.isArray(inner.t1) ? inner.t1
      : Array.isArray(inner.data) ? inner.data
      : [];
    list.forEach((row) => {
      if (!row || typeof row !== 'object') return;
      rows.push({
        ...row,
        mid: row.mid || row.rid || row.roundId || row.marketId || '',
        nat: row.nat || row.winnat || row.win || row.result || row.rdesc || row.r || '',
      });
    });
    return { status: 200, success: true, msg: 'success', data: rows.filter((row) => row.mid) };
  }
  if (shape === 'casinoLive') {
    const live = unwrapCasinoPayload(raw);
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: live && typeof live === 'object' ? live : {},
    };
  }
  if (shape === 'casinoResults') {
    const results = unwrapCasinoPayload(raw) || {};
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: {
        res: Array.isArray(results.res) ? results.res : [],
        res1: results.res1 || results.g || null,
        g: results.g || results.res1 || null,
      },
    };
  }
  if (shape === 'accstatepopup') {
    const inner = unwrapCasinoPayload(raw) || {};
    const t1 = inner.t1 && typeof inner.t1 === 'object' ? inner.t1 : inner;
    const t2 = Array.isArray(inner.t2) ? inner.t2 : [];
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: {
        t1: t1 && typeof t1 === 'object' && !Array.isArray(t1) ? t1 : {},
        t2,
      },
    };
  }
  if (shape === 'casinoBook') {
    const book = unwrapCasinoPayload(raw) || {};
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: {
        bet: book.bet || [],
        fancy: book.fancy || book.fan || [],
        ...book,
      },
    };
  }

  if (raw.status != null) return raw;
  return { status: 200, success: true, msg: 'success', data: inner };
}

async function proxyGameApi(apiPath, reqBody, reqHeaders) {
  const mapping = mapGameApiPath(apiPath);
  const candidates = [mapping.path];
  if (mapping.tryFront && !mapping.path.startsWith('/front/')) {
    candidates.push(`/front${mapping.path.startsWith('/') ? '' : '/'}${mapping.path.replace(/^\//, '')}`);
  }

  const body = { ...(reqBody || {}) };
  if (mapping.shape === 'casinoResultReport') {
    const { loadCasinoResultReport } = require('../../lib/casino-live');
    return loadCasinoResultReport({
      ...body,
      type: body.type || body.gtype || body.gType,
      gtype: body.gtype || body.type || body.gType,
      dateFrom: body.dateFrom || body.dt,
      dt: body.dt || body.dateFrom,
    });
  }
  const gameType = body.type || body.gType || body.gtype || (apiPath === 'accstatepopup' ? '' : (body.gmid || body.gid));
  if (gameType && apiPath !== 'accstatepopup' && mapping.shape !== 'casinoResults') {
    body.type = body.type || gameType;
    body.gType = body.gType || body.gtype || gameType;
    body.gmid = body.gmid || gameType;
  }
  if (apiPath === 'accstatepopup') {
    body.gtype = body.gtype || body.gType || body.type;
    body.dtype = body.dtype || body.dType || 'cs';
    if (body.gmid === undefined || body.gmid === null || body.gmid === '') body.gmid = 0;
  }

  const variantType = Number(body.gmid || body.type || 0);
  const shapeMeta = {
    variantType: CASINO_VARIANT_CATALOG[variantType] ? variantType : undefined,
  };

  if (
    (apiPath === 'casino/tablelist' || apiPath === 'getcasinotablelist') &&
    CASINO_VARIANT_CATALOG[variantType]
  ) {
    body.gmid = 35;
    body.type = 35;
  }

  let lastError;
  for (const remotePath of candidates) {
    let url = `${REMOTE_GAME_API.replace(/\/$/, '')}${remotePath}`;
    if (remotePath.includes('/casino/data2') && gameType) {
      url += (url.includes('?') ? '&' : '?') + 'gType=' + encodeURIComponent(String(gameType));
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      const res = await fetch(url, {
        method: mapping.method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/plain, */*',
          'User-Agent':
            reqHeaders['user-agent'] || 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
          Origin: REMOTE_ORIGIN,
          Referer: REMOTE_REFERER,
          ...(reqHeaders.authorization ? { Authorization: reqHeaders.authorization } : {}),
        },
        body: JSON.stringify({ Payload: encryptRemotePayload(body) }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        lastError = new Error(`Invalid JSON from remote (${res.status})`);
        continue;
      }

      if (json && json.Payload) {
        const decrypted = decryptRemotePayload(json.Payload);
        if (decrypted) json = decrypted;
      }

      if (res.status >= 500) {
        lastError = new Error(`Remote ${res.status}`);
        continue;
      }
      if (res.status === 404) {
        lastError = new Error('Remote not found');
        continue;
      }
      if (res.status >= 400) {
        lastError = new Error(json?.message || `Remote ${res.status}`);
        continue;
      }

      return shapeGameResponse(json, mapping.shape, shapeMeta);
    } catch (err) {
      lastError = err;
    }
  }

  if (mapping.shape === 'casinoBook') {
    return shapeGameResponse({ data: { bet: [], fancy: [] } }, 'casinoBook');
  }

  throw lastError || new Error('Remote game API failed');
}

module.exports = { isGameApi, proxyGameApi, loadCasinoTableList };
