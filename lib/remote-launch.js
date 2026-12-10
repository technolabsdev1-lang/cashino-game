const {
  REMOTE_GAME_API,
  REMOTE_ORIGIN,
  REMOTE_REFERER,
  CASINO_LAUNCH_URL,
} = require('../config');
const { encryptRemotePayload, decryptRemotePayload } = require('./crypto');

function frontApiUrl(frontPath) {
  const api = String(REMOTE_GAME_API || '').replace(/\/$/, '');
  if (!api) return '';
  const base = api.replace(/\/admin$/i, '');
  const suffix = frontPath.startsWith('/') ? frontPath : `/${frontPath}`;
  return `${base}${suffix}`;
}

function isHttpUrl(value) {
  return typeof value === 'string' && /^(https?:)?\/\//i.test(value.trim());
}

function extractLaunchUrl(json) {
  if (!json || typeof json !== 'object') return null;
  if (Number(json.status) === 300) return null;
  const data = json.data;
  if (isHttpUrl(data) || (typeof data === 'string' && data.includes('[lang]'))) {
    return data;
  }
  if (data && typeof data === 'object') {
    if (isHttpUrl(data.url)) return data.url;
    if (isHttpUrl(data.data)) return data.data;
  }
  return null;
}

async function postRemote(url, body, reqHeaders = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || 2500);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'User-Agent': reqHeaders['user-agent'] || 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
        Origin: REMOTE_ORIGIN || undefined,
        Referer: REMOTE_REFERER || undefined,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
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
    return json;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRemoteCasinoLaunch(launchBody, reqHeaders = {}) {
  if (isHttpUrl(CASINO_LAUNCH_URL)) {
    return CASINO_LAUNCH_URL;
  }

  const url = frontApiUrl('/front/casino/launch');
  if (!url) return null;

  const payload = {
    cid: launchBody.cid || '',
    gid: launchBody.gid || 0,
    gmid: launchBody.gmid || '',
    tid: launchBody.tid || '',
    pid: launchBody.pid || 0,
    device: launchBody.device || 'web',
  };

  const attempts = [payload, { Payload: encryptRemotePayload(payload) }];
  // Race both encodings; don't wait 20s×2 on launch click.
  const results = await Promise.all(
    attempts.map((body) => postRemote(url, body, reqHeaders, 2500))
  );
  for (const json of results) {
    const launchUrl = extractLaunchUrl(json);
    if (launchUrl) return launchUrl;
  }
  return null;
}

module.exports = { fetchRemoteCasinoLaunch, frontApiUrl };
