import EventEmitter from 'node:events';
import https from 'node:https';
import { Bonjour } from 'bonjour-service';
import { fingerprintMatches, normalizeFingerprint } from './security.js';
import { PROTOCOL_VERSION, MDNS_SERVICE_TYPE } from './version.js';

function txtValue(txt, key) {
  if (!txt) return '';
  const value = txt[key];
  if (value === undefined || value === null) return '';
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

function isUsableAddress(address) {
  if (typeof address !== 'string' || !address) return false;
  if (address.startsWith('169.254.')) return false; // IPv4 link-local
  if (/^fe80:/i.test(address)) return false; // IPv6 link-local
  if (address === '0.0.0.0' || address === '::') return false;
  return true;
}

function sortAddresses(addresses) {
  const unique = [...new Set((addresses || []).filter(isUsableAddress))];
  return unique.sort((a, b) => Number(b.includes('.')) - Number(a.includes('.')));
}

function requestInfo(address, port, identity) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let pinChecked = false;
    let pinOk = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };

    // identity = { fingerprint: string, id: string }
    // The Host header must be a plain string (the device id), not the whole
    // identity object. Sending "[object Object].local" caused every HTTPS
    // request to fail with a bad SNI / host mismatch on the TV companion.
    const hostHeader = `${identity.id}.local`;

    const req = https.request(
      {
        host: address,
        port,
        path: '/api/info',
        method: 'GET',
        agent: false,
        rejectUnauthorized: false,
        timeout: 2200,
        headers: {
          Accept: 'application/json',
          Host: hostHeader,
        },
      },
      (res) => {
        if (!pinChecked || !pinOk) {
          res.resume();
          req.destroy();
          finish(Object.assign(new Error('TV certificate does not match its mDNS fingerprint'), { code: 'PIN_MISMATCH' }));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          finish(Object.assign(new Error(`TV info endpoint returned HTTP ${res.statusCode}`), { code: 'BAD_RESPONSE' }));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 32 * 1024) {
            req.destroy();
            finish(Object.assign(new Error('TV info response is too large'), { code: 'BAD_RESPONSE' }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            finish(null, parsed);
          } catch {
            finish(Object.assign(new Error('TV info response is not valid JSON'), { code: 'BAD_RESPONSE' }));
          }
        });
      },
    );

    req.on('socket', (socket) => {
      socket.once('secureConnect', () => {
        pinChecked = true;
        try {
          const cert = socket.getPeerCertificate(true);
          pinOk = Boolean(cert && fingerprintMatches(cert.fingerprint256, identity.fingerprint));
        } catch {
          pinOk = false;
        }
        if (!pinOk) {
          req.destroy(
            Object.assign(new Error('TV certificate does not match its mDNS fingerprint'), { code: 'PIN_MISMATCH' }),
          );
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Connection to TV timed out'), { code: 'TIMEOUT' }));
    });
    req.on('error', (error) => {
      finish(error);
    });
    req.end();
  });
}

/**
 * Verify a discovered mDNS record the only way we trust: TLS with the
 * certificate fingerprint advertised in the DNS-SD TXT record, then a
 * protocol/identity check on /api/info. Records without a fingerprint or with
 * a mismatching certificate are never surfaced as devices.
 */
export async function verifyTvService(service) {
  const txt = service.txt || {};
  const deviceId = txtValue(txt, 'id');
  const fingerprint = normalizeFingerprint(txtValue(txt, 'fp'));
  const advertisedProtocol = txtValue(txt, 'proto') || txtValue(txt, 'v') || '1';
  if (!deviceId) throw Object.assign(new Error('mDNS record has no device id'), { code: 'UNVERIFIED' });
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw Object.assign(new Error('mDNS record has no certificate fingerprint'), { code: 'UNVERIFIED' });
  }
  if (advertisedProtocol !== String(PROTOCOL_VERSION)) {
    throw Object.assign(new Error(`Unsupported companion protocol ${advertisedProtocol}`), { code: 'UNSUPPORTED_PROTOCOL' });
  }

  const addresses = sortAddresses(service.addresses);
  if (addresses.length === 0) throw Object.assign(new Error('mDNS record has no usable address'), { code: 'NO_ADDRESS' });

  let lastError = null;
  for (const address of addresses) {
    try {
      const info = await requestInfo(address, service.port, { fingerprint, id: deviceId });
      if (!info || info.protocol !== PROTOCOL_VERSION) {
        throw Object.assign(new Error('TV speaks an unsupported protocol version'), { code: 'UNSUPPORTED_PROTOCOL' });
      }
      if (info.deviceId !== deviceId) {
        throw Object.assign(new Error('TV identity does not match its mDNS record'), { code: 'IDENTITY_MISMATCH' });
      }
      if (!info.name || typeof info.capabilities !== 'object') {
        throw Object.assign(new Error('TV info response is incomplete'), { code: 'BAD_RESPONSE' });
      }
      return {
        id: deviceId,
        name: String(info.name).slice(0, 80),
        model: String(info.model || 'Android TV').slice(0, 80),
        manufacturer: String(info.manufacturer || 'Android TV').slice(0, 80),
        androidVersion: String(info.androidVersion || '').slice(0, 40),
        appVersion: String(info.appVersion || '').slice(0, 40),
        protocol: info.protocol,
        capabilities: info.capabilities,
        address,
        addresses,
        port: service.port,
        fingerprint,
        serviceName: service.name,
        host: service.host || '',
        txt: {
          version: txtValue(txt, 'v'),
          protocol: txtValue(txt, 'proto'),
          deviceId,
        },
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || Object.assign(new Error('Could not reach TV'), { code: 'UNREACHABLE' });
}

const SCAN_WINDOW_MS = 7000; // Windows mDNS multicast can take 5-7 s to settle

export class TvDiscovery extends EventEmitter {
  constructor({ serviceType = MDNS_SERVICE_TYPE, scanWindowMs = SCAN_WINDOW_MS, log = () => {} } = {}) {
    super();
    this.serviceType = serviceType;
    this.scanWindowMs = scanWindowMs;
    this.log = log;
    this.bonjour = null;
    this.browser = null;
    this.devices = new Map();
    this.scan = {
      scanning: false,
      startedAt: null,
      lastScannedAt: null,
      rejected: 0,
      error: null,
      /** Array of {name, host, code, message} for each rejected advertisement. */
      rejectedDetails: [],
    };
    this._scanId = 0;
    this._scanTimer = null;
    this._seen = new Set();
    this._verifying = new Set();
    this._rejectedKeys = new Set();
    this._stopped = false;
  }

  start() {
    this._stopped = false;
    this.refresh();
  }

  refresh() {
    if (this._stopped) return;
    this._scanId += 1;
    const scanId = this._scanId;
    clearTimeout(this._scanTimer);
    this._seen = new Set();
    this._rejectedKeys = new Set();
    this.scan = {
      scanning: true,
      startedAt: Date.now(),
      lastScannedAt: this.scan.lastScannedAt,
      rejected: 0,
      error: null,
      rejectedDetails: [],
    };
    this.emit('scan', this.getScanState());

    this._stopBrowser();
    try {
      if (!this.bonjour) {
        this.bonjour = new Bonjour({}, (error) => {
          this.log(`mDNS warning: ${error.message}`);
          this.scan.error = 'mDNS is unavailable on this machine. Check firewall and network settings.';
          this.emit('scan', this.getScanState());
        });
      }
      this.browser = this.bonjour.find({ type: this.serviceType, protocol: 'tcp' });
      this.browser.on('up', (service) => this._handleService(service, scanId));
      this.browser.on('txt-update', (service) => this._handleService(service, scanId));
      this.browser.on('srv-update', (service) => this._handleService(service, scanId));
      this.browser.on('down', (service) => this._handleDown(service));
    } catch (error) {
      this.scan.scanning = false;
      this.scan.error = `Unable to start mDNS discovery: ${error.message}`;
      this.scan.lastScannedAt = Date.now();
      this.emit('scan', this.getScanState());
      this.emit('scan-complete', this.getScanState());
      return;
    }

    this._scanTimer = setTimeout(() => {
      if (scanId !== this._scanId || this._stopped) return;
      // Drop devices that did not answer during this scan cycle.
      for (const [id, device] of [...this.devices.entries()]) {
        if (!this._seen.has(id)) {
          this.devices.delete(id);
          this.emit('device-removed', device);
        }
      }
      this.scan.scanning = false;
      this.scan.lastScannedAt = Date.now();
      this.emit('scan', this.getScanState());
      this.emit('scan-complete', this.getScanState());
    }, this.scanWindowMs);
  }

  #serviceKey(service) {
    const txt = service.txt || {};
    return `${service.fqdn || service.name}|${service.port}|${txtValue(txt, 'id')}|${txtValue(txt, 'fp')}`;
  }

  async _handleService(service, scanId) {
    const key = this.#serviceKey(service);
    if (this._verifying.has(key)) return;
    this._verifying.add(key);
    try {
      const verified = await verifyTvService(service);
      if (scanId !== this._scanId) return;
      this._seen.add(verified.id);
      this._rejectedKeys.delete(key);
      const existing = this.devices.get(verified.id);
      const record = {
        ...verified,
        discoveredAt: existing ? existing.discoveredAt : Date.now(),
        verifiedAt: Date.now(),
      };
      this.devices.set(verified.id, record);
      this.emit(existing ? 'device-updated' : 'device-found', record);
    } catch (error) {
      if (scanId !== this._scanId) return;
      const rejectedKey = `${service.name}|${service.port}`;
      if (!this._rejectedKeys.has(rejectedKey)) {
        this._rejectedKeys.add(rejectedKey);
        this.scan.rejected += 1;
        const code = error.code || 'UNKNOWN';
        const detail = {
          name: service.name || 'unknown',
          host: service.host || service.addresses?.[0] || 'unknown',
          code,
          message: error.message,
        };
        this.scan.rejectedDetails = [...(this.scan.rejectedDetails || []), detail].slice(-10);
        this.log(
          `[discovery] Rejected mDNS service "${service.name}" (${detail.host}) — ${code}: ${error.message}`,
        );
        this.emit('scan', this.getScanState());
      }
    } finally {
      this._verifying.delete(key);
    }
  }

  _handleDown(service) {
    const txt = service.txt || {};
    const id = txtValue(txt, 'id');
    let removed = null;
    if (id && this.devices.has(id)) {
      removed = this.devices.get(id);
      this.devices.delete(id);
    } else {
      for (const [deviceId, device] of [...this.devices.entries()]) {
        if (device.serviceName === service.name && device.port === service.port) {
          removed = device;
          this.devices.delete(deviceId);
          break;
        }
      }
    }
    if (removed) this.emit('device-removed', removed);
  }

  getDevices() {
    return [...this.devices.values()];
  }

  getScanState() {
    return {
      ...this.scan,
      deviceCount: this.devices.size,
      rejectedDetails: this.scan.rejectedDetails || [],
    };
  }

  _stopBrowser() {
    if (this.browser) {
      try {
        this.browser.removeAllListeners();
        this.browser.stop();
      } catch {
        // ignore browser shutdown errors
      }
      this.browser = null;
    }
  }

  stop() {
    this._stopped = true;
    this._scanId += 1;
    clearTimeout(this._scanTimer);
    this._stopBrowser();
    if (this.bonjour) {
      try {
        this.bonjour.destroy();
      } catch {
        // ignore shutdown errors
      }
      this.bonjour = null;
    }
  }
}
