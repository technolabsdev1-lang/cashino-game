const bcrypt = require('bcryptjs');

function isBcryptHash(value) {
  return /^\$2[aby]\$/.test(String(value || ''));
}

// Compare the code typed on a transfer with the signed-in account's own
// transaction password. An empty stored password does not count as a match.
async function transactionPasswordMatches(db, actor, supplied) {
  if (!actor || !actor.id) return false;
  const [rows] = await db.execute('SELECT txPassword FROM users WHERE id = ? LIMIT 1', [
    String(actor.id),
  ]);
  const stored = String((rows[0] && rows[0].txPassword) || '').trim();
  const value = String(supplied || '').trim();
  if (!stored || !value) return false;
  if (isBcryptHash(stored)) {
    try {
      return bcrypt.compareSync(value, stored);
    } catch (_) {
      return false;
    }
  }
  return stored === value;
}

function transactionPasswordError(supplied) {
  return String(supplied || '').trim()
    ? 'Transaction code is incorrect'
    : 'Transaction code is required';
}

module.exports = {
  transactionPasswordMatches,
  transactionPasswordError,
};
