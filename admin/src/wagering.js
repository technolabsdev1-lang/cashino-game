const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getPool } = require('./db');
const { sendJson, readBody } = require('./http');
const { loadSessionUser, publicError } = require('./security');
const { isStaffRole } = require('./config');

const RULE_TYPES = ['deposit', 'withdrawal', 'threshold', 'sports', 'casino'];

const RULE_FIELDS = {
  deposit: {
    label: 'Deposit',
    fields: [
      { key: 'isEnabled', label: 'Enabled', type: 'boolean' },
      { key: 'multiplier', label: 'Multiplier', type: 'number' },
      { key: 'minimumDeposit', label: 'Minimum deposit', type: 'number' },
      { key: 'maximumDeposit', label: 'Maximum deposit', type: 'number', nullable: true },
    ],
  },
  withdrawal: {
    label: 'Withdrawal',
    fields: [
      { key: 'allowBeforeComplete', label: 'Allow withdrawal before wagering is complete', type: 'boolean' },
      { key: 'partialWithdrawalEnabled', label: 'Allow partial withdrawal', type: 'boolean' },
    ],
  },
  threshold: {
    label: 'Threshold',
    fields: [
      { key: 'thresholdAmount', label: 'Threshold amount', type: 'number', required: true },
      { key: 'action', label: 'Action', type: 'choice', values: ['CLEAR_REMAINING'] },
      { key: 'isEnabled', label: 'Enabled', type: 'boolean' },
    ],
  },
  sports: {
    label: 'Sports',
    fields: [
      { key: 'sportId', label: 'Sport', type: 'scope', lookup: 'sports', nullable: true },
      { key: 'betType', label: 'Bet type', type: 'choice', values: ['BACK', 'LAY'], nullable: true },
      { key: 'gameType', label: 'Game type', type: 'scope', lookup: 'gameTypes', nullable: true },
      { key: 'isWageringApplicable', label: 'Wagering applicable', type: 'boolean' },
      { key: 'minimumRate', label: 'Minimum rate (inclusive)', type: 'number', nullable: true },
      { key: 'maximumRate', label: 'Maximum rate (exclusive)', type: 'number', nullable: true },
      { key: 'minimumStake', label: 'Minimum stake (inclusive)', type: 'number', nullable: true },
      { key: 'maximumStake', label: 'Maximum stake (exclusive)', type: 'number', nullable: true },
      { key: 'calculationMode', label: 'Calculation mode', type: 'choice', values: ['STAKE'] },
      { key: 'calculationTrigger', label: 'Calculation trigger', type: 'choice', values: ['BET_PLACED', 'SETTLEMENT'] },
      { key: 'calculationPercentage', label: 'Calculation percentage', type: 'number' },
      { key: 'priority', label: 'Priority', type: 'number', required: true },
    ],
  },
  casino: {
    label: 'Casino',
    fields: [
      { key: 'casinoId', label: 'Casino', type: 'scope', lookup: 'casinos', nullable: true },
      { key: 'gameId', label: 'Game ID', type: 'text', nullable: true },
      { key: 'betType', label: 'Bet type', type: 'choice', values: ['BACK', 'LAY'], nullable: true },
      { key: 'isWageringApplicable', label: 'Wagering applicable', type: 'boolean' },
      { key: 'minimumRate', label: 'Minimum rate (inclusive)', type: 'number', nullable: true },
      { key: 'maximumRate', label: 'Maximum rate (exclusive)', type: 'number', nullable: true },
      { key: 'minimumStake', label: 'Minimum stake (inclusive)', type: 'number', nullable: true },
      { key: 'maximumStake', label: 'Maximum stake (exclusive)', type: 'number', nullable: true },
      { key: 'calculationMode', label: 'Calculation mode', type: 'choice', values: ['STAKE'] },
      { key: 'calculationTrigger', label: 'Calculation trigger', type: 'choice', values: ['BET_PLACED', 'SETTLEMENT'] },
      { key: 'calculationPercentage', label: 'Calculation percentage', type: 'number' },
      { key: 'priority', label: 'Priority', type: 'number', required: true },
    ],
  },
};

const GAME_TYPES = ['Match', 'Fancy', 'Bookmaker', 'Tied Match', 'Odd Even', 'Meter', 'Khado'];

let schemaReady = null;

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const db = await getPool();
      await db.execute(`CREATE TABLE IF NOT EXISTS local_wagering_accounts (
        username VARCHAR(100) PRIMARY KEY,
        is_active TINYINT(1) NOT NULL DEFAULT 0,
        effective_from DATETIME DEFAULT CURRENT_TIMESTAMP,
        updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS local_wagering_rules (
        id VARCHAR(120) PRIMARY KEY,
        username VARCHAR(100) NOT NULL,
        rule_type VARCHAR(30) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        payload TEXT NOT NULL,
        updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_wager_user_type (username, rule_type)
      )`);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

function blankRule(type) {
  if (type === 'deposit') {
    return { isEnabled: true, multiplier: 1, minimumDeposit: 0, maximumDeposit: null };
  }
  if (type === 'withdrawal') {
    return { allowBeforeComplete: false, partialWithdrawalEnabled: false };
  }
  if (type === 'threshold') {
    return { thresholdAmount: 0, action: 'CLEAR_REMAINING', isEnabled: false };
  }
  const shared = {
    betType: null,
    isWageringApplicable: true,
    minimumRate: null,
    maximumRate: null,
    minimumStake: null,
    maximumStake: null,
    calculationMode: 'STAKE',
    calculationTrigger: 'BET_PLACED',
    calculationPercentage: 100,
    priority: 1,
  };
  if (type === 'sports') return { sportId: null, gameType: null, ...shared };
  return { casinoId: null, gameId: null, ...shared };
}

function isBlank(value) {
  return value == null || value === '';
}

function validateRule(type, input) {
  const spec = RULE_FIELDS[type];
  if (!spec) return { errors: { ruleType: 'Unknown rule type' }, params: null };
  const errors = {};
  const params = {};
  spec.fields.forEach((field) => {
    const raw = input ? input[field.key] : undefined;
    if (field.type === 'boolean') {
      params[field.key] = raw === true || raw === 1 || raw === '1' || raw === 'true';
      return;
    }
    if (field.type === 'choice') {
      if (isBlank(raw)) {
        if (field.nullable) params[field.key] = null;
        else if (field.required) errors[field.key] = `${field.label} is required`;
        else params[field.key] = field.values[0];
        return;
      }
      const value = String(raw);
      if (!field.values.includes(value)) errors[field.key] = `${field.label} is not valid`;
      else params[field.key] = value;
      return;
    }
    if (field.type === 'number') {
      if (isBlank(raw)) {
        if (field.nullable) params[field.key] = null;
        else if (field.required) errors[field.key] = `${field.label} is required`;
        else params[field.key] = 0;
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) errors[field.key] = `${field.label} must be a number of zero or more`;
      else params[field.key] = num;
      return;
    }
    if (isBlank(raw)) params[field.key] = field.nullable ? null : '';
    else params[field.key] = String(raw).slice(0, 80);
  });
  [
    ['minimumDeposit', 'maximumDeposit'],
    ['minimumRate', 'maximumRate'],
    ['minimumStake', 'maximumStake'],
  ].forEach(([minKey, maxKey]) => {
    if (params[minKey] != null && params[maxKey] != null && Number(params[maxKey]) < Number(params[minKey])) {
      errors[maxKey] = 'Maximum must be greater than or equal to minimum';
    }
  });
  if (params.calculationPercentage != null && params.calculationPercentage > 100) {
    errors.calculationPercentage = 'Calculation percentage cannot be more than 100';
  }
  return { errors, params: Object.keys(errors).length ? null : params };
}

function parsePayload(raw) {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch (_) {
    return {};
  }
}

async function accountFor(db, username) {
  const [rows] = await db.execute(
    'SELECT username, is_active, effective_from FROM local_wagering_accounts WHERE username = ? LIMIT 1',
    [username]
  );
  return rows[0] || null;
}

function actionFor(account) {
  if (!account) return 'REGISTER';
  return Number(account.is_active) ? 'RULES' : 'ACTIVATE';
}

async function seedRules(db, username) {
  const [existing] = await db.execute(
    'SELECT id FROM local_wagering_rules WHERE username = ? LIMIT 1',
    [username]
  );
  if (existing.length) return;
  for (const type of RULE_TYPES) {
    await db.execute(
      'INSERT INTO local_wagering_rules (id, username, rule_type, is_active, payload) VALUES (?, ?, ?, 1, ?)',
      [newId('wr'), username, type, JSON.stringify(blankRule(type))]
    );
  }
}

async function lookupOptions(name) {
  if (name === 'gameTypes') {
    return GAME_TYPES.map((text) => ({ value: text, text }));
  }
  if (name === 'sports') {
    try {
      const db = await getPool();
      const [rows] = await db.execute(
        `SELECT code, name FROM local_sports WHERE status = 'Active' OR status IS NULL ORDER BY sort_order, name`
      );
      if (rows.length) {
        return rows.map((row) => ({ value: String(row.code || row.name), text: row.name || row.code }));
      }
    } catch (_) {}
    return ['Cricket', 'Football', 'Tennis', 'Horse Racing', 'Greyhound Racing', 'Basketball', 'Table Tennis'].map(
      (text) => ({ value: text, text })
    );
  }
  if (name === 'casinos') {
    const { gidsForCasinoTab } = require('./casino');
    const gids = gidsForCasinoTab(35) || [];
    return gids.map((gid) => ({ value: gid, text: gid }));
  }
  return [];
}

function pagePayload(account, actor) {
  return {
    status: 200,
    action: actionFor(account),
    username: actor.username,
    currencyCode: 'INR',
    effectiveFrom: account?.effective_from || null,
    ruleTypes: RULE_TYPES,
    definitions: RULE_FIELDS,
  };
}

async function handleLocalWagering(req, res, reqPath) {
  await ensureSchema();
  const actor = await loadSessionUser(req, {});
  if (!actor || !isStaffRole(actor.role, actor.username)) {
    return sendJson(res, 200, { status: 401, msg: 'Please login again' });
  }

  let key = '';
  try {
    key = decodeURIComponent(reqPath.replace(/^\/local\/wagering\/?/, '')).replace(/\/+$/, '');
  } catch (_) {
    return sendJson(res, 400, { status: 400, msg: 'Invalid wagering request' });
  }
  if (!key || key.includes('..') || key.includes('\\')) {
    return sendJson(res, 400, { status: 400, msg: 'Invalid wagering request' });
  }

  const db = await getPool();
  const username = actor.username;

  if (key === 'pageload' && req.method === 'GET') {
    return sendJson(res, 200, pagePayload(await accountFor(db, username), actor));
  }

  if (key.startsWith('lookups/') && req.method === 'GET') {
    const name = key.slice('lookups/'.length);
    if (!['sports', 'gameTypes', 'casinos'].includes(name)) {
      return sendJson(res, 400, { status: 400, msg: 'Unknown lookup' });
    }
    return sendJson(res, 200, { status: 200, options: await lookupOptions(name) });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { status: 405, msg: 'Method not allowed' });
  }

  let body = {};
  try {
    body = await readBody(req);
  } catch (err) {
    return sendJson(res, 400, { status: 400, msg: publicError(err, 'Invalid request') });
  }

  if (key === 'register') {
    const existing = await accountFor(db, username);
    if (!existing) {
      await db.execute(
        'INSERT INTO local_wagering_accounts (username, is_active, effective_from) VALUES (?, 1, NOW())',
        [username]
      );
      await seedRules(db, username);
    } else if (!Number(existing.is_active)) {
      await db.execute('UPDATE local_wagering_accounts SET is_active = 1 WHERE username = ?', [username]);
    }
    return sendJson(res, 200, { status: 200, msg: 'Wagering registered', ...pagePayload(await accountFor(db, username), actor) });
  }

  if (key === 'activate') {
    const existing = await accountFor(db, username);
    if (!existing) return sendJson(res, 200, { status: 400, msg: 'Register wagering before changing its status' });
    const isActive = body.isActive === true || body.isActive === 1 || body.isActive === '1' || body.isActive === 'true';
    await db.execute('UPDATE local_wagering_accounts SET is_active = ? WHERE username = ?', [isActive ? 1 : 0, username]);
    return sendJson(res, 200, {
      status: 200,
      msg: isActive ? 'Wagering activated' : 'Wagering deactivated',
      ...pagePayload(await accountFor(db, username), actor),
    });
  }

  if (key === 'rules') {
    const ruleType = String(body.ruleType || '');
    if (!RULE_FIELDS[ruleType]) return sendJson(res, 200, { status: 400, msg: 'Unknown rule type' });
    const includeInactive = body.includeInactive === true || body.includeInactive === 1 || body.includeInactive === '1';
    const [rows] = await db.execute(
      `SELECT id, is_active, payload, updatedAt FROM local_wagering_rules
       WHERE username = ? AND rule_type = ? ${includeInactive ? '' : 'AND is_active = 1'}
       ORDER BY updatedAt DESC`,
      [username, ruleType]
    );
    const account = await accountFor(db, username);
    return sendJson(res, 200, {
      status: 200,
      rows: rows.map((row) => ({
        id: row.id,
        isActive: Boolean(Number(row.is_active)),
        ...parsePayload(row.payload),
      })),
      user: account
        ? { username, currencyCode: 'INR', effectiveFrom: account.effective_from, ruleName: RULE_FIELDS[ruleType].label }
        : null,
    });
  }

  if (key === 'rule') {
    const ruleType = String(body.ruleType || '');
    const ruleId = String(body.id || '');
    if (!RULE_FIELDS[ruleType] || !ruleId) {
      return sendJson(res, 200, { status: 400, msg: 'Rule not found' });
    }
    const checked = validateRule(ruleType, body);
    if (!checked.params) return sendJson(res, 200, { status: 400, msg: 'Check the highlighted fields', errors: checked.errors });
    const [rows] = await db.execute(
      'SELECT id FROM local_wagering_rules WHERE id = ? AND username = ? AND rule_type = ? LIMIT 1',
      [ruleId, username, ruleType]
    );
    if (!rows.length) return sendJson(res, 200, { status: 400, msg: 'Rule not found' });
    await db.execute('UPDATE local_wagering_rules SET payload = ? WHERE id = ? AND username = ?', [
      JSON.stringify(checked.params),
      ruleId,
      username,
    ]);
    return sendJson(res, 200, { status: 200, msg: 'Rule saved' });
  }

  if (key === 'rule-status') {
    const ruleType = String(body.ruleType || '');
    const ruleId = String(body.ruleId || '');
    if (!RULE_FIELDS[ruleType] || !ruleId) return sendJson(res, 200, { status: 400, msg: 'Rule not found' });
    const isActive = body.isActive === true || body.isActive === 1 || body.isActive === '1';
    const [result] = await db.execute(
      'UPDATE local_wagering_rules SET is_active = ? WHERE id = ? AND username = ? AND rule_type = ?',
      [isActive ? 1 : 0, ruleId, username, ruleType]
    );
    if (!result.affectedRows) return sendJson(res, 200, { status: 400, msg: 'Rule not found' });
    return sendJson(res, 200, { status: 200, msg: isActive ? 'Rule activated' : 'Rule deactivated' });
  }

  return sendJson(res, 404, { status: 404, msg: 'Unknown wagering request' });
}

function buildWageringPageScript() {
  let version = '1';
  try {
    version = String(Math.floor(fs.statSync(path.join(__dirname, '..', 'public', 'js', 'withdraw-wagering-page.js')).mtimeMs));
  } catch (_) {}
  return `<script id="withdrawWageringPage" src="/js/withdraw-wagering-page.js?v=${version}"></script>`;
}

module.exports = {
  RULE_TYPES,
  RULE_FIELDS,
  validateRule,
  handleLocalWagering,
  buildWageringPageScript,
};
