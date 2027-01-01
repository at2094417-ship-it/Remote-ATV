import EventEmitter from 'node:events';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { BridgeError } from './errors.js';
import { fingerprintMatches } from './security.js';
import { PROTOCOL_VERSION } from './version.js';
import { qualityForLatency, sanitizeArgs, validateCommand } from './protocol.js';

const ERROR_STATUS = {
  UNAUTHORIZED: 401,
  PIN_MISMATCH: 502,
  IDENTITY_MISMATCH: 502,
  TV_OFFLINE: 503,
  TV_TIMEOUT: 504,
  INVALID_CODE: 400,
  PAIRING_EXPIRED: 410,
  PAIRING_LOCKED: 429,
  PAIRING_BUSY: 409,
  PAIRING_NOT_FOUND: 409,
  PAIRING_COOLDOWN: 429,
  UNSUPPORTED_PROTOCOL: 502,
  UNSUPPORTED: 422,
  UNKNOWN_ACTION: 400,
  NOT_EDITABLE: 422,
  ACCESSIBILITY_DISABLED: 422,
  NAVIGATION_BLOCKED: 422,
  NO_ACCESSIBILITY_WINDOW: 422,
  VOICE_UNAVAILABLE: 422,
  ALREADY_AUTHENTICATED: 409,
  INTERNAL_ERROR: 500,
};

function statusForCode(code) {
  return ERROR_STATUS[code] || 422;
}

function tvErrorFromMessage(msg, fallbackCode = 'TV_REJECTED') {
  const code = typeof msg.code === 'string' && msg.code ? msg.code : fallbackCode;
  const message = typeof msg.message === 'string' && msg.message ? msg.message : 'The TV could not complete the request.';
  const extra = {};
  if (typeof msg.attemptsRemaining === 'number') extra.attemptsRemaining = msg.attemptsRemaining;
  if (typeof msg.execMs === 'number') extra.execMs = msg.execMs;
  return new BridgeError(code, message, statusForCode(code), extra);
}

function offlineError(message = 'The TV is not reachable on the local network.') {
  return new BridgeError('TV_OFFLINE', message, 503);
}

function formatHost(address) {
  return address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
}

function normalizeInfo(raw, previous = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    ...previous,
    ...source,
    id: String(source.id || previous.id || ''),
    name: String(source.name || previous.name || 'Android TV').slice(0, 80),
    model: String(source.model || previous.model || 'Android TV').slice(0, 80),
    manufacturer: String(source.manufacturer || previous.manufacturer || 'Android TV').slice(0, 80),
    androidVersion: String(source.androidVersion || previous.androidVersion || '').slice(0, 40),
    appVersion: String(source.appVersion || previous.appVersion || '').slice(0, 40),
    protocol: Number(source.protocol || previous.protocol || PROTOCOL_VERSION),
  };
}

function withTimeout(promise, ms, onTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (onTimeout) onTimeout();
      reject(new BridgeError('TV_TIMEOUT', 'The TV did not respond in time.', 504));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Persistent, certificate-pinned WSS link to one TV companion.
 *
 * Status values: disconnected | connecting | pairing | connected | reconnecting.
 * `reconnecting` is only surfaced when Smooth Mode is allowed to
 * automatically restore a dropped connection.
 */
export class TvLink extends EventEmitter {
  constructor({ deviceId, clientId, endpoint, info, capabilities, smoothMode = true, autoReconnect = true, log = () => {} }) {
    super();
    this.deviceId = deviceId;
    this.clientId = clientId;
    this.endpoint = {
      address: endpoint.address,
      port: endpoint.port,
      fingerprint: endpoint.fingerprint,
    };
    this.info = normalizeInfo({ ...info, id: deviceId });
    this.capabilities = capabilities || info?.capabilities || {};
    this.smoothMode = Boolean(smoothMode);
    this.autoReconnect = Boolean(autoReconnect);
    this.log = log;

    this.status = 'disconnected';
    this.token = null;
    this.authenticated = false;
    this.connectedOnce = false;
    this.reconnecting = false;
    this.lastError = null;
    this.ws = null;
    this.welcome = null;

    this.pairing = null;
    this.expiredPairingId = null;
    this._pairingTimer = null;
    this._reconnectTimer = null;
    this._reconnectAttempt = 0;
    this._idleTimer = null;
    this._pingTimer = null;
    this._pingBusy = false;
    this._opening = null;
    this._authPromise = null;
    this._handshake = null;
    this._manualClose = false;
    this._revoking = false;

    this.control = new Map();
    this.pending = new Map();
    this.inflight = new Map();
    this.cmdCache = new Map();

    this.latencyMs = null;
    this.latencyHistory = [];
  }

  _changed() {
    this.emit('changed');
  }

  // ---------------------------------------------------------------- transport

  async openSocket() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.welcome) return;
    if (this._opening) return this._opening;
    this._opening = this._openSocket().finally(() => {
      this._opening = null;
    });
    return this._opening;
  }

  async _openSocket() {
    const { address, port, fingerprint } = this.endpoint;
    if (!address || !port || !fingerprint) throw offlineError('The TV address is not known yet.');
    const url = `wss://${formatHost(address)}:${port}/ws`;
    this._manualClose = false;
    this.welcome = null;
    this.authenticated = false;

    const ws = new WebSocket(url, {
      rejectUnauthorized: false, // replaced by strict certificate fingerprint pinning below
      handshakeTimeout: 4500,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: 64 * 1024,
    });
    this.ws = ws;

    let pinError = null;
    const handshake = {};
    handshake.promise = new Promise((resolve, reject) => {
      handshake.resolve = resolve;
      handshake.reject = reject;
    });
    this._handshake = handshake;

    ws.on('upgrade', (res) => {
      try {
        const cert = res.socket.getPeerCertificate(true);
        if (!cert || !fingerprintMatches(cert.fingerprint256, fingerprint)) {
          pinError = new BridgeError(
            'PIN_MISMATCH',
            'The TV presented a different security certificate than the one verified during discovery.',
            502,
          );
          res.socket.destroy();
        }
      } catch {
        pinError = new BridgeError('PIN_MISMATCH', 'Could not verify the TV security certificate.', 502);
        res.socket.destroy();
      }
    });

    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      this._onMessage(data);
    });
    ws.on('close', (code, reasonBuffer) => {
      this._onClose(ws, code, reasonBuffer ? reasonBuffer.toString() : '');
    });
    ws.on('error', (error) => {
      this.log(`TV link error (${this.info.name}): ${error.message}`);
    });

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(value);
        };
        const timer = setTimeout(() => {
          done(reject, new BridgeError('TV_OFFLINE', 'The TV did not answer the connection request.', 504));
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }, 5000);
        ws.once('open', () => {
          if (pinError) done(reject, pinError);
          else done(resolve);
        });
        ws.once('error', (error) => {
          done(reject, pinError || offlineError(`Could not open a secure connection to the TV (${error.code || error.message}).`));
        });
        ws.once('close', (code) => {
          done(reject, pinError || offlineError(`The TV closed the connection during setup (code ${code}).`));
        });
      });

      const welcome = await withTimeout(
        handshake.promise,
        3500,
        () => {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        },
      );
      if (!welcome || welcome.protocol !== PROTOCOL_VERSION) {
        throw new BridgeError('UNSUPPORTED_PROTOCOL', 'The TV companion uses an unsupported protocol version.', 502);
      }
      if (!welcome.device || welcome.device.id !== this.deviceId) {
        throw new BridgeError('IDENTITY_MISMATCH', 'The TV identified itself differently than expected.', 502);
      }
      this.welcome = welcome;
      this.info = normalizeInfo(welcome.device, this.info);
      if (welcome.capabilities) this.capabilities = welcome.capabilities;
      if (this._handshake === handshake) this._handshake = null;
    } catch (error) {
      if (this.ws === ws) {
        this.ws = null;
        this.welcome = null;
        this.authenticated = false;
      }
      if (this._handshake === handshake) {
        handshake.reject(error);
        this._handshake = null;
      }
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      throw error instanceof BridgeError ? error : offlineError();
    }
  }

  _onClose(ws, code, reason) {
    if (this.ws !== ws) return;
    this.ws = null;
    this.welcome = null;
    this.authenticated = false;
    this.stopPing();

    const error = offlineError(
      reason ? `Connection to the TV was interrupted (${reason}).` : 'Connection to the TV was interrupted.',
    );

    if (this._handshake) {
      this._handshake.reject(error);
      this._handshake = null;
    }
    this._rejectPending(error);

    if (this._manualClose) {
      this._manualClose = false;
      return;
    }

    if (this.pairing) {
      this._clearPairing();
      this.status = 'disconnected';
      this.reconnecting = false;
      this.lastError = error.message;
      this._changed();
      this.emit('pairing-lost');
      return;
    }

    if (this.status === 'connected' && this.token) {
      this.lastError = error.message;
      if (this.smoothMode && this.autoReconnect && !this._revoking) {
        this.status = 'reconnecting';
        this.reconnecting = true;
        this._reconnectAttempt = 0;
        this._changed();
        this._scheduleReconnect();
      } else {
        this.status = 'disconnected';
        this.reconnecting = false;
        this._changed();
        this.emit('lost', error);
      }
    }
  }

  _rejectPending(error) {
    for (const [, entry] of this.control) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.control.clear();
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  _teardownSocket({ manual = false } = {}) {
    clearTimeout(this._idleTimer);
    this.stopPing();
    if (manual) this._manualClose = true;
    if (this._handshake) {
      this._handshake.reject(offlineError('Connection closed.'));
      this._handshake = null;
    }
    this._rejectPending(offlineError('Connection closed.'));
    const ws = this.ws;
    this.ws = null;
    this.welcome = null;
    this.authenticated = false;
    if (ws) {
      try {
        ws.close(1000, 'bye');
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      const timer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }, 400);
      timer.unref?.();
    }
  }

  // --------------------------------------------------------------- connection

  async connectWithToken({ reconnecting = false } = {}) {
    if (!this.token) throw new BridgeError('UNAUTHORIZED', 'This TV is not paired with the bridge yet.', 401);
    if (this.ws && this.authenticated && this.welcome && this.ws.readyState === WebSocket.OPEN) {
      this.status = 'connected';
      this.reconnecting = false;
      return;
    }
    if (this._authPromise) return this._authPromise;

    this._authPromise = (async () => {
      clearTimeout(this._reconnectTimer);
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
      this._manualClose = false;
      this.status = reconnecting ? 'reconnecting' : 'connecting';
      this.reconnecting = reconnecting;
      this.lastError = null;
      this._changed();

      const token = this.token;
      try {
        await this.openSocket();
        await this._controlRequest('session.auth', { token, clientId: this.clientId }, 5000);
        this.authenticated = true;
        this.connectedOnce = true;
        this._reconnectAttempt = 0;
        this.reconnecting = false;
        this.status = 'connected';
        this.lastError = null;
        this._changed();
        if (this.smoothMode) this._startPing();
        else {
          await this._pingOnce().catch(() => {});
          this._scheduleIdleClose(2200);
        }
      } catch (error) {
        const ws = this.ws;
        this.ws = null;
        this.welcome = null;
        this.authenticated = false;
        if (this._handshake) {
          this._handshake.reject(error);
          this._handshake = null;
        }
        this._rejectPending(error);
        if (ws) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
        throw error instanceof BridgeError ? error : offlineError();
      } finally {
        this._authPromise = null;
      }
    })();
    return this._authPromise;
  }

  _scheduleReconnect() {
    clearTimeout(this._reconnectTimer);
    if (!this.token || !this.smoothMode || !this.autoReconnect || this._revoking) return;
    const delays = [450, 900, 1800, 3200, 5000];
    const delay = delays[Math.min(this._reconnectAttempt, delays.length - 1)];
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._attemptReconnect();
    }, delay);
    this._reconnectTimer.unref?.();
  }

  async _attemptReconnect() {
    if (!this.token || !this.smoothMode || !this.autoReconnect || this._revoking) {
      if (this.status === 'reconnecting') {
        this.status = 'disconnected';
        this.reconnecting = false;
        this._changed();
        this.emit('lost', offlineError(this.lastError || 'Connection to the TV was lost.'));
      }
      return;
    }
    if (this._authPromise) return;
    try {
      await this.connectWithToken({ reconnecting: true });
    } catch (error) {
      const fatal = ['UNAUTHORIZED', 'PIN_MISMATCH', 'IDENTITY_MISMATCH', 'UNSUPPORTED_PROTOCOL'].includes(error.code);
      if (fatal || !this.smoothMode || !this.autoReconnect || this._revoking) {
        this.status = 'disconnected';
        this.reconnecting = false;
        this.lastError = error.message;
        this._changed();
        this.emit('lost', error);
        return;
      }
      this._reconnectAttempt += 1;
      this.status = 'reconnecting';
      this.reconnecting = true;
      this.lastError = error.message;
      this._changed();
      this._scheduleReconnect();
    }
  }

  reconnectNow() {
    if (this._authPromise) return;
    if (this.status !== 'reconnecting') return;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    this._attemptReconnect();
  }

  /** Record that an explicit connect/pair attempt failed; no socket is kept. */
  markDisconnected(error = null) {
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._idleTimer);
    this._reconnectTimer = null;
    this._idleTimer = null;
    this.reconnecting = false;
    this.status = 'disconnected';
    if (error) this.lastError = error.message || String(error);
    this._changed();
  }

  /** Stop the session but keep the pairing token for future reconnects. */
  disconnect() {
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._idleTimer);
    clearTimeout(this._pairingTimer);
    this._reconnectTimer = null;
    this._idleTimer = null;
    this._pairingTimer = null;
    this._revoking = false;
    this.expiredPairingId = null;
    this._clearPairing();
    this._teardownSocket({ manual: true });
    this.status = 'disconnected';
    this.reconnecting = false;
    this._changed();
  }

  // ------------------------------------------------------------------- pairing

  async pairBegin(clientInfo) {
    // A pairing code is always requested on a fresh, unauthenticated socket.
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._idleTimer);
    clearTimeout(this._pairingTimer);
    this._reconnectTimer = null;
    this._idleTimer = null;
    this._pairingTimer = null;
    this._revoking = false;
    this._manualClose = false;
    this.pairing = null;
    this.expiredPairingId = null;
    this._teardownSocket({ manual: true });
    this._manualClose = false;

    this.status = 'connecting';
    this.reconnecting = false;
    this.lastError = null;
    this._changed();

    try {
      await this.openSocket();
      const res = await this._controlRequest(
        'pair.begin',
        { clientId: clientInfo.clientId, clientName: clientInfo.name },
        6000,
      );
      if (res.type !== 'pair.challenge') {
        throw new BridgeError('BAD_RESPONSE', 'The TV returned an unexpected pairing response.', 502);
      }
      const expiresInMs = Math.max(1000, Number(res.expiresIn || 120) * 1000);
      const pairing = {
        pairingId: String(res.pairingId || res.requestId),
        expiresAt: Date.now() + expiresInMs,
        attemptsRemaining: Number.isFinite(res.attemptsRemaining) ? res.attemptsRemaining : 5,
        codeLength: Number.isFinite(res.codeLength) ? res.codeLength : 6,
      };
      this.pairing = pairing;
      this._pairingTimer = setTimeout(() => {
        if (this.pairing && this.pairing.pairingId === pairing.pairingId) {
          this.expiredPairingId = pairing.pairingId;
          this._clearPairing();
          this._changed();
          this.emit('pairing-expired');
        }
      }, expiresInMs + 100);
      this._pairingTimer.unref?.();
      this.status = 'pairing';
      this._changed();
      return pairing;
    } catch (error) {
      if (this.status === 'connecting') {
        this.status = 'disconnected';
        this.lastError = error.message;
      }
      // If the TV already has a trusted session, leave the socket closed and
      // let the caller reconnect it.
      if (this.ws) this._teardownSocket({ manual: true });
      this._changed();
      throw error instanceof BridgeError ? error : offlineError();
    }
  }

  async pairVerify(code) {
    const pairing = this.pairing;
    if (!pairing) {
      if (this.expiredPairingId) {
        throw new BridgeError('PAIRING_EXPIRED', 'That code has expired. Request a new code on the TV.', 410);
      }
      throw new BridgeError('PAIRING_NOT_FOUND', 'There is no active pairing request. Ask the TV for a new code.', 409);
    }
    if (Date.now() > pairing.expiresAt) {
      this.expiredPairingId = pairing.pairingId;
      this._clearPairing();
      this._changed();
      throw new BridgeError('PAIRING_EXPIRED', 'That code has expired. Request a new code on the TV.', 410);
    }
    try {
      const res = await this._controlRequest('pair.verify', { pairingId: pairing.pairingId, code }, 7000);
      if (res.type !== 'pair.approved' || !res.token) {
        throw new BridgeError('BAD_RESPONSE', 'The TV did not approve the pairing request.', 502);
      }
      this.expiredPairingId = null;
      this._clearPairing();
      this._changed();
      return { token: res.token, clientId: res.clientId || this.clientId };
    } catch (error) {
      if (error.code === 'INVALID_CODE') {
        pairing.attemptsRemaining = Number.isFinite(error.extra?.attemptsRemaining)
          ? error.extra.attemptsRemaining
          : Math.max(0, pairing.attemptsRemaining - 1);
        if (pairing.attemptsRemaining <= 0) this._clearPairing();
        this._changed();
      } else if (['PAIRING_EXPIRED', 'PAIRING_LOCKED', 'PAIRING_NOT_FOUND', 'PAIRING_COOLDOWN'].includes(error.code)) {
        if (error.code === 'PAIRING_EXPIRED') this.expiredPairingId = pairing.pairingId;
        this._clearPairing();
        this._changed();
      }
      throw error;
    }
  }

  async cancelPairing() {
    const pairing = this.pairing;
    if (pairing && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        await this._controlRequest('pair.cancel', { pairingId: pairing.pairingId }, 1200);
      } catch {
        // The TV may already have dismissed the code.
      }
    }
    clearTimeout(this._pairingTimer);
    this._pairingTimer = null;
    this.expiredPairingId = null;
    this._clearPairing();
    if (this.status === 'pairing' || (this.status === 'connecting' && !this.connectedOnce)) {
      this._teardownSocket({ manual: true });
      this.status = 'disconnected';
    }
    this.reconnecting = false;
    this._changed();
  }

  /** Turn a just-approved pairing socket into an authenticated, persistent session. */
  async completePairActivation(token) {
    this.token = token;
    this._revoking = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.welcome) {
      this.authenticated = true;
      this.connectedOnce = true;
      this._reconnectAttempt = 0;
      this.reconnecting = false;
      this.status = 'connected';
      this.lastError = null;
      this._changed();
      if (this.smoothMode) this._startPing();
      else {
        await this._pingOnce().catch(() => {});
        this._scheduleIdleClose(2200);
      }
      return;
    }
    await this.connectWithToken();
  }

  _clearPairing() {
    clearTimeout(this._pairingTimer);
    this._pairingTimer = null;
    this.pairing = null;
  }

  // ------------------------------------------------------------------- latency

  _recordLatency(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return;
    const rounded = Math.round(ms * 10) / 10;
    this.latencyMs = rounded;
    this.latencyHistory.push(rounded);
    if (this.latencyHistory.length > 24) this.latencyHistory.shift();
    this.emit('latency', rounded);
  }

  _startPing() {
    this.stopPing();
    if (!this.smoothMode) return;
    this._pingOnce();
    this._pingTimer = setInterval(() => this._pingOnce(), 4000);
    this._pingTimer.unref?.();
  }

  stopPing() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._pingTimer = null;
    this._pingBusy = false;
  }

  async _pingOnce() {
    if (this._pingBusy) return;
    if (!this.ws || !this.authenticated || this.ws.readyState !== WebSocket.OPEN) return;
    if (this._revoking) return;
    this._pingBusy = true;
    const ws = this.ws;
    const started = performance.now();
    try {
      await this._controlRequest('ping', { t: Date.now() }, 2600);
      this._recordLatency(performance.now() - started);
    } catch (error) {
      if (error.code === 'TV_TIMEOUT' && this.ws === ws && this.ws.readyState === WebSocket.OPEN) {
        // A ping that never comes back means the socket is a zombie: drop it
        // so Smooth Mode can reconnect on a fresh one.
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    } finally {
      this._pingBusy = false;
    }
  }

  // ------------------------------------------------------------------ commands

  async command(id, action, rawArgs = {}) {
    if (typeof id !== 'string' || id.length < 4 || id.length > 80) {
      throw new BridgeError('BAD_COMMAND_ID', 'Each command needs a unique id.', 400);
    }
    const args = sanitizeArgs(action, rawArgs);
    const invalid = validateCommand(action, args);
    if (!invalid.ok) throw new BridgeError(invalid.code, invalid.message, 400);

    if (this.cmdCache.has(id)) return this.cmdCache.get(id);
    if (this.inflight.has(id)) return this.inflight.get(id);
    if (!this.token) throw new BridgeError('NOT_CONNECTED', 'Connect to a TV before sending remote commands.', 409);

    const promise = this._sendCommand(id, action, args);
    this.inflight.set(id, promise);
    try {
      const result = await promise;
      this._cacheCommand(id, result);
      return result;
    } catch (error) {
      // Cache failures too: a retry with the same id must not execute twice.
      const bridgeError = error instanceof BridgeError ? error : new BridgeError('COMMAND_FAILED', error.message, 502);
      this._cacheCommand(id, Promise.reject(bridgeError));
      // Keep the cache value as a rejected promise but do not leave it unhandled.
      this.cmdCache.get(id)?.catch?.(() => {});
      throw bridgeError;
    } finally {
      this.inflight.delete(id);
    }
  }

  _cacheCommand(id, value) {
    this.cmdCache.set(id, value);
    while (this.cmdCache.size > 256) {
      const oldest = this.cmdCache.keys().next().value;
      this.cmdCache.delete(oldest);
    }
  }

  async _sendCommand(id, action, args) {
    if (!this.smoothMode) clearTimeout(this._idleTimer);
    try {
      if (!this.ws || !this.authenticated || this.ws.readyState !== WebSocket.OPEN) {
        await this.connectWithToken();
        if (!this.smoothMode) clearTimeout(this._idleTimer);
      }
    } catch (error) {
      throw error instanceof BridgeError ? error : offlineError();
    }

    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw offlineError();

    const message = { v: PROTOCOL_VERSION, type: 'cmd', id, action };
    if (action === 'TEXT_INPUT') message.args = { text: args.text };

    return new Promise((resolve, reject) => {
      const started = performance.now();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError('TV_TIMEOUT', 'The TV did not acknowledge the command. Check the connection and try again.', 504));
      }, 6000);
      this.pending.set(id, { resolve, reject, timer, started, wsId: ws });
      try {
        ws.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(offlineError(`Could not send the command (${error.message}).`));
      }
    });
  }

  _finishCommand(id) {
    if (!this.smoothMode && this.status === 'connected' && this.pending.size === 0) {
      this._scheduleIdleClose(2200);
    }
  }

  _scheduleIdleClose(ms) {
    clearTimeout(this._idleTimer);
    if (this.smoothMode || !this.token) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this.smoothMode || !this.status || this.status !== 'connected' || this.pending.size > 0) return;
      if (!this.ws) return;
      this.stopPing();
      const ws = this.ws;
      this.ws = null;
      this.welcome = null;
      this.authenticated = false;
      if (this._handshake) {
        this._handshake.reject(offlineError('Connection closed.'));
        this._handshake = null;
      }
      try {
        ws.close(1000, 'idle');
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }, ms);
    this._idleTimer.unref?.();
  }

  // ------------------------------------------------------------------ messages

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    if (msg.type === 'welcome') {
      if (this._handshake) {
        this._handshake.resolve(msg);
        this._handshake = null;
      }
      return;
    }

    if (msg.type === 'caps' && msg.capabilities && typeof msg.capabilities === 'object') {
      this.capabilities = msg.capabilities;
      if (this.info) this.info = { ...this.info, capabilities: msg.capabilities };
      this._changed();
      return;
    }

    if (msg.type === 'ack' || msg.type === 'nack') {
      const entry = msg.id ? this.pending.get(msg.id) : null;
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      const rttMs = Math.round((performance.now() - entry.started) * 10) / 10;
      if (msg.type === 'ack') {
        this._recordLatency(rttMs);
        entry.resolve({
          id: msg.id,
          ok: true,
          rttMs,
          execMs: typeof msg.execMs === 'number' ? msg.execMs : null,
        });
      } else {
        const error = tvErrorFromMessage(msg, 'TV_REJECTED');
        error.extra.rttMs = rttMs;
        entry.reject(error);
      }
      this._finishCommand(msg.id);
      return;
    }

    if (msg.requestId && this.control.has(msg.requestId)) {
      const entry = this.control.get(msg.requestId);
      clearTimeout(entry.timer);
      this.control.delete(msg.requestId);
      if (msg.type === 'pair.error' || msg.type === 'error') {
        entry.reject(tvErrorFromMessage(msg));
      } else {
        if (entry.kind === 'ping') {
          this._recordLatency(performance.now() - entry.started);
        }
        entry.resolve(msg);
      }
    }
  }

  _controlRequest(type, payload, timeoutMs, requestId = randomUUID()) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(offlineError());
        return;
      }
      const timer = setTimeout(() => {
        this.control.delete(requestId);
        reject(new BridgeError('TV_TIMEOUT', 'The TV did not respond in time.', 504));
      }, timeoutMs);
      this.control.set(requestId, { resolve, reject, timer, kind: type, started: performance.now() });
      try {
        this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type, requestId, ...payload }));
      } catch (error) {
        clearTimeout(timer);
        this.control.delete(requestId);
        reject(offlineError(`Could not send request to the TV (${error.message}).`));
      }
    });
  }

  // ------------------------------------------------------------- configuration

  updateEndpoint({ address, port, fingerprint, info, capabilities } = {}) {
    let moved = false;
    if (address && address !== this.endpoint.address) {
      this.endpoint.address = address;
      moved = true;
    }
    if (port && port !== this.endpoint.port) {
      this.endpoint.port = port;
      moved = true;
    }
    if (fingerprint && fingerprint !== this.endpoint.fingerprint) {
      // Saved devices keep their trusted pin. A different fingerprint is only
      // adopted through an explicit new pairing, never silently.
      if (!this.token) {
        this.endpoint.fingerprint = fingerprint;
        moved = true;
      }
    }
    if (info) {
      this.info = normalizeInfo({ ...info, id: this.deviceId }, this.info);
      if (capabilities) this.capabilities = capabilities;
      else if (info.capabilities) this.capabilities = info.capabilities;
    }
    if (moved) {
      this._changed();
      if (this.status === 'reconnecting') this.reconnectNow();
    }
  }

  refreshInfo(info, capabilities) {
    if (!info) return;
    this.info = normalizeInfo({ ...info, id: this.deviceId }, this.info);
    if (capabilities) this.capabilities = capabilities;
    else if (info.capabilities) this.capabilities = info.capabilities;
    this._changed();
  }

  setSmooth(enabled) {
    const next = Boolean(enabled);
    if (this.smoothMode === next) return;
    this.smoothMode = next;
    if (next) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
      if (this.status === 'connected') {
        if (!this.ws || !this.authenticated) {
          this.connectWithToken().catch((error) => {
            this.lastError = error.message;
            this.reconnecting = false;
            this.status = 'disconnected';
            this._changed();
            this.emit('lost', error);
          });
        } else {
          this._startPing();
        }
      }
    } else {
      this.stopPing();
      if (this.status === 'connected') this._scheduleIdleClose(1600);
    }
    this._changed();
  }

  setAutoReconnect(enabled) {
    this.autoReconnect = Boolean(enabled);
    if (!this.autoReconnect) clearTimeout(this._reconnectTimer);
  }

  /** Ask the TV to revoke this bridge's token, then tear the link down. */
  async revoke(clientId, token) {
    this._revoking = true;
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._idleTimer);
    this.stopPing();
    try {
      if (!this.ws || !this.welcome || this.ws.readyState !== WebSocket.OPEN) {
        await this.openSocket();
      }
      await this._controlRequest('session.revoke', { clientId, token }, 3000);
      return true;
    } finally {
      this.token = null;
      this._revoking = false;
      this._clearPairing();
      this._teardownSocket({ manual: true });
      this.status = 'disconnected';
      this.reconnecting = false;
      this._reconnectAttempt = 0;
      this._changed();
    }
  }

  summary() {
    return {
      status: this.status,
      reconnecting: this.reconnecting,
      latencyMs: this.latencyMs,
      latencyQuality: qualityForLatency(this.latencyMs),
      latencyHistory: [...this.latencyHistory],
      lastError: this.lastError,
      pairing: this.pairing
        ? {
            expiresAt: this.pairing.expiresAt,
            attemptsRemaining: this.pairing.attemptsRemaining,
            codeLength: this.pairing.codeLength,
          }
        : null,
      capabilities: this.capabilities,
      info: this.info,
      endpoint: { ...this.endpoint },
    };
  }
}
