const fs = require('fs');
const path = require('path');
const { getPool } = require('./db');
const { FULL_PCODE, DOWNLINE_PCODE } = require('./config');
const { CASINO_VARIANT_CATALOG, buildVirtualCasinoList } = require('./casino');

const PCODE_LABELS = {
  dashboard: 'Dashboard',
  ma: 'Market Analysis',
  ulist: 'User List',
  uinsert: 'Create Account',
  bank: 'Bank',
  raccst: 'Account Statement',
  reportpl: 'Party Win Loss',
  reportcb: 'Current Bets',
  reportuh: 'User History',
  glock: 'General Lock',
  casinores: 'Casino Result',
  lcasinores: 'Live Casino Report',
  casinolist: 'Casino List',
  events: 'Events',
  searchanalysis: 'Search Analysis',
  loginuc: 'Login User Count',
  withdraw: 'Withdraw',
  depo: 'Deposit',
  creditref: 'Credit Reference',
  uinfo: 'User Info',
  upass: 'Change Password',
  ulock: 'User Lock',
  block: 'Block Market',
  reporttu: 'Turnover',
  cpnrpt: 'Commission Report',
  activeusr: 'Active Users',
  agassign: 'Assign Agent',
  uregrpt: 'User Registration',
  totpl: 'Client Profit Loss',
  uwinloss: 'User Win Loss',
};

const TABLES = [
  `CREATE TABLE IF NOT EXISTS local_privileges (
    id VARCHAR(100) PRIMARY KEY,
    code VARCHAR(80) NOT NULL UNIQUE,
    label VARCHAR(150) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    sort_order INT DEFAULT 0,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_role_privileges (
    id VARCHAR(100) PRIMARY KEY,
    role VARCHAR(50) NOT NULL UNIQUE,
    pcode TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_payment_gateways (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    type VARCHAR(50) DEFAULT 'other',
    status VARCHAR(20) DEFAULT 'Active',
    min_amount DOUBLE DEFAULT 100,
    max_amount DOUBLE DEFAULT 100000,
    details TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_money_requests (
    id VARCHAR(100) PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    userId VARCHAR(100) DEFAULT NULL,
    type VARCHAR(20) NOT NULL,
    amount DOUBLE NOT NULL,
    method VARCHAR(100) DEFAULT '',
    account_info TEXT,
    status VARCHAR(20) DEFAULT 'pending',
    remarks TEXT,
    processed_by VARCHAR(100) DEFAULT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_type_status (type, status)
  )`,
  `CREATE TABLE IF NOT EXISTS local_sports (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    code VARCHAR(50) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    sort_order INT DEFAULT 0,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_casino_games (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    code VARCHAR(80) NOT NULL,
    platform VARCHAR(80) DEFAULT '',
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_casino_markets (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_casino_platforms (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_sport_markets (
    id VARCHAR(100) PRIMARY KEY,
    sport VARCHAR(80) NOT NULL,
    market VARCHAR(150) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_matches (
    id VARCHAR(100) PRIMARY KEY,
    sport VARCHAR(80) NOT NULL,
    event_name VARCHAR(255) NOT NULL,
    event_id VARCHAR(100) DEFAULT '',
    start_time DATETIME DEFAULT NULL,
    status VARCHAR(30) DEFAULT 'upcoming',
    result VARCHAR(255) DEFAULT '',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_match_status (status)
  )`,
  `CREATE TABLE IF NOT EXISTS local_fancies (
    id VARCHAR(100) PRIMARY KEY,
    match_id VARCHAR(100) DEFAULT '',
    match_name VARCHAR(255) NOT NULL,
    fancy_name VARCHAR(255) NOT NULL,
    status VARCHAR(30) DEFAULT 'open',
    result VARCHAR(255) DEFAULT '',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_fancy_status (status)
  )`,
  `CREATE TABLE IF NOT EXISTS local_prefixes (
    id VARCHAR(100) PRIMARY KEY,
    prefix VARCHAR(20) NOT NULL,
    role VARCHAR(50) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_banners (
    id VARCHAR(100) PRIMARY KEY,
    title VARCHAR(150) NOT NULL,
    image_path VARCHAR(500) NOT NULL,
    position VARCHAR(50) DEFAULT 'home',
    status VARCHAR(20) DEFAULT 'Active',
    sort_order INT DEFAULT 0,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_client_logs (
    id VARCHAR(100) PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    ip VARCHAR(80) DEFAULT '',
    city VARCHAR(80) NOT NULL DEFAULT '',
    country VARCHAR(80) NOT NULL DEFAULT '',
    action VARCHAR(80) DEFAULT 'login',
    user_agent VARCHAR(255) DEFAULT '',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_client_user (username),
    KEY idx_client_created (createdAt)
  )`,
  `CREATE TABLE IF NOT EXISTS local_user_games (
    id VARCHAR(100) PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    scope VARCHAR(20) NOT NULL,
    code VARCHAR(120) NOT NULL,
    allowed TINYINT(1) DEFAULT 1,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_user_game (username, scope, code),
    KEY idx_user_games (username)
  )`,
  `CREATE TABLE IF NOT EXISTS local_user_types (
    id VARCHAR(100) PRIMARY KEY,
    lvlno INT NOT NULL UNIQUE,
    lname VARCHAR(80) NOT NULL,
    role VARCHAR(50) NOT NULL,
    status VARCHAR(20) DEFAULT 'Active',
    sort_order INT DEFAULT 0,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS local_partnership_types (
    id VARCHAR(100) PRIMARY KEY,
    ptid VARCHAR(20) NOT NULL UNIQUE,
    pname VARCHAR(120) NOT NULL,
    ptval DECIMAL(10,3) DEFAULT 0,
    status VARCHAR(20) DEFAULT 'Active',
    sort_order INT DEFAULT 0,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`,
];

async function ensureLoginLogColumns(db) {
  const pool = db || (await getPool());
  const columns = [
    ['city', "VARCHAR(80) NOT NULL DEFAULT ''"],
    ['country', "VARCHAR(80) NOT NULL DEFAULT ''"],
  ];
  for (const [name, ddl] of columns) {
    const [cols] = await pool.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'local_client_logs' AND COLUMN_NAME = ?`,
      [name]
    );
    if (cols.length) continue;
    try {
      await pool.execute(`ALTER TABLE local_client_logs ADD COLUMN ${name} ${ddl}`);
    } catch (err) {
      if (err && err.code !== 'ER_DUP_FIELDNAME') throw err;
    }
  }
}

async function ensureBetFlagColumns(db) {
  const [cols] = await db.execute(`SHOW COLUMNS FROM bets LIKE 'flagged'`);
  if (!cols.length) {
    await db.execute(`ALTER TABLE bets ADD COLUMN flagged TINYINT(1) DEFAULT 0`);
  }
  const [reason] = await db.execute(`SHOW COLUMNS FROM bets LIKE 'flag_reason'`);
  if (!reason.length) {
    await db.execute(`ALTER TABLE bets ADD COLUMN flag_reason VARCHAR(255) DEFAULT ''`);
  }
}

async function seedIfEmpty(db, table, rows, insertSql) {
  const [countRows] = await db.execute(`SELECT COUNT(*) AS c FROM ${table}`);
  if (Number(countRows[0].c) > 0) return;
  for (const row of rows) {
    await db.execute(insertSql, row);
  }
}

async function seedSettingsKeys(db) {
  const defaults = [
    ['siteName', 'PHBJL777'],
    ['currency', 'INR'],
    ['minBet', '100'],
    ['maxBet', '500000'],
    ['minDeposit', '100'],
    ['maxDeposit', '1000000'],
    ['minWithdrawal', '500'],
    ['maxWithdrawal', '500000'],
    ['maintenance', '0'],
  ];
  try {
    const [existing] = await db.execute(
      `SELECT data FROM generic_collections WHERE collection = 'settings' LIMIT 1`
    );
    if (existing[0]?.data) {
      const parsed = typeof existing[0].data === 'string' ? JSON.parse(existing[0].data) : existing[0].data;
      if (parsed.appName) defaults[0][1] = String(parsed.appName);
      if (parsed.currency) defaults[1][1] = String(parsed.currency);
      if (parsed.minDeposit != null) defaults[4][1] = String(parsed.minDeposit);
      if (parsed.maxDeposit != null) defaults[5][1] = String(parsed.maxDeposit);
      if (parsed.minWithdrawal != null) defaults[6][1] = String(parsed.minWithdrawal);
      if (parsed.maxWithdrawal != null) defaults[7][1] = String(parsed.maxWithdrawal);
    }
  } catch (_) {}

  for (const [key, value] of defaults) {
    await db.execute(
      'INSERT IGNORE INTO settings (`key`, `value`, updatedAt) VALUES (?, ?, NOW())',
      [key, value]
    );
  }
}

async function seedFromBets(db) {
  const [count] = await db.execute('SELECT COUNT(*) AS c FROM local_matches');
  if (Number(count[0].c) > 0) return;
  const [matches] = await db.execute(
    `SELECT matchName, MAX(matchId) AS matchId, MAX(createdAt) AS createdAt
     FROM bets WHERE matchName IS NOT NULL AND matchName != ''
     GROUP BY matchName LIMIT 80`
  );
  for (const row of matches) {
    const id = `match_${String(row.matchId || row.matchName).replace(/[^a-zA-Z0-9]/g, '').slice(0, 40)}_${Date.now().toString(36)}`;
    await db.execute(
      `INSERT IGNORE INTO local_matches
        (id, sport, event_name, event_id, start_time, status, result, createdAt, updatedAt)
       VALUES (?, 'Sports', ?, ?, ?, 'completed', '', ?, NOW())`,
      [id, row.matchName, row.matchId || '', row.createdAt, row.createdAt]
    );
  }

  const [fancyCount] = await db.execute('SELECT COUNT(*) AS c FROM local_fancies');
  if (Number(fancyCount[0].c) > 0) return;
  const [fancies] = await db.execute(
    `SELECT matchName, marketName, MAX(createdAt) AS createdAt
     FROM bets
     WHERE marketName IS NOT NULL AND marketName != ''
       AND marketName NOT IN ('MATCH_ODDS','Match Odds')
       AND marketName NOT LIKE 'OVER_UNDER%'
     GROUP BY matchName, marketName LIMIT 80`
  );
  for (const row of fancies) {
    const id = `fancy_${Math.random().toString(36).slice(2, 10)}`;
    await db.execute(
      `INSERT IGNORE INTO local_fancies
        (id, match_id, match_name, fancy_name, status, result, createdAt, updatedAt)
       VALUES (?, '', ?, ?, 'settled', '', ?, NOW())`,
      [id, row.matchName, row.marketName, row.createdAt]
    );
  }
}

async function seedBanners(db) {
  const [count] = await db.execute('SELECT COUNT(*) AS c FROM local_banners');
  if (Number(count[0].c) > 0) return;
  const bannerDir = path.join(__dirname, '..', 'public', 'sitethemedata.com', 'sitethemes', 'common1', 'front', 'banners');
  try {
    const files = fs.readdirSync(bannerDir).filter((file) => /\.(png|jpe?g|gif|webp)$/i.test(file));
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      await db.execute(
        `INSERT IGNORE INTO local_banners (id, title, image_path, position, status, sort_order, updatedAt)
         VALUES (?, ?, ?, 'home', 'Active', ?, NOW())`,
        [
          `banner_${i + 1}`,
          path.parse(file).name,
          `/sitethemedata.com/sitethemes/common1/front/banners/${file}`,
          i + 1,
        ]
      );
    }
  } catch (_) {}
}

async function ensureSettingsSchema() {
  const db = await getPool();
  for (const sql of TABLES) {
    await db.query(sql);
  }
  await ensureBetFlagColumns(db);
  await ensureLoginLogColumns(db);

  const privilegeRows = FULL_PCODE.split(',').map((code, index) => [
    `priv_${code}`,
    code,
    PCODE_LABELS[code] || code,
    'Active',
    index + 1,
  ]);
  await seedIfEmpty(
    db,
    'local_privileges',
    privilegeRows,
    `INSERT IGNORE INTO local_privileges (id, code, label, status, sort_order) VALUES (?, ?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_role_privileges',
    [
      ['role_admin', 'admin', FULL_PCODE, 'Active'],
      ['role_superadmin', 'superadmin', FULL_PCODE, 'Active'],
      ['role_subadmin', 'subadmin', FULL_PCODE, 'Active'],
      ['role_supermaster', 'supermaster', FULL_PCODE, 'Active'],
      ['role_master', 'master', DOWNLINE_PCODE, 'Active'],
      ['role_agent', 'agent', DOWNLINE_PCODE, 'Active'],
    ],
    `INSERT IGNORE INTO local_role_privileges (id, role, pcode, status) VALUES (?, ?, ?, ?)`
  );

  const [downlineRoles] = await db.execute(
    `SELECT id, pcode FROM local_role_privileges WHERE role IN ('agent', 'master') AND status = 'Active'`
  );
  for (const row of downlineRoles) {
    const codes = String(row.pcode || '')
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean);
    if (codes.includes('activeusr')) continue;
    codes.push('activeusr');
    await db.execute(`UPDATE local_role_privileges SET pcode = ? WHERE id = ?`, [
      codes.join(','),
      row.id,
    ]);
  }

  await seedIfEmpty(
    db,
    'local_payment_gateways',
    [
      ['gw_upi', 'UPI', 'upi', 'Active', 100, 100000, 'UPI collect / intent'],
      ['gw_imps', 'IMPS', 'bank', 'Active', 500, 200000, 'IMPS bank transfer'],
      ['gw_bank', 'Bank Transfer', 'bank', 'Inactive', 1000, 500000, 'Manual bank deposit'],
    ],
    `INSERT IGNORE INTO local_payment_gateways (id, name, type, status, min_amount, max_amount, details) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_sports',
    [
      ['sport_cricket', 'Cricket', 'cricket', 'Active', 1],
      ['sport_football', 'Football', 'football', 'Active', 2],
      ['sport_tennis', 'Tennis', 'tennis', 'Active', 3],
      ['sport_horse', 'Horse Racing', 'horse', 'Active', 4],
      ['sport_greyhound', 'Greyhound', 'greyhound', 'Active', 5],
    ],
    `INSERT IGNORE INTO local_sports (id, name, code, status, sort_order) VALUES (?, ?, ?, ?, ?)`
  );

  const casinoRows = [];
  Object.entries(CASINO_VARIANT_CATALOG).forEach(([variant, list]) => {
    const platform = Number(variant) === 53 ? 'Tembo Casino' : 'Premium Casino';
    (list || []).forEach((game) => {
      casinoRows.push([`casino_${game.gid}`, game.gname, game.gid, platform, 'Active']);
    });
  });
  buildVirtualCasinoList().forEach((game) => {
    casinoRows.push([`casino_${game.gtype || game.gid}`, game.gname, game.gtype || game.gid, 'Virtual Casino', 'Active']);
  });
  await seedIfEmpty(
    db,
    'local_casino_games',
    casinoRows,
    `INSERT IGNORE INTO local_casino_games (id, name, code, platform, status) VALUES (?, ?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_casino_markets',
    [
      ['cm_teen', 'Teenpatti T20', 'Active'],
      ['cm_lucky7', 'Lucky 7', 'Active'],
      ['cm_dt', 'Dragon Tiger', 'Active'],
      ['cm_baccarat', 'Baccarat', 'Active'],
    ],
    `INSERT IGNORE INTO local_casino_markets (id, name, status) VALUES (?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_casino_platforms',
    [
      ['cp_our', 'Our Casino', 'Active'],
      ['cp_vip', 'VIP Casino', 'Active'],
      ['cp_virtual', 'Virtual Casino', 'Active'],
      ['cp_premium', 'Premium Casino', 'Active'],
      ['cp_tembo', 'Tembo Casino', 'Active'],
    ],
    `INSERT IGNORE INTO local_casino_platforms (id, name, status) VALUES (?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_sport_markets',
    [
      ['sm_cricket_mo', 'Cricket', 'Match Odds', 'Active'],
      ['sm_football_mo', 'Football', 'Match Odds', 'Active'],
      ['sm_tennis_mo', 'Tennis', 'Match Odds', 'Active'],
      ['sm_cricket_fancy', 'Cricket', 'Fancy', 'Active'],
      ['sm_cricket_bm', 'Cricket', 'Bookmaker', 'Active'],
    ],
    `INSERT IGNORE INTO local_sport_markets (id, sport, market, status) VALUES (?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_user_types',
    [
      ['ut_1', 1, 'Super Admin', 'superadmin', 'Active', 1],
      ['ut_2', 2, 'Admin', 'admin', 'Active', 2],
      ['ut_3', 3, 'Super Master', 'supermaster', 'Active', 3],
      ['ut_4', 4, 'Master', 'master', 'Active', 4],
      ['ut_6', 6, 'Agent', 'agent', 'Active', 5],
      ['ut_7', 7, 'User', 'user', 'Active', 6],
    ],
    `INSERT IGNORE INTO local_user_types (id, lvlno, lname, role, status, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_partnership_types',
    [
      ['pt_1', '1', 'Partnership With Return', 100, 'Active', 1],
      ['pt_2', '2', 'Partnership With No Return', 100, 'Active', 2],
      ['pt_3', '3', 'Commission', 2, 'Active', 3],
      ['pt_4', '4', 'Commission %', 2, 'Active', 4],
    ],
    `INSERT IGNORE INTO local_partnership_types (id, ptid, pname, ptval, status, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
  );

  await seedIfEmpty(
    db,
    'local_prefixes',
    [
      ['px_sa', 'SA', 'Super Admin', 'Active'],
      ['px_sm', 'SM', 'Super Master', 'Active'],
      ['px_m', 'M', 'Master', 'Active'],
      ['px_a', 'A', 'Agent', 'Active'],
    ],
    `INSERT IGNORE INTO local_prefixes (id, prefix, role, status) VALUES (?, ?, ?, ?)`
  );

  await seedSettingsKeys(db);
  await seedBanners(db);
  await seedFromBets(db);
}

module.exports = {
  PCODE_LABELS,
  ensureSettingsSchema,
  ensureLoginLogColumns,
};
