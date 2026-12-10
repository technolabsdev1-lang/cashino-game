#!/usr/bin/env node
/**
 * Restarts the admin dashboard book from now without deleting any history.
 * Every account's current balance is saved in ledger_openings as its opening
 * credit; from then on Credit, Upper, Down and Settlement only count new
 * transfers and settled bets. Run once per server: node scripts/ledger-start.js
 */
process.chdir(require('path').resolve(__dirname, '..'));
const { getPool } = require('../admin/src/db');

async function main() {
  const db = getPool();
  await db.query(
    `CREATE TABLE IF NOT EXISTS ledger_openings (
       username VARCHAR(191) NOT NULL PRIMARY KEY,
       balance DECIMAL(20, 2) NOT NULL DEFAULT 0,
       createdAt DATETIME NOT NULL
     )`
  );
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[existing]] = await conn.query('SELECT COUNT(*) AS n, MAX(createdAt) AS at FROM ledger_openings');
    if (Number(existing.n) > 0) {
      await conn.rollback();
      console.log(`Book already restarted at ${existing.at}; nothing changed.`);
      return;
    }
    // The share lock holds back transfers and settlements until the snapshot is
    // saved, and the commit waits for the next second so anything written after
    // the snapshot is stamped later than the start time.
    const [users] = await conn.query('SELECT username, balance FROM users FOR SHARE');
    const [[now]] = await conn.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS at");
    const values = users.map((u) => [u.username, Number(u.balance || 0), now.at]);
    if (values.length) {
      await conn.query('INSERT INTO ledger_openings (username, balance, createdAt) VALUES ?', [values]);
    }
    await conn.query('SELECT SLEEP(1.1)');
    await conn.commit();
    const total = values.reduce((sum, v) => sum + v[1], 0);
    console.log(`Book restarted at ${now.at}: ${values.length} accounts, total opening balance ${total.toFixed(2)}.`);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
