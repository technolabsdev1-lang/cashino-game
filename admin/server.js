const http = require('http');
const { PORT, DB, REMOTE_GAME_API, CASINO_PLAYER_FALLBACK } = require('./src/config');
const { ping } = require('./src/db');
const { handleApi } = require('./src/api');
const { sendJson } = require('./src/http');
const { resolveFilePath, serveFile, serveAdminFallback } = require('./src/static');
const { fetchCasinoStreamUrl, serveCasinoPlayerPage } = require('./src/casino');
const { handleLocalSettings, ensureSettingsSchema } = require('./src/settings');
const { handleLocalWagering } = require('./src/wagering');
const { handleLocalUserLock } = require('./src/users');
const { applySecurityHeaders, applyCors, publicError } = require('./src/security');

const PLAYER_PATH =
  /^\/admin\/pages\/(?:newmediaplayercasino|mediaplayervirtual)\/([^/]+)(?:\/[^/]+)?\/?$/i;

const server = http.createServer((req, res) => {
  applySecurityHeaders(res);
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const reqPath = parsedUrl.pathname;

  const playerMatch = reqPath.match(PLAYER_PATH);
  if (playerMatch) {
    const gameType = decodeURIComponent(playerMatch[1]);
    fetchCasinoStreamUrl(gameType)
      .then((streamUrl) => {
        if (streamUrl) {
          return serveCasinoPlayerPage(res, streamUrl, gameType);
        }
        const fallback = `${CASINO_PLAYER_FALLBACK.replace(/\/$/, '')}/${encodeURIComponent(
            gameType
          )}/live?ip=127.0.0.1`;
        return serveCasinoPlayerPage(res, fallback, gameType);
      })
      .catch(() => serveCasinoPlayerPage(res, null, gameType));
    return;
  }

  if (reqPath.startsWith('/local/settings')) {
    handleLocalSettings(req, res, reqPath).catch((err) => {
      console.error('[settings]', err);
      sendJson(res, 500, { status: 500, msg: publicError(err, 'Settings request failed') });
    });
    return;
  }

  if (reqPath.startsWith('/local/wagering')) {
    handleLocalWagering(req, res, reqPath).catch((err) => {
      console.error('[wagering]', err);
      sendJson(res, 500, { status: 500, msg: publicError(err, 'Wagering request failed') });
    });
    return;
  }

  if (reqPath === '/local/users/lock' || reqPath === '/local/users/lock/') {
    handleLocalUserLock(req, res).catch((err) => {
      console.error('[local/users/lock]', err);
      sendJson(res, 500, { status: 500, success: false, msg: publicError(err, 'Lock request failed') });
    });
    return;
  }

  if (reqPath.startsWith('/api/')) {
    handleApi(req, res, reqPath).catch((err) => {
      console.error('[api]', err);
      sendJson(res, 500, { status: 500, msg: publicError(err, 'Request failed') });
    });
    return;
  }

  const filePath = resolveFilePath(reqPath);
  if (!filePath) {
    if (/\.(env|pem|key|p12|pfx|crt)$/i.test(reqPath) || reqPath.includes('/.git')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    if (serveAdminFallback(res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  serveFile(filePath, res);
});

async function start() {
  try {
    await ping();
    console.log(`  DB connected: ${DB.database}@${DB.host}`);
    await ensureSettingsSchema();
    console.log('  Settings tables ready');
  } catch (err) {
    console.error('  DB connection failed:', err.message);
    console.error('  Login will fail until MySQL is reachable.');
  }

  server.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(`  AllPanel777 Admin is running on localhost!`);
    console.log(`  Local URL: http://localhost:${PORT}`);
    console.log(`  Admin URL: http://localhost:${PORT}/admin.html`);
    console.log(`  Database:  ${DB.database}`);
    console.log(`  Game API:  ${REMOTE_GAME_API}`);
    console.log(`====================================================`);
  });
}

start();
