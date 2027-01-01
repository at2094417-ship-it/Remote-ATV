import { WebSocketServer, WebSocket } from 'ws';
import { asBridgeError } from './errors.js';
import { isValidAction } from './protocol.js';

function rejectUpgrade(socket, statusCode, statusText) {
  try {
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    // ignore
  }
  socket.destroy();
}

function originAllowed(req, extraOrigins = null) {
  const origin = req.headers.origin;
  if (!origin) return true; // native clients and tests
  try {
    const parsed = new URL(origin);
    if (parsed.host === req.headers.host) return true;
    if (extraOrigins && extraOrigins.has(parsed.origin)) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Browser WebSocket hub. Keeps realtime state flowing to every open dashboard
 * and handles Smooth Mode command traffic on the same persistent socket.
 */
export class RealtimeHub {
  constructor({ server, bridge, auth, log = () => {}, allowedOrigins = [], otherUpgradeHandler = null }) {
    this.bridge = bridge;
    this.auth = auth;
    this.log = log;
    this.allowedOrigins = new Set(allowedOrigins || []);
    this.clients = new Set();
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });

    server.on('upgrade', (req, socket, head) => {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        rejectUpgrade(socket, 400, 'Bad Request');
        return;
      }
      if (url.pathname !== '/ws') {
        if (otherUpgradeHandler) {
          otherUpgradeHandler(req, socket, head);
        } else {
          rejectUpgrade(socket, 404, 'Not Found');
        }
        return;
      }
      if (!originAllowed(req, this.allowedOrigins)) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      if (auth.enabled) {
        const token = (url.searchParams.get('token') || req.headers['x-bridge-token'] || '').toString();
        if (!auth.verify(token)) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws, req) => this._onConnection(ws, req));

    this.onState = (state) => this.broadcast({ type: 'state', state });
    this.bridge.on('state', this.onState);

    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (client.isAlive === false) {
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          // ignore
        }
      }
    }, 15000);
    this.heartbeat.unref?.();
  }

  _onConnection(ws, req) {
    const client = {
      ws,
      isAlive: true,
      remote: req.socket.remoteAddress || 'unknown',
      connectedAt: Date.now(),
    };
    this.clients.add(client);
    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('close', () => {
      this.clients.delete(client);
    });
    ws.on('error', () => {
      this.clients.delete(client);
    });
    ws.on('message', (data) => {
      client.isAlive = true;
      this._onMessage(client, data).catch((error) => this.log(`WS message error: ${error.message}`));
    });

    this.send(client.ws, { type: 'state', state: this.bridge.getState() });
  }

  send(ws, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // A dead socket is cleaned up by the close handler.
    }
  }

  broadcast(payload) {
    if (this.clients.size === 0) return;
    const text = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      try {
        client.ws.send(text);
      } catch {
        // ignore
      }
    }
  }

  async _onMessage(client, raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      this.send(client.ws, { type: 'pong', t: msg.t, now: Date.now() });
      return;
    }

    if (msg.type === 'command') {
      const reqId = typeof msg.reqId === 'string' ? msg.reqId : null;
      if (!reqId) return;
      const action = String(msg.action || '');
      const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
      if (!isValidAction(action)) {
        this.send(client.ws, {
          type: 'command.result',
          reqId,
          ok: false,
          error: { code: 'UNKNOWN_ACTION', message: `Unknown remote action: ${action}` },
        });
        return;
      }
      try {
        // Called synchronously so commands reach the TV in the order the user pressed them.
        const promise = this.bridge.command({ id: msg.id, action, args });
        const result = await promise;
        this.send(client.ws, { type: 'command.result', reqId, ok: true, result });
      } catch (error) {
        const bridgeError = asBridgeError(error);
        this.send(client.ws, {
          type: 'command.result',
          reqId,
          ok: false,
          error: bridgeError.toJSON(),
        });
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    this.bridge.off('state', this.onState);
    for (const client of this.clients) {
      try {
        client.ws.close(1001, 'Bridge shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.wss.close();
  }
}
