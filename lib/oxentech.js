/**
 * Oxentech Seamless Wallet & Game Launch Integration Module
 * API Specification: https://api.oxentech.asia
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const crypto = require('crypto');
const db = require('../db');
const { getPool } = require('./mysql');

const CATALOG_FILE = path.join(__dirname, '..', 'data', 'slots-catalog.json');

const OX_CONFIG = {
  API_URL: (config.OXENTECH && config.OXENTECH.API_URL) || process.env.OXENTECH_API_URL || 'https://api.oxentech.asia',
  RESELLER_ID: Number((config.OXENTECH && config.OXENTECH.RESELLER_ID) || process.env.OXENTECH_RESELLER_ID || 225),
  API_TOKEN: (config.OXENTECH && config.OXENTECH.API_TOKEN) || process.env.OXENTECH_API_TOKEN || '0a649b77e5079d56b631ea3dbb061a981e',
  SECRET_KEY: (config.OXENTECH && config.OXENTECH.SECRET_KEY) || process.env.OXENTECH_SECRET_KEY || '019d5cd2613cd4ac344a72621b2eb3fde08',
  PREFIX: (config.OXENTECH && config.OXENTECH.PREFIX) || process.env.OXENTECH_PREFIX || 'fft85093952',
  MODE: (config.OXENTECH && config.OXENTECH.MODE) || process.env.OXENTECH_MODE || 'seamless',
  CURRENCY: (config.OXENTECH && config.OXENTECH.CURRENCY) || process.env.OXENTECH_CURRENCY || 'INR',
  HOME_URL: (config.OXENTECH && config.OXENTECH.HOME_URL) || process.env.OXENTECH_HOME_URL || 'https://phbjl.com',
};

/**
 * Load slot catalog from JSON file
 */
function loadCatalog() {
  try {
    if (fs.existsSync(CATALOG_FILE)) {
      const content = fs.readFileSync(CATALOG_FILE, 'utf8');
      return JSON.parse(content);
    }
  } catch (err) {
    console.error('[Oxentech] Error loading catalog:', err.message);
  }
  return { providers: [], categories: [], games: [] };
}

/**
 * Save updated slot catalog to JSON file
 */
function saveCatalog(data) {
  try {
    fs.writeFileSync(CATALOG_FILE, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('[Oxentech] Error saving catalog:', err.message);
    return false;
  }
}

/**
 * Find game by game_uid / gid / gmid
 */
function findGame(gameUid) {
  if (!gameUid) return null;
  const clean = String(gameUid).trim().toLowerCase();
  const catalog = loadCatalog();
  return (catalog.games || []).find((g) => {
    const id = String(g.game_uid || g.gid || g.gmid || '').trim().toLowerCase();
    const code = String(g.code || '').trim().toLowerCase();
    const name = String(g.gname || '').trim().toLowerCase();
    return id === clean || code === clean || name === clean;
  }) || null;
}

/**
 * Check if a game ID belongs to Oxentech catalog
 */
function isOxentechGame(gameUid) {
  if (!gameUid) return false;
  const hit = findGame(gameUid);
  if (hit) return true;
  // If 32-character hex UID or typical slot / provider prefixes
  const clean = String(gameUid).toLowerCase();
  return /^[a-f0-9]{32}$/i.test(clean) || /^(spribe_|pragmatic_|jili_|pgsoft_|fastspin_|vs\d+|slot_)/i.test(clean);
}

async function requestOxLaunch(payload, timeoutMs = 8000) {
  const launchEndpoint = `${OX_CONFIG.API_URL.replace(/\/$/, '')}/api/v1/game/launch`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://phbjl.com',
      Referer: 'https://phbjl.com/',
    };
    if (OX_CONFIG.API_TOKEN) {
      headers['api-token'] = OX_CONFIG.API_TOKEN;
    }

    const res = await fetch(launchEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    return {
      status: res.status,
      ok: res.ok,
      data,
    };
  } catch (err) {
    return {
      status: 500,
      ok: false,
      error: err.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. GAME LAUNCH API
 * Calls: POST https://api.oxentech.asia/api/v1/game/launch
 */
async function launchOxentechGame({ user, game_uid, home_url, currency, timeoutMs = 8000 }) {
  const playerId = String((user && (user.username || user.uname || user.id)) || 'player_101');
  const found = findGame(game_uid);
  const gameUid = String((found && found.game_uid) || game_uid || '').trim();
  const currencyCode = String(currency || OX_CONFIG.CURRENCY || 'INR');
  const homeUrl = home_url || OX_CONFIG.HOME_URL || 'https://phbjl.com';

  const payload = {
    reseller_id: Number(OX_CONFIG.RESELLER_ID || 225),
    player_id: playerId,
    game_uid: gameUid,
    mode: OX_CONFIG.MODE || 'seamless',
    currency_code: currencyCode,
    home_url: homeUrl,
  };

  // 1. Try configured mode (e.g. seamless)
  let result = await requestOxLaunch(payload, timeoutMs);
  if (result.ok && result.data && (result.data.status === 'SUCCESS' || result.data.game_launch_url)) {
    return {
      success: true,
      game_launch_url: result.data.game_launch_url,
      data: result.data,
    };
  }

  // 2. Fallback to transfer mode if seamless encounters webhook timeout / origin 502
  if (payload.mode === 'seamless') {
    const fallbackPayload = { ...payload, mode: 'transfer' };
    const fallbackResult = await requestOxLaunch(fallbackPayload, timeoutMs);
    if (fallbackResult.ok && fallbackResult.data && (fallbackResult.data.status === 'SUCCESS' || fallbackResult.data.game_launch_url)) {
      return {
        success: true,
        game_launch_url: fallbackResult.data.game_launch_url,
        data: fallbackResult.data,
      };
    }
    result = fallbackResult;
  }

  return {
    success: false,
    error: (result.data && (result.data.error || result.data.message || result.data.msg)) || result.error || `Launch failed with status ${result.status}`,
    data: result.data,
  };
}

/**
 * Helper to lookup user account by player_id
 */
async function resolvePlayer(playerId) {
  if (!playerId) return null;
  const str = String(playerId).trim();
  let user = await db.findAccountAsync(str);
  if (!user && /^\d+$/.test(str)) {
    user = db.findAccountById(str);
  }
  return user;
}

/**
 * 2. SEAMLESS WALLET WEBHOOK CALLBACK HANDLER
 * Handles:
 *  - action: 'balance'
 *  - action: 'bet'
 *  - action: 'win'
 *  - action: 'refund'
 */

const OX_GAME_ALIASES = {
  aviator: 'a04d1f3eb8ccec8a4823bdf18e3f0e84',
  spribe_aviator: 'a04d1f3eb8ccec8a4823bdf18e3f0e84',
  mines: '72ce7e04ce95ee94eef172c0dfd6dc17',
  color_prediction: '4a64504353c2304a3061bfd31cd9a62e',
  colorprediction: '4a64504353c2304a3061bfd31cd9a62e',
};

function resolveOxentechUid(gid, gmid, cid) {
  const raw = String(gid || gmid || '').trim();
  const mid = String(gmid || '').trim();
  const id = String(gid || '').trim();
  if ((mid === '1' && String(cid) === '66') || id === '192') return OX_GAME_ALIASES.aviator;
  const alias = OX_GAME_ALIASES[raw.toLowerCase()] || OX_GAME_ALIASES[mid.toLowerCase()];
  if (alias) return alias;
  if (isOxentechGame(raw)) return raw;
  const games = (loadCatalog().games) || [];
  const byCode = games.find((game) => String(game.code) === raw || String(game.code) === mid);
  if (byCode && byCode.game_uid) return String(byCode.game_uid);
  return raw;
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

async function applySeamlessWallet(user, { action, amount, providerTxnId, gameCode }) {
  const username = String((user && (user.username || user.uname)) || '');
  const txnId = String(providerTxnId || '').trim();
  const txnType = action === 'bet' ? 'bet' : (action === 'refund' ? 'refund' : 'win');
  const pool = getPool();
  if (!(pool && user && user.id && user.source === 'mysql')) {
    const current = Number(user.balance || 0);
    if (action === 'bet' && current < amount) return { error: 'INSUFFICIENT_FUNDS' };
    const next = roundMoney(action === 'bet' ? current - amount : current + amount);
    await db.setAccountBalance(user, next);
    return { balance: next };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [locked] = await conn.execute(
      'SELECT balance FROM users WHERE id = ? LIMIT 1 FOR UPDATE',
      [user.id]
    );
    if (!locked[0]) {
      await conn.rollback();
      return { error: 'PLAYER_NOT_FOUND' };
    }
    const current = roundMoney(locked[0].balance);
    if (txnId) {
      const [dupes] = await conn.execute(
        `SELECT id FROM transactions
         WHERE username = ? AND type = ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.providerTxnId')) = ?
         LIMIT 1`,
        [username, txnType, txnId]
      );
      if (dupes[0]) {
        await conn.commit();
        return { balance: current, duplicate: true };
      }
    }
    if (action === 'bet' && current < amount) {
      await conn.rollback();
      return { error: 'INSUFFICIENT_FUNDS' };
    }
    const next = roundMoney(action === 'bet' ? current - amount : current + amount);
    await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [next, user.id]);
    const id = `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const remarks = action === 'bet'
      ? `Stake on ${gameCode || 'game'}`
      : (action === 'refund' ? `Refund ${gameCode || 'game'}` : `Win on ${gameCode || 'game'}`);
    await conn.execute(
      `INSERT INTO transactions
        (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
       VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        user.id,
        username,
        txnType,
        amount,
        current,
        next,
        remarks,
        JSON.stringify({ providerTxnId: txnId, gameCode: gameCode || '', action, wallet: 'oxentech' }),
      ]
    );
    await conn.commit();
    const local = db.findAccount(username);
    if (local) {
      local.balance = next;
      if (db.save) db.save();
    }
    return { balance: next };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    throw err;
  } finally {
    conn.release();
  }
}

async function handleOxentechWebhook(req, res, rawBody) {
  let body = rawBody;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (_) {
      body = {};
    }
  }

  const send = (statusCode, obj) => {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(obj));
    return true;
  };

  const action = String(body.action || '').trim().toLowerCase();
  const playerId = body.player_id;
  const amount = parseFloat(body.amount) || 0;
  const providerTxnId = body.provider_txn_id || '';
  const gameCode = body.game_code || '';

  if (!action || !playerId) {
    return send(400, { status: 'FAILED', error: 'MISSING_PARAMETERS' });
  }

  const user = await resolvePlayer(playerId);
  if (!user) {
    return send(404, { status: 'FAILED', error: 'PLAYER_NOT_FOUND' });
  }

  const currentBalance = Number(user.balance || 0);

  // ACTION: balance
  if (action === 'balance') {
    return send(200, {
      status: 'SUCCESS',
      balance: parseFloat(currentBalance.toFixed(2)),
    });
  }

  if (action === 'bet' || action === 'win' || action === 'refund') {
    if (!Number.isFinite(amount) || amount < 0 || (action === 'bet' && amount <= 0)) {
      return send(400, { status: 'FAILED', error: 'INVALID_AMOUNT' });
    }
    try {
      const applied = await applySeamlessWallet(user, {
        action,
        amount,
        providerTxnId,
        gameCode,
      });
      if (applied.error) return send(400, { status: 'FAILED', error: applied.error });
      return send(200, {
        status: 'SUCCESS',
        balance: parseFloat(Number(applied.balance).toFixed(2)),
      });
    } catch (err) {
      console.error('[oxentech wallet]', err.message);
      return send(500, { status: 'FAILED', error: 'WALLET_ERROR' });
    }
  }

  return send(400, {
    status: 'FAILED',
    error: 'INVALID_ACTION',
  });
}

/**
 * 3. FRONTEND CATALOG HELPERS
 */
const REFERENCE_LOBBY_FILE = path.join(__dirname, '..', 'data', 'reference-lobby.json');

function loadReferenceLobby() {
  try {
    if (fs.existsSync(REFERENCE_LOBBY_FILE)) {
      return JSON.parse(fs.readFileSync(REFERENCE_LOBBY_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('[lobby] Error loading reference lobby:', err.message);
  }
  return { providers: [], categories: {}, games: {}, aviator: [], fantasy: [] };
}

function getProviders() {
  return loadReferenceLobby().providers || [];
}

function getCategories(pid) {
  const categories = loadReferenceLobby().categories || {};
  return categories[String(pid)] || [];
}

function getSlotList({ cid, pid, search } = {}) {
  const games = loadReferenceLobby().games || {};
  let list = cid ? (games[String(cid)] || []) : Object.keys(games).reduce((all, key) => all.concat(games[key] || []), []);
  if (pid) {
    list = list.filter((game) => Number(game.pid) === Number(pid));
  }
  if (search) {
    const query = String(search).toLowerCase();
    list = list.filter((game) => String(game.gname || '').toLowerCase().includes(query) || String(game.gmid || '').toLowerCase().includes(query));
  }
  return list.map((game, index) => Object.assign({}, game, { srno: index + 1 }));
}

function getAviatorList() {
  return loadReferenceLobby().aviator || [];
}

function getFantasyList() {
  return loadReferenceLobby().fantasy || [];
}

/**
 * Add a new game to the catalog
 */
function addSlotGame({ game_uid, gname, imgpath, pid = 1, cid = 1, srno }) {
  if (!game_uid || !gname) {
    throw new Error('game_uid and gname are required');
  }
  const catalog = loadCatalog();
  const cleanUid = String(game_uid).trim();

  // Check if exists
  const existingIdx = (catalog.games || []).findIndex(
    (g) => String(g.game_uid || g.gid || '').toLowerCase() === cleanUid.toLowerCase()
  );

  const gameItem = {
    pid: Number(pid) || 1,
    cid: Number(cid) || 1,
    gid: cleanUid,
    gmid: cleanUid,
    game_uid: cleanUid,
    gname: String(gname).trim(),
    imgpath: imgpath || 'https://images.pragmaticplay.net/games/default.jpg',
    srno: Number(srno) || (catalog.games ? catalog.games.length + 1 : 1),
  };

  if (existingIdx !== -1) {
    catalog.games[existingIdx] = { ...catalog.games[existingIdx], ...gameItem };
  } else {
    catalog.games = catalog.games || [];
    catalog.games.push(gameItem);
  }

  saveCatalog(catalog);
  return gameItem;
}

module.exports = {
  OX_CONFIG,
  loadCatalog,
  saveCatalog,
  findGame,
  isOxentechGame,
  resolveOxentechUid,
  launchOxentechGame,
  handleOxentechWebhook,
  getProviders,
  getCategories,
  getSlotList,
  getAviatorList,
  getFantasyList,
  addSlotGame,
};
