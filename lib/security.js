const path = require('path');
const crypto = require('crypto');
const { ROOT_DIR, PUBLIC_DIR } = require('../config');

const SENSITIVE_NAME = /(^|\/)(\.env|\.git|database\.json|package-lock\.json)(\/|$)/i;
const SENSITIVE_DIR = /(^|\/)(data|lib|node_modules|\.git)(\/|$)/i;
const ROOT_CODE = /^(app|server|db|config|routes)\.js$/i;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 20;

const loginAttempts = new Map();

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function isSafeUrlPath(value) {
  const raw = String(value || '');
  if (raw.includes('\0')) return false;
  if (raw.includes('..') || raw.includes('%2e') || raw.includes('%2E')) return false;
  return true;
}

function isInsideDir(filePath, baseDir) {
  const resolved = path.resolve(filePath);
  const base = path.resolve(baseDir);
  const rel = path.relative(base, resolved);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isSensitivePath(filePath) {
  const resolved = path.resolve(filePath);
  const rel = path.relative(ROOT_DIR, resolved).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return true;
  if (SENSITIVE_NAME.test(rel) || SENSITIVE_DIR.test(rel)) return true;
  if (ROOT_CODE.test(path.basename(rel)) && !rel.includes('/')) return true;
  return false;
}

function isPublicAssetPath(filePath) {
  return isInsideDir(filePath, PUBLIC_DIR) && !isSensitivePath(filePath);
}

function clientIp(req) {
  const remote = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  const forwarded = String((req && req.headers && req.headers['x-forwarded-for']) || '');
  const hops = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
  // Only a local reverse proxy may set the client address. A browser cannot spoof it.
  if (remote === '127.0.0.1' || remote === '::1') {
    return hops[hops.length - 1] || remote || 'unknown';
  }
  return remote || 'unknown';
}

function isHttpsRequest(req) {
  const xfProto = String((req && req.headers && req.headers['x-forwarded-proto']) || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const xfSsl = String((req && req.headers && req.headers['x-forwarded-ssl']) || '').toLowerCase();
  return xfProto === 'https' || xfSsl === 'on' || Boolean(req && req.socket && req.socket.encrypted);
}

function isBlockedRequestPath(pathname) {
  const clean = String(pathname || '').replace(/^\/+/, '').split('?')[0].toLowerCase();
  if (!clean) return false;
  if (clean === '.env' || clean.endsWith('/.env') || clean.includes('/.env.') || clean.startsWith('.env')) return true;
  if (clean.startsWith('.git') || clean.includes('/.git')) return true;
  if (clean.startsWith('data/') || clean.startsWith('lib/') || clean.startsWith('admin/src/') || clean.startsWith('admin/data/')) return true;
  if (clean.startsWith('node_modules/') || clean.startsWith('backups/') || clean.startsWith('routes/')) return true;
  if (/(^|\/)(package(-lock)?\.json|database\.json|sessions\.json|client-sessions\.json)$/i.test(clean)) return true;
  if (/\.(env|sql|pem|key|p12|pfx|crt|bak)$/i.test(clean)) return true;
  return false;
}

function tooManyLogins(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.start > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { start: now, count: 1 });
    return false;
  }
  rec.count += 1;
  if (loginAttempts.size > 2000) {
    for (const [key, row] of loginAttempts) {
      if (now - row.start > LOGIN_WINDOW_MS) loginAttempts.delete(key);
    }
  }
  return rec.count > LOGIN_MAX_ATTEMPTS;
}

function clearLoginAttempts(req) {
  loginAttempts.delete(clientIp(req));
}

function isValidUsername(name) {
  return /^[a-zA-Z0-9._-]{3,32}$/.test(String(name || ''));
}

function publicAccount(account) {
  if (!account) return null;
  const copy = { ...account };
  delete copy.password;
  delete copy.pass;
  delete copy.twofactorsecret;
  delete copy.verifytoken;
  delete copy.secret;
  return copy;
}

function cookieHeader(name, value, extra = '') {
  return `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax; HttpOnly${extra}`;
}

function applySecurityHeaders(res, req) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://demo.nanocosmos.de https://wgt-s3-cdn.statscore.com https://*.statscore.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://wgt-s3-cdn.statscore.com https://*.statscore.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com https://fonts.googleapis.com https://wgt-s3-cdn.statscore.com https://*.statscore.com",
    "connect-src 'self' https: wss: ws:",
    "frame-src 'self' https:",
    "media-src 'self' blob: https:",
    "worker-src 'self' blob:",
  ].join('; '));
  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

module.exports = {
  generateToken,
  isSafeUrlPath,
  isInsideDir,
  isSensitivePath,
  isPublicAssetPath,
  clientIp,
  isHttpsRequest,
  isBlockedRequestPath,
  tooManyLogins,
  clearLoginAttempts,
  isValidUsername,
  publicAccount,
  cookieHeader,
  applySecurityHeaders,
};
