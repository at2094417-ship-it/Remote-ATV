'use client';

import type {
  BridgeErrorShape,
  BridgeState,
  CommandOutcome,
  CommandResult,
  ConnectorHealth,
  RemoteAction,
} from '@/types';
import {
  loadConnectorUrl,
  loadSessionAccessCode,
  saveConnectorUrl,
  saveSessionAccessCode,
} from '@/services/storage/local';

export type ConnectorStatus = 'loading' | 'ready' | 'auth_required' | 'unreachable' | 'none' | 'incompatible';

export interface BridgeSnapshot {
  status: ConnectorStatus;
  connector: {
    baseUrl: string;
    custom: boolean;
    health: ConnectorHealth | null;
    message: string | null;
    requiresAuth: boolean;
  };
  state: BridgeState | null;
  wsConnected: boolean;
  browserRttMs: number | null;
  lastSyncedAt: number | null;
}

export class ApiError extends Error {
  code: string;
  status: number;
  extra: BridgeErrorShape;

  constructor(error: BridgeErrorShape, status = 0) {
    super(error.message || 'Request failed');
    this.name = 'ApiError';
    this.code = error.code || 'REQUEST_FAILED';
    this.status = status || error.status || 0;
    this.extra = error;
  }
}

const SERVER_SNAPSHOT: BridgeSnapshot = {
  status: 'loading',
  connector: { baseUrl: '', custom: false, health: null, message: null, requiresAuth: false },
  state: null,
  wsConnected: false,
  browserRttMs: null,
  lastSyncedAt: null,
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function normalizeConnectorUrl(input: string): { url: string; error?: string } {
  const raw = input.trim();
  if (!raw) return { url: '' };
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { url: '', error: 'The connector URL must start with https:// (or http:// on localhost).' };
    }
    if (!parsed.hostname) return { url: '', error: 'Enter the connector address shown in its terminal window.' };
    return { url: parsed.origin };
  } catch {
    return { url: '', error: 'Enter a valid connector URL, for example https://192.168.1.20:3443' };
  }
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  } catch {
    return undefined;
  }
}

interface PendingWsCommand {
  resolve: (outcome: CommandOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

class BridgeClient {
  private snapshot: BridgeSnapshot = SERVER_SNAPSHOT;
  private listeners = new Set<() => void>();
  private started = false;
  private generation = 0;
  private baseUrl = '';
  private custom = false;
  private token = '';

  private ws: WebSocket | null = null;
  private wsAttempt = 0;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pending = new Map<string, PendingWsCommand>();
  private reqSeq = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): BridgeSnapshot => this.snapshot;

  getServerSnapshot = (): BridgeSnapshot => SERVER_SNAPSHOT;

  private update(patch: Partial<BridgeSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  init(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;
    void this.refreshConfig();
  }

  /** Re-read the saved connector URL and session access code, then probe it. */
  async refreshConfig(): Promise<BridgeSnapshot> {
    this.generation += 1;
    const generation = this.generation;
    this.closeSocket();
    clearTimeout(this.wsReconnectTimer ?? undefined);
    this.wsReconnectTimer = null;

    const storedUrl = loadConnectorUrl();
    const normalized = normalizeConnectorUrl(storedUrl);
    const custom = Boolean(normalized.url);
    const baseUrl = custom ? normalized.url : window.location.origin;
    this.custom = custom;
    this.baseUrl = baseUrl;
    this.token = loadSessionAccessCode(custom ? baseUrl : '');
    this.update({
      status: 'loading',
      state: null,
      wsConnected: false,
      browserRttMs: null,
      connector: { baseUrl, custom, health: null, message: null, requiresAuth: false },
    });
    await this.probe(generation, { fresh: true });
    return this.snapshot;
  }

  private get isMixedContent(): boolean {
    return (
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      this.baseUrl.startsWith('http://') &&
      !LOCAL_HOSTS.has(new URL(this.baseUrl).hostname)
    );
  }

  private async probe(generation: number, { fresh = false } = {}): Promise<void> {
    if (generation !== this.generation) return;
    if (this.isMixedContent) {
      this.update({
        status: 'unreachable',
        connector: {
          ...this.snapshot.connector,
          message:
            'This page is HTTPS but the connector URL is HTTP, which Safari and Chrome block as mixed content. Start the connector with HTTPS (npm run connector) and use its https:// address.',
        },
      });
      return;
    }

    let health: ConnectorHealth | null = null;
    try {
      const response = await fetch(`${this.baseUrl}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: timeoutSignal(6000),
        credentials: 'omit',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = (await response.json()) as Partial<ConnectorHealth>;
      if (!json || json.ok !== true || json.api !== 'remote-android-tv-bridge') {
        throw new Error('Not a REMOTE ANDROID TV connector');
      }
      health = json as ConnectorHealth;
    } catch {
      if (generation !== this.generation) return;
      if (this.custom) {
        this.update({
          status: 'unreachable',
          connector: {
            ...this.snapshot.connector,
            health: null,
            requiresAuth: this.snapshot.connector.requiresAuth,
            message:
              'Could not reach the connector. Check that it is running, that this device is on the same Wi-Fi, and that the URL is exact (https:// plus port). On iPhone, open the connector URL once in Safari and accept its certificate first.',
          },
        });
        this.scheduleReconnect();
      } else {
        this.update({
          status: 'none',
          connector: {
            baseUrl: this.baseUrl,
            custom: false,
            health: null,
            requiresAuth: false,
            message:
              'No connector is linked to this page. Open Settings → Connector to enter your connector URL and access code, or run the bundled connector with "npm run connector".',
          },
        });
      }
      return;
    }

    if (generation !== this.generation) return;
    const requiresAuth = Boolean(health.authRequired);
    this.update({
      connector: { ...this.snapshot.connector, health, requiresAuth, message: null },
    });

    if (requiresAuth && !this.token) {
      this.update({ status: 'auth_required', wsConnected: false });
      return;
    }

    try {
      const state = await this.fetchState();
      if (generation !== this.generation) return;
      this.update({ status: 'ready', state, lastSyncedAt: Date.now() });
      this.openSocket(generation);
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiError && error.status === 401) {
        this.update({ status: 'auth_required', wsConnected: false });
        return;
      }
      this.update({
        status: 'unreachable',
        connector: {
          ...this.snapshot.connector,
          message: error instanceof Error ? error.message : 'The connector did not answer.',
        },
      });
      this.scheduleReconnect();
      if (fresh) {
        // Nothing more to do; the reconnect loop will keep probing.
      }
    }
  }

  /**
   * Called when the tab returns to the foreground. Re-syncs without tearing
   * down a healthy realtime socket, so the remote never flickers when the
   * iPhone switches back from another app.
   */
  async softRefresh(): Promise<void> {
    if (typeof window === 'undefined' || !this.started) return;
    if (this.snapshot.status === 'ready') {
      if (!this.ws || this.ws.readyState > WebSocket.OPEN) {
        if (this.wsReconnectTimer) {
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = null;
        }
        this.wsAttempt = 0;
        void this.probeSocket(this.generation);
      } else {
        try {
          const state = await this.fetchState();
          this.applyState(state);
        } catch {
          // The socket close handler or the next command will surface outages.
        }
      }
      return;
    }
    if (this.snapshot.status === 'none') return;
    await this.refreshConfig();
  }

  scheduleReconnect(): void {
    if (this.wsReconnectTimer) return;
    const generation = this.generation;
    const delays = [900, 1500, 2500, 4000, 5000];
    const delay = delays[Math.min(this.wsAttempt, delays.length - 1)];
    this.wsAttempt += 1;
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      if (generation !== this.generation) return;
      if (this.snapshot.status === 'ready') {
        // WebSocket dropped while REST still works: re-open the socket.
        this.probeSocket(generation);
      } else {
        void this.probe(generation);
      }
    }, delay);
  }

  private async probeSocket(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    try {
      const state = await this.fetchState();
      if (generation !== this.generation) return;
      this.update({ status: 'ready', state, lastSyncedAt: Date.now() });
      if (!this.ws || this.ws.readyState > WebSocket.OPEN) this.openSocket(generation);
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiError && error.status === 401) {
        this.update({ status: 'auth_required', wsConnected: false });
        return;
      }
      this.update({ status: 'unreachable', wsConnected: false });
      this.scheduleReconnect();
    }
  }

  // ------------------------------------------------------------------ WebSocket

  private wsUrl(): string {
    const wsBase = this.baseUrl.replace(/^http/i, 'ws');
    const query = this.token ? `?token=${encodeURIComponent(this.token)}` : '';
    return `${wsBase}/ws${query}`;
  }

  private openSocket(generation: number): void {
    if (generation !== this.generation) return;
    if (typeof WebSocket === 'undefined') return;
    this.closeSocket();
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || generation !== this.generation) return;
      this.wsAttempt = 0;
      this.update({ wsConnected: true });
      this.startPing();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'state' && msg.state) {
        this.update({ state: msg.state as BridgeState, lastSyncedAt: Date.now() });
      } else if (msg.type === 'pong' && typeof msg.t === 'number') {
        const rtt = Math.max(0, performance.now() - msg.t);
        this.update({ browserRttMs: Math.round(rtt * 10) / 10 });
      } else if (msg.type === 'command.result' && typeof msg.reqId === 'string') {
        const pending = this.pending.get(msg.reqId);
        if (!pending) return;
        this.pending.delete(msg.reqId);
        clearTimeout(pending.timer);
        if (msg.ok === true) {
          pending.resolve({
            ok: true,
            result: msg.result as CommandResult,
            transport: 'ws',
          });
        } else {
          pending.resolve({
            ok: false,
            error: (msg.error as BridgeErrorShape) || { code: 'COMMAND_FAILED', message: 'The command failed.' },
            transport: 'ws',
          });
        }
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      this.rejectPending('WS_CLOSED', 'The realtime connection to the connector closed. Reconnecting…');
      if (generation !== this.generation) return;
      this.update({ wsConnected: false });
      if (this.snapshot.status === 'ready') this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose always follows; reconnection is handled there.
    };
  }

  private closeSocket(): void {
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.rejectPending('WS_CLOSED', 'Connector connection reset.');
  }

  private rejectPending(code: string, message: string): void {
    for (const [reqId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: { code, message }, transport: 'ws' });
      this.pending.delete(reqId);
    }
  }

  private startPing(): void {
    this.stopPing();
    const sendPing = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        this.ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
      } catch {
        // ignore
      }
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, 5000);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  // ------------------------------------------------------------------ REST API

  private async request<T>(method: string, path: string, body?: unknown, timeoutMs = 9000): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        cache: 'no-store',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: timeoutSignal(timeoutMs),
      });
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === 'AbortError';
      throw new ApiError(
        {
          code: aborted ? 'CONNECTOR_TIMEOUT' : 'CONNECTOR_UNREACHABLE',
          message: aborted
            ? 'The connector did not respond in time.'
            : 'Lost contact with the connector. Check that it is still running and on the same Wi-Fi.',
        },
        0,
      );
    }

    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }

    if (!response.ok) {
      const maybe = json as { error?: Partial<BridgeErrorShape> } | null;
      const shape: BridgeErrorShape = {
        code: maybe?.error?.code || `HTTP_${response.status}`,
        message: maybe?.error?.message || `The connector returned HTTP ${response.status}.`,
        ...(maybe?.error || {}),
      };
      if (response.status === 401 && shape.code === 'BRIDGE_AUTH_REQUIRED') {
        this.token = '';
        saveSessionAccessCode(this.custom ? this.baseUrl : '', '');
        this.update({ status: 'auth_required', wsConnected: false });
      }
      throw new ApiError(shape, response.status);
    }
    return json as T;
  }

  private async fetchState(): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>('GET', '/api/state');
    return json.state;
  }

  private applyState(state: BridgeState | undefined | null): void {
    if (state) this.update({ state, lastSyncedAt: Date.now() });
  }

  /** Save connector URL + access code and reconnect. */
  async configureConnector(urlInput: string, accessCode: string): Promise<BridgeSnapshot> {
    const normalized = normalizeConnectorUrl(urlInput);
    if (normalized.error) {
      throw new ApiError({ code: 'INVALID_CONNECTOR_URL', message: normalized.error }, 400);
    }
    const custom = Boolean(normalized.url);
    const code = accessCode.trim().toUpperCase();
    saveConnectorUrl(normalized.url);
    saveSessionAccessCode(custom ? normalized.url : '', code);
    return this.refreshConfig();
  }

  /** Retry the connector access code without changing the URL. */
  async submitAccessCode(accessCode: string): Promise<BridgeSnapshot> {
    const code = accessCode.trim().toUpperCase();
    saveSessionAccessCode(this.custom ? this.baseUrl : '', code);
    this.token = code;
    return this.refreshConfig();
  }

  async clearConnector(): Promise<BridgeSnapshot> {
    saveConnectorUrl('');
    saveSessionAccessCode('', '');
    return this.refreshConfig();
  }

  // ----------------------------------------------------------------- endpoints

  async scan(): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>('POST', '/api/scan', {});
    this.applyState(json.state);
    return json.state;
  }

  async pairBegin(deviceId: string): Promise<{ state: BridgeState; pairing: { expiresAt: number; attemptsRemaining: number; codeLength: number } }> {
    const json = await this.request<{ state: BridgeState; pairing: { expiresAt: number; attemptsRemaining: number; codeLength: number } }>(
      'POST',
      `/api/devices/${encodeURIComponent(deviceId)}/pair/begin`,
      {},
      12000,
    );
    this.applyState(json.state);
    return json;
  }

  async pairVerify(deviceId: string, code: string): Promise<{
    verified: true;
    deviceId: string;
    suggestedName: string;
    device: Record<string, unknown>;
    state: BridgeState;
  }> {
    const json = await this.request<{
      verified: true;
      deviceId: string;
      suggestedName: string;
      device: Record<string, unknown>;
      state: BridgeState;
    }>('POST', `/api/devices/${encodeURIComponent(deviceId)}/pair/verify`, { code }, 12000);
    this.applyState(json.state);
    return json;
  }

  async pairComplete(deviceId: string, nickname: string): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>(
      'POST',
      `/api/devices/${encodeURIComponent(deviceId)}/pair/complete`,
      { nickname },
      12000,
    );
    this.applyState(json.state);
    return json.state;
  }

  async pairCancel(deviceId: string): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>(
      'POST',
      `/api/devices/${encodeURIComponent(deviceId)}/pair/cancel`,
      {},
      6000,
    );
    this.applyState(json.state);
    return json.state;
  }

  async connectSaved(deviceId: string): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>(
      'POST',
      `/api/devices/${encodeURIComponent(deviceId)}/connect`,
      {},
      12000,
    );
    this.applyState(json.state);
    return json.state;
  }

  async disconnect(): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>('POST', '/api/disconnect', {});
    this.applyState(json.state);
    return json.state;
  }

  async renameDevice(deviceId: string, nickname: string): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>(
      'PATCH',
      `/api/devices/${encodeURIComponent(deviceId)}`,
      { nickname },
    );
    this.applyState(json.state);
    return json.state;
  }

  async forgetDevice(deviceId: string): Promise<{ removed: boolean; revoked: boolean; message: string; state: BridgeState }> {
    const json = await this.request<{ removed: boolean; revoked: boolean; message: string; state: BridgeState }>(
      'DELETE',
      `/api/devices/${encodeURIComponent(deviceId)}`,
      undefined,
      12000,
    );
    this.applyState(json.state);
    return json;
  }

  async updateSettings(patch: Partial<BridgeState['settings']>): Promise<BridgeState> {
    const json = await this.request<{ state: BridgeState }>('PATCH', '/api/settings', patch);
    this.applyState(json.state);
    return json.state;
  }

  async commandRest(id: string, action: RemoteAction, args?: Record<string, unknown>): Promise<CommandOutcome> {
    try {
      const json = await this.request<{ ok: true; result: CommandResult }>(
        'POST',
        '/api/command',
        { id, action, args },
        9000,
      );
      return { ok: true, result: json.result, transport: 'rest' };
    } catch (error) {
      if (error instanceof ApiError) return { ok: false, error: error.extra, transport: 'rest' };
      return {
        ok: false,
        error: { code: 'COMMAND_FAILED', message: error instanceof Error ? error.message : 'Command failed.' },
        transport: 'rest',
      };
    }
  }

  /** Send a command over the persistent WebSocket (Smooth Mode) or REST. */
  sendCommand(
    id: string,
    action: RemoteAction,
    args?: Record<string, unknown>,
    prefer: 'ws' | 'rest' = 'rest',
  ): Promise<CommandOutcome> {
    if (prefer === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const ws = this.ws;
      const reqId = `r${++this.reqSeq}-${Date.now().toString(36)}`;
      return new Promise<CommandOutcome>((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(reqId);
          resolve({
            ok: false,
            error: { code: 'COMMAND_TIMEOUT', message: 'The command timed out before the connector answered.' },
            transport: 'ws',
          });
        }, 9000);
        this.pending.set(reqId, { resolve, timer });
        try {
          ws.send(JSON.stringify({ type: 'command', reqId, id, action, args }));
        } catch {
          clearTimeout(timer);
          this.pending.delete(reqId);
          resolve({
            ok: false,
            error: { code: 'WS_SEND_FAILED', message: 'Could not send the command over the realtime connection.' },
            transport: 'ws',
          });
        }
      });
    }
    return this.commandRest(id, action, args);
  }
}

export const bridgeClient = new BridgeClient();

export function newCommandId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
