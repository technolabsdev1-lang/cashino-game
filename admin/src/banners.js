const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getPool } = require('./db');

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED = {
  'image/jpeg': { ext: 'jpg', magic: (buf) => buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff },
  'image/png': { ext: 'png', magic: (buf) => buf.length > 7 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 },
  'image/gif': { ext: 'gif', magic: (buf) => buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a' },
  'image/webp': {
    ext: 'webp',
    magic: (buf) => buf.length > 11 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP',
  },
};

const POSITION_DIRS = {
  home: ['sitethemedata.com', 'sitethemes', 'common1', 'front', 'banners'],
  sidebar: ['sitethemedata.com', 'sitethemes', 'common1', 'front', 'sidebanners'],
  welcome: ['sitethemedata.com', 'common', 'wel-banner'],
};

const UPLOADED_NAME = /^banner_\d+_[a-f0-9]+\.(png|jpe?g|gif|webp)$/i;
const ROOT_PUBLIC = path.join(__dirname, '..', '..', 'public');
const ADMIN_PUBLIC = path.join(__dirname, '..', 'public');

function positionDir(position) {
  return POSITION_DIRS[String(position || 'home').toLowerCase()] || POSITION_DIRS.home;
}

function publicUrl(position, filename) {
  return `/${positionDir(position).join('/')}/${filename}`;
}

function writeTargets(position, filename) {
  const rel = path.join(...positionDir(position), filename);
  return [path.join(ROOT_PUBLIC, rel), path.join(ADMIN_PUBLIC, rel)];
}

function detectType(buf, declared) {
  const mime = String(declared || '').toLowerCase();
  const hit = ALLOWED[mime];
  if (hit && hit.magic(buf)) return { mime, ext: hit.ext };
  for (const [type, spec] of Object.entries(ALLOWED)) {
    if (spec.magic(buf)) return { mime: type, ext: spec.ext };
  }
  return null;
}

function parseDataUrl(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  let buf;
  try {
    buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  } catch (_) {
    return null;
  }
  if (!buf.length) return null;
  if (buf.length > MAX_IMAGE_BYTES) {
    const err = new Error('Image is too large (max 4 MB)');
    throw err;
  }
  const kind = detectType(buf, match[1]);
  if (!kind) {
    throw new Error('Upload a JPG, PNG, GIF or WEBP image');
  }
  return { buf, ext: kind.ext };
}

function saveBannerImage(dataUrl, position) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) throw new Error('Please choose a banner image');
  const filename = `banner_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${parsed.ext}`;
  writeTargets(position, filename).forEach((filePath) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, parsed.buf);
  });
  return publicUrl(position, filename);
}

function unlinkUploaded(imagePath) {
  const name = path.basename(String(imagePath || ''));
  if (!UPLOADED_NAME.test(name)) return;
  const pos = Object.keys(POSITION_DIRS).find((key) => String(imagePath).includes(positionDir(key).join('/')));
  writeTargets(pos || 'home', name).forEach((filePath) => {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {}
  });
}

async function applyBannerUpload(data = {}, action, id) {
  const next = { ...data };
  delete next.image_data;
  const upload = String(data.image_data || '').trim();
  if (upload.startsWith('data:image/')) {
    next.image_path = saveBannerImage(upload, next.position || 'home');
  }
  next.image_path = String(next.image_path || '').trim();
  if (action === 'create' && !next.image_path) {
    throw new Error('Please upload a banner image');
  }
  if (action === 'update' && !next.image_path && id) {
    const db = await getPool();
    const [rows] = await db.execute('SELECT image_path FROM local_banners WHERE id = ? LIMIT 1', [id]);
    next.image_path = (rows[0] && rows[0].image_path) || '';
  }
  if (!next.image_path) throw new Error('Please upload a banner image');
  if (action === 'update' && id && upload.startsWith('data:image/')) {
    const db = await getPool();
    const [rows] = await db.execute('SELECT image_path FROM local_banners WHERE id = ? LIMIT 1', [id]);
    const previous = rows[0] && rows[0].image_path;
    if (previous && previous !== next.image_path) unlinkUploaded(previous);
  }
  return next;
}

async function deleteBannerRecord(id) {
  const db = await getPool();
  const [rows] = await db.execute('SELECT image_path FROM local_banners WHERE id = ? LIMIT 1', [id]);
  if (rows[0]) unlinkUploaded(rows[0].image_path);
}

function filenameFromPath(imagePath) {
  return path.basename(String(imagePath || ''));
}

async function listPublicBanners() {
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT title, image_path, position, sort_order
     FROM local_banners
     WHERE status = 'Active'
     ORDER BY sort_order ASC, title ASC`
  );
  const home = [];
  const sidebar = [];
  rows.forEach((row) => {
    const image = filenameFromPath(row.image_path);
    if (!image) return;
    const item = { image, gtype: '', casinoName: '', title: row.title || '' };
    const pos = String(row.position || 'home').toLowerCase();
    if (pos === 'sidebar') sidebar.push(item);
    else if (pos === 'home') home.push(item);
  });
  return { home, sidebar };
}

async function welcomeBannerPayload() {
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT title, image_path
     FROM local_banners
     WHERE status = 'Active' AND LOWER(position) = 'welcome'
     ORDER BY sort_order ASC, updatedAt DESC
     LIMIT 1`
  );
  const row = rows[0];
  if (!row || !row.image_path) {
    return {
      success: true,
      status: 200,
      msg: 'success',
      data: {
        welcome_banner: {
          bdesc: '',
          img_desktop: 'wel-1792407773912.png',
          img_mobile: 'wel-1792407773912.png',
        },
      },
    };
  }
  const filename = filenameFromPath(row.image_path);
  return {
    success: true,
    status: 200,
    msg: 'success',
    data: {
      welcome_banner: {
        bdesc: row.title || '',
        img_desktop: filename,
        img_mobile: filename,
      },
    },
  };
}

module.exports = {
  applyBannerUpload,
  deleteBannerRecord,
  listPublicBanners,
  welcomeBannerPayload,
};
