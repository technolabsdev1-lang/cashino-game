const fs = require('fs');
const path = require('path');
const https = require('https');
const { PUBLIC_DIR } = require('./config');

const MAX_CDN_FILE_SIZE = 8 * 1024 * 1024;
const ALLOWED_EXT = /\.(css|woff2?|ttf|eot|otf)$/i;
const CASINO_ICON_PATH =
  /^\/?sitethemedata\.com\/casino_icons\/(?:lc|vc|fantasy|other)\/[A-Za-z0-9._-]+\.(?:gif|png|jpe?g|webp)$/i;
const SPRINT_ASSET_PATH =
  /^\/?wver\.sprintstat(?:icdata|a)\.com\/v238\/static\/(?:admin|front)\/(?:img|fonts|css|js)\/[A-Za-z0-9._\/-]+\.(?:gif|png|jpe?g|webp|svg|ico|woff2?|ttf|eot|otf|css|js)$/i;
const inFlight = new Map();

function isGoogleCssPath(pathname) {
  return /^\/?fonts\.googleapis\.com\/css/i.test(String(pathname || ''));
}

function isCasinoIconPath(pathname) {
  return CASINO_ICON_PATH.test(String(pathname || ''));
}

function isAllowedCdnPath(pathname) {
  const value = String(pathname || '');
  if (isGoogleCssPath(value)) return true;
  if (/^\/?fonts\.gstatic\.com\//i.test(value) && ALLOWED_EXT.test(value)) return true;
  if (isCasinoIconPath(value)) return true;
  if (SPRINT_ASSET_PATH.test(value)) return true;
  return false;
}

function casinoIconCandidates(pathname) {
  const match = String(pathname || '').match(
    /^\/?(sitethemedata\.com\/casino_icons\/(?:lc|vc|fantasy|other)\/)([A-Za-z0-9._-]+?)(\.(?:gif|png|jpe?g|webp))$/i
  );
  if (!match) return [];
  const prefix = '/' + match[1];
  const stem = match[2];
  const ext = match[3];
  const out = [];
  [ext, '.jpg', '.jpeg', '.gif', '.png', '.webp'].forEach((item) => {
    const next = prefix + stem + item;
    if (!out.includes(next)) out.push(next);
  });
  return out;
}

function localCachePath(pathname, search = '') {
  const clean = String(pathname || '').replace(/^\/+/, '');
  let relative = clean;
  if (isGoogleCssPath(clean)) {
    return path.join(PUBLIC_DIR, 'css', 'google-fonts.css');
  }
  const dest = path.resolve(PUBLIC_DIR, relative);
  const rel = path.relative(PUBLIC_DIR, dest);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return dest;
}

function rewriteFontCss(text) {
  return String(text || '')
    .replace(/https?:\/\/fonts\.googleapis\.com\/css[^)"'\s]*/gi, '/css/google-fonts.css')
    .replace(/https?:\/\/fonts\.googleapis\.com/gi, '/fonts.googleapis.com')
    .replace(/https?:\/\/fonts\.gstatic\.com/gi, '/fonts.gstatic.com');
}

function fetchRemote(url, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        timeout: 15000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/css,image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const next = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          fetchRemote(next, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('CDN status ' + res.statusCode));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_CDN_FILE_SIZE) {
            res.destroy();
            reject(new Error('CDN file too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );
    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy();
      reject(new Error('CDN timeout'));
    });
  });
}

async function cacheRemotePath(pathname, search = '') {
  const dest = localCachePath(pathname, search);
  if (!dest) return null;
  if (fs.existsSync(dest) && fs.statSync(dest).isFile()) return dest;
  if (inFlight.has(dest)) return inFlight.get(dest);

  const job = (async () => {
    const remotePath = String(pathname)
      .replace(/^\/+/, '')
      .replace(/^wver\.sprintstata\.com/i, 'wver.sprintstaticdata.com');
    const remoteUrl = 'https://' + remotePath + String(search || '');
    const raw = await fetchRemote(remoteUrl);
    const buffer = /\.css$/i.test(dest) || isGoogleCssPath(pathname)
      ? Buffer.from(rewriteFontCss(raw.toString('utf8')), 'utf8')
      : raw;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
    return dest;
  })();

  inFlight.set(dest, job);
  try {
    return await job;
  } catch (_) {
    return null;
  } finally {
    inFlight.delete(dest);
  }
}

async function fetchAndCacheCdnAsset(pathname, search = '') {
  if (!isAllowedCdnPath(pathname)) return null;
  if (isCasinoIconPath(pathname)) {
    const candidates = casinoIconCandidates(pathname);
    for (const candidate of candidates) {
      const dest = localCachePath(candidate);
      if (dest && fs.existsSync(dest) && fs.statSync(dest).isFile()) return dest;
    }
    for (const candidate of candidates) {
      const cached = await cacheRemotePath(candidate);
      if (cached) return cached;
    }
    return null;
  }
  return cacheRemotePath(pathname, search);
}

module.exports = { fetchAndCacheCdnAsset, rewriteFontCss, isAllowedCdnPath };
