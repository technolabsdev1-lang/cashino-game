const cache = new Map();
const CACHE_LIMIT = 400;

function cleanIp(ip) {
  return String(ip || '').trim().replace(/^::ffff:/, '').slice(0, 80);
}

function isPrivateIp(ip) {
  const value = cleanIp(ip);
  if (!value || value === 'unknown' || value === '::1' || value === 'localhost') return true;
  if (/^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value)) return true;
  if (/^(fc|fd|fe80)/i.test(value)) return true;
  return false;
}

function firstPlace(tasks, timeoutMs) {
  return new Promise((resolve) => {
    let open = tasks.length;
    let finished = false;
    const finish = (place) => {
      if (finished) return;
      if (place && place.city) {
        finished = true;
        resolve(place);
        return;
      }
      open -= 1;
      if (open <= 0) {
        finished = true;
        resolve(null);
      }
    };
    setTimeout(() => {
      if (!finished) {
        finished = true;
        resolve(null);
      }
    }, timeoutMs);
    for (const task of tasks) {
      Promise.resolve()
        .then(task)
        .then((place) => finish(place))
        .catch(() => finish(null));
    }
  });
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// City and country for an IP. Private addresses stay on this machine.
// A failed lookup returns blank city so login can still be stored.
async function lookupPlace(ip) {
  const query = cleanIp(ip);
  if (isPrivateIp(query)) {
    return { query, city: 'Local', country: '', mobile: false };
  }
  if (cache.has(query)) return cache.get(query);

  const place = await firstPlace(
    [
      async () => {
        const ipApi = await fetchJson(
          `http://ip-api.com/json/${encodeURIComponent(query)}?fields=status,country,city,mobile,query`,
          1500
        );
        if (!ipApi || ipApi.status !== 'success') return null;
        return {
          query: ipApi.query || query,
          city: ipApi.city || '',
          country: ipApi.country || '',
          mobile: Boolean(ipApi.mobile),
        };
      },
      async () => {
        const who = await fetchJson(`https://ipwho.is/${encodeURIComponent(query)}`, 1500);
        if (!who || !who.success) return null;
        return { query, city: who.city || '', country: who.country || '', mobile: false };
      },
    ],
    1500
  );

  if (!place) return { query, city: '', country: '', mobile: false };
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(query, place);
  return place;
}

module.exports = { lookupPlace, isPrivateIp, cleanIp };
