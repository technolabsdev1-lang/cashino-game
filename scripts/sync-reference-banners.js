#!/usr/bin/env node
/**
 * Copies the home banners and Now Trending tiles from https://dmt7777.com/sport
 * into this app. The sport page is behind a browser check, so this opens Chrome,
 * reads the lists the page already built, downloads the image files, and writes
 * public/data/reference-banners.json. The public site reads that file.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = 'https://dmt7777.com/sport';
const HOME_CDN = 'https://sitethemedata.com/sitethemes/common1/front/banners/';
const SIDE_CDN = 'https://sitethemedata.com/sitethemes/common1/front/sidebanners/';
const OUT_JSON = path.join(ROOT, 'public', 'banners', 'reference-banners.json');
const HOME_DIR = path.join(ROOT, 'public', 'banners');
const SIDE_DIR = path.join(ROOT, 'public', 'sidebanners');
const FIELDS = ['image', 'gtype', 'casinoName', 'ctype', 'gmid', 'tabId', 'ename', 'pid', 'catid', 'ftype', 'eid', 'gameId'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpRequest(url, method) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function chromeBinary() {
  const candidates = ['/opt/google/chrome/chrome', 'google-chrome', 'chromium'];
  return candidates.find((bin) => bin.includes('/') ? fs.existsSync(bin) : true) || 'google-chrome';
}

function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'banner-chrome-'));
  const port = String(9400 + Math.floor(Math.random() * 500));
  const chrome = spawn(chromeBinary(), [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--window-size=1400,900',
    '--disable-blink-features=AutomationControlled',
    '--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
    `--user-data-dir=${dir}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: 'ignore' });

  return { chrome, dir, port };
}

async function waitForDebug(port, chrome) {
  for (let i = 0; i < 50; i += 1) {
    if (chrome.exitCode != null) throw new Error('Chrome exited before the debug port opened');
    try {
      await httpRequest(`http://127.0.0.1:${port}/json/version`, 'GET');
      return;
    } catch (err) {
      await sleep(200);
    }
  }
  throw new Error('Chrome did not open a debug port');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result || {});
      }
    });
  }

  send(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function readBanners() {
  const { chrome, dir, port } = launchChrome();
  try {
    await waitForDebug(port, chrome);
    const created = JSON.parse(await httpRequest(`http://127.0.0.1:${port}/json/new?about:blank`, 'PUT'));
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: SOURCE });
    const expression = `(() => {
        function findVue(el) {
          if (!el) return null;
          if (el.__vue__) return el.__vue__;
          for (const child of el.children || []) {
            const found = findVue(child);
            if (found) return found;
          }
          return null;
        }
        const root = findVue(document.getElementById('app'));
        const stack = [root];
        let home = null;
        let side = null;
        let homePath = '';
        let sidePath = '';
        while (stack.length) {
          const node = stack.pop();
          if (!node) continue;
          const data = node.$data || {};
          if (Array.isArray(data.themeBanners) && data.themeBanners.length && !home) {
            home = data.themeBanners;
            homePath = data.themeBannerPath || '';
          }
          if (Array.isArray(data.themeSideBanners) && data.themeSideBanners.length && !side) {
            side = data.themeSideBanners;
            sidePath = data.themeSideBannerPath || '';
          }
          (node.$children || []).forEach((child) => stack.push(child));
        }
        return JSON.stringify({ title: document.title, url: location.href, homePath, sidePath, home, side });
      })()`;
    let scraped = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await sleep(attempt === 0 ? 5000 : 3000);
      const result = await cdp.send('Runtime.evaluate', { returnByValue: true, expression });
      if (!result.result || result.result.subtype === 'error') {
        throw new Error('The sport page did not return banner data');
      }
      scraped = JSON.parse(result.result.value);
      const homeCount = scraped.home && scraped.home.length;
      const sideCount = scraped.side && scraped.side.length;
      if (homeCount >= 3 && sideCount >= 3) break;
    }
    ws.close();
    return scraped;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (err) {}
    await sleep(400);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {}
  }
}

function keepItem(item) {
  const image = path.basename(String(item && item.image || ''));
  if (!/^[A-Za-z0-9._-]+\.(webp|png|jpe?g)$/i.test(image)) return null;
  const next = { image, gtype: String(item.gtype || '') };
  FIELDS.forEach((key) => {
    if (key === 'image') return;
    if (item[key] !== undefined && item[key] !== null && item[key] !== '') next[key] = item[key];
  });
  return next;
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 500) throw new Error(`image too small ${url}`);
  fs.writeFileSync(dest, buf);
}

async function saveImages(items, dir, cdn) {
  fs.mkdirSync(dir, { recursive: true });
  for (const item of items) {
    const dest = path.join(dir, item.image);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 500) continue;
    await download(cdn + encodeURIComponent(item.image), dest);
  }
}

async function main() {
  const scraped = await readBanners();
  console.log(`Page: ${scraped.title || ''} ${scraped.url || ''}`);
  const home = (scraped.home || []).map(keepItem).filter(Boolean);
  const trending = (scraped.side || []).map(keepItem).filter(Boolean);
  if (home.length < 3 || trending.length < 3) {
    throw new Error(`Incomplete scrape (home ${home.length}, trending ${trending.length}) from ${scraped.url || SOURCE}. Existing banners were left unchanged.`);
  }
  await saveImages(home, HOME_DIR, HOME_CDN);
  await saveImages(trending, SIDE_DIR, SIDE_CDN);
  const payload = {
    source: SOURCE,
    updatedAt: new Date().toISOString(),
    homePath: '/public/banners/',
    sidePath: '/public/sidebanners/',
    home,
    trending,
  };
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  const tmp = `${OUT_JSON}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`);
  fs.renameSync(tmp, OUT_JSON);
  console.log(`Saved ${home.length} banners and ${trending.length} Now Trending images to ${OUT_JSON}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
