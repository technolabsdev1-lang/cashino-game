const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { MAX_CACHE_FILE_SIZE } = require('../config');
const { encryptAES } = require('./crypto');
const { applySecurityHeaders, isHttpsRequest } = require('./security');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.php': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

const fileCache = new Map();

function detectContentType(filePath, buffer) {
  const lowerPath = filePath.toLowerCase().replace(/\\/g, '/');
  const ext = path.extname(filePath).toLowerCase();

  if (lowerPath.includes('sweetalert') || lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
    return 'application/javascript; charset=utf-8';
  }
  if (lowerPath.includes('animate.css') || lowerPath.endsWith('.css')) {
    return 'text/css; charset=utf-8';
  }
  if (MIME_TYPES[ext]) return MIME_TYPES[ext];

  if (buffer && buffer.length > 0) {
    const head = buffer.slice(0, 150).toString('utf8').trim();
    if (head.startsWith('{') || head.startsWith('[')) return 'application/json; charset=utf-8';
    if (
      head.startsWith('/*!') ||
      head.startsWith('!function') ||
      head.startsWith('(function') ||
      head.startsWith('var ') ||
      head.startsWith('let ') ||
      head.startsWith('const ') ||
      head.startsWith('window.') ||
      head.startsWith('function(') ||
      head.startsWith('"use strict"') ||
      head.startsWith("'use strict'")
    ) {
      return 'application/javascript; charset=utf-8';
    }
    if (head.startsWith('<!doctype') || head.startsWith('<!DOCTYPE') || head.startsWith('<html')) {
      return 'text/html; charset=utf-8';
    }
    if (head.startsWith('@charset') || head.startsWith('@import') || head.startsWith(':root')) {
      return 'text/css; charset=utf-8';
    }
  }

  return 'application/octet-stream';
}

const WELCOME_BRAND = 'PHBJl777';
const WELCOME_TEXT = `Welcome to ${WELCOME_BRAND}`;
const WELCOME_HEX_FROM = '\\x57\\x65\\x6c\\x63\\x6f\\x6d\\x65\\x20\\x74\\x6f\\x20\\x61\\x6c\\x6c\\x70\\x61\\x6e\\x65\\x6c\\x37\\x37\\x37\\x2e\\x6e\\x6f\\x77';
const WELCOME_HEX_TO = '\\x57\\x65\\x6c\\x63\\x6f\\x6d\\x65\\x20\\x74\\x6f\\x20\\x50\\x48\\x42\\x4a\\x6c\\x37\\x37\\x37';

function applyWelcomeBrand(text) {
  return String(text)
    .split(WELCOME_HEX_FROM).join(WELCOME_HEX_TO)
    .replace(/Welcome to Admin Panel/g, WELCOME_TEXT)
    .replace(/Welcome to allpanel777\.(?:now|com)/gi, WELCOME_TEXT);
}

function getCachedFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const cached = fileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached;
    if (stat.size > MAX_CACHE_FILE_SIZE) return null;

    let rawBuffer = fs.readFileSync(filePath);
    const baseName = path.basename(filePath);
    if (baseName === 'index.html' || /app\.bundle/i.test(baseName)) {
      rawBuffer = Buffer.from(applyWelcomeBrand(rawBuffer.toString('utf8')), 'utf8');
    }
    const contentType = detectContentType(filePath, rawBuffer);
    const isCompressible =
      contentType.includes('javascript') ||
      contentType.includes('json') ||
      contentType.includes('text') ||
      contentType.includes('css') ||
      contentType.includes('html') ||
      contentType.includes('svg');

    const compressed = compressBuffer(rawBuffer, isCompressible);
    const hash = crypto.createHash('md5').update(rawBuffer).digest('hex').substring(0, 16);
    const entry = {
      mtimeMs: stat.mtimeMs,
      contentType,
      rawBuffer,
      gzippedBuffer: compressed.gzipped,
      brotliBuffer: compressed.brotli,
      etag: `"${stat.size.toString(16)}-${hash}"`,
      isStaticAsset: !contentType.includes('text/html'),
    };

    fileCache.set(filePath, entry);
    return entry;
  } catch (err) {
    return null;
  }
}

function applyCors(req, res) {
  applySecurityHeaders(res, req);
  const origin = String((req && req.headers && req.headers.origin) || '').trim();
  const host = String((req && req.headers && req.headers.host) || '').split(',')[0].trim();
  if (!origin || !host) return;
  try {
    const parsed = new URL(origin);
    if (parsed.host.toLowerCase() !== host.toLowerCase()) return;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Accept-Encoding, Token, token, x-access-token, x-client-fingerprint, x-fingerprint-event-id'
    );
    res.setHeader('Vary', 'Origin');
  } catch (_) {}
}

function cookieSecureFlag(req) {
  return isHttpsRequest(req) ? '; Secure' : '';
}

function compressBuffer(rawBuffer, compressible) {
  if (!compressible || !rawBuffer || rawBuffer.length < 256) {
    return { gzipped: null, brotli: null };
  }
  let gzipped = null;
  let brotli = null;
  try {
    gzipped = zlib.gzipSync(rawBuffer, { level: 6 });
  } catch (_) {
    gzipped = null;
  }
  try {
    const quality = rawBuffer.length > 700000 ? 4 : 5;
    brotli = zlib.brotliCompressSync(rawBuffer, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: rawBuffer.length,
      },
    });
    if (gzipped && brotli.length >= gzipped.length) brotli = null;
  } catch (_) {
    brotli = null;
  }
  return { gzipped, brotli };
}

function pickEncoded(acceptEncoding, rawBuffer, gzipped, brotli) {
  const accept = String(acceptEncoding || '');
  if (brotli && accept.includes('br')) {
    return { body: brotli, encoding: 'br' };
  }
  if (gzipped && accept.includes('gzip')) {
    return { body: gzipped, encoding: 'gzip' };
  }
  return { body: rawBuffer, encoding: '' };
}

function rewriteLocalCdnUrls(text) {
  return String(text)
    .replace(/https?:\/\/sitethemedata\.com/g, '/sitethemedata.com')
    .replace(/\/\/sitethemedata\.com/g, '/sitethemedata.com')
    .replace(/https?:\/\/wver\.sprintstaticdata\.com/g, '/wver.sprintstaticdata.com')
    .replace(/\/\/wver\.sprintstaticdata\.com/g, '/wver.sprintstaticdata.com');
}

function sendJsonResponse(res, statusCode, data, acceptEncoding = '') {
  const jsonString = rewriteLocalCdnUrls(typeof data === 'string' ? data : JSON.stringify(data));
  const buffer = Buffer.from(jsonString, 'utf8');

  const finish = (payload, extraHeaders = {}) => {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': payload.length,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    };
    const existingCookie = res.getHeader('Set-Cookie');
    if (existingCookie && !headers['Set-Cookie']) {
      headers['Set-Cookie'] = existingCookie;
    }
    res.writeHead(statusCode, headers);
    res.end(payload);
  };

  const encoded = pickEncoded(acceptEncoding, buffer, null, null);
  if (buffer.length > 512 && (acceptEncoding.includes('br') || acceptEncoding.includes('gzip'))) {
    const compressed = compressBuffer(buffer, true);
    const chosen = pickEncoded(acceptEncoding, buffer, compressed.gzipped, compressed.brotli);
    finish(chosen.body, chosen.encoding ? { 'Content-Encoding': chosen.encoding, Vary: 'Accept-Encoding' } : { Vary: 'Accept-Encoding' });
    return;
  }

  finish(encoded.body);
}

function sendEncryptedAdminResponse(res, payload, acceptEncoding = '') {
  sendJsonResponse(res, 200, { data: encryptAES(payload) }, acceptEncoding);
}

function sendCachedFile(req, res, filePath) {
  const cached = getCachedFile(filePath);
  const clientEtag = req.headers['if-none-match'];

  if (cached) {
    if (clientEtag && clientEtag === cached.etag) {
      res.writeHead(304, {
        ETag: cached.etag,
        'Cache-Control': cached.isStaticAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=30, must-revalidate',
      });
      res.end();
      return;
    }

    const acceptEncoding = req.headers['accept-encoding'] || '';
    const headers = {
      'Content-Type': cached.contentType,
      ETag: cached.etag,
      Vary: 'Accept-Encoding',
      'Cache-Control': cached.isStaticAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=30, must-revalidate',
    };

    const encoded = pickEncoded(acceptEncoding, cached.rawBuffer, cached.gzippedBuffer, cached.brotliBuffer);
    if (encoded.encoding) headers['Content-Encoding'] = encoded.encoding;
    headers['Content-Length'] = encoded.body.length;
    res.writeHead(200, headers);
    res.end(encoded.body);
    return;
  }

  const rawBuffer = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': detectContentType(filePath, rawBuffer),
    'Cache-Control': 'public, max-age=31536000',
  });
  res.end(rawBuffer);
}

module.exports = {
  MIME_TYPES,
  detectContentType,
  getCachedFile,
  compressBuffer,
  pickEncoded,
  applyCors,
  cookieSecureFlag,
  rewriteLocalCdnUrls,
  sendJsonResponse,
  sendEncryptedAdminResponse,
  sendCachedFile,
};
