import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { Bonjour } from 'bonjour-service';
import { createBridgeServer } from '../server/app.js';
import { VirtualTv } from '../tools/virtual-tv.mjs';

const SERVICE_TYPE = 'remotetvtest';
const activeCleanups = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeout = 8000, interval = 50, label = 'condition' } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function tempDir(prefix = 'ratv-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startBridge({ dataDir = tempDir(), serviceType = SERVICE_TYPE, scanWindowMs = 650, authRequired = false, masterKey = null } = {}) {
  const bridge = createBridgeServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    authRequired,
    serviceType,
    scanWindowMs,
    masterKey,
    log: () => {},
  });
  await bridge.start();
  const base = `http://127.0.0.1:${bridge.port}`;
  const api = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { status: response.status, json, headers: response.headers };
  };
  const getState = async () => {
    const res = await api('GET', '/api/state');
    assert.equal(res.status, 200);
    return res.json.state;
  };
  const cleanup = async () => {
    await bridge.stop();
  };
  activeCleanups.push(cleanup);
  return { bridge, base, api, getState, dataDir, cleanup };
}

async function startTv(options = {}) {
  const tv = new VirtualTv({
    name: 'Android TV - Living Room',
    serviceType: SERVICE_TYPE,
    silent: true,
    ...options,
  });
  await tv.start();
  activeCleanups.push(() => tv.close());
  const adminBase = `http://127.0.0.1:${tv.adminPort}`;
  const adminState = async () => {
    const response = await fetch(`${adminBase}/state`);
    return response.json();
  };
  return { tv, adminState };
}

test.afterEach(async () => {
  while (activeCleanups.length) {
    const cleanup = activeCleanups.pop();
    try {
      await cleanup();
    } catch {
      // keep cleanup best-effort
    }
  }
});

async function pairNewTv(env, { nickname = 'Living Room TV', codeFromTv = true } = {}) {
  const { api, getState } = env;
  await waitFor(async () => (await getState()).discovered.length > 0, { label: 'TV discovery' });
  const state = await getState();
  const discovered = state.discovered[0];
  assert.equal(discovered.verifiedAt > 0, true);
  const begin = await api('POST', `/api/devices/${discovered.id}/pair/begin`);
  assert.equal(begin.status, 200, JSON.stringify(begin.json));
  assert.ok(begin.json.pairing.expiresAt > Date.now());
  const pairingState = await getState();
  assert.equal(pairingState.connection.status, 'pairing');
  let code = null;
  if (codeFromTv) {
    await waitFor(async () => {
      const admin = await env.adminState();
      if (admin.pairing && admin.pairing.code) {
        code = admin.pairing.code;
        return true;
      }
      return false;
    }, { label: 'pairing code on TV' });
    assert.match(code, /^\d{6}$/);
  }
  return { discovered, begin: begin.json, code };
}

test('full local flow: discovery, pairing, secured persistence, remote commands, dedupe and WS', async () => {
  const { tv, adminState } = await startTv();
  const env = await startBridge();
  env.adminState = adminState;
  const { api, getState, dataDir } = env;

  // 1. Discovery verifies the mDNS record over pinned TLS.
  await waitFor(async () => (await getState()).discovered.length === 1, { label: 'TV discovery' });
  let state = await getState();
  assert.equal(state.discovered[0].id, tv.deviceId);
  assert.equal(state.discovered[0].name, 'Android TV - Living Room');
  assert.equal(state.discovered[0].saved, false);
  assert.equal(state.connection.status, 'device_found');
  assert.equal(state.discovered[0].capabilities.dpad, true);
  await waitFor(async () => (await getState()).scan.scanning === false, { label: 'scan finish' });

  // 2. Pairing starts on the TV and the code is shown there, never sent to the bridge.
  const { discovered, code } = await pairNewTv(env);
  assert.equal(code.length, 6);
  const pairingState = await getState();
  assert.equal(pairingState.connection.status, 'pairing');
  assert.equal(typeof pairingState.connection.pairing.expiresAt, 'number');
  assert.equal(JSON.stringify(pairingState).includes(code), false, 'pairing code must never be sent over the network to the bridge');

  // 3. Wrong code gives a useful error and decrements attempts.
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
  const bad = await api('POST', `/api/devices/${discovered.id}/pair/verify`, { code: wrong });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, 'INVALID_CODE');
  assert.equal(bad.json.error.attemptsRemaining, 4);
  assert.match(bad.json.error.message, /doesn't match/i);
  assert.equal((await getState()).saved.length, 0);

  // Short code is rejected locally without consuming a TV attempt.
  const short = await api('POST', `/api/devices/${discovered.id}/pair/verify`, { code: '12' });
  assert.equal(short.status, 400);
  assert.equal(short.json.error.code, 'INVALID_CODE');

  // 4. Correct code approves pairing; nickname setup comes next.
  const verified = await api('POST', `/api/devices/${discovered.id}/pair/verify`, { code });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  assert.equal(verified.json.verified, true);
  assert.equal(verified.json.suggestedName, 'Android TV - Living Room');
  state = verified.json.state;
  assert.equal(state.saved.length, 0, 'device is not saved until the nickname step is completed');
  assert.equal(state.connection.status, 'pairing');

  // 5. Save nickname and device.
  const completed = await api('POST', `/api/devices/${discovered.id}/pair/complete`, { nickname: 'Living Room TV' });
  assert.equal(completed.status, 200, JSON.stringify(completed.json));
  state = completed.json.state;
  assert.equal(state.connection.status, 'connected');
  assert.equal(state.saved.length, 1);
  assert.equal(state.saved[0].nickname, 'Living Room TV');
  assert.equal(state.saved[0].status, 'connected');
  assert.equal(state.activeDevice.nickname, 'Living Room TV');
  assert.equal(state.discovered.length, 0, 'saved TVs move from Available to My Devices');
  assert.equal((await getState()).connection.status, 'connected');

  // 6. Token is encrypted at rest; raw token never lands on disk.
  const admin = await adminState();
  assert.equal(admin.pairedClients.length, 1);
  assert.equal(admin.connectedClients, 1);
  const stored = fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8');
  assert.equal(stored.includes('tokenEnc'), true);
  const parsed = JSON.parse(stored);
  assert.equal(parsed.devices[0].token, undefined);
  assert.equal(parsed.devices[0].nickname, 'Living Room TV');
  // We do not know the raw token here, but it must not equal the ciphertext.
  assert.notEqual(parsed.devices[0].tokenEnc, '');

  // 7. Smooth Mode pings produce a measured latency.
  await waitFor(async () => {
    const s = await getState();
    return typeof s.latency.ms === 'number' && s.latency.ms >= 0;
  }, { label: 'latency probe' });
  state = await getState();
  assert.ok(['excellent', 'good', 'fair', 'poor'].includes(state.latency.quality));
  assert.ok(state.latency.history.length >= 1);
  assert.equal(state.activeTv.status, 'connected');

  // 8. Every remote action reaches the companion and returns a measured ack.
  const send = async (action, args, id = randomUUID()) => {
    const response = await api('POST', '/api/command', { id, action, args });
    assert.equal(response.status, 200, `${action}: ${JSON.stringify(response.json)}`);
    assert.equal(response.json.result.ok, true);
    assert.equal(typeof response.json.result.rttMs, 'number');
    assert.equal(typeof response.json.result.execMs, 'number');
    return response.json.result;
  };

  const sequence = [
    ['DOWN'], ['RIGHT'], ['OK'], ['VOLUME_UP'], ['MUTE'], ['PLAY_PAUSE'], ['PREVIOUS'],
    ['REWIND'], ['FAST_FORWARD'], ['TEXT_INPUT', { text: 'hello tv' }], ['ENTER'], ['VOICE'],
    ['POWER'], ['HOME'], ['RECENTS'], ['MENU'], ['BACK'], ['UP'], ['LEFT'], ['VOLUME_DOWN'],
  ];
  for (const [action, args] of sequence) await send(action, args);

  const after = await adminState();
  const tvState = after.state;
  assert.deepEqual(tvState.focus, { row: 0, col: 0 }); // HOME reset to 0,0, then UP/LEFT clamped
  assert.equal(tvState.clicks, 1);
  assert.equal(tvState.muted, false);
  assert.equal(tvState.volume, 8); // 8 +1 -1
  assert.equal(tvState.media, 'fast_forwarding');
  assert.equal(tvState.text, 'hello tv');
  assert.equal(tvState.enterCount, 1);
  assert.equal(tvState.voiceRequests, 1);
  assert.equal(tvState.power, 'standby');
  assert.equal(tvState.screen, 'home'); // RECENTS -> MENU -> BACK -> home
  assert.equal(after.actionLog.length, sequence.length);

  // 9. Duplicate command ids are executed once.
  const duplicateId = randomUUID();
  const first = await send('OK', undefined, duplicateId);
  const second = await send('OK', undefined, duplicateId);
  assert.deepEqual(first, second);
  assert.equal((await adminState()).state.clicks, 2);
  assert.equal((await adminState()).actionLog.length, sequence.length + 1);

  // Unsupported/unknown actions are rejected without reaching the TV.
  const unknown = await api('POST', '/api/command', { id: randomUUID(), action: 'SELF_DESTRUCT' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'UNKNOWN_ACTION');
  const emptyText = await api('POST', '/api/command', { id: randomUUID(), action: 'TEXT_INPUT', args: { text: '' } });
  assert.equal(emptyText.status, 422);
  assert.equal(emptyText.json.error.code, 'EMPTY_TEXT');

  // 10. Persistent browser WebSocket: state push, ping, Smooth Mode command.
  const ws = new WebSocket(`ws://127.0.0.1:${env.bridge.port}/ws`);
  activeCleanups.push(async () => ws.close());
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
  await waitFor(() => messages.some((m) => m.type === 'state'), { label: 'WS initial state' });
  ws.send(JSON.stringify({ type: 'ping', t: 123 }));
  await waitFor(() => messages.some((m) => m.type === 'pong' && m.t === 123), { label: 'WS pong' });

  const reqId = randomUUID();
  const cmdId = randomUUID();
  ws.send(JSON.stringify({ type: 'command', reqId, id: cmdId, action: 'DOWN' }));
  await waitFor(() => messages.some((m) => m.type === 'command.result' && m.reqId === reqId), { label: 'WS command result' });
  const resultMsg = messages.find((m) => m.type === 'command.result' && m.reqId === reqId);
  assert.equal(resultMsg.ok, true);
  assert.equal(resultMsg.result.ok, true);
  assert.equal((await adminState()).state.focus.row, 1);

  // 11. Smooth Mode off: TV socket is released while idle and re-opened on demand.
  const off = await api('PATCH', '/api/settings', { smoothMode: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.state.settings.smoothMode, false);
  await waitFor(async () => (await adminState()).connectedClients === 0, { timeout: 6000, label: 'idle transport close' });
  state = await getState();
  assert.equal(state.connection.status, 'connected', 'logical remote session stays connected');
  await waitFor(async () => (await getState()).latency.ms !== null, { label: 'latency after mode switch' });
  await waitFor(async () => (await adminState()).connectedClients === 0, { timeout: 6000, label: 'idle transport close again' });
  const viaRest = await send('UP');
  assert.ok(viaRest.rttMs >= 0);
  await waitFor(async () => (await adminState()).connectedClients === 0, { timeout: 6000, label: 'post-command idle close' });

  // Smooth Mode on: persistent socket returns and probes latency.
  const on = await api('PATCH', '/api/settings', { smoothMode: true });
  assert.equal(on.status, 200);
  await waitFor(async () => (await adminState()).connectedClients === 1, { timeout: 5000, label: 'persistent socket restored' });
  await waitFor(async () => {
    const s = await getState();
    return s.latency.ms !== null && s.activeTv.status === 'connected';
  }, { label: 'latency after smooth re-enable' });

  // 12. Disconnect keeps the saved device and reconnects with the stored token.
  const disconnected = await api('POST', '/api/disconnect');
  assert.equal(disconnected.status, 200);
  state = disconnected.json.state;
  assert.equal(state.connection.status, 'disconnected');
  assert.equal(state.saved[0].status, 'disconnected');
  await waitFor(async () => (await adminState()).connectedClients === 0, { label: 'TV socket closed on disconnect' });
  const reconnected = await api('POST', `/api/devices/${tv.deviceId}/connect`);
  assert.equal(reconnected.status, 200, JSON.stringify(reconnected.json));
  assert.equal(reconnected.json.state.connection.status, 'connected');
  await waitFor(async () => (await adminState()).connectedClients === 1, { label: 'reconnected' });

  // 13. Rename.
  const renamed = await api('PATCH', `/api/devices/${tv.deviceId}`, { nickname: '  Lounge   TV  ' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.state.saved[0].nickname, 'Lounge TV');
  const badRename = await api('PATCH', `/api/devices/${tv.deviceId}`, { nickname: '   ' });
  assert.equal(badRename.status, 400);
  assert.equal(badRename.json.error.code, 'NICKNAME_REQUIRED');
});

test('bridge restart: saved device reconnects with its encrypted token', async () => {
  const { tv, adminState } = await startTv();
  const dataDir = tempDir();
  const env1 = await startBridge({ dataDir });
  env1.adminState = adminState;
  const { discovered, code } = await pairNewTv(env1);
  const verified = await env1.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  const done = await env1.api('POST', `/api/devices/${discovered.id}/pair/complete`, { nickname: 'Bedroom TV' });
  assert.equal(done.status, 200);
  await waitFor(async () => (await adminState()).connectedClients === 1, { label: 'initial connection' });
  const tokenBefore = (await adminState()).pairedClients[0].clientId;
  await env1.cleanup();
  activeCleanups.splice(activeCleanups.indexOf(env1.cleanup), 1);
  assert.ok(tokenBefore);

  const env2 = await startBridge({ dataDir });
  // Saved device is loaded from disk before discovery finishes.
  let state = await env2.getState();
  assert.equal(state.saved.length, 1);
  assert.equal(state.saved[0].nickname, 'Bedroom TV');
  assert.equal(state.saved[0].status, 'disconnected');
  assert.equal(state.connection.activeDeviceId, null);

  const reconnect = await env2.api('POST', `/api/devices/${tv.deviceId}/connect`);
  assert.equal(reconnect.status, 200, JSON.stringify(reconnect.json));
  state = reconnect.json.state;
  assert.equal(state.connection.status, 'connected');
  assert.equal(state.saved[0].status, 'connected');
  await waitFor(async () => (await adminState()).connectedClients === 1, { label: 'reconnected after bridge restart' });
  const cmd = await env2.api('POST', '/api/command', { id: randomUUID(), action: 'OK' });
  assert.equal(cmd.status, 200);
  assert.equal((await adminState()).state.clicks, 1);
});

test('pairing code expiry and request-new-code flow', async () => {
  const { tv, adminState } = await startTv({ ttlSeconds: 2 });
  const env = await startBridge({ scanWindowMs: 550 });
  env.adminState = adminState;
  const { discovered, code } = await pairNewTv(env);
  await sleep(2300);
  const expired = await env.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code });
  assert.equal(expired.status, 410);
  assert.equal(expired.json.error.code, 'PAIRING_EXPIRED');
  assert.match(expired.json.error.message, /expired/i);
  assert.equal((await adminState()).pairing, null);

  // Request a new code on the same TV right away.
  const again = await env.api('POST', `/api/devices/${discovered.id}/pair/begin`);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  const newCode = await waitFor(async () => (await adminState()).pairing?.code, { label: 'new code' });
  assert.notEqual(newCode, code);
  const verify = await env.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code: newCode });
  assert.equal(verify.status, 200);
  const done = await env.api('POST', `/api/devices/${discovered.id}/pair/complete`, { nickname: 'Kitchen TV' });
  assert.equal(done.status, 200);
  assert.equal(done.json.state.saved[0].nickname, 'Kitchen TV');
  assert.equal(done.json.state.connection.status, 'connected');
  assert.ok(tv);
});

test('five wrong codes lock the pairing request; cancel clears the TV screen', async () => {
  const { adminState } = await startTv();
  const env = await startBridge({ scanWindowMs: 500 });
  env.adminState = adminState;
  const { discovered, code } = await pairNewTv(env);
  const wrongFor = (i) => String((Number(code) + i) % 1000000).padStart(6, '0');
  for (let i = 1; i <= 4; i += 1) {
    const res = await env.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code: wrongFor(i) });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'INVALID_CODE');
    assert.equal(res.json.error.attemptsRemaining, 5 - i);
  }
  const locked = await env.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code: wrongFor(5) });
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error.code, 'PAIRING_LOCKED');
  let state = await env.getState();
  assert.equal(state.connection.pairing, null);
  assert.equal((await adminState()).pairing, null);

  // A new request during the short cooldown is rejected, then works afterwards.
  const cooldown = await env.api('POST', `/api/devices/${discovered.id}/pair/begin`);
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.json.error.code, 'PAIRING_COOLDOWN');
  await sleep(5200);
  // The discovery scan window may have elapsed; rescan so the device is definitely present.
  await env.api('POST', '/api/scan');
  await waitFor(async () => (await env.getState()).discovered.length > 0, { label: 'rediscovery' });
  const begin = await env.api('POST', `/api/devices/${discovered.id}/pair/begin`);
  assert.equal(begin.status, 200, JSON.stringify(begin.json));
  const cancel = await env.api('POST', `/api/devices/${discovered.id}/pair/cancel`);
  assert.equal(cancel.status, 200);
  state = cancel.json.state;
  assert.equal(state.connection.activeDeviceId, null);
  assert.equal((await adminState()).pairing, null);
});

test('forget device revokes the token on the TV; remember-off keeps pairings in memory only', async () => {
  const { tv, adminState } = await startTv();
  const dataDir = tempDir();
  const env = await startBridge({ dataDir, scanWindowMs: 500 });
  env.adminState = adminState;
  const { discovered, code } = await pairNewTv(env);
  const verified = await env.api('POST', `/api/devices/${discovered.id}/pair/verify`, { code });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  let done = await env.api('POST', `/api/devices/${discovered.id}/pair/complete`, { nickname: 'Living Room TV' });
  assert.equal(done.status, 200);
  assert.equal((await adminState()).pairedClients.length, 1);

  // Forget while connected -> TV token revoked and saved record removed.
  const forgotten = await env.api('DELETE', `/api/devices/${tv.deviceId}`);
  assert.equal(forgotten.status, 200, JSON.stringify(forgotten.json));
  assert.equal(forgotten.json.removed, true);
  assert.equal(forgotten.json.revoked, true);
  assert.equal(forgotten.json.state.saved.length, 0);
  assert.equal(forgotten.json.state.connection.activeDeviceId, null);
  await waitFor(async () => (await adminState()).pairedClients.length === 0, { label: 'TV client revoked' });
  assert.equal(fs.existsSync(path.join(dataDir, 'devices.json')), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8')).devices, []);

  // Re-pair, then turn "Remember paired devices" off.
  await waitFor(async () => (await env.getState()).discovered.length > 0, { label: 'rediscovery after forget' });
  const second = await env.api('POST', `/api/devices/${tv.deviceId}/pair/begin`);
  assert.equal(second.status, 200, JSON.stringify(second.json));
  const code2 = await waitFor(async () => (await adminState()).pairing?.code, { label: 'second code' });
  const verify2 = await env.api('POST', `/api/devices/${tv.deviceId}/pair/verify`, { code: code2 });
  assert.equal(verify2.status, 200);
  done = await env.api('POST', `/api/devices/${tv.deviceId}/pair/complete`, { nickname: 'Session TV' });
  assert.equal(done.status, 200);
  assert.equal(done.json.state.saved.length, 1);

  const settingsOff = await env.api('PATCH', '/api/settings', { rememberPairedDevices: false });
  assert.equal(settingsOff.status, 200);
  assert.equal(settingsOff.json.state.settings.rememberPairedDevices, false);
  assert.equal(settingsOff.json.state.saved[0].ephemeral, true);
  assert.equal(fs.existsSync(path.join(dataDir, 'devices.json')), false, 'devices file is erased when remember is disabled');
  // Live session keeps working and saved entry remains in memory.
  const cmd = await env.api('POST', '/api/command', { id: randomUUID(), action: 'OK' });
  assert.equal(cmd.status, 200);
  assert.equal((await env.getState()).saved.length, 1);

  // Restarting the bridge loses the ephemeral device.
  await env.cleanup();
  activeCleanups.splice(activeCleanups.indexOf(env.cleanup), 1);
  const env2 = await startBridge({ dataDir, scanWindowMs: 500 });
  assert.equal((await env2.getState()).saved.length, 0);
  assert.equal((await env2.getState()).settings.rememberPairedDevices, false);

  // Turning remember back on persists subsequent pairings.
  await waitFor(async () => (await env2.getState()).discovered.length > 0, { label: 'rediscovery after restart' });
  await env2.api('PATCH', '/api/settings', { rememberPairedDevices: true });
  const begin3 = await env2.api('POST', `/api/devices/${tv.deviceId}/pair/begin`);
  // The TV still has the orphaned client from before; a fresh pairing replaces it.
  assert.equal(begin3.status, 200, JSON.stringify(begin3.json));
  const code3 = await waitFor(async () => (await adminState()).pairing?.code, { label: 'third code' });
  assert.equal((await env2.api('POST', `/api/devices/${tv.deviceId}/pair/verify`, { code: code3 })).status, 200);
  done = await env2.api('POST', `/api/devices/${tv.deviceId}/pair/complete`, { nickname: 'Saved Again' });
  assert.equal(done.status, 200);
  assert.equal(fs.existsSync(path.join(dataDir, 'devices.json')), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8')).devices.length, 1);
});

test('spoofed or unverifiable mDNS services are never shown as available devices', async () => {
  // A plain TCP listener pretending to be a TV, advertised with a made-up fingerprint.
  const fake = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => fake.listen(0, '0.0.0.0', resolve));
  const fakePort = fake.address().port;
  activeCleanups.push(async () => new Promise((resolve) => fake.close(resolve)));
  const bonjour = new Bonjour({}, () => {});
  const fakeId = randomUUID();
  bonjour.publish({
    name: 'Totally Real TV',
    type: SERVICE_TYPE,
    port: fakePort,
    disableIPv6: true,
    txt: { v: '1', proto: '1', id: fakeId, fp: 'a'.repeat(64) },
  });
  activeCleanups.push(async () => {
    await new Promise((resolve) => bonjour.unpublishAll(resolve));
    bonjour.destroy();
  });

  // Also publish one with no fingerprint at all.
  const fake2 = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => fake2.listen(0, '0.0.0.0', resolve));
  const fakePort2 = fake2.address().port;
  activeCleanups.push(async () => new Promise((resolve) => fake2.close(resolve)));
  const bonjour2 = new Bonjour({}, () => {});
  bonjour2.publish({
    name: 'Mystery Box',
    type: SERVICE_TYPE,
    port: fakePort2,
    disableIPv6: true,
    txt: { v: '1', proto: '1', id: randomUUID() },
  });
  activeCleanups.push(async () => {
    await new Promise((resolve) => bonjour2.unpublishAll(resolve));
    bonjour2.destroy();
  });

  await sleep(250);
  const env = await startBridge({ scanWindowMs: 900 });
  await waitFor(async () => (await env.getState()).scan.scanning === false, { timeout: 5000, label: 'scan finish' });
  const state = await env.getState();
  assert.equal(state.discovered.length, 0);
  assert.ok(state.scan.rejected >= 2, `expected rejected >= 2, got ${state.scan.rejected}`);
  assert.equal(state.connection.status, 'disconnected');
  const connect = await env.api('POST', `/api/devices/${fakeId}/pair/begin`);
  assert.equal(connect.status, 404);
});

test('LAN mode requires the bridge access code for REST and WebSocket, and blocks cross-origin writes', async () => {
  const env = await startBridge({ authRequired: true, scanWindowMs: 500 });
  assert.match(env.bridge.accessCode, /^[A-Z2-9]{8}$/);
  const code = env.bridge.accessCode;

  const noAuth = await env.api('GET', '/api/state');
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.json.error.code, 'BRIDGE_AUTH_REQUIRED');
  const wrong = await env.api('GET', '/api/state', undefined, { Authorization: 'Bearer WRONG123' });
  assert.equal(wrong.status, 401);
  const good = await env.api('GET', '/api/state', undefined, { Authorization: `Bearer ${code}` });
  assert.equal(good.status, 200);
  assert.equal(good.json.state.settings.smoothMode, true);

  // State-changing request from a foreign browser origin is rejected even with the code.
  const csrf = await env.api('POST', '/api/scan', {}, { Authorization: `Bearer ${code}`, Origin: 'http://evil.example' });
  assert.equal(csrf.status, 403);
  assert.equal(csrf.json.error.code, 'FORBIDDEN_ORIGIN');
  const sameOrigin = await env.api('PATCH', '/api/settings', { autoReconnect: false }, {
    Authorization: `Bearer ${code}`,
    Origin: `http://127.0.0.1:${env.bridge.port}`,
  });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.json.state.settings.autoReconnect, false);

  // WebSocket upgrade requires a valid token.
  const rejected = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${env.bridge.port}/ws`);
    ws.once('open', () => resolve('open'));
    ws.once('unexpected-response', (req, res) => resolve(res.statusCode));
    ws.once('error', () => resolve('error'));
  });
  assert.equal(rejected, 401);
  const accepted = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${env.bridge.port}/ws?token=${code}`);
    ws.once('open', () => {
      ws.close();
      resolve('open');
    });
    ws.once('error', reject);
  });
  assert.equal(accepted, 'open');

  // Health endpoint stays public for setup checks.
  const health = await env.api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
});
