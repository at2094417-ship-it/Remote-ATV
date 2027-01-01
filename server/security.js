import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Normalise a SHA-256 certificate fingerprint (lowercase hex, no colons). */
export function normalizeFingerprint(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
}

export function fingerprintMatches(a, b) {
  const left = Buffer.from(normalizeFingerprint(a), 'hex');
  const right = Buffer.from(normalizeFingerprint(b), 'hex');
  if (left.length !== 32 || right.length !== 32) return false;
  return crypto.timingSafeEqual(left, right);
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * AES-256-GCM encryption for session tokens stored on disk.
 * The key is created once with owner-only permissions and never leaves the bridge.
 */
export class SecretBox {
  constructor(keyPath, overrideKey = null) {
    this.keyPath = keyPath;
    this.key = this.#loadOrCreateKey(overrideKey);
  }

  #loadOrCreateKey(overrideKey) {
    if (overrideKey) {
      const key = Buffer.from(overrideKey, 'hex');
      if (key.length !== 32) throw new Error('BRIDGE_MASTER_KEY must be 64 hex characters (32 bytes)');
      return key;
    }
    if (fs.existsSync(this.keyPath)) {
      const key = Buffer.from(fs.readFileSync(this.keyPath, 'utf8').trim(), 'hex');
      if (key.length !== 32) throw new Error(`Invalid master key in ${this.keyPath}`);
      return key;
    }
    fs.mkdirSync(path.dirname(this.keyPath), { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyPath, key.toString('hex'), { mode: 0o600 });
    return key;
  }

  encrypt(plaintext, aad = '') {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(String(aad)));
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  decrypt(payload, aad = '') {
    const parts = String(payload).split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unsupported secret format');
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(Buffer.from(String(aad)));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}
