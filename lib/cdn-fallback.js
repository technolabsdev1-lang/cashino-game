const fs = require('fs');
const path = require('path');
const https = require('https');
const { PUBLIC_DIR } = require('../config');
const { aliasToPublic, forgetExistingFile } = require('./static');

const MAX_CDN_FILE_SIZE = 8 * 1024 * 1024;
const ALLOWED_EXT = /\.(js|css|json|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|otf|mp4|webm|mp3|wav)$/i;
const inFlight = new Map();

function localCachePath(pathname) {
  const clean = pathname.replace(/^\/+/, '');
  const aliased = aliasToPublic(clean);
  const relative = aliased !== null ? aliased : clean;
  const dest = path.resolve(PUBLIC_DIR, relative);
  const rel = path.relative(PUBLIC_DIR, dest);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return dest;
}

function fetchRemote(url, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: '*/*',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          fetchRemote(res.headers.location, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('CDN status ' + res.statusCode));
          return;
        }

        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_CDN_FILE_SIZE) {
            res.destroy();
            reject(new Error('CDN file too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );

    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy();
      reject(new Error('CDN timeout'));
    });
  });
}

async function fetchAndCacheCdnAsset(pathname) {
  if (!ALLOWED_EXT.test(pathname)) return null;

  const dest = localCachePath(pathname);
  if (!dest) return null;

  if (fs.existsSync(dest) && fs.statSync(dest).isFile()) {
    forgetExistingFile(dest);
    return dest;
  }

  if (inFlight.has(dest)) return inFlight.get(dest);

  const job = (async () => {
    try {
      const remoteUrl = 'https://' + pathname.replace(/^\/+/, '');
      const buffer = await fetchRemote(remoteUrl);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buffer);
      forgetExistingFile(dest);
      return dest;
    } catch (err) {
      console.error('CDN cache miss', pathname, err.message);
      return null;
    }
  })();

  inFlight.set(dest, job);
  try {
    return await job;
  } finally {
    inFlight.delete(dest);
  }
}

module.exports = { fetchAndCacheCdnAsset };
