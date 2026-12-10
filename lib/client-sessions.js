/**
 * Persisted user (player) sessions.
 * Survive server restarts / page refresh; expire after IDLE_TTL_MS of no activity.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SESSION_FILE = path.join(DATA_DIR, 'client-sessions.json');
/**
 * Server session lifetime (cookie is 12h). Client idle-logout.js still
 * enforces the 5-minute UX timeout and calls /logout. Keep this long so a
 * normal page refresh never loses the server session.
 */
const IDLE_TTL_MS = Number(process.env.CLIENT_IDLE_TTL_MS || 12 * 60 * 60 * 1000);

const sessions = new Map();
let persistTimer = null;
const PERSIST_DEBOUNCE_MS = 2000;

function ingestSession(token, session, now) {
  if (!token || !session || typeof session !== 'object') return;
  const username = session.username || session.uname;
  if (!username) return;
  const at = Number(session.at || session.ts || now);
  if (now - at > IDLE_TTL_MS) return;
  sessions.set(String(token), {
    username: String(username),
    userId: session.userId != null ? String(session.userId) : null,
    at,
  });
}

function loadStoredSessions() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return;
    const rows = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (!rows || typeof rows !== 'object') return;
    const now = Date.now();
    // Current format: { [token]: { username, userId, at } }
    // Legacy format: { tokens: { [token]: { username, ts } } }
    const source =
      rows.tokens && typeof rows.tokens === 'object' && !rows.tokens.username
        ? rows.tokens
        : rows;
    Object.entries(source).forEach(([token, session]) => {
      if (token === 'tokens') return;
      ingestSession(token, session, now);
    });
  } catch (_) {}
}

function persistNow() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const out = {};
    for (const [token, session] of sessions) {
      if (!session || !session.username) continue;
      if (now - Number(session.at || 0) > IDLE_TTL_MS) {
        sessions.delete(token);
        continue;
      }
      out[token] = {
        username: session.username,
        userId: session.userId || null,
        at: Number(session.at || now),
      };
    }
    fs.writeFileSync(SESSION_FILE, JSON.stringify(out), { mode: 0o600 });
    try {
      fs.chmodSync(SESSION_FILE, 0o600);
    } catch (_) {}
  } catch (_) {}
}

function persistDebounced() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, PERSIST_DEBOUNCE_MS);
  if (typeof persistTimer.unref === 'function') persistTimer.unref();
}

function createSession(token, user) {
  if (!token || !user) return;
  sessions.set(String(token), {
    username: String(user.username || user.uname || ''),
    userId: user.id != null ? String(user.id) : null,
    at: Date.now(),
  });
  persistNow();
}

function destroySession(token) {
  if (!token) return;
  if (sessions.delete(String(token))) persistNow();
}

function touchSession(token) {
  const session = sessions.get(String(token || ''));
  if (!session) return null;
  const now = Date.now();
  if (now - Number(session.at || 0) > IDLE_TTL_MS) {
    sessions.delete(String(token));
    persistDebounced();
    return null;
  }
  session.at = now;
  persistDebounced();
  return session;
}

function getSession(token) {
  if (!token) return null;
  return touchSession(token);
}

function hasSession(token) {
  return Boolean(getSession(token));
}

loadStoredSessions();

module.exports = {
  IDLE_TTL_MS,
  sessions,
  createSession,
  destroySession,
  getSession,
  hasSession,
  touchSession,
  persistNow,
};
