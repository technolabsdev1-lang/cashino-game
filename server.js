/**
 * AllPanel777 unified HTTP server.
 * Serves the public site, admin UI, static assets from /public, and API routes.
 */

const http = require('http');

process.on('unhandledRejection', (err) => {
  console.error('unhandledRejection', err);
});
process.on('uncaughtException', (err) => {
  console.error('uncaughtException', err);
});
const path = require('path');
const { PORT, ROOT_DIR } = require('./config');
const { applyCors, getCachedFile, sendCachedFile, sendJsonResponse } = require('./lib/http');
const { resolveFilePath, isAssetRequest, isCdnAssetPath, shouldSkipSpaFallback, ADMIN_PUBLIC_DIR } = require('./lib/static');
const { fetchAndCacheCdnAsset } = require('./lib/cdn-fallback');
const { handleApiRequest } = require('./routes/api');
const { ensureUsersColumns } = require('./lib/migrate-users');
const { handleCasinoPlayerRequest, handleSportTvRequest, handleSportStreamUrlRequest, handleRtsCdnProxyRequest } = require('./lib/casino-live');
const { handleProviderRequest } = require('./lib/allapistore');
const { attachStreamProxy } = require('./lib/stream-proxy');
const { isSafeUrlPath, isInsideDir, isBlockedRequestPath, clientIp } = require('./lib/security');
const { handleApi: handleAdminApi } = require('./admin/src/api');
const { serveFile: serveAdminFile } = require('./admin/src/static');
const { handleLocalSettings, listPublicBanners } = require('./admin/src/settings');
const { handleLocalWagering } = require('./admin/src/wagering');
const secureAuth = require('./lib/secure-auth');
const db = require('./db');

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) {
        req.destroy();
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost:' + PORT}`);
  let pathname = parsedUrl.pathname;
  try {
    // Keep %2F encoded so /sport/game/:etid/:gameId AES tokens stay one segment.
    pathname = decodeURI(parsedUrl.pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (!isSafeUrlPath(pathname) || isBlockedRequestPath(pathname)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (await handleProviderRequest(req, res, pathname)) {
    return;
  }

  if (await handleSportTvRequest(req, res, pathname)) {
    return;
  }

  if (await handleSportStreamUrlRequest(req, res, pathname)) {
    return;
  }

  if (await handleRtsCdnProxyRequest(req, res, pathname)) {
    return;
  }

  if (await handleCasinoPlayerRequest(req, res, pathname)) {
    return;
  }

  if (pathname === '/sport-score-proxy') {
    let target = null;
    try { target = new URL(parsedUrl.searchParams.get('u') || ''); } catch (_) {}
    if (!target || target.protocol !== 'https:' || target.hostname !== 'widgets.statscore.com') {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    try {
      const upstream = await fetch(target.href, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: req.headers.accept || '*/*',
          Origin: 'https://demoplay.animationprovider.com',
          Referer: 'https://demoplay.animationprovider.com/',
        },
        signal: AbortSignal.timeout(8000),
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(buf);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Score unavailable');
    }
    return;
  }

  const scoreMatch = pathname.match(/^\/sport-score\/(\d{3,12})(?:\/\d+)?\/?$/);
  if (scoreMatch) {
    const eventId = scoreMatch[1];
    const page = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live score</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: #14343a; }
  .d-row { display: flex; width: 100%; height: 100%; }
  .d-col { width: 50%; height: 100%; overflow: hidden; }
  .desktop-none { display: none; }
  @media only screen and (max-width: 767px) {
    .desktop-none { display: block; height: 100%; }
    .mobile-none { display: none; }
    .d-col { width: 100%; }
  }
</style>
</head>
<body>
<div class="desktop-none"><div id="score-mobile"></div></div>
<div class="d-row mobile-none">
  <div class="d-col" id="score-main"></div>
  <div class="d-col" id="score-side"></div>
</div>
<script>
(function () {
  var host = 'https://widgets.statscore.com/';
  function rewrite(url) {
    url = String(url || '');
    if (url.indexOf(host) === 0) return '/sport-score-proxy?u=' + encodeURIComponent(url);
    return url;
  }
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    if (typeof input === 'string') return origFetch.call(this, rewrite(input), init);
    if (input && input.url && String(input.url).indexOf(host) === 0) {
      return origFetch.call(this, rewrite(input.url), init);
    }
    return origFetch.call(this, input, init);
  };
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function () {
    var args = Array.prototype.slice.call(arguments);
    if (args.length > 1) args[1] = rewrite(args[1]);
    return origOpen.apply(this, args);
  };
})();
window.STATSCOREWidgets = window.STATSCOREWidgets || {};
window.STATSCOREWidgets.onLoadCallbacks = window.STATSCOREWidgets.onLoadCallbacks || [];
window.STATSCOREWidgets.onLoad = function (cb) { window.STATSCOREWidgets.onLoadCallbacks.push(cb); };
var embed = document.createElement('script');
embed.src = 'https://wgt-s3-cdn.statscore.com/bundle/Embeder.js';
embed.async = true;
embed.id = 'STATSCOREWidgetsEmbederScript';
document.body.appendChild(embed);
var eventId = '${eventId}';
window.STATSCOREWidgets.onLoad(function (err) {
  if (err || !window.STATSCOREWidgets.WidgetGroup) return;
  var opts = { loader: { enabled: true } };
  var base = { language: 'en', eventId: eventId, ftOnlyAcceptable: false, basicAcceptable: false };
  new window.STATSCOREWidgets.WidgetGroup(document.getElementById('score-mobile'), '6229eb55a74d2a66459fde38', base, opts);
  new window.STATSCOREWidgets.WidgetGroup(document.getElementById('score-main'), '6231af0887f0aa2b78b29ba1', base, opts);
  new window.STATSCOREWidgets.WidgetGroup(document.getElementById('score-side'), '6231af9f87f0aa2b78b29ba3', { language: 'en', eventId: eventId }, opts);
});
</script>
</body>
</html>`;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Frame-Options': 'SAMEORIGIN',
    });
    res.end(page);
    return;
  }

  if (pathname === '/secure-auth-app' || pathname === '/secure-auth-app/' || pathname === '/sitethemedata.com/authp_apk/SecureAuthApp-2.0.apk') {
    sendCachedFile(req, res, path.join(ROOT_DIR, 'public', 'secure-auth-app.html'));
    return;
  }
  if (pathname === '/tg-connect' || pathname === '/tg-connect/') {
    sendCachedFile(req, res, path.join(ROOT_DIR, 'public', 'tg-connect.html'));
    return;
  }

  if (pathname === '/local/banners' || pathname === '/local/banners/') {
    try {
      sendJsonResponse(res, 200, await listPublicBanners());
    } catch (err) {
      sendJsonResponse(res, 200, { home: [], sidebar: [] });
    }
    return;
  }

  if (pathname.startsWith('/local/settings')) {
    try {
      await handleLocalSettings(req, res, pathname);
    } catch (err) {
      sendJsonResponse(res, 500, { status: 500, msg: 'Settings request failed' });
    }
    return;
  }

  if (pathname.startsWith('/local/wagering')) {
    try {
      await handleLocalWagering(req, res, pathname);
    } catch (err) {
      console.error('[wagering]', err);
      sendJsonResponse(res, 500, { status: 500, msg: 'Wagering request failed' });
    }
    return;
  }

  if (pathname === '/local/users/lock' || pathname === '/local/users/lock/') {
    try {
      const { handleLocalUserLock } = require('./admin/src/users');
      await handleLocalUserLock(req, res);
    } catch (err) {
      console.error('[local/users/lock]', err);
      sendJsonResponse(res, 500, { success: false, status: 500, msg: 'Unable to update lock' });
    }
    return;
  }

  if (pathname === '/local/client-ip' || pathname === '/local/client-ip/') {
    sendJsonResponse(res, 200, { ip: clientIp(req) });
    return;
  }

  if (pathname.startsWith('/local/txn-password')) {
    try {
      const { handleTxnPasswordLookup } = require('./admin/src/password');
      handleTxnPasswordLookup(req, res, pathname);
    } catch (err) {
      console.error('[txn-password]', err);
      sendJsonResponse(res, 500, { password: '' });
    }
    return;
  }

  const adminPath = pathname.replace(/\/+$/, '') || '/';
  const lastSeg = adminPath.split('/').pop() || '';
  const isAdminSpa =
    adminPath === '/admin' ||
    adminPath === '/admin.html' ||
    (adminPath.startsWith('/admin/') &&
      !adminPath.startsWith('/admin/pages/') &&
      !/\.[a-z0-9]+$/i.test(lastSeg));
  if (isAdminSpa) {
    serveAdminFile(path.join(ADMIN_PUBLIC_DIR, 'admin.html'), res, req);
    return;
  }

  if (pathname.startsWith('/api/admin')) {
    try {
      await handleAdminApi(req, res, pathname);
    } catch (err) {
      sendJsonResponse(res, 500, { status: 500, msg: 'Request failed' });
    }
    return;
  }

  if (pathname.includes('/api/')) {
    try {
      const body = await readRequestBody(req);
      await handleApiRequest(req, res, parsedUrl, body);
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
    }
    return;
  }

  const resolvedFile = resolveFilePath(pathname);
  if (resolvedFile) {
    if (isInsideDir(resolvedFile, ADMIN_PUBLIC_DIR) || path.basename(resolvedFile) === 'admin.html') {
      serveAdminFile(resolvedFile, res, req);
      return;
    }
    sendCachedFile(req, res, resolvedFile);
    return;
  }

  if (isCdnAssetPath(pathname)) {
    const cachedCdnFile = await fetchAndCacheCdnAsset(pathname);
    if (cachedCdnFile) {
      sendCachedFile(req, res, cachedCdnFile);
      return;
    }
  }

  if (isAssetRequest(pathname) || shouldSkipSpaFallback(pathname)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const defaultIndex = path.join(ROOT_DIR, 'index.html');
  if (getCachedFile(defaultIndex)) {
    sendCachedFile(req, res, defaultIndex);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
  } catch (err) {
    console.error('request failed', req.url, err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (!res.writableEnded) res.end('Internal Server Error');
  }
});

attachStreamProxy(server);

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

const { settleAllOpenBets } = require('./lib/settlement');
setInterval(() => {
  settleAllOpenBets().catch((err) => console.error('[settlement sweep]', err.message));
}, 20000);

server.listen(PORT, async () => {
  try {
    const result = await ensureUsersColumns();
    if (result.added.length) {
      console.log('MySQL users columns added:', result.added.join(', '));
    }
  } catch (err) {
    console.error('MySQL users migration failed:', err.message);
  }
  try {
    secureAuth.startTelegramBot({
      onConnect: async ({ username, chatId, connectId }) => {
        await db.setTwoFactor(username, {
          authId: 2,
          secret: secureAuth.packTeleSecret({ chatId, connectId }),
        });
      },
    });
  } catch (err) {
    console.error('Telegram bot start failed:', err.message);
  }
  console.log('=======================================================');
  console.log('AllPanel777 Unified Server is LIVE');
  console.log(`Main User Site:  http://localhost:${PORT}`);
  console.log(`Admin Dashboard: http://localhost:${PORT}/admin`);
  console.log(`Static assets:   http://localhost:${PORT}/public`);
  console.log('Local Database:  data/database.json');
  console.log('MySQL users:     allpanel_b2b.users');
  console.log('=======================================================');
});

module.exports = server;
