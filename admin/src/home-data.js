const { getPool } = require('./db');
const { proxyGameApi } = require('./gameProxy');
const { loadTreeData } = require('./sports');

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function formatTime(value) {
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function mapFixtureRow(row) {
  if (!row || typeof row !== 'object') return null;
  const eid = Number(row.eid || row.gmid || row.gid || row.eventId || 0);
  const ename = String(row.ename || row.gname || row.name || row.matchName || '').trim();
  if (!eid || !ename) return null;
  return {
    sportid: Number(row.sportid || row.etid || row.sid || 4) || 4,
    eid,
    ename,
    dt: row.dt || row.stime || row.startTime || row.eventTime || '',
    iplay: row.iplay ? 1 : 0,
  };
}

function flattenFixtures(payload, out = [], seen = new Set()) {
  if (!payload) return out;
  if (Array.isArray(payload)) {
    payload.forEach((row) => flattenFixtures(row, out, seen));
    return out;
  }
  if (typeof payload !== 'object') return out;
  const mapped = mapFixtureRow(payload);
  if (mapped && !seen.has(mapped.eid)) {
    seen.add(mapped.eid);
    out.push(mapped);
  }
  ['t1', 't2', 't3', 'data', 'children', 'events'].forEach((key) => {
    if (payload[key]) flattenFixtures(payload[key], out, seen);
  });
  return out;
}

function fixturesFromTree() {
  const out = [];
  const seen = new Set();
  function walk(nodes, parent) {
    if (!Array.isArray(nodes)) return;
    nodes.forEach((node) => {
      if (node && Array.isArray(node.children) && node.children.length) {
        walk(node.children, node);
        return;
      }
      const mapped = mapFixtureRow({
        sportid: node?.etid || node?.sportid || parent?.etid || parent?.cid || 4,
        eid: node?.eid || node?.gmid || node?.gid,
        ename: node?.ename || node?.gname || node?.name,
        dt: node?.dt || node?.stime || node?.startTime || '',
        iplay: node?.iplay,
      });
      if (mapped && !seen.has(mapped.eid)) {
        seen.add(mapped.eid);
        out.push(mapped);
      }
    });
  }
  try {
    walk(loadTreeData());
  } catch (_) {}
  return out;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function handleFixtureData2() {
  let rows = [];
  try {
    const remote = await withTimeout(proxyGameApi('fixturedata2', {}, {}), 8000);
    rows = flattenFixtures(remote);
  } catch (_) {
    rows = [];
  }
  if (!rows.length) {
    rows = fixturesFromTree();
  }
  return {
    status: 200,
    success: true,
    msg: 'Success',
    data: rows.slice(0, 80),
  };
}

async function handleWinners() {
  const db = await getPool();
  const winners = [];

  try {
    const [bets] = await db.execute(
      `SELECT username, pnl, potentialWin, stake, matchName, updatedAt, createdAt
       FROM bets
       WHERE LOWER(COALESCE(status,'')) = 'won'
       ORDER BY COALESCE(updatedAt, createdAt) DESC
       LIMIT 40`
    );
    bets.forEach((row) => {
      const winamount = round2(Number(row.pnl) > 0 ? row.pnl : row.potentialWin || row.stake || 0);
      if (winamount <= 0) return;
      winners.push({
        username: String(row.username || 'user'),
        time: formatTime(row.updatedAt || row.createdAt),
        winamount,
        gname: String(row.matchName || 'Game'),
      });
    });
  } catch (_) {}

  if (winners.length < 10) {
    try {
      const [txs] = await db.execute(
        `SELECT username, amount, remarks, createdAt
         FROM transactions
         WHERE LOWER(COALESCE(type,'')) = 'win'
         ORDER BY createdAt DESC
         LIMIT 40`
      );
      txs.forEach((row) => {
        const winamount = round2(row.amount);
        if (winamount <= 0) return;
        winners.push({
          username: String(row.username || 'user'),
          time: formatTime(row.createdAt),
          winamount,
          gname: String(row.remarks || 'Win').slice(0, 80),
        });
      });
    } catch (_) {}
  }

  const seen = new Set();
  const t1 = [];
  for (const row of winners) {
    const key = `${row.username}|${row.time}|${row.winamount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    t1.push(row);
    if (t1.length >= 30) break;
  }

  return {
    status: 200,
    success: true,
    msg: 'success',
    data: { t1 },
  };
}

module.exports = { handleWinners, handleFixtureData2 };
