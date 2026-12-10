const bcrypt = require('bcryptjs');
const path = require('path');
const { getPool } = require('./db');
const { loadSessionUser } = require('./security');
const {
  generateSecret,
  verifyToken,
  otpauthUrl,
  qrDataUrl,
} = require(path.join(__dirname, '..', '..', 'lib', 'totp'));
const secureAuth = require(path.join(__dirname, '..', '..', 'lib', 'secure-auth'));

function normalizeOtp(code) {
  const raw = String(code == null ? '' : code).trim();
  if (/^\d{1,6}$/.test(raw)) return raw.padStart(6, '0');
  return raw;
}

function fail(msg, status = 400) {
  const text = msg || 'Request failed';
  return { status, success: false, data: null, msg: text, message: text };
}

function ok(data, msg = 'Success', extra = {}) {
  return { status: 200, success: true, data, msg, message: msg, ...extra };
}

async function passwordMatches(plain, stored) {
  if (!stored) return false;
  const hash = String(stored);
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    return bcrypt.compare(String(plain || ''), hash);
  }
  return String(plain || '') === hash;
}

async function getTwoFactor(username) {
  const name = String(username || '').trim();
  if (!name) return { authId: 0, secret: '', verifytoken: '' };
  const pool = await getPool();
  const [rows] = await pool.execute(
    `SELECT twofactorauth, twofactorsecret, verifytoken FROM users WHERE username = ? LIMIT 1`,
    [name]
  );
  const row = rows[0];
  if (!row) return { authId: 0, secret: '', verifytoken: '' };
  return {
    authId: Number(row.twofactorauth || 0) || 0,
    secret: String(row.twofactorsecret || ''),
    verifytoken: String(row.verifytoken || ''),
  };
}

async function setTwoFactor(username, { authId, secret, verifytoken } = {}) {
  const name = String(username || '').trim();
  if (!name) return false;
  const pool = await getPool();
  const sets = [];
  const vals = [];
  if (authId != null) {
    sets.push('twofactorauth = ?');
    vals.push(Number(authId) || 0);
  }
  if (secret !== undefined) {
    sets.push('twofactorsecret = ?');
    vals.push(secret ? String(secret) : null);
  }
  if (verifytoken !== undefined) {
    sets.push('verifytoken = ?');
    vals.push(verifytoken ? String(verifytoken) : null);
  }
  if (!sets.length) return false;
  vals.push(name);
  await pool.execute(`UPDATE users SET ${sets.join(', ')} WHERE username = ?`, vals);
  return true;
}

async function verifyPassword(username, password) {
  const pool = await getPool();
  const [rows] = await pool.execute(
    `SELECT password FROM users WHERE username = ? LIMIT 1`,
    [String(username || '').trim()]
  );
  if (!rows[0]) return false;
  return passwordMatches(password, rows[0].password);
}

async function requireActor(req, payload) {
  return loadSessionUser(req, payload || {});
}

async function handleGetAuth(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const tf = await getTwoFactor(actor.username);
  return ok(Number(tf.authId || 0) || 0);
}

async function handleGoogleAuthOn(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const password = String(payload.password || '').trim();
  if (!password) return fail('Please enter your login password');
  if (!(await verifyPassword(actor.username, password))) return fail('Invalid password');
  const current = await getTwoFactor(actor.username);
  if (Number(current.authId) === 3) return fail('Google Auth is already enabled');
  const secret = generateSecret();
  await setTwoFactor(actor.username, { authId: 0, secret });
  const otpauth = otpauthUrl(secret, actor.username, 'AllPanel777 Admin');
  let barcode;
  try {
    barcode = await qrDataUrl(otpauth);
  } catch (err) {
    console.error('[admin googleauthon] QR', err.message);
    return fail('Unable to generate QR code');
  }
  return ok(
    { BarcodeImageUrl: barcode, SetupCode: secret },
    'Scan the QR code with Google Authenticator'
  );
}

async function handleGoogleAuthVerify(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const code = normalizeOtp(payload.code);
  const tf = await getTwoFactor(actor.username);
  if (!tf.secret) return fail('Please generate Google Auth setup first');
  if (Number(tf.authId) === 3) return fail('Google Auth is already enabled');
  if (!verifyToken(tf.secret, code)) return fail('Invalid security code', 403);
  await setTwoFactor(actor.username, { authId: 3, secret: tf.secret });
  return ok(3, 'Google Auth enabled successfully');
}

async function handleAuthOn(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const current = await getTwoFactor(actor.username);
  if (Number(current.authId) > 0) return fail('Secure auth is already enabled');
  const { secret, code } = secureAuth.enableAndroid(actor.username);
  await setTwoFactor(actor.username, { authId: 1, secret });
  return ok(code, 'Enter this code in the Secure Auth App, then use the app OTP at login');
}

async function handleAuthOnTele(req, payload, reqHttp) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const password = String(payload.password || '').trim();
  if (!password) return fail('Please enter your login password');
  if (!(await verifyPassword(actor.username, password))) return fail('Invalid password');
  const current = await getTwoFactor(actor.username);
  if (Number(current.authId) > 0) return fail('Secure auth is already enabled');
  const connectId = secureAuth.createTeleConnect(actor.username);
  const bot = secureAuth.telegramBotUsername();
  const hostHeader = String((reqHttp && reqHttp.headers && reqHttp.headers.host) || 'localhost:3001');
  const proto = String((reqHttp && reqHttp.headers && reqHttp.headers['x-forwarded-proto']) || 'http');
  const webLink = `${proto}://${hostHeader}/tg-connect?code=${connectId}`;
  return ok(
    connectId,
    secureAuth.telegramConfigured()
      ? `Send /connect ${connectId} to @${bot} (or open ${webLink})`
      : `Open ${webLink} to finish linking (local Telegram connect)`
  );
}

async function handleUserCheckTele(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const tf = await getTwoFactor(actor.username);
  if (Number(tf.authId) !== 2) return fail('Telegram auth is not enabled', 403);
  const info = secureAuth.unpackSecret(tf.secret);
  const otp = secureAuth.issueTeleOtp(actor.username);
  const chatId = String(info.chatId || '');
  const realTele = chatId && !chatId.startsWith('web:');
  let sent = false;
  if (realTele) {
    const result = await secureAuth.sendTelegramMessage(
      chatId,
      `Your disable/security code is <b>${otp}</b>`
    );
    sent = !!result.ok;
  }
  return {
    status: 200,
    success: true,
    cval: info.connectId || secureAuth.getTeleConnectIdForUser(actor.username) || '',
    data: info.connectId || '',
    msg: sent ? 'OTP sent to your Telegram' : `OTP: ${otp}`,
  };
}

async function handleGenOtpTele(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const tf = await getTwoFactor(actor.username);
  if (Number(tf.authId) !== 2) return fail('Telegram auth is not enabled');
  const info = secureAuth.unpackSecret(tf.secret);
  const otp = secureAuth.issueTeleOtp(actor.username);
  const chatId = String(info.chatId || '');
  const realTele = chatId && !chatId.startsWith('web:');
  let sent = false;
  if (realTele) {
    const result = await secureAuth.sendTelegramMessage(
      chatId,
      `Your login OTP is <b>${otp}</b>\nValid for 5 minutes.`
    );
    sent = !!result.ok;
  }
  const message = sent ? 'OTP sent to your Telegram' : `OTP sent. Code: ${otp}`;
  return ok(true, message, { message });
}

async function handleAuthOff(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const code = normalizeOtp(payload.code);
  const tf = await getTwoFactor(actor.username);
  const authId = Number(tf.authId || payload.authId || 0) || 0;
  if (!authId) return fail('Secure auth is not enabled');
  let matched = false;
  if (authId === 3 || authId === 1) {
    const secret = secureAuth.unpackSecret(tf.secret).secret || tf.secret;
    matched = verifyToken(secret, code);
  } else if (authId === 2) {
    matched = secureAuth.verifyTeleOtp(actor.username, code);
  } else if (code) {
    matched = true;
  }
  if (!matched) return fail('Invalid security code', 403);
  await setTwoFactor(actor.username, { authId: 0, secret: '', verifytoken: '' });
  secureAuth.clearAndroidPairingForUser(actor.username);
  return ok(0, 'Secure auth disabled successfully');
}

async function handleVerifyCode(req, payload) {
  const actor = await requireActor(req, payload);
  if (!actor) return fail('Please login', 401);
  const code = normalizeOtp(payload.code);
  const reqAuthId = Number(payload.authId || 0) || 0;
  const tf = await getTwoFactor(actor.username);
  const authId = Number(tf.authId || 0) || 0;
  if (!authId) return ok(true, 'Success', { message: 'Success' });
  if (reqAuthId && reqAuthId !== authId) return fail('Invalid auth method');
  let matched = false;
  if (authId === 3 || authId === 1) {
    const secret = secureAuth.unpackSecret(tf.secret).secret || tf.secret;
    matched = verifyToken(secret, code);
  } else if (authId === 2) {
    matched = secureAuth.verifyTeleOtp(actor.username, code);
  }
  if (!matched) return fail('Invalid security code', 403);
  return ok(true, 'Verification successful', { message: 'Verification successful' });
}

async function handleSecureAuthApi(barePath, req, payload) {
  switch (barePath) {
    case 'user/getauth':
      return handleGetAuth(req, payload);
    case 'user/googleauthon':
      return handleGoogleAuthOn(req, payload);
    case 'user/authongoogleverify':
      return handleGoogleAuthVerify(req, payload);
    case 'user/authon':
      return handleAuthOn(req, payload);
    case 'user/authontele':
      return handleAuthOnTele(req, payload, req);
    case 'user/userchecktele':
      return handleUserCheckTele(req, payload);
    case 'user/genotptele':
      return handleGenOtpTele(req, payload);
    case 'user/authoff':
      return handleAuthOff(req, payload);
    case 'user/verifycode':
      return handleVerifyCode(req, payload);
    default:
      return null;
  }
}

module.exports = {
  handleSecureAuthApi,
  normalizeOtp,
};
