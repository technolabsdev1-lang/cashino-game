const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { generateSecret, totp, verifyToken } = require('./totp');

const DATA_FILE = path.join(__dirname, '..', 'data', 'secure-auth.json');
const OTP_TTL_MS = 5 * 60 * 1000;
const CONNECT_TTL_MS = 30 * 60 * 1000;
const ANDROID_PAIR_TTL_MS = 365 * 24 * 60 * 60 * 1000;

let state = {
  androidPairing: {}, // code -> { username, secret, expires }
  telePending: {}, // connectId -> { username, expires }
  teleOtps: {}, // username -> { code, expires }
};

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      state = {
        androidPairing: raw.androidPairing || {},
        telePending: raw.telePending || {},
        teleOtps: raw.teleOtps || {},
      };
    }
  } catch (_) {}
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('[secure-auth] save failed:', err.message);
  }
}

loadState();

function randomDigits(len = 8) {
  let out = '';
  while (out.length < len) {
    out += String(crypto.randomInt(0, 10));
  }
  return out.slice(0, len);
}

function randomConnectId() {
  return crypto.randomBytes(4).toString('hex');
}

function packTeleSecret({ chatId, connectId }) {
  return `json:${JSON.stringify({ chatId: String(chatId || ''), connectId: String(connectId || '') })}`;
}

function unpackSecret(raw) {
  const text = String(raw || '');
  if (text.startsWith('json:')) {
    try {
      return JSON.parse(text.slice(5));
    } catch (_) {
      return {};
    }
  }
  return { secret: text };
}

function purgeExpired() {
  const now = Date.now();
  let dirty = false;
  for (const [k, v] of Object.entries(state.androidPairing)) {
    if (!v || v.expires < now) {
      delete state.androidPairing[k];
      dirty = true;
    }
  }
  for (const [k, v] of Object.entries(state.telePending)) {
    if (!v || v.expires < now) {
      delete state.telePending[k];
      dirty = true;
    }
  }
  for (const [k, v] of Object.entries(state.teleOtps)) {
    if (!v || v.expires < now) {
      delete state.teleOtps[k];
      dirty = true;
    }
  }
  if (dirty) saveState();
}

function enableAndroid(username) {
  purgeExpired();
  const secret = generateSecret();
  const code = randomDigits(8);
  state.androidPairing[code] = {
    username: String(username),
    secret,
    expires: Date.now() + ANDROID_PAIR_TTL_MS,
  };
  saveState();
  return { secret, code };
}

function lookupAndroidPairing(code) {
  purgeExpired();
  const row = state.androidPairing[String(code || '').trim()];
  if (!row) return null;
  return row;
}

function androidOtpForCode(code) {
  const row = lookupAndroidPairing(code);
  if (!row) return null;
  return {
    username: row.username,
    code: totp(row.secret),
    period: 30,
    remaining: 30 - (Math.floor(Date.now() / 1000) % 30),
  };
}

function createTeleConnect(username) {
  purgeExpired();
  const connectId = randomConnectId();
  state.telePending[connectId] = {
    username: String(username),
    expires: Date.now() + CONNECT_TTL_MS,
  };
  saveState();
  return connectId;
}

function peekTelePending(connectId) {
  purgeExpired();
  return state.telePending[String(connectId || '').trim()] || null;
}

function consumeTelePending(connectId) {
  purgeExpired();
  const id = String(connectId || '').trim();
  const row = state.telePending[id];
  if (!row) return null;
  delete state.telePending[id];
  saveState();
  return row;
}

function issueTeleOtp(username) {
  purgeExpired();
  const code = randomDigits(6);
  state.teleOtps[String(username)] = {
    code,
    expires: Date.now() + OTP_TTL_MS,
  };
  saveState();
  return code;
}

function verifyTeleOtp(username, code) {
  purgeExpired();
  const row = state.teleOtps[String(username)];
  if (!row) return false;
  if (String(row.code) !== String(code || '').trim()) return false;
  delete state.teleOtps[String(username)];
  saveState();
  return true;
}

function getTeleConnectIdForUser(username) {
  purgeExpired();
  const name = String(username || '');
  for (const [id, row] of Object.entries(state.telePending)) {
    if (row && row.username === name) return id;
  }
  return '';
}

async function sendTelegramMessage(chatId, text) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token || !chatId) return { ok: false, reason: 'not_configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: String(text || ''),
        parse_mode: 'HTML',
      }),
    });
    const json = await res.json();
    return { ok: !!json.ok, reason: json.description || '' };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function telegramBotUsername() {
  return String(process.env.TELEGRAM_BOT_USERNAME || 'secure_auth_bot').replace(/^@/, '');
}

function telegramConfigured() {
  return Boolean(String(process.env.TELEGRAM_BOT_TOKEN || '').trim());
}

let pollTimer = null;
let pollOffset = 0;

async function handleTelegramUpdate(update, { onConnect }) {
  const msg = update && update.message;
  if (!msg || !msg.text) return;
  const chatId = msg.chat && msg.chat.id;
  const text = String(msg.text || '').trim();
  if (!chatId) return;

  if (/^\/start/i.test(text)) {
    await sendTelegramMessage(
      chatId,
      'Welcome to PHBJL Secure Auth.\nSend <code>/connect YOUR_CODE</code> to link your account.'
    );
    return;
  }

  const connectMatch = text.match(/^\/connect(?:@\w+)?\s+([a-zA-Z0-9]+)/i);
  if (connectMatch) {
    const connectId = connectMatch[1];
    const pending = consumeTelePending(connectId);
    if (!pending) {
      await sendTelegramMessage(chatId, 'Invalid or expired connection code. Generate a new one from the website.');
      return;
    }
    if (typeof onConnect === 'function') {
      await onConnect({ username: pending.username, chatId, connectId });
    }
    await sendTelegramMessage(
      chatId,
      `Linked to <b>${pending.username}</b>. You will receive login OTPs here.`
    );
  }
}

async function pollTelegramOnce(handlers) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return;
  try {
    const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=20&offset=${pollOffset}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!json.ok || !Array.isArray(json.result)) return;
    for (const update of json.result) {
      pollOffset = Math.max(pollOffset, Number(update.update_id || 0) + 1);
      await handleTelegramUpdate(update, handlers);
    }
  } catch (err) {
    console.error('[telegram-poll]', err.message);
  }
}

function startTelegramBot(handlers = {}) {
  if (pollTimer) return;
  if (!telegramConfigured()) {
    console.log('[secure-auth] Telegram bot token not set — web connect fallback only');
    return;
  }
  console.log(`[secure-auth] Telegram bot polling as @${telegramBotUsername()}`);
  const loop = async () => {
    await pollTelegramOnce(handlers);
    pollTimer = setTimeout(loop, 500);
  };
  loop();
}

function clearAndroidPairingForUser(username) {
  const name = String(username || '');
  let dirty = false;
  for (const [k, v] of Object.entries(state.androidPairing)) {
    if (v && v.username === name) {
      delete state.androidPairing[k];
      dirty = true;
    }
  }
  if (dirty) saveState();
}

module.exports = {
  enableAndroid,
  lookupAndroidPairing,
  androidOtpForCode,
  clearAndroidPairingForUser,
  createTeleConnect,
  peekTelePending,
  consumeTelePending,
  issueTeleOtp,
  verifyTeleOtp,
  getTeleConnectIdForUser,
  packTeleSecret,
  unpackSecret,
  sendTelegramMessage,
  telegramBotUsername,
  telegramConfigured,
  startTelegramBot,
  verifyToken,
  totp,
};
