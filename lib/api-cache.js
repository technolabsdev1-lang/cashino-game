const store = new Map();

function getCached(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

function setCached(key, value, ttlMs) {
  store.set(key, { value, expiresAt: Date.now() + Math.max(250, ttlMs || 0) });
  if (store.size > 200) {
    const now = Date.now();
    for (const [k, v] of store) {
      if (v.expiresAt <= now) store.delete(k);
    }
  }
  return value;
}

function cachedJson(key, ttlMs, producer) {
  const hit = getCached(key);
  if (hit != null) return Promise.resolve(hit);
  return Promise.resolve()
    .then(() => producer())
    .then((value) => {
      if (value != null) setCached(key, value, ttlMs);
      return value;
    });
}

module.exports = { getCached, setCached, cachedJson };
