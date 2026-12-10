const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'odds-cache.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const mem = new Map();
let diskWriteTimer = null;
let diskDirty = false;

function readDisk() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return {};
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8') || '{}') || {};
  } catch (_) {
    return {};
  }
}

function scheduleDiskWrite() {
  diskDirty = true;
  if (diskWriteTimer) return;
  diskWriteTimer = setTimeout(() => {
    diskWriteTimer = null;
    if (!diskDirty) return;
    diskDirty = false;
    try {
      const dir = path.dirname(CACHE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const map = {};
      const now = Date.now();
      for (const [k, row] of mem) {
        if (row && row.data != null && now - Number(row.at || 0) <= TTL_MS) {
          map[k] = { data: row.data, at: row.at };
        }
      }
      fs.writeFileSync(CACHE_FILE, JSON.stringify(map));
    } catch (err) {
      console.warn('[odds-cache] write failed:', err.message);
    }
  }, 1500);
}

function cacheKey(kind, key) {
  return `${String(kind || 'gamedata')}:${String(key || 'home')}`;
}

function getCachedOddsEntry(kind, key) {
  const k = cacheKey(kind, key);
  let row = mem.get(k);
  if (!row || row.data == null) {
    const disk = readDisk()[k];
    if (disk && disk.data != null) {
      row = { data: disk.data, at: Number(disk.at || 0) };
      mem.set(k, row);
    }
  }
  if (!row || row.data == null) return null;
  if (Date.now() - Number(row.at || 0) > TTL_MS) {
    mem.delete(k);
    return null;
  }
  return row;
}

function getCachedOdds(kind, key) {
  const row = getCachedOddsEntry(kind, key);
  return row ? row.data : null;
}

/** Age of cached entry in ms, or null if missing. */
function getCachedOddsAge(kind, key) {
  const row = getCachedOddsEntry(kind, key);
  if (!row) return null;
  return Math.max(0, Date.now() - Number(row.at || 0));
}

function setCachedOdds(kind, key, data) {
  if (data == null) return;
  const k = cacheKey(kind, key);
  mem.set(k, { data, at: Date.now() });
  if (mem.size > 500) {
    const now = Date.now();
    for (const [mk, row] of mem) {
      if (now - Number(row.at || 0) > TTL_MS) mem.delete(mk);
    }
  }
  scheduleDiskWrite();
}

module.exports = { getCachedOdds, setCachedOdds, getCachedOddsAge, getCachedOddsEntry, CACHE_FILE };
