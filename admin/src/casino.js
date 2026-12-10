const { REMOTE_GAME_API, REMOTE_ORIGIN, REMOTE_REFERER } = require('./config');
const { decryptRemotePayload } = require('./crypto');
const { isHiddenRemoteUrl, stripRemoteApiLeak } = require('./hide-remote');

const CASINO_VARIANT_CATALOG = {
  53: [
    { gid: 'tteen', gname: 'Tembo Teenpatti 1-day', img: 'teen.gif' },
    { gid: 'tteen20', gname: 'Tembo 20-20 Teenpatti', img: 'teen20.gif' },
    { gid: 'tdt20', gname: 'Tembo 20-20 Dragon Tiger', img: 'dt20.gif' },
    { gid: 'tdt6', gname: 'Tembo Dragon Tiger 1-day', img: 'dt6.gif' },
    { gid: 'tlucky7', gname: 'Tembo Lucky 7', img: 'lucky7.gif' },
    { gid: 'tcard32', gname: 'Tembo Card 32', img: 'card32.gif' },
    { gid: 'tbaccarat', gname: 'Tembo Baccarat', img: 'baccarat.gif' },
  ],
  52: [
    { gid: 'pteen', gname: 'Premium Teenpatti 1-day', img: 'teen.gif' },
    { gid: 'pteen20', gname: 'Premium 20-20 Teenpatti', img: 'teen20.gif' },
    { gid: 'pdt20', gname: 'Premium 20-20 Dragon Tiger', img: 'dt20.gif' },
    { gid: 'pdt6', gname: 'Premium Dragon Tiger 1-day', img: 'dt6.gif' },
    { gid: 'plucky7', gname: 'Premium Lucky 7', img: 'lucky7.gif' },
    { gid: 'pcard32', gname: 'Premium Card 32', img: 'card32.gif' },
    { gid: 'pbaccarat', gname: 'Premium Baccarat', img: 'baccarat.gif' },
  ],
};

const VIRTUAL_CASINO_CATALOG = [
  { gtype: 'vteen', gname: 'Virtual Teenpatti 1-day' },
  { gtype: 'vteen20', gname: 'Virtual 20-20 Teenpatti' },
  { gtype: 'vdt6', gname: 'Virtual Dragon Tiger 1-day' },
  { gtype: 'vdt20', gname: 'Virtual 20-20 Dragon Tiger' },
  { gtype: 'vlucky7', gname: 'Virtual Lucky 7' },
  { gtype: 'vteenmuf', gname: 'Virtual Teenpatti Muflis' },
  { gtype: 'vaaa', gname: 'Virtual AAA' },
  { gtype: 'vbtable', gname: 'Virtual Bollywood Table' },
  { gtype: 'vrace17', gname: 'Virtual Race 17' },
  { gtype: 'vbaccarat', gname: 'Virtual Baccarat' },
  { gtype: 'vtrio', gname: 'Virtual Trio' },
  { gtype: 'vtrap', gname: 'Virtual Trap' },
  { gtype: 'vdtl20', gname: 'Virtual Dragon Tiger Lion T20' },
];

const CASINO_STREAM_FALLBACK = {
  tteen20: 'teen20',
  teen20b: 'teen20',
  Teen20b: 'teen20',
  teen20c: 'teen20',
  teen20v1: 'teen20',
  teen62: 'teen6',
  pteen: 'teen',
  pteen20: 'teen20',
  pdt20: 'dt20',
  pdt6: 'dt6',
  plucky7: 'lucky7',
  pcard32: 'card32',
  pbaccarat: 'baccarat',
  vteen: 'teen',
  vteen20: 'teen20',
  vdt6: 'dt6',
  vdt20: 'dt20',
  vlucky7: 'lucky7',
  vteenmuf: 'teenmuf',
  vaaa: 'aaa',
  vbtable: 'btable',
  vrace17: 'race17',
  vbaccarat: 'baccarat',
  vtrio: 'trio',
  vtrap: 'trap',
  vdtl20: 'dtl20',
  lucky7eu: 'lucky7',
  lucky7eu2: 'lucky7',
  card32eu: 'card32',
  dt202: 'dt20',
  aaa2: 'aaa',
  baccarat2: 'baccarat',
};

function resolveCasinoStreamId(gameType) {
  const type = String(gameType || '').trim();
  if (!type) return '';
  if (CASINO_STREAM_FALLBACK[type]) return CASINO_STREAM_FALLBACK[type];
  if (/^[pv]/i.test(type) && type.length > 2) return type.slice(1);
  if (/^p(teen|teen20|dt20|dt6|lucky7|card32|baccarat)$/i.test(type)) {
    return type.slice(1);
  }
  return type;
}

function pickCasinoGid(game) {
  const skip = new Set(['casino', 'live', 'table', 'lc', 'virtual', 'undefined', 'null']);
  const texts = [game?.gid, game?.gmid, game?.gtype, game?.type]
    .map((value) => String(value == null ? '' : value).trim())
    .filter(Boolean);
  return (
    texts.find((value) => !/^\d+$/.test(value) && !skip.has(value.toLowerCase())) ||
    texts.find((value) => !/^\d+$/.test(value)) ||
    texts[0] ||
    ''
  );
}

function casinoImgFile(imgpath, gid) {
  const raw = String(imgpath || `${gid || 'casino'}.gif`).split('?')[0].replace(/\\/g, '/');
  const file = raw.split('/').filter(Boolean).pop() || `${gid || 'casino'}.gif`;
  return /\.(gif|png|jpe?g|webp)$/i.test(file) ? file : `${file}.gif`;
}

function normalizeCasinoGames(list) {
  return (Array.isArray(list) ? list : []).map((g) => {
    const gid = pickCasinoGid(g);
    return {
      ...g,
      gid,
      gmid: gid,
      gname: g.gname || g.name || gid,
      imgpath: casinoImgFile(g.imgpath, gid),
      srno: g.srno ?? g.sn ?? 0,
    };
  });
}

function extractCasinoList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.t1)) return payload.t1;
  if (payload.data && Array.isArray(payload.data.t1)) return payload.data.t1;
  return [];
}

function formatCasinoTableList(list, { asArray } = {}) {
  // Always return bare filenames. Vue builds
  //   BUCKET_PATH + "casino_icons/lc/" + imgpath
  // so a leading "/lc/" here creates .../lc/lc/... 404s.
  const games = normalizeCasinoGames(list).map((game) => ({
    ...game,
    imgpath: casinoImgFile(game.imgpath, game.gid),
  }));
  return {
    status: 200,
    success: true,
    msg: 'success',
    data: asArray ? games : { t1: games },
  };
}

function unwrapCasinoPayload(obj) {
  let cur = obj;
  for (let i = 0; i < 4; i++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) break;
    const hasLive =
      cur.card != null ||
      cur.mid != null ||
      cur.res != null ||
      cur.sub != null ||
      cur.ft != null ||
      cur.lt != null;
    if (hasLive) break;
    if (cur.data != null) {
      cur = cur.data;
      continue;
    }
    if (cur.t1 != null && typeof cur.t1 === 'object' && !Array.isArray(cur.t1)) {
      cur = cur.t1;
      continue;
    }
    break;
  }
  return cur;
}

function buildVirtualCasinoList() {
  return VIRTUAL_CASINO_CATALOG.map((g, idx) => ({
    cid: 19,
    gid: g.gtype,
    gmid: g.gtype,
    gtype: g.gtype,
    gname: g.gname,
    imgpath: `${g.gtype}.jpg`,
    srno: idx + 1,
    tabno: 19,
  }));
}

function mapVariantCasinoGames(list, variantType) {
  const catalog = CASINO_VARIANT_CATALOG[Number(variantType)];
  if (catalog) {
    return catalog.map((g, idx) => ({
      cid: Number(variantType),
      gid: g.gid,
      gmid: g.gid,
      gtype: g.gid,
      gname: g.gname,
      imgpath: g.img,
      srno: idx + 1,
      tabno: Number(variantType),
      variant: Number(variantType),
    }));
  }
  return normalizeCasinoGames(list);
}

const OUR_CASINO_TABS = [
  { gmid: 35, gname: 'All Casino' },
  { gmid: 31, gname: 'Roulette' },
  { gmid: 20, gname: 'Teenpatti' },
  { gmid: 21, gname: 'Poker' },
  { gmid: 22, gname: 'Baccarat' },
  { gmid: 23, gname: 'Dragon Tiger' },
  { gmid: 24, gname: '32 Cards' },
  { gmid: 26, gname: 'Andar Bahar' },
  { gmid: 27, gname: 'Lucky 7' },
  { gmid: 28, gname: '3 Card Judgement' },
  { gmid: 29, gname: 'Casino War' },
  { gmid: 30, gname: 'Worli' },
  { gmid: 34, gname: 'Sports' },
  { gmid: 32, gname: 'Bollywood' },
  { gmid: 33, gname: 'Lottery' },
  { gmid: 40, gname: 'Queen' },
  { gmid: 41, gname: 'Race' },
  { gmid: 73, gname: 'Others' },
];

const OUR_CASINO_GAMES = {
  35: ['teenholdem', 'goal2', 'worli3', 'teen62', 'dolidana', 'mogambo', 'lucky5', 'roulette12', 'roulette13', 'roulette11', 'poison', 'teenunique', 'poison20', 'joker120', 'joker20', 'joker1', 'teen20c', 'btable2', 'ourroullete', 'superover3', 'goal', 'ab4', 'lucky15', 'superover2', 'teen41', 'teen42', 'sicbo2', 'teen33', 'sicbo', 'ballbyball', 'teen32', 'teen', 'teen20', 'teen9', 'teen8', 'poker', 'poker20', 'poker6', 'baccarat', 'baccarat2', 'dt20', 'dt6', 'dtl20', 'dt202', 'card32', 'card32eu', 'ab20', 'abj', 'lucky7', 'lucky7eu', '3cardj', 'worli', 'worli2', 'aaa', 'btable', 'lottcard', 'cricketv3', 'cmatch20', 'teen6', 'queen', 'race20', 'lucky7eu2', 'superover', 'trap', 'patti2', 'teensin', 'teenmuf', 'race17', 'teen20b', 'trio', 'notenum', 'teen120', 'teen1', 'ab3', 'aaa2', 'race2', 'teen3', 'dum10', 'cmeter1'],
  31: ['roulette12', 'roulette13', 'roulette11', 'ourroullete'],
  20: ['teenholdem', 'teen62', 'teenunique', 'joker20', 'joker120', 'joker1', 'teen20c', 'teen41', 'teen42', 'teen33', 'teen3', 'teen32', 'teen20b', 'teenmuf', 'patti2', 'teen', 'teen20', 'teen9', 'teen8', 'teen6'],
  21: ['poker', 'poker20', 'poker6'],
  22: ['baccarat', 'baccarat2', 'teensin'],
  23: ['dt20', 'dt6', 'dtl20', 'dt202'],
  24: ['card32', 'card32eu'],
  26: ['ab4', 'ab3', 'ab20', 'abj'],
  27: ['lucky5', 'lucky15', 'lucky7', 'lucky7eu', 'lucky7eu2'],
  28: ['3cardj'],
  29: [],
  30: ['worli3', 'worli', 'worli2'],
  34: ['goal2', 'superover2', 'goal', 'superover3', 'cricketv3', 'cmeter1', 'cmatch20', 'superover'],
  32: ['btable2', 'aaa', 'aaa2', 'btable'],
  33: ['lottcard'],
  40: ['queen'],
  41: ['race2', 'race20', 'race17'],
  73: ['aiteen1day1', 'aiteen201', 'aiteenmuf1', 'aicmeter11', 'aidtl201', 'aijoker201', 'aiwar1', 'dolidana', 'mogambo', 'ballbyball', 'sicbo2', 'poison20', 'poison', 'sicbo', 'dum10', 'teen1', 'teen120', 'notenum', 'trio', 'trap'],
};

const PREMIUM_TABS = [
  { gmid: 52, gname: 'All Casino', gids: ['pteen', 'pteen20', 'pdt20', 'pdt6', 'plucky7', 'pcard32', 'pbaccarat'] },
  { gmid: 520, gname: 'Teenpatti', gids: ['pteen', 'pteen20'] },
  { gmid: 522, gname: 'Baccarat', gids: ['pbaccarat'] },
  { gmid: 523, gname: 'Dragon Tiger', gids: ['pdt20', 'pdt6'] },
  { gmid: 527, gname: 'Lucky 7', gids: ['plucky7'] },
  { gmid: 524, gname: '32 Cards', gids: ['pcard32'] },
];

const TEMBO_TABS = [
  { gmid: 53, gname: 'All Casino', gids: ['tteen', 'tteen20', 'tdt20', 'tdt6', 'tlucky7', 'tcard32', 'tbaccarat'] },
  { gmid: 530, gname: 'Teenpatti', gids: ['tteen', 'tteen20'] },
  { gmid: 532, gname: 'Baccarat', gids: ['tbaccarat'] },
  { gmid: 533, gname: 'Dragon Tiger', gids: ['tdt20', 'tdt6'] },
  { gmid: 537, gname: 'Lucky 7', gids: ['tlucky7'] },
  { gmid: 534, gname: '32 Cards', gids: ['tcard32'] },
];

const VIP_TABS = [
  { gmid: 45, gname: 'All Casino', gids: ['teen20v1'] },
  { gmid: 450, gname: 'Teenpatti', gids: ['teen20v1'] },
];

const CASINO_TAB_GAMES = Object.assign(
  { 4: OUR_CASINO_GAMES[35] },
  OUR_CASINO_GAMES,
  Object.fromEntries(PREMIUM_TABS.map((tab) => [tab.gmid, tab.gids])),
  Object.fromEntries(TEMBO_TABS.map((tab) => [tab.gmid, tab.gids])),
  Object.fromEntries(VIP_TABS.map((tab) => [tab.gmid, tab.gids]))
);

function casinoTabRecords(tabs) {
  return tabs.map((tab, index) => ({
    gmid: tab.gmid,
    gid: tab.gmid,
    gname: tab.gname,
    tabno: 6,
    cid: 4,
    srno: index + 1,
  }));
}

function gidsForCasinoTab(gmid) {
  const id = Number(gmid);
  if (!Number.isFinite(id) || CASINO_TAB_GAMES[id] == null) return null;
  return CASINO_TAB_GAMES[id];
}

function variantTypeForTab(gmid) {
  const id = Number(gmid);
  if (id === 52 || PREMIUM_TABS.some((tab) => tab.gmid === id)) return 52;
  if (id === 53 || TEMBO_TABS.some((tab) => tab.gmid === id)) return 53;
  return 0;
}

function buildCasinoTabList(type) {
  const t = Number(type || 0);
  if (t === 4) return casinoTabRecords(OUR_CASINO_TABS);
  if (t === 45) return casinoTabRecords(VIP_TABS);
  if (t === 52) return casinoTabRecords(PREMIUM_TABS);
  if (t === 53) return casinoTabRecords(TEMBO_TABS);
  const labels = {
    19: 'Virtual Casino',
    35: 'Live Casino',
  };
  return [
    {
      gmid: t || 35,
      gid: t || 35,
      gname: labels[t] || 'Casino',
      tabno: t || 35,
      cid: t || 4,
      srno: 1,
    },
  ];
}

function rewriteCasinoStreamUrl(streamUrl, streamId) {
  if (!streamUrl || !streamId) return streamUrl;
  try {
    const u = new URL(streamUrl);
    if (u.searchParams.has('id')) u.searchParams.set('id', streamId);
    return u.toString();
  } catch (_) {
    return String(streamUrl).replace(/([?&]id=)[^&]*/i, `$1${encodeURIComponent(streamId)}`);
  }
}

async function fetchCasinoStreamUrl(gameType) {
  const requested = String(gameType || '').trim();
  if (!requested) return null;

  const streamId = resolveCasinoStreamId(requested);
  const candidates = streamId !== requested ? [streamId, requested] : [requested];

  for (const type of candidates) {
    const url = `${REMOTE_GAME_API.replace(/\/$/, '')}/front/casino/launchother/${encodeURIComponent(type)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
          Origin: REMOTE_ORIGIN,
          Referer: REMOTE_REFERER,
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        continue;
      }
      if (json?.Payload) {
        json = decryptRemotePayload(json.Payload) || json;
      }
      const data = json?.data || json;
      const streamUrl = data?.stream_url || data?.url || data?.tvUrl || null;
      if (streamUrl && !isHiddenRemoteUrl(streamUrl)) {
        return rewriteCasinoStreamUrl(streamUrl, streamId);
      }
    } catch (_) {
      clearTimeout(timer);
    }
  }
  return null;
}

function localizeStreamPlayerHtml(html) {
  let next = String(html || '');
  next = next.replace(
    /\.full\{width:100vw;height:100vh;left:0;top:0\}/g,
    '.full{width:100%;height:100%;max-width:100%;max-height:100%;position:relative;left:0;top:0}'
  );
  next = next.replace(
    /width:\s*['"]auto['"]\s*,\s*height:\s*['"]auto['"]/g,
    "width: '100%', height: '100%', scaling: 'letterbox', backgroundColor: '#000000'"
  );
  if (!/scaling:\s*['"]letterbox['"]/.test(next)) {
    next = next.replace(
      /style:\s*\{/,
      "style: { scaling: 'letterbox', backgroundColor: '#000000',"
    );
  }

  const fitCss = `<style id="localFitScreen">
html,body{width:100%!important;height:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;background:#000}
#playerDiv,.full,.video{width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;position:relative!important;left:auto!important;top:auto!important}
video,canvas{object-fit:contain!important;width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;background:#000}
</style>`;
  if (next.includes('</head>')) {
    next = next.replace('</head>', `${fitCss}</head>`);
  } else {
    next = fitCss + next;
  }
  return next;
}

async function fetchFittedStreamPage(streamUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(streamUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; AllPanelLocal/1.0)',
      },
      signal: controller.signal,
    });
    const html = await res.text();
    if (!res.ok || !html || !/<html/i.test(html)) return null;
    return localizeStreamPlayerHtml(html);
  } finally {
    clearTimeout(timer);
  }
}

async function serveCasinoPlayerPage(res, streamUrl, gameType) {
  const safeType = String(gameType || '').replace(/[<>"']/g, '');
  const playUrl = `https://stream.trubets365.com/?id=${encodeURIComponent(safeType)}`;

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Casino Live - ${safeType}</title>
  <style>
    html,body,.casino-video,.video-box-container,.casino-video-box,.video-box,.five-video-baner,iframe{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;border:0;display:block}
  </style>
</head>
<body>
  <div class="casino-video">
    <div class="video-box container video-box-container">
      <div class="five-video-baner video-box casino-video-box">
        <iframe src="${playUrl}" title="Live Casino ${safeType}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen="allowfullscreen" frameborder="0"></iframe>
      </div>
    </div>
  </div>
</body>
</html>`;
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(stripRemoteApiLeak(html));
}

module.exports = {
  CASINO_VARIANT_CATALOG,
  pickCasinoGid,
  casinoImgFile,
  normalizeCasinoGames,
  extractCasinoList,
  formatCasinoTableList,
  unwrapCasinoPayload,
  buildVirtualCasinoList,
  mapVariantCasinoGames,
  buildCasinoTabList,
  gidsForCasinoTab,
  variantTypeForTab,
  fetchCasinoStreamUrl,
  serveCasinoPlayerPage,
};
