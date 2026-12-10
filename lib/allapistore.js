/**
 * AllApiStore Sports Provider Integration Module for phbjl.com
 * Official Credentials and Endpoints for Live Sports, Odds, Scorecards & Bets.
 */

const { ALLAPISTORE } = require('../config');
const db = require('../db');
const { getPool } = require('./mysql');

const BASE_URL = (ALLAPISTORE && ALLAPISTORE.BASE_URL) || 'https://allapistore.shop';
const API_KEY = (ALLAPISTORE && ALLAPISTORE.API_KEY) || 'gcloud_live_pk_phbjlcom_vacr7qhb45';
const SECRET_KEY = (ALLAPISTORE && ALLAPISTORE.SECRET_KEY) || 'gcloud_sec_phbjlcom_hvupwqaah6';
const OPERATOR_ID = (ALLAPISTORE && ALLAPISTORE.OPERATOR_ID) || '#OP-746398';
const USERNAME = (ALLAPISTORE && ALLAPISTORE.USERNAME) || 'phbjl.com';
const CURRENCY = (ALLAPISTORE && ALLAPISTORE.CURRENCY) || 'INR';

/**
 * Common HTTP request handler for AllApiStore endpoints
 */
let providerDownUntil = 0;
const PROVIDER_DOWN_MS = 8 * 1000;

function providerUnreachable() {
  return Date.now() < providerDownUntil;
}

function markProviderDown(ms) {
  providerDownUntil = Date.now() + (Number(ms) > 0 ? Number(ms) : PROVIDER_DOWN_MS);
}

function isAbortError(err) {
  const name = err && err.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function isNetworkFailure(err) {
  if (!err || isAbortError(err)) return false;
  const msg = String((err && (err.message || err.code)) || '');
  return /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|socket/i.test(msg);
}

async function apiRequest(endpoint, options = {}, timeoutMs = 8000) {
  if (providerUnreachable()) {
    return { status: 503, ok: false, error: 'provider unreachable', down: true };
  }
  const url = `${BASE_URL.replace(/\/$/, '')}/${endpoint.replace(/^\//, '')}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = {
      'x-api-key': API_KEY,
      'x-secret-key': SECRET_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(options.headers || {}),
    };

    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)) : undefined,
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    return {
      status: res.status,
      ok: res.ok,
      data,
    };
  } catch (err) {
    if (isAbortError(err)) markProviderDown(3000);
    else if (isNetworkFailure(err)) markProviderDown();
    return {
      status: 500,
      ok: false,
      error: err.message,
      down: isNetworkFailure(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. Sports List
 * GET /api/sports/list
 */
async function getSportsList() {
  return apiRequest('/api/sports/list');
}

/**
 * 2. Live Matches
 * GET /api/sports/matches?sportId={sportId}
 * (Cricket=4, Football=1, Tennis=2)
 */
async function getLiveMatches(sportId = 4) {
  return apiRequest(`/api/sports/matches?sportId=${encodeURIComponent(sportId)}`);
}

/**
 * 3. Match Odds & Bookmaker
 * GET /api/sports/odds?eventId={eventId}&sportId={sportId}
 */
async function getMatchOdds(eventId, sportId = 4, timeoutMs = 8000) {
  return apiRequest(`/api/sports/odds?eventId=${encodeURIComponent(eventId)}&sportId=${encodeURIComponent(sportId)}`, {}, timeoutMs);
}

/**
 * 4. Fancy & Session Markets
 * GET /api/sports/fancy?eventId={eventId}&sportId={sportId}
 */
async function getFancyMarkets(eventId, sportId = 4, timeoutMs = 8000) {
  return apiRequest(`/api/sports/fancy?eventId=${encodeURIComponent(eventId)}&sportId=${encodeURIComponent(sportId)}`, {}, timeoutMs);
}

/**
 * 5. Live Scorecard
 * GET /api/sports/score?eventId={eventId}
 */
async function getScorecard(eventId, sportId = 4) {
  const sport = sportId ? `&sportId=${encodeURIComponent(sportId)}` : '';
  return apiRequest(`/api/sports/score?eventId=${encodeURIComponent(eventId)}${sport}`);
}

/**
 * 6. Ball by Ball Commentary
 * GET /api/sports/ballbyball?eventId={eventId}
 */
async function getBallByBall(eventId) {
  return apiRequest(`/api/sports/ballbyball?eventId=${encodeURIComponent(eventId)}`);
}

/**
 * 7. Match Results & Winners
 * GET /api/sports/result?eventId={eventId}
 */
async function getMatchResult(eventId, sportId) {
  const sport = sportId ? `&sportId=${encodeURIComponent(sportId)}` : '';
  // Fail fast. A dead provider must not stall settlement for the full 8s client timeout.
  return apiRequest(`/api/sports/result?eventId=${encodeURIComponent(eventId)}${sport}`, {}, 3000);
}

/**
 * 8. Place Bet
 * POST /api/sports/placebet
 */
async function placeBet(betData = {}) {
  const payload = {
    operatorId: OPERATOR_ID,
    username: USERNAME,
    currency: CURRENCY,
    ...betData,
  };
  return apiRequest('/api/sports/placebet', {
    method: 'POST',
    body: payload,
  });
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function callbackId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
}

function headerValue(req, name) {
  const headers = (req && req.headers) || {};
  return String(headers[name] || headers[name.toLowerCase()] || '');
}

/**
 * AllAPIStore sends the operator secret as x-secret-key (or the live API key).
 */
function verifyWebhookSecret(req, body) {
  const values = [];
  const headerNames = [
    'x-secret-key',
    'secret-key',
    'x-api-key',
    'api-key',
    'x-callback-token',
    'callback-token',
    'x-callback-api-token',
    'callback-api-token',
    'x-operator-secret',
    'authorization',
  ];
  for (const name of headerNames) {
    const value = headerValue(req, name).replace(/^Bearer\s+/i, '').trim();
    if (value) values.push(value);
  }
  if (body && typeof body === 'object') {
    for (const key of ['secret_key', 'api_secret', 'x_secret_key', 'secret', 'token', 'callback_token', 'api_key']) {
      if (body[key]) values.push(String(body[key]).trim());
    }
  }
  return values.some((value) => value && (value === SECRET_KEY || value === API_KEY));
}

function isWalletCallbackPath(pathname) {
  const clean = String(pathname || '').toLowerCase().replace(/\/$/, '');
  return (
    clean === '/api/allapistore/callback'
    || clean === '/api/allapistore/webhook'
    || clean === '/api/provider/callback'
    || clean === '/api/provider/webhook'
    || clean === '/api/v1/user/balance'
    || clean === '/api/v1/game/bet'
    || clean === '/api/v1/game/settle'
    || clean === '/api/v1/game/refund'
    || clean === '/api/v1/game/rollback'
    || clean === '/v1/callback/sportscallback.php'
    || clean === '/api/v1/callback/sportscallback.php'
  );
}

function detectCallbackAction(body, pathname) {
  const path = String(pathname || '').toLowerCase();
  if (path.endsWith('/balance')) return 'balance';
  if (path.endsWith('/settle')) return 'settle';
  if (path.endsWith('/refund') || path.endsWith('/rollback')) return 'refund';
  if (path.endsWith('/bet')) return 'bet';

  const action = String((body && (body.action || body.type)) || '').trim().toLowerCase();
  if (['balance', 'getbalance', 'user_balance'].includes(action)) return 'balance';
  if (['bet', 'debit', 'placebet', 'bet_debit'].includes(action)) return 'bet';
  if (['win', 'settle', 'credit', 'settlement', 'bet_credit', 'payout'].includes(action)) return 'settle';
  if (['refund', 'rollback', 'cancel', 'void'].includes(action)) return 'refund';
  if (body && (body.win_amount !== undefined || body.bet_tx_id)) return 'settle';
  return action;
}

async function resolveWalletPlayer(playerId) {
  const raw = String(playerId || '').trim();
  if (!raw) return null;
  const stripped = raw.replace(/^PL-/i, '').trim();
  const names = stripped && stripped !== raw ? [raw, stripped] : [raw];
  for (const name of names) {
    const user = await db.findAccountAsync(name);
    if (user && user.username) return user;
  }
  const pool = getPool();
  if (pool) {
    const [rows] = await pool.execute(
      `SELECT id, username, balance, status, bettingStatus
       FROM users WHERE id = ? OR username = ? LIMIT 1`,
      [stripped || raw, stripped || raw]
    );
    if (rows[0]) {
      return {
        id: rows[0].id,
        username: rows[0].username,
        balance: Number(rows[0].balance || 0),
        source: 'mysql',
        user_status: String(rows[0].status || 'active').toLowerCase() === 'active' ? 1 : 0,
        bet_status: String(rows[0].bettingStatus || 'active').toLowerCase() === 'active' ? 1 : 0,
      };
    }
  }
  return db.findAccountById(stripped || raw) || null;
}

async function writeWalletTransaction(conn, { userId, username, type, amount, before, after, remarks, extra }) {
  await conn.execute(
    `INSERT INTO transactions
      (id, userId, username, fromUser, toUser, type, amount, balanceBefore, balanceAfter, remarks, data, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      callbackId('tx'),
      String(userId || ''),
      username,
      type === 'bet' ? username : 'allapistore',
      type === 'bet' ? 'allapistore' : username,
      type,
      roundMoney(amount),
      roundMoney(before),
      roundMoney(after),
      remarks,
      JSON.stringify(extra || {}),
    ]
  );
}

async function findSiteBet(conn, username, ids) {
  const keys = [...new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!keys.length) return null;
  const marks = keys.map(() => '?').join(',');
  const [rows] = await conn.execute(
    `SELECT id, username, stake, status, pnl, data, marketId, betType, potentialWin, potentialLoss, selectionId, selectionName, matchName, marketName, eventId, matchId
     FROM bets
     WHERE username = ? AND (
       id IN (${marks}) OR marketId IN (${marks}) OR eventId IN (${marks}) OR matchId IN (${marks})
     )
     ORDER BY createdAt DESC LIMIT 1`,
    [username, ...keys, ...keys, ...keys, ...keys]
  );
  return rows[0] || null;
}

async function findCallbackBet(conn, username, txId) {
  if (!txId) return null;
  const [rows] = await conn.execute(
    `SELECT id, username, stake, status, pnl, data, marketId
     FROM bets WHERE username = ? AND betType = 'seamless'
       AND (marketId = ? OR eventId = ? OR matchId = ?)
     ORDER BY createdAt DESC LIMIT 1`,
    [username, txId, txId, txId]
  );
  return rows[0] || null;
}

async function applySeamlessCallback(body, action) {
  const playerId = body.player_id || body.playerId || body.username || body.user_id;
  const user = await resolveWalletPlayer(playerId);
  if (!user) {
    return { http: 404, payload: { status: 'FAILED', success: false, error: 'PLAYER_NOT_FOUND', player_id: playerId || '' } };
  }
  if (user.user_status === 0) {
    return { http: 403, payload: { status: 'FAILED', success: false, error: 'ACCOUNT_LOCKED', player_id: user.username } };
  }

  const txId = String(body.tx_id || body.provider_txn_id || body.transaction_id || '').trim();
  const betTxId = String(body.bet_tx_id || body.betTxId || body.round_id || body.roundId || txId).trim();
  const amount = roundMoney(body.amount ?? body.bet_amount ?? body.debit_amount ?? 0);
  const winAmount = roundMoney(
    body.win_amount !== undefined ? body.win_amount : (body.credit_amount ?? body.payout ?? (action === 'settle' ? amount : 0))
  );

  if (action === 'balance') {
    const balance = roundMoney(user.balance);
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        player_id: user.username,
        balance,
        currency: body.currency || CURRENCY,
        action: 'BALANCE',
      },
    };
  }

  if (!['bet', 'settle', 'refund'].includes(action)) {
    return { http: 400, payload: { status: 'FAILED', success: false, error: 'INVALID_ACTION' } };
  }

  const pool = getPool();
  if (!pool || user.source !== 'mysql') {
    return applyLocalSeamlessCallback(user, body, action, { txId, betTxId, amount, winAmount });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [users] = await conn.execute(
      'SELECT id, username, balance, profit_loss, status FROM users WHERE id = ? LIMIT 1 FOR UPDATE',
      [user.id]
    );
    const row = users[0];
    if (!row) {
      await conn.rollback();
      return { http: 404, payload: { status: 'FAILED', success: false, error: 'PLAYER_NOT_FOUND' } };
    }
    const before = roundMoney(row.balance);
    const provider = body.provider || body.game_id || 'SPORTS_EXCH';
    const roundId = String(body.round_id || body.roundId || '');

    if (action === 'bet') {
      const existing = await findCallbackBet(conn, row.username, txId || betTxId);
      if (existing) {
        await conn.commit();
        return {
          http: 200,
          payload: {
            status: 'SUCCESS',
            success: true,
            tx_id: existing.marketId,
            player_id: row.username,
            bet_amount: roundMoney(existing.stake),
            balance: before,
            currency: body.currency || CURRENCY,
            action: 'BET_DEBIT',
            duplicate: true,
          },
        };
      }
      if (amount <= 0) {
        await conn.rollback();
        return { http: 400, payload: { status: 'FAILED', success: false, error: 'INVALID_AMOUNT' } };
      }
      if (before < amount) {
        await conn.rollback();
        return { http: 400, payload: { status: 'FAILED', success: false, error: 'INSUFFICIENT_FUNDS', balance: before } };
      }
      const after = roundMoney(before - amount);
      const storedTx = txId || callbackId('TX');
      const betId = callbackId('bet');
      await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [after, row.id]);
      await conn.execute(
        `INSERT INTO bets
          (id, username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
           betType, odds, stake, potentialWin, potentialLoss, status, pnl, data, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seamless', 0, ?, 0, ?, 'open', 0, ?, NOW(), NOW())`,
        [
          betId,
          row.username,
          roundId,
          roundId,
          provider,
          'AllAPIStore callback bet',
          storedTx,
          provider,
          roundId,
          amount,
          amount,
          JSON.stringify({
            walletModel: 'seamless',
            provider,
            roundId,
            txId: storedTx,
            playerId,
          }),
        ]
      );
      await writeWalletTransaction(conn, {
        userId: row.id,
        username: row.username,
        type: 'bet',
        amount,
        before,
        after,
        remarks: `AllAPIStore bet debit ${provider} ${storedTx}`,
        extra: { betId, txId: storedTx, roundId, action: 'bet' },
      });
      await conn.commit();
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: storedTx,
          player_id: row.username,
          bet_amount: amount,
          balance: after,
          currency: body.currency || CURRENCY,
          action: 'BET_DEBIT',
        },
      };
    }

    const lookupId = action === 'settle' ? (body.bet_tx_id || body.betTxId || txId || betTxId) : (txId || betTxId);
    let existing = await findCallbackBet(conn, row.username, lookupId);
    if (!existing && (action === 'settle' || action === 'refund')) {
      existing = await findSiteBet(conn, row.username, [lookupId, txId, betTxId, body.round_id, body.roundId]);
    }
    if (action === 'settle' && existing && existing.status !== 'open') {
      await conn.commit();
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: txId || existing.marketId,
          player_id: row.username,
          win_amount: roundMoney(existing.status === 'won' ? Number(existing.stake) + Number(existing.pnl) : 0),
          balance: before,
          currency: body.currency || CURRENCY,
          action: 'BET_CREDIT',
          duplicate: true,
        },
      };
    }
    if (action === 'settle' && existing && existing.status === 'open' && String(existing.betType || '') !== 'seamless') {
      const { settleMysqlBet } = require('./settlement');
      const settled = await settleMysqlBet(conn, existing, winAmount > 0, { source: 'provider', win: winAmount });
      await conn.commit();
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: txId || existing.marketId,
          player_id: row.username,
          win_amount: settled && settled.duplicate ? 0 : winAmount,
          balance: settled && settled.after != null ? settled.after : before,
          currency: body.currency || CURRENCY,
          action: 'BET_CREDIT',
          duplicate: !!(settled && settled.duplicate),
        },
      };
    }
    if (action === 'refund' && existing && existing.status === 'void') {
      await conn.commit();
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: existing.marketId,
          player_id: row.username,
          balance: before,
          currency: body.currency || CURRENCY,
          action: 'ROLLBACK',
          duplicate: true,
        },
      };
    }

    if (action === 'refund') {
      const credit = existing ? roundMoney(existing.stake) : amount;
      if (credit <= 0) {
        await conn.rollback();
        return { http: 400, payload: { status: 'FAILED', success: false, error: 'INVALID_AMOUNT' } };
      }
      const after = roundMoney(before + credit);
      await conn.execute('UPDATE users SET balance = ? WHERE id = ?', [after, row.id]);
      if (existing) {
        let prev = {};
        try { prev = JSON.parse(existing.data || '{}'); } catch (_) { prev = {}; }
        await conn.execute(
          `UPDATE bets SET status = 'void', pnl = 0, data = ?, updatedAt = NOW() WHERE id = ?`,
          [JSON.stringify({ ...prev, refundedAt: new Date().toISOString(), refundTxId: txId }), existing.id]
        );
      }
      await writeWalletTransaction(conn, {
        userId: row.id,
        username: row.username,
        type: 'refund',
        amount: credit,
        before,
        after,
        remarks: `AllAPIStore rollback ${lookupId || txId}`,
        extra: { txId, betTxId: lookupId, action: 'refund' },
      });
      await conn.commit();
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: txId || (existing && existing.marketId) || '',
          player_id: row.username,
          balance: after,
          currency: body.currency || CURRENCY,
          action: 'ROLLBACK',
        },
      };
    }

    // settle / win: stake was already debited. Credit the win amount only.
    const credit = Math.max(0, winAmount);
    const after = roundMoney(before + credit);
    const stake = existing ? roundMoney(existing.stake) : 0;
    const won = credit > 0;
    const pnl = existing ? roundMoney(credit - stake) : credit;
    await conn.execute(
      'UPDATE users SET balance = ?, profit_loss = ? WHERE id = ?',
      [after, roundMoney(Number(row.profit_loss || 0) + pnl), row.id]
    );
    if (existing && existing.status === 'open') {
      let prev = {};
      try { prev = JSON.parse(existing.data || '{}'); } catch (_) { prev = {}; }
      await conn.execute(
        `UPDATE bets SET status = ?, pnl = ?, data = ?, updatedAt = NOW() WHERE id = ? AND status = 'open'`,
        [
          won ? 'won' : 'lost',
          pnl,
          JSON.stringify({ ...prev, settleTxId: txId, winAmount: credit, settledAt: new Date().toISOString() }),
          existing.id,
        ]
      );
    } else if (!existing) {
      const storedTx = txId || callbackId('TX');
      await conn.execute(
        `INSERT INTO bets
          (id, username, eventId, matchId, matchName, marketName, marketId, selectionName, selectionId,
           betType, odds, stake, potentialWin, potentialLoss, status, pnl, data, createdAt, updatedAt)
         VALUES (?, ?, '', '', ?, 'AllAPIStore callback settle', ?, ?, '', 'seamless', 0, 0, ?, 0, ?, ?, ?, NOW(), NOW())`,
        [
          callbackId('bet'),
          row.username,
          provider,
          storedTx,
          provider,
          credit,
          won ? 'won' : 'lost',
          pnl,
          JSON.stringify({ walletModel: 'seamless', settleOnly: true, txId: storedTx, winAmount: credit }),
        ]
      );
    }
    await writeWalletTransaction(conn, {
      userId: row.id,
      username: row.username,
      type: won ? 'win' : 'loss',
      amount: won ? credit : stake,
      before,
      after,
      remarks: `AllAPIStore ${won ? 'win' : 'loss'} settle ${lookupId || txId}`,
      extra: { txId, betTxId: lookupId, winAmount: credit, pnl, action: 'settle' },
    });
    await conn.commit();
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        tx_id: txId || (existing && existing.marketId) || '',
        player_id: row.username,
        win_amount: credit,
        balance: after,
        currency: body.currency || CURRENCY,
        action: 'BET_CREDIT',
      },
    };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('[allapistore callback]', err.message);
    return { http: 500, payload: { status: 'FAILED', success: false, error: 'CALLBACK_FAILED' } };
  } finally {
    conn.release();
  }
}

function findLocalCallbackBet(username, key) {
  if (!key) return null;
  const id = String(key);
  const bets = typeof db.getBets === 'function' ? db.getBets() : [];
  for (let i = bets.length - 1; i >= 0; i -= 1) {
    const bet = bets[i];
    if (!bet || bet.username !== username) continue;
    const data = bet.data && typeof bet.data === 'object' ? bet.data : {};
    const same = bet.marketId === id || bet.matchId === id || bet.eventId === id || data.txId === id || data.roundId === id;
    if (same && data.walletModel === 'seamless') return bet;
  }
  return null;
}

async function applyLocalSeamlessCallback(user, body, action, ids) {
  const { txId, betTxId, amount, winAmount } = ids;
  const before = roundMoney(user.balance);
  const playerRef = String(body.player_id || body.playerId || user.username);
  const currency = body.currency || CURRENCY;
  const roundId = String(body.round_id || body.roundId || '');
  const provider = body.provider || body.game_id || 'SPORTS_EXCH';

  if (action === 'bet') {
    const existing = findLocalCallbackBet(user.username, txId || betTxId || roundId);
    if (existing) {
      return {
        http: 200,
        payload: {
          status: 'SUCCESS',
          success: true,
          tx_id: existing.marketId || (existing.data && existing.data.txId) || '',
          player_id: playerRef,
          bet_amount: roundMoney(existing.amount || (existing.data && existing.data.stake) || 0),
          balance: before,
          currency,
          action: 'BET_DEBIT',
          duplicate: true,
        },
      };
    }
    if (amount <= 0) return { http: 400, payload: { status: 'FAILED', success: false, error: 'INVALID_AMOUNT' } };
    if (before < amount) return { http: 400, payload: { status: 'FAILED', success: false, error: 'INSUFFICIENT_FUNDS', balance: before } };
    const after = roundMoney(before - amount);
    const storedTx = txId || callbackId('TX');
    db.createBet({
      userId: user.id,
      username: user.username,
      sport: provider,
      market: 'AllAPIStore callback bet',
      runner: provider,
      stake: amount,
      odds: 0,
      marketId: storedTx,
      matchId: roundId,
      eventId: roundId,
      status: 'open',
      type: 'seamless',
      data: { walletModel: 'seamless', provider, roundId, txId: storedTx, playerId: playerRef, stake: amount },
    });
    await db.setAccountBalance(user, after);
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        tx_id: storedTx,
        player_id: playerRef,
        bet_amount: amount,
        balance: after,
        currency,
        action: 'BET_DEBIT',
      },
    };
  }

  const lookupId = action === 'settle'
    ? (body.bet_tx_id || body.betTxId || txId || betTxId || roundId)
    : (txId || betTxId || roundId);
  const existing = findLocalCallbackBet(user.username, lookupId);
  if (action === 'settle' && existing && existing.status !== 'open') {
    const credited = existing.status === 'won'
      ? roundMoney((existing.data && existing.data.winAmount) || 0)
      : 0;
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        tx_id: txId || existing.marketId || '',
        player_id: playerRef,
        win_amount: credited,
        balance: before,
        currency,
        action: 'BET_CREDIT',
        duplicate: true,
      },
    };
  }
  if (action === 'refund' && existing && existing.status === 'void') {
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        tx_id: existing.marketId || '',
        player_id: playerRef,
        balance: before,
        currency,
        action: 'ROLLBACK',
        duplicate: true,
      },
    };
  }
  if (action === 'refund') {
    const credit = existing ? roundMoney(existing.amount || (existing.data && existing.data.stake) || 0) : amount;
    if (credit <= 0) return { http: 400, payload: { status: 'FAILED', success: false, error: 'INVALID_AMOUNT' } };
    const after = roundMoney(before + credit);
    if (existing) {
      existing.status = 'void';
      existing.data = { ...(existing.data || {}), refundedAt: new Date().toISOString(), refundTxId: txId };
    }
    await db.setAccountBalance(user, after);
    return {
      http: 200,
      payload: {
        status: 'SUCCESS',
        success: true,
        tx_id: txId || (existing && existing.marketId) || '',
        player_id: playerRef,
        balance: after,
        currency,
        action: 'ROLLBACK',
      },
    };
  }

  const credit = Math.max(0, winAmount);
  const after = roundMoney(before + credit);
  if (existing && existing.status === 'open') {
    existing.status = credit > 0 ? 'won' : 'lost';
    existing.data = { ...(existing.data || {}), settleTxId: txId, winAmount: credit, settledAt: new Date().toISOString() };
  }
  await db.setAccountBalance(user, after);
  return {
    http: 200,
    payload: {
      status: 'SUCCESS',
      success: true,
      tx_id: txId || (existing && existing.marketId) || '',
      player_id: playerRef,
      win_amount: credit,
      balance: after,
      currency,
      action: 'BET_CREDIT',
    },
  };
}

/**
 * Wallet callback from AllAPIStore.
 * balance -> current balance
 * bet     -> debit stake
 * settle  -> credit win (stake already taken)
 * refund  -> return stake
 */
async function handleWebhookCallback(req, res, body, pathname) {
  const send = (status, obj) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(obj));
    return true;
  };

  if (!verifyWebhookSecret(req, body)) {
    return send(401, { success: false, status: 'FAILED', message: 'Invalid x-secret-key authorization' });
  }

  let payload = body;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch (_) {
      payload = {};
    }
  }
  if (!payload || typeof payload !== 'object') payload = {};

  const operator = String(payload.operator_id || payload.operatorId || '').replace(/^#/, '');
  const ours = String(OPERATOR_ID || '').replace(/^#/, '');
  if (operator && ours && operator !== ours && operator !== USERNAME) {
    return send(403, { success: false, status: 'FAILED', message: 'Operator mismatch' });
  }

  const action = detectCallbackAction(payload, pathname);
  if (!action) {
    return send(200, {
      success: true,
      status: 'SUCCESS',
      message: 'Webhook received successfully',
      operatorId: OPERATOR_ID,
      timestamp: Date.now(),
    });
  }

  const result = await applySeamlessCallback(payload, action);
  if (result && result.payload && payload.player_id) {
    result.payload.player_id = String(payload.player_id);
  }
  return send(result.http, result.payload);
}

/**
 * 11. Provider Client/Demo Route Dispatcher
 * Available under /api/provider/* and /api/allapistore/*
 */
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

async function handleProviderRequest(req, res, pathname) {
  const clean = String(pathname || '').toLowerCase();
  if (isWalletCallbackPath(clean)) {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (_) {
      body = {};
    }
    return handleWebhookCallback(req, res, body, clean);
  }
  const directSports = clean.startsWith('/api/sports/');
  if (!clean.startsWith('/api/provider') && !clean.startsWith('/api/allapistore') && !directSports) {
    return false;
  }

  const parsedUrl = new URL(req.url, 'http://localhost');
  const query = parsedUrl.searchParams;
  const subPath = (directSports
    ? clean.replace(/^\/api\//, '')
    : clean.replace(/^\/api\/(?:provider|allapistore)\/?/i, '')
  ).replace(/\/$/, '');

  const send = (status, obj) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(obj));
  };

  if (subPath === 'sports' || subPath === 'sports/list') {
    const result = await getSportsList();
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'matches' || subPath === 'sports/matches') {
    const sportId = query.get('sportId') || 4;
    const result = await getLiveMatches(sportId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'odds' || subPath === 'sports/odds') {
    const eventId = query.get('eventId') || query.get('id');
    const sportId = query.get('sportId') || 4;
    if (!eventId) return send(400, { success: false, error: 'eventId is required' });
    const result = await getMatchOdds(eventId, sportId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'fancy' || subPath === 'sports/fancy') {
    const eventId = query.get('eventId') || query.get('id');
    const sportId = query.get('sportId') || 4;
    if (!eventId) return send(400, { success: false, error: 'eventId is required' });
    const result = await getFancyMarkets(eventId, sportId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'score' || subPath === 'sports/score') {
    const eventId = query.get('eventId') || query.get('id');
    const sportId = query.get('sportId') || 4;
    if (!eventId) return send(400, { success: false, error: 'eventId is required' });
    const result = await getScorecard(eventId, sportId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'ballbyball' || subPath === 'sports/ballbyball') {
    const eventId = query.get('eventId') || query.get('id');
    if (!eventId) return send(400, { success: false, error: 'eventId is required' });
    const result = await getBallByBall(eventId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'result' || subPath === 'sports/result') {
    const eventId = query.get('eventId') || query.get('id');
    if (!eventId) return send(400, { success: false, error: 'eventId is required' });
    const result = await getMatchResult(eventId);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'placebet' || subPath === 'sports/placebet') {
    let body = {};
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (_) {}
    const result = await placeBet(body);
    send(result.status || 200, result.data || result);
    return true;
  }

  if (subPath === 'webhook' || subPath === 'callback') {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (_) {
      body = {};
    }
    return handleWebhookCallback(req, res, body, clean);
  }

  // Provider credentials summary for client demonstration
  send(200, {
    success: true,
    provider: 'AllApiStore',
    baseUrl: BASE_URL,
    operatorId: OPERATOR_ID,
    username: USERNAME,
    currency: CURRENCY,
    endpoints: [
      'GET /api/provider/sports',
      'GET /api/provider/matches?sportId=4',
      'GET /api/provider/odds?eventId={EVENT_ID}&sportId=4',
      'GET /api/provider/fancy?eventId={EVENT_ID}&sportId=4',
      'GET /api/provider/score?eventId={EVENT_ID}',
      'GET /api/provider/ballbyball?eventId={EVENT_ID}',
      'GET /api/provider/result?eventId={EVENT_ID}',
      'POST /api/provider/placebet',
      'POST /api/provider/webhook',
      'POST /api/allapistore/callback',
      'POST /api/v1/user/balance',
      'POST /api/v1/game/bet',
      'POST /api/v1/game/settle',
    ],
  });
  return true;
}

async function reportPlacedBet(user, parsed = {}) {
  const name = String((user && user.username) || 'player');
  const playerId = /^pl-/i.test(name) ? name : `PL-${name}`;
  const selection = String(parsed.selectionName || 'Selection').slice(0, 80);
  const eventName = String(parsed.eventName || parsed.gameType || 'Bet').slice(0, 120);
  const casino = /teen|roulette|poker|lucky|casino|dragon|tiger|baccarat|card|andar|worli/i.test(
    `${parsed.gameType || ''} ${parsed.gType || ''} ${eventName}`
  );
  return apiRequest('/api/sports/placebet', {
    method: 'POST',
    body: {
      operator: USERNAME,
      username: USERNAME,
      operatorId: String(OPERATOR_ID || '').replace(/^#/, ''),
      player_id: playerId,
      event_name: `${eventName} - ${selection}`,
      game_name: `${eventName} - ${selection}`,
      market: parsed.marketName || '',
      runner: selection,
      selection,
      side: parsed.betType || 'back',
      odds: parsed.odds,
      odd: parsed.odds,
      stake: parsed.stake,
      amount: parsed.stake,
      currency: CURRENCY,
      provider: casino ? 'CASINO' : 'SPORTS_EXCH',
      eventId: parsed.eventId || '',
      round_id: parsed.marketId || parsed.eventId || '',
    },
  });
}

module.exports = {
  CREDENTIALS: {
    BASE_URL,
    API_KEY,
    SECRET_KEY,
    OPERATOR_ID,
    USERNAME,
    CURRENCY,
  },
  getSportsList,
  getLiveMatches,
  getMatchOdds,
  getFancyMarkets,
  getScorecard,
  getBallByBall,
  getMatchResult,
  providerUnreachable,

  placeBet,
  reportPlacedBet,
  verifyWebhookSecret,
  handleWebhookCallback,
  handleProviderRequest,
};
