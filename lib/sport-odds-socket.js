/**
 * Live sport markets (MATCH_ODDS, Bookmaker, Fancy/overs, OU lines, etc.)
 * via allpanelex Socket.IO. HTTP /front/gamedataPrivate returns Bad Request;
 * the production SPA uses emit("gamedataPrivate") instead.
 *
 * Requests are serialized and responses are matched by gmid so concurrent
 * polls for different matches cannot swap markets.
 */

const { io } = require('socket.io-client');
const { REMOTE_ORIGIN } = require('../config');

const SOCKET_PATH = '/sport/socket.io';
const REQUEST_TIMEOUT_MS = 2500;
const CONNECT_TIMEOUT_MS = 2000;

let sharedSocket = null;
let connectPromise = null;
let lastHost = '';
let consecutiveMisses = 0;
const inflightByGmid = new Map();

function socketHost() {
  return String(REMOTE_ORIGIN || 'https://allpanelex.site').replace(/\/$/, '');
}

function unwrapMarkets(payload) {
  if (Array.isArray(payload?.data?.data)) return payload.data.data;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.t1)) return payload.t1;
  return [];
}

function marketsBelongToGmid(markets, gmid) {
  if (!Array.isArray(markets) || !markets.length) return false;
  const want = String(gmid);
  const tagged = markets.filter((m) => m && m.gmid != null && String(m.gmid) !== '');
  if (!tagged.length) return true;
  return tagged.some((m) => String(m.gmid) === want);
}

function dropSocket(socket) {
  if (socket && sharedSocket && sharedSocket !== socket) return;
  const current = sharedSocket;
  sharedSocket = null;
  connectPromise = null;
  if (!current) return;
  try {
    current.removeAllListeners();
    current.close();
  } catch (_) {}
}

function getSocket() {
  const host = socketHost();
  if (!host) return null;

  if (sharedSocket && lastHost === host) {
    if (sharedSocket.connected) return Promise.resolve(sharedSocket);
    if (connectPromise) return connectPromise;
  }

  if (sharedSocket) {
    try {
      sharedSocket.removeAllListeners();
      sharedSocket.close();
    } catch (_) {}
    sharedSocket = null;
  }

  lastHost = host;
  connectPromise = new Promise((resolve, reject) => {
    const socket = io(host, {
      path: SOCKET_PATH,
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      timeout: CONNECT_TIMEOUT_MS,
      autoConnect: true,
    });

    const onConnect = () => {
      cleanup();
      sharedSocket = socket;
      resolve(socket);
    };
    const onError = (err) => {
      cleanup();
      try {
        socket.close();
      } catch (_) {}
      reject(err || new Error('socket connect failed'));
    };
    const timer = setTimeout(() => onError(new Error('socket connect timeout')), CONNECT_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
      connectPromise = null;
    }

    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
  });

  return connectPromise;
}

function requestMarkets(socket, payload) {
  const gmid = payload.gmid;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off('gamedataPrivateResponse', onResponse);
      // One silent reply must not tear down the shared socket. Concurrent
      // match polls were reconnecting on every miss and the queue never
      // delivered markets before the page timed out.
      consecutiveMisses += 1;
      if (consecutiveMisses >= 3 || !socket.connected) dropSocket(socket);
      resolve(null);
    }, REQUEST_TIMEOUT_MS);

    function onResponse(response) {
      const markets = unwrapMarkets(response);
      if (!marketsBelongToGmid(markets, gmid)) {
        // Stale push for another match — keep waiting until timeout.
        return;
      }
      clearTimeout(timer);
      socket.off('gamedataPrivateResponse', onResponse);
      consecutiveMisses = 0;
      resolve(markets.length ? markets : null);
    }

    socket.on('gamedataPrivateResponse', onResponse);
    try {
      socket.emit('gamedataPrivate', payload);
    } catch (err) {
      clearTimeout(timer);
      socket.off('gamedataPrivateResponse', onResponse);
      dropSocket(socket);
      console.warn('[sport-odds-socket] emit failed:', err.message || err);
      resolve(null);
    }
  });
}

/**
 * @param {{ gmid: string|number, etid?: string|number, m?: string|number, vir?: any, mid?: string|number }} body
 * @returns {Promise<object[]|null>}
 */
async function fetchSportMarketsViaSocket(body = {}) {
  const gmid = body.gmid || body.gid || body.gameId;
  if (gmid == null || gmid === '') return null;

  const run = async () => {
    let socket;
    try {
      socket = await getSocket();
    } catch (err) {
      console.warn('[sport-odds-socket] connect failed:', err.message || err);
      return null;
    }
    if (!socket || !socket.connected) {
      dropSocket(socket);
      return null;
    }

    const payload = {
      gmid: Number(gmid) || gmid,
      gid: Number(gmid) || gmid,
      etid: body.etid != null ? Number(body.etid) || body.etid : undefined,
      m: body.m != null ? Number(body.m) || body.m : 0,
      vir: body.vir != null ? body.vir : 0,
    };
    if (body.mid != null && body.mid !== '') {
      payload.mid = Number(body.mid) || body.mid;
    }

    return requestMarkets(socket, payload);
  };

  // Same match polled by several clients shares one upstream request.
  // Different matches run together; responses are matched by gmid.
  const key = String(gmid);
  if (inflightByGmid.has(key)) return inflightByGmid.get(key);
  const pending = run().finally(() => inflightByGmid.delete(key));
  inflightByGmid.set(key, pending);
  return pending;
}

module.exports = {
  fetchSportMarketsViaSocket,
  socketHost,
  marketsBelongToGmid,
};
