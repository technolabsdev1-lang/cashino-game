function parseData(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw) || {};
  } catch (_) {
    return {};
  }
}

/**
 * Every chip transfer belongs to one of two ledgers, as on the reference panel:
 * - credit: Account List D/W, Credit Activity, opening chips, Super Admin self-credit
 * - pts: Bank page transfers, gateway requests, and the part of a withdrawal
 *   that goes beyond the account's credit reference
 * Rows written before the split carry no tag and are credit transfers.
 */
function transferLedger(row) {
  const tagged = String(parseData(row.data).ledger || '').toLowerCase();
  if (tagged === 'pts' || tagged === 'credit') return tagged;
  if (row.fromUser === 'gateway' || row.toUser === 'gateway') return 'pts';
  return 'credit';
}

/**
 * How a transfer row looks from `account`: "upper" when the account itself was
 * credited or debited by someone above it, "down" when the account moved chips
 * to or from someone below it. Amounts are signed from the account's side.
 */
function transferView(row, account) {
  const name = String(account || '').toLowerCase();
  const owner = String(row.username || '').toLowerCase();
  const inbound = String(row.type || '').toLowerCase() === 'deposit';
  const amount = Number(row.amount || 0);
  if (owner === name) {
    return {
      side: 'upper',
      amount: inbound ? amount : -amount,
      other: String((inbound ? row.fromUser : row.toUser) || ''),
    };
  }
  const counterparty = String((inbound ? row.fromUser : row.toUser) || '').toLowerCase();
  if (counterparty === name) {
    return { side: 'down', amount: inbound ? -amount : amount, other: String(row.username || '') };
  }
  return null;
}

/**
 * When the book was restarted with scripts/ledger-start.js, as 'YYYY-MM-DD HH:MM:SS'.
 * Each account's balance at that moment is its opening credit; transfers and
 * settled bets up to then are left out. Null when the book was never restarted.
 */
async function ledgerStart(db) {
  try {
    const [rows] = await db.query(
      "SELECT DATE_FORMAT(MAX(createdAt), '%Y-%m-%d %H:%i:%s') AS at FROM ledger_openings"
    );
    return (rows[0] && rows[0].at) || null;
  } catch (err) {
    if (err && err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

/** Opening balances by lower-cased username. */
async function openingBalances(db, names) {
  const balances = new Map();
  if (!names.length) return balances;
  const [rows] = await db.query('SELECT username, balance FROM ledger_openings WHERE username IN (?)', [names]);
  rows.forEach((row) => balances.set(String(row.username).toLowerCase(), Number(row.balance || 0)));
  return balances;
}

async function loadAccountTransfers(db, account) {
  const start = await ledgerStart(db);
  const [rows] = await db.execute(
    `SELECT id, username, fromUser, toUser, type, amount, remarks, data, createdAt
     FROM transactions
     WHERE type IN ('deposit', 'withdraw', 'withdrawal') AND (username = ? OR fromUser = ? OR toUser = ?)
       ${start ? 'AND createdAt > ?' : ''}
     ORDER BY createdAt ASC, id ASC`,
    start ? [account, account, account, start] : [account, account, account]
  );
  if (!start) return rows;
  const opening = (await openingBalances(db, [account])).get(String(account).toLowerCase());
  if (!opening) return rows;
  return [{
    id: 'opening',
    username: account,
    fromUser: '',
    toUser: account,
    type: 'deposit',
    amount: opening,
    remarks: 'Opening balance',
    data: { ledger: 'credit' },
    createdAt: new Date(start.replace(' ', 'T')),
  }, ...rows];
}

/** Net Upper and Down totals of one ledger for one account. */
async function ledgerTotals(db, account, ledger) {
  const totals = { upper: 0, down: 0 };
  (await loadAccountTransfers(db, account)).forEach((row) => {
    if (transferLedger(row) !== ledger) return;
    const view = transferView(row, account);
    if (view) totals[view.side] += view.amount;
  });
  return totals;
}

module.exports = {
  transferLedger,
  transferView,
  ledgerStart,
  openingBalances,
  loadAccountTransfers,
  ledgerTotals,
};
