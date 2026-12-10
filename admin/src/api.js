const { decryptPayload } = require('./crypto');
const { readBody, sendEncrypted, normalizeApiPath } = require('./http');
const { handleLogin, handleLogout } = require('./auth');
const {
  handleUserList,
  handleAccCreateLoad,
  handleCheckUsername,
  handleInsertUser,
  handleProfileData,
  handleUserLock,
  handleBetLock,
} = require('./users');
const {
  handleFirstLoginChangePassword,
  handleOwnChangePassword,
  handleUserChangePassword,
} = require('./password');
const {
  handleDipoWidrawData,
  handleCreditData,
  handleChipTransfer,
  handleCreditTransfer,
  handleCreditHistory,
  handleAccountHistory,
  handleBankUserList,
  handleBankDepoWithdraw,
} = require('./banking');
const {
  handleLoginHistory,
  handlePassHistory,
  handleSearchAllUser,
  handleCheckIp,
} = require('./history');
const {
  buildCasinoTabList,
  buildVirtualCasinoList,
} = require('./casino');
const { handleSportGameApi } = require('./sports');
const { isGameApi, proxyGameApi, loadCasinoTableList } = require('./gameProxy');
const { findApiSnapshot, serveApiSnapshot } = require('./static');
const { handleDashboard, handleHeaderBalance } = require('./dashboard');
const { applyGameAccess } = require('./game-access');
const { loadSessionUser, publicError, isSafeApiPath } = require('./security');
const { handleWinners, handleFixtureData2 } = require('./home-data');
const { handleSecureAuthApi } = require('./secure-auth-api');
const {
  handleMarketAnalysis,
  handleReportCurrentBets,
  handleReportAccountStatement,
  handleReportUserWinLoss,
  handleReportProfitLoss,
  handleReportTotalProfitLoss,
  handleReportUserRegister,
  handleReportTurnover,
  handleReportBonus,
  handleFraudList,
  handleReportUserAuthList,
} = require('./reports');

const PUBLIC_APIS = new Set(['login', 'logout', 'changepass-login', 'welcomebanners', 'winners', 'fixturedata2', 'getcasinotablelist']);

function defaultMockForApi(apiPath) {
  if (apiPath === 'winners' || apiPath.startsWith('winners/')) {
    return { status: 200, msg: 'success', data: { t1: [] } };
  }
  if (apiPath === 'fixturedata2' || apiPath.startsWith('fixturedata2/')) {
    return { status: 200, success: true, msg: 'Success', data: [] };
  }
  if (apiPath === 'casino/tablelist') {
    return { status: 200, success: true, msg: 'success', data: [] };
  }
  if (apiPath === 'getcasinotablelist' || apiPath.includes('casinolist')) {
    return { status: 200, msg: 'success', data: { t1: [] } };
  }
  if (apiPath === 'h_p/bal' || apiPath === 'bal') {
    return { status: 200, success: true, msg: 'success', data: { bal: '0.00', bcode: '', exp: '0.00' } };
  }
  return { status: 200, success: true, data: [], msg: 'Mock local response' };
}

async function parseRequestPayload(req) {
  let body = {};
  try {
    body = await readBody(req);
  } catch (_) {
    body = {};
  }

  if (body && typeof body.data === 'string') {
    try {
      return decryptPayload(body.data);
    } catch (_) {
      return body;
    }
  }
  return body;
}

async function handleApi(req, res, reqPath) {
  const apiPath = normalizeApiPath(reqPath);
  if (!isSafeApiPath(apiPath)) {
    return sendEncrypted(res, 200, { success: false, status: 400, msg: 'Invalid request', data: [] });
  }

  if ((apiPath === 'login' || apiPath === 'login/') && req.method === 'POST') {
    return handleLogin(req, res);
  }

  if ((apiPath === 'logout' || apiPath === 'logout/') && (req.method === 'POST' || req.method === 'GET')) {
    return handleLogout(req, res);
  }

  const reqPayload = await parseRequestPayload(req);
  const barePath = apiPath.replace(/\/+$/, '');
  if (!PUBLIC_APIS.has(barePath)) {
    const actor = await loadSessionUser(req, reqPayload || {});
    if (!actor) {
      return sendEncrypted(res, 200, {
        success: false,
        status: 401,
        msg: 'Please login again',
        data: { login: false },
      });
    }
  }

  if (barePath === 'changepass-login') {
    try {
      return sendEncrypted(res, 200, await handleFirstLoginChangePassword(req, reqPayload || {}, res));
    } catch (err) {
      console.error('[changepass-login]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to update password'),
      });
    }
  }

  if (barePath === 'ocp') {
    try {
      return sendEncrypted(res, 200, await handleOwnChangePassword(req, reqPayload || {}, res));
    } catch (err) {
      console.error('[ocp]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to update password'),
      });
    }
  }

  if (barePath === 'user/perchangepass') {
    try {
      return sendEncrypted(res, 200, await handleUserChangePassword(req, reqPayload || {}));
    } catch (err) {
      console.error('[perchangepass]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to update password'),
      });
    }
  }

  {
    const secureAuthResult = await handleSecureAuthApi(barePath, req, reqPayload || {});
    if (secureAuthResult) {
      return sendEncrypted(res, 200, secureAuthResult);
    }
  }

  if (barePath === 'winners') {
    try {
      return sendEncrypted(res, 200, await handleWinners());
    } catch (err) {
      console.error('[winners]', err.message);
      return sendEncrypted(res, 200, { status: 200, msg: 'success', data: { t1: [] } });
    }
  }

  if (barePath === 'fixturedata2') {
    try {
      return sendEncrypted(res, 200, await handleFixtureData2());
    } catch (err) {
      console.error('[fixturedata2]', err.message);
      return sendEncrypted(res, 200, { status: 200, success: true, msg: 'Success', data: [] });
    }
  }

  if (apiPath === 'casino/gettoken') {
    const id = String(reqPayload?.id || 'tv');
    if (id === 'graphic') {
      return sendEncrypted(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: { url: '', token: 'live' },
      });
    }
    return sendEncrypted(res, 200, {
      status: 200,
      success: true,
      msg: 'success',
      data: { token: 'live', id },
    });
  }

  if (apiPath === 'casino/tablist') {
    return sendEncrypted(
      res,
      200,
      await applyGameAccess(req, reqPayload, apiPath, {
        status: 200,
        success: true,
        msg: 'success',
        data: buildCasinoTabList(reqPayload?.type || reqPayload?.gmid || 35),
      })
    );
  }

  if (apiPath === 'vcasino/list') {
    return sendEncrypted(
      res,
      200,
      await applyGameAccess(req, reqPayload, apiPath, {
        status: 200,
        success: true,
        msg: 'success',
        data: buildVirtualCasinoList(),
      })
    );
  }

  const sportGame = await handleSportGameApi(apiPath, reqPayload || {}, req);
  if (sportGame) {
    return sendEncrypted(res, 200, sportGame);
  }

  if (barePath === 'casino/tablelist' || barePath === 'getcasinotablelist') {
    try {
      return sendEncrypted(
        res,
        200,
        await applyGameAccess(req, reqPayload, barePath, await loadCasinoTableList(barePath, reqPayload, req.headers))
      );
    } catch (err) {
      console.error('[casino-tablelist]', err.message);
      return sendEncrypted(res, 200, await applyGameAccess(req, reqPayload, barePath, defaultMockForApi(barePath)));
    }
  }

  if (apiPath === 'acccreateload' || apiPath === 'acccreateload/') {
    try {
      return sendEncrypted(res, 200, await handleAccCreateLoad(req, reqPayload || {}));
    } catch (err) {
      console.error('[acccreateload]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load account form'),
        data: { t1: [], t2: [], t3: [], t4: [] },
      });
    }
  }

  if (apiPath === 'checkun' || apiPath === 'checkun/') {
    try {
      return sendEncrypted(res, 200, await handleCheckUsername(req, reqPayload || {}));
    } catch (err) {
      console.error('[checkun]', err);
      return sendEncrypted(res, 200, { success: false, status: 500, msg: publicError(err, 'Unable to validate username') });
    }
  }

  if (apiPath === 'insertuser' || apiPath === 'insertuser/') {
    try {
      return sendEncrypted(res, 200, await handleInsertUser(req, reqPayload || {}));
    } catch (err) {
      console.error('[insertuser]', err);
      return sendEncrypted(res, 200, { success: false, status: 500, msg: publicError(err, 'Unable to create user') });
    }
  }

  if (apiPath === 'profiledata' || apiPath === 'profiledata/') {
    try {
      return sendEncrypted(res, 200, await handleProfileData(req, reqPayload || {}));
    } catch (err) {
      console.error('[profiledata]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load profile'),
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'userlist' || apiPath === 'activeuserlist' || apiPath === 'userlistpdf') {
    const pdf = apiPath === 'userlistpdf';
    const mode = apiPath === 'activeuserlist' ? 'downline' : apiPath === 'userlist' ? 'active' : '';
    try {
      return sendEncrypted(res, 200, await handleUserList(req, reqPayload || {}, { pdf, mode }));
    } catch (err) {
      console.error('[userlist]', err);
      return sendEncrypted(res, 200, {
        success: true,
        msg: 'Success',
        status: 200,
        data: pdf ? [] : { t1: [], t2: { trow: 0 }, t3: [] },
      });
    }
  }

  if (barePath === 'lock') {
    try {
      return sendEncrypted(res, 200, await handleUserLock(req, reqPayload || {}));
    } catch (err) {
      console.error('[lock]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to update lock status'),
      });
    }
  }

  if (barePath === 'bl') {
    try {
      return sendEncrypted(res, 200, await handleBetLock(req, reqPayload || {}));
    } catch (err) {
      console.error('[bl]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to update bet lock'),
      });
    }
  }

  if (apiPath === 'dipowidrawdata') {
    try {
      return sendEncrypted(res, 200, await handleDipoWidrawData(req, reqPayload || {}));
    } catch (err) {
      console.error('[dipowidrawdata]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load banking data'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'creditdata') {
    try {
      return sendEncrypted(res, 200, await handleCreditData(req, reqPayload || {}));
    } catch (err) {
      console.error('[creditdata]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load credit data'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'ac' || apiPath === 'wc') {
    try {
      return sendEncrypted(
        res,
        200,
        await handleCreditTransfer(req, reqPayload || {}, apiPath === 'ac' ? 'add' : 'withdraw')
      );
    } catch (err) {
      console.error('[credit]', err);
      return sendEncrypted(res, 200, { success: false, msg: publicError(err, 'Credit update failed'), status: 500 });
    }
  }

  if (apiPath === 'report/login-history' || apiPath === 'report/pass-history') {
    const isLogin = apiPath === 'report/login-history';
    try {
      const result = isLogin
        ? await handleLoginHistory(req, reqPayload || {})
        : await handlePassHistory(req, reqPayload || {});
      return sendEncrypted(res, 200, result);
    } catch (err) {
      console.error('[%s]', apiPath, err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load history'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'searchalluser') {
    try {
      return sendEncrypted(res, 200, await handleSearchAllUser(req, reqPayload || {}));
    } catch (err) {
      console.error('[searchalluser]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Search failed'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'report/marketanalysis') {
    try {
      return sendEncrypted(res, 200, await handleMarketAnalysis(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/marketanalysis]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load market analysis'),
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'report/currentbets') {
    try {
      return sendEncrypted(res, 200, await handleReportCurrentBets(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/currentbets]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load current bets'),
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'report/accountstatement') {
    try {
      return sendEncrypted(res, 200, await handleReportAccountStatement(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/accountstatement]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load account statement'),
        data: { t1: { ope: 0 }, t2: [] },
      });
    }
  }

  if (apiPath === 'report/userwinloss') {
    try {
      return sendEncrypted(res, 200, await handleReportUserWinLoss(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/userwinloss]', err);
      return sendEncrypted(res, 200, { success: false, status: 500, msg: publicError(err, 'Unable to load report'), data: [] });
    }
  }

  if (apiPath === 'report/profitloss') {
    try {
      return sendEncrypted(res, 200, await handleReportProfitLoss(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/profitloss]', err);
      return sendEncrypted(res, 200, { success: false, status: 500, msg: publicError(err, 'Unable to load report'), data: { t1: [] } });
    }
  }

  if (apiPath === 'report/totalprofitloss') {
    try {
      return sendEncrypted(res, 200, await handleReportTotalProfitLoss(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/totalprofitloss]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load report'),
        data: { sports: [], casino: [], thirdparty: [], sportbook: [] },
      });
    }
  }

  if (apiPath === 'report/userregister') {
    try {
      return sendEncrypted(res, 200, await handleReportUserRegister(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/userregister]', err);
      return sendEncrypted(res, 200, { success: false, status: 500, msg: publicError(err, 'Unable to load report'), data: { t1: [] } });
    }
  }

  if (apiPath === 'report/turnover') {
    try {
      return sendEncrypted(res, 200, await handleReportTurnover(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/turnover]', err);
      return sendEncrypted(res, 200, {
        success: false,
        status: 500,
        msg: publicError(err, 'Unable to load report'),
        data: { t1: [{ tamt: 0, ltamt: 0 }], t2: [{ tamt: 0, ltamt: 0 }] },
      });
    }
  }

  if (apiPath === 'report/bonus') {
    try {
      return sendEncrypted(res, 200, await handleReportBonus(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/bonus]', err);
      return sendEncrypted(res, 200, { success: true, status: 200, msg: 'Success', data: [] });
    }
  }

  if (apiPath === 'fraud/rptfraudlst' || apiPath === 'fraud/rptfraudnoticelst') {
    try {
      return sendEncrypted(res, 200, await handleFraudList(req, reqPayload || {}));
    } catch (err) {
      console.error('[fraud]', err);
      return sendEncrypted(res, 200, { success: true, status: 200, msg: 'Success', data: { t1: [] } });
    }
  }

  if (apiPath === 'report/userauthlist') {
    try {
      return sendEncrypted(res, 200, await handleReportUserAuthList(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/userauthlist]', err);
      return sendEncrypted(res, 200, { success: true, status: 200, msg: 'Success', data: [] });
    }
  }

  if (apiPath === 'report/checkip') {
    try {
      return sendEncrypted(res, 200, await handleCheckIp(req, reqPayload || {}));
    } catch (err) {
      console.error('[report/checkip]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'IP lookup failed'),
        status: 500,
        data: {},
      });
    }
  }

  if (apiPath === 'acchistrorydata') {
    try {
      return sendEncrypted(res, 200, await handleAccountHistory(req, reqPayload || {}));
    } catch (err) {
      console.error('[acchistrorydata]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load account history'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'credithistorydata') {
    try {
      return sendEncrypted(res, 200, await handleCreditHistory(req, reqPayload || {}));
    } catch (err) {
      console.error('[credithistorydata]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load credit history'),
        status: 500,
        data: { t1: [] },
      });
    }
  }

  if (apiPath === 'h_p/bal' || apiPath === 'bal') {
    try {
      const actor = await loadSessionUser(req, reqPayload || {});
      return sendEncrypted(res, 200, await handleHeaderBalance(actor));
    } catch (err) {
      console.error('[h_p/bal]', err);
      return sendEncrypted(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: { bal: '0.00', bcode: '', exp: '0.00' },
      });
    }
  }

  if (apiPath === 'dashboard' || apiPath === 'dashboard/') {
    try {
      const actor = await loadSessionUser(req, reqPayload || {});
      return sendEncrypted(res, 200, await handleDashboard(actor));
    } catch (err) {
      console.error('[dashboard]', err);
      return sendEncrypted(res, 200, {
        status: 200,
        success: true,
        msg: 'success',
        data: [{ sbal: 0, cbal: 0, tpbal: 0, crebal: 0, allbal: 0, ubal: 0, dbal: 0 }],
      });
    }
  }

  if (apiPath === 'bankuserlist' || apiPath === 'bankuserlistpdf') {
    try {
      return sendEncrypted(
        res,
        200,
        await handleBankUserList(req, reqPayload || {}, { pdf: apiPath === 'bankuserlistpdf' })
      );
    } catch (err) {
      console.error('[bankuserlist]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Unable to load bank users'),
        status: 500,
        data: apiPath === 'bankuserlistpdf' ? [] : { t1: [], t2: { trow: 0 } },
      });
    }
  }

  if (apiPath === 'bankdepowithdraw') {
    try {
      return sendEncrypted(res, 200, await handleBankDepoWithdraw(req, reqPayload || {}));
    } catch (err) {
      console.error('[bankdepowithdraw]', err);
      return sendEncrypted(res, 200, {
        success: false,
        msg: publicError(err, 'Transfer failed'),
        status: 500,
      });
    }
  }

  if (apiPath === 'cg' || apiPath === 'wg') {
    try {
      return sendEncrypted(res, 200, await handleChipTransfer(req, reqPayload || {}, apiPath === 'cg' ? 'deposit' : 'withdraw'));
    } catch (err) {
      console.error('[chip]', err);
      return sendEncrypted(res, 200, { success: false, msg: publicError(err, 'Transfer failed'), status: 500 });
    }
  }

  const snapshotFirst = new Set([
    'getmid',
    'treedata',
    'welcomebanners',
  ]);
  const snapshot = findApiSnapshot(reqPath);
  if (snapshot && snapshotFirst.has(apiPath.replace(/\/+$/, ''))) {
    return serveApiSnapshot(snapshot, res);
  }

  if (isGameApi(apiPath)) {
    try {
      const remote = await applyGameAccess(
        req,
        reqPayload,
        apiPath,
        await proxyGameApi(apiPath, reqPayload, req.headers)
      );
      return sendEncrypted(res, 200, remote);
    } catch (err) {
      console.error('[game-proxy]', apiPath, err.message);
      if (snapshot) {
        return serveApiSnapshot(snapshot, res);
      }
      return sendEncrypted(res, 200, {
        status: 502,
        msg: publicError(err, 'Game API unavailable'),
        data: { t1: [] },
      });
    }
  }

  if (snapshot) {
    return serveApiSnapshot(snapshot, res);
  }

  return sendEncrypted(res, 200, defaultMockForApi(apiPath));
}

module.exports = { handleApi };
