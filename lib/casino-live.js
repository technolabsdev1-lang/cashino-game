const {
  REMOTE_GAME_API,
  REMOTE_ORIGIN,
  REMOTE_REFERER,
  FRONT_GETTV_URL,
  FRONT_API_BASE,
  REMOTE_FRONT_TOKEN,
  REMOTE_FRONT_FINGERPRINT,
  REMOTE_FRONT_USER,
  REMOTE_FRONT_PASS,
  SPORT_TV_EMBED,
  SPORT_TV_EMBED_FALLBACK,
} = require('../config');
const {
  encryptRemotePayload,
  decryptRemotePayload,
  encryptAES,
  decryptAES,
} = require('./crypto');
const { STREAM_ALIASES } = require('./stream-proxy');
const { getCachedOdds, setCachedOdds, getCachedOddsAge } = require('./odds-cache');
const { getCached, setCached, cachedJson } = require('./api-cache');
const { getCachedTvUrl, setCachedTvUrl } = require('./tv-cache');
const { fetchSportMarketsViaSocket } = require('./sport-odds-socket');
const { getMatchOdds, getFancyMarkets, getLiveMatches } = require('./allapistore');
const fs = require('fs');
const https = require('https');
const path = require('path');

const CASINO_STREAM_FALLBACK = {
  // premium
  pteen: 'teen',
  pteen20: 'teen20',
  pdt20: 'dt20',
  pdt6: 'dt6',
  plucky7: 'lucky7',
  pcard32: 'card32',
  pbaccarat: 'baccarat',
  // tembo
  tteen: 'teen',
  tteen20: 'teen20',
  tdt20: 'dt20',
  tdt6: 'dt6',
  tlucky7: 'lucky7',
  tcard32: 'card32',
  tbaccarat: 'baccarat',
  // virtual (upstream has no v* streams)
  vteen: 'teen',
  vteen20: 'teen20',
  vdt6: 'dt6',
  vdt20: 'dt20',
  vlucky7: 'lucky7',
  vteenmuf: 'teenmuf',
  vaaa: 'aaa',
  vbtable: 'btable',
  vrace17: 'race17',
  vbaccarat: 'baccarat',
  vtrio: 'trio',
  vtrap: 'trap',
  vdtl20: 'dtl20',
  // live variants
  teen20b: 'teen20',
  Teen20b: 'teen20',
  teen20c: 'teen20',
  teen20v1: 'teen20',
  teen62: 'teen6',
  lucky7eu: 'lucky7',
  lucky7eu2: 'lucky7',
  card32eu: 'card32',
  dt202: 'dt20',
  aaa2: 'aaa',
  baccarat2: 'baccarat',
  cmeter1: 'cmeter',
};

// Admin SPA iframes /admin/pages/newmediaplayercasino/{game}/live;
// user front uses /newmediaplayercasino/{game}/live (no /admin/pages).
const PLAYER_PATH =
  /^\/(?:admin\/pages\/)?(?:newmediaplayer|mediaplayer)(?:casino|virtual)?\/(?:virtual\/)?([^/]+)(?:\/[^/]+)?\/?$/i;
const CASINO_TV_PATH = /^\/(?:casinotv|casino-video|casino-stream)(?:\/([^/]+))?\/?$/i;
const SPORT_TV_PATH = /^\/sporttv\/([^/]+)\/?$/i;
const SPORT_TV_SCORE_PATH = /^\/sporttv-score\/([^/]+)\/?$/i;
const SPORT_TV_ARTC_PATH = /^\/sporttv-artc\/([^/]+)\/?$/i;
const SPORT_TV_LIVE_PATH = /^\/sporttv-live\/([^/]+)\/?$/i;
const SPORT_TV_PLAYER_PATH = /^\/(?:sporttv-player|sporttv-stream)\/([^/]+)\/?$/i;
const HLS_LIVE_PATH = /^\/hls-live\/(\d+)\.m3u8$/i;
const HLS_SEG_PATH = /^\/hls-seg\/(\d+\/\d{4}\/\d{2}\/\d{2}\/\d{2}\/\d{2}\/[A-Za-z0-9._-]+\.ts)$/;

function isSportMatchId(value) {
  return /^\d{3,}$/.test(String(value || '').trim());
}

const CASINO_STREAM_EMBED = process.env.CASINO_STREAM_EMBED || 'https://stream.trubets365.com/?id={id}';

function fillCasinoTvTemplate(template, id) {
  const cleanId = encodeURIComponent(String(id || '').trim());
  return String(template || 'https://stream.trubets365.com/?id={id}')
    .replace(/\{id\}/g, cleanId)
    .replace(/\{gmid\}/g, cleanId)
    .replace(/\{game\}/g, cleanId)
    .replace(/\{gameType\}/g, cleanId);
}

function fillSportTvTemplate(template, gmid) {
  const id = encodeURIComponent(String(gmid || '').trim());
  return String(template || '')
    .replace(/\{gmid\}/g, id)
    .replace(/\{eventId\}/g, id)
    .replace(/\{id\}/g, id);
}

function sportTvSources(gmid) {
  const sources = [];
  const primary = fillSportTvTemplate(SPORT_TV_EMBED, gmid);
  const fallback = fillSportTvTemplate(SPORT_TV_EMBED_FALLBACK, gmid);
  // Never prefer dead scoreboard iframes over real CDN sports-stream.
  if (/^https?:\/\//i.test(primary) && !isBrokenSportTvUrl(primary)) sources.push(primary);
  if (/^https?:\/\//i.test(fallback) && !isBrokenSportTvUrl(fallback) && fallback !== primary) {
    sources.push(fallback);
  }
  return sources;
}

function localSportTvUrl(gmid) {
  return `/sporttv/${encodeURIComponent(String(gmid || '').trim())}`;
}

function isBrokenSportTvUrl(url) {
  const raw = String(url || '');
  // Only drop clearly unusable / login / score-only placeholders.
  // Real livestream iframe hosts must be allowed through.
  return /No eventid/i.test(raw)
    || /score\.akamaized\.uk/i.test(raw)
    || isAdminLoginUrl(url);
}

function buildSportTvPage(gmid) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live Cricket</title>
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#071018;color:#fff;font:14px/1.4 Arial,sans-serif;overflow:hidden}
    .wrap{display:flex;flex-direction:column;justify-content:center;height:100%;padding:12px 16px;box-sizing:border-box;background:linear-gradient(180deg,#0b1c16,#071018)}
    .live{color:#ff4d4d;font-weight:700;letter-spacing:.08em;font-size:11px;margin-bottom:8px}
    .names{display:flex;justify-content:space-between;gap:12px;font-size:15px;font-weight:700}
    .score{display:flex;justify-content:space-between;gap:12px;margin-top:8px;font-size:22px;font-weight:800}
    .meta{margin-top:10px;color:#9ad7b8;font-size:12px;min-height:16px}
    .msg{margin-top:8px;color:#d7e7dd;font-size:13px;min-height:18px}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="live">LIVE CRICKET</div>
    <div class="names"><span id="n1">Loading match…</span><span id="n2"></span></div>
    <div class="score"><span id="s1"></span><span id="s2"></span></div>
    <div class="meta" id="meta"></div>
    <div class="msg" id="msg">Connecting live feed…</div>
  </div>
  <script src="/public/js/socket.io-v2.min.js"></script>
  <script>
    (function () {
      var gmid = ${JSON.stringify(id)};
      var gotScore = false;
      var n1 = document.getElementById('n1');
      var n2 = document.getElementById('n2');
      var s1 = document.getElementById('s1');
      var s2 = document.getElementById('s2');
      var meta = document.getElementById('meta');
      var msg = document.getElementById('msg');
      function text(el, value) { if (el) el.textContent = value || ''; }
      function splitName(name) {
        var raw = String(name || '');
        var parts = raw.split(/\\s+v(?:s\\.?|ersus)?\\s+/i);
        if (parts.length === 2) return parts;
        return [raw, ''];
      }
      function paint(data) {
        if (!data || typeof data !== 'object') return;
        var left = data.spnnation1 || data.home || (data.teams && data.teams.team1 && data.teams.team1.name);
        var right = data.spnnation2 || data.away || (data.teams && data.teams.team2 && data.teams.team2.name);
        if (left) text(n1, left);
        if (right) text(n2, right);
        var sc1 = data.score1 || (data.teams && data.teams.team1 && data.teams.team1.score);
        var sc2 = data.score2 || (data.teams && data.teams.team2 && data.teams.team2.score);
        if (sc1 || sc2) {
          gotScore = true;
          text(s1, sc1 || '');
          text(s2, sc2 || '');
        }
        var bits = [data.spnballrunningstatus, data.spnrunrate1, data.spnreqrate1, data.matchStatus, data.status].filter(Boolean);
        if (bits.length) text(meta, bits.join('  •  '));
        if (data.spnmessage) text(msg, data.spnmessage);
        else if (gotScore) text(msg, '');
      }
      fetch('/api/front/gamedetailPrivate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ gmid: Number(gmid), etid: 4 })
      }).then(function (res) { return res.json(); }).then(function (json) {
        var row = Array.isArray(json && json.data) ? json.data[0] : (json && json.data);
        if (row && row.ename) {
          var names = splitName(row.ename);
          text(n1, names[0] || row.ename);
          text(n2, names[1] || '');
        }
      }).catch(function () {});
      function bindSocket() {
        if (typeof io === 'undefined') return;
        var socket = io('https://dimclscore.external247services.com', {
          transports: ['websocket'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          timeout: 12000
        });
        socket.on('connect', function () {
          socket.emit('subscribe_event', { eventId: String(gmid), providerId: '1' }, function () {});
          if (!gotScore) text(msg, '');
        });
        function onSummary(payload) {
          var summary = payload && payload.summary;
          var data = summary && summary.data ? summary.data : (summary || payload);
          if (data && typeof data === 'object') paint(data);
        }
        socket.on('summary_snapshot', onSummary);
        socket.on('summary_update', onSummary);
        socket.on('EventPublish', onSummary);
      }
      if (document.readyState === 'complete') bindSocket();
      else window.addEventListener('load', bindSocket);
      setTimeout(function () {
        if (!gotScore) text(msg, 'Waiting for live score…');
      }, 8000);
    })();
  </script>
</body>
</html>`;
}

function serveSportTvPage(res, gmid) {
  const html = buildSportTvPage(gmid);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'SAMEORIGIN',
  });
  res.end(html);
}

function casinoStreamCandidates(gameType) {
  const raw = String(gameType || '').trim();
  const preferred = [];
  const rest = [];
  const add = (id, first = false) => {
    const s = String(id || '').trim();
    if (!s) return;
    if (preferred.includes(s) || rest.includes(s)) return;
    (first ? preferred : rest).push(s);
  };
  if (!raw) return [];

  // Prefer known-good aliases before the raw id (v*/p* streams 404 upstream).
  if (CASINO_STREAM_FALLBACK[raw]) add(CASINO_STREAM_FALLBACK[raw], true);
  if (STREAM_ALIASES[raw]) add(STREAM_ALIASES[raw], true);

  // Virtual always prefixes with v + live id (vteen20 → teen20).
  if (/^v[a-z]/i.test(raw) && raw.length > 2) add(raw.slice(1), true);
  // Premium uses p + known live families only (do not strip poker/poison/etc).
  if (/^p(teen|dt|lucky|card|baccarat)/i.test(raw)) add(raw.slice(1), true);
  // Tembo tteen20 etc. only when explicitly mapped above.

  add(raw);

  // Variant suffixes → base family (teen20v1 → teen20, lucky7eu → lucky7).
  const base = raw.replace(/(?:eu2|eu|v1)$/i, '');
  if (base && base !== raw) add(base);
  if (/^(teen20|dt20|aaa|baccarat|card32|lucky7)[bc]$/i.test(raw)) {
    add(raw.slice(0, -1));
  }

  return preferred.concat(rest);
}

function resolveCasinoStreamId(gameType) {
  const candidates = casinoStreamCandidates(gameType);
  return candidates[0] || '';
}

function rewriteCasinoStreamUrl(streamUrl, streamId) {
  if (!streamUrl || !streamId) return streamUrl;
  try {
    const u = new URL(streamUrl);
    if (u.searchParams.has('id')) u.searchParams.set('id', streamId);
    return u.toString();
  } catch (_) {
    return String(streamUrl).replace(/([?&]id=)[^&]*/i, `$1${encodeURIComponent(streamId)}`);
  }
}

function launchotherUrls(type) {
  const api = String(REMOTE_GAME_API || '').replace(/\/$/, '');
  const urls = [];
  if (api) urls.push(`${api}/front/casino/launchother/${encodeURIComponent(type)}`);
  const stripped = api.replace(/\/admin$/i, '');
  if (stripped && stripped !== api) {
    urls.push(`${stripped}/front/casino/launchother/${encodeURIComponent(type)}`);
  }
  return urls;
}

async function fetchJson(url, options, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || 4000);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      return null;
    }
    if (json && typeof json.Payload === 'string') {
      json = decryptRemotePayload(json.Payload) || json;
    }
    if (json && typeof json.data === 'string' && json.data.startsWith('U2FsdGVk')) {
      const decrypted = decryptAES(json.data);
      if (decrypted) {
        try {
          json = JSON.parse(decrypted);
        } catch (_) {
          json = { ...json, data: decrypted };
        }
      }
    }
    return json;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const streamUrlCache = new Map(); // key -> { url, expires }
const STREAM_URL_TTL_MS = 10 * 60 * 1000;
const streamUrlInflight = new Map();

async function fetchCasinoStreamUrl(gameType) {
  const requested = String(gameType || '').trim();
  if (!requested) return null;
  const streamId = resolveCasinoStreamId(requested);
  const cacheKey = streamId || requested;
  const cached = streamUrlCache.get(cacheKey);
  if (cached && cached.expires > Date.now() && cached.url) return cached.url;
  if (streamUrlInflight.has(cacheKey)) return streamUrlInflight.get(cacheKey);

  const work = (async () => {
    const types = streamId !== requested ? [streamId, requested] : [requested];
    const attempts = [];
    for (const type of types) {
      for (const url of launchotherUrls(type)) {
        attempts.push(
          fetchJson(url, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
              Origin: REMOTE_ORIGIN || undefined,
              Referer: REMOTE_REFERER || undefined,
            },
          }, 3500).then((json) => {
            const data = json && (json.data || json);
            const streamUrl = data && (data.stream_url || data.url || data.tvUrl);
            return streamUrl ? rewriteCasinoStreamUrl(streamUrl, streamId) : null;
          })
        );
      }
    }
    if (!attempts.length) return null;
    const results = await Promise.all(attempts);
    const hit = results.find(Boolean) || null;
    if (hit) {
      streamUrlCache.set(cacheKey, { url: hit, expires: Date.now() + STREAM_URL_TTL_MS });
    }
    return hit;
  })().finally(() => {
    streamUrlInflight.delete(cacheKey);
  });

  streamUrlInflight.set(cacheKey, work);
  return work;
}

function buildCasinoVideoPage(gameType, req) {
  let id = '';
  if (req && req.url) {
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      id = q.get('id') || q.get('streamId') || q.get('gmid') || q.get('gameId') || q.get('cid') || '';
    } catch (_) {}
  }
  if (!id) {
    id = resolveCasinoStreamId(gameType) || String(gameType || '').trim();
  }
  const cleanId = String(id || '').trim();
  const streamUrl = fillCasinoTvTemplate(CASINO_STREAM_EMBED, cleanId);
  const safeUrl = String(streamUrl).replace(/"/g, '&quot;');
  const safeId = String(cleanId).replace(/[<>"']/g, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live Casino - ${safeId}</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #000;
      overflow: hidden;
    }
    .casino-video,
    .video-box-container,
    .casino-video-box,
    .video-box,
    .five-video-baner {
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      position: relative;
    }
    iframe {
      border: 0;
      width: 100%;
      height: 100%;
      display: block;
      background: #000;
    }
  </style>
</head>
<body>
  <div class="casino-video">
    <div class="video-box container video-box-container">
      <div class="five-video-baner video-box casino-video-box">
        <iframe src="${safeUrl}" title="Live Casino ${safeId}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen="allowfullscreen" frameborder="0"></iframe>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

async function fetchCasinoRelayRoute(streamId) {
  const id = String(streamId || '').trim();
  if (!id) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const upstream = await fetch(
      `https://stream.trubets365.com/api/relay/route/${encodeURIComponent(id)}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }
    );
    if (!upstream.ok) return null;
    const data = await upstream.json();
    const url = String((data && data.url) || '');
    if (!/^wss:\/\/[a-z0-9.-]*trubets365\.com\/stream\/[a-z0-9/_-]+$/i.test(url)) return null;
    if (String(data.status || '') !== 'live') return null;
    return {
      lastFrameAt: Number(data.lastFrameAt) || Date.now(),
      nodeId: String(data.nodeId || ''),
      ok: true,
      path: String(data.path || ''),
      status: 'live',
      targetWsid: String(data.targetWsid || id),
      updatedAt: Number(data.updatedAt) || Date.now(),
      url,
      wsid: id,
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildLiveCasinoPlayerPage(route) {
  const routeJson = scriptJson(route);
  const wsidJson = scriptJson(route.wsid);
  const urlJson = scriptJson(route.url);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <script>window.__STREAM_RELAY_ROUTE__=${routeJson};window.__STREAM_RELAY_WSID__=${wsidJson};window.webSocketURL=${urlJson};</script>
  <base href="https://stream.trubets365.com/stream-assets/">
  <link rel="stylesheet" href="player/player.bundle.css?v=11">
  <script defer src="newplayer.min.js?v=11"></script>
  <script defer src="player/player.bundle.js?v=11"></script>
  <style>html,body,#stream-player{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000}</style>
</head>
<body>
  <div id="stream-player"></div>
</body>
</html>`;
}

async function serveCasinoPlayerPage(res, streamUrl, gameType, req) {
  let id = '';
  if (req && req.url) {
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      id = q.get('id') || q.get('streamId') || q.get('gmid') || q.get('gameId') || q.get('cid') || '';
    } catch (_) {}
  }
  if (!id) {
    id = resolveCasinoStreamId(gameType) || String(gameType || '').trim();
  }
  const cleanId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('missing id');
    return;
  }

  // The public player page pins every table to a standby node (status
  // "virtual"), so the picture never starts. The route API names the node
  // that is actually live for that table.
  const liveRoute = await fetchCasinoRelayRoute(cleanId);
  if (liveRoute) {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "base-uri https://stream.trubets365.com",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://stream.trubets365.com https://*.nanocosmos.de https://cdn.926assets.com",
      "style-src 'self' 'unsafe-inline' https://stream.trubets365.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "connect-src 'self' https: wss: ws:",
      "media-src 'self' blob: https: mediastream:",
      "worker-src 'self' blob:",
      "frame-src 'self' https:",
    ].join('; '));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(buildLiveCasinoPlayerPage(liveRoute));
    return;
  }

  // The uhdmovies nano page ships jwtoken=YOUR_VALID_CASINO_SECURITY_TOKEN,
  // and ws-stream.uhdmovies.online answers that with HTTP 502. The relay
  // player has a live socket for the same table.
  const embed = 'https://stream.trubets365.com/?id=' + encodeURIComponent(cleanId);
  const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000}iframe{display:block;margin:0;border:0;width:100%;height:100%;background:#000}</style></head><body><iframe src="${embed}" scrolling="no" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe></body></html>`;
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "frame-src 'self' https:",
    "connect-src 'self' https: wss:",
  ].join('; '));
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(page);
  return;

  const cdnOrigin = 'https://stream-s-43.uhdmovies.online';
  const pageUrl = `${cdnOrigin}/casino-stream?id=${encodeURIComponent(cleanId)}`;
  const referers = ['https://allpanelex.site/', `${cdnOrigin}/`];

  for (const referer of referers) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(pageUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Origin: 'https://allpanelex.site',
          Referer: referer,
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const html = await upstream.text();
      if (
        upstream.ok
        && html
        && !/DOMAIN NOT WHITELISTED/i.test(html)
        && /nanoplayer|playerDiv|HLS_URL/i.test(html)
      ) {
        let out = html.replace(/(src|href)=(["'])\/\//gi, '$1=$2https://');
        out = out.replace(/(src|href)=(["'])\/(?!\/)/gi, `$1=$2${cdnOrigin}/`);
        out = out.replace(/\stype="[a-f0-9]+-text\/javascript"/gi, ' type="text/javascript"');
        out = out.replace(/<script[^>]+(?:rocket-loader\.min\.js|cloudflareinsights\.com)[^>]*>\s*<\/script>/gi, '');
        const fit = '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000}#playerDiv,.full,.video{width:100%!important;height:100%!important}</style>';
        out = /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (m) => `${m}${fit}`) : fit + out;
        res.setHeader('Content-Security-Policy', [
          "default-src 'self'",
          "base-uri 'self'",
          "object-src 'none'",
          "frame-ancestors 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.uhdmovies.online https://demo.nanocosmos.de",
          "style-src 'self' 'unsafe-inline' https://*.uhdmovies.online https://fonts.googleapis.com",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data: https:",
          "connect-src 'self' https: wss: ws:",
          "media-src 'self' blob: https:",
          "worker-src 'self' blob:",
          "frame-src 'self' https:",
        ].join('; '));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(out);
        return;
      }
    } catch (_) {}
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!DOCTYPE html><html><body style="margin:0;background:#000;color:#fff;font:14px sans-serif;display:flex;height:100vh;align-items:center;justify-content:center">Live video is unavailable for this table.</body></html>');
}

function sportTvIdFromRequest(req, pathname) {
  const match = String(pathname || '').match(SPORT_TV_PATH)
    || String(pathname || '').match(SPORT_TV_SCORE_PATH)
    || String(pathname || '').match(SPORT_TV_ARTC_PATH)
    || String(pathname || '').match(SPORT_TV_LIVE_PATH);
  if (match) return decodeURIComponent(match[1] || '');
  if (/^\/live-src\/?$/i.test(pathname)) {
    try {
      const query = new URL(req.url, 'http://localhost').searchParams;
      return String(query.get('id') || query.get('gmid') || query.get('eventId') || '').trim();
    } catch (_) {
      return '';
    }
  }
  return '';
}

/**
 * Directly proxy and serve CDN player HTML using an allowlisted Referer (https://allpanelex.site/).
 * Rewrites relative paths so CSS and JS assets load from the CDN without being blocked.
 * Works seamlessly across both localhost and any live domain.
 */
async function serveLiveSportStreamPage(res, gmid) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  if (!id) return false;

  let streamUrl = '';
  try {
    const liveTv = await fetchLiveFrontGetTv(id);
    if (liveTv && liveTv.url && isPlayableTvUrl(liveTv.url)) {
      streamUrl = liveTv.url;
    }
  } catch (_) {}

  if (!streamUrl) {
    streamUrl = `https://stream-s-43.uhdmovies.online/sports-stream?id=${encodeURIComponent(id)}`;
  }

  try {
    const u = new URL(streamUrl);
    if (!/sports-stream/i.test(u.pathname)) {
      streamUrl = `${u.origin}/sports-stream?id=${encodeURIComponent(id)}`;
    } else if (!u.searchParams.get('id')) {
      u.searchParams.set('id', id);
      streamUrl = u.toString();
    }
  } catch (_) {
    streamUrl = `https://stream-s-43.uhdmovies.online/sports-stream?id=${encodeURIComponent(id)}`;
  }

  let cdnOrigin = 'https://stream-s-43.uhdmovies.online';
  try {
    cdnOrigin = new URL(streamUrl).origin || cdnOrigin;
  } catch (_) {}

  const referers = [
    'https://allpanelex.site/',
    `${cdnOrigin}/sports-stream?id=${encodeURIComponent(id)}`,
    `${cdnOrigin}/`,
  ];

  for (const referer of referers) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(streamUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Origin: cdnOrigin,
          Referer: referer,
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (
        upstream.ok
        && text
        && !/DOMAIN NOT WHITELISTED/i.test(text)
        && /aliplayer|J_prismPlayer|tvData/i.test(text)
      ) {
        let out = text.replace(/(src|href)=(["'])\/(?!\/)/gi, `$1=$2${cdnOrigin}/`);
        const fitStyle = '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000}#J_prismPlayer{width:100%!important;height:100%!important}</style>';
        if (/<head[^>]*>/i.test(out)) {
          out = out.replace(/<head[^>]*>/i, (m) => `${m}${fitStyle}`);
        } else {
          out = fitStyle + out;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(out);
        return true;
      }
    } catch (_) {}
  }
  return false;
}


async function handleSportTvRequest(req, res, pathname) {
  if (await handleHlsPlaybackRequest(req, res, pathname)) return true;
  const gmid = sportTvIdFromRequest(req, pathname);
  if (
    !gmid
    && !/^\/live-src\/?$/i.test(pathname)
    && !SPORT_TV_PATH.test(pathname)
    && !SPORT_TV_SCORE_PATH.test(pathname)
    && !SPORT_TV_ARTC_PATH.test(pathname)
    && !SPORT_TV_LIVE_PATH.test(pathname)
  ) {
    return false;
  }
  if (!isSportMatchId(gmid)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return true;
  }

  // Scoreboard-only fallback
  if (SPORT_TV_SCORE_PATH.test(pathname)) {
    serveSportTvPage(res, gmid);
    return true;
  }

  // Fresh allowlisted stream address. The signed URL expires, so the player
  // asks again instead of reusing a dead one.
  if (SPORT_TV_ARTC_PATH.test(pathname)) {
    const playback = await fetchSportPlayback(gmid);
    let body = { status: 'error', error: 'Stream URL unavailable' };
    if (playback && playback.kind === 'hls' && playback.playlist) {
      body = {
        status: 'success',
        kind: 'hls',
        source_url: `/hls-live/${encodeURIComponent(String(gmid).replace(/[^\d]/g, ''))}.m3u8`,
      };
    } else if (playback && playback.kind === 'artc' && playback.artc) {
      const source = artcThroughLocalProxy(playback.artc, req);
      if (source) body = { status: 'success', kind: 'artc', source_url: source };
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
    return true;
  }

  // The player asks /sporttv-artc for the current feed. Do not look the
  // stream up again here: that extra request is what got this server rate
  // limited, and an empty result used to paint a black player.
  const writePlayer = (streamUrl) => {
    const html = buildLocalSportTvPlayerPage(
      streamUrl || `https://stream-s-43.uhdmovies.online/sports-stream?id=${encodeURIComponent(String(gmid).replace(/[^\d]/g, ''))}`,
      gmid,
      null
    );
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://*.uhdmovies.online https://g.alicdn.com https://*.alicdn.com",
      "style-src 'self' 'unsafe-inline' https://*.uhdmovies.online https://fonts.googleapis.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "connect-src 'self' https: wss: ws:",
      "media-src 'self' blob: https: mediastream:",
      "worker-src 'self' blob: https://g.alicdn.com https://*.alicdn.com",
      "frame-src 'self' https:",
    ].join('; '));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  };

  // CSS/JS come from the known stream host. The playable address is fetched
  // by the player, so the iframe can paint immediately.
  writePlayer('');
  return true;
}

async function handleCasinoPlayerRequest(req, res, pathname) {
  const match = String(pathname || '').match(PLAYER_PATH)
    || String(pathname || '').match(CASINO_TV_PATH);
  if (!match) return false;

  let gameType = decodeURIComponent(match[1] || '');
  if (!gameType && req && req.url) {
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      gameType = q.get('id') || q.get('game') || q.get('type') || q.get('cid') || '';
    } catch (_) {}
  }
  if (isSportMatchId(gameType)) {
    serveSportTvPage(res, gameType);
    return true;
  }
  await serveCasinoPlayerPage(res, null, gameType, req);
  return true;
}

function unwrapCasinoPayload(obj) {
  let cur = obj;
  for (let i = 0; i < 4; i++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) break;
    const hasLive = cur.card != null || cur.mid != null || cur.res != null || cur.sub != null;
    if (hasLive) break;
    if (cur.data != null) {
      cur = cur.data;
      continue;
    }
    break;
  }
  return cur;
}

function normalizeCasinoGames(list) {
  return (Array.isArray(list) ? list : []).map((g) => {
    const gmid = String(g.gmid || g.gtype || g.type || g.gid || '');
    return {
      ...g,
      gid: gmid,
      gmid,
      gname: g.gname || g.name || gmid,
      imgpath: g.imgpath || `${gmid}.gif`,
      ctype: g.ctype || g.tabno || g.cid || 4,
      gtype: g.gtype || g.type || gmid,
      srno: g.srno ?? g.sn ?? 0,
    };
  });
}

const OWN_CASINO_GRID = ["goal2", "worli3", "dolidana", "mogambo", "lucky5", "roulette12", "roulette13", "roulette11", "poison", "teenunique", "poison20", "joker120", "joker20", "joker1", "teen20c", "btable2", "ourroullete", "superover3", "goal", "ab4", "lucky15", "superover2", "teen41", "teen42", "sicbo2", "teen33", "sicbo", "ballbyball", "teen32", "teen", "teen20", "teen9", "teen8", "poker", "poker20", "poker6", "baccarat", "baccarat2", "dt20", "dt6", "dtl20", "dt202", "card32", "card32eu", "ab20", "abj", "lucky7", "lucky7eu", "3cardj", "worli", "worli2", "aaa", "btable", "lottcard", "cricketv3", "cmatch20", "teen6", "queen", "race20", "lucky7eu2", "superover", "trap", "patti2", "teensin", "teenmuf", "race17", "teen20b", "trio", "notenum", "teen120", "teen1", "ab3", "aaa2", "race2", "teen3", "dum10", "cmeter1"];
const OWN_CASINO_RANK = new Map(OWN_CASINO_GRID.map((id, index) => [id, index]));
const OWN_CASINO_TABS = {
  31: ["roulette12", "roulette13", "roulette11", "ourroullete"],
  20: ["teenunique", "joker20", "joker120", "joker1", "teen20c", "teen41", "teen42", "teen33", "teen3", "teen32", "teen20b", "teenmuf", "patti2", "teen", "teen20", "teen9", "teen8", "teen6"],
  21: ["poker", "poker20", "poker6"],
  22: ["baccarat", "baccarat2", "teensin"],
  23: ["dt20", "dt6", "dtl20", "dt202"],
  24: ["card32", "card32eu"],
  26: ["ab4", "ab3", "ab20", "abj"],
  27: ["lucky5", "lucky15", "lucky7", "lucky7eu", "lucky7eu2"],
  28: ["3cardj"],
  29: [],
  30: ["worli3", "worli", "worli2"],
  34: ["goal2", "superover2", "goal", "superover3", "cricketv3", "cmeter1", "cmatch20", "superover"],
  32: ["btable2", "aaa", "aaa2", "btable"],
  33: ["lottcard"],
  40: ["queen"],
  41: ["race2", "race20", "race17"],
  73: ["dolidana", "mogambo", "ballbyball", "sicbo2", "poison20", "poison", "sicbo", "dum10", "teen1", "teen120", "notenum", "trio", "trap"],
};

function ownCasinoId(row) {
  const direct = String((row && (row.gmid || row.gid || row.gtype)) || "").trim();
  if (OWN_CASINO_RANK.has(direct)) return direct;
  const img = String((row && row.imgpath) || "").replace(/\.(gif|png|jpg|jpeg|webp)$/i, "").trim();
  if (OWN_CASINO_RANK.has(img)) return img;
  return "";
}

function casinoTabsForGame(game) {
  const id = ownCasinoId(game);
  const tabs = [];
  Object.keys(OWN_CASINO_TABS).forEach((tabId) => {
    if (OWN_CASINO_TABS[tabId].includes(id)) tabs.push(Number(tabId));
  });
  return tabs;
}

function orderOwnCasinoTables(rows) {
  return (Array.isArray(rows) ? rows : []).reduce((out, row) => {
    const id = ownCasinoId(row);
    if (!id) return out;
    out.push(Object.assign({}, row, { gmid: row.gmid || id, gid: row.gid || id, srno: out.length + 1 }));
    return out;
  }, []);
}

function filterCasinoTablesByTab(list, tabId) {
  const byId = new Map();
  (Array.isArray(list) ? list : []).forEach((row) => {
    const id = ownCasinoId(row);
    if (id && !byId.has(id)) byId.set(id, row);
  });
  const tab = Number(tabId);
  const sequence = (!tab || tab === 35) ? OWN_CASINO_GRID : (OWN_CASINO_TABS[tab] || []);
  return sequence.map((id) => byId.get(id)).filter(Boolean).map((row, index) => (
    Object.assign({}, row, { srno: index + 1 })
  ));
}

function extractTableRows(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.t1)) return payload.t1;
  if (payload.data) {
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.data.t1)) return payload.data.t1;
  }
  return [];
}

function casinoTypeOptionFromRow(row) {
  if (!row || typeof row !== 'object') return null;
  // Report dropdown expects { gtype, cname }. Live tables store code in gmid/gid/imgpath.
  let gtype = String(row.gtype || '').trim();
  if (!gtype || gtype.toLowerCase() === 'casino') {
    const fromImg = String(row.imgpath || '').replace(/\.(gif|png|jpg|jpeg|webp)$/i, '');
    gtype = String(row.gmid || row.gid || fromImg || '').trim();
  }
  if (!gtype || /^\d+$/.test(gtype) || gtype.toLowerCase() === 'casino') return null;
  const cname = String(row.cname || row.gname || row.name || gtype).trim();
  if (!cname) return null;
  return { gtype, cname };
}

function buildCasinoTypeOptions(rows) {
  const seen = new Set();
  const out = [];
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const item = casinoTypeOptionFromRow(row);
    if (!item) return;
    const key = item.gtype.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  });
  out.sort((a, b) => String(a.cname).localeCompare(String(b.cname)));
  return out;
}

function loadCachedCasinoTables() {
  const files = [
    path.join(__dirname, '..', 'admin', 'data', 'casino-tablelist.json'),
    path.join(__dirname, '..', 'admin', 'data', 'casino', 'tablelist.html'),
    path.join(__dirname, '..', 'admin', 'data', 'getcasinotablelist.html'),
  ];
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue;
      let parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.data === 'string' && String(parsed.data).startsWith('U2FsdGVk')) {
        const decrypted = decryptAES(parsed.data);
        if (decrypted) {
          try { parsed = JSON.parse(decrypted); } catch (_) { parsed = decrypted; }
        }
      }
      const rows = extractTableRows(parsed);
      if (rows.length) return rows;
    } catch (_) {}
  }
  return [];
}

/** Casino Results report type dropdown: api/front/tablelist → [{ gtype, cname }] */
async function loadCasinoTypeOptions() {
  let rows = [];
  try {
    const live = await proxyCasinoFront('/front/casino/tablelist', { gmid: 35 });
    rows = extractTableRows(live);
  } catch (err) {
    console.error('[tablelist types]', err.message);
  }
  if (!rows.length) rows = loadCachedCasinoTables();
  let options = buildCasinoTypeOptions(rows);
  if (!options.length) {
    options = buildCasinoTypeOptions(loadCachedCasinoTables());
  }
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: options,
  };
}

function winnerLabel(row) {
  if (!row || typeof row !== 'object') return '';
  const value = row.nat != null && row.nat !== '' ? row.nat
    : row.winnat != null && row.winnat !== '' ? row.winnat
    : row.nation != null && row.nation !== '' ? row.nation
    : row.win != null && row.win !== '' ? row.win
    : row.result != null && row.result !== '' ? row.result
    : row.rdesc != null && row.rdesc !== '' ? row.rdesc
    : row.res != null && row.res !== '' && !Array.isArray(row.res) ? row.res
    : row.r != null && row.r !== '' ? row.r
    : '';
  return String(value);
}

function normalizeCasinoResultRow(row) {
  if (!row || typeof row !== 'object') return null;
  const mid = row.mid || row.rid || row.roundId || row.marketId || row.gmid || '';
  if (mid === '' || mid == null) return null;
  return {
    ...row,
    mid,
    nat: winnerLabel(row),
  };
}

function normalizeCasinoResultRows(json) {
  if (!json || typeof json !== 'object') return [];
  const unwrapped = unwrapCasinoPayload(json);
  const inner = unwrapped && typeof unwrapped === 'object' ? unwrapped : json;
  const buckets = [];
  if (Array.isArray(inner)) buckets.push(inner);
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    if (Array.isArray(inner.res)) buckets.push(inner.res);
    if (Array.isArray(inner.t1)) buckets.push(inner.t1);
    if (Array.isArray(inner.t2)) buckets.push(inner.t2);
    if (Array.isArray(inner.data)) buckets.push(inner.data);
    if (Array.isArray(inner.result)) buckets.push(inner.result);
    if (Array.isArray(inner.results)) buckets.push(inner.results);
  }
  if (json.data && json.data !== inner && typeof json.data === 'object') {
    if (Array.isArray(json.data.res)) buckets.push(json.data.res);
    if (Array.isArray(json.data)) buckets.push(json.data);
  }
  const list = buckets.find((rows) => rows.some((row) => row && (row.mid || row.rid || row.roundId))) || buckets.find((rows) => rows.length) || [];
  const seen = new Set();
  const out = [];
  list.forEach((row) => {
    const item = normalizeCasinoResultRow(row);
    if (!item) return;
    const key = String(item.mid);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  });
  return out;
}

async function loadCasinoResultReport(parsedBody) {
  const type = String(parsedBody.type || parsedBody.gType || parsedBody.gtype || parsedBody.gmid || '').trim();
  const dateFrom = String(parsedBody.dateFrom || parsedBody.dt || parsedBody.date || '').trim();
  const isoDate = (() => {
    const m = dateFrom.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? `${m[3]}-${m[1]}-${m[2]}` : dateFrom;
  })();
  const dmy = (() => {
    const m = dateFrom.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? `${m[2]}/${m[1]}/${m[3]}` : dateFrom;
  })();
  const liveAttempts = [
    { path: '/front/casino/lastresults2', payload: { gType: type, type, n: 500, limit: 500 }, timeout: 20000 },
    { path: '/front/casino/lastresults', payload: { gType: type, type, dateFrom, dt: dateFrom, date: isoDate }, timeout: 8000 },
  ];
  const datedAttempts = [
    { path: '/front/casinoresults', payload: { type, gType: type, gtype: type, dateFrom, dt: dateFrom, date: isoDate, fromDate: isoDate }, timeout: 8000 },
    { path: '/front/casino/casinoresults', payload: { type, gType: type, gtype: type, dateFrom: dmy, dt: dmy, date: isoDate }, timeout: 8000 },
    { path: '/report/casinoresult', payload: { gtype: type, type, dt: dateFrom, dateFrom, date: isoDate }, timeout: 8000 },
  ];
  const seen = new Set();
  const merged = [];
  async function mergeFrom(attempt) {
    if (!type) return;
    const json = await proxyCasinoFront(attempt.path, attempt.payload, '', attempt.timeout);
    normalizeCasinoResultRows(json).forEach((row) => {
      const key = String(row.mid);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(row);
    });
  }
  const live = await proxyUserCasinoApi('api/front/casino/lastresults2', { gType: type, type, n: 500, limit: 500, count: 500 });
  normalizeCasinoResultRows(live).forEach((row) => {
    const key = String(row.mid);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(row);
  });
  for (const attempt of liveAttempts) {
    await mergeFrom(attempt);
  }
  await Promise.all(datedAttempts.map((attempt) => mergeFrom(attempt)));
  return { status: 200, success: true, msg: 'success', data: merged };
}

function mapUserCasinoPath(cleanPath) {
  const p = String(cleanPath || '').replace(/^\/+/, '');
  if (p.includes('casino/data2') || p.includes('vcasino/data2')) {
    return { path: '/front/casino/data2', shape: 'live' };
  }
  if (p.includes('casino/book') || p.includes('vcasino/book')) {
    return null;
  }
  if (/(?:^|\/)casinorules(?:\/|$)/i.test(p) || p.endsWith('casinorules')) {
    return { path: '/front/casinorules', shape: 'rulesHtml' };
  }
  if (p.includes('casino/rules') || p.includes('vcasino/rules')) {
    return { path: '/front/casinorules', shape: 'rulesTable' };
  }
  if (p.includes('casino/lastresults2') || p.includes('vcasino/lastresults2')) {
    return { path: '/front/casino/lastresults2', shape: 'results' };
  }
  if (p.includes('casinoresults') || /(?:^|\/)casinoresult$/.test(p) || p.includes('report/casinoresult')) {
    return { path: '/front/casinoresults', shape: 'resultReport' };
  }
  if (p.includes('accstatepopup') && !p.includes('accstatepopupcsv')) {
    return { path: '/front/accstatepopup', shape: 'popup' };
  }
  if (p.includes('casino/tablelist') || p.includes('getcasinotablelist')) {
    return { path: '/front/casino/tablelist', shape: 't1' };
  }
  if (p.includes('casino/tabdata')) {
    return { path: '/front/casino/tabdata', shape: 't1' };
  }
  if (p.includes('gamedataprivate') || p.includes('gamedata')) {
    return { path: '/front/gamedataPrivate', shape: 'gamedata' };
  }
  if (p.includes('highlighthome')) {
    return { path: '/front/highlighthomePrivate', shape: 'sports' };
  }
  if (p.includes('gamedetail')) {
    return { path: '/front/gamedetailPrivate', shape: 'gamedetail' };
  }
  return null;
}

function isLiveFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function unwrapGameDetailList(inner) {
  if (Array.isArray(inner)) return inner;
  if (!inner || typeof inner !== 'object') return [];
  if (Array.isArray(inner.data)) return inner.data;
  if (Array.isArray(inner.t1)) return inner.t1;
  if (inner.gmid != null || inner.gid != null || inner.ename) return [inner];
  if (inner.data && typeof inner.data === 'object' && !Array.isArray(inner.data)) {
    return unwrapGameDetailList(inner.data);
  }
  return [];
}

function liveScorecardType(row) {
  if (!row || typeof row !== 'object') return undefined;
  if (row.scard != null && row.scard !== '') return Number(row.scard);
  // Cricket uses the JSON scorecard (teams, runs, overs, this-over balls).
  // Upstream often omits scard, and the banner then stays an empty image.
  if (Number(row.etid || row.eid || 0) === 4) return 1;
  return undefined;
}

function normalizeSportDetail(row) {
  if (!row || typeof row !== 'object') return row;
  const iplay = isLiveFlag(row.iplay);
  const tvOn = isLiveFlag(row.tv) || iplay;
  const scard = liveScorecardType(row);
  return {
    ...row,
    gmid: Number(row.gmid || row.gid || 0),
    gid: Number(row.gid || row.gmid || 0),
    tv: tvOn ? 1 : 0,
    gtv: Number(row.gtv || 0),
    iplay: iplay ? 1 : 0,
    oldgmid: String(row.oldgmid || row.gmid || row.gid || ''),
    ...(scard != null ? { scard } : {}),
  };
}

function allHighlightEvents(payload) {
  const inner = payload && payload.data !== undefined ? payload.data : payload;
  if (Array.isArray(inner)) return inner;
  if (!inner || typeof inner !== 'object') return [];
  const nested = inner.data && typeof inner.data === 'object' && !Array.isArray(inner.data) ? inner.data : inner;
  return [].concat(nested.t1 || [], nested.t2 || [], nested.t3 || [], Array.isArray(nested.data) ? nested.data : []);
}

function providerPrice(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function splitProviderRunners(name) {
  const parts = String(name || '').trim().split(/\s+v\s+|\s+-\s+/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return parts.slice(0, 2);
  return [String(name || 'Team 1'), 'Team 2'];
}

function highlightRowFromProviderMatch(match, sportId) {
  const runners = splitProviderRunners(match.eventName);
  const quotes = [
    { nat: runners[0], back: providerPrice(match.back1), lay: providerPrice(match.lay1) },
    { nat: runners[1], back: providerPrice(match.back2), lay: providerPrice(match.lay2) },
  ];
  const drawBack = providerPrice(match.backDraw);
  const drawLay = providerPrice(match.layDraw);
  if (drawBack || drawLay) quotes.push({ nat: 'The Draw', back: drawBack, lay: drawLay });
  const gmid = Number(match.eventId || match.gameId || 0);
  const section = quotes.map((row, index) => ({
    gscode: 1,
    gstatus: 'ACTIVE',
    nat: row.nat,
    odds: ['back', 'lay'].map((otype) => {
      const odds = otype === 'back' ? row.back : row.lay;
      return odds ? { odds, oname: otype + '1', otype, sid: 0, size: 0, tno: 0 } : null;
    }).filter(Boolean),
    sid: gmid * 10 + index + 1,
    sno: index + 1,
  }));
  return {
    bm: !!match.hasBookmaker,
    cid: Number(match.seriesId || 0),
    cname: match.seriesName || '',
    ename: match.eventName || '',
    etid: Number(sportId),
    f: !!match.hasFancy,
    f1: false,
    gmid,
    gscode: 1,
    gtype: 'match',
    iplay: !!(match.inPlay || match.isPlayFlag),
    iscc: 0,
    m: 0,
    mid: Number(match.marketId || 0) || gmid,
    mname: 'MATCH_ODDS',
    rc: section.length,
    section,
    status: 'OPEN',
    stime: match.eventTime || '',
    tv: !!match.showTv,
  };
}

async function mergeProviderSportHighlights(payload, sportId) {
  const id = Number(sportId);
  if (![1, 2, 8, 66].includes(id)) return payload;
  let result;
  try {
    result = await getLiveMatches(id);
  } catch (err) {
    console.error('[highlight provider]', err.message);
    return payload;
  }
  const raw = result && (result.matches || (result.data && result.data.matches) || (Array.isArray(result.data) ? result.data : []));
  const matches = Array.isArray(raw) ? raw : [];
  if (!matches.length) return payload;
  const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : { t1: [], t2: [] };
  const t1 = Array.isArray(data.t1) ? data.t1.slice() : [];
  const t2 = Array.isArray(data.t2) ? data.t2 : [];
  const seen = new Set(t1.concat(t2).map((row) => String(row && row.gmid || '')));
  matches.forEach((match) => {
    const gmid = String(match && (match.eventId || match.gameId) || '');
    if (!gmid || seen.has(gmid)) return;
    t1.push(highlightRowFromProviderMatch(match, id));
    seen.add(gmid);
  });
  t1.sort((a, b) => Number(!!b.iplay) - Number(!!a.iplay));
  return {
    status: 200,
    success: true,
    msg: 'success',
    data: { ...data, t1, t2 },
  };
}

function findHighlightEvent(payload, gmid) {
  const want = String(gmid || '');
  return allHighlightEvents(payload).find((row) => String(row && (row.gmid || row.gid || '')) === want) || null;
}

function pickNamedOdd(odds, name) {
  const want = String(name || '').toLowerCase();
  return (Array.isArray(odds) ? odds : []).find((row) => String(row && row.oname ? row.oname : '').toLowerCase() === want) || {};
}

function highlightSectionToRunner(sec) {
  const odds = Array.isArray(sec && sec.odds) ? sec.odds : [];
  const named = (name) => {
    const hit = pickNamedOdd(odds, name);
    return { odds: hit.odds != null ? hit.odds : 0, size: hit.size != null ? hit.size : 0 };
  };
  const b1 = named('back1');
  const l1 = named('lay1');
  const b2 = named('back2');
  const l2 = named('lay2');
  const b3 = named('back3');
  const l3 = named('lay3');
  return {
    ...sec,
    nat: (sec && sec.nat) || '',
    sno: sec && sec.sno,
    sid: sec && sec.sid,
    gstatus: (sec && (sec.gstatus || sec.status)) || '',
    status: (sec && (sec.status || sec.gstatus)) || '',
    gscode: sec && sec.gscode,
    b1: String(b1.odds || 0),
    bs1: String(b1.size || 0),
    l1: String(l1.odds || 0),
    ls1: String(l1.size || 0),
    b2: String(b2.odds || 0),
    bs2: String(b2.size || 0),
    l2: String(l2.odds || 0),
    ls2: String(l2.size || 0),
    b3: String(b3.odds || 0),
    bs3: String(b3.size || 0),
    l3: String(l3.odds || 0),
    ls3: String(l3.size || 0),
    odds,
  };
}

function highlightEventToMarkets(event, reqM) {
  if (!event || typeof event !== 'object') return [];
  const sections = (Array.isArray(event.section) ? event.section : [])
    .filter((sec) => sec && String(sec.nat || '').trim());
  if (!sections.length) return [];
  const iplay = isLiveFlag(event.iplay) ? 1 : 0;
  const status = event.status || 'OPEN';
  const runners = sections.map(highlightSectionToRunner);
  const base = {
    gmid: Number(event.gmid || event.gid || 0),
    gid: Number(event.gid || event.gmid || 0),
    rem: event.rem || '',
    status,
    rc: Number(event.rc || runners.length || 0),
    visible: 1,
    pid: 0,
    gscode: Number(event.gscode != null ? event.gscode : (String(status).toUpperCase() === 'OPEN' ? 1 : 0)),
    maxb: Number(event.maxb || 0),
    sno: 1,
    dtype: Number(event.dtype || 1),
    ocnt: runners.length,
    m: Number(reqM != null ? reqM : event.m || 0),
    max: Number(event.max || 0),
    min: Number(event.min || 0),
    biplay: 1,
    umaxbof: Number(event.umaxbof || 0),
    boplay: 1,
    iplay,
    btcnt: 0,
    company: event.company || 0,
  };
  const markets = [{
    ...base,
    mid: String(event.mid || event.gmid || ''),
    mname: event.mname || 'MATCH_ODDS',
    gtype: event.gtype || 'match',
    section: runners,
  }];
  if (isLiveFlag(event.bm)) {
    markets.push({
      ...base,
      mid: `${event.mid || event.gmid || ''}1`,
      mname: 'Bookmaker',
      gtype: 'match1',
      section: runners.map((row) => ({ ...row, odds: Array.isArray(row.odds) ? row.odds.map((odd) => ({ ...odd })) : [] })),
    });
  }
  return markets;
}

function unwrapGameDataList(inner) {
  if (Array.isArray(inner)) return inner;
  if (!inner || typeof inner !== 'object') return [];
  if (Array.isArray(inner.data) && inner.data.length && inner.data[0] && (inner.data[0].section || inner.data[0].mname || inner.data[0].mid)) {
    return inner.data;
  }
  if (Array.isArray(inner.t1) && inner.t1.length) return inner.t1;
  if (Array.isArray(inner.t2) && inner.t2.length) return inner.t2;
  if (inner.data && typeof inner.data === 'object' && !Array.isArray(inner.data)) {
    return unwrapGameDataList(inner.data);
  }
  if (inner.section && (inner.gmid != null || inner.mid != null || inner.mname)) return [inner];
  return [];
}

async function proxyCasinoFront(remotePath, body, extraQuery = '', timeoutMs) {
  const api = String(REMOTE_GAME_API || '').replace(/\/$/, '');
  if (!api) return null;
  let url = `${api}${remotePath}`;
  if (extraQuery) url += (url.includes('?') ? '&' : '?') + extraQuery;

  const json = await fetchJson(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/plain, */*',
      'User-Agent': 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
      Origin: REMOTE_ORIGIN || undefined,
      Referer: REMOTE_REFERER || undefined,
    },
    body: JSON.stringify({ Payload: encryptRemotePayload(body || {}) }),
  }, timeoutMs);
  return json;
}

/**
 * User-site front APIs (same as dmt7777.com/api/front_h_p/*):
 * request/response use OpenSSL-compatible AES in `{ data: "U2FsdGVk..." }`.
 */
function frontApiBase() {
  const configured = String(FRONT_API_BASE || '').replace(/\/$/, '');
  if (configured) return configured;
  const origin = String(REMOTE_ORIGIN || '').replace(/\/$/, '');
  return origin ? `${origin}/api` : '';
}

let cachedFrontToken = String(REMOTE_FRONT_TOKEN || '').trim();
let frontTokenAt = 0;
let frontLoginPromise = null;

function browserHeaders(extra = {}) {
  const origin = String(REMOTE_ORIGIN || '').replace(/\/$/, '') || 'https://www.allpanel777.now';
  let referer = String(REMOTE_REFERER || `${origin}/`).trim();
  // Front user APIs reject admin referers; keep admin REMOTE_REFERER for admin proxies only.
  if (/\/admin(\/|$)/i.test(referer)) referer = `${origin}/`;
  const fingerprint = String(REMOTE_FRONT_FINGERPRINT || '').trim();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Origin: origin,
    Referer: referer.endsWith('/') ? referer : `${referer}/`,
    ...extra,
  };
  // allpanel777.now front APIs require Thumbmark visitor id
  if (fingerprint && !headers['x-client-fingerprint']) {
    headers['x-client-fingerprint'] = fingerprint;
  }
  return headers;
}

async function loginRemoteFront() {
  const user = String(REMOTE_FRONT_USER || '').trim();
  const pass = String(REMOTE_FRONT_PASS || '').trim();
  if (!user || !pass) return '';
  const base = frontApiBase();
  if (!base) return '';
  const json = await fetchJson(`${base}/front_open/login`, {
    method: 'POST',
    headers: browserHeaders(),
    body: JSON.stringify({
      data: encryptAES({
        uname: user,
        username: user,
        password: pass,
        pass,
        demo: /demo/i.test(user),
        isDemoUser: /demo/i.test(user),
      }),
    }),
  }, 15000);
  const token =
    (json && json.data && (json.data.token || json.data.Token)) ||
    (json && json.token) ||
    '';
  return String(token || '').trim();
}

async function ensureFrontToken(force = false) {
  if (!force && cachedFrontToken) return cachedFrontToken;
  if (!REMOTE_FRONT_USER && !REMOTE_FRONT_PASS && cachedFrontToken) return cachedFrontToken;
  if (!frontLoginPromise) {
    frontLoginPromise = loginRemoteFront()
      .then((token) => {
        if (token) {
          cachedFrontToken = token;
          frontTokenAt = Date.now();
        } else if (force && REMOTE_FRONT_TOKEN) {
          cachedFrontToken = String(REMOTE_FRONT_TOKEN || '').trim();
        }
        return cachedFrontToken;
      })
      .finally(() => {
        frontLoginPromise = null;
      });
  }
  return frontLoginPromise;
}

async function proxyFrontHpApi(frontPath, body, timeoutMs) {
  const base = frontApiBase();
  if (!base) return null;
  const path = String(frontPath || '').replace(/^\/+/, '');
  const url = `${base}/${path}`;
  const token = (await ensureFrontToken(false)) || String(REMOTE_FRONT_TOKEN || '').trim();

  async function callWithAuth(authToken) {
    const headers = browserHeaders();
    if (authToken) {
      // dmt7777 / sprint front apps commonly send the raw UUID as `token`
      // (and sometimes also Authorization).
      headers.token = authToken;
      headers.Token = authToken;
      headers.Authorization = authToken;
    }
    return fetchJson(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ data: encryptAES(body || {}) }),
    }, timeoutMs);
  }

  let json = token ? await callWithAuth(token) : await callWithAuth('');
  const unauthorized = (j) => {
    const status = j && Number(j.status);
    const msg = String((j && j.msg) || '');
    return status === 401 || status === 403 || /unauth|login|token|please login/i.test(msg);
  };
  const rateLimited = (j) => /exceed/i.test(String((j && j.msg) || ''));

  if (token && unauthorized(json)) {
    json = await callWithAuth(`Bearer ${token}`);
  }

  if (unauthorized(json) && (REMOTE_FRONT_USER || REMOTE_FRONT_PASS)) {
    const fresh = await ensureFrontToken(true);
    if (fresh) {
      json = await callWithAuth(fresh);
      if (unauthorized(json)) json = await callWithAuth(`Bearer ${fresh}`);
    }
  }

  if (json && (unauthorized(json) || rateLimited(json))) {
    console.warn(
      '[sport-odds] remote front API blocked for',
      path,
      '-',
      (json && json.msg) || 'unauthorized',
      '- refresh REMOTE_FRONT_TOKEN / REMOTE_FRONT_FINGERPRINT from allpanel777.now demo login if needed'
    );
    return null;
  }
  return json;
}

async function fetchWorliSection(body) {
  const payload = {
    sid: body && body.sid,
    gtype: body && (body.gtype || body.gType || body.type),
    type: body && (body.gtype || body.gType || body.type),
  };
  const json = (await proxyFrontHpApi('front/worlisectiondata', payload, 8000))
    || (await proxyFrontHpApi('front_h_p/worlisectiondata', payload, 8000));
  return json;
}

async function firstResolved(promises, overallTimeoutMs = 3500) {
  return new Promise((resolve) => {
    let pending = promises.length;
    if (!pending) {
      resolve(null);
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(null);
      }
    }, Math.max(500, Number(overallTimeoutMs) || 3500));
    const finishEmpty = () => {
      pending -= 1;
      if (pending <= 0 && !done) {
        done = true;
        clearTimeout(timer);
        resolve(null);
      }
    };
    promises.forEach((p) => {
      Promise.resolve(p)
        .then((value) => {
          if (done) return;
          const emptyArr = Array.isArray(value) && !value.length;
          const emptyData = value && typeof value === 'object' && Array.isArray(value.data) && !value.data.length;
          if (value == null || emptyArr || emptyData) {
            finishEmpty();
            return;
          }
          done = true;
          clearTimeout(timer);
          resolve(value);
        })
        .catch(() => {
          finishEmpty();
        });
    });
  });
}

const gamedataRefreshInflight = new Map();
const gamedetailRefreshInflight = new Map();
/** Revalidate odds in background after this age; never block the SPA on a warm cache. */
const GAME_SWR_FRESH_MS = 400;
const GAME_REMOTE_TIMEOUT_MS = 9000;

async function resolveSportGameData(parsedBody = {}) {
  const gmid = String(parsedBody.gmid || parsedBody.gid || parsedBody.gameId || '').trim();
  const body = {
    gmid: Number(gmid) || gmid,
    gid: Number(gmid) || gmid,
    m: parsedBody.m != null ? Number(parsedBody.m) || parsedBody.m : undefined,
    etid: parsedBody.etid != null ? Number(parsedBody.etid) || parsedBody.etid : undefined,
    vir: parsedBody.vir != null ? parsedBody.vir : 0,
    fresh: parsedBody.fresh === true,
  };

  // Always serve warm markets immediately (any age within disk TTL). Previously we
  // blocked on remote when softAge >= 8s — that made the match page hitch every poll cycle.
  // Settlement asks for a fresh book so a finished match is not hidden by that cache.
  const softAge = gmid ? getCachedOddsAge('gamedata', gmid) : null;
  const softCached = gmid ? getCachedOdds('gamedata', gmid) : null;
  if (!parsedBody.fresh && Array.isArray(softCached) && softCached.length) {
    if (softAge == null || softAge >= GAME_SWR_FRESH_MS) {
      if (!gamedataRefreshInflight.has(gmid)) {
        const refresh = refreshSportGameData(gmid, body).finally(() => gamedataRefreshInflight.delete(gmid));
        gamedataRefreshInflight.set(gmid, refresh);
      }
    }
    return { status: 200, success: true, msg: 'success', data: withLayoutDtypes(softCached) };
  }

  return refreshSportGameData(gmid, body);
}


function priceNum(value) {
  if (value === '-' || value === '' || value == null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isClosedStatus(status, remark) {
  const blob = `${status || ''} ${remark || ''}`.toUpperCase();
  return blob.includes('SUSPEND') || blob.includes('BALL') || blob.includes('CLOSED');
}

function oddsSlot(oname, otype, tno, price, size) {
  const odds = priceNum(price);
  return {
    odds,
    oname,
    otype,
    psid: 0,
    size: odds ? priceNum(size) : 0,
    tno,
  };
}

function runnerSection(row, index, mode, marketSuspended) {
  const odds = [];
  if (mode === 'fancy') {
    odds.push(oddsSlot('lay1', 'lay', 0, row.l1, row.ls1));
    odds.push(oddsSlot('back1', 'back', 0, row.b1, row.bs1));
  } else if (mode === 'book') {
    odds.push(oddsSlot('back1', 'back', 0, row.b1 ?? row.back1, row.bs1 ?? row.b1s));
    odds.push(oddsSlot('lay1', 'lay', 0, row.l1 ?? row.lay1, row.ls1 ?? row.l1s));
  } else {
    odds.push(oddsSlot('back3', 'back', 2, row.b3 ?? row.back3, row.bs3 ?? row.b3s));
    odds.push(oddsSlot('back2', 'back', 1, row.b2 ?? row.back2, row.bs2 ?? row.b2s));
    odds.push(oddsSlot('back1', 'back', 0, row.b1 ?? row.back1, row.bs1 ?? row.b1s));
    odds.push(oddsSlot('lay1', 'lay', 0, row.l1 ?? row.lay1, row.ls1 ?? row.l1s));
    odds.push(oddsSlot('lay2', 'lay', 1, row.l2 ?? row.lay2, row.ls2 ?? row.l2s));
    odds.push(oddsSlot('lay3', 'lay', 2, row.l3 ?? row.lay3, row.ls3 ?? row.l3s));
  }
  const suspended = marketSuspended || isClosedStatus(row.status, row.remark);
  return {
    br: false,
    gscode: suspended ? 0 : 1,
    gstatus: suspended ? 'SUSPENDED' : (row.status || 'ACTIVE'),
    ik: 0,
    ikm: 0,
    max: Number(row.max) || 0,
    min: Number(row.min) || 0,
    nat: row.rname || row.name || row.nat || row.market || '',
    odds,
    psid: 0,
    psrno: index + 1,
    rem: row.remark || '',
    sid: Number(row.sid) || row.sid || index + 1,
    sno: index + 1,
  };
}

function marketKind(market) {
  return `${market.marketType || ''} ${market.oddType || ''} ${market.mname || ''} ${market.market || ''} ${market.gtype || ''}`;
}

function displayMarketName(market, fallback) {
  const label = String(market.market || '').trim();
  if (/match\s*odds/i.test(label) || /MATCH_ODDS|match_odds/i.test(marketKind(market))) return 'Match Odds';
  if (/book\s*maker/i.test(label) || /^BOOKMAKER/i.test(marketKind(market))) return 'Bookmaker';
  const code = label.match(/^(BM_)?OVER_UNDER_(\d)(\d)$/i);
  if (code) {
    const title = `Over/Under ${code[2]}.${code[3]}`;
    return code[1] ? `Bookmaker ${title}` : title;
  }
  return label || fallback || 'Market';
}

function marketGtype(market, fallback) {
  const kind = marketKind(market);
  if (/MATCH_ODDS|match_odds/i.test(kind)) return 'match';
  if (/BOOKMAKER|bookmaker/i.test(kind)) return 'match1';
  if (market.gtype) return String(market.gtype);
  return fallback || 'match1';
}

function fancyGtype(category) {
  const name = String(category || '').toLowerCase();
  if (name.includes('odd')) return 'oddeven';
  if (name.includes('khado')) return 'khado';
  if (name.includes('meter')) return 'meter';
  if (name.includes('over by over')) return 'fancy1';
  if (name.includes('ball')) return 'fancy2';
  return 'fancy';
}

// Match odds and bookmaker stay full width. Fancy groups use the two-column
// boards (No/Yes, Back/Lay, Odd/Even). Innings and other session markets sit
// two per row.
function layoutDtype(gtype, current) {
  const name = String(gtype || '').toLowerCase();
  if (name === 'oddeven') return 8;
  if (name === 'khado' || name === 'meter') return 7;
  if (name === 'fancy' || name === 'fancy1' || name === 'fancy2') return 6;
  if (name === 'cricketcasino') return 2;
  if (name === 'match' || name === 'match1') return Number(current) || 4;
  if (current == null || Number(current) === 4) return 2;
  return Number(current) || 2;
}

function sectionPlace(market) {
  const gtype = String(market && market.gtype || '').toLowerCase();
  const name = String(market && market.mname || '').trim().toLowerCase();
  // Exchange TIED_MATCH stays at the bottom of the match. Bookmaker "Tied Match" keeps its place.
  if (name === 'tied_match') return 9;
  if (gtype === 'match' || name === 'match odds' || name === 'match_odds') return 0;
  if (gtype === 'match1' || name === 'bookmaker') return 1;
  if (name === 'normal') return 2;
  return 3;
}

function withLayoutDtypes(markets) {
  if (!Array.isArray(markets)) return markets;
  const laid = markets.map((market) => {
    if (!market || typeof market !== 'object') return market;
    const dtype = layoutDtype(market.gtype, market.dtype);
    return Number(market.dtype) === dtype ? market : { ...market, dtype };
  });
  const ranked = laid.map((market, index) => ({
    market,
    index,
    place: sectionPlace(market),
  }));
  ranked.sort((a, b) => (a.place - b.place) || (a.index - b.index));
  return ranked.map((item, index) => {
    const sno = index + 1;
    if (!item.market || typeof item.market !== 'object') return item.market;
    return Number(item.market.sno) === sno ? item.market : { ...item.market, sno };
  });
}

function spaMarket(market, gmid, fallbackName, fallbackType, sno) {
  const gtype = marketGtype(market, fallbackType);
  const mode = gtype === 'match' ? 'match' : 'book';
  const marketSuspended = isClosedStatus(market.status, market.remark);
  const rows = Array.isArray(market && market.oddDatas) ? market.oddDatas : [];
  const section = rows.map((row, index) => runnerSection(row, index, mode, marketSuspended));
  if (!section.length) return null;
  const mname = displayMarketName(market, fallbackName);
  return {
    biplay: true,
    boplay: true,
    btcnt: section.length,
    company: null,
    dtype: layoutDtype(gtype, gtype === 'match' || gtype === 'match1' ? 4 : 2),
    gmid: Number(gmid) || gmid,
    gscode: 1,
    gtype,
    iplay: true,
    m: 0,
    max: Number(market.maxStake || market.max) || 0,
    maxb: Number(market.maxb) || 1,
    mid: Number(market.mid) || market.mid,
    min: Number(market.minStake || market.min) || 0,
    mname,
    ocnt: mode === 'match' ? 6 : 2,
    pid: 0,
    pmid: null,
    rc: section.length,
    rem: section.map((row) => row.rem).find(Boolean) || '',
    section,
    sno,
    status: marketSuspended ? 'SUSPENDED' : (market.status || 'OPEN'),
    umaxbof: 1,
    visible: true,
  };
}

function fancyMarkets(rows, gmid, startSno) {
  const groups = new Map();
  for (const row of rows || []) {
    const category = String(row.marketCategory || 'Normal').trim() || 'Normal';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(row);
  }
  const order = ['Normal', 'Over By Over', 'Ball By Ball', 'oddeven'];
  const categories = [
    ...order.filter((name) => groups.has(name)),
    ...[...groups.keys()].filter((name) => !order.includes(name)),
  ];
  const markets = [];
  let sno = startSno;
  for (const category of categories) {
    const items = groups.get(category) || [];
    const section = items.map((item, index) => {
      const runner = (Array.isArray(item.oddDatas) && item.oddDatas[0]) || item;
      const built = runnerSection(runner, index, 'fancy', isClosedStatus(item.status, runner.remark));
      built.nat = runner.rname || item.market || built.nat;
      built.sid = Number(item.mid) || item.mid || built.sid;
      built.mid = built.sid;
      built.min = Number(item.minStake) || 0;
      built.max = Number(item.maxStake) || 0;
      built.rem = runner.remark || '';
      return built;
    });
    if (!section.length) continue;
    const gtype = fancyGtype(category);
    markets.push({
      biplay: true,
      boplay: true,
      btcnt: section.length,
      company: null,
      dtype: layoutDtype(gtype),
      gmid: Number(gmid) || gmid,
      gscode: 1,
      gtype,
      iplay: true,
      m: 0,
      max: Number(items[0].maxStake) || 0,
      maxb: 1,
      mid: section[0].sid,
      min: Number(items[0].minStake) || 0,
      mname: category,
      ocnt: 2,
      pid: 0,
      pmid: null,
      rc: section.length,
      rem: section.map((row) => row.rem).find(Boolean) || '',
      section,
      sno,
      status: 'OPEN',
      umaxbof: 1,
      visible: true,
    });
    sno += 1;
  }
  return markets;
}

async function marketsFromAllApiStore(body = {}, timeoutMs = 8000) {
  const gmid = body.gmid || body.gid || body.gameId;
  if (gmid == null || gmid === '') return null;
  const sportId = body.etid != null ? (Number(body.etid) || body.etid) : 4;
  try {
    const [oddsResult, fancyResult] = await Promise.all([
      getMatchOdds(gmid, sportId, timeoutMs),
      getFancyMarkets(gmid, sportId, timeoutMs),
    ]);
    const data = oddsResult && oddsResult.data;
    if (!data || data.success === false) return null;
    const markets = [];
    let sno = 1;
    for (const row of data.matchOdds || []) {
      const mapped = spaMarket(row, gmid, 'Match Odds', 'match', sno);
      if (mapped) {
        markets.push(mapped);
        sno += 1;
      }
    }
    for (const row of data.bookMakerOdds || []) {
      const mapped = spaMarket(row, gmid, 'Bookmaker', 'match1', sno);
      if (mapped) {
        markets.push(mapped);
        sno += 1;
      }
    }
    for (const row of data.otherMarketOdds || []) {
      const mapped = spaMarket(row, gmid, row.market || 'Market', row.gtype || 'match1', sno);
      if (mapped) {
        markets.push(mapped);
        sno += 1;
      }
    }
    const fancyRows = fancyResult && fancyResult.data && (fancyResult.data.data || fancyResult.data.fancyOdds);
    if (Array.isArray(fancyRows) && fancyRows.length) {
      markets.push(...fancyMarkets(fancyRows, gmid, sno));
    }
    if (!markets.length) return null;
    return { status: 200, success: true, msg: 'success', data: markets };
  } catch (_) {
    return null;
  }
}


function marketsFromCachedEvent(gmid) {
  const id = String(gmid || '').trim();
  if (!id) return [];
  const rows = [];
  const detail = getCachedOdds('gamedetail', id);
  if (Array.isArray(detail)) rows.push(...detail);
  try {
    const highlight = getCachedOdds('highlight', 'home');
    const listed = highlight ? findHighlightEvent({ data: highlight }, id) : null;
    if (listed) rows.push(listed);
  } catch (_) {}
  const markets = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (String(row.gmid || '') !== id) continue;
    if (!Array.isArray(row.section) || !row.section.some((sec) => sec && Array.isArray(sec.odds) && sec.odds.length)) continue;
    const key = `${row.mid || ''}:${row.mname || ''}:${row.gtype || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    markets.push({
      ...row,
      visible: row.visible !== false,
      dtype: layoutDtype(row.gtype || 'match', row.dtype),
      maxb: Number(row.maxb) > 0 ? Number(row.maxb) : 100000,
      umaxbof: Number(row.umaxbof) > 0 ? Number(row.umaxbof) : 100000,
    });
  }
  return withLayoutDtypes(markets);
}

function marketIdentity(market) {
  const gtype = String(market && market.gtype || "").toLowerCase();
  const mname = String(market && market.mname || "").trim().toLowerCase();
  const mid = market && market.mid != null ? String(market.mid) : "";
  // Session boards are one block per category. The first runner id changes every over.
  if (/^(fancy|fancy1|fancy2|oddeven|khado|meter|cricketcasino)$/.test(gtype)) return gtype + "|" + mname;
  return gtype + "|" + mname + "|" + mid;
}

function isSessionMarket(market) {
  return /^(fancy|fancy1|fancy2|oddeven|khado|meter|cricketcasino)$/.test(String(market && market.gtype || "").toLowerCase());
}

function rememberGameMarkets(gmid, markets) {
  if (!gmid || !Array.isArray(markets) || !markets.length) return markets;
  const laid = withLayoutDtypes(markets);
  const existing = getCachedOdds("gamedata", gmid);
  let merged = laid;
  if (Array.isArray(existing) && existing.length) {
    const incomingSession = laid.some(isSessionMarket);
    const incomingKeys = new Set(laid.map(marketIdentity));
    const kept = existing.filter((market) => {
      if (!market || typeof market !== "object") return false;
      if (isSessionMarket(market)) return !incomingSession;
      return !incomingKeys.has(marketIdentity(market));
    });
    merged = withLayoutDtypes(kept.concat(laid));
  }
  setCachedOdds("gamedata", gmid, merged);
  try { require("./api-cache").setCached(cacheKeyForEmptyGamedata(gmid), null, 1); } catch (_) {}
  return merged;
}

function panelHttpJsonFamily(urlString, body, timeoutMs, family) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (_) {
      resolve(null);
      return;
    }
    const payload = JSON.stringify(body || {});
    const req = https.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: "POST",
      family: family,
      timeout: Math.max(800, Number(timeoutMs) || 2500),
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        Accept: "application/json",
        Origin: parsed.origin,
        Referer: parsed.origin + "/",
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try {
          let json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (json && typeof json.Payload === "string") {
            json = decryptRemotePayload(json.Payload) || json;
          }
          resolve(json);
        } catch (_) {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.write(payload);
    req.end();
  });
}

async function panelHttpJson(urlString, body, timeoutMs) {
  // Global fetch (undici) stalls on this host. Node https over IPv4 returns the live book in under a second.
  const ipv4 = await panelHttpJsonFamily(urlString, body, timeoutMs, 4);
  if (ipv4) return ipv4;
  return panelHttpJsonFamily(urlString, body, timeoutMs, 6);
}

async function fetchSportMarketsFromPanel(body = {}, timeoutMs = 2500) {
  const gmid = body.gmid || body.gid || body.gameId;
  if (gmid == null || gmid === "") return null;
  const origin = String(REMOTE_ORIGIN || "https://allpanelex.site").replace(/\/$/, "");
  const etid = body.etid != null ? body.etid : 4;
  const url = origin + "/sport/api/front/gamedataPrivate?etid=" + encodeURIComponent(etid) + "&gmid=" + encodeURIComponent(gmid);
  try {
    const json = await panelHttpJson(url, {
      gmid: Number(gmid) || gmid,
      gid: Number(gmid) || gmid,
      etid: Number(etid) || etid,
      m: body.m != null ? Number(body.m) || 0 : 0,
      vir: body.vir != null ? body.vir : 0,
    }, timeoutMs);
    if (json && /^not found$/i.test(String(json.message || "").trim())) {
      return { status: 200, success: true, msg: "success", data: [], bookKnown: true };
    }
    const shaped = shapeCasinoLive(json, "gamedata");
    if (!shaped || !Array.isArray(shaped.data) || !shaped.data.length) return null;
    return shaped;
  } catch (_) {
    return null;
  }
}

async function refreshSportGameData(gmid, body) {
  const budget = 2500;
  const apply = (value) => {
    if (!value || !Array.isArray(value.data) || !value.data.length) return null;
    if (!gmid) return value;
    return Object.assign({}, value, { data: rememberGameMarkets(gmid, value.data) });
  };

  // Same book the reference site reads. Return it as soon as it arrives.
  // The AllApiStore host does not connect from this server, so it is only a fallback.
  try {
    const panelRaw = await fetchSportMarketsFromPanel(body, budget);
    // A finished match answers "Not Found". Settlement needs that empty book.
    // The match page still falls through to the last good cache.
    if (body.fresh && panelRaw && panelRaw.bookKnown && (!panelRaw.data || !panelRaw.data.length)) {
      return panelRaw;
    }
    const panel = apply(panelRaw);
    if (panel) return panel;
  } catch (_) {}

  const tasks = [
    marketsFromAllApiStore(body, 2000).catch(() => null),
    fetchSportMarketsViaSocket(body).then((markets) => (
      Array.isArray(markets) && markets.length
        ? { status: 200, success: true, msg: "success", data: markets }
        : null
    )).catch(() => null),
    proxyFrontHpApi("front_h_p/gamedataPrivate", body, 2000).then((json) => shapeCasinoLive(json, "gamedata")).catch(() => null),
    proxyCasinoFront("/front/gamedataPrivate", body, "", 2000).then((json) => shapeCasinoLive(json, "gamedata")).catch(() => null),
  ];
  const winner = apply(await firstResolved(tasks, 2000));
  if (winner) return winner;

  const cached = gmid ? getCachedOdds("gamedata", gmid) : null;
  if (Array.isArray(cached) && cached.length) {
    return { status: 200, success: true, msg: "success", data: withLayoutDtypes(cached) };
  }

  const fromEvent = marketsFromCachedEvent(gmid);
  if (fromEvent.length) {
    if (gmid) {
      setCachedOdds("gamedata", gmid, fromEvent);
      try { require("./api-cache").setCached(cacheKeyForEmptyGamedata(gmid), null, 1); } catch (_) {}
    }
    return { status: 200, success: true, msg: "success", data: fromEvent };
  }

  return { status: 200, success: true, msg: "success", data: [] };
}

function seedGameDetailFromHighlight(gmid) {
  const highlight = getCachedOdds('highlight', 'home');
  if (!highlight) return null;
  const row = findHighlightEvent({ data: highlight }, gmid);
  if (!row) return null;
  const detail = normalizeSportDetail(row);
  if (!detail || !detail.gmid) return null;
  setCachedOdds('gamedetail', String(detail.gmid), [detail]);
  return detail;
}

async function resolveSportGameDetail(parsedBody = {}) {
  const gmid = String(parsedBody.gmid || parsedBody.gid || parsedBody.gameId || '').trim();
  const body = {
    gmid: Number(gmid) || gmid,
    gid: Number(gmid) || gmid,
    etid: parsedBody.etid != null ? Number(parsedBody.etid) || parsedBody.etid : undefined,
    cid: parsedBody.cid,
    m: parsedBody.m,
  };

  // Prefetch markets as soon as the match shell is requested (SPA loads detail then gamedata).
  if (gmid) {
    const markets = getCachedOdds('gamedata', gmid);
    if (!Array.isArray(markets) || !markets.length) {
      if (!gamedataRefreshInflight.has(gmid)) {
        const marketsBody = {
          gmid: Number(gmid) || gmid,
          gid: Number(gmid) || gmid,
          etid: body.etid,
          vir: 0,
        };
        const refresh = refreshSportGameData(gmid, marketsBody).finally(() => gamedataRefreshInflight.delete(gmid));
        gamedataRefreshInflight.set(gmid, refresh);
      }
    }
  }

  const softAge = gmid ? getCachedOddsAge('gamedetail', gmid) : null;
  let softCached = gmid ? getCachedOdds('gamedetail', gmid) : null;
  if ((!Array.isArray(softCached) || !softCached.length) && gmid) {
    const seeded = seedGameDetailFromHighlight(gmid);
    if (seeded) softCached = [seeded];
  }
  if (Array.isArray(softCached) && softCached.length) {
    const seeded = softCached[0] || {};
    // Highlight rows have no score id. A live match needs the real detail
    // before the page decides there is nothing to show.
    if (gmid && !Number(seeded.gtv) && Number(seeded.iplay)) {
      return refreshSportGameDetail(gmid, body);
    }
    if (softAge == null || softAge >= GAME_SWR_FRESH_MS) {
      if (gmid && !gamedetailRefreshInflight.has(gmid)) {
        const refresh = refreshSportGameDetail(gmid, body).finally(() => gamedetailRefreshInflight.delete(gmid));
        gamedetailRefreshInflight.set(gmid, refresh);
      }
    }
    return { status: 200, success: true, msg: 'success', data: softCached };
  }

  return refreshSportGameDetail(gmid, body);
}

async function refreshSportGameDetail(gmid, body) {
  const timeoutMs = GAME_REMOTE_TIMEOUT_MS;
  const winner = await firstResolved([
    proxyFrontHpApi('front_h_p/gamedetailPrivate', body, timeoutMs).then((json) => shapeCasinoLive(json, 'gamedetail')),
    proxyCasinoFront('/front/gamedetailPrivate', body, '', timeoutMs).then((json) => shapeCasinoLive(json, 'gamedetail')),
  ], timeoutMs);

  if (winner && Array.isArray(winner.data) && winner.data.length) {
    if (gmid) setCachedOdds('gamedetail', gmid, winner.data);
    return winner;
  }

  const cached = gmid ? getCachedOdds('gamedetail', gmid) : null;
  if (Array.isArray(cached) && cached.length) {
    return { status: 200, success: true, msg: 'success', data: cached };
  }

  const seeded = gmid ? seedGameDetailFromHighlight(gmid) : null;
  if (seeded) {
    return { status: 200, success: true, msg: 'success', data: [seeded] };
  }

  return { status: 200, success: true, msg: 'success', data: [] };
}

function cacheKeyForEmptyGamedata(gmid) {
  return `gamedata:empty:${gmid}`;
}

function isAdminLoginUrl(url) {
  const raw = String(url || '');
  return /\/admin(\/|$)/i.test(raw) && /login|newmediaplayercasino/i.test(raw);
}

function tvUrlFromResponse(json) {
  if (!json || typeof json !== 'object') return '';
  const inner = json.data !== undefined ? json.data : json;
  if (typeof inner === 'string') {
    const text = inner.trim();
    if (/^https?:\/\//i.test(text) || text.startsWith('//') || text.startsWith('/')) return text;
    return '';
  }
  if (!inner || typeof inner !== 'object') return '';
  const url = inner.url || inner.tvUrl || inner.stream_url || inner.src || inner.iframe || '';
  return url ? String(url).trim() : '';
}

function absolutizeTvUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return `https:${raw}`;
  const origin = String(REMOTE_ORIGIN || FRONT_API_BASE || '')
    .replace(/\/api\/?$/, '')
    .replace(/\/$/, '');
  if (raw.startsWith('/') && origin) return `${origin}${raw}`;
  return raw;
}

function isPlayableTvUrl(url) {
  const raw = String(url || '').trim();
  if (!raw || isBrokenSportTvUrl(raw)) return false;
  // Local scoreboard fallback is not a real livestream.
  if (/^\/sporttv\//i.test(raw) || /\/sporttv\//i.test(raw)) return false;
  return /^https?:\/\//i.test(raw) || raw.startsWith('//') || raw.startsWith('/');
}

/** Stream hosts that block non-whitelisted Referers — wrap via local /sporttv iframe. */
function needsSportTvProxy(url) {
  return /uhdmovies\.online|sports-stream|allpanelex\.site\/sporttv/i.test(String(url || ''));
}

function browserFacingTvUrl(gmid, streamUrl) {
  if (needsSportTvProxy(streamUrl)) {
    // Local wrapper iframes the CDN player (keeps CDN Referer allowlisted).
    return `${localSportTvUrl(gmid)}?id=${encodeURIComponent(String(gmid || '').trim())}`;
  }
  return streamUrl;
}

function rewriteSportStreamHtml(html, streamUrl, gmid) {
  let origin = '';
  try {
    origin = new URL(streamUrl).origin;
  } catch (_) {
    return String(html || '');
  }
  const id = String(gmid || '').replace(/[^\d]/g, '');
  let out = String(html || '');
  // Root-relative player assets must hit the stream CDN, not localhost.
  out = out.replace(/(src|href)=(["'])\/(?!\/)/gi, `$1=$2${origin}/`);
  // Player picks window.location.origin on http — force the stream host instead.
  out = out.replace(
    /const\s+baseUrl\s*=\s*window\.location\.protocol\s*===\s*['"]https:['"]\s*\?\s*['"][^'"]+['"]\s*:\s*window\.location\.origin\s*;/g,
    `const baseUrl = '${origin}';`
  );
  out = out.replace(
    /window\.location\.protocol\s*===\s*['"]https:['"]\s*\?\s*['"]https:\/\/[^'"]+['"]\s*:\s*window\.location\.origin/g,
    `'${origin}'`
  );
  // Upstream page expects ?id= on sports-stream; our /sporttv/:gmid path may omit it.
  if (id) {
    out = out.replace(
      /const\s+id\s*=\s*params\.get\(\s*['"]id['"]\s*\)\s*;/g,
      `const id = params.get('id') || '${id}';`
    );
  }
  // Browser Referer is our site domain (blocked by get-stream-url). Proxy via local API.
  out = out.replace(
    /const\s+url\s*=\s*baseUrl\s*\+\s*['"]\/get-stream-url\?id=['"]\s*\+\s*encodeURIComponent\(id\)\s*\+\s*['"]&tm=['"]\s*\+\s*tm\s*;/g,
    `const url = '/api/local/sports-stream-url?id=' + encodeURIComponent(id) + '&tm=' + encodeURIComponent(tm) + '&src=' + encodeURIComponent(baseUrl);`
  );
  // Opaque/null-origin embeds fail AliPlayer license domain checks — drop license block.
  out = out.replace(
    /license\s*:\s*\{\s*domain\s*:\s*["'][^"']+["']\s*,\s*key\s*:\s*["'][^"']+["']\s*\}\s*,?/gi,
    ''
  );
  // Headless / some sandboxes fail RTS H264 — allow FLV/HLS fallback.
  out = out.replace(/rtsFallback\s*:\s*false/gi, 'rtsFallback:true');
  return out;
}

const sportStreamUrlCache = new Map(); // id -> { json, expires }
const sportStreamUrlInflight = new Map();
const SPORT_STREAM_URL_TTL_MS = 10 * 60 * 1000;

async function handleSportStreamUrlRequest(req, res, pathname) {
  if (!/^\/api\/local\/sports-stream-url\/?$/i.test(String(pathname || ''))) {
    return false;
  }
  try {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const id = String(query.get('id') || '').trim();
    const tm = String(query.get('tm') || '').trim();
    let src = String(query.get('src') || '').trim().replace(/\/$/, '');
    if (!id || !/^\d{3,}$/.test(id)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ status: 'error', error: 'Invalid id' }));
      return true;
    }

    if (!/^https?:\/\/[\w.-]+/i.test(src)) {
      src = 'https://stream-s-43.uhdmovies.online';
    }

    const cacheKey = `${src}|${id}`;
    const cached = sportStreamUrlCache.get(cacheKey);
    if (cached && cached.expires > Date.now() && cached.json) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(cached.json));
      return true;
    }
    if (sportStreamUrlInflight.has(cacheKey)) {
      const json = await sportStreamUrlInflight.get(cacheKey);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(json || { status: 'error', error: 'Stream URL unavailable' }));
      return true;
    }

    const work = (async () => {
      const hosts = [];
      try { hosts.push(new URL(src).origin); } catch (_) {}
      if (!hosts.includes('https://stream-s-43.uhdmovies.online')) {
        hosts.push('https://stream-s-43.uhdmovies.online');
      }
      // Prefer CDN page referer (allowlisted). Also try with no Referer — CDN
      // accepts that for get-stream-url (browser Referer from phbjl is blocked).
      for (const origin of hosts) {
        const upstream = `${origin}/get-stream-url?id=${encodeURIComponent(id)}${tm ? `&tm=${encodeURIComponent(tm)}` : ''}`;
        // A request with no Referer is rejected and still counts toward the
        // CDN limit (5/min). Only the allowlisted sports-stream referer works.
        const attempts = [
          {
            Referer: `${origin}/sports-stream?id=${encodeURIComponent(id)}`,
            Origin: origin,
          },
        ];
        for (const extra of attempts) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 10000);
          try {
            const remote = await fetch(upstream, {
              method: 'GET',
              headers: {
                Accept: 'application/json',
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                ...extra,
              },
              signal: controller.signal,
            });
            const json = await remote.json().catch(() => null);
            if (json && json.status === 'success') {
              return json;
            }
            if (json && (json.error || json.message) && !/referer|unauthorized/i.test(String(json.error || ''))) {
              return json;
            }
          } catch (_) {
            // try next
          } finally {
            clearTimeout(timer);
          }
        }
      }
      return { status: 'error', error: 'Stream URL unavailable' };
    })().finally(() => {
      sportStreamUrlInflight.delete(cacheKey);
    });

    sportStreamUrlInflight.set(cacheKey, work);
    let json = await work;
    if (json && json.status === 'success' && json.source_url) {
      const parts = String(json.source_url).match(/^artc:\/\/([^/]+)(\/.*)?$/i);
      if (parts && /uhdmovies\.online$/i.test(parts[1])) {
        const publicHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'phbjl.com')
          .split(',')[0]
          .trim();
        json = {
          ...json,
          source_url: `artc://${publicHost}/rts-proxy/${parts[1]}${parts[2] || '/'}`,
        };
      }
      sportStreamUrlCache.set(cacheKey, { json, expires: Date.now() + SPORT_STREAM_URL_TTL_MS });
    } else if (cached && cached.json && cached.json.status === 'success') {
      // CDN allows only a few lookups per minute. Keep playing the last signed URL.
      json = cached.json;
    } else if (json && /rate limit/i.test(String(json.error || json.message || ''))) {
      sportStreamUrlCache.set(cacheKey, { json, expires: Date.now() + 15000 });
    }

    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(json || { status: 'error', error: 'Stream URL unavailable' }));
    return true;
  } catch (err) {
    console.warn('[sport-stream-url]', err && err.message);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ status: 'error', error: 'Stream URL unavailable' }));
    return true;
  }
}

function rewriteStreamJsonThroughProxy(json) {
  return json;
}

function injectSportTvStreamFallback(html, gmid) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  if (!id || !html) return html;
  const boot = `
<script>
(function(){
  // Sandboxed opaque-origin iframes throw on cookie/localStorage — stub them so AliPlayer can boot.
  try {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: function(){ return ''; },
      set: function(){ return true; }
    });
  } catch (e) {}
  try {
    var memStore = {};
    var storageShim = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(memStore, k) ? memStore[k] : null; },
      setItem: function(k,v){ memStore[k] = String(v); },
      removeItem: function(k){ delete memStore[k]; },
      clear: function(){ memStore = {}; },
      key: function(i){ return Object.keys(memStore)[i] || null; },
      get length(){ return Object.keys(memStore).length; }
    };
    try { if (!window.localStorage) Object.defineProperty(window, 'localStorage', { value: storageShim }); } catch (e1) {}
    try { window.localStorage.getItem('__t'); } catch (e2) {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: storageShim });
    }
    try { window.sessionStorage.getItem('__t'); } catch (e3) {
      Object.defineProperty(window, 'sessionStorage', { configurable: true, value: storageShim });
    }
  } catch (e) {}
  var gmid = ${JSON.stringify(id)};
  var shown = false;
  function notifyParent(kind){
    try { if (window.parent && window.parent !== window) window.parent.postMessage({ source: 'sporttv', kind: kind || 'fail', gmid: gmid }, '*'); } catch (e) {}
  }
  function showFallback(){
    if (shown) return;
    shown = true;
    notifyParent('cors-blocked');
    try {
      var box = document.createElement('div');
      box.id = 'tv-fallback';
      box.style.cssText = 'position:absolute;inset:0;z-index:9999;background:#071018;color:#fff;display:flex;flex-direction:column;font:14px/1.4 Arial,sans-serif';
      box.innerHTML = '<div style="padding:16px;background:#0b1c16;font-size:13px;color:#9ad7b8">Live video blocked for this domain. Use the Score button above.</div>';
      document.body.style.margin='0';
      document.body.appendChild(box);
    } catch (e) {}
  }
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(){
      var args = arguments;
      return origFetch.apply(this, args).then(function(res){
        try {
          var u = String(args[0] || '');
          if (/sports-stream-url|get-stream-url/i.test(u)) {
            return res.clone().json().then(function(data){
              if (!data || data.status !== 'success') showFallback();
              return res;
            }).catch(function(){ return res; });
          }
          if (/sportlive|stream-cdnx/i.test(u)) {
            return res.clone().text().then(function(t){
              if (/CORS blocked|domain is not allowed/i.test(t || '')) showFallback();
              return res;
            }).catch(function(){ return res; });
          }
        } catch (e) {}
        return res;
      }).catch(function(err){
        try {
          var u = String(args[0] || '');
          // Network failure on token API only — sportlive/WebRTC probes often fail harmlessly.
          if (/sports-stream-url|get-stream-url/i.test(u)) showFallback();
        } catch (e2) {}
        throw err;
      });
    };
  }
  // Also catch XHR used by some AliRTS builds
  try {
    var XO = XMLHttpRequest.prototype.open;
    var XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url){
      this.__tvUrl = String(url || '');
      return XO.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function(){
      var xhr = this;
      xhr.addEventListener('load', function(){
        try {
          var u = xhr.__tvUrl || '';
          var body = String(xhr.responseText || '');
          if (/sportlive|stream-cdnx/i.test(u) && /CORS blocked|domain is not allowed/i.test(body)) {
            showFallback();
          }
        } catch (e) {}
      });
      return XS.apply(this, arguments);
    };
  } catch (e) {}
  // Auto-dismiss Tap to Watch if present (blob/opaque origin still needs a gesture on some browsers).
  function tryAutoPlay(){
    try {
      var ov = document.getElementById('play-overlay') || document.querySelector('.play-overlay');
      if (ov) ov.click();
      var btn = document.querySelector('#play-overlay button, .play-overlay button, [data-play], .tap-to-watch');
      if (btn) btn.click();
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryAutoPlay);
  else tryAutoPlay();
  setTimeout(tryAutoPlay, 800);
  setTimeout(tryAutoPlay, 2000);
  // Only fall back on hard CORS failures above — do not kill slow artc startups.
  setTimeout(function(){
    try {
      var vid = document.querySelector('video');
      var playing = vid && !vid.paused && vid.readyState >= 2;
      if (!playing && !shown) notifyParent('slow-start');
    } catch (e) {}
  }, 20000);
})();
</script>`;
  // Prepend shim so it runs before player scripts that touch cookie.
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}${boot}`);
  }
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${boot}</body>`);
  return boot + html;
}

const RTS_PROXY_PATH = /^\/rts-proxy\/([^/]+)\/(.*)$/i;

async function handleRtsCdnProxyRequest(req, res, pathname) {
  const match = String(pathname || '').match(RTS_PROXY_PATH);
  if (!match) return false;

  if (String(req.method || '').toUpperCase() === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return true;
  }

  const cdnHost = decodeURIComponent(match[1] || '').toLowerCase();
  if (!/^(stream-cdnx(?:-\d+)?|stream-s-\d+)\.uhdmovies\.online$/i.test(cdnHost)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid stream host');
    return true;
  }

  let rest = match[2] || '';
  try {
    const qIndex = String(req.url || '').indexOf('?');
    if (qIndex >= 0) rest += String(req.url).slice(qIndex);
  } catch (_) {}

  const target = `https://${cdnHost}/${rest.replace(/^\/+/, '')}`;
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
    if (Buffer.concat(chunks).length > 2e6) {
      res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Body too large');
      return true;
    }
  }
  const bodyBuf = Buffer.concat(chunks);
  let forwardBody = bodyBuf;
  // AliPlayer's offer embeds the page artc URL. Put the CDN host back, and
  // leave binary bodies untouched so the offer is not re-encoded.
  if (bodyBuf.length && bodyBuf.includes(Buffer.from('rts-proxy'))) {
    const text = bodyBuf.toString('utf8');
    const restored = text
      .replace(/artc:\/\/[^/"'\s]+\/rts-proxy\//gi, 'artc://')
      .replace(/https:\/\/[^/"'\s]+\/rts-proxy\//gi, 'https://')
      .replace(/artc:\\\/\\\/[^\\/"'\s]+\\\/rts-proxy\\\//gi, 'artc:\\/\\/')
      .replace(/https:\\\/\\\/[^\\/"'\s]+\\\/rts-proxy\\\//gi, 'https:\\/\\/');
    forwardBody = Buffer.from(restored, 'utf8');
  }

  const timer = setTimeout(() => {
    res.writeHead(504, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ status: 'error', error: 'RTS proxy timeout' }));
  }, 20000);
  try {
    const upstreamUrl = new URL(target);
    const method = String(req.method || 'GET').toUpperCase();
    const headers = {
      Accept: req.headers.accept || 'application/json, text/plain, */*',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      // fetch() is blocked by the stream CDN. https.request is accepted.
      // Only this origin is accepted. phbjl.com returns "Origin not allowed."
      Origin: 'https://stream-s-43.uhdmovies.online',
      Referer: 'https://stream-s-43.uhdmovies.online/sports-stream',
      Host: upstreamUrl.host,
    };
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    const sendBody = !['GET', 'HEAD'].includes(method);
    if (sendBody) headers['Content-Length'] = String(forwardBody.length);

    const upstream = await new Promise((resolve, reject) => {
      const out = https.request({
        protocol: upstreamUrl.protocol,
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port || 443,
        path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
        method,
        headers,
      }, resolve);
      out.setTimeout(18000, () => {
        out.destroy(new Error('upstream timeout'));
      });
      out.on('error', reject);
      if (sendBody) out.end(forwardBody);
      else out.end();
    });

    const outHeaders = {
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Allow-Credentials': 'false',
    };
    const ct = upstream.headers['content-type'];
    if (ct) outHeaders['Content-Type'] = ct;
    const bufs = [];
    for await (const chunk of upstream) bufs.push(chunk);
    clearTimeout(timer);
    const payload = Buffer.concat(bufs);
    if ((upstream.statusCode || 500) >= 400) {
      const snippet = payload.toString('utf8').replace(/[^\x20-\x7e]/g, '.').slice(0, 160);
      console.warn('[rts-proxy]', upstream.statusCode, snippet);
    }
    res.writeHead(upstream.statusCode || 502, outHeaders);
    res.end(payload);
    return true;
  } catch (err) {
    clearTimeout(timer);
    if (res.headersSent) return true;
    console.warn('[rts-proxy]', err && err.message);
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ status: 'error', error: 'RTS proxy failed' }));
    return true;
  }
}

/**
 * Live TV page that plays consistently on both localhost and production domains:
 * - Direct iframe CDN sports-stream
 */
function buildWorkingSportTvPage(streamUrl, gmid, req) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  const scoreUrl = `/sporttv-score/${encodeURIComponent(id)}`;
  const liveUrl = `/sporttv-live/${encodeURIComponent(id)}`;
  let cdnUrl = String(streamUrl || '').trim();
  try {
    const u = new URL(cdnUrl);
    if (!/sports-stream/i.test(u.pathname)) {
      cdnUrl = `${u.origin}/sports-stream?id=${encodeURIComponent(id)}`;
    } else if (!u.searchParams.get('id')) {
      u.searchParams.set('id', id);
      cdnUrl = u.toString();
    }
  } catch (_) {
    cdnUrl = `https://stream-s-43.uhdmovies.online/sports-stream?id=${encodeURIComponent(id)}`;
  }

  const configured = sportTvSources(id);
  const playUrl = (configured[0] && !isBrokenSportTvUrl(configured[0]))
    ? configured[0]
    : cdnUrl;

  const safePlay = String(playUrl).replace(/"/g, '&quot;');
  const safeLive = String(playUrl).replace(/"/g, '&quot;');
  const safeCdn = String(cdnUrl).replace(/"/g, '&quot;');
  const safeScore = scoreUrl.replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live TV ${id}</title>
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}
    #bar{position:absolute;left:0;right:0;top:0;z-index:5;display:flex;gap:6px;padding:6px 8px;
      background:linear-gradient(180deg,rgba(0,0,0,.75),rgba(0,0,0,0));font:12px/1.2 system-ui,sans-serif}
    #bar button{background:#12261c;color:#b6e2c8;border:1px solid #1e3a2f;border-radius:4px;padding:5px 10px;cursor:pointer}
    #bar button.on{background:#1e3a2f;color:#fff}
    iframe{border:0;width:100%;height:100%;display:block;background:#000}
  </style>
</head>
<body>
  <div id="bar">
    <button type="button" id="btnLive" class="on">Live</button>
    <button type="button" id="btnCdn">CDN</button>
    <button type="button" id="btnScore">Score</button>
  </div>
  <iframe id="tv" src="${safePlay}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>
  <script>
  (function(){
    var tv=document.getElementById('tv');
    var live=${JSON.stringify(playUrl)};
    var cdn=${JSON.stringify(cdnUrl)};
    var score=${JSON.stringify(scoreUrl)};
    var btnLive=document.getElementById('btnLive');
    var btnCdn=document.getElementById('btnCdn');
    var btnScore=document.getElementById('btnScore');
    function set(url, which){
      if(tv) tv.src=url;
      if(btnLive) btnLive.className=which==='live'?'on':'';
      if(btnCdn) btnCdn.className=which==='cdn'?'on':'';
      if(btnScore) btnScore.className=which==='score'?'on':'';
    }
    if(btnLive) btnLive.onclick=function(){ set(live,'live'); };
    if(btnCdn) btnCdn.onclick=function(){ set(cdn,'cdn'); };
    if(btnScore) btnScore.onclick=function(){ set(score,'score'); };
  })();
  </script>
</body>
</html>`;
}

function siteOriginFromRequest(req) {
  const xfProto = String(req && req.headers && req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const host = String(req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host) || '')
    .split(',')[0]
    .trim();
  if (host) {
    const proto = xfProto || 'https';
    return `${proto}://${host}`.replace(/\/$/, '');
  }
  return '';
}

/**
 * Fetch CDN player HTML (allowlisted Referer), rewrite token API to absolute site URL,
 * then wrap in a page that loads it via blob: iframe so document Origin is opaque/null
 * instead of phbjl.com (which CDN CORS-blocks on sportlive).
 */
async function buildBlobOriginSportTvPage(streamUrl, gmid, req) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  if (!id) return '';

  let cdnOrigin = 'https://stream-s-43.uhdmovies.online';
  try {
    cdnOrigin = new URL(streamUrl).origin || cdnOrigin;
  } catch (_) {}

  const siteOrigin = siteOriginFromRequest(req) || 'https://phbjl.com';
  const scoreUrl = `${siteOrigin}/sporttv-score/${encodeURIComponent(id)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let html = '';
  try {
    const referers = [
      `${cdnOrigin}/sports-stream?id=${encodeURIComponent(id)}`,
      'https://allpanelex.site/',
      `${cdnOrigin}/`,
    ];
    for (const referer of referers) {
      try {
        const upstream = await fetch(streamUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Origin: cdnOrigin,
            Referer: referer,
          },
          signal: controller.signal,
        });
        const text = await upstream.text();
        if (
          upstream.ok
          && text
          && !/DOMAIN NOT WHITELISTED/i.test(text)
          && /aliplayer|J_prismPlayer|get-stream-url/i.test(text)
        ) {
          html = text;
          break;
        }
      } catch (_) {}
    }
  } finally {
    clearTimeout(timer);
  }
  if (!html) return '';

  // Absolute CDN assets + force match id + token via our API (CORS * so blob/null origin can call it).
  let out = rewriteSportStreamHtml(html, streamUrl, gmid);
  out = out.replace(
    /\/api\/local\/sports-stream-url/g,
    `${siteOrigin}/api/local/sports-stream-url`
  );
  // Ensure fetch to our API works from opaque origin.
  out = out.replace(
    /const url = '([^']*\/api\/local\/sports-stream-url[^']*)';/g,
    (m, u) => `const url = '${u}';`
  );
  // Soft fallback to scoreboard if sportlive still blocked.
  out = injectSportTvStreamFallback(out, gmid).replace(
    /\/sporttv-score\//g,
    `${siteOrigin}/sporttv-score/`
  );

  // Escape for embedding in a <script> tag: JSON.stringify alone leaves </script>
  // intact, which terminates the outer script and throws "Invalid or unexpected token".
  const payload = JSON.stringify(out)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const safeScore = scoreUrl.replace(/"/g, '&quot;');
  const safeCdn = String(streamUrl).replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live TV ${id}</title>
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}
    iframe{border:0;width:100%;height:100%;display:block;background:#000}
    #bar{position:absolute;left:0;right:0;top:0;z-index:5;display:flex;gap:6px;padding:6px 8px;
      background:linear-gradient(180deg,rgba(0,0,0,.75),rgba(0,0,0,0));font:12px/1.2 system-ui,sans-serif}
    #bar button{background:#12261c;color:#b6e2c8;border:1px solid #1e3a2f;border-radius:4px;padding:5px 10px;cursor:pointer}
    #bar button.on{background:#1e3a2f;color:#fff}
  </style>
</head>
<body>
  <div id="bar">
    <button type="button" id="btnLive" class="on">Live</button>
    <button type="button" id="btnScore">Score</button>
  </div>
  <iframe id="tv" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe>
  <script>
  (function(){
    var html = ${payload};
    var score = ${JSON.stringify(scoreUrl)};
    var frame = document.getElementById('tv');
    var btnLive = document.getElementById('btnLive');
    var btnScore = document.getElementById('btnScore');
    var mode = 'live';
    function setOn(which){
      if (btnLive) btnLive.className = which === 'live' ? 'on' : '';
      if (btnScore) btnScore.className = which === 'score' ? 'on' : '';
    }
    function showScore(){
      mode='score'; setOn('score');
      if (frame) frame.src = score;
    }
    function showLive(){
      mode='live'; setOn('live');
      // data: URLs have opaque Origin "null" (sportlive ACAO=null allows this).
      // Do NOT use plain blob: — that inherits https://phbjl.com and gets CORS-blocked.
      // Prefer data: (no sandbox) so AliRTS/H264/WebRTC are not sandbox-restricted.
      try {
        if (frame) frame.src = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
      } catch (e) {
        showScore();
      }
    }
    showLive();
    if (btnLive) btnLive.onclick = function(){ showLive(); };
    if (btnScore) btnScore.onclick = function(){ showScore(); };
    window.addEventListener('message', function(ev){
      try {
        var d = ev && ev.data;
        if (!d || d.source !== 'sporttv') return;
        if (d.kind === 'cors-blocked' && mode === 'live') showScore();
      } catch (e) {}
    });
  })();
  </script>
</body>
</html>`;
}

async function serveProxiedSportStreamPage(res, streamUrl, gmid) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    let cdnOrigin = 'https://stream-s-43.uhdmovies.online';
    try {
      cdnOrigin = new URL(streamUrl).origin || cdnOrigin;
    } catch (_) {}
    // Fetch HTML with CDN (or allpanelex) Referer — phbjl Referer returns "Domain Not Whitelisted".
    const referers = [
      `${cdnOrigin}/sports-stream?id=${encodeURIComponent(String(gmid || '').trim())}`,
      'https://allpanelex.site/',
      `${cdnOrigin}/`,
    ];
    let html = '';
    let ok = false;
    for (const referer of referers) {
      try {
        const upstream = await fetch(streamUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Origin: cdnOrigin,
            Referer: referer,
          },
          signal: controller.signal,
        });
        html = await upstream.text();
        if (upstream.ok && html && !/DOMAIN NOT WHITELISTED/i.test(html) && /aliplayer|J_prismPlayer|get-stream-url/i.test(html)) {
          ok = true;
          break;
        }
      } catch (_) {
        // try next referer
      }
    }
    if (!ok) return false;

    const fitted = injectSportTvStreamFallback(
      rewriteSportStreamHtml(html, streamUrl, gmid),
      gmid
    );
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(fitted);
    return true;
  } catch (err) {
    console.warn('[sporttv] proxy stream failed:', err && err.message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCricketTvData(gmid, cid) {
  const body = { gmid: Number(gmid) || gmid, gid: Number(gmid) || gmid };
  if (cid !== undefined && cid !== null && String(cid).trim() !== '') {
    body.cid = Number(cid) || cid;
    body.etid = Number(cid) || cid;
  }
  return (
    (await proxyCasinoFront('/front/cricketvdata', body, '', 3500)) ||
    (await proxyFrontHpApi('front/cricketvdata', body, 3500)) ||
    (await proxyFrontHpApi('front_h_p/cricketvdata', body, 3500))
  );
}

async function fetchLiveFrontGetTv(gmid, cid) {
  const body = { gmid: Number(gmid) || gmid };
  if (cid !== undefined && cid !== null && String(cid).trim() !== '') {
    body.cid = Number(cid) || cid;
  }

  // Cache-first for fast iframe / gettv responses.
  const cached = getCachedTvUrl(gmid);
  if (cached && isPlayableTvUrl(cached)) {
    // Refresh at most every 2 minutes — avoid burning CDN rate limits.
    const ageKey = `tvrefresh:${gmid}`;
    const last = getCached(ageKey);
    if (!last) {
      setCached(ageKey, 1, 120000);
      refreshLiveFrontGetTv(gmid, cid, body).catch(() => {});
    }
    return { url: cached, status: 200, msg: 'success' };
  }

  return refreshLiveFrontGetTv(gmid, cid, body);
}

async function refreshLiveFrontGetTv(gmid, cid, body) {
  const timeoutMs = 3500;
  const directUrl = String(FRONT_GETTV_URL || '').trim();
  const origin = String(REMOTE_ORIGIN || '').replace(/\/$/, '') || '';
  const referer = String(REMOTE_REFERER || (origin ? `${origin}/` : '')).trim();

  function pick(json) {
    if (!json) return null;
    const streamUrl = absolutizeTvUrl(tvUrlFromResponse(json));
    if (!streamUrl || !isPlayableTvUrl(streamUrl)) return null;
    return {
      url: streamUrl,
      status: json.status != null ? json.status : 200,
      msg: json.msg || json.message || 'success',
    };
  }

  const winner = await firstResolved([
    fetchCricketTvData(gmid, cid).then(pick),
    proxyFrontHpApi('front/gettv', body, timeoutMs).then(pick),
    proxyFrontHpApi('front_h_p/gettv', body, timeoutMs).then(pick),
    ...(directUrl ? [fetchJson(directUrl, {
      method: 'POST',
      headers: browserHeaders({
        Origin: origin || undefined,
        Referer: referer || undefined,
      }),
      body: JSON.stringify({ data: encryptAES(body) }),
    }, timeoutMs).then(pick)] : []),
  ]);

  if (winner && winner.url) {
    setCachedTvUrl(gmid, winner.url);
    return winner;
  }

  const cached = getCachedTvUrl(gmid);
  if (cached) return { url: cached, status: 200, msg: 'success' };
  return null;
}

async function resolveSportTv(parsedBody = {}) {
  const gmid = String(parsedBody.gmid || parsedBody.gid || parsedBody.gameId || '').trim();
  if (!/^\d{3,}$/.test(gmid)) {
    return { status: 400, success: false, msg: 'Invalid match', data: { url: '' } };
  }

  const liveTv = await fetchLiveFrontGetTv(gmid, parsedBody.cid || parsedBody.etid);
  if (liveTv && liveTv.url && isPlayableTvUrl(liveTv.url)) {
    return {
      status: 200,
      success: true,
      msg: liveTv.msg || 'success',
      // Browser iframe uses local /sporttv wrapper which embeds the CDN player.
      data: { url: browserFacingTvUrl(gmid, liveTv.url) },
    };
  }

  const body = {
    gmid: Number(gmid),
    gid: Number(gmid),
    cid: parsedBody.cid,
    etid: parsedBody.etid,
  };

  let row = null;
  const detailJson =
    (await proxyFrontHpApi('front_h_p/gamedetailPrivate', body)) ||
    (await proxyCasinoFront('/front/gamedetailPrivate', body));
  if (detailJson) {
    const inner = detailJson.data !== undefined ? detailJson.data : detailJson;
    row = unwrapGameDetailList(inner)[0] || null;
  }
  if (!row) {
    const highlightJson =
      (await proxyFrontHpApi('front_h_p/highlighthomePrivate', {})) ||
      (await proxyCasinoFront('/front/highlighthomePrivate', {}));
    row = findHighlightEvent(highlightJson, gmid);
  }

  const custom = sportTvSources(gmid).find((url) => isPlayableTvUrl(url));
  if (custom) {
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: { url: custom },
    };
  }

  // Local player shell that runs CDN stream in iframe (matches working setup).
  return {
    status: 200,
    success: true,
    msg: 'success',
    data: { url: localSportTvUrl(gmid) },
  };
}

/**
 * Live TV bridge: allpanelex.site is CDN-allowlisted. Nesting
 * phbjl → allpanelex cricketv → CDN sports-stream keeps Referer/Origin valid.
 * Also offers local AliPlayer (rts-proxy) as a secondary attempt.
 */
function buildSportTvBridgePage(streamUrl, gmid) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  const scoreUrl = `/sporttv-score/${encodeURIComponent(id)}`;
  const bridge = `https://allpanelex.site/cricketv/4/${encodeURIComponent(id)}`;
  let cdnStream = '';
  try {
    cdnStream = new URL(streamUrl).href;
  } catch (_) {
    cdnStream = `https://stream-s-43.uhdmovies.online/sports-stream?id=${id}`;
  }
  const safeBridge = bridge.replace(/"/g, '&quot;');
  const safeCdn = cdnStream.replace(/"/g, '&quot;');
  const safeScore = scoreUrl.replace(/"/g, '&quot;');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live TV ${id}</title>
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}
    #wrap{position:relative;width:100%;height:100%}
    iframe{border:0;width:100%;height:100%;display:block;background:#000}
    #bar{position:absolute;left:0;right:0;top:0;z-index:5;display:flex;gap:8px;padding:6px 8px;background:rgba(0,0,0,.55);font:12px/1.2 system-ui,sans-serif}
    #bar button{background:#0b1c16;color:#9ad7b8;border:1px solid #1e3a2f;border-radius:4px;padding:4px 8px;cursor:pointer}
    #bar button.on{background:#1e3a2f;color:#fff}
  </style>
</head>
<body>
  <div id="wrap">
    <div id="bar">
      <button type="button" id="btnLive" class="on">Live</button>
      <button type="button" id="btnScore">Score</button>
    </div>
    <iframe id="tv" src="${safeBridge}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>
  </div>
  <script>
  (function(){
    var tv=document.getElementById('tv');
    var btnLive=document.getElementById('btnLive');
    var btnScore=document.getElementById('btnScore');
    var bridge=${JSON.stringify(bridge)};
    var score=${JSON.stringify(scoreUrl)};
    function show(url, live){
      if(tv) tv.src=url;
      if(btnLive) btnLive.className=live?'on':'';
      if(btnScore) btnScore.className=live?'':'on';
    }
    if(btnLive) btnLive.onclick=function(){ show(bridge, true); };
    if(btnScore) btnScore.onclick=function(){ show(score, false); };
  })();
  </script>
</body>
</html>`;
}

/**
 * sports-stream HTML is only returned for an allowlisted Referer (allpanelex).
 * Pull the artc:// address here so the browser can play it without sending phbjl as Referer.
 */
const sportPlaybackCache = new Map();
const sportArtcInflight = new Map();
const hlsPlaylistCache = new Map();
const hlsSegCache = new Map();
const SPORT_PLAYBACK_FILE = path.join(__dirname, '..', 'sport-playback-cache.json');
const HLS_SEGMENT_ORIGIN = 'https://cdn-2-m3u8.uhdmovies.online';

function loadSportPlaybackDisk() {
  try {
    const data = JSON.parse(fs.readFileSync(SPORT_PLAYBACK_FILE, 'utf8'));
    Object.keys(data || {}).forEach((id) => {
      const row = data[id];
      if (row && (row.playlist || row.artc)) sportPlaybackCache.set(id, row);
    });
  } catch (_) {}
}

function saveSportPlaybackDisk() {
  try {
    const obj = {};
    sportPlaybackCache.forEach((row, id) => { obj[id] = row; });
    fs.writeFileSync(SPORT_PLAYBACK_FILE, JSON.stringify(obj));
  } catch (err) {
    console.warn('[sporttv] cache save failed:', err && err.message);
  }
}

loadSportPlaybackDisk();

function artcThroughLocalProxy(artc, req) {
  const raw = String(artc || '').trim();
  const parts = raw.match(/^artc:\/\/([^/]+)(\/.*)?$/i);
  if (!parts || !/uhdmovies\.online$/i.test(parts[1])) return '';
  const publicHost = String((req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'phbjl.com')
    .split(',')[0]
    .trim();
  return `artc://${publicHost}/rts-proxy/${parts[1]}${parts[2] || '/'}`;
}

function rememberPlayback(id, row) {
  sportPlaybackCache.set(id, row);
  saveSportPlaybackDisk();
  return row;
}

async function fetchSportPlayback(gmid) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  if (!id) return null;
  const cached = sportPlaybackCache.get(id);
  if (cached && cached.expires > Date.now() && (cached.playlist || cached.artc)) return cached;
  if (cached && cached.holdUntil > Date.now()) return (cached.playlist || cached.artc) ? cached : null;
  if (sportArtcInflight.has(id)) return sportArtcInflight.get(id);
  const job = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const upstream = await fetch(
        `https://stream-s-43.uhdmovies.online/sports-stream?id=${encodeURIComponent(id)}`,
        {
          method: 'GET',
          headers: {
            Accept: 'text/html',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Referer: 'https://allpanelex.site/',
            Origin: 'https://allpanelex.site',
          },
          signal: controller.signal,
        }
      );
      const html = await upstream.text();
      const prev = sportPlaybackCache.get(id);
      if (upstream.status === 429 || /Too Many Requests/i.test(html)) {
        if (prev) prev.holdUntil = Date.now() + 120000;
        else sportPlaybackCache.set(id, { holdUntil: Date.now() + 30000 });
        console.warn('[sporttv] stream host rate limited, backing off');
        return prev && (prev.playlist || prev.artc) ? prev : null;
      }
      if (!upstream.ok || /DOMAIN NOT WHITELISTED/i.test(html)) {
        return prev && (prev.playlist || prev.artc) ? prev : null;
      }
      const streamId = String((html.match(/streamId\s*:\s*['"]([^'"]+)['"]/) || [])[1] || '').replace(/[^\w.-]/g, '');
      const base = String((html.match(/httpBaseURL\s*:\s*['"]([^'"]+)['"]/) || [])[1] || '').replace(/\/+$/, '');
      if (/^https:\/\//i.test(base) && streamId) {
        return rememberPlayback(id, {
          kind: 'hls',
          streamId,
          playlist: `${base}/streams/${streamId}_adaptive.m3u8`,
          segmentOrigin: new URL(base).origin,
          expires: Date.now() + 180000,
          holdUntil: 0,
        });
      }
      const match = html.match(/value:\s*['"](artc:\/\/[^'"]+)['"]/)
        || html.match(/(artc:\/\/stream-cdnx(?:-\d+)?\.uhdmovies\.online\/[^'"\s]+)/);
      if (match) {
        return rememberPlayback(id, {
          kind: 'artc',
          artc: match[1],
          expires: Date.now() + 90000,
          holdUntil: 0,
        });
      }
      return prev && (prev.playlist || prev.artc) ? prev : null;
    } catch (err) {
      console.warn('[sporttv] stream lookup failed:', err && err.message);
      const prev = sportPlaybackCache.get(id);
      return prev && (prev.playlist || prev.artc) ? prev : null;
    } finally {
      clearTimeout(timer);
      sportArtcInflight.delete(id);
    }
  })();
  sportArtcInflight.set(id, job);
  return job;
}

async function serveHlsPlaylist(res, gmid) {
  const cached = hlsPlaylistCache.get(gmid);
  if (cached && cached.expires > Date.now()) {
    res.writeHead(200, {
      'Content-Type': 'application/vnd.apple.mpegurl',
      'Cache-Control': 'no-store',
    });
    res.end(cached.body);
    return;
  }
  const playback = await fetchSportPlayback(gmid);
  if (!playback || playback.kind !== 'hls' || !playback.playlist) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Stream unavailable');
    return;
  }
  const upstream = await fetch(playback.playlist, {
    headers: {
      Accept: 'application/vnd.apple.mpegurl',
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://stream-s-43.uhdmovies.online/',
    },
  });
  const text = await upstream.text();
  if (!upstream.ok || text.indexOf('#EXTM3U') !== 0) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Playlist unavailable');
    return;
  }
  const body = text.split('\n').map((line) => (line.charAt(0) === '/' ? `/hls-seg${line}` : line)).join('\n');
  hlsPlaylistCache.set(gmid, { body, expires: Date.now() + 300 });
  res.writeHead(200, {
    'Content-Type': 'application/vnd.apple.mpegurl',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.end(body);
}

async function serveHlsSegment(res, rel) {
  const hit = hlsSegCache.get(rel);
  if (hit && hit.expires > Date.now()) {
    res.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Content-Length': hit.buf.length,
      'Cache-Control': 'public, max-age=30',
      'X-Accel-Buffering': 'no',
    });
    res.end(hit.buf);
    return;
  }
  const upstream = await fetch(`${HLS_SEGMENT_ORIGIN}/${rel}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://stream-s-43.uhdmovies.online/' },
  });
  if (!upstream.ok || !upstream.body) {
    res.writeHead(upstream.status || 502, { 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'public, max-age=30',
    'X-Accel-Buffering': 'no',
  });
  const reader = upstream.body.getReader();
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      if (!res.writableEnded) res.write(value);
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
  const buf = Buffer.concat(chunks);
  if (buf.length) hlsSegCache.set(rel, { buf, expires: Date.now() + 30000 });
  if (hlsSegCache.size > 40) {
    const oldest = hlsSegCache.keys().next().value;
    if (oldest) hlsSegCache.delete(oldest);
  }
}

async function handleHlsPlaybackRequest(req, res, pathname) {
  const live = String(pathname || '').match(HLS_LIVE_PATH);
  const seg = String(pathname || '').match(HLS_SEG_PATH);
  if (!live && !seg) return false;
  try {
    if (live) await serveHlsPlaylist(res, live[1]);
    else await serveHlsSegment(res, seg[1]);
  } catch (err) {
    console.warn('[sporttv] hls proxy failed:', err && err.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Stream unavailable');
    }
  }
  return true;
}

/**
 * Local Live TV player. The stream host now publishes HLS. Segments are
 * proxied through this site because the CDN does not send CORS headers and
 * phbjl.com is not on its page whitelist.
 */
function buildLocalSportTvPlayerPage(streamUrl, gmid, artcSource) {
  const id = String(gmid || '').replace(/[^\d]/g, '');
  const scoreUrl = `/sporttv-score/${encodeURIComponent(id)}`;
  const artc = String(artcSource || '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live TV ${id}</title>
  <script src="/public/js/hls.min.js"></script>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:100%;height:100%;background:#000;overflow:hidden}
    video{width:100%;height:100%;background:#000;object-fit:contain}
    #player,.prism-player{position:absolute !important;inset:0 !important;width:100% !important;height:100% !important;background:#000}
    html,body{height:100% !important}
    .prism-controlbar{display:block !important;visibility:visible !important;opacity:1 !important;position:absolute !important;left:0;right:0;bottom:0;z-index:40}
    .prism-volume,.prism-volume .volume-icon{display:inline-block !important;visibility:visible !important;opacity:1 !important;min-width:28px;min-height:28px}
    .prism-unmute-btn{position:absolute !important;left:50% !important;right:auto !important;top:auto !important;bottom:52px !important;transform:translateX(-50%);z-index:45;width:auto !important;height:auto !important}
    #fb{display:none;position:absolute;inset:0;flex-direction:column;background:#071018;z-index:20}
    #fb.on{display:flex}
    #fb .bar{padding:10px 12px;background:#0b1c16;border-bottom:1px solid #1e3a2f;font:12px/1.4 system-ui,sans-serif;color:#9ad7b8}
    #fb iframe{flex:1;border:0;width:100%}
    #volume{position:absolute;right:8px;bottom:48px;z-index:80;display:flex;align-items:center;gap:6px}
    .prism-volume,.prism-fullscreen-btn,#volume{display:none !important}
    #volume button{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border:0;border-radius:18px;background:rgba(0,0,0,.72);color:#fff;font:18px/1 system-ui,sans-serif;cursor:pointer;padding:0}
    #vol-level{min-width:34px;color:#fff;font:12px/1 system-ui,sans-serif;text-align:center;text-shadow:0 1px 2px #000}
  </style>
</head>
<body>
  <div id="player"></div>
  <video id="v" playsinline autoplay muted></video>
  <div id="volume">
    <button id="vol-down" type="button" aria-label="Volume down" hidden>&#8722;</button>
    <button id="unmute" type="button" aria-label="Unmute">&#128263;</button>
    <button id="vol-up" type="button" aria-label="Volume up" hidden>+</button>
    <span id="vol-level" hidden>0%</span>
  </div>
  <div id="fb"><div class="bar">Live video unavailable — showing scoreboard</div><iframe src="${scoreUrl}" allow="autoplay; fullscreen"></iframe></div>
  <script>
  (function () {
    var MATCH_ID = '${id}';
    var SEEDED_ARTC = ${JSON.stringify(artc)};
    var video = document.getElementById('v');
    var unmute = document.getElementById('unmute');
    var hls = null;
    var fails = 0;

    function videoPlaying() {
      var nodes = document.querySelectorAll('video');
      var i;
      for (i = 0; i < nodes.length; i++) {
        if (nodes[i].videoWidth > 0 && !nodes[i].paused) return true;
      }
      return false;
    }

    function showFallback() {
      if (videoPlaying()) return;
      var fb = document.getElementById('fb');
      if (video) video.style.display = 'none';
      var volumeBox = document.getElementById('volume');
      if (volumeBox) volumeBox.style.display = 'none';
      if (fb) fb.className = 'on';
    }

    setInterval(function () {
      if (!videoPlaying()) return;
      var fb = document.getElementById('fb');
      if (fb) fb.className = '';
    }, 1000);

    var player = null;

    function eachVideo(fn) {
      var nodes = document.querySelectorAll('video');
      for (var i = 0; i < nodes.length; i++) fn(nodes[i]);
    }

    function activeVideo() {
      var nodes = document.querySelectorAll('video');
      var i;
      for (i = 0; i < nodes.length; i++) {
        if (nodes[i].videoWidth > 0) return nodes[i];
      }
      return nodes[0] || null;
    }

    var level = 1;
    var saved = 1;
    var volumeUpDown = false;
    var volDown = document.getElementById('vol-down');
    var volUp = document.getElementById('vol-up');
    var volLabel = document.getElementById('vol-level');
    if (!volumeUpDown) {
      if (volDown) volDown.hidden = true;
      if (volUp) volUp.hidden = true;
      if (volLabel) volLabel.hidden = true;
    }

    function soundOn() {
      var node = activeVideo();
      return !!(node && !node.muted && node.volume > 0);
    }

    function shownLevel() {
      var node = activeVideo();
      if (!node || node.muted) return 0;
      return node.volume;
    }

    function paintSound() {
      var value = shownLevel();
      level = value;
      unmute.innerHTML = value > 0 ? '&#128266;' : '&#128263;';
      unmute.setAttribute('aria-label', value > 0 ? 'Mute' : 'Unmute');
      if (volLabel) volLabel.textContent = Math.round(value * 100) + '%';
    }

    function applyLevel(next) {
      var value = Math.max(0, Math.min(1, Math.round(next * 10) / 10));
      level = value;
      if (value > 0) saved = value;
      eachVideo(function (node) {
        node.volume = value;
        node.muted = value === 0;
        if (value > 0) {
          var play = node.play();
          if (play && play.catch) play.catch(function () {});
        }
      });
      try {
        if (player && value === 0 && player.mute) player.mute();
        if (player && value > 0 && player.unMute) player.unMute();
        if (player && player.setVolume) player.setVolume(value);
      } catch (err) {}
      paintSound();
    }

    function stopClick(ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }

    volDown.addEventListener('click', function (ev) {
      stopClick(ev);
      if (!volumeUpDown) return;
      applyLevel(shownLevel() - 0.2);
    });
    volUp.addEventListener('click', function (ev) {
      stopClick(ev);
      if (!volumeUpDown) return;
      applyLevel(shownLevel() + 0.2);
    });
    unmute.addEventListener('click', function (ev) {
      stopClick(ev);
      if (soundOn()) applyLevel(0);
      else applyLevel(saved || 0.6);
    });
    paintSound();
    setInterval(paintSound, 700);

    function playHls() {
      var box = document.getElementById('player');
      if (box) box.style.display = 'none';
      if (video) video.style.display = 'block';
      var src = '/hls-live/' + encodeURIComponent(MATCH_ID) + '.m3u8';
      if (video.canPlayType('application/vnd.apple.mpegurl') && !window.Hls) {
        video.src = src;
        video.play();
        return;
      }
      if (!window.Hls || !window.Hls.isSupported()) {
        showFallback();
        return;
      }
      if (hls) { try { hls.destroy(); } catch (e) {} }
      hls = new window.Hls({
        liveDurationInfinity: true,
        lowLatencyMode: false,
        liveSyncDurationCount: 1,
        liveMaxLatencyDurationCount: 2,
        maxLiveSyncPlaybackRate: 1.25,
        maxBufferLength: 4,
        maxMaxBufferLength: 6,
        backBufferLength: 0,
        startFragPrefetch: true,
        manifestLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 4,
        fragLoadingMaxRetry: 6
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      function jumpToLive() {
        var edge = hls && hls.liveSyncPosition;
        if (!edge || !isFinite(edge) || !video) return;
        if (video.currentTime + 4 < edge) video.currentTime = edge;
      }
      hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
        fails = 0;
        var p = video.play();
        if (p && p.then) p.then(function () { paintSound(); jumpToLive(); }).catch(paintSound);
        else jumpToLive();
      });
      if (!window.__liveEdgeTimer) {
        window.__liveEdgeTimer = setInterval(jumpToLive, 2000);
      }
      hls.on(window.Hls.Events.ERROR, function (ev, data) {
        if (!data || !data.fatal) return;
        fails += 1;
        if (fails > 6) { showFallback(); return; }
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else setTimeout(playHls, 3000);
      });
    }

    var streamFails = 0;
    function noteStreamStatus(url, status) {
      var u = String(url || '');
      if (u.indexOf('/rts-proxy/') === -1 && u.indexOf('stream-cdnx') === -1) return;
      if (status >= 400) {
        streamFails += 1;
        if (streamFails >= 2) showFallback();
      }
    }
    if (window.fetch) {
      var origFetch = window.fetch;
      window.fetch = function (input) {
        var url = (typeof input === 'string') ? input : (input && input.url);
        return origFetch.apply(this, arguments).then(function (resp) {
          try { if (resp) noteStreamStatus(url, resp.status); } catch (e) {}
          return resp;
        });
      };
    }
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__tvUrl = url;
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try { noteStreamStatus(this.__tvUrl, this.status); } catch (e) {}
      });
      return origSend.apply(this, arguments);
    };

    function playArtc(source) {
      var s = document.createElement('script');
      s.src = 'https://stream-s-43.uhdmovies.online/player/aliplayer-min.js';
      s.onload = function () {
        try {
          if (video) video.style.display = 'none';
          player = new Aliplayer({
            id: 'player',
            source: source,
            isLive: true,
            rtsFallback: false,
            autoplay: true,
            muted: true,
            controlBarVisibility: 'always',
            skinLayout: [
              { name: 'bigPlayButton', align: 'blabs', x: 30, y: 80 },
              { name: 'errorDisplay', align: 'tlabs', x: 0, y: 0 },
              { name: 'infoDisplay' },
              { name: 'controlBar', align: 'blabs', x: 0, y: 0, children: [
                { name: 'liveDisplay', align: 'tlabs', x: 15, y: 6 },
                { name: 'fullScreenButton', align: 'tr', x: 10, y: 10 },
                { name: 'volume', align: 'tr', x: 5, y: 10 }
              ] }
            ],
            license: { domain: 'play.xfeed247.live', key: 'MPtPIFYkvVe0Dcu06632ad3d75adb4ec7937ff7794805135a' }
          });
        } catch (e) { showFallback(); }
      };
      s.onerror = showFallback;
      document.body.appendChild(s);
    }

    fetch('/sporttv-artc/' + encodeURIComponent(MATCH_ID), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.kind === 'hls') { playHls(); return; }
        if (data && data.kind === 'artc' && data.source_url) { playArtc(data.source_url); return; }
        if (SEEDED_ARTC) { playArtc(SEEDED_ARTC); return; }
        showFallback();
      })
      .catch(function () { showFallback(); });
  })();
  </script>
</body>
</html>`;
}

function buildSportTvEmbedPage(streamUrl, gmid) {
  // Last-resort: try CDN iframe (needs allowlisted Referer — often blocked for phbjl).
  // Prefer serveProxiedSportStreamPage when available.
  const safeUrl = String(streamUrl || '').replace(/"/g, '&quot;');
  const id = String(gmid || '').replace(/[^\d]/g, '');
  const scoreUrl = `/sporttv-score/${encodeURIComponent(id)}`;
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live TV ${id}</title>
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}
    iframe{border:0;width:100%;height:100%;display:block;background:#000}
  </style>
</head>
<body>
  <iframe src="${safeUrl}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="origin"></iframe>
  <script>
  (function(){
    setTimeout(function(){
      try {
        var f=document.querySelector('iframe');
        if(!f) return;
        // If CDN blocked the embed, swap to scoreboard.
        f.onerror=function(){ f.src=${JSON.stringify(scoreUrl)}; };
      } catch(e) {}
    }, 0);
  })();
  </script>
</body>
</html>`;
}

function shapeCasinoLive(json, shape) {
  if (!json || typeof json !== 'object') return null;
  if (json.message && json.stack && json.data == null) return null;
  const inner = json.data !== undefined ? json.data : json;

  if (shape === 'live') {
    const live = unwrapCasinoPayload(json);
    if (!live || typeof live !== 'object') return null;
    return { status: 200, success: true, msg: 'success', data: live };
  }
  if (shape === 'book') {
    const book = unwrapCasinoPayload(json) || {};
    return { status: 200, success: true, msg: 'success', data: { bet: book.bet || [], fancy: book.fancy || book.fan || [], ...book } };
  }
  if (shape === 'results') {
    const results = unwrapCasinoPayload(json) || {};
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: {
        res: Array.isArray(results.res) ? results.res : [],
        res1: results.res1 || results.g || null,
        g: results.g || results.res1 || null,
      },
    };
  }
  if (shape === 'popup') {
    const inner = unwrapCasinoPayload(json) || {};
    const t1 = inner.t1 && typeof inner.t1 === 'object' ? inner.t1 : inner;
    const t2 = Array.isArray(inner.t2) ? inner.t2 : [];
    if (!t1 || typeof t1 !== 'object' || Array.isArray(t1)) {
      return {
        status: 200,
        success: true,
        msg: 'success',
        data: { t1: {}, t2 },
      };
    }
    return {
      status: 200,
      success: true,
      msg: 'success',
      data: { t1, t2 },
    };
  }
  if (shape === 't1') {
    const t1 = normalizeCasinoGames(inner?.t1 || (Array.isArray(inner) ? inner : []));
    if (!t1.length) return null;
    return { status: 200, success: true, msg: 'success', data: { t1 } };
  }
  if (shape === 'list') {
    const list = normalizeCasinoGames(inner?.t1 || (Array.isArray(inner) ? inner : []));
    if (!list.length) return null;
    return { status: 200, success: true, msg: 'success', data: list };
  }
  if (shape === 'sports') {
    if (inner == null) return null;
    // Reject remote rate-limit / auth error shells so mock/cache fallbacks can run.
    if (
      inner &&
      typeof inner === 'object' &&
      !Array.isArray(inner) &&
      (Number(inner.status) === 401 ||
        Number(inner.status) === 403 ||
        /exceed|unauth|please login|token/i.test(String(inner.msg || '')))
    ) {
      return null;
    }
    return { status: 200, success: true, msg: 'success', data: inner };
  }
  if (shape === 'gamedetail') {
    const list = unwrapGameDetailList(inner).map(normalizeSportDetail).filter(Boolean);
    if (!list.length) return null;
    return { status: 200, success: true, msg: 'success', data: list };
  }
  if (shape === 'gamedata') {
    const list = unwrapGameDataList(inner).filter((row) => {
      if (!row || typeof row !== 'object') return false;
      if (Array.isArray(row.section) && row.section.length) return true;
      // Keep market shells that still have a name/type even if runners arrive on next poll.
      return !!(row.mname || row.gtype || row.mid);
    });
    if (!list.length) return null;
    return { status: 200, success: true, msg: 'success', data: list };
  }
  if (json.status != null) return json;
  return { status: 200, success: true, msg: 'success', data: inner };
}

function unwrapRulesHtml(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  if (Array.isArray(payload)) {
    const first = payload.find((row) => row && (row.rules || typeof row === 'string'));
    if (!first) return '';
    return typeof first === 'string' ? first : String(first.rules || '');
  }
  if (typeof payload === 'object') {
    if (typeof payload.rules === 'string') return payload.rules;
    if (typeof payload.data === 'string') return payload.data;
    if (Array.isArray(payload.data)) return unwrapRulesHtml(payload.data);
    if (payload.data && typeof payload.data === 'object') return unwrapRulesHtml(payload.data);
  }
  return '';
}

function parseRulesTableFromHtml(html) {
  const text = String(html || '');
  if (!text) return [];
  const tables = [];
  // Prefer explicit rules tables with header + nat/resval style rows.
  const tableRe = /<table[\s\S]*?<\/table>/gi;
  let match;
  while ((match = tableRe.exec(text))) {
    const tableHtml = match[0];
    const hedMatch = tableHtml.match(/<th[^>]*>([\s\S]*?)<\/th>/i);
    const hed = hedMatch
      ? String(hedMatch[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      : '';
    const child = [];
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let row;
    let skipHeader = true;
    while ((row = rowRe.exec(tableHtml))) {
      const cells = [];
      const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cell;
      while ((cell = cellRe.exec(row[1]))) {
        cells.push(String(cell[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
      }
      if (skipHeader && cells.length) {
        skipHeader = false;
        continue;
      }
      if (cells.length >= 2 && cells[0]) {
        child.push({ nat: cells[0], resval: cells[1] });
      }
    }
    if (hed && child.length) tables.push({ hed, child });
  }
  return tables;
}

const PAIR_PLUS_RULES = [
    {
      hed: 'Pair Plus',
      child: [
        { nat: 'Pair', resval: '1 TO 1' },
        { nat: 'Flush', resval: '1 TO 4' },
        { nat: 'Straight', resval: '1 TO 6' },
        { nat: 'Trio', resval: '1 TO 30' },
        { nat: 'Straight Flush', resval: '1 TO 40' },
      ],
    }
  ];

  // Play-rules tables that the reference casino page actually returns.
  // Every other game type has no play-rules table there.
  const CASINO_PLAY_RULES = {
    teen20: PAIR_PLUS_RULES,
    teen8: PAIR_PLUS_RULES,
    teen20b: PAIR_PLUS_RULES,
    vteen20: PAIR_PLUS_RULES,
    teensin: [
      {
        hed: 'Color Plus Rules',
        child: [
          { nat: 'Straight', resval: '1 TO 2' },
          { nat: 'Flush', resval: '1 TO 5' },
          { nat: 'Trio', resval: '1 TO 20' },
          { nat: 'Straight Flush', resval: '1 TO 30' },
        ],
      },
    ],
    patti2: [
      {
        hed: 'Color Plus Rules',
        child: [
          { nat: 'Three card Sequence', resval: '1 TO 3' },
          { nat: 'Four card color', resval: '1 TO 9' },
          { nat: 'Four card Sequence', resval: '1 TO 9' },
          { nat: 'Three of a kind', resval: '1 TO 12' },
          { nat: 'Three card pure Sequence', resval: '1 TO 15' },
          { nat: 'Four card pure Sequence', resval: '1 TO 150' },
          { nat: 'Four of a kind', resval: '1 TO 200' },
        ],
      },
    ],
    teenmuf: [
      {
        hed: 'Top 9',
        child: [
          { nat: 'Card 9', resval: '1 TO 3' },
          { nat: 'Card 8', resval: '1 TO 4' },
          { nat: 'Card 7', resval: '1 TO 5' },
          { nat: 'Card 6', resval: '1 TO 8' },
          { nat: 'Card 5', resval: '1 TO 30' },
        ],
      },
    ],
    poker: [
      {
        hed: 'Bonus 1 (2 Cards Bonus)',
        child: [
          { nat: 'Pair (2-10)', resval: '1 TO 3' },
          { nat: 'A/Q or A/J Off Suited', resval: '1 TO 5' },
          { nat: 'Pair (JQK)', resval: '1 TO 10' },
          { nat: 'A/K Off Suited', resval: '1 TO 15' },
          { nat: 'A/Q or A/J Suited', resval: '1 TO 20' },
          { nat: 'A/K Suited', resval: '1 TO 25' },
          { nat: 'A/A', resval: '1 TO 30' },
        ],
      },
      {
        hed: 'Bonus 2 (7 Cards Bonus)',
        child: [
          { nat: 'Three of a Kind', resval: '1 TO 3' },
          { nat: 'Straight', resval: '1 TO 4' },
          { nat: 'Flush', resval: '1 TO 6' },
          { nat: 'Full House', resval: '1 TO 8' },
          { nat: 'Four of a Kind', resval: '1 TO 30' },
          { nat: 'Straight Flush', resval: '1 TO 50' },
          { nat: 'Royal Flush', resval: '1 TO 100' },
        ],
      },
    ],
  };

async function resolveCasinoRules(body = {}, shape = 'rulesHtml') {
  const gameType = String(body.gtype || body.gType || body.type || '').trim();
  if (!gameType) {
    return { status: 400, success: false, msg: 'gtype is required', data: [] };
  }
  const remoteBody = {
    gtype: gameType,
    gType: gameType,
    type: gameType,
  };
  if (shape === 'rulesTable') {
    const table = CASINO_PLAY_RULES[gameType.toLowerCase()] || null;
    return { status: 200, success: true, msg: 'success', data: table };
  }
  let html = '';
  try {
    const json = await proxyCasinoFront('/front/casinorules', remoteBody, '', 5000);
    html = unwrapRulesHtml(json);
  } catch (err) {
    console.error('[casinorules]', err.message);
  }
  if (!html) {
    return { status: 200, success: true, msg: 'success', data: [] };
  }
  return { status: 200, success: true, msg: 'success', data: [{ rules: html }] };
}

const WORLI3_SECTIONS = [
  { sid: 1, sr: 1 },
  { sid: 2, sr: 2 },
  { sid: 3, sr: 3 },
  { sid: 4, sr: 4 },
  { sid: 5, sr: 5 },
  { sid: 6, sr: 7 },
  { sid: 7, sr: 8 },
  { sid: 8, sr: 9 },
  { sid: 9, sr: 6 },
  { sid: 10, sr: 10 },
  { sid: 11, sr: 11 },
  { sid: 12, sr: 12 },
  { sid: 13, sr: 13 },
  { sid: 14, sr: 14 },
];

function buildWorli3Board(row) {
  return {
    mid: Number(row.mid) || row.mid,
    mtime: row.mtime || '',
    mname: row.mname || '',
    mtype: row.mtype || '',
    card: row.card || '1,1,1',
    remark: row.remark || '',
    grp: Number(row.grp) || 7,
    sub: WORLI3_SECTIONS.map((sec) => ({
      sid: sec.sid,
      sr: sec.sr,
      gval: 0,
      gstatus: 'OPEN',
      min: 10,
      max: 20000,
      subtype: 'worli3',
      etype: 'fancy',
    })),
  };
}

const casinoRoundMemory = new Map();

function parseCasinoCard(token) {
  const raw = String(token || '').trim().toUpperCase();
  if (!raw || raw === '1') return null;
  let suit = '';
  let rank = raw;
  if (/(HH|DD|CC|SS)$/.test(raw)) {
    suit = raw.slice(-2, -1);
    rank = raw.slice(0, -2);
  } else if (/[HDCS]$/.test(raw) && raw.length > 1) {
    suit = raw.slice(-1);
    rank = raw.slice(0, -1);
  }
  const faces = { A: 14, K: 13, Q: 12, J: 11, T: 10 };
  const value = faces[rank] || Number(rank);
  if (!value || value < 1 || value > 14) return null;
  return { value, suit };
}

function teenHandRank(cards) {
  if (!cards || cards.length !== 3 || cards.some((card) => !card)) return null;
  const values = cards.map((card) => card.value).sort((a, b) => b - a);
  const flush = cards[0].suit && cards.every((card) => card.suit === cards[0].suit);
  const counts = {};
  values.forEach((value) => { counts[value] = (counts[value] || 0) + 1; });
  const unique = Object.keys(counts).map(Number);
  const aceLow = values[0] === 14 && values[1] === 3 && values[2] === 2;
  const straight = aceLow || (values[0] - values[1] === 1 && values[1] - values[2] === 1);
  if (unique.length === 1) return [6, values[0]];
  if (straight && flush) return [5, aceLow ? 3 : values[0]];
  if (straight) return [4, aceLow ? 3 : values[0]];
  if (flush) return [3, values[0], values[1], values[2]];
  if (unique.length === 2) {
    const pairValue = unique.find((value) => counts[value] === 2);
    const kicker = unique.find((value) => counts[value] === 1);
    return [2, pairValue, kicker];
  }
  return [1, values[0], values[1], values[2]];
}

function compareHands(left, right) {
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function localMainWinner(gameType, cardText) {
  const type = String(gameType || '');
  const cards = String(cardText || '').split(',').map(parseCasinoCard);
  if (/^lucky/i.test(type)) {
    const rank = cards[0] ? (cards[0].value === 14 ? 1 : cards[0].value) : 0;
    if (rank >= 1 && rank <= 6) return '1';
    if (rank >= 8 && rank <= 13) return '2';
    return '';
  }
  if (/^dt/i.test(type)) {
    const dragon = cards[0] && cards[0].value;
    const tiger = cards[1] && cards[1].value;
    if (!dragon || !tiger) return '';
    if (dragon > tiger) return '1';
    if (tiger > dragon) return '2';
    return '3';
  }
  if (/^teen/i.test(type)) {
    if (cards.length < 6 || cards.slice(0, 6).some((card) => !card)) return '';
    const playerA = teenHandRank(cards.slice(0, 3));
    const playerB = teenHandRank(cards.slice(3, 6));
    if (!playerA || !playerB) return '';
    const cmp = compareHands(playerA, playerB);
    if (cmp > 0) return '1';
    if (cmp < 0) return '2';
  }
  return '';
}

function roundLooksClosed(live) {
  const left = Number(live && live.lt);
  const subs = Array.isArray(live && live.sub) ? live.sub : [];
  const suspended = subs.length > 0 && subs.every((row) => String(row && row.gstatus || '').toUpperCase() !== 'OPEN');
  return left === 0 || suspended;
}

function cardIsDealt(cardText) {
  return String(cardText || '').split(',').some((token) => parseCasinoCard(token));
}

async function fetchCasinoResults(gameType) {
  const json = await proxyCasinoFront('/front/casino/lastresults2', {
    gType: gameType,
    type: gameType,
  }, '', 4000);
  return shapeCasinoLive(json, 'results');
}

const casinoSettledRounds = new Set();
const casinoSettleFlight = new Set();

async function settleClosedCasinoRound(gameType, closed, allowLocal) {
  const closedId = String(closed && closed.mid || '');
  if (!closedId) return false;
  const fresh = await fetchCasinoResults(gameType);
  const rows = fresh && fresh.data && Array.isArray(fresh.data.res) ? fresh.data.res : [];
  const official = rows.find((row) => String(row && row.mid) === closedId);
  if (official && official.win != null && official.win !== '') {
    const { settleFromAnyPayload } = require('./settlement');
    await settleFromAnyPayload({ res: [official] }, { gameType });
    console.log('[casino settle]', gameType, closedId, 'api');
    return true;
  }
  return false;
  const win = localMainWinner(gameType, closed.card);
  if (!win) return false;
  const { settleFromAnyPayload } = require('./settlement');
  await settleFromAnyPayload({ res: [{ mid: closed.mid, win }] }, { gameType });
  console.log('[casino settle]', gameType, closedId, 'local');
  return true;
}

function startCasinoSettle(gameType, snapshot, allowLocal) {
  const id = String(snapshot && snapshot.mid || '');
  if (!id || casinoSettledRounds.has(id) || casinoSettleFlight.has(id)) return;
  casinoSettleFlight.add(id);
  settleClosedCasinoRound(gameType, snapshot, allowLocal).then((ok) => {
    casinoSettleFlight.delete(id);
    if (!ok) return;
    casinoSettledRounds.add(id);
    if (casinoSettledRounds.size > 500) {
      casinoSettledRounds.delete(casinoSettledRounds.values().next().value);
    }
  }).catch((err) => {
    casinoSettleFlight.delete(id);
    console.error('[casino settle]', err && err.message);
  });
}

function rememberCasinoRound(gameType, live) {
  const type = String(gameType || '').trim();
  const mid = String(live && live.mid || '').trim();
  if (!type || !mid) return;
  const prev = casinoRoundMemory.get(type);
  const card = String(live && live.card || '');
  const closed = roundLooksClosed(live) && cardIsDealt(card);
  const same = prev && prev.mid === mid;
  const closedAt = same && prev.closedAt ? prev.closedAt : (closed ? Date.now() : 0);
  casinoRoundMemory.set(type, { mid, card, closedAt });
  if (prev && prev.mid !== mid) {
    startCasinoSettle(type, prev, false);
  }
  if (closed) {
    startCasinoSettle(type, { mid, card }, false);
  }
}


async function proxyUserCasinoApi(cleanPath, parsedBody) {
  const mapping = mapUserCasinoPath(cleanPath);
  if (!mapping) return null;

  const body = { ...(parsedBody || {}) };
  if (mapping.shape === 'gamedata') {
    // Full remote markets first; highlight synthesis is only a fallback.
    return resolveSportGameData(body);
  }
  if (mapping.shape === 'gamedetail') {
    return resolveSportGameDetail(body);
  }
  if (mapping.shape === 'resultReport') {
    return loadCasinoResultReport(body);
  }
  if (mapping.shape === 'rulesHtml' || mapping.shape === 'rulesTable') {
    return resolveCasinoRules(body, mapping.shape);
  }
  const gameType = body.type || body.gType || body.gtype || (mapping.shape === 'popup' ? '' : (body.gmid || body.gid));
  if (gameType && mapping.shape !== 'popup' && mapping.shape !== 'results') {
    body.type = body.type || gameType;
    body.gType = body.gType || body.gtype || gameType;
    body.gmid = body.gmid || gameType;
  }
  if (mapping.shape === 'popup') {
    body.gtype = body.gtype || body.gType || body.type;
    body.dtype = body.dtype || body.dType || 'cs';
    if (body.gmid === undefined || body.gmid === null || body.gmid === '') body.gmid = 0;
  }

  const extraQuery = mapping.shape === 'live' && gameType
    ? `gType=${encodeURIComponent(String(gameType))}`
    : '';

  const cacheKey = `casino:${mapping.shape}:${mapping.path}:${String(gameType || '')}:${String(body.gmid || '')}:${String(body.mid || '')}:${String(body.etid || '')}`;
  const hotTtl =
    mapping.shape === 'live' ? 800
      : mapping.shape === 'results' ? 1000
        : mapping.shape === 't1' ? 45000
          : mapping.shape === 'sports' ? 5000
            : mapping.shape === 'gamedetail' ? 10000
              : 0;

  // Soft cache for high-frequency polls (data2 / lastresults / tablelist / highlights).
  if (hotTtl > 0) {
    const hit = getCached(cacheKey);
    if (hit != null) {
      // Background refresh when entry is older than half TTL.
      return hit;
    }
  }

  // Sports home: prefer the same front AES APIs as the reference site (race remotes).
  if (mapping.shape === 'sports') {
    const timeoutMs = GAME_REMOTE_TIMEOUT_MS;
    const winner = await firstResolved([
      proxyFrontHpApi('front_h_p/highlighthomePrivate', body, timeoutMs).then((json) => shapeCasinoLive(json, 'sports')),
      proxyCasinoFront('/front/highlighthomePrivate', body, '', timeoutMs).then((json) => shapeCasinoLive(json, 'sports')),
    ], timeoutMs);
    let sportsPayload = winner;
    const sportEtid = Number(body.etid);
    if ([1, 2, 8, 66].includes(sportEtid)) {
      sportsPayload = await mergeProviderSportHighlights(winner, sportEtid);
    }
    if (sportsPayload) {
      setCachedOdds('highlight', 'home', sportsPayload.data);
      // Prefetch match shells so /sport/game/... opens without waiting on gamedetail.
      try {
        allHighlightEvents(sportsPayload).forEach((row) => {
          const detail = normalizeSportDetail(row);
          if (detail && detail.gmid) setCachedOdds('gamedetail', String(detail.gmid), [detail]);
        });
      } catch (_) {}
      if (hotTtl > 0) setCached(cacheKey, sportsPayload, hotTtl);
      return sportsPayload;
    }
    const cached = getCachedOdds('highlight', 'home');
    if (cached != null) {
      const shaped = { status: 200, success: true, msg: 'success', data: cached };
      if (hotTtl > 0) setCached(cacheKey, shaped, hotTtl);
      return shaped;
    }
  }

  // Legacy sequential path kept for non-sports shapes only (gamedetail/gamedata handled above).
  if (mapping.shape === 'gamedetail') {
    return resolveSportGameDetail(body);
  }

  const json = await proxyCasinoFront(mapping.path, body, extraQuery, 3500);
  let shaped = shapeCasinoLive(json, mapping.shape);
  if (shaped && mapping.shape === 't1' && /tablelist|getcasinotablelist/i.test(mapping.path + String(cleanPath || ''))) {
    const tabId = body.gmid || body.gid || body.type;
    const rows = (shaped.data && shaped.data.t1) || [];
    shaped = {
      ...shaped,
      data: { ...(shaped.data || {}), t1: orderOwnCasinoTables(filterCasinoTablesByTab(rows, tabId)) },
    };
  }
  if (shaped && mapping.shape === 'results') {
    // Only settle from declared last-results — never from live odds/sports polls
    // (those were auto-debiting/crediting wallets while users sat idle).
    try {
      const { settleFromAnyPayload } = require('./settlement');
      settleFromAnyPayload(shaped.data, { gameType: String(gameType || '') }).catch((err) => {
        console.error('Game settlement failed:', err.message);
      });
    } catch (err) {
      console.error('Game settlement failed:', err.message);
    }
  }
  const requestedType = String(body.type || gameType || '');
  if (
    mapping.path.includes('casino/tabdata')
    && (!shaped || !Array.isArray(shaped.data) || !shaped.data.length)
    && requestedType
  ) {
    const listed = await proxyUserCasinoApi('api/front/casino/data2', { type: requestedType });
    if (listed && Array.isArray(listed.data) && listed.data.length) {
      shaped = { status: 200, success: true, msg: 'success', data: listed.data };
    }
  }
  const worliParts = requestedType.split('_');
  const worliMarket = worliParts.length === 2 && worliParts[0] === 'worli3' && /^[0-9]+$/.test(worliParts[1])
    ? worliParts
    : null;
  if (worliMarket && (!shaped || !shaped.data || shaped.data.mid == null)) {
    const listed = await proxyUserCasinoApi('api/front/casino/data2', { type: worliMarket[0] });
    const rows = listed && Array.isArray(listed.data) ? listed.data : [];
    const row = rows.find((item) => String(item && item.mid) === worliMarket[1]);
    if (row) {
      shaped = { status: 200, success: true, msg: 'success', data: buildWorli3Board(row) };
    }
  }
  if (mapping.shape === 'live' && shaped && shaped.data && !Array.isArray(shaped.data)) {
    rememberCasinoRound(requestedType || gameType, shaped.data);
  }
  if (shaped && hotTtl > 0) setCached(cacheKey, shaped, hotTtl);
  return shaped;
}

const GAME_PAGE_ROUTES = {
  casino: '/casino/teenpattit20',
  teen20: '/casino/teenpattit20',
  teen: '/casino/teenpattioneday',
  lucky7: '/casino/lucky7',
  dt20: '/casino/dragontigert20',
  dt6: '/casino/dragontigeroneday',
  andarbahar: '/casino/andarbahar',
  card32: '/casino/card32-A',
  baccarat: '/casino/baccarat',
  poker: '/casino/pokeroneday',
  war: '/casino/war',
  ballbyball: '/casino/ball_by_ball',
  superover: '/casino/superover',
  race17: '/casino/raceto17',
  lottery: '/casino/lottery',
  cricket: '/sport',
  soccer: '/sport',
  football: '/sport',
  tennis: '/sport',
};

function localPlayerLaunchUrl(cid) {
  const raw = String(cid || '').trim();
  if (!raw) return '';
  if (isSportMatchId(raw)) return localSportTvUrl(raw);
  const type = resolveCasinoStreamId(raw);
  return GAME_PAGE_ROUTES[raw.toLowerCase()]
    || GAME_PAGE_ROUTES[String(type).toLowerCase()]
    || `/newmediaplayer/${encodeURIComponent(type || raw)}/live`;
}


const CASINO_PROVIDER_CATALOG = path.join(__dirname, '..', 'data', 'casino-providers.json');
let casinoProviderIndex = null;

function loadCasinoProviderIndex() {
  if (casinoProviderIndex) return casinoProviderIndex;
  const raw = JSON.parse(fs.readFileSync(CASINO_PROVIDER_CATALOG, 'utf8'));
  const tabsByType = new Map();
  const gamesByTab = new Map();
  (Array.isArray(raw) ? raw : []).forEach((provider) => {
    const ctype = Number(provider.ctype);
    if (ctype === 4) return;
    const tabRows = [];
    (provider.tabs || []).forEach((tab) => {
      const id = Number(tab.id);
      const games = (tab.games || []).map((game, index) => ({
        cid: ctype,
        gid: Number(game.gid || id),
        gmid: String(game.gmid),
        gname: String(game.gname || ''),
        gtid: 0,
        imgpath: String(game.img || ''),
        isframe: Number(game.isframe || 0),
        srno: index + 1,
        tabno: Number(game.tabno || 1),
        tid: 0,
      }));
      tabRows.push({
        gmid: id,
        gname: tab.name,
        tabno: games.length ? games[0].tabno : 1,
        cname: provider.name,
        gameid: 0,
        ctype,
      });
      gamesByTab.set(id, games);
    });
    tabsByType.set(ctype, tabRows);
  });
  casinoProviderIndex = { tabsByType, gamesByTab };
  return casinoProviderIndex;
}

function casinoProviderTabList(type) {
  const ctype = Number(type);
  if (!ctype || ctype === 4) return null;
  const tabs = loadCasinoProviderIndex().tabsByType.get(ctype);
  return tabs || null;
}

function casinoProviderTableList(tabId) {
  const id = Number(tabId);
  if (!id) return null;
  const index = loadCasinoProviderIndex();
  if (!index.gamesByTab.has(id)) return null;
  return index.gamesByTab.get(id);
}

module.exports = {
  PLAYER_PATH,
  fetchCasinoStreamUrl,
  handleCasinoPlayerRequest,
  handleSportTvRequest,
  handleSportStreamUrlRequest,
  handleRtsCdnProxyRequest,
  proxyUserCasinoApi,
  proxyCasinoFront,
  fetchWorliSection,
  loadCasinoResultReport,
  localPlayerLaunchUrl,
  resolveSportTv,
  resolveSportGameData,
  resolveSportGameDetail,
  filterCasinoTablesByTab,
  loadCasinoTypeOptions,
  casinoProviderTabList,
  casinoProviderTableList,
};
