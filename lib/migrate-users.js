const { getPool } = require('./mysql');

const USER_COLUMNS = [
  { name: 'isDemo', sql: 'TINYINT(1) NOT NULL DEFAULT 0' },
  { name: 'exposureLimit', sql: 'DECIMAL(18,2) NOT NULL DEFAULT 0' },
  { name: 'parentid', sql: 'VARCHAR(64) NULL' },
  { name: 'profit_loss', sql: 'DECIMAL(18,2) NOT NULL DEFAULT 0' },
];

async function ensureUsersColumns() {
  const pool = getPool();
  if (!pool) return { added: [], existing: [] };

  const [cols] = await pool.query('SHOW COLUMNS FROM users');
  const existing = new Set(cols.map((col) => col.Field));
  const added = [];

  for (const column of USER_COLUMNS) {
    if (existing.has(column.name)) continue;
    await pool.query(`ALTER TABLE users ADD COLUMN ${column.name} ${column.sql}`);
    added.push(column.name);
  }

  if (existing.has('isDemo') || added.includes('isDemo')) {
    await pool.query(
      `UPDATE users SET isDemo = 1
       WHERE LOWER(username) IN ('demo', 'demouser')
          OR id LIKE 'demoip_%'
          OR IFNULL(notes, '') LIKE 'demo-ip:%'
          OR LOWER(username) REGEXP '^demo[0-9a-f]{8}$'`
    );
  }

  return { added, existing: [...existing] };
}

module.exports = { ensureUsersColumns };
