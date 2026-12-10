const crypto = require('crypto');
const { AES_KEY, REMOTE_ENCRYPT_KEY } = require('../config');

function deriveKeyAndIv(secret, salt) {
  let hash = Buffer.alloc(0);
  let total = Buffer.alloc(0);
  while (total.length < 48) {
    hash = crypto.createHash('md5').update(Buffer.concat([hash, Buffer.from(secret, 'utf8'), salt])).digest();
    total = Buffer.concat([total, hash]);
  }
  return {
    key: total.slice(0, 32),
    iv: total.slice(32, 48),
  };
}

function encryptAES(plainText, secret = AES_KEY) {
  const salt = crypto.randomBytes(8);
  const { key, iv } = deriveKeyAndIv(secret, salt);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const payload = typeof plainText === 'string' ? plainText : JSON.stringify(plainText);
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from('Salted__', 'utf8'), salt, encrypted]).toString('base64');
}

function decryptAES(encryptedBase64, secret = AES_KEY) {
  try {
    const rawCipher = Buffer.from(encryptedBase64, 'base64');
    if (rawCipher.slice(0, 8).toString('utf8') !== 'Salted__') return null;

    const salt = rawCipher.slice(8, 16);
    const ciphertext = rawCipher.slice(16);
    const { key, iv } = deriveKeyAndIv(secret, salt);
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    return null;
  }
}

function remoteKey() {
  return crypto.createHash('sha256').update(String(REMOTE_ENCRYPT_KEY || ''), 'utf8').digest();
}

function encryptRemotePayload(data) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', remoteKey(), iv);
  const payload = JSON.stringify(data ?? {});
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptRemotePayload(payload) {
  if (!payload || typeof payload !== 'string' || !REMOTE_ENCRYPT_KEY) return null;
  try {
    const [ivHex, dataHex] = payload.split(':');
    if (!ivHex || !dataHex) return null;
    const iv = Buffer.from(ivHex, 'hex');
    const ciphertext = Buffer.from(dataHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', remoteKey(), iv);
    const text = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return text ? JSON.parse(text) : null;
  } catch (_) {
    return null;
  }
}

module.exports = { encryptAES, decryptAES, encryptRemotePayload, decryptRemotePayload };
