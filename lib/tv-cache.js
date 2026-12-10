const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'tv-cache.json');
const TTL_MS = 6 * 60 * 60 * 1000; // 6h — livestream tokens rotate; refresh from demo when empty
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
      for (const [id, row] of mem) {
        if (row && row.url && now - Number(row.at || 0) <= TTL_MS) {
          map[id] = { url: row.url, at: row.at };
        }
      }
      fs.writeFileSync(CACHE_FILE, JSON.stringify(map));
    } catch (err) {
      console.warn('[tv-cache] write failed:', err.message);
    }
  }, 1000);
}

function getCachedTvUrl(gmid) {
  const id = String(gmid || '').trim();
  if (!id) return '';
  let row = mem.get(id);
  if (!row || !row.url) {
    const disk = readDisk()[id];
    if (disk && disk.url) {
      row = { url: String(disk.url), at: Number(disk.at || 0) };
      mem.set(id, row);
    }
  }
  if (!row || !row.url) return '';
  if (Date.now() - Number(row.at || 0) > TTL_MS) {
    mem.delete(id);
    return '';
  }
  return String(row.url);
}

function setCachedTvUrl(gmid, url) {
  const id = String(gmid || '').trim();
  const stream = String(url || '').trim();
  if (!id || !/^https?:\/\//i.test(stream)) return;
  mem.set(id, { url: stream, at: Date.now() });
  scheduleDiskWrite();
}

module.exports = { getCachedTvUrl, setCachedTvUrl, CACHE_FILE };
