const {
  REMOTE_GAME_API,
  REMOTE_ORIGIN,
  REMOTE_REFERER,
  REMOTE_ENCRYPT_KEY,
  CASINO_PLAYER_FALLBACK,
  ENC_KEY,
} = require('./config');

const ALWAYS_HIDDEN_HOSTS = ['allpanelex.site', 'allpanelex.com'];

function hostFromUrl(value) {
  try {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    return url.hostname.replace(/^www\./i, '').toLowerCase();
  } catch (_) {
    return '';
  }
}

function hiddenHosts() {
  const hosts = new Set(ALWAYS_HIDDEN_HOSTS);
  [REMOTE_GAME_API, REMOTE_ORIGIN, REMOTE_REFERER, CASINO_PLAYER_FALLBACK].forEach((value) => {
    const host = hostFromUrl(value);
    if (host) hosts.add(host);
  });
  return hosts;
}

function hiddenSecrets() {
  return [REMOTE_ENCRYPT_KEY, ENC_KEY, REMOTE_GAME_API, REMOTE_ORIGIN, REMOTE_REFERER, CASINO_PLAYER_FALLBACK]
    .map((value) => String(value || '').trim())
    .filter((value) => value.length > 8);
}

function isHiddenRemoteUrl(value) {
  const host = hostFromUrl(value);
  if (!host) return false;
  return hiddenHosts().has(host);
}

function stripRemoteApiLeak(text) {
  let out = String(text == null ? '' : text);
  hiddenSecrets().forEach((secret) => {
    if (out.includes(secret)) out = out.split(secret).join('');
  });
  hiddenHosts().forEach((host) => {
    const escaped = host.replace(/\./g, '\\.');
    out = out.replace(new RegExp(`https?:\\/\\/(?:www\\.)?${escaped}[^\\s"'\\\\<>]*`, 'gi'), '/');
    out = out.replace(new RegExp(`(?:www\\.)?${escaped}`, 'gi'), 'local');
  });
  return out;
}

function toLocalClientUrl(url, fallback = '/') {
  if (!url) return fallback;
  const raw = String(url);
  if (!/^https?:\/\//i.test(raw)) return raw;
  if (!isHiddenRemoteUrl(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (/mediaplayer/i.test(parsed.pathname)) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const game = parts[parts.length - 2] || parts[parts.length - 1] || 'live';
      return `/admin/pages/newmediaplayercasino/${encodeURIComponent(game)}/live`;
    }
  } catch (_) {}
  return fallback;
}

function scrubClientValue(value, depth = 0) {
  if (depth > 12 || value == null) return value;
  if (typeof value === 'string') {
    if (isHiddenRemoteUrl(value)) return toLocalClientUrl(value, '');
    return stripRemoteApiLeak(value);
  }
  if (Array.isArray(value)) return value.map((item) => scrubClientValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((key) => {
      out[key] = scrubClientValue(value[key], depth + 1);
    });
    return out;
  }
  return value;
}

module.exports = {
  hiddenHosts,
  isHiddenRemoteUrl,
  stripRemoteApiLeak,
  toLocalClientUrl,
  scrubClientValue,
};
