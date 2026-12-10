const { encryptPayload } = require('./crypto');
const { MAX_BODY_BYTES } = require('./security');
const { stripRemoteApiLeak, scrubClientValue } = require('./hide-remote');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.code = 'LIMIT';
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  if (!res.getHeader('Content-Type')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
  }
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(statusCode);
  res.end(stripRemoteApiLeak(JSON.stringify(scrubClientValue(payload))));
}

function sendEncrypted(res, statusCode, payload) {
  const cleaned = scrubClientValue(payload || {});
  if (!res.getHeader('Content-Type')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
  }
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(statusCode);
  res.end(JSON.stringify({ data: encryptPayload(cleaned) }));
}

function normalizeApiPath(reqPath) {
  return reqPath
    .replace(/^\/api\/admin\/?/, '')
    .replace(/\.html$/i, '')
    .replace(/^\//, '');
}

module.exports = { readBody, sendJson, sendEncrypted, normalizeApiPath };
