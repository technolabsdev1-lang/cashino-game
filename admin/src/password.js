const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { getPool } = require('./db');
const { DATA_DIR } = require('./config');
const { sendJson } = require('./http');
const { sessions, persistSessions } = require('./auth');
const {
  clearSessionCookie,
  loadSessionUser,
  canManageTarget,
  isLoginRateLimited,
  recordLoginFailure,
  recordLoginSuccess,
} = require('./security');

const { logClientActivity } = require('./settings');
const { PASS_ACTION_PREFIX } = require('./history');

// Feeds the Password History report: the row belongs to the account whose
// password changed, and the action carries whoever performed the change.
async function logPasswordChange(req, targetUsername, actorUsername) {
  await logClientActivity(
    targetUsername,
    req,
    `${PASS_ACTION_PREFIX}${actorUsername}`.slice(0, 80)
  );
}

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

async function passwordMatches(plain, stored) {
  if (!stored) return false;
  const hash = String(stored);
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    return bcrypt.compare(String(plain || ''), hash);
  }
  return String(plain || '') === hash;
}

function readPasswords(payload = {}) {
  return {
    oldPassword: String(payload.password || payload.oldPassword || ''),
    newPassword: String(payload.newPassword || payload.newpassword || ''),
    confirmPassword: String(
      payload.newPasswordConfirm || payload.cpassword || payload.confirmPassword || ''
    ),
  };
}

function validateNewPassword(oldPassword, newPassword, confirmPassword) {
  if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
    return `New password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return 'New password is too long';
  }
  if (newPassword !== confirmPassword) {
    return 'New password and confirm password do not match';
  }
  if (oldPassword && newPassword === oldPassword) {
    return 'New password must be different from the current password';
  }
  return null;
}

function dropSessionsForUser(userId) {
  let removed = 0;
  for (const [token, session] of sessions.entries()) {
    if (session && String(session.userId) === String(userId)) {
      sessions.delete(token);
      removed += 1;
    }
  }
  if (removed) persistSessions();
  return removed;
}

async function savePassword(db, userId, newPassword, firstLogin) {
  const hash = await bcrypt.hash(newPassword, 10);
  await db.execute(
    `UPDATE users
     SET password = ?, firstLogin = ?, passwordChangedAt = NOW(), updatedAt = NOW()
     WHERE id = ?`,
    [hash, firstLogin ? 1 : 0, String(userId)]
  );
  dropSessionsForUser(userId);
}

// Forced change after the very first login: the account still has firstLogin = 1,
// so no session exists yet and the old password is the only proof of identity.
async function handleFirstLoginChangePassword(req, payload = {}, res = null) {
  const username = String(payload.uname || payload.username || '').trim();
  const { oldPassword, newPassword, confirmPassword } = readPasswords(payload);

  if (!username || !oldPassword) {
    return { status: 400, success: false, msg: 'Username and old password are required' };
  }
  if (isLoginRateLimited(req, username)) {
    return { status: 429, success: false, msg: 'Too many attempts. Try again in 15 minutes.' };
  }

  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, password, role, status, firstLogin FROM users WHERE username = ? LIMIT 1`,
    [username]
  );
  const user = rows[0];
  if (!user || !(await passwordMatches(oldPassword, user.password))) {
    recordLoginFailure(req, username);
    return { status: 401, success: false, msg: 'Old password is incorrect' };
  }

  const invalid = validateNewPassword(oldPassword, newPassword, confirmPassword);
  if (invalid) {
    return { status: 400, success: false, msg: invalid };
  }

  recordLoginSuccess(req, username);
  await savePassword(db, user.id, newPassword, 0);
  const tran = await transactionPasswordForSuccess(db, user.id);
  if (tran) rememberTxnPassword(tran, tran);
  await logPasswordChange(req, user.username, user.username);
  if (res) clearSessionCookie(res, req);

  return {
    status: 200,
    success: true,
    msg: 'Password updated. Please login with your new password.',
    data: {
      msg: 'Password updated. Please login with your new password.',
      tran,
    },
  };
}

function sixDigitCode() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
}

// The success page prints a new 6-digit transaction password and saves it
// on the account. Later transfers must use this code.
async function transactionPasswordForSuccess(db, userId) {
  const code = sixDigitCode();
  await db.execute('UPDATE users SET txPassword = ? WHERE id = ?', [code, String(userId)]);
  return code;
}

const TXN_TOKEN_FILE = path.join(DATA_DIR, 'txn-tokens.json');
const HEX32 = /^[a-f0-9]{32}$/i;

function readTxnStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(TXN_TOKEN_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function rememberTxnPassword(token, password) {
  const key = String(token || '').trim();
  const value = String(password || '').trim();
  if (!key || !value) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const store = readTxnStore();
    store[key] = value;
    fs.writeFileSync(TXN_TOKEN_FILE, JSON.stringify(store));
  } catch (err) {
    console.error('[txn-password] remember failed', err.message);
  }
}

function lookupTxnPassword(token) {
  const value = String(token || '').trim();
  if (!value) return '';
  const stored = readTxnStore()[value];
  if (stored) return String(stored);
  if (/^\d{6}$/.test(value)) return value;
  return '';
}

function handleTxnPasswordLookup(req, res, pathname) {
  const encoded = String(pathname || '').replace(/^\/local\/txn-password\/?/i, '');
  let token = encoded;
  try {
    token = decodeURIComponent(encoded);
  } catch (_) {}
  sendJson(res, 200, { password: lookupTxnPassword(token) });
}

// Change own password from inside the panel; the session is dropped so the
// panel has to log in again with the new password.
async function handleOwnChangePassword(req, payload = {}, res = null) {
  const actor = await loadSessionUser(req, payload);
  if (!actor) {
    return { status: 401, success: false, msg: 'Please login again' };
  }

  const { oldPassword, newPassword, confirmPassword } = readPasswords(payload);
  if (!oldPassword) {
    return { status: 400, success: false, msg: 'Old password is required' };
  }

  const db = await getPool();
  const [rows] = await db.execute(`SELECT id, password FROM users WHERE id = ? LIMIT 1`, [
    String(actor.id),
  ]);
  const user = rows[0];
  if (!user || !(await passwordMatches(oldPassword, user.password))) {
    return { status: 401, success: false, msg: 'Old password is incorrect' };
  }

  const invalid = validateNewPassword(oldPassword, newPassword, confirmPassword);
  if (invalid) {
    return { status: 400, success: false, msg: invalid };
  }

  await savePassword(db, user.id, newPassword, 0);
  await logPasswordChange(req, actor.username, actor.username);
  if (res) clearSessionCookie(res, req);

  return { status: 200, success: true, msg: 'Password updated. Please login again.' };
}

// Admin / agent resets a downline password. firstLogin is set back to 1 so the
// user is forced to pick their own password the next time they log in.
async function handleUserChangePassword(req, payload = {}) {
  const actor = await loadSessionUser(req, payload);
  if (!actor) {
    return { status: 401, success: false, msg: 'Please login again' };
  }

  const guid = String(payload.guid || payload.user || '').trim();
  const newPassword = String(payload.password || '');
  const confirmPassword = String(payload.cpassword || payload.confirmPassword || newPassword);
  if (!guid) {
    return { status: 400, success: false, msg: 'Select a user first' };
  }

  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT id, username, role, upline, createdBy FROM users WHERE id = ? LIMIT 1`,
    [guid]
  );
  const target = rows[0];
  if (!target) {
    return { status: 404, success: false, msg: 'User not found' };
  }
  if (String(target.id) === String(actor.id)) {
    return { status: 400, success: false, msg: 'Use Change Password to update your own password' };
  }
  if (!(await canManageTarget(actor, target))) {
    return { status: 403, success: false, msg: 'You cannot manage this user' };
  }

  const invalid = validateNewPassword('', newPassword, confirmPassword);
  if (invalid) {
    return { status: 400, success: false, msg: invalid };
  }

  await savePassword(db, target.id, newPassword, 1);
  await logPasswordChange(req, target.username, actor.username);

  return {
    status: 200,
    success: true,
    msg: `Password updated for ${target.username}. They must set a new password at next login.`,
  };
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  handleFirstLoginChangePassword,
  handleOwnChangePassword,
  handleUserChangePassword,
  handleTxnPasswordLookup,
  lookupTxnPassword,
};
