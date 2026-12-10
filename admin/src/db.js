const { getPool: getSharedPool } = require('../../lib/mysql');

function getPool() {
  const pool = getSharedPool();
  if (!pool) {
    const err = new Error('Database is not configured');
    err.code = 'DB_NOT_CONFIGURED';
    throw err;
  }
  return pool;
}

async function ping() {
  const db = getPool();
  await db.query('SELECT 1');
}

module.exports = { getPool, ping };
