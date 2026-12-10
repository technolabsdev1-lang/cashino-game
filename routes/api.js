const fs = require('fs');
const path = require('path');
const db = require('../db');
const { ROOT_DIR } = require('../config');
const { decryptAES } = require('../lib/crypto');
const { isPanelRole, isPlayerRole } = require('../lib/roles');

function unwrapEncryptedFrontBody(body) {
  if (!body || typeof body !== 'object') return body || {};
  const blob = body.data;
  if (typeof blob !== 'string' || !blob.startsWith('U2FsdGVk')) return body;
  const decrypted = decryptAES(blob);
  if (!decrypted) return body;
  try {
    const parsed = JSON.parse(decrypted);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...body, ...parsed };
    }
  } catch (_) {}
  return body;
}
const { sendJsonResponse, sendEncryptedAdminResponse, cookieSecureFlag } = require('../lib/http');
const { REMOTE_ORIGIN } = require('../config');
const { fetchRemoteCasinoLaunch } = require('../lib/remote-launch');
const {
  isOxentechGame,
  resolveOxentechUid,
  launchOxentechGame,
  handleOxentechWebhook,
  getProviders: getSlotProviders,
  getCategories: getSlotCategories,
  getSlotList: getOxSlotList,
  getAviatorList,
  getFantasyList,
  addSlotGame,
} = require('../lib/oxentech');
const {
  fetchCasinoStreamUrl,
  proxyUserCasinoApi,
  localPlayerLaunchUrl,
  resolveSportTv,
  filterCasinoTablesByTab,
  loadCasinoTypeOptions,
  casinoProviderTabList,
  casinoProviderTableList,
} = require('../lib/casino-live');
const { placeUserBet, repeatCasinoBet, settleOpenBetsForUser, settleFromAnyPayload } = require('../lib/settlement');
const {
  handleCurrentBets,
  handleUserBook,
  handleFancyBookData,
  handleCasinoBook,
  handleCasinoResultSoda,
  handleAccountStatement,
} = require('../lib/user-bets');
const { welcomeBannerPayload } = require('../admin/src/banners');
const {
  generateToken,
  isSafeUrlPath,
  isInsideDir,
  isSensitivePath,
  tooManyLogins,
  clearLoginAttempts,
  isValidUsername,
  publicAccount,
  cookieHeader,
} = require('../lib/security');
const {
  generateSecret,
  verifyToken,
  otpauthUrl,
  qrDataUrl,
  totp,
} = require('../lib/totp');
const secureAuth = require('../lib/secure-auth');
const clientSessions = require('../lib/client-sessions');

const sessions = {
  admin: null,
  client: null,
};

const adminSessions = new Map();

const DEMO_START_BALANCE = 1500;

function isDemoAccount(user) {
  if (!user) return false;
  const name = String(user.username || user.uname || '').toLowerCase();
  if (name === 'demouser' || name === 'demo' || /^demo[0-9a-f]{8}$/.test(name)) return true;
  if (String(user.id || '').indexOf('demoip_') === 0) return true;
  return user.isDemo === 1 || user.isDemo === true || user.isDemoUser === true;
}

function publicUsername(user, fallback) {
  if (isDemoAccount(user)) return 'demo';
  return (user && (user.username || user.uname)) || fallback || '';
}

async function resetDemoBalance(user) {
  if (!isDemoAccount(user)) return user;
  // Open bets stay open so a logout cannot wipe a round that has not finished.
  // Settling those bets calls casino and sport result APIs and can take 15-30s.
  // Do that in the background so demo login and logout are not blocked on it.
  const username = user.username || user.uname;
  try {
    const { settleOpenBetsForUser, countOpenBets } = require('../lib/settlement');
    const open = await countOpenBets(username);
    if (open > 0) {
      settleOpenBetsForUser(username)
        .then(async () => {
          const stillOpen = await countOpenBets(username);
          if (stillOpen > 0) return;
          const fresh = (await db.findAccountAsync(username)) || user;
          await db.setAccountBalance(fresh, DEMO_START_BALANCE, { exposure: 0 });
        })
        .catch((err) => {
          console.error('[demo settle before reset]', err.message);
        });
      return (await db.findAccountAsync(username)) || user;
    }
  } catch (err) {
    console.error('[demo settle before reset]', err.message);
  }
  const updated = await db.setAccountBalance(user, DEMO_START_BALANCE, { exposure: 0 });
  return updated || { ...user, balance: DEMO_START_BALANCE, exposure: 0 };
}

async function ensureDemoBalance(user) {
  if (!isDemoAccount(user)) return user;
  const balance = Number(user.balance || 0);
  const exposure = Number(user.exposure || 0);
  if (balance > 0 || exposure > 0) return user;
  return resetDemoBalance(user);
}

// The event page shows the wallet on the left and the open loss on the right,
// as a negative number. A cashout that shrinks that loss does not pay the
// green figure into the wallet.
function clientWallet(balance, exposure) {
  const bal = Math.round(Number(balance || 0) * 100) / 100;
  const locked = Math.round(Math.abs(Number(exposure || 0) || 0) * 100) / 100;
  return {
    balance: bal,
    avail: Math.max(0, Math.round((bal - locked) * 100) / 100),
    exp: locked ? -locked : 0,
  };
}

function isPanelAccount(user) {
  if (!user) return false;
  return isPanelRole(user.role, user.username || user.uname);
}

function isPlayerAccount(user) {
  if (!user) return false;
  if (isPanelAccount(user)) return false;
  return isPlayerRole(user.role, user.username || user.uname) || isDemoAccount(user);
}

function parseCookies(req) {
  const cookies = {};
  String(req.headers.cookie || '').split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx < 1) return;
    cookies[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return cookies;
}

function requestToken(req, parsedBody = {}, cookieName) {
  const cookies = parseCookies(req);
  const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  // Vue / legacy clients send Token (capital T); Node lowercases header names.
  const tokenHeader = String(
    req.headers.token || req.headers.Token || req.headers['x-access-token'] || ''
  ).trim();
  const cookieTok = cookies[cookieName] || '';
  const bodyTok = String(parsedBody.token || '').trim();
  return auth || tokenHeader || cookieTok || bodyTok;
}

function setClientCookies(res, user, token, req) {
  const demo = isDemoAccount(user) ? '1' : '0';
  // Long-lived cookie so refresh keeps the session; idle logout is client-enforced.
  const maxAge = `; Max-Age=${12 * 60 * 60}${cookieSecureFlag(req)}`;
  res.setHeader('Set-Cookie', [
    cookieHeader('ap_demo', demo, maxAge),
    cookieHeader('ap_token', token, maxAge),
    `ap_sess=1; Path=/; SameSite=Lax${maxAge}`,
  ]);
}

function setAdminCookies(res, token, req) {
  const secure = cookieSecureFlag(req);
  res.setHeader('Set-Cookie', [
    cookieHeader('ap_admin', token, secure),
    `ap_admin_sess=1; Path=/; SameSite=Lax${secure}`,
  ]);
}


function validateFirstPassword(oldPassword, newPassword, confirmPassword) {
  if (!newPassword || newPassword.length < 8 || newPassword.length > 20) {
    return 'New password must be 8 to 20 characters';
  }
  if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])/.test(newPassword)) {
    return 'The password must contain at least: 1 uppercase letter, 1 lowercase letter, 1 number';
  }
  if (newPassword !== confirmPassword) {
    return 'New password and confirm password do not match';
  }
  if (oldPassword && newPassword === oldPassword) {
    return 'New password must be different from the current password';
  }
  return null;
}

function loginDenied(res, acceptEncoding, msg) {
  sendJsonResponse(res, 200, {
    status: 400,
    success: false,
    data: { login: false },
    msg: msg || 'Invalid username or password',
  }, acceptEncoding);
}

async function resolveClientUser(req, parsedBody = {}) {
  const token = requestToken(req, parsedBody, 'ap_token');
  if (!token) return null;
  const session = clientSessions.getSession(token);
  if (!session || !session.username) return null;
  const name = session.username;
  const user = (await db.findAccountAsync(name)) || null;
  if (
    !user
    || !isPlayerAccount(user)
    || isPanelAccount(user)
    || (Number(user.firstLogin) === 1 && !isDemoAccount(user))
  ) {
    clientSessions.destroySession(token);
    return null;
  }
  return ensureDemoBalance(user);
}

async function clientAuthId(user) {
  if (!user) return 0;
  const tf = await db.getTwoFactor(user.username || user.uname);
  return Number(tf.authId || 0) || 0;
}

function authDenied(res, acceptEncoding, msg, status = 400) {
  sendJsonResponse(res, 200, {
    status,
    success: false,
    data: null,
    msg: msg || 'Request failed',
  }, acceptEncoding);
}

function resolveAdminUser(req, parsedBody = {}) {
  const token = requestToken(req, parsedBody, 'ap_admin');
  if (token && adminSessions.has(token)) return adminSessions.get(token);
  return null;
}

function requireAdmin(req, res, parsedBody, acceptEncoding, encrypted) {
  const admin = resolveAdminUser(req, parsedBody);
  if (admin) return admin;
  const payload = { success: false, status: 401, msg: 'Unauthorized' };
  if (encrypted) sendEncryptedAdminResponse(res, payload, acceptEncoding);
  else sendJsonResponse(res, 401, payload, acceptEncoding);
  return null;
}

async function handleApiRequest(req, res, parsedUrl, body) {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  const pathname = parsedUrl.pathname;
  const cleanPath = pathname.replace(/^\/+/, '').split('?')[0];
  const searchParams = parsedUrl.searchParams;
  const action = searchParams.get('action') || '';

  let parsedBody = {};
  if (body) {
    try {
      parsedBody = JSON.parse(body);
    } catch (err) {
      parsedBody = {};
    }
  }
  parsedBody = unwrapEncryptedFrontBody(parsedBody);

  if (pathname.includes('/api/admin/login')) {
    if (tooManyLogins(req)) {
      sendEncryptedAdminResponse(res, { status: 429, msg: 'Too many attempts', data: { login: false } }, acceptEncoding);
      return;
    }
    const inputUname = (parsedBody.uname || parsedBody.username || '').trim();
    const inputPass = (parsedBody.password || '').trim();
    if (!isValidUsername(inputUname) || !inputPass) {
      sendEncryptedAdminResponse(res, { status: 400, msg: 'Invalid username or password', data: { login: false } }, acceptEncoding);
      return;
    }
    const account = await db.authenticate(inputUname, inputPass);
    if (!account || isPlayerAccount(account) || !isPanelAccount(account)) {
      sendEncryptedAdminResponse(res, { status: 400, msg: 'User accounts cannot login here. Please use the user site.', data: { login: false } }, acceptEncoding);
      return;
    }
    clearLoginAttempts(req);
    const token = generateToken();
    sessions.admin = account;
    adminSessions.set(token, account);
    setAdminCookies(res, token, req);
    sendEncryptedAdminResponse(res, {
      data: {
        token,
        uname: account.username,
        username: account.username,
        login: true,
        rdisplay: false,
        pcode: 'dashboard,ma,ulist,uinsert,bank,raccst,reportpl,reportcb,reportuh,glock,casinores,lcasinores,casinolist,events,searchanalysis,loginuc,withdraw,depo,creditref,uinfo,upass,ulock,block,reporttu,cpnrpt,activeusr,agassign,uregrpt,totpl,uwinloss',
        auth: 0,
        ipop: true,
        curr: 'pts',
        lvl: 6,
      },
      msg: 'success',
      status: 200,
    }, acceptEncoding);
    return;
  }

  if (pathname.includes('/api/admin/h_p/bal')) {
    const account = requireAdmin(req, res, parsedBody, acceptEncoding, true);
    if (!account) return;
    sendEncryptedAdminResponse(res, {
      success: true,
      msg: 'success',
      status: 200,
      data: {
        bal: (account.balance || 100000000).toFixed(2),
        bcode: '92086091767',
        exp: (account.exposure || 0).toFixed(2),
      },
    }, acceptEncoding);
    return;
  }

  if (pathname.includes('/api/admin/dashboard')) {
    const account = requireAdmin(req, res, parsedBody, acceptEncoding, true);
    if (!account) return;
    sendEncryptedAdminResponse(res, {
      success: true,
      msg: 'Success',
      status: 200,
      data: [{
        bal: account.balance || 100000000,
        allbal: account.balance || 100000000,
        crebal: account.creditAmount || 500000000,
        sbal: 0,
        cbal: account.exposure || 0,
        tpbal: 0,
        ubal: 0,
        dbal: 0,
      }],
    }, acceptEncoding);
    return;
  }

  if (pathname.includes('/api/admin/userlist') || pathname.includes('/api/admin/activeuserlist')) {
    const account = requireAdmin(req, res, parsedBody, acceptEncoding, true);
    if (!account) return;
    const allUsers = db.get().users || [];
    sendEncryptedAdminResponse(res, {
      success: true,
      msg: 'Success',
      status: 200,
      data: {
        t1: allUsers.map((user) => ({
          guid: 'guid_' + user.id,
          uname: user.username,
          fname: user.fullname || user.username,
          crebal: user.creditAmount || 1000000,
          subgen: 0,
          pl: user.profit_loss || 0,
          bal: user.balance || 0,
          expo: user.exposure || 0,
          utype: user.role === 'admin' ? 'Admin' : 'User',
          pname: 'Partnership With No Return',
          pship: '0 PNR',
          bact: user.bet_status === 1,
          uact: user.user_status === 1,
          plname: 'All Product',
        })),
        t2: { trow: allUsers.length },
        t3: [{ uname: account.username, guid: 'admin_guid_' + account.id, lvlno: 6 }],
      },
    }, acceptEncoding);
    return;
  }

  if (pathname.includes('/api/auth.php')) {
    if (action === 'login') {
      if (tooManyLogins(req)) {
        sendJsonResponse(res, 429, { success: false, message: 'Too many attempts' }, acceptEncoding);
        return;
      }
      const username = (parsedBody.username || '').trim();
      const password = (parsedBody.password || '').trim();
      if (!isValidUsername(username) || !password) {
        sendJsonResponse(res, 400, { success: false, message: 'Username and password are required' }, acceptEncoding);
        return;
      }
      const account = await db.authenticate(username, password);
      if (!account || isPlayerAccount(account) || !isPanelAccount(account)) {
        sendJsonResponse(res, 401, { success: false, message: 'User accounts cannot login here. Please use the user site.' }, acceptEncoding);
        return;
      }
      clearLoginAttempts(req);
      const token = generateToken();
      sessions.admin = account;
      adminSessions.set(token, account);
      setAdminCookies(res, token, req);
      sendJsonResponse(res, 200, {
        success: true,
        message: 'Login successful',
        token,
        user: publicAccount(account),
      }, acceptEncoding);
      return;
    }

    if (action === 'create-admin' || action === 'register' || action === 'create') {
      if (!requireAdmin(req, res, parsedBody, acceptEncoding, false)) return;
      const username = (parsedBody.username || '').trim();
      const password = (parsedBody.password || '').trim();
      const fullname = (parsedBody.fullname || username).trim();
      const role = String(parsedBody.role || 'user').toLowerCase().trim();
      const allowedRoles = ['user', 'admin', 'super_admin', 'smdl', 'mdl', 'dl'];
      const balance = parseFloat(parsedBody.balance) || 0;
      const creditAmount = parseFloat(parsedBody.creditAmount) || 0;

      if (!isValidUsername(username) || password.length < 6 || !allowedRoles.includes(role)) {
        sendJsonResponse(res, 400, { success: false, message: 'Invalid account details' }, acceptEncoding);
        return;
      }

      if (db.findAccount(username) || await db.findAccountAsync(username)) {
        sendJsonResponse(res, 400, { success: false, message: 'Username already exists' }, acceptEncoding);
        return;
      }

      const newAccount = db.createAccount({ username, password, fullname, role, balance, creditAmount });
      sendJsonResponse(res, 200, {
        success: true,
        message: 'Account created successfully in database',
        user: publicAccount(newAccount),
      }, acceptEncoding);
      return;
    }

    if (action === 'me') {
      const account = requireAdmin(req, res, parsedBody, acceptEncoding, false);
      if (!account) return;
      sendJsonResponse(res, 200, {
        success: true,
        user: {
          id: account.id,
          username: account.username,
          fullname: account.fullname,
          role: account.role,
          balance: account.balance,
        },
      }, acceptEncoding);
      return;
    }

    if (action === 'logout') {
      const cookies = parseCookies(req);
      if (cookies.ap_admin) adminSessions.delete(cookies.ap_admin);
      sessions.admin = null;
      res.setHeader('Set-Cookie', [
        cookieHeader('ap_admin', '', '; Max-Age=0'),
        'ap_admin_sess=; Path=/; Max-Age=0',
      ]);
      sendJsonResponse(res, 200, { success: true, message: 'Logged out successfully' }, acceptEncoding);
      return;
    }
  }

  if (pathname.includes('/admin/api/users.php')) {
    if (!requireAdmin(req, res, parsedBody, acceptEncoding, false)) return;
    const subAction = action || parsedBody.action || 'list';

    if (subAction === 'list') {
      const roleFilter = searchParams.get('role') || 'all';
      let users = db.getAllAccounts();
      if (roleFilter !== 'all') {
        users = users.filter((user) => user.role === roleFilter.toLowerCase());
      }
      sendJsonResponse(res, 200, { success: true, users: users.map(publicAccount) }, acceptEncoding);
      return;
    }

    if (subAction === 'create') {
      const username = (parsedBody.username || '').trim();
      const password = (parsedBody.password || '').trim();
      const fullname = (parsedBody.fullname || username).trim();
      const role = 'user';
      const balance = Math.max(0, parseFloat(parsedBody.balance) || 0);
      const creditAmount = Math.max(0, parseFloat(parsedBody.creditAmount) || 0);

      if (!username || !password) {
        sendJsonResponse(res, 400, { success: false, message: 'Username and password are required' }, acceptEncoding);
        return;
      }

      if (db.findAccount(username)) {
        sendJsonResponse(res, 400, { success: false, message: 'Username already exists' }, acceptEncoding);
        return;
      }

      if (!isValidUsername(username) || password.length < 6) {
        sendJsonResponse(res, 400, { success: false, message: 'Invalid username or password' }, acceptEncoding);
        return;
      }
      const newAccount = db.createAccount({ username, password, fullname, role, balance, creditAmount });
      sendJsonResponse(res, 200, { success: true, message: 'Account created successfully in database', user: publicAccount(newAccount) }, acceptEncoding);
      return;
    }

    if (subAction === 'chip') {
      const chipType = parsedBody.type === 'withdraw' ? 'withdraw' : parsedBody.type === 'deposit' ? 'deposit' : '';
      const chipAmount = parseFloat(parsedBody.amount);
      if (!chipType || !Number.isFinite(chipAmount) || chipAmount <= 0 || chipAmount > 1e8) {
        sendJsonResponse(res, 400, { success: false, message: 'Invalid chip transfer' }, acceptEncoding);
        return;
      }
      const updated = db.transferChips(parseInt(parsedBody.userId, 10), chipType, chipAmount);
      if (updated) {
        sendJsonResponse(res, 200, {
          success: true,
          message: `Chips ${parsedBody.type === 'deposit' ? 'credited' : 'debited'} successfully (Balance: ₹${updated.balance})`,
          user: publicAccount(updated),
        }, acceptEncoding);
      } else {
        sendJsonResponse(res, 404, { success: false, message: 'User not found in database' }, acceptEncoding);
      }
      return;
    }

    if (subAction === 'status') {
      const updated = db.toggleUserStatus(parseInt(parsedBody.userId));
      if (updated) {
        sendJsonResponse(res, 200, {
          success: true,
          message: `User status changed to ${updated.user_status === 1 ? 'Active' : 'Locked'}`,
          user: publicAccount(updated),
        }, acceptEncoding);
      } else {
        sendJsonResponse(res, 404, { success: false, message: 'User not found' }, acceptEncoding);
      }
      return;
    }
  }

  if (pathname.includes('/admin/api/banking.php')) {
    if (!requireAdmin(req, res, parsedBody, acceptEncoding, false)) return;
    const subAction = action || parsedBody.action || 'list';
    if (subAction === 'list') {
      sendJsonResponse(res, 200, { success: true, requests: db.getBankingRequests() }, acceptEncoding);
      return;
    }
    if (subAction === 'approve') {
      const approved = db.approveBanking(parseInt(parsedBody.id));
      sendJsonResponse(
        res,
        approved ? 200 : 404,
        approved
          ? { success: true, message: 'Transaction approved and balance updated' }
          : { success: false, message: 'Request not found' },
        acceptEncoding
      );
      return;
    }
    if (subAction === 'reject') {
      const rejected = db.rejectBanking(parseInt(parsedBody.id), parsedBody.reason || 'Rejected by Admin');
      sendJsonResponse(
        res,
        rejected ? 200 : 404,
        rejected
          ? { success: true, message: 'Transaction rejected' }
          : { success: false, message: 'Request not found' },
        acceptEncoding
      );
      return;
    }
  }

  if (pathname.includes('/admin/api/bets.php')) {
    if (!requireAdmin(req, res, parsedBody, acceptEncoding, false)) return;
    sendJsonResponse(res, 200, { success: true, bets: db.getBets() }, acceptEncoding);
    return;
  }

  if (pathname.includes('/admin/api/settings.php')) {
    if (!requireAdmin(req, res, parsedBody, acceptEncoding, false)) return;
    const subAction = action || parsedBody.action || 'get';
    if (subAction === 'get') {
      sendJsonResponse(res, 200, { success: true, site: db.getSettings() }, acceptEncoding);
      return;
    }
    if (subAction === 'save-site') {
      sendJsonResponse(res, 200, { success: true, message: 'Settings saved successfully', site: db.saveSettings(parsedBody) }, acceptEncoding);
      return;
    }
  }

  if (cleanPath.includes('check_is_server')) {
    sendJsonResponse(res, 200, {
      as: 'AS24560 Bharti Airtel Ltd., Telemedia Services',
      asname: 'AIRTELBROADBAND-AS-AP',
      city: 'Siliguri',
      country: 'India',
      countryCode: 'IN',
      hosting: false,
      isp: 'Bharti Airtel',
      mobile: false,
      org: 'Bharti Airtel Ltd',
      proxy: false,
      query: '127.0.0.1',
      region: 'WB',
      regionName: 'West Bengal',
      status: 'success',
      timezone: 'Asia/Kolkata',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/passwordupdate')) {
    if (tooManyLogins(req)) {
      loginDenied(res, acceptEncoding, 'Too many attempts');
      return;
    }
    const username = String(parsedBody.uname || parsedBody.username || '').trim();
    const oldPassword = String(parsedBody.password || parsedBody.oldPassword || '');
    const newPassword = String(parsedBody.newPassword || parsedBody.newpassword || '');
    const confirmPassword = String(
      parsedBody.newPasswordConfirm || parsedBody.cpassword || parsedBody.confirmPassword || ''
    );
    if (!isValidUsername(username) || !oldPassword) {
      loginDenied(res, acceptEncoding, 'Username and old password are required');
      return;
    }
    const userAcc = await db.authenticate(username, oldPassword);
    if (!userAcc || userAcc.user_status === 0) {
      loginDenied(res, acceptEncoding, 'Old password is incorrect');
      return;
    }
    if (!isPlayerAccount(userAcc) || isPanelAccount(userAcc) || isDemoAccount(userAcc)) {
      loginDenied(res, acceptEncoding, 'This account cannot change the password here');
      return;
    }
    if (Number(userAcc.firstLogin) !== 1) {
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        data: { login: false },
        msg: 'Password was already changed. Please login.',
      }, acceptEncoding);
      return;
    }
    const invalid = validateFirstPassword(oldPassword, newPassword, confirmPassword);
    if (invalid) {
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        data: { login: false },
        msg: invalid,
      }, acceptEncoding);
      return;
    }
    const saved = await db.completeFirstLogin(username, newPassword);
    if (!saved) {
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        data: { login: false },
        msg: 'Password could not be updated. Please login again.',
      }, acceptEncoding);
      return;
    }
    clearLoginAttempts(req);
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: { login: false, firstLogin: false },
      msg: 'Password updated. Please login with your new password.',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front_open/login')) {
    if (tooManyLogins(req)) {
      loginDenied(res, acceptEncoding, 'Too many attempts');
      return;
    }
    const isDemo = !!(parsedBody.demo || parsedBody.isDemoUser);
    const inputUname = (parsedBody.username || parsedBody.uname || (isDemo ? 'demoUser' : '')).trim();
    const inputPass = (parsedBody.password || parsedBody.pass || '').trim();
    let userAcc = null;
    if (isDemo) {
      const { clientIp } = require('../lib/security');
      userAcc = await db.ensureIpDemoAccount(clientIp(req));
    } else if (isValidUsername(inputUname) && inputPass) {
      userAcc = await db.authenticate(inputUname, inputPass);
    }
    if (!userAcc || userAcc.user_status === 0) {
      loginDenied(res, acceptEncoding);
      return;
    }
    if (!isPlayerAccount(userAcc) || isPanelAccount(userAcc)) {
      loginDenied(res, acceptEncoding, 'This account can only login from the admin panel');
      return;
    }
    if (!isDemoAccount(userAcc) && Number(userAcc.firstLogin) === 1) {
      clearLoginAttempts(req);
      const loginAuth = await clientAuthId(userAcc);
      sendJsonResponse(res, 200, {
        status: 200,
        msg: 'success',
        data: {
          login: false,
          firstLogin: true,
          uname: userAcc.username || inputUname,
          username: userAcc.username || inputUname,
          token: '',
          auth: loginAuth,
          rdisplay: false,
          ipop: false,
        },
      }, acceptEncoding);
      return;
    }
    // A demo login always starts clean: 1500 credit and no bets from the previous visit.
    if (isDemoAccount(userAcc)) {
      userAcc = await db.resetDemoAccountFresh(userAcc);
    }
    clearLoginAttempts(req);
    const token = generateToken();
    sessions.client = userAcc;
    clientSessions.createSession(token, userAcc);
    setClientCookies(res, userAcc, token, req);
    const loginWallet = clientWallet(userAcc.balance, userAcc.exposure);
    const loginAuth = await clientAuthId(userAcc);
    const { recordActivity } = require('../lib/login-activity');
    await recordActivity(req, userAcc.username, 'login');
    sendJsonResponse(res, 200, {
      status: 200,
      data: {
        login: true,
        uname: publicUsername(userAcc, inputUname),
        username: publicUsername(userAcc, inputUname),
        token,
        currency: 'INR',
        curr: 'INR',
        isDemoUser: isDemo || isDemoAccount(userAcc),
        balance: loginWallet.balance,
        availBal: loginWallet.avail,
        bal: loginWallet.balance,
        exposure: loginWallet.exp,
        exp: loginWallet.exp,
        ptype: 1,
        auth: loginAuth,
        rdisplay: false,
        ipop: false,
      },
      msg: 'Login successful',
    }, acceptEncoding);
    return;
  }

  if (
    /(?:^|\/)(?:api\/)?front(?:_h_p|_l_p|_m_p)?\/(?:tree_)?bal$/i.test(cleanPath)
    || cleanPath.endsWith('/bal')
    || cleanPath.includes('api/front/bal')
    || cleanPath.includes('api/front_h_p/bal')
    || cleanPath.includes('api/front_l_p/bal')
    || cleanPath.includes('api/front/tree_bal')
    || cleanPath.includes('api/front_h_p/tree_bal')
  ) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        msg: 'Success',
        data: { bal: '0.00', bcode: '', exp: '0.00', balance: 0, availBal: 0, exposure: 0 },
      }, acceptEncoding);
      return;
    }
    const balUser = await ensureDemoBalance(user);
    const wallet = clientWallet(balUser.balance, balUser.exposure);
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'Success',
      data: {
        bal: wallet.balance.toFixed(2),
        bcode: '',
        exp: wallet.exp.toFixed(2),
        balance: wallet.balance,
        availBal: wallet.avail,
        exposure: wallet.exp,
      },
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front_l_p/userdata')) {
    let user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, {
        status: 200,
        data: { login: false, isDemoUser: false },
        msg: 'Not logged in',
      }, acceptEncoding);
      return;
    }
    // Never block the 5s client poll on remote settlement (shows as canceled in DevTools).
    settleOpenBetsForUser(user.username).catch(() => {});
    user = await ensureDemoBalance(user);
    const userWallet = clientWallet(user.balance, user.exposure);
    const userAuth = await clientAuthId(user);
    sendJsonResponse(res, 200, {
      status: 200,
      data: {
        login: true,
        uname: publicUsername(user),
        username: publicUsername(user),
        token: requestToken(req, parsedBody, 'ap_token'),
        currency: 'INR',
        curr: 'INR',
        balance: userWallet.balance,
        availBal: userWallet.avail,
        bal: userWallet.balance,
        exposure: userWallet.exp,
        exp: userWallet.exp,
        ptype: 1,
        auth: userAuth,
        isDemoUser: isDemoAccount(user),
      },
      msg: 'Success',
    }, acceptEncoding);
    return;
  }

  // --- Security Auth (Google Authenticator / 2FA) ---
  if (cleanPath.includes('api/front/getauth')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const authId = await clientAuthId(user);
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: authId,
      msg: 'Success',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/googleauthon')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const password = String(parsedBody.password || '').trim();
    if (!password) {
      authDenied(res, acceptEncoding, 'Please enter your login password');
      return;
    }
    const ok = await db.verifyAccountPassword(user.username, password);
    if (!ok) {
      authDenied(res, acceptEncoding, 'Invalid password');
      return;
    }
    const current = await db.getTwoFactor(user.username);
    if (Number(current.authId) === 3) {
      authDenied(res, acceptEncoding, 'Google Auth is already enabled');
      return;
    }
    const secret = generateSecret();
    await db.setTwoFactor(user.username, { authId: 0, secret });
    const otpauth = otpauthUrl(secret, user.username, 'AllPanel777');
    let barcode;
    try {
      barcode = await qrDataUrl(otpauth);
    } catch (err) {
      console.error('QR generate failed:', err.message);
      authDenied(res, acceptEncoding, 'Unable to generate QR code');
      return;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: {
        BarcodeImageUrl: barcode,
        SetupCode: secret,
      },
      msg: 'Scan the QR code with Google Authenticator',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/authongoogleverify')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const code = String(parsedBody.code || '').trim();
    const tf = await db.getTwoFactor(user.username);
    if (!tf.secret) {
      authDenied(res, acceptEncoding, 'Please generate Google Auth setup first');
      return;
    }
    if (Number(tf.authId) === 3) {
      authDenied(res, acceptEncoding, 'Google Auth is already enabled');
      return;
    }
    if (!verifyToken(tf.secret, code)) {
      authDenied(res, acceptEncoding, 'Invalid security code', 403);
      return;
    }
    await db.setTwoFactor(user.username, { authId: 3, secret: tf.secret });
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: 3,
      msg: 'Google Auth enabled successfully',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/authoff')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const code = String(parsedBody.code || '').trim();
    const tf = await db.getTwoFactor(user.username);
    const authId = Number(tf.authId || parsedBody.authId || 0) || 0;
    if (!authId) {
      authDenied(res, acceptEncoding, 'Secure auth is not enabled');
      return;
    }
    if (authId === 3 || authId === 1) {
      const secret = secureAuth.unpackSecret(tf.secret).secret || tf.secret;
      if (!verifyToken(secret, code)) {
        authDenied(res, acceptEncoding, 'Invalid security code', 403);
        return;
      }
    } else if (authId === 2) {
      if (!secureAuth.verifyTeleOtp(user.username, code)) {
        authDenied(res, acceptEncoding, 'Invalid security code', 403);
        return;
      }
    } else if (!code) {
      authDenied(res, acceptEncoding, 'Security code required');
      return;
    }
    await db.setTwoFactor(user.username, { authId: 0, secret: '', verifytoken: '' });
    secureAuth.clearAndroidPairingForUser(user.username);
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: 0,
      msg: 'Secure auth disabled successfully',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/verifycode')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const code = String(parsedBody.code || '').trim();
    const reqAuthId = Number(parsedBody.authId || 0) || 0;
    const tf = await db.getTwoFactor(user.username);
    const authId = Number(tf.authId || 0) || 0;
    if (!authId) {
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        data: true,
        msg: 'Success',
      }, acceptEncoding);
      return;
    }
    if (reqAuthId && reqAuthId !== authId) {
      authDenied(res, acceptEncoding, 'Invalid auth method');
      return;
    }
    if (authId === 3 || authId === 1) {
      const secret = secureAuth.unpackSecret(tf.secret).secret || tf.secret;
      if (!verifyToken(secret, code)) {
        authDenied(res, acceptEncoding, 'Invalid security code', 403);
        return;
      }
    } else if (authId === 2) {
      if (!secureAuth.verifyTeleOtp(user.username, code)) {
        authDenied(res, acceptEncoding, 'Invalid security code', 403);
        return;
      }
    } else if (!code) {
      authDenied(res, acceptEncoding, 'Invalid security code', 403);
      return;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: true,
      msg: 'Verification successful',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/authapp/otp')) {
    const code = String(parsedBody.code || parsedBody.token || '').trim();
    const otp = secureAuth.androidOtpForCode(code);
    if (!otp) {
      authDenied(res, acceptEncoding, 'Invalid or expired auth code');
      return;
    }
    // Also accept OTP for already-enabled android users by pairing code still in map,
    // or by looking up secret from username stored on pairing.
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: otp,
      msg: 'Success',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/authon') && !cleanPath.includes('authongoogle') && !cleanPath.includes('authontele')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const current = await db.getTwoFactor(user.username);
    if (Number(current.authId) > 0) {
      authDenied(res, acceptEncoding, 'Secure auth is already enabled');
      return;
    }
    const { secret, code } = secureAuth.enableAndroid(user.username);
    await db.setTwoFactor(user.username, { authId: 1, secret });
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: code,
      msg: 'Enter this code in the Secure Auth App, then use the app OTP at login',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/authontele')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const password = String(parsedBody.password || '').trim();
    if (!password) {
      authDenied(res, acceptEncoding, 'Please enter your login password');
      return;
    }
    const ok = await db.verifyAccountPassword(user.username, password);
    if (!ok) {
      authDenied(res, acceptEncoding, 'Invalid password');
      return;
    }
    const current = await db.getTwoFactor(user.username);
    if (Number(current.authId) > 0) {
      authDenied(res, acceptEncoding, 'Secure auth is already enabled');
      return;
    }
    const connectId = secureAuth.createTeleConnect(user.username);
    const bot = secureAuth.telegramBotUsername();
    const hostHeader = String(req.headers.host || 'localhost:3001');
    const proto = String(req.headers['x-forwarded-proto'] || 'http');
    const webLink = `${proto}://${hostHeader}/tg-connect?code=${connectId}`;
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: connectId,
      msg: secureAuth.telegramConfigured()
        ? `Send /connect ${connectId} to @${bot} (or open ${webLink})`
        : `Open ${webLink} to finish linking (local Telegram connect)`,
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/userchecktele')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const tf = await db.getTwoFactor(user.username);
    if (Number(tf.authId) !== 2) {
      authDenied(res, acceptEncoding, 'Telegram auth is not enabled', 403);
      return;
    }
    const info = secureAuth.unpackSecret(tf.secret);
    const otp = secureAuth.issueTeleOtp(user.username);
    const chatId = String(info.chatId || '');
    const realTele = chatId && !chatId.startsWith('web:');
    let sent = false;
    if (realTele) {
      const result = await secureAuth.sendTelegramMessage(
        chatId,
        `Your disable/security code is <b>${otp}</b>`
      );
      sent = !!result.ok;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      cval: info.connectId || secureAuth.getTeleConnectIdForUser(user.username) || '',
      msg: sent ? 'OTP sent to your Telegram' : `OTP: ${otp}`,
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/genotptele')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      authDenied(res, acceptEncoding, 'Please login');
      return;
    }
    const tf = await db.getTwoFactor(user.username);
    if (Number(tf.authId) !== 2) {
      authDenied(res, acceptEncoding, 'Telegram auth is not enabled');
      return;
    }
    const info = secureAuth.unpackSecret(tf.secret);
    const otp = secureAuth.issueTeleOtp(user.username);
    const chatId = String(info.chatId || '');
    const realTele = chatId && !chatId.startsWith('web:');
    let sent = false;
    if (realTele) {
      const result = await secureAuth.sendTelegramMessage(
        chatId,
        `Your login OTP is <b>${otp}</b>\nValid for 5 minutes.`
      );
      sent = !!result.ok;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: true,
      msg: sent ? 'OTP sent to your Telegram' : `OTP sent. Code: ${otp}`,
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/telewebconnect')) {
    const connectId = String(parsedBody.connectionId || parsedBody.code || '').trim();
    const username = String(parsedBody.username || parsedBody.uname || '').trim();
    const password = String(parsedBody.password || '').trim();
    if (!connectId || !username || !password) {
      authDenied(res, acceptEncoding, 'Connection ID, username and password required');
      return;
    }
    const pending = secureAuth.peekTelePending(connectId);
    if (!pending || pending.username.toLowerCase() !== username.toLowerCase()) {
      authDenied(res, acceptEncoding, 'Invalid or expired connection code');
      return;
    }
    const ok = await db.verifyAccountPassword(username, password);
    if (!ok) {
      authDenied(res, acceptEncoding, 'Invalid password');
      return;
    }
    secureAuth.consumeTelePending(connectId);
    await db.setTwoFactor(username, {
      authId: 2,
      secret: secureAuth.packTeleSecret({ chatId: `web:${username}`, connectId }),
    });
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: 2,
      msg: 'Telegram secure auth enabled. OTP will appear on login toast / Telegram.',
    }, acceptEncoding);
    return;
  }

  // Vue game pages call this on created(); without data.vs they bounce back to /owncasino.
  if (cleanPath.includes('api/front/casino/checkvip')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: { vs: 1, v: 0 },
    }, acceptEncoding);
    return;
  }
  if (cleanPath.includes('api/front/casino/check')) {
    const type = String(parsedBody.type || parsedBody.gType || parsedBody.gtype || searchParams.get('type') || '').trim();
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: { vs: 1, type },
    }, acceptEncoding);
    return;
  }

  if (
    cleanPath.includes('api/front/gettv')
    || /(?:^|\/)gettv$/i.test(cleanPath)
    || /(?:^|\/)game\/tv$/i.test(cleanPath)
  ) {
    const viewer = await resolveClientUser(req, parsedBody);
    if (isDemoAccount(viewer)) {
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: { url: '/demo-tv-lock.html?v=20261025tvdemo1' },
      }, acceptEncoding);
      return;
    }
    const tv = await resolveSportTv({
      ...parsedBody,
      gmid: parsedBody.gmid || parsedBody.gid || searchParams.get('gmid') || searchParams.get('gid'),
      cid: parsedBody.cid || searchParams.get('cid'),
      etid: parsedBody.etid || searchParams.get('etid'),
    });
    sendJsonResponse(res, 200, tv, acceptEncoding);
    return;
  }

  // Seed odds/TV caches from a browser session when the server IP is CF/WAF rate-limited.
  if (cleanPath.includes('api/local/seed-odds') || cleanPath.includes('api/local/seedodds')) {
    const seedUser = await resolveClientUser(req, parsedBody);
    const seedAdmin = resolveAdminUser(req, parsedBody);
    if (!seedUser && !seedAdmin) {
      sendJsonResponse(res, 200, { status: 401, success: false, msg: 'Please login again' }, acceptEncoding);
      return;
    }
    try {
      const { decryptAES } = require('../lib/crypto');
      const { setCachedOdds } = require('../lib/odds-cache');
      const { setCachedTvUrl } = require('../lib/tv-cache');
      const kind = String(parsedBody.kind || 'gamedata').trim();
      const gmid = String(parsedBody.gmid || parsedBody.gid || '').trim();
      let payload = parsedBody.payload != null
        ? parsedBody.payload
        : (parsedBody.envelope != null ? parsedBody.envelope : parsedBody.data);
      if (payload && typeof payload === 'object' && typeof payload.data === 'string' && payload.data.startsWith('U2FsdGVk')) {
        const decrypted = decryptAES(payload.data);
        if (typeof decrypted === 'string') {
          try { payload = JSON.parse(decrypted); } catch (_) { payload = decrypted; }
        } else {
          payload = decrypted;
        }
      } else if (typeof payload === 'string' && payload.startsWith('U2FsdGVk')) {
        const decrypted = decryptAES(payload);
        if (typeof decrypted === 'string') {
          try { payload = JSON.parse(decrypted); } catch (_) { payload = decrypted; }
        } else {
          payload = decrypted;
        }
      }
      if (kind === 'tv' && gmid) {
        const url = typeof payload === 'string' ? payload : (payload && (payload.url || payload.tvUrl));
        if (url) setCachedTvUrl(gmid, url);
        sendJsonResponse(res, 200, { status: 200, success: true, msg: 'tv seeded' }, acceptEncoding);
        return;
      }
      const list = Array.isArray(payload)
        ? payload
        : (payload && (Array.isArray(payload.data) ? payload.data : payload.t1));
      if (Array.isArray(list) && list.length && gmid) {
        setCachedOdds(kind === 'highlight' ? 'highlight' : 'gamedata', gmid, list);
        sendJsonResponse(res, 200, { status: 200, success: true, msg: 'odds seeded', n: list.length }, acceptEncoding);
        return;
      }
      if (payload != null && (kind === 'sports' || kind === 'highlight')) {
        setCachedOdds('highlight', 'home', payload);
        sendJsonResponse(res, 200, { status: 200, success: true, msg: 'highlight seeded' }, acceptEncoding);
        return;
      }
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        msg: 'nothing to seed',
      }, acceptEncoding);
    } catch (err) {
      sendJsonResponse(res, 200, { status: 500, success: false, msg: 'Unable to update odds' }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('api/front/casino/launchother')) {
    const id = String(parsedBody.id || searchParams.get('id') || '').trim();
    if (id === 'graphic') {
      // The match page appends /{gtv}/1. That page embeds the live score widget.
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'phbjl.com').split(',')[0].trim();
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: {
          url: 'https://' + host + '/sport-score',
          token: 'live',
        },
      }, acceptEncoding);
      return;
    }
    if (id && id !== 'tv') {
      // Return local player token immediately; stream URL is optional.
      fetchCasinoStreamUrl(id).catch(() => {});
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: { token: 'live', id, url: localPlayerLaunchUrl(id) },
      }, acceptEncoding);
      return;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: { token: 'live', id: id || 'tv' },
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/casino/book') || cleanPath.includes('api/front/vcasino/book')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login', data: {} }, acceptEncoding);
      return;
    }
    try {
      sendJsonResponse(res, 200, await handleCasinoBook(user, parsedBody), acceptEncoding);
    } catch (err) {
      console.error('[casinobook]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: { bet: [], fancy: [], sportbet: [] }, msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  // Casino Results report type dropdown (not casino/tablelist)
  if (
    (cleanPath === 'api/front/tablelist' || cleanPath.endsWith('/front/tablelist')) &&
    !cleanPath.includes('casino/tablelist')
  ) {
    try {
      sendJsonResponse(res, 200, await loadCasinoTypeOptions(), acceptEncoding);
    } catch (err) {
      console.error('[tablelist]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: [], msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('accstatepopup') && !cleanPath.includes('accstatepopupcsv')) {
    const user = await resolveClientUser(req, parsedBody);
    let popup = null;
    try {
      popup = await proxyUserCasinoApi(cleanPath, parsedBody);
    } catch (err) {
      console.error('[accstatepopup remote]', err.message);
    }
    if (!popup || !popup.data) {
      popup = { status: 200, success: true, msg: 'success', data: { t1: {}, t2: [] } };
    }
    if (!popup.data.t1 || typeof popup.data.t1 !== 'object' || Array.isArray(popup.data.t1)) {
      popup.data.t1 = {};
    }
    if (!Array.isArray(popup.data.t2)) popup.data.t2 = [];
    try {
      const localSoda = await handleCasinoResultSoda(user, parsedBody);
      if (localSoda && localSoda.length) {
        const remote = Array.isArray(popup.data.t2) ? popup.data.t2 : [];
        const seen = new Set(localSoda.map((row) => String(row.pid || '')));
        const merged = localSoda.concat(
          remote.filter((row) => row && !seen.has(String(row.pid || row.id || '')))
        );
        popup.data.t2 = merged;
      }
    } catch (err) {
      console.error('[accstatepopup soda]', err.message);
    }
    sendJsonResponse(res, 200, popup, acceptEncoding);
    return;
  }

  if (cleanPath.includes('casino/tablist')) {
    const providerTabs = casinoProviderTabList(parsedBody.type || parsedBody.ctype || searchParams.get('type'));
    if (providerTabs) {
      sendJsonResponse(res, 200, {
        success: true,
        msg: 'Success',
        status: 200,
        data: { t1: providerTabs },
      }, acceptEncoding);
      return;
    }
  }

  if (cleanPath.includes('casino/tablelist') || cleanPath.includes('getcasinotablelist')) {
    const providerTabId = parsedBody.gmid || parsedBody.gid || searchParams.get('gmid') || searchParams.get('gid');
    const providerGames = casinoProviderTableList(providerTabId);
    if (providerGames) {
      sendJsonResponse(res, 200, {
        success: true,
        msg: 'Success',
        status: 200,
        data: { t1: providerGames },
      }, acceptEncoding);
      return;
    }
  }

  const liveCasino = await proxyUserCasinoApi(cleanPath, parsedBody);
  if (liveCasino) {
    sendJsonResponse(res, 200, liveCasino, acceptEncoding);
    return;
  }

  // Oxentech Seamless Wallet Webhook Callback
  if (
    cleanPath.includes('oxentech/webhook') ||
    cleanPath.includes('seamless/callback') ||
    cleanPath.includes('oxentech/callback') ||
    cleanPath.includes('casino/callback') ||
    cleanPath === 'api/oxentech'
  ) {
    await handleOxentechWebhook(req, res, parsedBody);
    return;
  }

  // Oxentech Slot Providers List
  if (cleanPath.includes('casino/providerlist')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: getSlotProviders(),
    }, acceptEncoding);
    return;
  }

  // Oxentech Slot Categories List
  if (cleanPath.includes('casino/catlist')) {
    const pid = parsedBody.pid || searchParams.get('pid');
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: getSlotCategories(pid),
    }, acceptEncoding);
    return;
  }

  // Oxentech Slot Games List
  if (cleanPath.includes('casino/slotlist')) {
    const cid = parsedBody.cid || searchParams.get('cid');
    const pid = parsedBody.pid || searchParams.get('pid');
    const search = parsedBody.search || searchParams.get('search');
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: getOxSlotList({ cid, pid, search }),
    }, acceptEncoding);
    return;
  }

  // Oxentech Aviator / Spribe / Crash Games List
  if (cleanPath.includes('casino/aviatorlist')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: getAviatorList(),
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('casino/other')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: getFantasyList(),
    }, acceptEncoding);
    return;
  }

  // Dynamic Add / List Slots API
  if (cleanPath.includes('api/admin/slots/add') || cleanPath.includes('api/slots/add')) {
    try {
      const added = addSlotGame(parsedBody);
      sendJsonResponse(res, 200, {
        status: 200,
        success: true,
        msg: 'Game added successfully',
        data: added,
      }, acceptEncoding);
    } catch (err) {
      sendJsonResponse(res, 400, {
        status: 400,
        success: false,
        msg: err.message,
      }, acceptEncoding);
    }
    return;
  }
  if (cleanPath.includes('api/admin/slots/list') || cleanPath.includes('api/slots/list')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      data: getOxSlotList(),
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/casino/launch') && !cleanPath.includes('launchother')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, {
        success: false,
        msg: 'Please login to play.',
        status: 300,
      }, acceptEncoding);
      return;
    }
    if (isDemoAccount(user)) {
      sendJsonResponse(res, 200, {
        success: false,
        msg: 'Sorry for inconvience! USE Real ID to play all these games.',
        status: 300,
      }, acceptEncoding);
      return;
    }

    const cid = parsedBody.cid || searchParams.get('cid') || '';
    const gid = parsedBody.gid || searchParams.get('gid') || '';
    const gmid = parsedBody.gmid || searchParams.get('gmid') || '';
    const tid = parsedBody.tid || searchParams.get('tid') || '';
    const pid = parsedBody.pid || searchParams.get('pid') || 0;
    const device = parsedBody.device || searchParams.get('device') || 'web';

    // 1. Check if target is Aviator or an Oxentech slot / crash game
    const targetGameUid = resolveOxentechUid(gid, gmid, cid);

    if (isOxentechGame(targetGameUid)) {
      const siteOrigin = req.headers.origin || `http://${req.headers.host || 'localhost:3003'}`;
      const oxResult = await launchOxentechGame({
        user,
        game_uid: targetGameUid,
        home_url: `${siteOrigin}/`,
        device,
      });
      if (oxResult.success && oxResult.game_launch_url) {
        sendJsonResponse(res, 200, {
          status: 200,
          success: true,
          msg: 'success',
          data: oxResult.game_launch_url,
        }, acceptEncoding);
        return;
      } else {
        console.warn('[Oxentech Launch attempt failed]:', oxResult.error);
        sendJsonResponse(res, 200, {
          status: 300,
          success: false,
          msg: oxResult.error || 'Provider launch error',
        }, acceptEncoding);
        return;
      }
    }

    const remoteUrl = await fetchRemoteCasinoLaunch({
      cid, gid, gmid, tid, pid, device,
    }, req.headers);
    let launchUrl = remoteUrl;
    if (!launchUrl && (cid || gmid)) {
      // Skip waiting on remote stream resolve — local player maps type → stream id.
      launchUrl = localPlayerLaunchUrl(String(gmid || cid));
      fetchCasinoStreamUrl(String(gmid || cid)).catch(() => {});
    }
    if (!launchUrl) {
      launchUrl = `/casino/play?cid=${encodeURIComponent(cid)}&gid=${encodeURIComponent(gid)}&gmid=${encodeURIComponent(gmid)}&device=${encodeURIComponent(device)}&lang=[lang]&view=[view]`;
    }

    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: launchUrl,
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front_open/register')) {
    if (tooManyLogins(req)) {
      loginDenied(res, acceptEncoding, 'Too many attempts');
      return;
    }
    const inputUname = (parsedBody.username || parsedBody.uname || '').trim();
    const inputPass = (parsedBody.password || '').trim();
    if (!isValidUsername(inputUname) || inputPass.length < 6) {
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        data: { login: false },
        msg: 'Enter a valid username and password (min 6 characters)',
      }, acceptEncoding);
      return;
    }
    if (await db.findAccountAsync(inputUname) || db.findAccount(inputUname)) {
      sendJsonResponse(res, 200, {
        status: 400,
        success: false,
        data: { login: false },
        msg: 'Username already exists',
      }, acceptEncoding);
      return;
    }
    const created = db.createAccount({
      username: inputUname,
      password: inputPass,
      fullname: inputUname,
      role: 'user',
      balance: 0,
    });
    const token = generateToken();
    sessions.client = created;
    clientSessions.createSession(token, created);
    setClientCookies(res, created, token, req);
    sendJsonResponse(res, 200, {
      status: 200,
      data: {
        login: true,
        uname: created.username,
        username: created.username,
        token,
        currency: 'INR',
        curr: 'INR',
        isDemoUser: false,
        balance: created.balance,
        availBal: created.balance,
        exposure: 0,
        exp: 0,
        ptype: 1,
        auth: 0,
        rdisplay: false,
        ipop: false,
      },
      msg: 'Registered successfully in database',
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front_open/welcomebanners')) {
    try {
      sendJsonResponse(res, 200, await welcomeBannerPayload(), acceptEncoding);
    } catch (err) {
      sendJsonResponse(res, 200, { success: false, status: 300, data: { welcome_banner: '' } }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('api/front_open/logout')) {
    const token = requestToken(req, parsedBody, 'ap_token');
    let sessionUser = null;
    if (token) {
      const session = clientSessions.sessions.get(String(token));
      if (session && session.username) {
        sessionUser = (await db.findAccountAsync(session.username)) || { username: session.username };
      }
      clientSessions.destroySession(token);
    }
    sessions.client = null;
    if (sessionUser && isDemoAccount(sessionUser)) {
      try {
        await db.resetDemoAccountFresh(sessionUser);
      } catch (err) {
        console.error('demo reset on logout:', err.message);
      }
    }
    res.setHeader('Set-Cookie', [
      'ap_user=; Path=/; Max-Age=0',
      'ap_demo=; Path=/; Max-Age=0',
      'ap_token=; Path=/; Max-Age=0',
      'ap_sess=; Path=/; Max-Age=0',
    ]);
    sendJsonResponse(res, 200, { status: 200, data: null, msg: 'Logged out' }, acceptEncoding);
    return;
  }

  if (
    cleanPath.includes('placebetroulette11dtl')
    || cleanPath.includes('placebetroulette11rep')
    || cleanPath.includes('placebetworlidtl')
    || cleanPath.includes('deleteplacebet')
  ) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login' }, acceptEncoding);
      return;
    }
    if (cleanPath.includes('placebetroulette11dtl') || cleanPath.includes('placebetworlidtl') || cleanPath.includes('deleteplacebet')) {
      try {
        const { voidOpenBetsForMarket } = require('../lib/settlement');
        await voidOpenBetsForMarket(user.username, parsedBody.mid || parsedBody.marketId, parsedBody.type, parsedBody.pid);
      } catch (err) {
        console.error('[void market bets]', err.message);
      }
    }
    sendJsonResponse(res, 200, { status: 200, success: true, msg: 'Success' }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('worlisectiondata')) {
    const { fetchWorliSection } = require('../lib/casino-live');
    let json = null;
    try {
      json = await fetchWorliSection(parsedBody);
    } catch (err) {
      console.error('[worli section]', err.message);
    }
    const table = json && json.data && (json.data.Table || json.data.table);
    if (table) {
      sendJsonResponse(res, 200, { status: 200, success: true, msg: 'Success', data: json.data }, acceptEncoding);
      return;
    }
    sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Worli rates are not available' }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('repeatplacebet')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login to place a bet' }, acceptEncoding);
      return;
    }
    let placed;
    try {
      placed = await repeatCasinoBet(user, parsedBody);
    } catch (err) {
      console.error('Repeat bet failed:', err.message);
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Unable to place bet' }, acceptEncoding);
      return;
    }
    if (!placed || !placed.ok) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: (placed && placed.msg) || 'No bet to repeat' }, acceptEncoding);
      return;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'Bet placed successfully!',
      data: {
        ...placed.bet,
        bal: placed.balance,
        availBal: placed.availBal,
        balance: placed.balance,
        exp: placed.exposure ? -Math.abs(placed.exposure) : 0,
        exposure: placed.exposure ? -Math.abs(placed.exposure) : 0,
      },
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('api/front/placebet')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login to place a bet' }, acceptEncoding);
      return;
    }
    let placed;
    try {
      placed = await placeUserBet(user, parsedBody);
    } catch (err) {
      console.error('Place bet failed:', err.message);
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Unable to place bet' }, acceptEncoding);
      return;
    }
    if (!placed || !placed.ok) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: (placed && placed.msg) || 'Unable to place bet' }, acceptEncoding);
      return;
    }
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'Bet placed successfully!',
      data: {
        ...placed.bet,
        bal: placed.balance,
        availBal: placed.availBal,
        balance: placed.balance,
        exp: placed.exposure ? -Math.abs(placed.exposure) : 0,
        exposure: placed.exposure ? -Math.abs(placed.exposure) : 0,
      },
    }, acceptEncoding);
    return;
  }

  if (
    cleanPath.includes('api/front/currentbets')
    || cleanPath.includes('api/front/tpcurrentbets')
  ) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login', data: [] }, acceptEncoding);
      return;
    }
    try {
      sendJsonResponse(res, 200, await handleCurrentBets(user, parsedBody), acceptEncoding);
    } catch (err) {
      console.error('[currentbets]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: [], msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('api/front/fancybookdata')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login', data: [] }, acceptEncoding);
      return;
    }
    try {
      sendJsonResponse(res, 200, await handleFancyBookData(user, parsedBody), acceptEncoding);
    } catch (err) {
      console.error('[fancybookdata]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: [], msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('api/front/userbook')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login', data: {} }, acceptEncoding);
      return;
    }
    try {
      sendJsonResponse(res, 200, await handleUserBook(user, parsedBody), acceptEncoding);
    } catch (err) {
      console.error('[userbook]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: { bet: [], bfbet: [], sportbet: [], fancy: [] }, msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  if (cleanPath.includes('api/front/accountstatement')) {
    const user = await resolveClientUser(req, parsedBody);
    if (!user) {
      sendJsonResponse(res, 200, { status: 400, success: false, msg: 'Please login', data: { t1: { ope: 0 }, t2: [] } }, acceptEncoding);
      return;
    }
    try {
      sendJsonResponse(res, 200, await handleAccountStatement(user, parsedBody), acceptEncoding);
    } catch (err) {
      console.error('[accountstatement]', err.message);
      sendJsonResponse(res, 200, { status: 200, success: true, data: { t1: { ope: 0 }, t2: [] }, msg: 'Success' }, acceptEncoding);
    }
    return;
  }

  if (!isSafeUrlPath(cleanPath)) {
    sendJsonResponse(res, 400, { status: 400, success: false, msg: 'Invalid path' }, acceptEncoding);
    return;
  }

  const apiRoots = [path.join(ROOT_DIR, 'api'), path.join(ROOT_DIR, 'admin', 'api')];
  const apiCandidates = [
    path.join(ROOT_DIR, cleanPath + '.json'),
    path.join(ROOT_DIR, cleanPath + '.html'),
    path.join(ROOT_DIR, 'admin', cleanPath + '.json'),
    path.join(ROOT_DIR, 'admin', cleanPath + '.html'),
  ];

  for (const candidate of apiCandidates) {
    const resolved = path.resolve(candidate);
    if (isSensitivePath(resolved) || !apiRoots.some((root) => isInsideDir(resolved, root))) continue;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      let content = fs.readFileSync(resolved, 'utf8');
      try {
        const parsed = JSON.parse(content);
        if (parsed && parsed.data && typeof parsed.data === 'string' && parsed.data.startsWith('U2FsdGVk')) {
          const decrypted = decryptAES(parsed.data);
          if (decrypted) content = decrypted;
        }
      } catch (err) {
        // keep raw mock content
      }
      try {
        const parsedJson = typeof content === 'string' ? JSON.parse(content) : content;
        if (cleanPath.includes('gamedata') || cleanPath.includes('highlight') || cleanPath.includes('lastresults') || cleanPath.includes('getdata')) {
          settleFromAnyPayload(parsedJson, { includeAdmin: true }).catch(() => {});
        }
        if (
          parsedJson &&
          parsedJson.data &&
          (cleanPath.includes('casino/tablelist') || cleanPath.includes('getcasinotablelist'))
        ) {
          const tabId = parsedBody.gmid || parsedBody.gid || parsedBody.type || searchParams.get('gmid') || searchParams.get('gid');
          const rows = Array.isArray(parsedJson.data) ? parsedJson.data : (parsedJson.data.t1 || []);
          const filtered = filterCasinoTablesByTab(rows, tabId);
          if (Array.isArray(parsedJson.data)) parsedJson.data = filtered;
          else parsedJson.data = { ...parsedJson.data, t1: filtered };
          sendJsonResponse(res, 200, parsedJson, acceptEncoding);
          return;
        }
      } catch (_) {}
      sendJsonResponse(res, 200, content, acceptEncoding);
      return;
    }
  }

  if (cleanPath.includes('api/front/highlightproduct')) {
    sendJsonResponse(res, 200, {
      status: 200,
      success: true,
      msg: 'Success',
      data: [{
        company: 1,
        fname: '',
        gameName: 'diamondx',
        gtype: 'fantasy',
        gmid: 'diamondx',
        ftype: 'Dim Fantasy',
      }],
    }, acceptEncoding);
    return;
  }

  if (cleanPath.includes('buttonlist') || cleanPath.includes('getbuttonlist')) {
    const casino = /buttonlistcs|getbuttonlistcs/i.test(cleanPath);
    const values = casino
      ? [[25, '25'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1000']]
      : [[1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k'], [25000, '25k'], [50000, '50k'], [75000, '75k'], [90000, '90k'], [95000, '95k']];
    sendJsonResponse(res, 200, {
      success: true,
      status: 200,
      msg: 'Success',
      data: {
        t1: values.map(([bval, btxt], index) => ({
          bid: index + 1,
          bval,
          btxt,
        })),
        t2: [{ mmval: 1, voamt: 1, brate: 1, bratemin: 1, bratemul: 1, bmval: 1 }],
        autocon: false,
      },
    }, acceptEncoding);
    return;
  }

  sendJsonResponse(res, 200, { status: 200, success: true, data: [], msg: 'Success' }, acceptEncoding);
}

module.exports = { handleApiRequest, sessions };
