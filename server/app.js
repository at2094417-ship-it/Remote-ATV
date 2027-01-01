import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import selfsigned from 'selfsigned';
import { Bridge } from './bridge.js';
import { RealtimeHub } from './hub.js';
import { BridgeError, asBridgeError } from './errors.js';
import { sha256Hex } from './security.js';
import { APP_NAME, APP_VERSION, PROTOCOL_VERSION } from './version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function safeCompare(a, b) {
  const left = Buffer.from(sha256Hex(String(a)), 'hex');
  const right = Buffer.from(sha256Hex(String(b)), 'hex');
  // Both are always 32 bytes, so timingSafeEqual is safe here.
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

export function makeTlsCredentials() {
  const attrs = [
    { name: 'commonName', value: 'Remote Android TV Connector' },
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
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] },
    ],
  });
  return { key: pems.private, cert: pems.cert };
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function createBridgeServer({
  dataDir = path.join(PROJECT_ROOT, 'data'),
  host = '127.0.0.1',
  port = 3000,
  lanMode = false,
  authRequired = false,
  masterKey = null,
  serviceType = undefined,
  scanWindowMs = undefined,
  allowedOrigins = [],
  tls = null,
  fallbackHandler = null,
  otherUpgradeHandler = null,
  serveStatic = true,
  log = () => {},
  publicDir = path.join(PROJECT_ROOT, 'public'),
} = {}) {
  const bridge = new Bridge({
    dataDir,
    masterKey,
    lanMode,
    log,
    ...(serviceType ? { serviceType } : {}),
    ...(scanWindowMs ? { scanWindowMs } : {}),
  });

  const accessCode = authRequired ? bridge.store.getAccessCode() : null;
  const auth = {
    enabled: Boolean(authRequired),
    verify(provided) {
      if (!authRequired) return true;
      const candidate = String(provided || '').trim().toUpperCase();
      if (!candidate) return false;
      return safeCompare(candidate, accessCode);
    },
  };

  // Extra browser origins allowed to call the connector. Needed when the UI is
  // hosted on Vercel and talks to a connector on the local network.
  const extraOrigins = new Set(
    (Array.isArray(allowedOrigins) ? allowedOrigins : String(allowedOrigins || '').split(','))
      .map(normalizeOrigin)
      .filter(Boolean),
  );

  const isOriginAllowed = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true; // native clients, curl and tests
    try {
      if (new URL(origin).host === req.headers.host) return true;
    } catch {
      return false;
    }
    return extraOrigins.has(normalizeOrigin(origin));
  };

  const app = express();
  app.disable('x-powered-by');

  // Security headers only for the API surface. When the Next.js app is served
  // through the fallback handler it sets its own headers (its inline hydration
  // scripts would be blocked by the strict CSP below).
  app.use((req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'no-store');
      // HSTS: only set when the connection is actually TLS so HTTP connectors
      // on the LAN do not break iOS Safari's trust model.
      if (tls) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
    }
    next();
  });

  // CORS for allowed extra origins (e.g. a Vercel-hosted frontend).
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    res.append('Vary', 'Origin');
    if (!origin) {
      next();
      return;
    }
    const sameHost = (() => {
      try {
        return new URL(origin).host === req.headers.host;
      } catch {
        return false;
      }
    })();
    const allowed = sameHost || extraOrigins.has(normalizeOrigin(origin));
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] || 'Authorization, Content-Type, X-Bridge-Token',
      );
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    }
    if (req.method === 'OPTIONS') {
      if (!allowed) {
        res.status(403).json({
          error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-origin requests from this site are not allowed.' },
        });
        return;
      }
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  // Block cross-site state changes. Non-browser clients (no Origin) still work.
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isOriginAllowed(req)) {
      next(new BridgeError('FORBIDDEN_ORIGIN', 'Cross-origin requests are not allowed.', 403));
      return;
    }
    next();
  });

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      name: APP_NAME,
      version: APP_VERSION,
      protocol: PROTOCOL_VERSION,
      authRequired: Boolean(authRequired),
      tls: Boolean(tls),
      api: 'remote-android-tv-bridge',
    });
  });

  /**
   * Returns the connector's own URL so the web app can offer a QR code for
   * easy phone setup. Only reveals the origin and whether auth is required —
   * never the access code itself.
   */
  app.get('/api/connector-info', (req, res) => {
    const proto = tls ? 'https' : 'http';
    const hostHeader = req.headers.host || `${host}:${port}`;
    const origin = `${proto}://${hostHeader}`;
    res.json({
      origin,
      authRequired: Boolean(authRequired),
      tls: Boolean(tls),
    });
  });

  /**
   * Diagnostic endpoint — returns live discovery state including per-rejection
   * details. Requires the bridge access code when auth is enabled.
   */
  app.get('/api/diagnostics/discovery', (req, res) => {
    const state = bridge.getState();
    res.json({
      scan: state.scan,
      discovered: state.discovered.map((d) => ({
        id: d.id,
        name: d.name,
        address: d.address,
        port: d.port,
        protocol: d.protocol,
        verifiedAt: d.verifiedAt,
      })),
    });
  });

  // Every other API call requires the bridge access code when LAN mode/auth is enabled.
  app.use('/api', (req, res, next) => {
    if (!auth.enabled) {
      next();
      return;
    }
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const provided = bearer || req.headers['x-bridge-token'] || req.query.token || '';
    if (!auth.verify(provided)) {
      next(
        new BridgeError(
          'BRIDGE_AUTH_REQUIRED',
          'Enter the bridge access code shown in the connector terminal to continue.',
          401,
        ),
      );
      return;
    }
    next();
  });

  const requireOrigin = (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isOriginAllowed(req)) {
      next(new BridgeError('FORBIDDEN_ORIGIN', 'Cross-origin requests are not allowed.', 403));
      return;
    }
    next();
  };

  app.get('/api/state', (req, res) => {
    res.json({ state: bridge.getState() });
  });

  app.post('/api/scan', requireOrigin, (req, res) => {
    res.json({ state: bridge.rescan() });
  });

  app.post(
    '/api/devices/:id/pair/begin',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const result = await bridge.pairBegin(req.params.id);
      res.json({ ...result, state: bridge.getState() });
    }),
  );

  app.post(
    '/api/devices/:id/pair/verify',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const result = await bridge.pairVerify(req.params.id, req.body?.code);
      res.json({ ...result, state: bridge.getState() });
    }),
  );

  app.post(
    '/api/devices/:id/pair/complete',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const state = await bridge.pairComplete(req.params.id, req.body?.nickname);
      res.json({ state });
    }),
  );

  app.post(
    '/api/devices/:id/pair/cancel',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const state = await bridge.pairCancel(req.params.id);
      res.json({ state });
    }),
  );

  app.post(
    '/api/devices/:id/connect',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const state = await bridge.connectSaved(req.params.id);
      res.json({ state });
    }),
  );

  app.post('/api/disconnect', requireOrigin, (req, res) => {
    res.json({ state: bridge.disconnect() });
  });

  app.post(
    '/api/command',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const result = await bridge.command({
        id: req.body?.id,
        action: req.body?.action,
        args: req.body?.args,
      });
      res.json({ ok: true, result });
    }),
  );

  app.patch(
    '/api/devices/:id',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const state = bridge.renameDevice(req.params.id, req.body?.nickname);
      res.json({ state });
    }),
  );

  app.delete(
    '/api/devices/:id',
    requireOrigin,
    asyncRoute(async (req, res) => {
      const result = await bridge.forgetDevice(req.params.id);
      res.json({ ...result, state: bridge.getState() });
    }),
  );

  app.patch('/api/settings', requireOrigin, (req, res) => {
    const state = bridge.updateSettings(req.body || {});
    res.json({ state });
  });

  app.use('/api', (req, res, next) => {
    next(new BridgeError('NOT_FOUND', 'API endpoint not found.', 404));
  });

  if (fallbackHandler) {
    // Next.js (pages, assets, HMR) handles everything that is not the API.
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next(new BridgeError('NOT_FOUND', 'Resource not found.', 404));
        return;
      }
      Promise.resolve(fallbackHandler(req, res)).catch(next);
    });
  } else if (serveStatic && fs.existsSync(path.join(publicDir, 'index.html'))) {
    app.use(
      express.static(publicDir, {
        etag: true,
        setHeaders(res, filePath) {
          if (filePath.endsWith('sw.js') || filePath.endsWith('index.html') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next(new BridgeError('NOT_FOUND', 'Resource not found.', 404));
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  } else {
    app.use((req, res, next) => {
      next(new BridgeError('NOT_FOUND', 'Resource not found. Open the web app on its own URL.', 404));
    });
  }

  // Central error handler.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    const bridgeError = asBridgeError(error);
    if (bridgeError.status >= 500) log(`API error: ${bridgeError.code} ${bridgeError.message}`);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(bridgeError.status).json({ error: bridgeError.toJSON() });
  });

  let tlsInfo = null;
  let server;
  if (tls) {
    const credentials = tls.key && tls.cert ? { key: tls.key, cert: tls.cert } : makeTlsCredentials();
    tlsInfo = { enabled: true, secure: true, ...credentials };
    server = https.createServer({ key: credentials.key, cert: credentials.cert }, app);
  } else {
    server = http.createServer(app);
  }

  const hub = new RealtimeHub({
    server,
    bridge,
    auth,
    log,
    allowedOrigins: [...extraOrigins],
    otherUpgradeHandler,
  });

  return {
    app,
    server,
    bridge,
    hub,
    auth,
    accessCode,
    allowedOrigins: [...extraOrigins],
    tls: tlsInfo,
    secure: Boolean(tlsInfo),
    host,
    port,
    publicDir,
    async start() {
      // Start discovery before the HTTP listener so the first /api/state is already scanning.
      bridge.start();
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
      const address = server.address();
      this.port = typeof address === 'object' && address ? address.port : port;
      return this;
    },
    async stop() {
      hub.close();
      bridge.close();
      await new Promise((resolve) => {
        server.close(() => resolve());
        // Do not wait forever for keep-alive sockets.
        server.closeAllConnections?.();
      });
    },
  };
}
