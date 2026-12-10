const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getPool } = require('./lib/mysql');

const DB_FILE = path.join(__dirname, 'data', 'database.json');

// Ensure data folder exists
const dataDir = path.dirname(DB_FILE);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const defaultData = {
  admins: [
    {
      id: 1,
      username: "admin",
      password: "admin123",
      fullname: "Super Administrator",
      role: "super_admin",
      balance: 100000000,
      exposure: 0,
      creditAmount: 500000000,
      profit_loss: 0,
      user_status: 1,
      bet_status: 1,
      isDemo: 0,
      parentid: 0,
      exposureLimit: 10000000,
      created_at: new Date().toISOString()
    }
  ],
  users: [
    {
      id: 2,
      username: "demoUser",
      password: "demoUser123",
      fullname: "Demo Player",
      role: "user",
      balance: 1500,
      exposure: 0,
      creditAmount: 1000000,
      profit_loss: 0,
      user_status: 1,
      bet_status: 1,
      isDemo: 1,
      parentid: 1,
      exposureLimit: 500000,
      created_at: new Date().toISOString()
    }
  ],
  bankingRequests: [
    {
      id: 101,
      userId: 2,
      username: "demoUser",
      type: "deposit",
      amount: 5000,
      utrNumber: "UTR98765432101",
      status: "pending",
      created_at: new Date().toISOString()
    },
    {
      id: 102,
      userId: 2,
      username: "demoUser",
      type: "withdraw",
      amount: 2000,
      bankName: "HDFC Bank",
      accountNumber: "50100456789123",
      status: "pending",
      created_at: new Date().toISOString()
    }
  ],
  bets: [
    {
      id: 1,
      userId: 2,
      username: "demoUser",
      gameName: "Cricket",
      marketName: "Match Winner",
      selection: "Team India",
      amount: 1000,
      odds: 1.95,
      status: "open",
      created_at: new Date().toISOString()
    }
  ],
  siteSettings: {
    whatsappLink: "https://wa.me/919999999999",
    withdrawMin: 500,
    withdrawMax: 100000,
    depositNote: "Instant deposit available 24/7. Always verify account details."
  }
};

let db = null;

function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      db = JSON.parse(raw);
    } else {
      db = defaultData;
      saveDB();
    }
  } catch (e) {
    console.error("Error reading database.json, resetting to default:", e);
    db = defaultData;
    saveDB();
  }
  return db;
}

function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  } catch (e) {
    console.error("Error saving database.json:", e);
  }
}

function mapMysqlUser(row) {
  const name = String(row.username || '').toLowerCase();
  const isIpDemo = /^demo[0-9a-f]{8}$/.test(name) || String(row.id || '').indexOf('demoip_') === 0;
  const isDemo = Number(row.isDemo) === 1 || name === 'demo' || name === 'demouser' || isIpDemo ? 1 : 0;
  return {
    id: row.id,
    username: row.username,
    uname: row.username,
    fullname: row.name || row.username,
    role: String(row.role || 'user').toLowerCase(),
    balance: Number(row.balance || 0),
    exposure: Number(row.exposure || 0),
    creditAmount: Number(row.creditLimit || 0),
    profit_loss: Number(row.profit_loss || 0),
    user_status: String(row.status || 'active').toLowerCase() === 'active' ? 1 : 0,
    bet_status: String(row.bettingStatus || 'active').toLowerCase() === 'active' ? 1 : 0,
    isDemo,
    isDemoUser: Boolean(isDemo),
    parentid: row.parentid || row.upline || 0,
    exposureLimit: Number(row.exposureLimit || 0),
    twofactorauth: Number(row.twofactorauth || 0),
    twofactorsecret: row.twofactorsecret || '',
    verifytoken: row.verifytoken || '',
    firstLogin: Number(row.firstLogin) === 1 ? 1 : 0,
    source: 'mysql',
  };
}

async function passwordMatches(plain, stored) {
  if (!stored) return false;
  const hash = String(stored);
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    return bcrypt.compare(String(plain || ''), hash);
  }
  return String(plain || '') === hash;
}

async function findMysqlUser(username) {
  const name = String(username || '').trim();
  if (!name) return null;
  const pool = getPool();
  if (!pool) return null;
  try {
    const [rows] = await pool.execute(
      `SELECT id, username, password, name, role, status, balance, exposure, creditLimit, bettingStatus,
              isDemo, exposureLimit, parentid, profit_loss, upline, firstLogin, twofactorauth, twofactorsecret, verifytoken
       FROM users WHERE username = ? LIMIT 1`,
      [name]
    );
    return rows[0] || null;
  } catch (err) {
    if (String(err.message || '').includes('Unknown column')) {
      try {
        const { ensureUsersColumns } = require('./lib/migrate-users');
        await ensureUsersColumns();
        const [retry] = await pool.execute(
          `SELECT id, username, password, name, role, status, balance, exposure, creditLimit, bettingStatus,
                  isDemo, exposureLimit, parentid, profit_loss, upline, firstLogin
           FROM users WHERE username = ? LIMIT 1`,
          [name]
        );
        return retry[0] || null;
      } catch (retryErr) {
        console.error('MySQL user lookup failed:', retryErr.message);
        return null;
      }
    }
    console.error('MySQL user lookup failed:', err.message);
    return null;
  }
}

async function findAccountAsync(username) {
  const mysqlUser = await findMysqlUser(username);
  if (mysqlUser) return mapMysqlUser(mysqlUser);
  return module.exports.findAccount(username);
}

async function findDemoAccount() {
  for (const name of ['demoUser', 'demo']) {
    const mysqlUser = await findMysqlUser(name);
    if (mysqlUser) return mapMysqlUser(mysqlUser);
  }
  const pool = getPool();
  if (pool) {
    try {
      const [rows] = await pool.execute(
        `SELECT id, username, password, name, role, status, balance, exposure, creditLimit, bettingStatus,
                isDemo, exposureLimit, parentid, profit_loss, upline, firstLogin, twofactorauth, twofactorsecret, verifytoken
         FROM users WHERE isDemo = 1 LIMIT 1`
      );
      if (rows[0]) return mapMysqlUser(rows[0]);
    } catch (err) {
      console.error('findDemoAccount:', err.message);
    }
  }
  return module.exports.findAccount('demoUser') || module.exports.findAccount('demo');
}

const DEMO_IP_CREDIT = 1500;

function demoUsernameForIp(ip) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^::ffff:/, '') || 'unknown';
  const hash = crypto.createHash('sha256').update(clean).digest('hex').slice(0, 8);
  return `demo${hash}`;
}

async function ensureIpDemoAccount(ip) {
  const username = demoUsernameForIp(ip);
  const pool = getPool();
  const refill = async (user) => {
    if (!user) return user;
    if (Number(user.balance) > 0 || Number(user.exposure) > 0) return user;
    if (pool && user.id && user.source === 'mysql') {
      await pool.execute(
        'UPDATE users SET balance = ?, creditLimit = ?, exposure = 0 WHERE id = ?',
        [DEMO_IP_CREDIT, DEMO_IP_CREDIT, user.id]
      );
    }
    return { ...user, balance: DEMO_IP_CREDIT, creditAmount: DEMO_IP_CREDIT, exposure: 0 };
  };
  const existing = await findMysqlUser(username);
  if (existing) return refill(mapMysqlUser(existing));
  if (!pool) return null;
  const id = `demoip_${username.slice(4)}`;
  const password = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const label = username.slice(4).toUpperCase();
  try {
    await pool.execute(
      `INSERT INTO users
        (id, username, password, name, role, balance, creditLimit, exposure, status, bettingStatus,
         firstLogin, isDemo, exposureLimit, notes)
       VALUES (?, ?, ?, ?, 'user', ?, ?, 0, 'active', 'active', 0, 1, 500000, ?)`,
      [id, username, password, `Demo ${label}`, DEMO_IP_CREDIT, DEMO_IP_CREDIT, `demo-ip:${String(ip || '').slice(0, 80)}`]
    );
  } catch (err) {
    if (!/duplicate/i.test(String(err.message || ''))) {
      console.error('ensureIpDemoAccount:', err.message);
      return null;
    }
  }
  const created = await findMysqlUser(username);
  return created ? mapMysqlUser(created) : null;
}

async function resetDemoAccountFresh(user) {
  if (!user) return user;
  const username = String(user.username || user.uname || '').trim();
  if (!username) return user;
  const pool = getPool();
  if (pool) {
    await pool.execute('DELETE FROM bets WHERE username = ?', [username]);
    await pool.execute('DELETE FROM transactions WHERE username = ?', [username]);
    if (user.id && user.source === 'mysql') {
      await pool.execute(
        'UPDATE users SET balance = ?, creditLimit = ?, exposure = 0, profit_loss = 0 WHERE id = ?',
        [DEMO_IP_CREDIT, DEMO_IP_CREDIT, user.id]
      );
    }
  }
  const data = module.exports.get();
  if (data && Array.isArray(data.bets)) {
    const next = data.bets.filter((bet) => String(bet.username || '') !== username);
    if (next.length !== data.bets.length) {
      data.bets = next;
      module.exports.save();
    }
  }
  const local = module.exports.findAccount(username);
  if (local) {
    local.balance = DEMO_IP_CREDIT;
    local.exposure = 0;
    local.creditAmount = DEMO_IP_CREDIT;
    if (local.profit_loss != null) local.profit_loss = 0;
    module.exports.save();
  }
  return {
    ...user,
    balance: DEMO_IP_CREDIT,
    creditAmount: DEMO_IP_CREDIT,
    exposure: 0,
    profit_loss: 0,
  };
}

async function authenticate(username, password) {
  const mysqlUser = await findMysqlUser(username);
  if (mysqlUser) {
    const ok = await passwordMatches(password, mysqlUser.password);
    return ok ? mapMysqlUser(mysqlUser) : null;
  }
  const local = module.exports.findAccount(username);
  if (!local) return null;
  const ok = await passwordMatches(password, local.password);
  return ok ? local : null;
}


async function verifyAccountPassword(username, password) {
  const name = String(username || '').trim();
  if (!name || !password) return false;
  const mysqlUser = await findMysqlUser(name);
  if (mysqlUser) return passwordMatches(password, mysqlUser.password);
  const local = module.exports.findAccount(name);
  if (!local) return false;
  return passwordMatches(password, local.password);
}

function authModeOf(user) {
  return Number((user && user.twofactorauth) || 0) || 0;
}

async function getTwoFactor(username) {
  const name = String(username || '').trim();
  if (!name) return { authId: 0, secret: '', verifytoken: '' };
  const mysqlUser = await findMysqlUser(name);
  if (mysqlUser) {
    return {
      authId: Number(mysqlUser.twofactorauth || 0) || 0,
      secret: String(mysqlUser.twofactorsecret || ''),
      verifytoken: String(mysqlUser.verifytoken || ''),
    };
  }
  const local = module.exports.findAccount(name);
  if (!local) return { authId: 0, secret: '', verifytoken: '' };
  return {
    authId: Number(local.twofactorauth || 0) || 0,
    secret: String(local.twofactorsecret || ''),
    verifytoken: String(local.verifytoken || ''),
  };
}

async function findUserByVerifyToken(token) {
  const tok = String(token || '').trim();
  if (!tok) return null;
  const pool = getPool();
  if (pool) {
    try {
      const [rows] = await pool.execute(
        `SELECT id, username, password, name, role, status, balance, exposure, creditLimit, bettingStatus,
                isDemo, exposureLimit, parentid, profit_loss, upline, firstLogin, twofactorauth, twofactorsecret, verifytoken
         FROM users WHERE verifytoken = ? LIMIT 1`,
        [tok]
      );
      if (rows[0]) return mapMysqlUser(rows[0]);
    } catch (err) {
      console.error('findUserByVerifyToken:', err.message);
    }
  }
  const data = db || loadDB();
  const all = [...(data.admins || []), ...(data.users || [])];
  const hit = all.find((u) => String(u.verifytoken || '') === tok);
  return hit || null;
}

async function setTwoFactor(username, { authId, secret, verifytoken } = {}) {
  const name = String(username || '').trim();
  if (!name) return false;
  const mode = authId == null ? undefined : (Number(authId) || 0);
  const sec = secret == null ? undefined : String(secret || '');
  const tok = verifytoken == null ? undefined : String(verifytoken || '');
  const pool = getPool();
  if (pool) {
    try {
      const sets = [];
      const vals = [];
      if (mode !== undefined) { sets.push('twofactorauth = ?'); vals.push(mode); }
      if (sec !== undefined) { sets.push('twofactorsecret = ?'); vals.push(sec || null); }
      if (tok !== undefined) { sets.push('verifytoken = ?'); vals.push(tok || null); }
      if (sets.length) {
        vals.push(name);
        await pool.execute(`UPDATE users SET ${sets.join(', ')} WHERE username = ?`, vals);
      }
    } catch (err) {
      console.error('setTwoFactor mysql:', err.message);
    }
  }
  const local = module.exports.findAccount(name);
  if (local) {
    if (mode !== undefined) local.twofactorauth = mode;
    if (sec !== undefined) local.twofactorsecret = sec;
    if (tok !== undefined) local.verifytoken = tok;
    saveDB();
  }
  return true;
}


async function completeFirstLogin(username, newPassword) {
  const name = String(username || '').trim();
  if (!name || !newPassword) return false;
  const pool = getPool();
  if (!pool) return false;
  const hash = await bcrypt.hash(String(newPassword), 10);
  const [result] = await pool.execute(
    `UPDATE users
     SET password = ?, firstLogin = 0, passwordChangedAt = NOW(), updatedAt = NOW()
     WHERE username = ? AND firstLogin = 1`,
    [hash, name]
  );
  return Number(result.affectedRows || 0) > 0;
}

// Initialize immediately
loadDB();

module.exports = {
  get: () => db || loadDB(),
  save: () => saveDB(),
  findAccountAsync,
  findDemoAccount,
  ensureIpDemoAccount,
  resetDemoAccountFresh,
  authenticate,
  passwordMatches,
  verifyAccountPassword,
  authModeOf,
  getTwoFactor,
  findUserByVerifyToken,
  setTwoFactor,
  completeFirstLogin,

  // Admin / User Finders
  findAccount: (username) => {
    if (!username) return null;
    const u = String(username).toLowerCase();
    const admin = db.admins.find(a => a.username.toLowerCase() === u);
    if (admin) return admin;
    return db.users.find(a => a.username.toLowerCase() === u);
  },

  findAccountById: (id) => {
    const numId = parseInt(id);
    const admin = db.admins.find(a => a.id === numId);
    if (admin) return admin;
    return db.users.find(a => a.id === numId);
  },

  getAllAccounts: () => {
    return [...db.admins, ...db.users];
  },

  // Create new Admin or User Account
  createAccount: ({ username, password, fullname, role, balance, creditAmount }) => {
    const isMasterRole = ['admin', 'super_admin', 'smdl', 'mdl', 'dl'].includes(role.toLowerCase());
    const nextId = Math.max(0, ...db.admins.map(a => a.id), ...db.users.map(u => u.id)) + 1;

    const newAcc = {
      id: nextId,
      username: username.trim(),
      password: bcrypt.hashSync(password.trim(), 10),
      fullname: fullname ? fullname.trim() : username.trim(),
      role: role.toLowerCase(),
      balance: parseFloat(balance) || 0,
      exposure: 0,
      creditAmount: parseFloat(creditAmount) || 1000000,
      profit_loss: 0,
      user_status: 1,
      bet_status: 1,
      isDemo: 0,
      parentid: 1,
      exposureLimit: 500000,
      created_at: new Date().toISOString()
    };

    if (isMasterRole) {
      db.admins.push(newAcc);
    } else {
      db.users.push(newAcc);
    }

    saveDB();
    return newAcc;
  },

  setAccountBalance: async (user, amount, extras = {}) => {
    const value = Number(amount) || 0;
    const resetExposure = extras && Object.prototype.hasOwnProperty.call(extras, 'exposure');
    const exposure = resetExposure ? Number(extras.exposure) || 0 : null;
    const username = user && (user.username || user.uname);
    const pool = getPool();
    if (pool && user && user.id && user.source === 'mysql') {
      try {
        if (resetExposure) {
          await pool.execute('UPDATE users SET balance = ?, exposure = ? WHERE id = ?', [
            value,
            exposure,
            user.id,
          ]);
        } else {
          await pool.execute('UPDATE users SET balance = ? WHERE id = ?', [value, user.id]);
        }
      } catch (err) {
        console.error('setAccountBalance:', err.message);
      }
    }
    if (username) {
      const local = module.exports.findAccount(username);
      if (local) {
        local.balance = value;
        if (resetExposure) local.exposure = exposure;
        saveDB();
      }
    }
    const next = { ...user, balance: value };
    if (resetExposure) next.exposure = exposure;
    return next;
  },

  // Chip deposit / withdraw
  transferChips: (userId, type, amount) => {
    const acc = module.exports.findAccountById(userId);
    if (!acc) return null;

    const numAmount = parseFloat(amount) || 0;
    if (type === 'deposit') {
      acc.balance += numAmount;
    } else if (type === 'withdraw') {
      acc.balance = Math.max(0, acc.balance - numAmount);
    }

    saveDB();
    return acc;
  },

  // Toggle user status
  toggleUserStatus: (userId) => {
    const acc = module.exports.findAccountById(userId);
    if (!acc) return null;

    acc.user_status = acc.user_status === 1 ? 0 : 1;
    saveDB();
    return acc;
  },

  // Banking requests
  getBankingRequests: () => db.bankingRequests,
  
  approveBanking: (id) => {
    const item = db.bankingRequests.find(r => r.id === parseInt(id));
    if (!item) return null;

    item.status = 'approved';
    if (item.type === 'deposit') {
      const acc = module.exports.findAccountById(item.userId);
      if (acc) acc.balance += item.amount;
    }
    saveDB();
    return item;
  },

  rejectBanking: (id, reason = 'Rejected by Admin') => {
    const item = db.bankingRequests.find(r => r.id === parseInt(id));
    if (!item) return null;

    item.status = 'rejected';
    item.rejectReason = reason;
    saveDB();
    return item;
  },

  // Bets
  getBets: () => db.bets,

  createBet: (payload) => {
    const nextId = Math.max(0, ...db.bets.map((bet) => bet.id)) + 1;
    const newBet = {
      id: nextId,
      userId: payload.userId || 2,
      username: payload.username || 'demoUser',
      gameName: payload.sport || payload.gameName || 'Cricket',
      marketName: payload.market || payload.marketName || 'Market',
      selection: payload.runner || payload.selection || 'Selection',
      amount: payload.stake || payload.amount || 0,
      odds: payload.odds || 0,
      potential_profit: payload.potential_profit || 0,
      potentialWin: payload.potentialWin || 0,
      potentialLoss: payload.potentialLoss || payload.stake || payload.amount || 0,
      marketId: payload.marketId || '',
      selectionId: payload.selectionId || '',
      matchId: payload.matchId || (payload.data && payload.data.matchId) || '',
      eventId: payload.eventId || (payload.data && payload.data.eventId) || '',
      etid: payload.etid || (payload.data && payload.data.etid) || '',
      type: payload.type || 'back',
      status: payload.status || 'open',
      data: payload.data || {},
      created_at: new Date().toISOString(),
    };
    db.bets.push(newBet);
    saveDB();
    return newBet;
  },

  // Settings
  getSettings: () => db.siteSettings,
  saveSettings: (settings) => {
    if (settings.whatsappLink) db.siteSettings.whatsappLink = settings.whatsappLink;
    if (settings.withdrawMin) db.siteSettings.withdrawMin = parseFloat(settings.withdrawMin);
    if (settings.withdrawMax) db.siteSettings.withdrawMax = parseFloat(settings.withdrawMax);
    if (settings.depositNote) db.siteSettings.depositNote = settings.depositNote;
    saveDB();
    return db.siteSettings;
  }
};
