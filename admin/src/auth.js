const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getPool } = require('./db');
const { decryptPayload } = require('./crypto');
const { readBody, sendEncrypted } = require('./http');
const { DATA_DIR, FULL_PCODE, PRIVILEGE_TO_PCODE, ROLE_LEVEL, ROLE_UTYPE, normalizeRole, isStaffRole, pcodeForRole, panelLvlForRole } = require('./config');
const { loadRolePcode, logClientActivity } = require('./settings');
const { isLoginRateLimited, recordLoginFailure, recordLoginSuccess, publicError, setSessionCookie, clearSessionCookie, isStaffActor, isAccountActive } = require('./security');

const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');
const sessions = new Map();

function loadStoredSessions() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return;
    const rows = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (!rows || typeof rows !== 'object') return;
    Object.entries(rows).forEach(([token, session]) => {
      if (token && session && session.userId) sessions.set(token, session);
    });
  } catch (_) {}
}

function persistSessions() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
    try {
      fs.chmodSync(SESSION_FILE, 0o600);
    } catch (_) {}
  } catch (_) {}
}

loadStoredSessions();

async function passwordMatches(plain, stored) {
  if (!stored) return false;
  const hash = String(stored);
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    return bcrypt.compare(plain, hash);
  }
  return plain === hash;
}

function privilegesToPcode(privileges, role, username) {
  const rolePcode = pcodeForRole(role, username);
  if (rolePcode) return rolePcode;
  if (typeof privileges === 'string' && privileges.trim()) {
    return privileges.trim();
  }
  if (!privileges || typeof privileges !== 'object') return 'dashboard';
  const codes = [];
  for (const [key, enabled] of Object.entries(privileges)) {
    if (enabled && PRIVILEGE_TO_PCODE[key]) codes.push(PRIVILEGE_TO_PCODE[key]);
  }
  return [...new Set(codes)].join(',') || 'dashboard';
}

function buildLoginData(user, dbPcode) {
  let privileges = null;
  if (user.data) {
    try {
      const parsed = typeof user.data === 'string' ? JSON.parse(user.data) : user.data;
      privileges = parsed.privileges || parsed.pcode || null;
    } catch (_) {}
  }

  const token = crypto.randomBytes(32).toString('hex');
  const firstLogin = Boolean(Number(user.firstLogin));
  const role = normalizeRole(user.role);
  const pcode = dbPcode || pcodeForRole(user.role, user.username) || privilegesToPcode(privileges, user.role, user.username);
  const data = {
    token,
    uname: user.username,
    username: user.username,
    login: !firstLogin,
    rdisplay: false,
    pcode,
    auth: Number(user.twofactorauth || 0) || 0,
    ipop: false,
    curr: 'INR',
    currency: 'INR',
    lvl: panelLvlForRole(role, user.username),
    role,
    utype: ROLE_UTYPE[role] || user.role || 'User',
    balance: Number(user.balance || 0),
    availBal: Number(user.balance || 0) - Number(user.exposure || 0),
    exposure: Number(user.exposure || 0),
    exp: Number(user.exposure || 0),
    guid: String(user.id),
    userid: user.id,
    fullname: user.name || user.username,
  };

  sessions.set(token, { userId: user.id, username: user.username, at: Date.now() });
  persistSessions();
  return data;
}

async function handleLogin(req, res) {
  try {
    const body = await readBody(req);
    let creds = body;

    if (body && typeof body.data === 'string') {
      creds = decryptPayload(body.data);
    }

    const username = String(creds.username || creds.uname || '').trim();
    const password = String(creds.password || '');

    if (!username || !password) {
      return sendEncrypted(res, 200, {
        status: 400,
        msg: 'Username and password are required',
        data: { login: false },
      });
    }

    const db = await getPool();
    const [rows] = await db.execute(
      `SELECT id, username, name, password, role, status, balance, exposure,
              firstLogin, twofactorauth, data
       FROM users
       WHERE username = ?
       LIMIT 1`,
      [username]
    );

    const user = rows[0];
    const matched = user && (await passwordMatches(password, user.password));
    if (isLoginRateLimited(req, username) && !(matched && (isStaffRole(user.role, user.username) || String(username).toLowerCase() === 'admin'))) {
      return sendEncrypted(res, 200, {
        status: 429,
        msg: 'Too many login attempts. Try again in 15 minutes.',
        data: { login: false },
      });
    }

    if (!matched) {
      recordLoginFailure(req, username);
      return sendEncrypted(res, 200, {
        status: 401,
        msg: 'Invalid username or password',
        data: { login: false },
      });
    }

    const stored = String(user.password || '');
    if (stored && !stored.startsWith('$2')) {
      const hashed = await bcrypt.hash(password, 10);
      await db.execute('UPDATE users SET password = ? WHERE id = ?', [hashed, user.id]);
    }

    if (!isAccountActive(user.status)) {
      if (isStaffRole(user.role, user.username) || String(user.username).toLowerCase() === 'admin') {
        await db.execute(`UPDATE users SET status = 'active' WHERE id = ?`, [user.id]);
        user.status = 'active';
      } else {
        return sendEncrypted(res, 200, {
          status: 403,
          msg: 'Account is locked',
          data: { login: false },
        });
      }
    }

    if (!isStaffActor(user)) {
      recordLoginFailure(req, username);
      return sendEncrypted(res, 200, {
        status: 403,
        msg: 'User accounts cannot login here. Please use the user site.',
        data: { login: false },
      });
    }

    recordLoginSuccess(req, username);

    // First login after the account was created by an admin/agent: no session is
    // issued, the panel must post the new password to `changepass-login` first.
    if (Boolean(Number(user.firstLogin))) {
      return sendEncrypted(res, 200, {
        status: 200,
        msg: 'success',
        data: {
          login: false,
          firstLogin: true,
          uname: user.username,
          username: user.username,
          token: '',
          pcode: '',
          rdisplay: false,
          auth: Number(user.twofactorauth || 0) || 0,
        },
      });
    }

    const dbPcode = await loadRolePcode(normalizeRole(user.role));
    const data = buildLoginData(user, dbPcode);
    try {
      const { allowedSummary } = require('./game-access');
      data.games = await allowedSummary(user.username);
    } catch (_) {}
    await db.execute('UPDATE users SET updatedAt = NOW() WHERE id = ?', [user.id]);
    await logClientActivity(user.username, req, 'login');
    setSessionCookie(res, data.token, req);

    return sendEncrypted(res, 200, {
      status: 200,
      msg: 'success',
      data,
    });
  } catch (err) {
    console.error('[login]', err);
    return sendEncrypted(res, 200, {
      status: 500,
      msg: publicError(err, 'Login failed'),
      data: { login: false },
    });
  }
}

async function handleLogout(req, res) {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.replace(/^Bearer\s+/i, '') || '';
    if (token) {
      sessions.delete(token);
      persistSessions();
    }
    const cookie = String(req.headers.cookie || '').match(/(?:^|;\s*)admin_session=([^;]+)/);
    if (cookie) {
      try {
        sessions.delete(decodeURIComponent(cookie[1]));
        persistSessions();
      } catch (_) {}
    }
    clearSessionCookie(res, req);
  } catch (_) {}
  return sendEncrypted(res, 200, { status: 200, msg: 'Logged out', data: true });
}

module.exports = { sessions, handleLogin, handleLogout, persistSessions };
