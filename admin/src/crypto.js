const CryptoJS = require('crypto-js');
const { ENC_KEY, REMOTE_ENCRYPT_KEY } = require('./config');

function encryptPayload(obj) {
  return CryptoJS.AES.encrypt(JSON.stringify(obj), ENC_KEY).toString();
}

function decryptPayload(cipherText) {
  const bytes = CryptoJS.AES.decrypt(String(cipherText), ENC_KEY);
  const plain = bytes.toString(CryptoJS.enc.Utf8);
  if (!plain) throw new Error('Unable to decrypt payload');
  return JSON.parse(plain);
}

function encryptRemotePayload(data) {
  const hashedKey = CryptoJS.SHA256(REMOTE_ENCRYPT_KEY);
  const iv = CryptoJS.lib.WordArray.random(16);
  const encrypted = CryptoJS.AES.encrypt(JSON.stringify(data ?? {}), hashedKey, {
    iv,
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  });
  return `${iv.toString(CryptoJS.enc.Hex)}:${encrypted.ciphertext.toString(CryptoJS.enc.Hex)}`;
}

function decryptRemotePayload(payload) {
  if (!payload || typeof payload !== 'string') return null;
  try {
    const [ivHex, dataHex] = payload.split(':');
    if (!ivHex || !dataHex) return null;
    const iv = CryptoJS.enc.Hex.parse(ivHex);
    const ciphertext = CryptoJS.enc.Hex.parse(dataHex);
    const key = CryptoJS.SHA256(REMOTE_ENCRYPT_KEY);
    const decrypted = CryptoJS.AES.decrypt({ ciphertext }, key, {
      iv,
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    });
    const text = decrypted.toString(CryptoJS.enc.Utf8);
    return text ? JSON.parse(text) : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  encryptPayload,
  decryptPayload,
  encryptRemotePayload,
  decryptRemotePayload,
};
