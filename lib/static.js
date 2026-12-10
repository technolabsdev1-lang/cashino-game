const fs = require('fs');
const path = require('path');
const { ROOT_DIR, PUBLIC_DIR } = require('../config');
const { isSafeUrlPath, isInsideDir, isSensitivePath } = require('./security');

const EXISTING_FILE_CACHE = new Map();

const PATH_ALIASES = [
  [/^public\//, ''],
  [/^firebase-messaging-sw\.js$/, 'js/firebase-messaging-sw.js'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/css\//, 'css/'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/js\//, 'js/'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/fonts\//, 'fonts/'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/img\//, 'img/'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/sounds\//, 'sounds/'],
  [/^wver\.sprintstaticdata\.com\/v238\/static\/front\/plugin\/owl\/assets\//, 'css/'],
  [/^static\/front\/js\//, 'js/'],
  [/^use\.fontawesome\.com\/releases\/v5\.7\.0\/css\/all\.css$/, 'css/fontawesome.css'],
  [/^use\.fontawesome\.com\/releases\/v5\.7\.0\/webfonts\//, 'fonts/'],
  [/^code\.jquery\.com\/jquery-3\.5\.1\.min\.js$/, 'js/jquery.min.js'],
  [/^cdnjs\.cloudflare\.com\/ajax\/libs\/bodymovin\/5\.5\.3\/lottie_svg\.min\.js$/, 'js/lottie.min.js'],
  [/^cdn\.jsdelivr\.net\/npm\/animate\.css@3\.5\.1(\.css)?$/, 'css/animate.css'],
  [/^cdn\.jsdelivr\.net\/npm\/sweetalert2@11(\.js)?$/, 'js/sweetalert2.js'],
  [/^cdn\.jsdelivr\.net\/npm\/@thumbmarkjs\/thumbmarkjs\/dist\/thumbmark\.umd\.js$/, 'js/thumbmark.js'],
  [/^cdn\.metered\.ca\/sdk\/video\/1\.4\.6\/sdk\.min\.js$/, 'js/metered-video.js'],
  [/^www\.gstatic\.com\/firebasejs\/11\.5\.0\/firebase-app-compat\.js$/, 'js/firebase-app.js'],
  [/^www\.gstatic\.com\/firebasejs\/11\.5\.0\/firebase-messaging-compat\.js$/, 'js/firebase-messaging.js'],
  [/^sitethemedata\.com\/sitethemes\/allpanel777\.com\/front\/theme\.css$/, 'css/theme.css'],
  [/^sitethemedata\.com\/sitethemes\/allpanel777\.com\/front\/logo\.png$/, 'img/logo.png'],
  [/^sitethemedata\.com\//, 'sitethemedata.com/'],
];

const ADMIN_PUBLIC_DIR = path.join(ROOT_DIR, 'admin', 'public');

const FALLBACK_DIRS = [
  ROOT_DIR,
  PUBLIC_DIR,
  path.join(PUBLIC_DIR, 'sitethemedata.com'),
  ADMIN_PUBLIC_DIR,
  path.join(ROOT_DIR, 'admin'),
  path.join(ROOT_DIR, 'admin', 'www.allpanel777.now'),
];

const EXT_VARIANTS = ['', '.js', '.css', '.json', '.html', '.php', '.png', '.webp', '.svg'];

function existingFile(filePath) {
  if (EXISTING_FILE_CACHE.has(filePath)) {
    return EXISTING_FILE_CACHE.get(filePath);
  }

  try {
    const stat = fs.statSync(filePath);
    if (stat.isFile()) {
      EXISTING_FILE_CACHE.set(filePath, filePath);
      return filePath;
    }
    if (stat.isDirectory()) {
      const indexHtml = path.join(filePath, 'index.html');
      if (fs.existsSync(indexHtml) && fs.statSync(indexHtml).isFile()) {
        EXISTING_FILE_CACHE.set(filePath, indexHtml);
        return indexHtml;
      }
      const indexPhp = path.join(filePath, 'index.php');
      if (fs.existsSync(indexPhp) && fs.statSync(indexPhp).isFile()) {
        EXISTING_FILE_CACHE.set(filePath, indexPhp);
        return indexPhp;
      }
    }
  } catch (err) {
    EXISTING_FILE_CACHE.set(filePath, null);
    return null;
  }

  EXISTING_FILE_CACHE.set(filePath, null);
  return null;
}

function aliasToPublic(cleanPath) {
  for (const [pattern, target] of PATH_ALIASES) {
    if (pattern.test(cleanPath)) {
      return cleanPath.replace(pattern, target);
    }
  }
  return null;
}

function forgetExistingFile(filePath) {
  if (filePath) EXISTING_FILE_CACHE.delete(filePath);
}

function isCdnAssetPath(pathname) {
  const clean = String(pathname || '').replace(/^\/+/, '');
  return (
    clean.startsWith('wver.sprintstaticdata.com/') ||
    clean.startsWith('sitethemedata.com/') ||
    clean.startsWith('fonts.googleapis.com/') ||
    clean.startsWith('fonts.gstatic.com/')
  );
}

function casinoTabIconFallback(relative) {
  const match = String(relative || '').match(/^(.*img\/casino-tab-icons\/)[^/]+\/([^/]+)$/i);
  if (!match) return null;
  return firstExisting([
    path.join(PUBLIC_DIR, `${match[1]}4/${match[2]}`),
    path.join(PUBLIC_DIR, `${match[1]}null/${match[2]}`),
  ]);
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    const found = existingFile(candidate);
    if (found) return found;
  }
  return null;
}

function isAdminSpaPath(clean) {
  const normalized = String(clean || '').replace(/\/+$/, '');
  if (normalized === 'admin' || normalized === 'admin.html') return true;
  if (!normalized.startsWith('admin/')) return false;
  if (normalized.startsWith('admin/pages/')) return false;
  const last = normalized.split('/').pop() || '';
  return !/\.[a-z0-9]+$/i.test(last);
}

function resolveAdminPublicFile(clean) {
  if (!clean) return null;
  const found = existingFile(path.join(ADMIN_PUBLIC_DIR, clean));
  if (found && isInsideDir(found, ADMIN_PUBLIC_DIR) && !isSensitivePath(found)) {
    return found;
  }
  return null;
}

function sharedPublicFile(clean) {
  const candidates = [];
  if (clean.startsWith('images/')) {
    const rest = clean.slice('images/'.length);
    const base = path.basename(rest);
    candidates.push(path.join(PUBLIC_DIR, 'img', rest));
    candidates.push(path.join(PUBLIC_DIR, 'images', rest));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/lc', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/vc', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/fantasy', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/common/wel-banner', base));
  }
  if (clean === 'js/jquery-3.5.1.min.js') {
    candidates.push(path.join(PUBLIC_DIR, 'js/jquery.min.js'));
  }
  if (clean === 'js/lottie_svg.min.js') {
    candidates.push(path.join(PUBLIC_DIR, 'js/lottie.min.js'));
  }
  const found = firstExisting(candidates);
  if (found && isInsideDir(found, PUBLIC_DIR) && !isSensitivePath(found)) return found;
  return null;
}

function resolveFilePath(pathname) {
  let clean = String(pathname || '').replace(/^\/+/, '');
  if (!isSafeUrlPath(clean)) return null;

  // Older admin joins produced casino_icons/lc//lc/file.jpg — collapse to lc/file.jpg
  clean = clean
    .replace(/casino_icons\/(?:lc|vc)\/+lc\//gi, 'casino_icons/lc/')
    .replace(/casino_icons\/(?:lc|vc)\/+vc\//gi, 'casino_icons/vc/')
    .replace(/\/{2,}/g, '/');

  if (!clean || clean === 'index.html') {
    return path.join(ROOT_DIR, 'index.html');
  }

  if (isAdminSpaPath(clean)) {
    const adminHtml = existingFile(path.join(ADMIN_PUBLIC_DIR, 'admin.html'));
    if (adminHtml) return adminHtml;
  }

  const fromPublicUrl = clean.startsWith('public/');
  const fromCdnHost = clean.startsWith('wver.') || clean.startsWith('sitethemedata.');
  if (!fromPublicUrl && !fromCdnHost) {
    const adminAsset = resolveAdminPublicFile(clean);
    if (adminAsset) return adminAsset;
  }

  if (clean === 'casino/play' || clean.startsWith('casino/play?')) {
    return path.join(PUBLIC_DIR, 'casino-play.html');
  }

  if (clean === 'casino/aviator' || clean.startsWith('casino/aviator?')) {
    return path.join(PUBLIC_DIR, 'casino-aviator.html');
  }

  if (clean === 'casino/error.html' || clean === 'casino/error') {
    return path.join(PUBLIC_DIR, 'casino-error.html');
  }

  const publicRelative = aliasToPublic(clean);
  if (publicRelative !== null && isSafeUrlPath(publicRelative)) {
    const publicFile = existingFile(path.join(PUBLIC_DIR, publicRelative))
      || casinoTabIconFallback(publicRelative);
    if (publicFile && isInsideDir(publicFile, PUBLIC_DIR) && !isSensitivePath(publicFile)) {
      return publicFile;
    }
  }

  const directPublic = existingFile(path.join(PUBLIC_DIR, clean));
  if (directPublic && isInsideDir(directPublic, PUBLIC_DIR) && !isSensitivePath(directPublic)) {
    return directPublic;
  }

  const shared = sharedPublicFile(clean);
  if (shared) return shared;

  for (const baseDir of FALLBACK_DIRS) {
    for (const ext of EXT_VARIANTS) {
      const found = existingFile(path.join(baseDir, clean + ext));
      if (!found || isSensitivePath(found)) continue;
      if (
        isInsideDir(found, PUBLIC_DIR)
        || isInsideDir(found, ADMIN_PUBLIC_DIR)
        || isInsideDir(found, path.join(ROOT_DIR, 'admin'))
      ) {
        return found;
      }
      if (path.resolve(found) === path.join(ROOT_DIR, 'index.html')) {
        return found;
      }
    }
  }

  return null;
}

function isAssetRequest(pathname) {
  return (
    /\.(js|css|json|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|otf|mp4|webm|mp3)$/i.test(pathname) ||
    pathname.includes('cdn.') ||
    pathname.includes('fonts.') ||
    pathname.includes('sitethemedata.com') ||
    pathname.includes('/static/') ||
    pathname.startsWith('/public/')
  );
}

function shouldSkipSpaFallback(pathname) {
  const clean = String(pathname || '');
  return (
    isCdnAssetPath(clean) ||
    clean === '/casino/play' ||
    clean.startsWith('/casino/play?') ||
    clean === '/casino/aviator' ||
    clean.startsWith('/casino/aviator?') ||
    clean === '/casino/error' ||
    clean === '/casino/error.html' ||
    clean.startsWith('/newmediaplayer') ||
    clean.startsWith('/mediaplayer') ||
    clean.startsWith('/casino-video') ||
    clean.startsWith('/casinotv') ||
    clean.startsWith('/casino-stream') ||
    clean.startsWith('/sporttv') ||
    clean.startsWith('/live-src') ||
    clean.includes('demoerrorpage') ||
    clean.includes('/wver.sprintstaticdata.com/')
  );
}

module.exports = {
  resolveFilePath,
  isAssetRequest,
  shouldSkipSpaFallback,
  isCdnAssetPath,
  aliasToPublic,
  forgetExistingFile,
  ADMIN_PUBLIC_DIR,
};
