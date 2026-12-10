const fs = require('fs');
const path = require('path');
const { ROOT_DIR, PUBLIC_DIR, SHARED_PUBLIC_DIR, SITE_DIR, DATA_DIR, SEARCH_DIRS, MIME_TYPES, STATIC_ALIASES, FULL_PCODE, DOWNLINE_PCODE } = require('./config');
const { sanitizeRequestPath, isSafeStaticFile } = require('./security');
const { sendEncrypted } = require('./http');
const { buildSettingsPageScript, buildSettingsMenuRender } = require('./settings');
const { buildWageringPageScript } = require('./wagering');
const { decryptPayload } = require('./crypto');
const { stripRemoteApiLeak } = require('./hide-remote');
const { rewriteFontCss } = require('./cdn-fallback');
const { compressBuffer, pickEncoded } = require('../../lib/http');

// Changes whenever the server-side bundle injections change, so browsers stop
// serving a cached bundle that is missing newly injected menu items.
const INJECTION_VERSION = (() => {
  try {
    const stamps = ['static.js', 'settings.js', path.join('..', 'public', 'js', 'users-lock-toggles.js'), path.join('..', 'public', 'js', 'admin-scoreboard.js')].map((file) =>
      Math.floor(fs.statSync(path.join(__dirname, file)).mtimeMs)
    );
    return String(Math.max(...stamps));
  } catch (_) {
    return '1';
  }
})();

const HTML_PATCHES = [
  [
    /\\x57\\x65\\x6c\\x63\\x6f\\x6d\\x65\\x20\\x74\\x6f\\x20\\x61\\x6c\\x6c\\x70\\x61\\x6e\\x65\\x6c\\x37\\x37\\x37\\x2e\\x6e\\x6f\\x77/g,
    '\\x57\\x65\\x6c\\x63\\x6f\\x6d\\x65\\x20\\x74\\x6f\\x20\\x50\\x48\\x42\\x4a\\x4b\\x37\\x37\\x37',
  ],
  [/Welcome to Admin Panel/g, 'Welcome to PHBJL777'],
  [/Welcome to allpanel777\.(?:now|com)/gi, 'Welcome to PHBJL777'],
  [
    /t\("p",\{staticClass:"text-muted fw-medium"\},\[a\._v\("Balance"\)\]\)/g,
    't("p",{staticClass:"text-muted fw-medium"},[a._v("Total Balance")])',
  ],
  // Home dashboard: re-read Credit / All / Settlement every 5s while the tab is
  // visible. The refresh is silent so a dropped request never raises an alert.
  [
    /getDashboard:function\(\)\{var a=this;i\.a\.callApi\("dashboard"\)/,
    'refreshDashboard:function(){var a=this;i.a.callApi("dashboard").then((function(t){if(t&&200==t.status&&t.data&&t.data[0]){var d=t.data[0];a.dashboardData=d,a.series[0].data=[d.sbal,d.cbal,d.tpbal,parseInt(d.sbal+d.cbal+d.tpbal)],a.series1[0].data=[d.crebal,d.allbal,parseInt(d.allbal-d.crebal),d.ubal,d.dbal]}})).catch((function(){}))},getDashboard:function(){var a=this;i.a.callApi("dashboard")',
  ],
  [
    /this\.getDashboard\(\),/,
    'this.getDashboard(),this.dashboardTimer=setInterval(function(){document.hidden||this.refreshDashboard()}.bind(this),5e3),',
  ],
  [
    /hideWelcomeBanner:function\(\)\{this\.\$refs\.welcomeBannerModal\.hide\(\)\}\},beforeDestroy:function\(\)\{\}\}/,
    'hideWelcomeBanner:function(){this.$refs.welcomeBannerModal.hide()}},beforeDestroy:function(){clearInterval(this.dashboardTimer)}}',
  ],
  // The user list used to preload a fake transaction code.
  [/mpassword:"Admin567"/g, 'mpassword:""'],
  // Create Account: the Partnership Type dropdown is hidden and every account is
  // created as "Partnership With No Return" (ptid 2), so only that single input
  // is left. The block itself stays hidden for user accounts (newlvlno 7),
  // which the surrounding "7"!=a.user.newlvlno check already handles.
  [
    /a\.user\.lvlno=t\.data\.t1\[0\]\.lvlno,a\.user\.lvlno>=3&&\(a\.user\.ptype=a\.ptypeOpt\[0\]\.ptid,a\.fillValue\(\)\)/g,
    'a.user.lvlno=t.data.t1[0].lvlno,a.user.ptype="2",_.findIndex(a.ptypeOpt,function(o){return"2"==o.ptid})>=0&&a.fillValue()',
  ],
  [/ptype:"",newlvlno:0/g, 'ptype:"2",newlvlno:0'],
  [/ptype:"",lvlno:""/g, 'ptype:"2",lvlno:""'],
  [
    /src="\/js\/(admin\.bundle\.[a-z0-9]+\.js)(?:\?[^"]*)?"/g,
    `src="/js/$1?v=${INJECTION_VERSION}"`,
  ],
  [
    /href="\/js\/(admin\.bundle\.[a-z0-9]+\.js)(?:\?[^"]*)?"/g,
    `href="/js/$1?v=${INJECTION_VERSION}"`,
  ],
  [
    /\[a\._v\("Disabled Account List"\)\]\)\],1\),a\._v\(" "\),t\("li",\[t\("router-link",\{staticClass:"side-nav-link-ref",attrs:\{to:"\/admin\/settings\/sports"\}/g,
    '[a._v("Disabled Account List")])],1),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/settings/delete-user"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("Delete User")])],1),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/settings/sports"}',
  ],
  [/https:\/\/api\.ipify\.org\?format=jsonp&callback=\?/g, '/local/client-ip'],
  [/https?:\/\/fonts\.googleapis\.com\/css[^)"'\s]*/gi, '/css/google-fonts.css'],
  [/https?:\/\/fonts\.googleapis\.com/gi, '/fonts.googleapis.com'],
  [/https?:\/\/fonts\.gstatic\.com/gi, '/fonts.gstatic.com'],
  // Secure Auth: use local companions instead of remote APK / Telegram bot
  [
    /this\.auth_apk_url="\/sitethemedata\.com\/authp_apk\/SecureAuthApp-2\.0\.apk"/g,
    'this.auth_apk_url="/secure-auth-app"',
  ],
  [
    /this\.auth_apk_url=""\.concat\(AUTH_APK_URL,"SecureAuthApp-2\.0\.apk"\)/g,
    'this.auth_apk_url="/secure-auth-app"',
  ],
  [
    /this\.botName="secure_auth_bot"/g,
    'this.botName=(window.SECURE_AUTH_BOT||"secure_auth_bot")',
  ],
  [
    /this\.botName="securisep_auth_bot"/g,
    'this.botName=(window.SECURE_AUTH_BOT||"securisep_auth_bot")',
  ],
  [
    /href:"https:\/\/t\.me\/"\.concat\(a\.botName,"\?start"\)/g,
    'href:"/tg-connect?bot=".concat(a.botName)',
  ],
  [
    /attrs:\{href:a\.auth_apk_url\}/g,
    'attrs:{href:a.auth_apk_url+"?code="+a.tokenval,target:"_blank"}',
  ],
  [
    /i\.a\.callApi\("user\/authon",\{\}\)\.then\(\(function\(a\)\{t\.loading=!1,200==a\.status\?t\.tokenval=a\.data:\(t\.tokenval="",403!=a\.status&&t\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:a\.msg\}\)\)\}\)/g,
    'i.a.callApi("user/authon",{}).then((function(a){t.loading=!1,200==a.status?(t.tokenval=a.data,t.getAuth()):(t.tokenval="",403!=a.status&&t.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:a.msg}))})',
  ],
  [
    /i\.a\.callApi\("user\/authongoogleverify",\{code:this\.authoff\.code\}\)\.then\(\(function\(t\)\{a\.loading=!1,200==t\.status\?a\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"success",text:t\.msg\}\):\(a\.\$refs\.otpInput\.clearInput\(\),403!=t\.status&&a\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:t\.msg\}\)\)\}\)/g,
    'i.a.callApi("user/authongoogleverify",{code:this.authoff.code}).then((function(t){a.loading=!1,200==t.status?(a.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"success",text:t.msg}),a.getAuth()):(a.$refs.otpInput.clearInput(),403!=t.status&&a.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:t.msg}))})',
  ],
  [
    /i\.a\.callApi\("user\/authontele",\{password:this\.tdata\.password\}\)\.then\(\(function\(t\)\{200==t\.status&&\(a\.tdata\.connectionId=t\.data,a\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"success",text:t\.msg\}\)\),a\.loading=!1\}\)/g,
    'i.a.callApi("user/authontele",{password:this.tdata.password}).then((function(t){200==t.status&&(a.tdata.connectionId=t.data,a._telePoll&&clearInterval(a._telePoll),a._telePoll=setInterval(function(){a.getAuth(),2==a.authId&&(clearInterval(a._telePoll),a._telePoll=null)},2e3),a.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:8e3,icon:"success",text:t.msg})),a.loading=!1})',
  ],
  [/type="[a-f0-9]+-text\/javascript"/gi, 'type="text/javascript"'],
  [/0==a\.userList\.length/g, '0==((a.userList&&a.userList.length)||0)'],
  [/a\.DipoWidrawData\.length>0/g, '((a.DipoWidrawData&&a.DipoWidrawData.length)||0)>0'],
  [/a\.CreditData\.length>0/g, '((a.CreditData&&a.CreditData.length)||0)>0'],
  // Excel export: getExportData() returns a Promise — never check .length on it.
  [
    /fetchExcelData:function\(\)\{var a;return this\.\$store\.state\.isLoading=!0,0!==\(a=this\.getExportData\(\)\)\.length&&a\}/g,
    'fetchExcelData:function(){return this.$store.state.isLoading=!0,this.getExportData()}',
  ],
  // PDF/Excel userlist: guard utype/pship so a bad row cannot abort the whole export.
  [
    /"user"!=s\[t\]\.utype\.toLowerCase\(\)\?s\[t\]\.plper=parseFloat\(\(100-parseInt\(s\[t\]\.pship\.split\(" "\)\[0\]\)\)\*s\[t\]\.pl\/100\)\.toFixed\(2\):\(s\[t\]\.bal=s\[t\]\.subgen-s\[t\]\.expo,s\[t\]\.plper="-"\)/g,
    '"user"!=String(s[t].utype||"").toLowerCase()?s[t].plper=parseFloat((100-parseInt(String(s[t].pship||"0").split(" ")[0]||"0",10)||0)*Number(s[t].pl||0)/100).toFixed(2):(s[t].bal=Number(s[t].subgen||0)-Number(s[t].expo||0),s[t].plper="-")',
  ],
  // Ensure export APIs always iterate an array (mock/object shapes used to export blank files).
  [
    /t\.success\?s=t\.data:\(a\.\$store\.state\.isLoading=!1,a\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:t\.msg\}\)\)/g,
    't.success?s=Array.isArray(t.data)?t.data:(t.data&&t.data.t1)||[]:(a.$store.state.isLoading=!1,a.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,icon:"error",text:t.msg}))',
  ],
  [
    /t\.success\?s=t\.data:\(a\.\$store\.state\.isLoading=!1,a\.\$swal\(\{toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,type:"error",text:t\.msg\}\)\)/g,
    't.success?s=Array.isArray(t.data)?t.data:(t.data&&t.data.t1)||[]:(a.$store.state.isLoading=!1,a.$swal({toast:!0,position:"top-end",showConfirmButton:!1,timer:3e3,type:"error",text:t.msg}))',
  ],
  [
    /updatePermission:function\(a,t\)\{var s=t\.split\(","\)/g,
    'updatePermission:function(a,t){var s=String(t||"").split(",")',
  ],
  [
    /initialiseStore:function\(a\)\{if\(localStorage\.getItem\("admin_user"\)\)\{var t=JSON\.parse\(localStorage\.getItem\("admin_user"\)\);a\.adminUser=t,this\.commit\("updatePermission",t\.pcode\)\}/g,
    'initialiseStore:function(a){if(localStorage.getItem("admin_user")){var t=JSON.parse(localStorage.getItem("admin_user"));if(t&&void 0!==t.value){try{t="string"==typeof t.value?JSON.parse(t.value):t.value}catch(e){t=t.value}}if("string"==typeof t){try{t=JSON.parse(t)}catch(e){t=null}}t&&"object"==typeof t&&(a.adminUser=t,this.commit("updatePermission",t.pcode||""))}',
  ],
  [
    /if\(localStorage\.getItem\("admin_user"\)\)\{var i=JSON\.parse\(localStorage\.getItem\("admin_user"\)\);e\.a\.commit\("updatePermission",i\.pcode\)\}/g,
    'if(localStorage.getItem("admin_user")){var i=JSON.parse(localStorage.getItem("admin_user"));if(i&&void 0!==i.value){try{i="string"==typeof i.value?JSON.parse(i.value):i.value}catch(e){i=i.value}}if("string"==typeof i){try{i=JSON.parse(i)}catch(e){i=null}}e.a.commit("updatePermission",(i&&i.pcode)||"")}',
  ],
  [
    /t\.data\.pcode\.toLowerCase\(\)/g,
    'String(t.data.pcode||"").toLowerCase()',
  ],
  [
    /JSON\.parse\(this\.\$ls\.get\("admin_user"\)\)/g,
    '(function(u){if(!u)return null;if(typeof u==="object")return u;try{return JSON.parse(u)}catch(e){return null}})(this.$ls.get("admin_user"))',
  ],
  [
    /id:"side-menu"\}\},\s*\[a\.\$store\.state\.acl\.dashboard\?t\("li",\[t\("router-link",\{staticClass:"side-nav-link-ref",attrs:\{to:\{name:"home"\}\}/g,
    'id:"side-menu"}},[t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:{name:"home"}}',
  ],
  [
    /path:"\/admin\/",name:"dashboard",component:v\.a,children:\[\{path:"\/admin\/home"/g,
    'path:"/admin/",name:"dashboard",component:v.a,redirect:"/admin/home",children:[{path:"/admin/home"',
  ],
  [
    /this\.\$store\.state\.acl\.dashboard&&this\.getDashboard\(\)/g,
    'this.getDashboard()',
  ],
  [
    /200==t\.status\?a\.casinoList=t\.data:a\.casinoList=\[\]/g,
    '200==t.status?a.casinoList=Array.isArray(t.data)?t.data:(t.data&&t.data.t1)||[]:a.casinoList=[]',
  ],
  [
    /value:a\.casinoBannersPath\+s\.imgpath,expression:"casinoBannersPath \+ table\.imgpath"/g,
    // Path already includes .../casino_icons/lc/ — only append the file name.
    'value:a.casinoBannersPath+String(s.imgpath||"").split("/").filter(Boolean).pop(),expression:"casinoBannersPath + (table.imgpath||\'\').split(\'/\').filter(Boolean).pop()"',
  ],
  [
    // Undo older bad patch that produced .../lc//lc/file.jpg
    /value:a\.casinoBannersPath\+"\/lc\/"\+String\(s\.imgpath\|\|""\)\.split\("\/"\)\.pop\(\),expression:"casinoBannersPath \+ '\/lc\/' \+ table\.imgpath"/g,
    'value:a.casinoBannersPath+String(s.imgpath||"").split("/").filter(Boolean).pop(),expression:"casinoBannersPath + (table.imgpath||\'\').split(\'/\').filter(Boolean).pop()"',
  ],
  [
    // Enable B st / U st switches (were hard-disabled display-only).
    /key:"cell\(bact\)",fn:function\(s\)\{return\[t\("b-form-checkbox",\{staticClass:"mb-1",attrs:\{disabled:"",switch:""\}/g,
    'key:"cell(bact)",fn:function(s){return[t("b-form-checkbox",{staticClass:"mb-1 ap-lock-switch",attrs:{"data-ap-lock":"bact",switch:""}',
  ],
  [
    /key:"cell\(uact\)",fn:function\(s\)\{return\[t\("b-form-checkbox",\{staticClass:"mb-1",attrs:\{disabled:"",switch:""\}/g,
    'key:"cell(uact)",fn:function(s){return[t("b-form-checkbox",{staticClass:"mb-1 ap-lock-switch",attrs:{"data-ap-lock":"uact",switch:""}',
  ],
  [
    /return _\.get\(t,"route"\)/g,
    'return _.get(t,"route")||a',
  ],
  [
    /component:m\.a\}\],\{path:"\/admin\/market-analysis"/g,
    'component:m.a},{path:"/admin/market-analysis"',
  ],
  [
    /path:"\/admin\/settings\/userlock",name:"UserLock",component:B\.a,meta:\{per:"ulock"\}\}(?!,\{path:"\/admin\/settings\/:page")/g,
    'path:"/admin/settings/userlock",name:"UserLock",component:B.a,meta:{per:"ulock"}},{path:"/admin/withdraw-wagering",name:"WithdrawWagering",component:window.__WithdrawWageringPage},{path:"/admin/settings/:page",name:"SettingsPage",component:window.__LocalSettingsPage}',
  ],
  [
    /t\("span",\[a\._v\("Bank"\)\]\)\]\],1\):a\._e\(\),a\._v\(" "\),a\.\$store\.state\.acl\.raccst\|\|/g,
    `t("span",[a._v("Bank")])])],1):a._e(),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/withdraw-wagering"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("Withdraw Wagering")])],1),a._v(" "),${buildSettingsMenuRender()},a._v(" "),a.$store.state.acl.raccst||`,
  ],
  [
    // The saved admin bundle already contains an older Settings submenu. Insert the
    // settlement item when that copy does not have it yet.
    /to:"\/admin\/settings\/cheat-bet"\},nativeOn:\{click:function\(t\)\{return a\.\$helpers\.toggleSideBar\.apply\(null,arguments\)\}\}\},\[a\._v\("Cheat Bet"\)\]\)\],1\)(?!,a\._v\(" "\),t\("li",\[t\("router-link",\{staticClass:"side-nav-link-ref",attrs:\{to:"\/admin\/settings\/open-bets")/g,
    'to:"/admin/settings/cheat-bet"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("Cheat Bet")])],1),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/settings/open-bets"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("Open Bet Settlement")])],1)',
  ],
  [
    /\{text:"User History",active:!0\}\],reportFields:\[\{key:"uname",label:"Username",sortable:!0\},\{key:"edt",label:"Date"\},\{key:"ip",label:"IP"\},\{key:"action",label:"Detail"\}\],listColumns:\{"User Name":"uname",Date:"edt",IP:"ip"\},pdfColumn:\[\{title:"User Name",dataKey:"uname"\},\{title:"Date",dataKey:"edt"\},\{title:"IP",dataKey:"ip"\}\]/g,
    '{text:"User History",active:!0}],reportFields:[{key:"uname",label:"Username",sortable:!0},{key:"edt",label:"Date"},{key:"ip",label:"IP"},{key:"city",label:"City"},{key:"country",label:"Country"},{key:"action",label:"Detail"}],listColumns:{"User Name":"uname",Date:"edt",IP:"ip",City:"city",Country:"country"},pdfColumn:[{title:"User Name",dataKey:"uname"},{title:"Date",dataKey:"edt"},{title:"IP",dataKey:"ip"},{title:"City",dataKey:"city"},{title:"Country",dataKey:"country"}]',
  ],
  [
    /to:"\/admin\/settings\/casino-platform"\},nativeOn:\{click:function\(t\)\{return a\.\$helpers\.toggleSideBar\.apply\(null,arguments\)\}\}\},\[a\._v\("Casino Platform Management"\)\]\)\],1\),a\._v\(" "\),t\("li",\[t\("router-link",\{staticClass:"side-nav-link-ref",attrs:\{to:"\/admin\/settings\/sport-main-market"(?!")/g,
    'to:"/admin/settings/casino-platform"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("Casino Platform Management")])],1),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/settings/user-game-access"},nativeOn:{click:function(t){return a.$helpers.toggleSideBar.apply(null,arguments)}}},[a._v("User Game Access")])],1),a._v(" "),t("li",[t("router-link",{staticClass:"side-nav-link-ref",attrs:{to:"/admin/settings/sport-main-market"',
  ],
  [
    /i\.a\.callApi\("acccreateload",\{\}\)/g,
    'i.a.callApi("acccreateload",(function(){var u=null;try{u=JSON.parse(localStorage.getItem("admin_user")||"null");if(u&&u.value){u=typeof u.value==="string"?JSON.parse(u.value):u.value}}catch(e){u=null}return{uname:u&&(u.uname||u.username)||"",username:u&&(u.uname||u.username)||"",role:u&&u.role||"",lvl:u&&u.lvl,guid:u&&u.guid,token:localStorage.getItem("admin_token")||(u&&u.token)||""}}()))',
  ],
  [
    /6==a\.username\.lvl&&"3"!=a\.\$store\.getters\.themeType&&"6"!=a\.\$store\.getters\.themeType&&"7"!=a\.\$store\.getters\.themeType\?t\("b-dropdown-item"/g,
    't("b-dropdown-item"',
  ],
  [
    /a\.user\.lvlno>=3\?t\("div",\{staticClass:"form-group tag-select"\},\[a\._m\(4\)/g,
    '1?t("div",{staticClass:"form-group tag-select"},[a._m(4)',
  ],
  [
    /a\.user\.lvlno<3\?t\("div",\{staticClass:"form-group tag-select"\},\[t\("label",\[a\._v\("Partnership Type:"\)\]\)/g,
    // Partnership Type is fixed to "Partnership With No Return" (ptid 2), so the
    // dropdown is hidden and only its single input is left on the form.
    '!1?t("div",{staticClass:"form-group tag-select"},[t("label",[a._v("Partnership Type:")])',
  ],
  [
    /"7"!=a\.user\.newlvlno\|\|3==a\.user\.ptype\?\[t\("h4",\{staticClass:"card-title"\},\[a\._v\("Partnership Information"\)\]\)/g,
    // Partnership Information is hidden when a user (lvlno 7) is being created.
    '"7"!=a.user.newlvlno?[t("h4",{staticClass:"card-title"},[a._v("Partnership Information")])',
  ],
  [
    /Set Buttons\\n          "\)\]\),1\):a\._e\(\)/g,
    'Set Buttons\\n          ")]),1)',
  ],
  // Insert User form — green border when field validation succeeds
  [
    /class:\[\{"is-invalid":a\.verrors\.first\("InserUserAccount\.username"\)\|\|2==a\.isUserNameAvailable\},\{"is-valid":1==a\.isUserNameAvailable\}\]/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.username")||2==a.isUserNameAvailable},{"is-valid":1==a.isUserNameAvailable&&!a.verrors.first("InserUserAccount.username")}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.fullname"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.fullname")},{"is-valid":!a.verrors.first("InserUserAccount.fullname")&&a.user.fullname}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.password"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.password")},{"is-valid":!a.verrors.first("InserUserAccount.password")&&a.user.password}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.cpassword"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.cpassword")},{"is-valid":!a.verrors.first("InserUserAccount.cpassword")&&a.user.cpassword}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.city"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.city")},{"is-valid":!a.verrors.first("InserUserAccount.city")&&a.user.city}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.mono"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.mono")},{"is-valid":!a.verrors.first("InserUserAccount.mono")&&a.user.mono}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.camt"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.camt")},{"is-valid":!a.verrors.first("InserUserAccount.camt")&&""!==a.user.camt&&null!=a.user.camt}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.newlvlno"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.newlvlno")},{"is-valid":!a.verrors.first("InserUserAccount.newlvlno")&&a.user.newlvlno&&0!=a.user.newlvlno}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.ptype"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.ptype")},{"is-valid":!a.verrors.first("InserUserAccount.ptype")&&a.user.ptype}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.spart"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.spart")},{"is-valid":!a.verrors.first("InserUserAccount.spart")&&""!==a.user.spart&&null!=a.user.spart}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.spart1"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.spart1")},{"is-valid":!a.verrors.first("InserUserAccount.spart1")&&""!==a.user.spart1&&null!=a.user.spart1}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.point"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.point")},{"is-valid":!a.verrors.first("InserUserAccount.point")&&""!==a.user.point&&null!=a.user.point}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.comm"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.comm")},{"is-valid":!a.verrors.first("InserUserAccount.comm")&&""!==a.user.comm&&null!=a.user.comm}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.remark"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.remark")},{"is-valid":!a.verrors.first("InserUserAccount.remark")&&a.user.remark}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("InserUserAccount\.mpassword"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("InserUserAccount.mpassword")},{"is-valid":!a.verrors.first("InserUserAccount.mpassword")&&a.user.mpassword}]',
  ],
  [
    /class:\[\{"is-invalid":a\.verrors\.first\("userInsert\.uname"\)\|\|2==a\.isUserNameAvailable\},\{"is-valid":1==a\.isUserNameAvailable\}\]/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.uname")||2==a.isUserNameAvailable},{"is-valid":1==a.isUserNameAvailable&&!a.verrors.first("userInsert.uname")}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("userInsert\.fullname"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.fullname")},{"is-valid":!a.verrors.first("userInsert.fullname")&&a.formData.fullname}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("userInsert\.password"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.password")},{"is-valid":!a.verrors.first("userInsert.password")&&a.formData.pass}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("userInsert\.cpass"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.cpass")},{"is-valid":!a.verrors.first("userInsert.cpass")&&a.formData.cpass}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("userInsert\.plist"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.plist")},{"is-valid":!a.verrors.first("userInsert.plist")&&a.formData.plist&&a.formData.plist.length}]',
  ],
  [
    /class:\{"is-invalid":a\.verrors\.first\("userInsert\.mpass"\)\}/g,
    'class:[{"is-invalid":a.verrors.first("userInsert.mpass")},{"is-valid":!a.verrors.first("userInsert.mpass")&&a.formData.mpass}]',
  ],
  // Live CDN image/icon/banner URLs → same-origin local aliases
  [/https:\/\/sitethemedata\.com\//g, '/sitethemedata.com/'],
  [/http:\/\/sitethemedata\.com\//g, '/sitethemedata.com/'],
  [/https:\/\/wver\.sprintstaticdata\.com\//g, '/wver.sprintstaticdata.com/'],
  [/http:\/\/wver\.sprintstaticdata\.com\//g, '/wver.sprintstaticdata.com/'],
  [
    /\\x68\\x74\\x74\\x70\\x73\\x3a\\x2f\\x2f\\x73\\x69\\x74\\x65\\x74\\x68\\x65\\x6d\\x65\\x64\\x61\\x74\\x61\\x2e\\x63\\x6f\\x6d/g,
    '\\x2f\\x73\\x69\\x74\\x65\\x74\\x68\\x65\\x6d\\x65\\x64\\x61\\x74\\x61\\x2e\\x63\\x6f\\x6d',
  ],
  [
    /\\x68\\x74\\x74\\x70\\x73\\x3a\\x2f\\x2f\\x77\\x76\\x65\\x72\\x2e\\x73\\x70\\x72\\x69\\x6e\\x74\\x73\\x74\\x61\\x74\\x69\\x63\\x64\\x61\\x74\\x61\\x2e\\x63\\x6f\\x6d/g,
    '\\x2f\\x77\\x76\\x65\\x72\\x2e\\x73\\x70\\x72\\x69\\x6e\\x74\\x73\\x74\\x61\\x74\\x69\\x63\\x64\\x61\\x74\\x61\\x2e\\x63\\x6f\\x6d',
  ],
  [/wver\.sprintstata\.com/g, 'wver.sprintstaticdata.com'],
  // After admin logout, leave the admin SPA and open the Main User Site.
  [
    /logoutData:\{url:"logout",method:"POST",redirect:"\/",makeRequest:!0,timeout:3e4\}/g,
    'logoutData:{url:"logout",method:"POST",redirect:false,makeRequest:!0,timeout:3e4}',
  ],
  [
    /\$auth\.logout\(\),this\.\$router\.push\(\{name:"login"\}\)/g,
    '$auth.logout(),window.location.replace("/")',
  ],
  [
    /\$auth\.logout\(\),s\.\$router\.push\(\{name:"login"\}\)/g,
    '$auth.logout(),window.location.replace("/")',
  ],
  // Keep admin session across refresh: vue-auth requires a rememberMe cookie.
  // Login previously used rememberMe:false, and on localhost the cookie had no Path=/.
  [
    /rememberMe:!1,fetchUser:!1/g,
    'rememberMe:!0,fetchUser:!1',
  ],
  // Layout mount: treat stored admin_token as logged-in even if watch.authenticated
  // has not been restored yet (race on first paint after refresh).
  [
    /mounted:function\(\)\{this\.\$auth\.check\(\)\|\|this\.\$router\.push\(\{name:"login"\}\)\}/g,
    'mounted:function(){(this.$auth.check()||!!(function(){try{var t=localStorage.getItem("admin_token")||"";if(!t)return"";try{var p=JSON.parse(t);if(p&&typeof p==="object"&&p.value!=null)t=String(p.value)}catch(e){}return String(t).replace(/^"+|"+$/g,"").length>0}catch(e){return!1}})())||this.$router.push({name:"login"})}',
  ],
  // Do not hard-logout on bal/getUserData 402 when the page just refreshed —
  // a transient auth race should not wipe the session.
  [
    /402==t\.status&&\(a\.\$auth\.logout\(\),a\.\$ls\.remove\("admin_token"\),a\.\$ls\.remove\("admin_user"\),window\.location\.reload\(\)\)/g,
    '402==t.status&&!(function(){try{return!!localStorage.getItem("admin_token")}catch(e){return!1}})()&&(a.$auth.logout(),a.$ls.remove("admin_token"),a.$ls.remove("admin_user"),window.location.replace("/"))',
  ],
  [
    /402==t\.status&&\(a\.\$auth\.logout\(\),a\.\$ls\.remove\("admin_token"\),a\.\$ls\.remove\("admin_user"\),window\.location\.replace\("\/"\)\)/g,
    '402==t.status&&!(function(){try{return!!localStorage.getItem("admin_token")}catch(e){return!1}})()&&(a.$auth.logout(),a.$ls.remove("admin_token"),a.$ls.remove("admin_user"),window.location.replace("/"))',
  ],
  [
    /src:a\.imgPath\+"admin\/img\/icon\.png"/g,
    'src:a.logoPath||"/public/img/logo.png"',
  ],
  // Bank page: the toolbar Transaction Code field is clipped. Relabel it as
  // Master Password. Row Submit still uses the same top-side mpass value.
  [
    /staticClass:"d-inline-block form-group form-group-feedback form-group-feedback-right"\},\[t\("input",\{directives:\[\{name:"model",rawName:"v-model",value:a\.mpass,expression:"mpass"\},\{name:"validate",rawName:"v-validate",value:"required\|max:20",expression:"'required\|max:20'"\}\],staticClass:"form-control",class:\{"is-invalid":a\.verrors\.first\("transferAll\.masterPassword"\)\},attrs:\{type:"password",name:"masterPassword",placeholder:"Transaction Code","data-vv-as":"Transaction Code"\}/g,
    'staticClass:"d-inline-block form-group bank-mpass-field mb-0"},[t("label",{staticClass:"mb-0 mr-1 font-weight-medium"},[a._v("Master Password")]),t("input",{directives:[{name:"model",rawName:"v-model",value:a.mpass,expression:"mpass"},{name:"validate",rawName:"v-validate",value:"required|max:20",expression:"\'required|max:20\'"}],staticClass:"form-control",class:{"is-invalid":a.verrors.first("transferAll.masterPassword")},attrs:{type:"password",name:"masterPassword",placeholder:"Master Password","data-vv-as":"Master Password",autocomplete:"off"}',
  ],
  // First-login success page: show the 6-digit transaction code from the API.
  [
    /t\.\$router\.push\(\{name:"ChangePasswordSuccess",params:\{token:a\.data\.tran\}\}\)/g,
    '(function(){var p=String((a.data&&a.data.tran)||"");try{sessionStorage.setItem("txnPass",p)}catch(e){}t.$router.push({name:"ChangePasswordSuccess",params:{token:p},query:{p:p}})})()',
  ],
  [
    /mounted:function\(\)\{this\.transactionToken=this\.\$route\.params\.token\},data:function\(\)\{return\{isLoading:!1,transactionToken:"",domain:DOMAIN\}\}/g,
    'mounted:function(){var s=this;function pick(){var q="",t="",d="";try{q=String(s.$route.query&&s.$route.query.p||"")}catch(e){}try{t=decodeURIComponent(s.$route.params.token||"")}catch(e){t=String(s.$route.params.token||"")}try{d=sessionStorage.getItem("txnPass")||""}catch(e){}if(/^[a-f0-9]{32}$/i.test(t)&&t===String(s.$route.params.token||""))t="";return d||q||t}s.transactionToken=pick();var key=pick();if(!key)return;fetch("/local/txn-password/"+encodeURIComponent(key),{cache:"no-store"}).then(function(r){return r.json()}).then(function(j){if(j&&j.password)s.transactionToken=j.password}).catch(function(){})},data:function(){var q="",t="",d="";try{q=String(this.$route.query&&this.$route.query.p||"")}catch(e){}try{t=decodeURIComponent(this.$route.params.token||"")}catch(e){t=String(this.$route.params.token||"")}try{d=sessionStorage.getItem("txnPass")||""}catch(e){}if(/^[a-f0-9]{32}$/i.test(t))t="";return{isLoading:!1,transactionToken:d||q||t,domain:DOMAIN}}',
  ],
  [
    /a\._s\(a\.transactionToken\)/g,
    'a._s(a.transactionToken||(a.$route.query&&a.$route.query.p)||"")',
  ],
];

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico']);
const THEME_URL_KEYS = [
  'banners_url',
  'sidebar_banners_url',
  'base_theme_url',
  'bucket_url',
  'slot_banner_url',
  'apk_assets_url',
  'apk_url',
  'auth_apk_url',
  'wolff_apk_url',
  'image_logo',
];

function applyHtmlPatches(content) {
  return HTML_PATCHES.reduce((html, [from, to]) => html.replace(from, to), content);
}

function buildAdminUserInitScript() {
  return `<script id="adminUserPcodeInit">
(function() {
  var PCODE = ${JSON.stringify(FULL_PCODE)};
  var DOWNLINE = ${JSON.stringify(DOWNLINE_PCODE)};
  function unwrap(raw) {
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "value")) {
        value = value.value;
      }
      if (typeof value === "string") {
        try { value = JSON.parse(value); } catch (e) {}
      }
      return value && typeof value === "object" ? value : null;
    } catch (e) {
      return null;
    }
  }
  try {
    function panelAccount(account) {
      if (!account || typeof account !== "object") return false;
      if (account.isDemoUser === true || account.isDemo === 1 || account.isDemo === true) return false;
      var role = String(account.role || account.utype || "").toLowerCase().replace(/[\\s_-]+/g, "");
      var uname = String(account.uname || account.username || "").toLowerCase();
      if (uname === "demo" || uname === "demouser") return false;
      if (/^(owner|admin|superadmin|sadmin|subadmin|supermaster|smaster|master|agent|mdl|dl)$/.test(role)) return true;
      if (/^(admin|superadmin|subadmin|owner)$/.test(uname)) return true;
      return false;
    }
    function readPlain(key) {
      var raw = localStorage.getItem(key) || "";
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.value != null) raw = String(parsed.value);
      } catch (e) {}
      return String(raw || "").replace(/^"+|"+$/g, "");
    }
    var user = unwrap(localStorage.getItem("admin_user"));
    var token = readPlain("admin_token");
    var userSiteToken = readPlain("token");
    if ((user && !panelAccount(user)) || (!panelAccount(user) && token && userSiteToken && token === userSiteToken)) {
      try {
        localStorage.removeItem("admin_token");
        localStorage.removeItem("admin_user");
      } catch (e) {}
      user = null;
      token = "";
    }
    if (token) {
      try {
        var parsedTok = JSON.parse(token);
        if (parsedTok && typeof parsedTok === "object" && parsedTok.value != null) {
          token = String(parsedTok.value);
        }
      } catch (e) {}
      token = String(token || "").replace(/^"+|"+$/g, "");
    }
    // vue-auth checkAuthenticated requires a rememberMe cookie. Without it,
    // a refresh clears admin_token even though localStorage still has it.
    if (token) {
      document.cookie = "rememberMe=true; Path=/; Max-Age=" + String(12 * 60 * 60) + "; SameSite=Lax";
      try {
        if (!localStorage.getItem("admin_token") || localStorage.getItem("admin_token").indexOf("{") === 0) {
          localStorage.setItem("admin_token", token);
        }
      } catch (e) {}
    }
    if (user) {
      var role = String(user.role || user.utype || "").toLowerCase().replace(/[\\s_-]+/g, "");
      var uname = String(user.uname || user.username || "").toLowerCase();
      var fullStaff = /^(owner|admin|superadmin|sadmin|subadmin|supermaster)$/.test(role)
        || /^(admin|superadmin|subadmin|owner)$/.test(uname)
        || /super\\s*admin/i.test(String(user.utype || user.role || ""))
        || /super\\s*master/i.test(String(user.utype || user.role || ""));
      var downline = /^(master|agent)$/.test(role) || /^(master|agent)$/i.test(String(user.utype || ""));
      if (fullStaff) {
        user.pcode = PCODE;
        if (/^(owner|superadmin|sadmin)$/.test(role) || /^(sadmin|superadmin|owner)$/.test(uname)) user.lvl = 1;
        else if (/^supermaster$/.test(role)) user.lvl = 3;
        else user.lvl = 2;
      } else if (downline) {
        user.pcode = DOWNLINE;
        user.lvl = /^agent$/.test(role) ? 6 : 4;
      }
      else if (!user.pcode) user.pcode = "dashboard";
      localStorage.setItem("admin_user", JSON.stringify(user));
      if (user.token) {
        localStorage.setItem("admin_token", user.token);
      }
    }
  } catch (e) {}
  function authToken() {
    try {
      function readKey(key) {
        var raw = localStorage.getItem(key);
        if (!raw) return "";
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            if (parsed.value && typeof parsed.value === "object") parsed = parsed.value;
            if (parsed && parsed.token) return String(parsed.token);
            if (parsed && typeof parsed.value === "string") return parsed.value;
          }
          if (typeof parsed === "string") return parsed;
        } catch (e) {}
        return raw.replace(/^"+|"+$/g, "");
      }
      var stored = unwrap(localStorage.getItem("admin_user"));
      return readKey("admin_token") || (stored && stored.token) || "";
    } catch (e) { return ""; }
  }
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function() {
    var t = authToken();
    if (t) {
      try { this.setRequestHeader("Authorization", "Bearer " + t); } catch (e) {}
    }
    return origSend.apply(this, arguments);
  };
  var origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function(input, init) {
      init = init || {};
      var headers = new Headers(init.headers || {});
      var t = authToken();
      if (t && !headers.has("Authorization")) headers.set("Authorization", "Bearer " + t);
      init.headers = headers;
      return origFetch.call(this, input, init);
    };
  }
})();
</script>`;
}

function injectSettingsPage(html) {
  if (html.includes('id="localSettingsPage"')) {
    html = html.replace(/<script id="localSettingsPage"[^>]*>[\s\S]*?<\/script>/, buildSettingsPageScript());
  } else {
    html = html.replace('<head>', `<head>\n${buildSettingsPageScript()}`);
  }
  if (html.includes('id="withdrawWageringPage"')) {
    return html.replace(/<script id="withdrawWageringPage"[^>]*>[\s\S]*?<\/script>/, buildWageringPageScript());
  }
  return html.replace('<head>', `<head>\n${buildWageringPageScript()}`);
}

function injectAdminUserInit(html) {
  const replacement = `${buildAdminUserInitScript()}\n`;
  if (/<script id="adminUserPcodeInit">[\s\S]*?<\/script>/i.test(html)) {
    return html.replace(/<script id="adminUserPcodeInit">[\s\S]*?<\/script>/i, replacement.trim());
  }
  if (html.includes('<!-- defaultAdminUserInit disabled for local DB login -->')) {
    return html.replace('<!-- defaultAdminUserInit disabled for local DB login -->', replacement);
  }
  if (/<script id="defaultAdminUserInit">[\s\S]*?<\/script>/i.test(html)) {
    return html.replace(/<script id="defaultAdminUserInit">[\s\S]*?<\/script>/i, replacement.trim());
  }
  return html.replace('<head>', `<head>\n${replacement}`);
}

function buildLocalAssetBasesScript() {
  return `<script id="localAssetBases">
(function() {
  function toLocal(url) {
    if (typeof url !== "string" || !url) return url;
    if (/SecureAuthApp/i.test(url) || /authp_apk/i.test(url)) return "/secure-auth-app";
    if (/^https?:\\/\\/t\\.me\\//i.test(url)) {
      var bot = url.replace(/^https?:\\/\\/t\\.me\\//i, "").split(/[\\/?#]/)[0];
      return "/tg-connect?bot=" + encodeURIComponent(bot || "secure_auth_bot");
    }
    return url
      .replace(/https?:\\/\\/sitethemedata\\.com\\//gi, "/sitethemedata.com/")
      .replace(/https?:\\/\\/wver\\.sprintstaticdata\\.com\\//gi, "/wver.sprintstaticdata.com/")
      .replace(/wver\\.sprintstata\\.com/gi, "wver.sprintstaticdata.com")
      .replace(/https?:\\/\\/fonts\\.googleapis\\.com\\/css[^"'\\s)]*/gi, "/css/google-fonts.css")
      .replace(/https?:\\/\\/fonts\\.googleapis\\.com/gi, "/fonts.googleapis.com")
      .replace(/https?:\\/\\/fonts\\.gstatic\\.com/gi, "/fonts.gstatic.com")
      .replace(/https?:\\/\\/api\\.ipify\\.org[^"'\\s]*/gi, "/local/client-ip");
  }
  function localizeTheme(theme) {
    if (!theme || typeof theme !== "object") return theme;
    ${JSON.stringify(THEME_URL_KEYS)}.forEach(function(key) {
      if (typeof theme[key] === "string") theme[key] = toLocal(theme[key]);
    });
    return theme;
  }
  function guard(name, transform) {
    var value;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: function() { return value; },
        set: function(next) {
          value = transform ? transform(next) : toLocal(next);
        }
      });
    } catch (e) {}
  }
  ["IMG_PATH", "BUCKET_PATH"].forEach(function(name) {
    guard(name, toLocal);
  });
  guard("AUTH_APK_URL", function() { return "/secure-auth-app/"; });
  guard("LOGO_PATH", function() { return "/public/img/logo.png"; });
  try { window.LOGO_PATH = "/public/img/logo.png"; } catch (e) {}
  guard("THEME_DETAILS", localizeTheme);
  function rewriteValue(value) {
    if (typeof value !== "string") return value;
    var local = toLocal(value);
    if (/sitethemes\\/[^/]+\\/front\\/logo\\./i.test(local) || /(?:^|\\/)(?:images\\/)?logo\\.(?:png|jpe?g|webp|gif|svg)(?:[?#]|$)/i.test(local) || /admin\\/img\\/icon\\.png/i.test(local)) {
      return "/public/img/logo.png";
    }
    return local;
  }
  try {
    var imgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    if (imgDesc && imgDesc.set) {
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        configurable: true,
        enumerable: imgDesc.enumerable,
        get: imgDesc.get,
        set: function(v) { imgDesc.set.call(this, rewriteValue(v)); }
      });
    }
  } catch (e) {}
  var origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    var attr = String(name || "").toLowerCase();
    if (attr === "src" || attr === "srcset" || attr === "poster" || attr === "data-src" || attr === "href") {
      value = rewriteValue(value);
    } else if (attr === "style" && typeof value === "string") {
      value = toLocal(value);
    }
    return origSetAttribute.call(this, name, value);
  };
  try {
    ["background", "backgroundImage"].forEach(function(prop) {
      var desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
      if (desc && desc.set) {
        Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: function(v) { desc.set.call(this, toLocal(String(v))); }
        });
      }
    });
  } catch (e) {}
})();
</script>`;
}

function injectIdleLogout(html) {
  if (!html.includes('session-guard.js')) {
    const guard = '<script src="/js/session-guard.js"></script>';
    if (html.includes('<head>')) {
      html = html.replace('<head>', `<head>${guard}`);
    } else {
      html = guard + html;
    }
  }
  if (html.includes('idle-logout.js')) return html;
  const tag = '<script src="/js/idle-logout.js"></script>';
  if (/<script src="\/js\/custom\.js"[^>]*><\/script>/i.test(html)) {
    return html.replace(/<script src="\/js\/custom\.js"[^>]*><\/script>/i, (match) => `${match}${tag}`);
  }
  return html.replace('</body>', `${tag}</body>`);
}

function injectHeaderDeposit(html) {
  if (html.includes('header-deposit.js')) return html;
  const tag = `<script src="/js/header-deposit.js?v=${INJECTION_VERSION}"></script>`;
  if (html.includes('idle-logout.js')) {
    return html.replace(
      /<script src="\/js\/idle-logout\.js[^"]*"[^>]*><\/script>/i,
      (match) => `${match}${tag}`
    );
  }
  if (/<script src="\/js\/custom\.js[^"]*"[^>]*><\/script>/i.test(html)) {
    return html.replace(/<script src="\/js\/custom\.js[^"]*"[^>]*><\/script>/i, (match) => `${match}${tag}`);
  }
  return html.replace('</body>', `${tag}</body>`);
}

function injectAdminScoreboard(html) {
  if (html.includes('admin-scoreboard.js')) return html;
  const tag = `<script src="/js/admin-scoreboard.js?v=${INJECTION_VERSION}"></script>`;
  if (html.includes('users-lock-toggles.js')) {
    return html.replace(
      /<script src="\/js\/users-lock-toggles\.js[^"]*"[^>]*><\/script>/i,
      (match) => `${match}${tag}`
    );
  }
  return html.replace('</body>', `${tag}</body>`);
}

function injectUsersLockToggles(html) {
  if (html.includes('users-lock-toggles.js')) return html;
  const tag = `<script src="/js/users-lock-toggles.js?v=${INJECTION_VERSION}"></script>`;
  if (html.includes('header-deposit.js')) {
    return html.replace(
      /<script src="\/js\/header-deposit\.js[^"]*"[^>]*><\/script>/i,
      (match) => `${match}${tag}`
    );
  }
  if (html.includes('idle-logout.js')) {
    return html.replace(
      /<script src="\/js\/idle-logout\.js[^"]*"[^>]*><\/script>/i,
      (match) => `${match}${tag}`
    );
  }
  return html.replace('</body>', `${tag}</body>`);
}

function injectLocalAssetBases(html) {
  if (html.includes('id="localAssetBases"')) return html;
  const script = `${buildLocalAssetBasesScript()}\n`;
  if (html.includes('id="adminUserPcodeInit"')) {
    return html.replace(/<script id="adminUserPcodeInit">[\s\S]*?<\/script>/i, (match) => `${match}\n${script}`);
  }
  return html.replace('<head>', `<head>\n${script}`);
}

function injectSiteLogoStyles(html) {
  if (!html.includes('id="bankMpassFix"')) {
    const bankCss = `<style id="bankMpassFix">
.bank-panel .report-form{overflow:visible!important}
.bank-panel .col-md-6.text-right{display:flex!important;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:8px;overflow:visible!important}
.bank-panel form[data-vv-scope="transferAll"],.bank-panel .bank-mpass-field{display:inline-flex!important;align-items:center;gap:8px;flex-wrap:wrap;visibility:visible!important}
.bank-panel input[name="masterPassword"]{display:inline-block!important;visibility:visible!important;opacity:1!important;width:180px!important;min-width:160px!important;max-width:100%!important;height:calc(1.5em + .94rem + 2px)!important;background:#fff!important;color:#333!important}
.bank-panel input.bank-row-mpass,.bank-panel input[name="rowMasterPassword"]{display:none!important}
</style>`;
    html = html.includes('</head>') ? html.replace('</head>', `${bankCss}</head>`) : bankCss + html;
  }
  if (html.includes('id="siteLogoMatch"')) return html;
  const style = `<style id="siteLogoMatch">
.navbar-brand-box{width:auto!important;min-width:140px;max-width:200px;padding:4px 10px!important;text-align:left}
.logo,.logo.logo-light,.logo.logo-dark{display:block!important;line-height:normal!important}
.logo span.logo-lg{display:block!important}
.logo span.logo-sm{display:none!important}
.logo span.logo-lg .site-logo,.logo img.site-logo,.logo img,.log-logo img,img.logo-login,img.site-logo{max-height:40px!important;max-width:160px!important;width:auto!important;height:auto!important;display:inline-block!important;object-fit:contain}
</style>`;
  if (html.includes('</head>')) return html.replace('</head>', `${style}</head>`);
  return style + html;
}

function isAllowedStaticFile(filePath) {
  return isSafeStaticFile(filePath);
}

function sitethemeLocalCandidates(cleanPath) {
  const candidates = [];
  const base = path.basename(cleanPath.split('?')[0]);

  if (/^\/sitethemedata\.com\/sitethemes\/[^/]+\/front\/logo\.(png|jpg|jpeg|webp|gif|svg)$/i.test(cleanPath)) {
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/allpanel777.com/front/logo.png'));
    candidates.push(path.join(PUBLIC_DIR, 'images/logo.png'));
  }

  if (/^\/sitethemedata\.com\/sitethemes\/[^/]+\/(?:admin|front)\/theme\.css$/i.test(cleanPath)) {
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/allpanel777.com/front/theme.css'));
    candidates.push(path.join(PUBLIC_DIR, 'css/theme.css'));
  }

  const bannerName = cleanPath.match(/^\/sitethemedata\.com\/(?:sitethemes\/[^/]+\/front\/(?:banners|sidebanners)|common\/(?:home-banners|wel-banner)|sitethemes\/common\/cbanners)\/(.+)$/i);
  if (bannerName) {
    const file = bannerName[1];
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners', file));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners', file));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/common/wel-banner', file));
    candidates.push(path.join(PUBLIC_DIR, 'images/banners', file));
  }

  const frontAsset = cleanPath.match(/^\/sitethemedata\.com\/sitethemes\/[^/]+\/front\/([^/]+)$/i);
  if (frontAsset && IMAGE_EXTS.has(path.extname(frontAsset[1]).toLowerCase())) {
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners', frontAsset[1]));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners', frontAsset[1]));
  }

  const casino = cleanPath.match(/^\/sitethemedata\.com\/casino_icons\/(?:lc|vc|other|fantasy)\/(.+)$/i);
  if (casino) {
    const file = casino[1];
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/lc', path.basename(file)));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/fantasy', path.basename(file)));
    candidates.push(path.join(PUBLIC_DIR, 'images/casino', path.basename(file)));
  }

  if (IMAGE_EXTS.has(path.extname(base).toLowerCase())) {
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/casino_icons/lc', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners', base));
    candidates.push(path.join(PUBLIC_DIR, 'sitethemedata.com/common/wel-banner', base));
  }

  return candidates;
}

function aliasPublicPath(cleanPath) {
  const logo = cleanPath.match(/^\/sitethemedata\.com\/sitethemes\/[^/]+\/front\/logo\.(png|jpg|jpeg|webp|gif|svg)$/i);
  if (logo) return 'sitethemedata.com/sitethemes/allpanel777.com/front/logo.png';

  const theme = cleanPath.match(/^\/sitethemedata\.com\/sitethemes\/[^/]+\/(?:admin|front)\/theme\.css$/i);
  if (theme) return 'sitethemedata.com/sitethemes/allpanel777.com/front/theme.css';

  const banners = cleanPath.match(/^\/sitethemedata\.com\/sitethemes\/[^/]+\/front\/(?:banners|sidebanners)\/(.+)$/i);
  if (banners) return `sitethemedata.com/sitethemes/common1/front/banners/${banners[1]}`;

  const homeBanners = cleanPath.match(/^\/sitethemedata\.com\/common\/home-banners\/(.+)$/i);
  if (homeBanners) return `sitethemedata.com/sitethemes/common1/front/banners/${homeBanners[1]}`;

  const casinoVc = cleanPath.match(/^\/sitethemedata\.com\/casino_icons\/vc\/(.+)$/i);
  if (casinoVc) return `sitethemedata.com/casino_icons/lc/${casinoVc[1]}`;

  for (const [from, to] of STATIC_ALIASES) {
    if (cleanPath === from || cleanPath.startsWith(from)) {
      return to + cleanPath.slice(from.length);
    }
  }
  return null;
}

function existingFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile() && isAllowedStaticFile(filePath)
      ? filePath
      : null;
  } catch (_) {
    return null;
  }
}

function listImageDirs(rootDir) {
  const dirs = [rootDir];
  try {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        dirs.push(...listImageDirs(path.join(rootDir, entry.name)));
      }
    }
  } catch (_) {}
  return dirs;
}

const SITETHEME_IMAGE_DIRS = [
  path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'casino_icons', 'lc'),
  path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'casino_icons', 'fantasy'),
  path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'sitethemes', 'common1', 'front', 'banners'),
  path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'sitethemes', 'common1', 'front', 'sidebanners'),
  path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'common', 'wel-banner'),
  ...listImageDirs(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com', 'casino_icons', 'other')),
  path.join(SHARED_PUBLIC_DIR, 'images', 'casino'),
  path.join(SHARED_PUBLIC_DIR, 'images', 'banners'),
  path.join(SHARED_PUBLIC_DIR, 'images'),
  path.join(SHARED_PUBLIC_DIR, 'img'),
  path.join(PUBLIC_DIR, 'images', 'casino'),
  path.join(PUBLIC_DIR, 'images', 'banners'),
  path.join(PUBLIC_DIR, 'images'),
];

function findLocalImageFallback(cleanPath) {
  const base = path.basename(cleanPath.split('?')[0]);
  const ext = path.extname(base).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return null;

  const stem = base.slice(0, -ext.length);
  const names = [base];
  if (/^v/i.test(stem)) names.push(stem.slice(1) + ext);
  for (const altExt of ['.jpg', '.gif', '.png', '.webp']) {
    if (altExt === ext) continue;
    names.push(stem + altExt);
    if (/^v/i.test(stem)) names.push(stem.slice(1) + altExt);
  }

  for (const name of names) {
    for (const dir of SITETHEME_IMAGE_DIRS) {
      const found = existingFile(path.join(dir, name));
      if (found) return found;
    }
  }

  if (/logo\.(png|jpg|jpeg|webp|gif|svg)$/i.test(base) || /sitethemes\/[^/]+\/front\/logo/i.test(cleanPath)) {
    return existingFile(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/allpanel777.com/front/logo.png'))
      || existingFile(path.join(PUBLIC_DIR, 'images', 'logo.png'));
  }

  if (/(?:home-banners|wel-banner|\/banners\/|sidebanners|cbanners)/i.test(cleanPath)) {
    const bannerDirs = [
      path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners'),
      path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners'),
      path.join(PUBLIC_DIR, 'sitethemedata.com/common/wel-banner'),
      path.join(PUBLIC_DIR, 'images', 'banners'),
    ];
    for (const bannerDir of bannerDirs) {
      try {
        const firstBanner = fs.readdirSync(bannerDir).find((file) => IMAGE_EXTS.has(path.extname(file).toLowerCase()));
        if (firstBanner) {
          const found = existingFile(path.join(bannerDir, firstBanner));
          if (found) return found;
        }
      } catch (_) {}
    }
    return existingFile(path.join(PUBLIC_DIR, 'sitethemedata.com/sitethemes/allpanel777.com/front/logo.png'))
      || existingFile(path.join(PUBLIC_DIR, 'images', 'icon.png'))
      || existingFile(path.join(PUBLIC_DIR, 'images', 'logo.png'));
  }

  return null;
}

function resolveFilePath(reqPath) {
  let cleanPath = sanitizeRequestPath(reqPath);
  if (!cleanPath) return null;

  if (cleanPath === '/' || cleanPath === '') {
    cleanPath = '/admin.html';
  }

  // Collapse duplicated casino icon segments from older client joins:
  //   /sitethemedata.com/casino_icons/lc//lc/joker1.jpg
  //   /sitethemedata.com/casino_icons/lc/lc/joker1.jpg
  cleanPath = cleanPath
    .replace(/\/casino_icons\/(?:lc|vc)\/+lc\//gi, '/casino_icons/lc/')
    .replace(/\/casino_icons\/(?:lc|vc)\/+vc\//gi, '/casino_icons/vc/')
    .replace(/\/{2,}/g, '/');

  const candidates = [];
  const relative = cleanPath.replace(/^\//, '');
  const aliased = aliasPublicPath(cleanPath);

  // Prefer the scraped local folder: public/sitethemedata.com/...
  for (const baseDir of SEARCH_DIRS) {
    candidates.push(path.join(baseDir, relative));
  }
  if (cleanPath.startsWith('/sitethemedata.com/') || cleanPath.startsWith('/casino_icons') || cleanPath.startsWith('/common/')) {
    candidates.push(...sitethemeLocalCandidates(cleanPath));
  }
  if (aliased) {
    candidates.push(path.join(PUBLIC_DIR, aliased));
    candidates.push(path.join(SHARED_PUBLIC_DIR, aliased));
  }
  if (relative.startsWith('images/')) {
    const rest = relative.slice('images/'.length);
    const base = path.basename(rest);
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'img', rest));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'images', rest));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/casino_icons/lc', base));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/casino_icons/vc', base));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/casino_icons/fantasy', base));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/banners', base));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/sitethemes/common1/front/sidebanners', base));
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'sitethemedata.com/common/wel-banner', base));
  }
  if (relative === 'js/jquery-3.5.1.min.js') {
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'js/jquery.min.js'));
  }
  if (relative === 'js/lottie_svg.min.js') {
    candidates.push(path.join(SHARED_PUBLIC_DIR, 'js/lottie.min.js'));
  }

  if (!path.extname(cleanPath)) {
    for (const baseDir of SEARCH_DIRS) {
      candidates.push(path.join(baseDir, relative + '.html'));
      candidates.push(path.join(baseDir, relative, 'index.html'));
      candidates.push(path.join(PUBLIC_DIR, 'admin.html'));
    }
  }

  if (cleanPath.startsWith('/.well-known/')) {
    candidates.push(path.join(PUBLIC_DIR, '.well-known', path.basename(relative)));
  }
  if (cleanPath.startsWith('/v238')) {
    candidates.push(path.join(PUBLIC_DIR, 'css', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'js', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'fonts', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'images', path.basename(relative)));
  }
  if (cleanPath.startsWith('/sitethemes') || cleanPath.startsWith('/casino_icons') || cleanPath.includes('sitethemedata.com')) {
    candidates.push(path.join(PUBLIC_DIR, 'images', 'casino', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'images', 'banners', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'images', path.basename(relative)));
    candidates.push(path.join(PUBLIC_DIR, 'css', path.basename(relative)));
  }

  for (const candidate of candidates) {
    const found = existingFile(candidate);
    if (found) return found;
  }

  return findLocalImageFallback(cleanPath);
}

function findApiSnapshot(reqPath) {
  const clean = reqPath.replace(/\/+$/, '');
  const apiPath = clean
    .replace(/^\/api\/admin\/?/, '')
    .replace(/\.html$/i, '');
  const relative = clean.replace(/^\/api\//, '').replace(/\.html$/i, '') + '.html';

  const candidates = [
    path.join(DATA_DIR, `${apiPath}.html`),
    path.join(SITE_DIR, 'api', relative),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch (_) {}
  }
  return null;
}

function serveApiSnapshot(filePath, res) {
  fs.readFile(filePath, 'utf8', (err, content) => {
    if (err) {
      return sendEncrypted(res, 200, {
        status: 500,
        msg: 'Failed to read API snapshot',
        data: [],
      });
    }
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed.data === 'string') {
        const inner = decryptPayload(parsed.data);
        return sendEncrypted(res, 200, inner);
      }
      return sendEncrypted(res, 200, parsed);
    } catch (_) {
      return sendEncrypted(res, 200, { status: 200, success: true, msg: 'success', data: [] });
    }
  });
}

const preparedFileCache = new Map();

function prepareServedFile(filePath, contentType, isAdminHtml, isAdminBundle) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return null;
  }
  const key = `${filePath}:${stat.mtimeMs}:${INJECTION_VERSION}`;
  const cached = preparedFileCache.get(key);
  if (cached) return cached;

  let body = fs.readFileSync(filePath, 'utf8');
  if (isAdminHtml) {
    body = injectSiteLogoStyles(injectAdminScoreboard(injectUsersLockToggles(injectHeaderDeposit(injectIdleLogout(injectLocalAssetBases(injectSettingsPage(injectAdminUserInit(applyHtmlPatches(body)))))))));
  } else if (isAdminBundle) {
    body = applyHtmlPatches(body);
  }
  if (/html|css|javascript/.test(contentType)) {
    body = rewriteFontCss(body);
  }
  body = stripRemoteApiLeak(body);
  const rawBuffer = Buffer.from(body, 'utf8');
  const compressed = compressBuffer(rawBuffer, true);
  const etag = `"${stat.size.toString(16)}-${INJECTION_VERSION}"`;
  const entry = { rawBuffer, gzipped: compressed.gzipped, brotli: compressed.brotli, etag };
  for (const existing of preparedFileCache.keys()) {
    if (existing.startsWith(`${filePath}:`)) preparedFileCache.delete(existing);
  }
  preparedFileCache.set(key, entry);
  return entry;
}

function serveFile(filePath, res, req) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const isAdminHtml = /admin\.html$/i.test(filePath);
  const isAdminBundle = /admin\.bundle\.[a-f0-9]+\.js$/i.test(filePath);

  if (isAdminHtml || isAdminBundle || /html|javascript|css|json|svg|xml/.test(contentType)) {
    let prepared;
    try {
      prepared = prepareServedFile(filePath, contentType, isAdminHtml, isAdminBundle);
    } catch (_) {
      prepared = null;
    }
    if (!prepared) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error reading file');
      return;
    }

    const cacheControl = isAdminHtml
      ? 'public, max-age=30, must-revalidate'
      : (isAdminBundle || /\.(?:css|js|woff2?|png|jpe?g|gif|webp|svg|ico)$/i.test(filePath)
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=86400');
    const clientEtag = req && req.headers && req.headers['if-none-match'];
    if (clientEtag && clientEtag === prepared.etag) {
      res.writeHead(304, {
        ETag: prepared.etag,
        'Cache-Control': cacheControl,
        Vary: 'Accept-Encoding',
      });
      res.end();
      return;
    }

    const acceptEncoding = String((req && req.headers && req.headers['accept-encoding']) || res.__acceptEncoding || '');
    const encoded = pickEncoded(acceptEncoding, prepared.rawBuffer, prepared.gzipped, prepared.brotli);
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: prepared.etag,
      Vary: 'Accept-Encoding',
      'Content-Length': encoded.body.length,
    };
    if (encoded.encoding) headers['Content-Encoding'] = encoded.encoding;
    res.writeHead(200, headers);
    res.end(encoded.body);
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('open', () => {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    stream.pipe(res);
  });
  stream.on('error', () => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Error reading file');
  });
}

function serveAdminFallback(res) {
  const fallback = path.join(PUBLIC_DIR, 'admin.html');
  if (fs.existsSync(fallback)) {
    serveFile(fallback, res, null);
    return true;
  }
  return false;
}

module.exports = {
  resolveFilePath,
  findApiSnapshot,
  serveApiSnapshot,
  serveFile,
  serveAdminFallback,
};
