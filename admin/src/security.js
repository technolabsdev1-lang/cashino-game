const path = require('path');
const { getPool } = require('./db');
const { PUBLIC_DIR, SHARED_PUBLIC_DIR, SITE_DIR, normalizeRole, isStaffRole, isPanelRole, panelLvlForRole } = require('./config');

/** Align with 12h cookie; client idle-logout.js enforces the 5-minute UX timeout. */
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 12 * 60 * 60 * 1000);
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const MAX_BODY_BYTES = 1024 * 1024;
const API_WINDOW_MS = 60 * 1000;
const API_MAX_REQUESTS = 180;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS', 'HEAD']);

const loginAttempts = new Map();
const requestBuckets = new Map();

function isHttpsReq(req) {
  const xfProto = String((req && req.headers && req.headers['x-forwarded-proto']) || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const xfSsl = String((req && req.headers && req.headers['x-forwarded-ssl']) || '').toLowerCase();
  return xfProto === 'https' || xfSsl === 'on' || Boolean(req && req.socket && req.socket.encrypted);
}

function clientIp(req) {
  const remote = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  const forwarded = String((req && req.headers && req.headers['x-forwarded-for']) || '');
  const hops = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
  if (remote === '127.0.0.1' || remote === '::1') {
    return hops[hops.length - 1] || remote || 'unknown';
  }
  return remote || 'unknown';
}

function applySecurityHeaders(res, req) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://demo.nanocosmos.de",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com https://fonts.googleapis.com",
    "connect-src 'self' https: wss: ws:",
    "frame-src 'self' https:",
    "media-src 'self' blob: https:",
    "worker-src 'self' blob:",
  ].join('; '));
  if (isHttpsReq(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function applyCors(req, res) {
  const origin = String((req && req.headers && req.headers.origin) || '').trim();
  const host = String((req && req.headers && req.headers.host) || '').split(',')[0].trim();
  if (!origin || !host) return;
  try {
    const parsed = new URL(origin);
    if (parsed.host.toLowerCase() === host.toLowerCase()) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Vary', 'Origin');
    }
  } catch (_) {}
}

function pruneBuckets(map, now, windowMs) {
  if (map.size < 2000) return;
  for (const [key, rec] of map) {
    if (now - rec.start > windowMs) map.delete(key);
  }
}

function tooManyRequests(req, bucket, limit, windowMs) {
  const ip = clientIp(req);
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  pruneBuckets(requestBuckets, now, windowMs);
  const rec = requestBuckets.get(key);
  if (!rec || now - rec.start > windowMs) {
    requestBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  rec.count += 1;
  return rec.count > limit;
}

function tooManyApiRequests(req) {
  return tooManyRequests(req, 'api', API_MAX_REQUESTS, API_WINDOW_MS);
}

function isProbePath(reqPath) {
  const value = String(reqPath || '').toLowerCase();
  if (!value) return false;
  if (/\.(env|git|bak|sql|pem|key|p12|pfx|crt|ini)$/i.test(value)) return true;
  return /(?:^|\/)(?:phpinfo(?:\.php)?|wp-admin|wp-login|xmlrpc\.php|cgi-bin|\.git|\.svn|server-status|actuator|vendor\/phpunit|phpmyadmin|adminer|sessions\.json|package\.json|package-lock\.json)(?:\/|$)/i.test(
    value
  );
}

function publicError(err, fallback = 'Request failed') {
  const message = err && err.code === 'LIMIT' ? err.message : fallback;
  return message;
}

function cleanToken(value) {
  return String(value || '')
    .replace(/^Bearer\s+/i, '')
    .trim()
    .replace(/^"+|"+$/g, '');
}

function unwrapStoredToken(value) {
  const cleaned = cleanToken(value);
  if (!cleaned) return '';
  if (cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object') {
        return cleanToken(parsed.value || parsed.token || '');
      }
    } catch (_) {}
  }
  return cleaned;
}

function cookieToken(req) {
  const raw = String(req.headers.cookie || '');
  const match = raw.match(/(?:^|;\s*)admin_session=([^;]+)/);
  if (!match) return '';
  try {
    return cleanToken(decodeURIComponent(match[1]));
  } catch (_) {
    return cleanToken(match[1]);
  }
}

function getToken(req, payload = {}) {
  return (
    unwrapStoredToken(req.headers.authorization) ||
    cookieToken(req) ||
    unwrapStoredToken(payload.token || payload.admin_token)
  );
}

function setSessionCookie(res, token, req) {
  // Persist across refresh; idle logout (5 min) is enforced via session.at + idle-logout.js.
  const secure = isHttpsReq(req) ? '; Secure' : '';
  const maxAge = `; Max-Age=${12 * 60 * 60}`;
  const cookie = `admin_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAge}`;
  const marker = `admin_sess=1; Path=/; SameSite=Lax${secure}${maxAge}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, cookie, marker) : [cookie, marker]);
}

function clearSessionCookie(res, req) {
  const secure = isHttpsReq(req) ? '; Secure' : '';
  const cookie = `admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  const marker = `admin_sess=; Path=/; SameSite=Lax; Max-Age=0${secure}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, cookie, marker) : [cookie, marker]);
}

function getSession(req, payload = {}) {
  const token = getToken(req, payload);
  if (!token) return null;
  let sessions;
  try {
    sessions = require('./auth').sessions;
  } catch (_) {
    return null;
  }
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - Number(session.at || 0) > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  session.at = Date.now();
  try {
    // Touch is high-frequency; flush to disk in the background (debounced).
    require('./auth').persistSessionsDebounced();
  } catch (_) {}
  return session;
}

async function loadSessionUser(req, payload = {}) {
  const session = getSession(req, payload);
  if (!session?.userId) return null;
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, name, role, status, balance, creditLimit, bettingStatus, upline, createdBy
     FROM users WHERE id = ? LIMIT 1`,
    [String(session.userId)]
  );
  const user = rows[0];
  if (!user) return null;
  if (!isAccountActive(user.status) && !isStaffRole(user.role, user.username)) return null;
  if (!isStaffActor(user)) return null;
  return user;
}

function canSeeAllUsers(role, username) {
  const normalized = normalizeRole(role);
  const uname = String(username || '').toLowerCase();
  return (
    normalized === 'owner' ||
    normalized === 'superadmin' ||
    uname === 'sadmin' ||
    uname === 'superadmin'
  );
}

const DOWNLINE_CACHE_MS = 60 * 1000;
const TREE_CACHE_MS = 60 * 1000;
const downlineCache = new Map();
let treeCache = { at: 0, children: null };

function inSql(values) {
  if (!values || !values.length) return { sql: 'NULL', params: [] };
  return {
    sql: values.map(() => '?').join(','),
    params: values.slice(),
  };
}

async function loadUplineTree(pool) {
  const now = Date.now();
  if (treeCache.children && now - treeCache.at < TREE_CACHE_MS) {
    return treeCache.children;
  }
  const [rows] = await pool.execute('SELECT username, upline, createdBy FROM users');
  const children = new Map();
  rows.forEach((row) => {
    const name = String(row.username || '');
    if (!name) return;
    [row.upline, row.createdBy].forEach((parent) => {
      const key = String(parent || '');
      if (!key || key === name) return;
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(name);
    });
  });
  treeCache = { at: now, children };
  return children;
}

async function getDownlineUsernames(db, actor, options = {}) {
  const includeSelf = options.includeSelf !== false;
  if (!actor || !actor.username) return includeSelf ? [] : [];
  // Super Admin can see every account. Callers that want the tree under one
  // username pass force so the walk still runs.
  if (!options.force && canSeeAllUsers(actor.role, actor.username)) return null;

  const cacheKey = `${String(actor.username)}:${includeSelf ? 1 : 0}`;
  const hit = downlineCache.get(cacheKey);
  const now = Date.now();
  if (hit && now - hit.at < DOWNLINE_CACHE_MS) return hit.names;

  const pool = db || (await getPool());
  const children = await loadUplineTree(pool);

  const seen = new Set();
  const queue = [String(actor.username)];
  while (queue.length) {
    const current = queue.shift();
    const next = children.get(current) || [];
    next.forEach((child) => {
      if (seen.has(child)) return;
      seen.add(child);
      queue.push(child);
    });
  }
  if (includeSelf) seen.add(String(actor.username));
  else seen.delete(String(actor.username));

  const names = Array.from(seen);
  downlineCache.set(cacheKey, { at: now, names });
  return names;
}

function clearDownlineCache() {
  downlineCache.clear();
  treeCache = { at: 0, children: null };
}

async function canManageTarget(actor, target, db) {
  if (!actor || !target) return false;
  if (canSeeAllUsers(actor.role, actor.username)) return true;
  const uname = String(target.username || target.uname || '');
  if (!uname) return false;
  if (uname === actor.username) return true;
  const names = await getDownlineUsernames(db, actor, { includeSelf: false });
  return Array.isArray(names) && names.includes(uname);
}

function canMoveChips(actor, target) {
  if (!actor || !target) return false;
  const actorName = String(actor.username || '');
  const targetName = String(target.username || target.uname || '');
  if (actorName && targetName && actorName === targetName) return false;
  if (String(actor.id || '') && String(target.id || '') && String(actor.id) === String(target.id)) {
    return false;
  }
  return panelLvlForRole(target.role, target.username || target.uname) > panelLvlForRole(actor.role, actor.username);
}

function isAccountActive(status) {
  const value = String(status == null ? '' : status).trim().toLowerCase();
  if (!value) return true;
  return ['active', 'enabled', 'open', 'ok', '1', 'true', 'yes'].includes(value);
}

function isStaffActor(actor) {
  if (!actor) return false;
  return isPanelRole(actor.role, actor.username);
}

function rateLimitKey(req, username) {
  return `${clientIp(req)}:${String(username || '').toLowerCase()}`;
}

function isLoginRateLimited(req, username) {
  const key = rateLimitKey(req, username);
  const row = loginAttempts.get(key);
  if (!row) return false;
  if (Date.now() - row.start > LOGIN_WINDOW_MS) {
    loginAttempts.delete(key);
    return false;
  }
  return row.count >= LOGIN_MAX_ATTEMPTS;
}

function recordLoginFailure(req, username) {
  const key = rateLimitKey(req, username);
  const now = Date.now();
  const row = loginAttempts.get(key);
  if (!row || now - row.start > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, { start: now, count: 1 });
    return;
  }
  row.count += 1;
}

function recordLoginSuccess(req, username) {
  loginAttempts.delete(rateLimitKey(req, username));
}

function sanitizeRequestPath(reqPath) {
  let clean = String(reqPath || '').split('?')[0];
  try {
    clean = decodeURIComponent(clean);
  } catch (_) {
    return null;
  }
  clean = path.posix.normalize(clean.replace(/\\/g, '/'));
  if (!clean.startsWith('/') || clean.includes('\0')) return null;
  if (clean.split('/').includes('..')) return null;
  return clean;
}

function isSafeStaticFile(filePath) {
  const resolved = path.resolve(filePath);
  const roots = [PUBLIC_DIR, SHARED_PUBLIC_DIR, SITE_DIR].map((dir) => path.resolve(dir));
  const inside = roots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
  if (!inside) return false;
  const base = path.basename(resolved);
  if (base.startsWith('.')) return false;
  if (/^\.env/i.test(base) || /\.(pem|key|p12|pfx|crt|sql)$/i.test(base)) return false;
  if (/^(package(-lock)?\.json|sessions\.json)$/i.test(base)) return false;
  const rel = path.relative(path.resolve(PUBLIC_DIR), resolved).replace(/\\/g, '/');
  const sharedRel = path.relative(path.resolve(SHARED_PUBLIC_DIR), resolved).replace(/\\/g, '/');
  const siteRel = path.relative(path.resolve(SITE_DIR), resolved).replace(/\\/g, '/');
  const outside = (relPath) => relPath.startsWith('..') || path.isAbsolute(relPath);
  if (outside(rel) && outside(sharedRel) && outside(siteRel)) {
    return false;
  }
  return true;
}

function isSafeApiPath(apiPath) {
  const value = String(apiPath || '');
  return Boolean(value) && !value.includes('..') && !value.includes('\\') && !value.includes('\0');
}

module.exports = {
  SESSION_TTL_MS,
  MAX_BODY_BYTES,
  ALLOWED_METHODS,
  applySecurityHeaders,
  applyCors,
  publicError,
  getToken,
  setSessionCookie,
  clearSessionCookie,
  getSession,
  loadSessionUser,
  canSeeAllUsers,
  canManageTarget,
  canMoveChips,
  getDownlineUsernames,
  clearDownlineCache,
  inSql,
  isStaffActor,
  isAccountActive,
  isLoginRateLimited,
  recordLoginFailure,
  recordLoginSuccess,
  sanitizeRequestPath,
  isSafeStaticFile,
  isSafeApiPath,
  tooManyApiRequests,
  isProbePath,
  isHttpsReq,
  clientIp,
};
