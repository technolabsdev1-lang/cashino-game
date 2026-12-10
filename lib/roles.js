/**
 * Account roles shared by the user site and the admin panel.
 * Admin config re-exports these so existing admin imports stay valid.
 */

const FULL_PCODE =
  'dashboard,ma,ulist,uinsert,bank,raccst,reportpl,reportcb,reportuh,glock,casinores,lcasinores,casinolist,events,searchanalysis,loginuc,withdraw,depo,creditref,uinfo,upass,ulock,block,reporttu,cpnrpt,activeusr,agassign,uregrpt,totpl,uwinloss';

const DOWNLINE_PCODE =
  'dashboard,ma,ulist,activeusr,uinsert,bank,raccst,reportpl,reportcb,reportuh,casinores,lcasinores,casinolist,events,withdraw,depo,creditref,uinfo,upass,ulock,reporttu,cpnrpt,totpl,uwinloss';

const ROLE_ALIASES = {
  owner: 'owner',
  admin: 'admin',
  superadmin: 'superadmin',
  sadmin: 'superadmin',
  sadm: 'superadmin',
  subadmin: 'subadmin',
  subadm: 'subadmin',
  supermaster: 'supermaster',
  smaster: 'supermaster',
  master: 'master',
  mdl: 'master',
  agent: 'agent',
  dl: 'agent',
  smdl: 'supermaster',
  user: 'user',
};

const STAFF_ROLES = new Set(['owner', 'admin', 'superadmin', 'subadmin', 'supermaster']);
const PANEL_ROLES = new Set(['owner', 'admin', 'superadmin', 'subadmin', 'supermaster', 'master', 'agent']);
const STAFF_USERNAMES = new Set(['admin', 'superadmin', 'subadmin', 'owner']);

const PANEL_USER_TYPES = [
  { lvlno: 1, lname: 'Super Admin', role: 'superadmin' },
  { lvlno: 2, lname: 'Admin', role: 'admin' },
  { lvlno: 3, lname: 'Super Master', role: 'supermaster' },
  { lvlno: 4, lname: 'Master', role: 'master' },
  { lvlno: 6, lname: 'Agent', role: 'agent' },
  { lvlno: 7, lname: 'User', role: 'user' },
];

function normalizeRole(role) {
  const raw = String(role || '').trim().toLowerCase();
  const compact = raw.replace(/[\s_-]+/g, '');
  return ROLE_ALIASES[compact] || ROLE_ALIASES[raw] || raw || 'user';
}

function isStaffRole(role, username) {
  if (STAFF_ROLES.has(normalizeRole(role))) return true;
  return STAFF_USERNAMES.has(String(username || '').trim().toLowerCase());
}

function isPanelRole(role, username) {
  if (isStaffRole(role, username)) return true;
  return PANEL_ROLES.has(normalizeRole(role));
}

function isPlayerRole(role, username) {
  if (isPanelRole(role, username)) return false;
  return normalizeRole(role || 'user') === 'user';
}

function pcodeForRole(role, username) {
  const normalized = normalizeRole(role);
  if (isStaffRole(normalized, username) || normalized === 'supermaster') {
    return FULL_PCODE;
  }
  if (normalized === 'master' || normalized === 'agent') {
    return DOWNLINE_PCODE;
  }
  return '';
}

function panelLvlForRole(role, username) {
  const normalized = normalizeRole(role);
  if (normalized === 'owner' || normalized === 'superadmin' || String(username || '').toLowerCase() === 'sadmin') {
    return 1;
  }
  if (normalized === 'admin' || normalized === 'subadmin') return 2;
  if (normalized === 'supermaster') return 3;
  if (normalized === 'master') return 4;
  if (normalized === 'agent') return 6;
  return 7;
}

function createableUserTypes(role, username) {
  const lvl = panelLvlForRole(role, username);
  return PANEL_USER_TYPES.filter((item) => item.lvlno > lvl);
}

function roleFromLvlno(lvlno) {
  const hit = PANEL_USER_TYPES.find((item) => Number(item.lvlno) === Number(lvlno));
  return hit ? hit.role : 'user';
}

// 1 Secure Auth app, 2 Telegram, 3 Google Auth. Players are not part of this rule.
const AUTH_METHOD_LABEL = {
  0: 'Disabled',
  1: 'Secure Auth app',
  2: 'Telegram',
  3: 'Google Auth',
};

function authMethodLabel(authId) {
  return AUTH_METHOD_LABEL[Number(authId) || 0] || 'Disabled';
}

function withdrawRequiresSecureAuth(role) {
  return normalizeRole(role) !== 'user';
}

module.exports = {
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
  AUTH_METHOD_LABEL,
  authMethodLabel,
  withdrawRequiresSecureAuth,
};
