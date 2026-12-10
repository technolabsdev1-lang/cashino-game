/**
 * Finished matches drop off the odds book. The scoreboard the sports site
 * embeds still has the winner. Settlement uses this only when the match is
 * marked completed and a real winner is named.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const SCORECARD_HOST = 'https://scorecard.daimond-api.site';
const BOOK_REFERER = 'https://allpanelex.site/';
const FALLBACK_ORIGIN = 'https://dzfytm4o128av.cloudfront.net';
const OVER_STORE = path.join(__dirname, '..', 'data', 'session-overs.json');

let originCache = { at: 0, origin: '' };
let bootstrapCache = new Map();

function getText(url, headers, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Accept: 'application/json, text/html',
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => {
      req.destroy();
      resolve('');
    });
    req.on('error', () => resolve(''));
  });
}

async function scoreboardOrigin(gmid) {
  if (originCache.origin && Date.now() - originCache.at < 10 * 60 * 1000) return originCache.origin;
  const html = await getText(
    `${SCORECARD_HOST}/?etid=4&gmid=${encodeURIComponent(gmid)}&v=6&theme=dark`,
    { Referer: BOOK_REFERER, Origin: 'https://allpanelex.site' }
  );
  const src = (String(html || '').match(/<iframe[^>]+src="([^"]+)"/i) || [])[1] || '';
  let origin = '';
  try { origin = new URL(src).origin; } catch (_) {}
  if (!origin) origin = FALLBACK_ORIGIN;
  originCache = { at: Date.now(), origin };
  return origin;
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function fetchBootstrap(gmid) {
  const id = String(gmid || '').replace(/\D/g, '');
  if (!id) return null;
  const cached = bootstrapCache.get(id);
  if (cached && Date.now() - cached.at < 10000) return cached.json;
  const origin = await scoreboardOrigin(id);
  const body = await getText(`${origin}/v1/events/${id}/bootstrap`, {
    Accept: 'application/json',
    Referer: `${origin}/`,
  });
  let json;
  try { json = JSON.parse(body); } catch (_) { return cached ? cached.json : null; }
  if (!json || !json.score) return cached ? cached.json : null;
  bootstrapCache.set(id, { at: Date.now(), json });
  return json;
}

async function cricketMatchResult(gmid) {
  const json = await fetchBootstrap(gmid);
  const score = json && json.score;
  const detail = score && score.sportDetails;
  const event = score && score.event;
  if (!detail || !event) return null;
  const winner = detail.winner && (detail.winner.name || detail.winner.code);
  return {
    eventName: String(event.eventName || '').replace(/\s+/g, ' ').trim(),
    event: String(detail.event || '').trim(),
    result: String(detail.result || '').toUpperCase(),
    resultText: String(detail.resultText || detail.text || '').replace(/\s+/g, ' ').trim(),
    winner: String(winner || '').replace(/\s+/g, ' ').trim(),
    tied: detail.tied === true,
  };
}

function readOverStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(OVER_STORE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeOverStore(store) {
  const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
  Object.keys(store).forEach((key) => {
    if (Number(store[key] && store[key].at) < cutoff) delete store[key];
  });
  try {
    fs.writeFileSync(OVER_STORE, JSON.stringify(store));
  } catch (err) {
    console.error('[session overs]', err.message);
  }
}

function deliveryBalls(overNumber, balls) {
  const out = [];
  let legal = 0;
  for (const ball of balls || []) {
    if (!ball) continue;
    const runs = finite(ball.runs && ball.runs.total);
    if (runs == null || runs < 0) continue;
    const illegal = ball.isLegal === false;
    if (!illegal) legal += 1;
    const shown = String(ball.displayPosition || '').trim();
    const key = illegal
      ? ''
      : (/^\d+\.\d+$/.test(shown) ? shown : (overNumber ? `${overNumber - 1}.${legal}` : ''));
    const category = String(ball.displayCategory || '').toUpperCase();
    out.push({ key, runs, boundary: !illegal && (category === 'FOUR' || category === 'SIX') });
  }
  return out;
}

function rememberCompletedOvers(gmid, eventName, rows) {
  const store = readOverStore();
  const id = String(gmid);
  const prev = (store[id] && store[id].overs) || {};
  rows.forEach((row) => {
    const key = `${row.inningsNumber}:${row.overNumber}`;
    const prior = prev[key] || {};
    prev[key] = {
      inningsNumber: row.inningsNumber,
      overNumber: row.overNumber,
      cumulativeRuns: row.cumulativeRuns != null ? row.cumulativeRuns : prior.cumulativeRuns,
      overRuns: row.overRuns != null ? row.overRuns : prior.overRuns,
      boundaries: row.boundaries != null ? row.boundaries : prior.boundaries,
      balls: row.balls && row.balls.length ? row.balls : (prior.balls || []),
      voided: Boolean(row.voided),
      battingCode: row.battingCode || prior.battingCode || '',
      battingName: row.battingName || prior.battingName || '',
    };
  });
  store[id] = { eventName: eventName || (store[id] && store[id].eventName) || '', overs: prev, at: Date.now() };
  writeOverStore(store);
  return Object.values(prev);
}

function storedCompletedOvers(gmid) {
  const row = readOverStore()[String(gmid)];
  if (!row || !row.overs) return [];
  return Object.values(row.overs);
}

/**
 * End-of-over session totals. "15 over run IND" settles on the cumulative
 * score when that over is marked completed. recentOvers only keeps the last
 * few, so each one we see is kept until the match bets are settled.
 */
async function cricketSessionScores(gmid) {
  const id = String(gmid || '').replace(/\D/g, '');
  if (!id) return null;
  const json = await fetchBootstrap(id);
  const score = json && json.score;
  const detail = score && score.sportDetails;
  const event = score && score.event;
  if (!detail) {
    const saved = storedCompletedOvers(id);
    return saved.length ? { eventName: '', completed: saved } : null;
  }
  const eventName = String((event && event.eventName) || '').replace(/\s+/g, ' ').trim();
  const innings = new Map();
  (Array.isArray(detail.innings) ? detail.innings : []).forEach((row) => {
    const number = finite(row && row.number);
    if (!number) return;
    innings.set(number, {
      battingCode: String((row && row.battingCode) || '').trim(),
      battingName: String((row && (row.battingTeam || row.battingName)) || '').trim(),
    });
  });
  const seen = [];
  (Array.isArray(detail.recentOvers) ? detail.recentOvers : []).forEach((row) => {
    if (!row || String(row.event || '') !== 'over.completed') return;
    const overNumber = finite(row.overNumber);
    const inningsNumber = finite(row.inningsNumber);
    const cumulativeRuns = finite(row.cumulativeRuns);
    if (!overNumber || !inningsNumber || cumulativeRuns == null || cumulativeRuns < 0) return;
    const side = innings.get(inningsNumber) || {};
    const balls = deliveryBalls(overNumber, row.balls);
    const overRuns = finite(row.runs);
    seen.push({
      inningsNumber,
      overNumber,
      cumulativeRuns,
      overRuns: overRuns != null && overRuns >= 0 ? overRuns : null,
      boundaries: balls.filter((ball) => ball.boundary).length,
      balls,
      voided: Boolean(row.isVoided),
      battingCode: side.battingCode || '',
      battingName: side.battingName || '',
    });
  });
  const completed = seen.length ? rememberCompletedOvers(id, eventName, seen) : storedCompletedOvers(id);
  const group = detail.currentGroup;
  let live = null;
  if (group && group.isComplete === false) {
    const labelNumber = finite((String(group.label || '').match(/(\d+)/) || [])[1]);
    const overNumber = finite(group.overNumber) || labelNumber;
    const inningsNumber = finite(group.inningsNumber) || finite(detail.inningsNumber);
    const side = innings.get(inningsNumber) || {};
    const balls = deliveryBalls(overNumber, group.balls);
    if (balls.length && inningsNumber) {
      live = {
        inningsNumber,
        overNumber,
        balls,
        voided: false,
        battingCode: side.battingCode || '',
        battingName: side.battingName || '',
      };
    }
  }
  return { eventName, completed, live };
}

module.exports = { cricketMatchResult, cricketSessionScores };
