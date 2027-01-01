#!/usr/bin/env node
/**
 * Virtual Android TV companion — development / test peer.
 *
 * This is NOT used by the web app or bridge. It is a standalone implementation
 * of the same TLS WebSocket + mDNS protocol as the Kotlin Android TV companion,
 * used for end-to-end tests and local development when no physical TV is
 * available. The bridge discovers it exactly like a real companion.
 */
import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { Bonjour } from 'bonjour-service';
import selfsigned from 'selfsigned';
import { APP_NAME, APP_VERSION, PROTOCOL_VERSION, MDNS_SERVICE_TYPE } from '../server/version.js';

const CODE_TTL_SECONDS = 120;
const MAX_ATTEMPTS = 5;
const EXPIRY_COOLDOWN_MS = 5000;

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function normaliseFingerprint(value) {
  return String(value || '').replace(/[^a-fA-F0-9]/g, '').toLowerCase();
}

function makeCertificate() {
  const attrs = [
    { name: 'commonName', value: 'Remote Android TV Companion' },
    { name: 'organizationName', value: 'Remote Android TV' },
  ];
  const pems = selfsigned.generate(attrs, {
    keySize: 2048,
    days: 3650,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
    ],
  });
  const cert = new X509Certificate(pems.cert);
  return { key: pems.private, cert: pems.cert, fingerprint: normaliseFingerprint(cert.fingerprint256) };
}

function printPairingScreen(pairing, ttlSeconds) {
  const grouped = `${pairing.code.slice(0, 3)} ${pairing.code.slice(3)}`;
  console.log('');
  console.log('  ┌──────────────────────────────────────────────┐');
  console.log('  │              REMOTE ANDROID TV               │');
  console.log('  │                                              │');
  console.log('  │              Pair Your Device                │');
  console.log('  │                                              │');
  console.log('  │     Enter this code on your phone:           │');
  console.log('  │                                              │');
  console.log(`  │              ${grouped.split('').map((c) => (c === ' ' ? ' ' : c)).join(' ').padEnd(31)} │`);
  console.log('  │                                              │');
  console.log(`  │     Expires in ${String(ttlSeconds).padStart(3)}s · ${pairing.clientName.slice(0, 18).padEnd(18)}  │`);
  console.log('  │     Waiting for phone connection…            │');
  console.log('  └──────────────────────────────────────────────┘');
  console.log('');
}

export class VirtualTv extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.name = options.name || 'Android TV - Living Room';
    this.model = options.model || 'Virtual TV (Dev)';
    this.manufacturer = options.manufacturer || 'Remote Android TV Lab';
    this.androidVersion = options.androidVersion || '14';
    this.appVersion = options.appVersion || APP_VERSION;
    this.deviceId = options.deviceId || crypto.randomUUID();
    this.ttlSeconds = options.ttlSeconds || CODE_TTL_SECONDS;
    this.voice = options.voice !== false;
    this.silent = Boolean(options.silent);
    this.serviceType = options.serviceType || MDNS_SERVICE_TYPE;
    this.port = options.port || 0;
    this.adminPort = options.adminPort || 0;

    this.certificate = makeCertificate();
    this.fingerprint = this.certificate.fingerprint;
    this.clients = new Map();
    this.pairedSessions = new Set();
    this.pairing = null;
    this.pairingTimer = null;
    this.lastExpiredPairingId = null;
    this.pairCooldownUntil = 0;
    this.commandCache = new Map();
    this.actionLog = [];
    this.startedAt = Date.now();

    this.tvState = {
      power: 'on',
      volume: 8,
      maxVolume: 15,
      muted: false,
      focus: { row: 0, col: 0 },
      screen: 'home',
      media: 'paused',
      text: '',
      clicks: 0,
      voiceRequests: 0,
      enterCount: 0,
    };
  }

  capabilities() {
    return {
      power: 'lock',
      dpad: true,
      navigation: true,
      volume: true,
      media: true,
      voice: this.voice,
      textInput: true,
      accessibility: true,
      engine: 'virtual-focus-grid',
    };
  }

  deviceInfo() {
    return {
      id: this.deviceId,
      name: this.name,
      model: this.model,
      manufacturer: this.manufacturer,
      androidVersion: this.androidVersion,
      appVersion: this.appVersion,
      protocol: PROTOCOL_VERSION,
    };
  }

  log(...args) {
    if (!this.silent) console.log('[virtual-tv]', ...args);
  }

  async start() {
    this.httpsServer = https.createServer({ key: this.certificate.key, cert: this.certificate.cert }, (req, res) => {
      this._handleHttp(req, res);
    });
    this.wss = new WebSocketServer({ server: this.httpsServer, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false });
    this.wss.on('connection', (ws) => this._onConnection(ws));
    this.wss.on('error', (error) => this.log(`WSS error: ${error.message}`));

    await new Promise((resolve, reject) => {
      this.httpsServer.once('error', reject);
      this.httpsServer.listen(this.port, '0.0.0.0', () => {
        this.httpsServer.off('error', reject);
        resolve();
      });
    });
    this.port = this.httpsServer.address().port;

    if (this.adminPort >= 0 && this.options.admin !== false) {
      this.adminServer = http.createServer((req, res) => {
        if (req.url === '/state') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(this.adminState()));
        } else {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise((resolve, reject) => {
        this.adminServer.once('error', reject);
        this.adminServer.listen(this.adminPort, '127.0.0.1', () => {
          this.adminServer.off('error', reject);
          resolve();
        });
      });
      this.adminPort = this.adminServer.address().port;
    }

    // Announce the exact same DNS-SD service as the Android TV companion.
    this.bonjour = new Bonjour({}, (error) => this.log(`mDNS warning: ${error.message}`));
    this.published = this.bonjour.publish({
      name: this.name,
      type: this.serviceType,
      port: this.port,
      disableIPv6: true,
      txt: {
        v: String(PROTOCOL_VERSION),
        proto: String(PROTOCOL_VERSION),
        id: this.deviceId,
        fp: this.fingerprint,
      },
    });
    this.published.on('error', (error) => this.log(`mDNS publish error: ${error.message}`));

    this.log(`${this.name} ready`);
    this.log(`WSS  wss://<lan-ip>:${this.port}/ws`);
    this.log(`mDNS _${this.serviceType}._tcp  id=${this.deviceId}`);
    this.log(`Certificate SHA-256 ${this.fingerprint}`);
    if (this.adminPort) this.log(`Test admin endpoint http://127.0.0.1:${this.adminPort}/state`);
    return this;
  }

  adminState() {
    return {
      deviceId: this.deviceId,
      name: this.name,
      port: this.port,
      fingerprint: this.fingerprint,
      pairing: this.pairing
        ? {
            pairingId: this.pairing.pairingId,
            code: this.pairing.code,
            expiresAt: this.pairing.expiresAt,
            attemptsRemaining: this.pairing.attemptsRemaining,
            clientName: this.pairing.clientName,
          }
        : null,
      pairedClients: [...this.clients.values()].map((c) => ({ clientId: c.clientId, name: c.name, pairedAt: c.pairedAt })),
      connectedClients: [...this.pairedSessions].filter((s) => s.authenticatedClientId).length,
      state: this.tvState,
      actionLog: this.actionLog.slice(-30),
    };
  }

  async close() {
    clearTimeout(this.pairingTimer);
    for (const ws of this.wss?.clients || []) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => {
      try {
        this.bonjour?.unpublishAll(() => {
          try {
            this.bonjour.destroy();
          } catch {
            // ignore
          }
          resolve();
        });
        if (!this.bonjour) resolve();
      } catch {
        resolve();
      }
    });
    await Promise.all([
      new Promise((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve())),
      new Promise((resolve) => (this.httpsServer ? this.httpsServer.close(() => resolve()) : resolve())),
      new Promise((resolve) => (this.adminServer ? this.adminServer.close(() => resolve()) : resolve())),
    ]);
  }

  // ------------------------------------------------------------------ HTTP

  _handleHttp(req, res) {
    const url = new URL(req.url, 'https://localhost');
    if (req.method === 'GET' && url.pathname === '/api/info') {
      const body = JSON.stringify({
        protocol: PROTOCOL_VERSION,
        deviceId: this.deviceId,
        name: this.name,
        model: this.model,
        manufacturer: this.manufacturer,
        androidVersion: this.androidVersion,
        appVersion: this.appVersion,
        requiresAuth: true,
        capabilities: this.capabilities(),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  // ------------------------------------------------------------- WebSocket

  _send(ws, payload) {
    if (ws.readyState === ws.OPEN) {
      ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    }
  }

  _onConnection(ws) {
    const session = { ws, authenticatedClientId: null };
    this.pairedSessions.add(session);
    ws.on('close', () => {
      this.pairedSessions.delete(session);
    });
    ws.on('error', () => {
      this.pairedSessions.delete(session);
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      try {
        this._handleMessage(session, msg);
      } catch (error) {
        this.log(`Message handling error: ${error.stack || error.message}`);
        if (msg.requestId) {
          this._send(ws, { type: 'error', requestId: msg.requestId, code: 'INTERNAL_ERROR', message: 'TV companion error.' });
        }
      }
    });
    this._send(ws, {
      type: 'welcome',
      v: PROTOCOL_VERSION,
      protocol: PROTOCOL_VERSION,
      requiresAuth: true,
      device: this.deviceInfo(),
      capabilities: this.capabilities(),
    });
  }

  _handleMessage(session, msg) {
    const { ws } = session;
    const requestId = msg.requestId;
    switch (msg.type) {
      case 'pair.begin':
        this._pairBegin(session, msg);
        break;
      case 'pair.verify':
        this._pairVerify(session, msg);
        break;
      case 'pair.cancel':
        this._pairCancel(session, msg);
        break;
      case 'session.auth':
        this._sessionAuth(session, msg);
        break;
      case 'session.revoke':
        this._sessionRevoke(session, msg);
        break;
      case 'ping':
        this._send(ws, { type: 'pong', requestId, t: msg.t, tvTime: Date.now() });
        break;
      case 'cmd':
        this._handleCommand(session, msg);
        break;
      default:
        if (requestId) {
          this._send(ws, { type: 'error', requestId, code: 'UNKNOWN_MESSAGE', message: `Unknown message type ${msg.type}` });
        }
    }
  }

  _clearPairing() {
    clearTimeout(this.pairingTimer);
    this.pairingTimer = null;
    this.pairing = null;
  }

  _pairBegin(session, msg) {
    const { ws } = session;
    const requestId = msg.requestId;
    if (session.authenticatedClientId) {
      this._send(ws, { type: 'error', requestId, code: 'ALREADY_AUTHENTICATED', message: 'This connection is already paired.' });
      return;
    }
    const now = Date.now();
    if (this.pairing) {
      if (now >= this.pairing.expiresAt) {
        this.lastExpiredPairingId = this.pairing.pairingId;
        this._clearPairing();
      } else {
        this._send(ws, { type: 'error', requestId, code: 'PAIRING_BUSY', message: 'A pairing request is already active on the TV.' });
        return;
      }
    }
    if (now < this.pairCooldownUntil) {
      this._send(ws, { type: 'error', requestId, code: 'PAIRING_COOLDOWN', message: 'Too many incorrect codes. Wait a moment before requesting a new code.' });
      return;
    }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const pairing = {
      pairingId: requestId || crypto.randomUUID(),
      code,
      expiresAt: now + this.ttlSeconds * 1000,
      clientId: String(msg.clientId || ''),
      clientName: String(msg.clientName || 'Unknown device').slice(0, 40),
      attemptsRemaining: MAX_ATTEMPTS,
    };
    this.pairing = pairing;
    this.lastExpiredPairingId = null;
    this.pairingTimer = setTimeout(() => {
      if (this.pairing && this.pairing.pairingId === pairing.pairingId) {
        this.lastExpiredPairingId = pairing.pairingId;
        this._clearPairing();
        this.log('Pairing code expired.');
        this.emit('pairing-expired');
      }
    }, this.ttlSeconds * 1000);
    this.pairingTimer.unref?.();
    if (!this.silent) printPairingScreen(pairing, this.ttlSeconds);
    this.emit('pairing', pairing);
    this._send(ws, {
      type: 'pair.challenge',
      requestId,
      pairingId: pairing.pairingId,
      expiresIn: this.ttlSeconds,
      attemptsRemaining: pairing.attemptsRemaining,
      codeLength: 6,
    });
  }

  _pairVerify(session, msg) {
    const { ws } = session;
    const requestId = msg.requestId;
    const pairingId = String(msg.pairingId || '');
    if (this.pairing && pairingId === this.pairing.pairingId) {
      if (Date.now() >= this.pairing.expiresAt) {
        this.lastExpiredPairingId = this.pairing.pairingId;
        this._clearPairing();
        this._send(ws, { type: 'pair.error', requestId, pairingId, code: 'PAIRING_EXPIRED', message: 'That code has expired. Request a new code on the TV.' });
        return;
      }
      const code = String(msg.code || '');
      if (!safeEqual(code, this.pairing.code)) {
        this.pairing.attemptsRemaining -= 1;
        if (this.pairing.attemptsRemaining <= 0) {
          this._clearPairing();
          this.pairCooldownUntil = Date.now() + EXPIRY_COOLDOWN_MS;
          this._send(ws, {
            type: 'pair.error',
            requestId,
            pairingId,
            code: 'PAIRING_LOCKED',
            message: 'Too many incorrect attempts. Request a new code on the TV.',
            attemptsRemaining: 0,
          });
        } else {
          this._send(ws, {
            type: 'pair.error',
            requestId,
            pairingId,
            code: 'INVALID_CODE',
            message: "That code doesn't match. Check the TV and try again.",
            attemptsRemaining: this.pairing.attemptsRemaining,
          });
        }
        return;
      }
      // Correct code: create a per-bridge session token.
      const token = crypto.randomBytes(32).toString('base64url');
      const client = {
        clientId: this.pairing.clientId,
        name: this.pairing.clientName,
        token,
        pairedAt: Date.now(),
      };
      if (pairingId === this.lastExpiredPairingId) this.lastExpiredPairingId = null;
      this._clearPairing();
      if (client.clientId) {
        const previous = this.clients.get(client.clientId);
        this.clients.set(client.clientId, { ...client, pairedAt: previous?.pairedAt || client.pairedAt });
        session.authenticatedClientId = client.clientId;
      }
      this._send(ws, {
        type: 'pair.approved',
        requestId,
        pairingId,
        clientId: client.clientId,
        token,
        device: this.deviceInfo(),
        capabilities: this.capabilities(),
      });
      this.log(`Paired with "${client.name}" (${client.clientId}).`);
      this.emit('paired', client);
      return;
    }
    const expired = this.lastExpiredPairingId && pairingId === this.lastExpiredPairingId;
    this._send(ws, {
      type: 'pair.error',
      requestId,
      pairingId,
      code: expired ? 'PAIRING_EXPIRED' : 'PAIRING_NOT_FOUND',
      message: expired ? 'That code has expired. Request a new code on the TV.' : 'This pairing request is no longer valid. Request a new code on the TV.',
    });
  }

  _pairCancel(session, msg) {
    const { ws } = session;
    const pairingId = String(msg.pairingId || '');
    if (this.pairing && (!pairingId || pairingId === this.pairing.pairingId)) {
      this._clearPairing();
      this.log('Pairing cancelled by remote.');
    }
    this._send(ws, { type: 'pair.cancelled', requestId: msg.requestId, pairingId });
    this.emit('pairing-cancelled');
  }

  _sessionAuth(session, msg) {
    const { ws } = session;
    const requestId = msg.requestId;
    const clientId = String(msg.clientId || '');
    const client = this.clients.get(clientId);
    if (!client || !safeEqual(String(msg.token || ''), client.token)) {
      this._send(ws, { type: 'error', requestId, code: 'UNAUTHORIZED', message: 'Pairing is no longer valid. Pair this device again.' });
      return;
    }
    session.authenticatedClientId = clientId;
    this._send(ws, {
      type: 'session.ready',
      requestId,
      clientId,
      device: this.deviceInfo(),
      capabilities: this.capabilities(),
    });
  }

  _sessionRevoke(session, msg) {
    const { ws } = session;
    const requestId = msg.requestId;
    const clientId = String(msg.clientId || '');
    const client = this.clients.get(clientId);
    const authorised =
      Boolean(client) &&
      safeEqual(String(msg.token || ''), client.token) &&
      (!session.authenticatedClientId || session.authenticatedClientId === clientId);
    if (!client || !safeEqual(String(msg.token || ''), client.token)) {
      this._send(ws, { type: 'error', requestId, code: 'UNAUTHORIZED', message: 'Pairing token is not valid.' });
      return;
    }
    if (!authorised) {
      this._send(ws, { type: 'error', requestId, code: 'UNAUTHORIZED', message: 'Cannot revoke another client from this session.' });
      return;
    }
    this.clients.delete(clientId);
    this._send(ws, { type: 'revoked', requestId, clientId });
    this.log(`Revoked pairing for "${client.name}".`);
    this.emit('revoked', client);
    for (const other of [...this.pairedSessions]) {
      if (other !== session && other.authenticatedClientId === clientId) {
        try {
          other.ws.close(4001, 'Pairing revoked');
        } catch {
          // ignore
        }
      }
    }
    setTimeout(() => {
      try {
        ws.close(1000, 'revoked');
      } catch {
        // ignore
      }
    }, 80).unref?.();
  }

  // -------------------------------------------------------------- commands

  _handleCommand(session, msg) {
    const { ws } = session;
    const id = String(msg.id || '');
    if (!session.authenticatedClientId) {
      this._send(ws, { type: 'nack', id, ok: false, code: 'UNAUTHORIZED', message: 'Pair this device before sending commands.' });
      return;
    }
    if (this.commandCache.has(id)) {
      this._send(ws, this.commandCache.get(id));
      return;
    }
    const started = performance.now();
    const result = this._execute(String(msg.action || ''), msg.args || {});
    const execMs = Math.round((performance.now() - started) * 1000) / 1000;
    const response = result.ok
      ? { type: 'ack', id, ok: true, execMs }
      : { type: 'nack', id, ok: false, code: result.code, message: result.message, execMs };
    this.commandCache.set(id, response);
    while (this.commandCache.size > 128) this.commandCache.delete(this.commandCache.keys().next().value);
    this._send(ws, response);
  }

  _execute(action, args) {
    const s = this.tvState;
    const before = JSON.stringify(s);
    switch (action) {
      case 'POWER':
        s.power = s.power === 'on' ? 'standby' : 'on';
        break;
      case 'UP':
        s.focus.row = Math.max(0, s.focus.row - 1);
        break;
      case 'DOWN':
        s.focus.row = Math.min(4, s.focus.row + 1);
        break;
      case 'LEFT':
        s.focus.col = Math.max(0, s.focus.col - 1);
        break;
      case 'RIGHT':
        s.focus.col = Math.min(4, s.focus.col + 1);
        break;
      case 'OK':
        s.clicks += 1;
        break;
      case 'BACK':
        s.screen = s.screen === 'home' ? 'home' : 'home';
        break;
      case 'HOME':
        s.screen = 'home';
        s.focus = { row: 0, col: 0 };
        break;
      case 'MENU':
        s.screen = 'quick_settings';
        break;
      case 'RECENTS':
        s.screen = 'recents';
        break;
      case 'VOLUME_UP':
        s.muted = false;
        s.volume = Math.min(s.maxVolume, s.volume + 1);
        break;
      case 'VOLUME_DOWN':
        s.muted = false;
        s.volume = Math.max(0, s.volume - 1);
        break;
      case 'MUTE':
        s.muted = !s.muted;
        break;
      case 'PLAY_PAUSE':
        s.media = s.media === 'playing' ? 'paused' : 'playing';
        break;
      case 'PREVIOUS':
        s.media = 'previous';
        break;
      case 'NEXT':
        s.media = 'next';
        break;
      case 'REWIND':
        s.media = 'rewinding';
        break;
      case 'FAST_FORWARD':
        s.media = 'fast_forwarding';
        break;
      case 'VOICE':
        if (!this.voice) return { ok: false, code: 'VOICE_UNAVAILABLE', message: 'Voice search is not available on this TV.' };
        s.voiceRequests += 1;
        break;
      case 'TEXT_INPUT': {
        const text = args && typeof args.text === 'string' ? args.text.slice(0, 500) : '';
        if (!text) return { ok: false, code: 'EMPTY_TEXT', message: 'No text was provided.' };
        s.text = text;
        break;
      }
      case 'ENTER':
        s.enterCount += 1;
        break;
      default:
        return { ok: false, code: 'UNSUPPORTED', message: `Unsupported action: ${action}` };
    }
    void before;
    this.actionLog.push({ action, args: action === 'TEXT_INPUT' ? { length: args.text?.length || 0 } : undefined, at: Date.now() });
    if (this.actionLog.length > 60) this.actionLog.shift();
    this.emit('action', action);
    this.log(`action ${action}${action === 'TEXT_INPUT' ? ` (${args.text.length} chars)` : ''}`);
    return { ok: true };
  }
}

function parseCliArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--name') options.name = argv[++i];
    else if (arg === '--model') options.model = argv[++i];
    else if (arg === '--manufacturer') options.manufacturer = argv[++i];
    else if (arg === '--android') options.androidVersion = argv[++i];
    else if (arg === '--port') options.port = Number(argv[++i]);
    else if (arg === '--admin-port') options.adminPort = Number(argv[++i]);
    else if (arg === '--id') options.deviceId = argv[++i];
    else if (arg === '--pair-ttl') options.ttlSeconds = Number(argv[++i]);
    else if (arg === '--no-voice') options.voice = false;
    else if (arg === '--no-admin') options.admin = false;
    else if (arg === '--silent') options.silent = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`
Virtual Android TV companion (development peer)

Options:
  --name <text>        Device name advertised on mDNS (default "Android TV - Living Room")
  --model <text>       Model reported in /api/info
  --android <version>  Android version reported in /api/info
  --port <number>      WSS port (default random free port)
  --admin-port <port>  Localhost-only test state endpoint (default random, 0 disables)
  --pair-ttl <sec>     Pairing code lifetime (default 120)
  --no-voice           Advertise voice search as unsupported
  --no-admin           Disable the localhost test endpoint
  --silent             Do not print the TV pairing screen
`);
    process.exit(0);
  }
  const tv = new VirtualTv(options);
  await tv.start();
  if (!tv.silent) {
    console.log('');
    console.log(`TV display is ready. Start the bridge with "npm start" and open the web app.`);
    console.log('');
  }
  const stop = async () => {
    await tv.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
