import EventEmitter from 'node:events';
import { randomUUID } from 'node:crypto';
import { BridgeError } from './errors.js';
import { BridgeStore } from './store.js';
import { TvDiscovery } from './discovery.js';
import { TvLink } from './tv-link.js';
import { APP_NAME, APP_VERSION, PROTOCOL_VERSION, MDNS_SERVICE_TYPE } from './version.js';
import { capabilityAllows, cleanNickname, isValidAction, qualityForLatency, sanitizeArgs, validateCommand } from './protocol.js';

function publicCapabilities(info) {
  return info && info.capabilities && typeof info.capabilities === 'object' ? { ...info.capabilities } : {};
}

function suggestNickname(info = {}) {
  const name = String(info.name || '').trim();
  if (!name) return 'My TV';
  // "Android TV - Living Room" is already a good nickname; keep full names
  // under the 40-character limit and trim longer marketing names.
  return [...name].slice(0, 40).join('');
}

export class Bridge extends EventEmitter {
  constructor({
    dataDir,
    masterKey = null,
    serviceType = MDNS_SERVICE_TYPE,
    scanWindowMs = undefined,
    lanMode = false,
    log = () => {},
  }) {
    super();
    this.log = log;
    this.lanMode = lanMode;
    this.store = new BridgeStore({ dataDir, masterKey, log });
    this.discovery = new TvDiscovery({ serviceType, log, ...(scanWindowMs ? { scanWindowMs } : {}) });
    /** @type {Map<string, TvLink>} */
    this.links = new Map();
    this.activeId = null;
    /** @type {Map<string, {token: string, pairingId: string}>} */
    this.pendingPair = new Map();
    /** @type {Map<string, {code: string, message: string, at: number}>} */
    this.connectErrors = new Map();
    this.scan = this.discovery.getScanState();
    this._notifyTimer = null;
    this._closed = false;

    this.discovery.on('device-found', (device) => this._onDiscovered(device));
    this.discovery.on('device-updated', (device) => this._onDiscovered(device));
    this.discovery.on('device-removed', (device) => this._onDiscoveredRemoved(device));
    this.discovery.on('scan', (scan) => {
      this.scan = scan;
      this._scheduleNotify();
    });
    this.discovery.on('scan-complete', (scan) => {
      this.scan = scan;
      this._scheduleNotify();
    });
  }

  start() {
    this.discovery.start();
  }

  close() {
    this._closed = true;
    clearTimeout(this._notifyTimer);
    this._notifyTimer = null;
    this.discovery.stop();
    for (const link of this.links.values()) {
      try {
        link.disconnect();
      } catch {
        // ignore
      }
    }
    this.links.clear();
    this.activeId = null;
  }

  // ------------------------------------------------------------------ events

  _scheduleNotify() {
    if (this._closed || this._notifyTimer) return;
    this._notifyTimer = setTimeout(() => {
      this._notifyTimer = null;
      if (this._closed) return;
      this.emit('state', this.getState());
    }, 20);
    this._notifyTimer.unref?.();
  }

  _notifyNow() {
    clearTimeout(this._notifyTimer);
    this._notifyTimer = null;
    if (!this._closed) this.emit('state', this.getState());
  }

  _onDiscovered(record) {
    const saved = this.store.getDevice(record.id);
    if (saved) {
      const sameIdentity = saved.fingerprint === record.fingerprint;
      if (sameIdentity) {
        let changed = false;
        if (saved.address !== record.address || saved.port !== record.port) {
          saved.address = record.address;
          saved.port = record.port;
          changed = true;
        }
        // Refresh model/capability metadata without ever touching the token.
        saved.tv = {
          ...saved.tv,
          name: record.name,
          model: record.model,
          manufacturer: record.manufacturer,
          androidVersion: record.androidVersion,
          appVersion: record.appVersion,
          protocol: record.protocol,
          capabilities: record.capabilities,
        };
        changed = true;
        if (changed) this.store.saveDevice(saved);
      }
    }
    const link = this.links.get(record.id);
    if (link) {
      const trustedIdentity = !link.token || link.endpoint.fingerprint === record.fingerprint;
      link.updateEndpoint({
        address: trustedIdentity ? record.address : undefined,
        port: trustedIdentity ? record.port : undefined,
        fingerprint: trustedIdentity ? record.fingerprint : undefined,
        info: record,
        capabilities: record.capabilities,
      });
    }
    this._scheduleNotify();
  }

  _onDiscoveredRemoved() {
    this._scheduleNotify();
  }

  _clientInfo() {
    return {
      clientId: this.store.client.clientId,
      name: this.store.client.name || 'Remote Android TV Bridge',
    };
  }

  _getOrCreateLink(deviceId) {
    let link = this.links.get(deviceId);
    if (link) return link;

    const discovered = this.discovery.devices.get(deviceId);
    const saved = this.store.getDevice(deviceId);
    const savedMatches = saved && (!discovered || saved.fingerprint === discovered.fingerprint);
    const endpoint = discovered && (!saved || savedMatches)
      ? { address: discovered.address, port: discovered.port, fingerprint: discovered.fingerprint }
      : saved
        ? { address: saved.address, port: saved.port, fingerprint: saved.fingerprint }
        : { address: discovered.address, port: discovered.port, fingerprint: discovered.fingerprint };
    const infoSource = discovered && (!saved || savedMatches) ? discovered : saved?.tv || discovered;
    if (!endpoint.address || !endpoint.port || !endpoint.fingerprint || !infoSource) {
      throw new BridgeError('DEVICE_NOT_FOUND', 'That TV is no longer available. Scan again.', 404);
    }
    const info = {
      id: deviceId,
      name: infoSource.name,
      model: infoSource.model,
      manufacturer: infoSource.manufacturer,
      androidVersion: infoSource.androidVersion,
      appVersion: infoSource.appVersion,
      protocol: infoSource.protocol || PROTOCOL_VERSION,
      capabilities: infoSource.capabilities || {},
    };

    link = new TvLink({
      deviceId,
      clientId: this.store.client.clientId,
      endpoint,
      info,
      capabilities: info.capabilities,
      smoothMode: this.store.settings.smoothMode,
      autoReconnect: this.store.settings.autoReconnect,
      log: this.log,
    });
    link.on('changed', () => this._scheduleNotify());
    link.on('latency', () => this._scheduleNotify());
    link.on('lost', () => {
      if (this.activeId === deviceId) {
        this.activeId = null;
        this.pendingPair.delete(deviceId);
        this._scheduleNotify();
      }
    });
    link.on('pairing-lost', () => {
      if (this.activeId === deviceId) {
        this.activeId = null;
        this.pendingPair.delete(deviceId);
        this._scheduleNotify();
      }
    });
    link.on('pairing-expired', () => this._scheduleNotify());
    this.links.set(deviceId, link);
    return link;
  }

  _deactivateActive() {
    if (!this.activeId) return;
    const id = this.activeId;
    const link = this.links.get(id);
    this.activeId = null;
    this.pendingPair.delete(id);
    this.connectErrors.delete(id);
    if (link) link.disconnect();
  }

  // ------------------------------------------------------------------- scan

  // NOTE: named rescan() because `this.scan` holds the live scan state object
  // (an instance property would otherwise shadow this method).
  rescan() {
    this.discovery.refresh();
    return this.getState();
  }

  // ---------------------------------------------------------------- pairing

  async pairBegin(deviceId) {
    const discovered = this.discovery.devices.get(deviceId);
    if (!discovered) {
      throw new BridgeError('DEVICE_NOT_FOUND', 'That TV is no longer available on the network. Scan again.', 404);
    }
    if (this.activeId && this.activeId !== deviceId) this._deactivateActive();
    if (this.activeId === deviceId) {
      const existing = this.links.get(deviceId);
      if (existing && existing.status !== 'disconnected') existing.disconnect();
    }
    this.pendingPair.delete(deviceId);
    this.connectErrors.delete(deviceId);
    this.activeId = deviceId;

    let link;
    try {
      link = this._getOrCreateLink(deviceId);
      link.updateEndpoint({
        address: discovered.address,
        port: discovered.port,
        fingerprint: discovered.fingerprint,
        info: discovered,
        capabilities: discovered.capabilities,
      });
      await link.pairBegin(this._clientInfo());
      this._scheduleNotify();
      return { pairing: this._publicPairing(link) };
    } catch (error) {
      if (this.activeId === deviceId) this.activeId = null;
      if (link) link.markDisconnected(error);
      this._scheduleNotify();
      throw error;
    }
  }

  _publicPairing(link) {
    if (!link || !link.pairing) return null;
    return {
      deviceId: link.deviceId,
      expiresAt: link.pairing.expiresAt,
      attemptsRemaining: link.pairing.attemptsRemaining,
      codeLength: link.pairing.codeLength,
    };
  }

  async pairVerify(deviceId, rawCode) {
    if (this.activeId !== deviceId) {
      throw new BridgeError('PAIRING_NOT_FOUND', 'There is no active pairing request for this TV. Start again.', 409);
    }
    const link = this.links.get(deviceId);
    if (!link) {
      throw new BridgeError('PAIRING_NOT_FOUND', 'There is no active pairing request for this TV. Start again.', 409);
    }
    const code = String(rawCode ?? '').replace(/\D/g, '');
    const expectedLength = link.pairing?.codeLength || 6;
    if (code.length !== expectedLength) {
      throw new BridgeError('INVALID_CODE', `Enter the ${expectedLength}-digit code shown on your TV.`, 400, {
        attemptsRemaining: link.pairing?.attemptsRemaining,
      });
    }
    try {
      const result = await link.pairVerify(code);
      this.pendingPair.set(deviceId, { token: result.token, pairingId: link.pairing?.pairingId });
      const saved = this.store.getDevice(deviceId);
      this._scheduleNotify();
      return {
        verified: true,
        deviceId,
        suggestedName: saved?.nickname || suggestNickname(link.info),
        device: {
          id: deviceId,
          name: link.info.name,
          model: link.info.model,
          manufacturer: link.info.manufacturer,
          androidVersion: link.info.androidVersion,
          appVersion: link.info.appVersion,
          protocol: link.info.protocol,
        },
      };
    } catch (error) {
      this._scheduleNotify();
      throw error;
    }
  }

  async pairComplete(deviceId, nicknameInput) {
    if (this.activeId !== deviceId) {
      throw new BridgeError('PAIRING_NOT_FOUND', 'The pairing request is no longer active.', 409);
    }
    const pending = this.pendingPair.get(deviceId);
    const link = this.links.get(deviceId);
    if (!pending || !link) {
      throw new BridgeError('PAIRING_NOT_FOUND', 'Verify the code shown on your TV first.', 409);
    }
    const existing = this.store.getDevice(deviceId);
    const fallback = existing?.nickname || suggestNickname(link.info);
    const nickname = cleanNickname(nicknameInput, fallback);
    const now = Date.now();
    const endpoint = { ...link.endpoint };
    const record = {
      id: deviceId,
      nickname,
      token: pending.token,
      tv: {
        id: deviceId,
        name: link.info.name,
        model: link.info.model,
        manufacturer: link.info.manufacturer,
        androidVersion: link.info.androidVersion,
        appVersion: link.info.appVersion,
        protocol: link.info.protocol || PROTOCOL_VERSION,
        capabilities: publicCapabilities(link.info) || link.capabilities || {},
      },
      address: endpoint.address,
      port: endpoint.port,
      fingerprint: endpoint.fingerprint,
      clientId: this.store.client.clientId,
      pairedAt: existing?.pairedAt || now,
      lastConnectedAt: now,
    };
    // Persisting is governed by the "Remember paired devices" setting.
    this.store.saveDevice(record);
    this.pendingPair.delete(deviceId);
    this.connectErrors.delete(deviceId);
    try {
      await link.completePairActivation(pending.token);
    } catch (error) {
      if (this.activeId === deviceId) this.activeId = null;
      link.markDisconnected(error);
      this._scheduleNotify();
      throw new BridgeError(
        'PAIRING_SAVED_OFFLINE',
        'The TV is paired and saved, but the connection was interrupted. Reconnect from My Devices.',
        503,
        { saved: true, cause: error.code || 'TV_OFFLINE' },
      );
    }
    this._scheduleNotify();
    return this.getState();
  }

  async pairCancel(deviceId) {
    const link = this.links.get(deviceId);
    if (link) {
      try {
        await link.cancelPairing();
      } catch {
        // Local cleanup still proceeds.
      }
    }
    this.pendingPair.delete(deviceId);
    if (this.activeId === deviceId) {
      this.activeId = null;
      if (link) link.disconnect();
    }
    this._scheduleNotify();
    return this.getState();
  }

  // ---------------------------------------------------------- saved devices

  async connectSaved(deviceId) {
    const record = this.store.getDevice(deviceId);
    if (!record) {
      throw new BridgeError('DEVICE_NOT_FOUND', 'That TV is not in your saved devices.', 404);
    }
    if (this.activeId === deviceId) {
      const activeLink = this.links.get(deviceId);
      if (activeLink && ['connected', 'connecting', 'reconnecting'].includes(activeLink.status)) {
        return this.getState();
      }
    }
    if (this.activeId && this.activeId !== deviceId) this._deactivateActive();
    this.activeId = deviceId;
    this.pendingPair.delete(deviceId);
    this.connectErrors.delete(deviceId);

    let link;
    try {
      link = this._getOrCreateLink(deviceId);
      link.token = record.token;
      link.smoothMode = this.store.settings.smoothMode;
      link.autoReconnect = this.store.settings.autoReconnect;
      link.updateEndpoint({
        address: record.address,
        port: record.port,
        info: record.tv,
        capabilities: record.tv.capabilities,
      });
      await link.connectWithToken();
    } catch (error) {
      if (this.activeId === deviceId) this.activeId = null;
      if (link) link.markDisconnected(error);
      this.connectErrors.set(deviceId, {
        code: error.code || 'CONNECT_FAILED',
        message: error.message || 'Could not connect to the TV.',
        at: Date.now(),
      });
      this._scheduleNotify();
      throw error;
    }

    // Refresh the saved record with what the TV reported on its live session.
    record.lastConnectedAt = Date.now();
    record.address = link.endpoint.address;
    record.port = link.endpoint.port;
    record.tv = {
      ...record.tv,
      name: link.info.name,
      model: link.info.model,
      manufacturer: link.info.manufacturer,
      androidVersion: link.info.androidVersion,
      appVersion: link.info.appVersion,
      protocol: link.info.protocol || PROTOCOL_VERSION,
      capabilities: { ...link.capabilities },
    };
    this.store.saveDevice(record);
    this._scheduleNotify();
    return this.getState();
  }

  disconnect() {
    if (this.activeId) {
      const id = this.activeId;
      const link = this.links.get(id);
      this.activeId = null;
      this.pendingPair.delete(id);
      this.connectErrors.delete(id);
      if (link) link.disconnect();
    }
    this._scheduleNotify();
    return this.getState();
  }

  async forgetDevice(deviceId) {
    const record = this.store.getDevice(deviceId);
    if (!record) {
      throw new BridgeError('DEVICE_NOT_FOUND', 'That TV is not in your saved devices.', 404);
    }
    if (this.activeId === deviceId) {
      this.activeId = null;
      this.pendingPair.delete(deviceId);
      this.connectErrors.delete(deviceId);
    }
    let link = this.links.get(deviceId);
    if (!link) {
      try {
        link = this._getOrCreateLink(deviceId);
      } catch {
        link = null;
      }
    }
    let revoked = false;
    if (link) {
      link.token = link.token || record.token;
      try {
        revoked = await link.revoke(this.store.client.clientId, record.token);
      } catch (error) {
        this.log(`Could not reach ${record.nickname} to revoke pairing: ${error.message}`);
        revoked = false;
        link.token = null;
        link.markDisconnected(error);
      }
    }
    this.store.deleteDevice(deviceId);
    this.pendingPair.delete(deviceId);
    this.connectErrors.delete(deviceId);
    this.links.delete(deviceId);
    this._scheduleNotify();
    return {
      removed: true,
      revoked,
      deviceId,
      message: revoked
        ? 'Device removed and its pairing token was revoked on the TV.'
        : 'Device removed from this bridge. The TV was unreachable, so revoke this bridge in the TV app if you want to invalidate its old token immediately.',
    };
  }

  renameDevice(deviceId, nicknameInput) {
    const record = this.store.getDevice(deviceId);
    if (!record) {
      throw new BridgeError('DEVICE_NOT_FOUND', 'That TV is not in your saved devices.', 404);
    }
    if (typeof nicknameInput !== 'string' || !nicknameInput.trim()) {
      throw new BridgeError('NICKNAME_REQUIRED', 'Enter a name for this TV.', 400);
    }
    record.nickname = cleanNickname(nicknameInput, record.nickname);
    this.store.saveDevice(record);
    this._scheduleNotify();
    return this.getState();
  }

  // ---------------------------------------------------------------- commands

  async command({ id, action, args }) {
    const commandId = typeof id === 'string' && id.length >= 4 ? id : randomUUID();
    const actionName = typeof action === 'string' ? action : String(action ?? '');
    // Action validity is protocol-level: reject unknown actions before any TV
    // or capability checks so callers always get a precise error.
    if (!isValidAction(actionName)) {
      throw new BridgeError('UNKNOWN_ACTION', `Unknown remote action: ${actionName}`, 400);
    }
    const cleanArgs = sanitizeArgs(actionName, args);
    const validation = validateCommand(actionName, cleanArgs);
    if (!validation.ok) {
      throw new BridgeError(validation.code, validation.message, validation.code === 'EMPTY_TEXT' ? 422 : 400);
    }
    const link = this.activeId ? this.links.get(this.activeId) : null;
    if (!link || !link.token) {
      throw new BridgeError('NOT_CONNECTED', 'Connect to a TV before using the remote.', 409);
    }
    if (link.status === 'reconnecting') {
      throw new BridgeError('TV_RECONNECTING', 'The TV is reconnecting. Try again in a moment.', 503);
    }
    if (!capabilityAllows(link.capabilities, actionName)) {
      throw new BridgeError('UNSUPPORTED', 'This TV does not support that control.', 422);
    }
    return link.command(commandId, actionName, cleanArgs);
  }

  // ---------------------------------------------------------------- settings

  updateSettings(patch) {
    const before = { ...this.store.settings };
    const cleanPatch = {};
    for (const key of ['rememberPairedDevices', 'smoothMode', 'autoReconnect']) {
      if (patch && typeof patch[key] === 'boolean') cleanPatch[key] = patch[key];
    }
    const next = this.store.updateSettings(cleanPatch);
    if (before.smoothMode !== next.smoothMode) {
      for (const link of this.links.values()) link.setSmooth(next.smoothMode);
    }
    if (before.autoReconnect !== next.autoReconnect) {
      for (const link of this.links.values()) link.setAutoReconnect(next.autoReconnect);
    }
    this._scheduleNotify();
    return this.getState();
  }

  // ------------------------------------------------------------------- state

  _publicSaved(record) {
    const link = this.links.get(record.id);
    const isActive = this.activeId === record.id;
    let status = 'disconnected';
    if (isActive && link) {
      if (link.status === 'connected') status = 'connected';
      else if (link.status === 'connecting' || link.status === 'reconnecting') status = 'reconnecting';
    }
    const error = this.connectErrors.get(record.id) || null;
    return {
      id: record.id,
      nickname: record.nickname,
      tv: {
        ...record.tv,
        capabilities: link?.capabilities || record.tv?.capabilities || {},
      },
      model: link?.info?.model || record.tv?.model || 'Android TV',
      manufacturer: link?.info?.manufacturer || record.tv?.manufacturer || 'Android TV',
      androidVersion: link?.info?.androidVersion || record.tv?.androidVersion || '',
      appVersion: link?.info?.appVersion || record.tv?.appVersion || '',
      protocol: link?.info?.protocol || record.tv?.protocol || PROTOCOL_VERSION,
      address: link?.endpoint?.address || record.address,
      port: link?.endpoint?.port || record.port,
      fingerprint: record.fingerprint,
      pairedAt: record.pairedAt,
      lastConnectedAt: record.lastConnectedAt,
      ephemeral: !this.store.settings.rememberPairedDevices,
      online: Boolean(
        this.discovery.devices.has(record.id) && this.discovery.devices.get(record.id).fingerprint === record.fingerprint,
      ),
      status,
      error,
    };
  }

  _publicDiscovered(record, savedIds) {
    return {
      id: record.id,
      name: record.name,
      model: record.model,
      manufacturer: record.manufacturer,
      androidVersion: record.androidVersion,
      appVersion: record.appVersion,
      protocol: record.protocol,
      capabilities: { ...record.capabilities },
      address: record.address,
      port: record.port,
      saved: savedIds.has(record.id),
      verifiedAt: record.verifiedAt,
    };
  }

  getState() {
    const savedRecords = this.store.listDevices().sort((a, b) => (b.pairedAt || 0) - (a.pairedAt || 0));
    const savedMap = new Map(savedRecords.map((r) => [r.id, r]));
    const saved = savedRecords.map((r) => this._publicSaved(r));
    // "Available devices" only lists verified, not-yet-saved TVs. Saved TVs
    // (including ones currently visible on the network) live in My Devices.
    const discovered = this.discovery
      .getDevices()
      .filter((d) => !savedMap.has(d.id))
      .map((d) => this._publicDiscovered(d, new Set(savedMap.keys())))
      .sort((a, b) => a.name.localeCompare(b.name));

    let activeDevice = null;
    let activeTv = null;
    let pairing = null;
    let linkStatus = null;
    let reconnecting = false;
    let latencyMs = null;
    let latencyQuality = 'unknown';
    let latencyHistory = [];
    let lastError = null;
    const link = this.activeId ? this.links.get(this.activeId) : null;
    if (this.activeId && link) {
      const activeSaved = saved.find((s) => s.id === this.activeId);
      if (activeSaved) {
        activeDevice = activeSaved;
      } else {
        const d = this.discovery.devices.get(this.activeId);
        activeDevice = d
          ? { ...this._publicDiscovered(d, new Set(savedMap.keys())), nickname: d.name, saved: false }
          : {
              id: this.activeId,
              nickname: link.info.name,
              name: link.info.name,
              model: link.info.model,
              manufacturer: link.info.manufacturer,
              androidVersion: link.info.androidVersion,
              appVersion: link.info.appVersion,
              saved: false,
              capabilities: { ...link.capabilities },
            };
      }
      activeTv = {
        ...link.summary(),
        info: { ...link.info, capabilities: { ...link.capabilities } },
        capabilities: { ...link.capabilities },
      };
      pairing = this._publicPairing(link);
      linkStatus = link.status;
      reconnecting = link.reconnecting;
      latencyMs = link.latencyMs;
      latencyQuality = qualityForLatency(link.latencyMs);
      latencyHistory = [...link.latencyHistory];
      lastError = link.lastError;
    }

    let status;
    if (!this.activeId || !link) {
      if (this.scan.scanning) status = 'searching';
      else if (discovered.length > 0) status = 'device_found';
      else status = 'disconnected';
    } else if (link.status === 'pairing') {
      status = pairing || this.pendingPair.has(this.activeId) ? 'pairing' : 'disconnected';
    } else if (link.status === 'connected') {
      status = 'connected';
    } else if (link.status === 'connecting' || link.status === 'reconnecting') {
      status = 'connecting';
    } else {
      status = 'disconnected';
    }

    return {
      bridge: {
        name: APP_NAME,
        version: APP_VERSION,
        protocol: PROTOCOL_VERSION,
        lanMode: this.lanMode,
      },
      scan: { ...this.discovery.getScanState(), ...this.scan, deviceCount: discovered.length },
      connection: {
        status,
        activeDeviceId: this.activeId,
        reconnecting,
        lastError,
        pairing,
      },
      activeDevice,
      activeTv,
      latency: { ms: latencyMs, quality: latencyQuality, history: latencyHistory },
      saved,
      discovered,
      settings: { ...this.store.settings },
    };
  }
}
