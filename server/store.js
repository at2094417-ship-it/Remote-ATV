import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SecretBox } from './security.js';

const DEFAULT_SETTINGS = Object.freeze({
  rememberPairedDevices: true,
  smoothMode: true,
  autoReconnect: true,
});

const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class BridgeStore {
  constructor({ dataDir, masterKey = null, log = () => {} }) {
    this.dataDir = dataDir;
    this.log = log;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.secretBox = new SecretBox(path.join(this.dataDir, 'master.key'), masterKey);
    this.settingsFile = path.join(this.dataDir, 'settings.json');
    this.devicesFile = path.join(this.dataDir, 'devices.json');
    this.clientFile = path.join(this.dataDir, 'client.json');
    this.accessCodeFile = path.join(this.dataDir, 'access-code.txt');

    this.settings = { ...DEFAULT_SETTINGS, ...readJson(this.settingsFile, {}) };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      this.settings[key] = Boolean(this.settings[key]);
    }

    this.client = this.#loadClient();
    /** @type {Map<string, any>} runtime records, including the plaintext token */
    this.devices = new Map();
    this.#loadDevices();
  }

  #loadClient() {
    const existing = readJson(this.clientFile, null);
    if (existing && typeof existing.clientId === 'string' && existing.clientId.length >= 16) {
      return {
        clientId: existing.clientId,
        name: existing.name || 'Remote Android TV Bridge',
      };
    }
    const client = { clientId: crypto.randomUUID(), name: 'Remote Android TV Bridge' };
    writeJsonAtomic(this.clientFile, client);
    return client;
  }

  #loadDevices() {
    if (!this.settings.rememberPairedDevices) {
      // "Remember paired devices" is off, so nothing should remain on disk.
      if (fs.existsSync(this.devicesFile)) fs.rmSync(this.devicesFile, { force: true });
      return;
    }
    const raw = readJson(this.devicesFile, { devices: [] });
    const rows = Array.isArray(raw.devices) ? raw.devices : [];
    for (const row of rows) {
      try {
        if (!row || typeof row.id !== 'string' || typeof row.tokenEnc !== 'string') continue;
        const token = this.secretBox.decrypt(row.tokenEnc, row.id);
        const { tokenEnc: _omit, ...meta } = row;
        this.devices.set(row.id, { ...meta, token });
      } catch (error) {
        this.log(`Could not decrypt saved device ${row && row.id}: ${error.message}`);
      }
    }
  }

  persistDevices() {
    if (!this.settings.rememberPairedDevices) {
      if (fs.existsSync(this.devicesFile)) fs.rmSync(this.devicesFile, { force: true });
      return;
    }
    const devices = [];
    for (const record of this.devices.values()) {
      if (!record.token) continue;
      const { token, ...meta } = record;
      devices.push({ ...meta, tokenEnc: this.secretBox.encrypt(token, record.id) });
    }
    writeJsonAtomic(this.devicesFile, { version: 1, devices });
  }

  saveDevice(record) {
    this.devices.set(record.id, record);
    this.persistDevices();
    return record;
  }

  deleteDevice(id) {
    const existed = this.devices.delete(id);
    this.persistDevices();
    return existed;
  }

  getDevice(id) {
    return this.devices.get(id) || null;
  }

  listDevices() {
    return [...this.devices.values()];
  }

  updateSettings(patch) {
    let settingsChanged = false;
    let rememberChanged = false;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (typeof patch[key] !== 'boolean') continue;
      if (this.settings[key] !== patch[key]) {
        settingsChanged = true;
        if (key === 'rememberPairedDevices') rememberChanged = true;
        this.settings[key] = patch[key];
      }
    }
    if (!settingsChanged) return this.settings;
    writeJsonAtomic(this.settingsFile, this.settings);
    if (rememberChanged) {
      // Toggling remember persists all currently paired devices, or erases the
      // on-disk copy immediately while keeping live sessions working in memory.
      this.persistDevices();
    }
    return this.settings;
  }

  getAccessCode() {
    if (fs.existsSync(this.accessCodeFile)) {
      const existing = fs.readFileSync(this.accessCodeFile, 'utf8').trim();
      if (/^[A-Z2-9]{8}$/.test(existing)) return existing;
    }
    let code = '';
    const bytes = crypto.randomBytes(8);
    for (let i = 0; i < 8; i += 1) code += ACCESS_CODE_ALPHABET[bytes[i] % ACCESS_CODE_ALPHABET.length];
    fs.writeFileSync(this.accessCodeFile, `${code}\n`, { mode: 0o600 });
    return code;
  }
}
