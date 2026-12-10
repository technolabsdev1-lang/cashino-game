const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SHARED_PUBLIC_DIR = path.join(ROOT_DIR, '..', 'public');
const SITE_DIR = path.join(ROOT_DIR, 'www.allpanel777.now');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const PORT = Number(process.env.PORT || 3000);
const ENC_KEY = process.env.ENC_KEY || '';
const REMOTE_GAME_API = process.env.REMOTE_GAME_API || '';
const REMOTE_ENCRYPT_KEY = process.env.REMOTE_ENCRYPT_KEY || '';
const REMOTE_ORIGIN = process.env.REMOTE_ORIGIN || '';
const REMOTE_REFERER = process.env.REMOTE_REFERER || `${REMOTE_ORIGIN}/admin`;
const CASINO_PLAYER_FALLBACK = process.env.CASINO_PLAYER_FALLBACK || '';

const DB = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USERNAME || '',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_DATABASE || '',
};

const {
  FULL_PCODE,
  DOWNLINE_PCODE,
  PANEL_USER_TYPES,
  normalizeRole,
  isStaffRole,
  isPanelRole,
  isPlayerRole,
  pcodeForRole,
  panelLvlForRole,
  createableUserTypes,
  roleFromLvlno,
} = require('../../lib/roles');

const PRIVILEGE_TO_PCODE = {
  dashboard: 'dashboard',
  marketAnalysis: 'ma',
  users: 'ulist',
  insertUser: 'uinsert',
  createAccount: 'uinsert',
  bank: 'bank',
  accountStatement: 'raccst',
  profitLoss: 'reportpl',
  currentBets: 'reportcb',
  userHistory: 'reportuh',
  casinoResult: 'casinores',
  liveCasinoReport: 'lcasinores',
  withdrawRequests: 'withdraw',
  depositRequests: 'depo',
  assignAgent: 'agassign',
  commissionReport: 'cpnrpt',
  turnover: 'reporttu',
  clientProfitLoss: 'totpl',
  inactiveUsers: 'ulock',
  blockMarket: 'block',
  onlineDepositWithdraw: 'bank',
};

const ROLE_LEVEL = {
  owner: 100,
  admin: 90,
  superadmin: 90,
  subadmin: 70,
  supermaster: 60,
  master: 50,
  agent: 40,
  user: 10,
};

const ROLE_UTYPE = {
  owner: 'Admin',
  admin: 'Admin',
  superadmin: 'Super Admin',
  subadmin: 'Sub Admin',
  supermaster: 'Super Master',
  master: 'Master',
  agent: 'Agent',
  user: 'User',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};

const SEARCH_DIRS = [PUBLIC_DIR, SHARED_PUBLIC_DIR];

// Old scraped CDN URLs → public/{css,js,fonts,images}
const STATIC_ALIASES = [
  ['/wver.sprintstaticdata.com/v238/static/admin/css/', 'css/'],
  ['/wver.sprintstaticdata.com/v238/static/front/plugin/owl/assets/', 'css/'],
  ['/wver.sprintstaticdata.com/v238/static/admin/js/', 'js/'],
  ['/wver.sprintstaticdata.com/v238/static/front/js/', 'js/'],
  ['/wver.sprintstaticdata.com/v238/static/front/plugin/owl/owl.carousel.min.js', 'js/owl.carousel.min.js'],
  ['/wver.sprintstaticdata.com/v238/static/admin/fonts/', 'fonts/'],
  ['/wver.sprintstaticdata.com/v238/static/admin/img/', 'images/'],
  ['/wver.sprintstaticdata.com/v238/static/front/img/fav-icons/a.png', 'images/favicon.png'],
  ['/wver.sprintstaticdata.com/v238/static/front/img/', 'images/'],
  ['/wver.sprintstata.com/v238/static/front/img/', 'images/'],
  ['/wver.sprintstata.com/v238/static/admin/img/', 'images/'],
  ['/wver.sprintstata.com/v238/static/admin/fonts/', 'fonts/'],
  ['/wver.sprintstata.com/v238/static/admin/css/', 'css/'],
  ['/wver.sprintstata.com/v238/static/admin/js/', 'js/'],
  ['/wver.sprintstata.com/v238/static/front/js/', 'js/'],
  ['/wver.sprintstata.com/', 'wver.sprintstaticdata.com/'],
  ['/use.fontawesome.com/releases/v5.7.0/css/all.css', 'css/fontawesome.css'],
  ['/cdnjs.cloudflare.com/ajax/libs/bodymovin/5.5.3/lottie_svg.min.js', 'js/lottie_svg.min.js'],
  ['/code.jquery.com/jquery-3.5.1.min.js', 'js/jquery-3.5.1.min.js'],
  ['/sitethemedata.com/sitethemes/allpanel777.com/admin/theme.css', 'sitethemedata.com/sitethemes/allpanel777.com/front/theme.css'],
  ['/public/img/logo.png', 'images/logo.png'],
  ['/public/img/logo-blue.png', 'images/logo.png'],
  ['/sitethemedata.com/sitethemes/allpanel777.now/front/logo.png', 'sitethemedata.com/sitethemes/allpanel777.com/front/logo.png'],
  ['/sitethemedata.com/sitethemes/allpanel777.now/front/theme.css', 'sitethemedata.com/sitethemes/allpanel777.com/front/theme.css'],
  ['/sitethemedata.com/sitethemes/common/cbanners/', 'sitethemedata.com/sitethemes/common1/front/banners/'],
  ['/sitethemedata.com/common/home-banners/', 'sitethemedata.com/sitethemes/common1/front/banners/'],
  ['/sitethemedata.com/casino_icons/vc/', 'sitethemedata.com/casino_icons/lc/'],
  ['/sitethemedata.com/auth_apk/', 'apk/'],
  ['/sitethemedata.com/apk_data/', 'apk/'],
  ['/sitethemedata.com/apk/', 'apk/'],
  ['/casino_icons/lc/', 'sitethemedata.com/casino_icons/lc/'],
  ['/casino_icons/vc/', 'sitethemedata.com/casino_icons/lc/'],
  ['/casino_icons/other/', 'sitethemedata.com/casino_icons/other/'],
  ['/casino_icons/fantasy/', 'sitethemedata.com/casino_icons/fantasy/'],
  ['/casino_icons/', 'sitethemedata.com/casino_icons/'],
  ['/common/home-banners/', 'sitethemedata.com/sitethemes/common1/front/banners/'],
  ['/common/wel-banner/', 'sitethemedata.com/common/wel-banner/'],
  ['/webfonts/', 'fonts/'],
  ['/img/', 'images/'],
];

module.exports = {
  ROOT_DIR,
  PUBLIC_DIR,
  SHARED_PUBLIC_DIR,
  SITE_DIR,
  DATA_DIR,
  STATIC_ALIASES,
  PORT,
  ENC_KEY,
  REMOTE_GAME_API,
  REMOTE_ENCRYPT_KEY,
  REMOTE_ORIGIN,
  REMOTE_REFERER,
  CASINO_PLAYER_FALLBACK,
  DB,
  FULL_PCODE,
  PRIVILEGE_TO_PCODE,
  ROLE_LEVEL,
  ROLE_UTYPE,
  normalizeRole,
  isStaffRole,
  isPanelRole,
  isPlayerRole,
  pcodeForRole,
  PANEL_USER_TYPES,
  panelLvlForRole,
  createableUserTypes,
  roleFromLvlno,
  DOWNLINE_PCODE,
  MIME_TYPES,
  SEARCH_DIRS,
};
