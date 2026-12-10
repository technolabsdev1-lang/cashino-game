const fs = require('fs');
const path = require('path');

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));
loadEnvFile(path.join(ROOT_DIR, '..', 'adminallpanel', '.env'));

const REMOTE_GAME_API = process.env.REMOTE_GAME_API || '';
const REMOTE_ORIGIN = process.env.REMOTE_ORIGIN || '';
const REMOTE_REFERER = process.env.REMOTE_REFERER || (REMOTE_ORIGIN ? `${REMOTE_ORIGIN}/` : '');

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  ROOT_DIR,
  PUBLIC_DIR,
  AES_KEY: process.env.AES_KEY || process.env.ENC_KEY || 'z8uEAb-aN5QE6xY35P736SKwxi4cd9dYPjhw',
  FRONT_GETTV_URL: process.env.FRONT_GETTV_URL || 'https://allpanelex.site/api/front/gettv',
  FRONT_API_BASE: process.env.FRONT_API_BASE || (REMOTE_ORIGIN ? `${String(REMOTE_ORIGIN).replace(/\/$/, '')}/api` : ''),
  REMOTE_FRONT_TOKEN: process.env.REMOTE_FRONT_TOKEN || '',
  REMOTE_FRONT_FINGERPRINT: process.env.REMOTE_FRONT_FINGERPRINT || '',
  REMOTE_FRONT_USER: process.env.REMOTE_FRONT_USER || '',
  REMOTE_FRONT_PASS: process.env.REMOTE_FRONT_PASS || '',
  SPORT_TV_EMBED: process.env.SPORT_TV_EMBED || '',
  SPORT_TV_EMBED_FALLBACK: process.env.SPORT_TV_EMBED_FALLBACK || '',
  REMOTE_GAME_API,
  REMOTE_ENCRYPT_KEY: process.env.REMOTE_ENCRYPT_KEY || '',
  REMOTE_ORIGIN,
  REMOTE_REFERER,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME || 'secure_auth_bot',
  CASINO_LAUNCH_URL: process.env.CASINO_LAUNCH_URL || '',
  CASINO_PLAYER_FALLBACK: process.env.CASINO_PLAYER_FALLBACK || '',
  MAX_CACHE_FILE_SIZE: 15 * 1024 * 1024,
  DB: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USERNAME || '',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_DATABASE || '',
  },
  ALLAPISTORE: {
    BASE_URL: process.env.ALLAPISTORE_BASE_URL || 'https://allapistore.shop',
    API_KEY: process.env.ALLAPISTORE_API_KEY || 'gcloud_live_pk_phbjlcom_vacr7qhb45',
    SECRET_KEY: process.env.ALLAPISTORE_SECRET_KEY || 'gcloud_sec_phbjlcom_hvupwqaah6',
    OPERATOR_ID: process.env.ALLAPISTORE_OPERATOR_ID || '#OP-746398',
    USERNAME: process.env.ALLAPISTORE_USERNAME || 'phbjl.com',
    CURRENCY: process.env.ALLAPISTORE_CURRENCY || 'INR',
  },
  OXENTECH: {
    API_URL: process.env.OXENTECH_API_URL || 'https://api.oxentech.asia',
    RESELLER_ID: Number(process.env.OXENTECH_RESELLER_ID || 241),
    MODE: process.env.OXENTECH_MODE || 'seamless',
    CURRENCY: process.env.OXENTECH_CURRENCY || 'INR',
  },
};
