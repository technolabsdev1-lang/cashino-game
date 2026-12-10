const crypto = require('crypto');
const { getPool } = require('../admin/src/db');
const { clientIp } = require('./security');
const { ensureLoginLogColumns } = require('../admin/src/settings-schema');
const { lookupPlace } = require('./ip-place');

// One row per login (and other recorded actions): username, IP, city, country.
// Lookup failure still stores the IP. The password is never written.
async function recordActivity(req, username, action = 'login') {
  const name = String(username || '').trim().slice(0, 100);
  if (!name) return;
  try {
    await ensureLoginLogColumns();
    const db = await getPool();
    const ip = clientIp(req).slice(0, 80);
    const place = await Promise.race([
      lookupPlace(ip),
      new Promise((resolve) =>
        setTimeout(() => resolve({ query: ip, city: '', country: '', mobile: false }), 1800)
      ),
    ]);
    const userAgent = String((req && req.headers && req.headers['user-agent']) || '').slice(0, 255);
    const id = `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    await db.execute(
      `INSERT INTO local_client_logs (id, username, ip, city, country, action, user_agent, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        name,
        ip,
        String(place.city || '').slice(0, 80),
        String(place.country || '').slice(0, 80),
        String(action || 'login').slice(0, 80),
        userAgent,
      ]
    );
  } catch (_) {}
}

module.exports = { recordActivity };
