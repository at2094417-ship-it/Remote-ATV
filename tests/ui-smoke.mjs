#!/usr/bin/env node
/**
 * UI + production-server smoke test.
 *
 * Boots the real production stack (server/next-server.js → Next.js + bridge),
 * fetches every page and checks the rendered HTML and static assets, then
 * boots a second authenticated connector to verify the access code, CORS for
 * an allowed Vercel-style origin, origin blocking and HTTPS startup.
 *
 * Requires `npm run build` first.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'server', 'next-server.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
let passes = 0;
function check(condition, label, detail = '') {
  if (condition) {
    passes += 1;
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startServer(args, env = {}) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  return {
    child,
    getOutput: () => output,
    async waitForOutput(pattern, timeout = 25000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (pattern.test(output)) return output;
        if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}):\n${output}`);
        await sleep(120);
      }
      throw new Error(`Timed out waiting for ${pattern}:\n${output}`);
    },
    async stop() {
      if (child.exitCode !== null) return;
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        sleep(4000).then(() => child.kill('SIGKILL')),
      ]);
    },
  };
}

function httpsGet(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      { method, headers, rejectUnauthorized: false, timeout: 8000 },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, '.next', 'BUILD_ID'))) {
    console.error('No production build found. Run "npm run build" first.');
    process.exit(1);
  }

  // ---------------------------------------------------------------- 1. open local mode
  console.log('\nLocal production stack (Next.js + bridge, no access code)');
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratv-ui-smoke-'));
  const server = startServer(['--port', String(port), '--data-dir', dataDir]);
  try {
    await server.waitForOutput(/On this device:\s+http:\/\/localhost:\d+/);
    const base = `http://127.0.0.1:${port}`;

    const health = await (await fetch(`${base}/api/health`)).json();
    check(health.ok === true && health.api === 'remote-android-tv-bridge', '/api/health identifies the bridge');
    check(health.authRequired === false && health.tls === false, 'local mode: no auth, no TLS');

    const home = await fetch(`${base}/`);
    const homeHtml = await home.text();
    check(home.status === 200, 'GET / returns 200');
    check(homeHtml.includes('Control your TV'), 'dashboard hero text rendered');
    check(homeHtml.includes('REMOTE ANDROID TV'), 'brand name rendered');
    check(homeHtml.includes('No devices connected yet.'), 'empty-state heading rendered');
    check(homeHtml.includes('Connect your Android TV to get started.'), 'empty-state copy rendered');
    check(homeHtml.includes('[ CONNECT YOUR TV ]') || homeHtml.includes('CONNECT YOUR TV'), 'empty-state CTA rendered');
    check(homeHtml.includes('manifest.webmanifest'), 'manifest linked in document head');
    check(homeHtml.includes('apple-touch-icon'), 'Apple touch icon linked');
    check(homeHtml.includes('viewport-fit=cover'), 'iPhone safe-area viewport configured');
    check(!/firebasejs|firebaseio|firebase\/app|initializeApp/i.test(homeHtml), 'no Firebase SDK referenced');

    const routes = [
      ['/connect', ['SEARCHING FOR ANDROID TV...', 'see your TV?', 'npm run connector'], 'discovery'],
      ['/remote', ['Remote'], 'remote'],
      ['/devices', ['My Devices', 'Checking paired devices with your connector'], 'devices'],
      ['/settings', ['Settings', 'Connector', 'Smooth Mode', 'Vibration feedback', 'Button sound', 'Keep screen awake', 'Add to Home Screen', 'Theme'], 'settings'],
      ['/privacy', ['Privacy policy', 'No cloud account, no cloud database', 'Pairing codes and tokens'], 'privacy'],
      ['/pair/smoke-device', ['Pair TV'], 'pairing'],
    ];
    for (const [route, needles, label] of routes) {
      const res = await fetch(`${base}${route}`);
      const html = await res.text();
      check(res.status === 200, `GET ${route} returns 200`, `status ${res.status}`);
      for (const needle of needles) {
        check(html.includes(needle), `${label} page contains “${needle}”`);
      }
    }

    const manifest = await fetch(`${base}/manifest.webmanifest`);
    const manifestJson = await manifest.json();
    check(manifest.status === 200 && manifestJson.display === 'standalone', 'PWA manifest served with standalone display');
    check(Array.isArray(manifestJson.icons) && manifestJson.icons.length >= 3, 'manifest lists 192/512/maskable icons');

    const icon = await fetch(`${base}/icons/icon-192.png`);
    const iconBytes = Buffer.from(await icon.arrayBuffer());
    check(icon.status === 200 && iconBytes.subarray(1, 4).toString('ascii') === 'PNG', 'icon-192.png served as PNG');
    const touchIcon = await fetch(`${base}/icons/apple-touch-icon.png`);
    check(touchIcon.status === 200, 'apple-touch-icon.png served');

    // State is public in local mode and honest about no devices.
    const stateRes = await fetch(`${base}/api/state`);
    const stateJson = await stateRes.json();
    check(stateRes.status === 200 && stateJson.state.saved.length === 0, 'initial state has no fictional saved devices');
    check(
      stateJson.state.discovered.every((d) => typeof d.verifiedAt === 'number'),
      'discovered list only contains verified entries',
    );
    check(stateJson.state.settings.smoothMode === true, 'Smooth Mode defaults on (bridge setting)');

    // Unknown action rejected before any TV connection.
    const badAction = await fetch(`${base}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: 'smoke-1', action: 'SELF_DESTRUCT' }),
    });
    const badJson = await badAction.json();
    check(badAction.status === 400 && badJson.error?.code === 'UNKNOWN_ACTION', 'unknown action → 400 UNKNOWN_ACTION');

    const emptyText = await fetch(`${base}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: 'smoke-2', action: 'TEXT_INPUT', args: { text: '   ' } }),
    });
    const emptyJson = await emptyText.json();
    check(emptyText.status === 422 && emptyJson.error?.code === 'EMPTY_TEXT', 'empty text → 422 EMPTY_TEXT');

    const crossOrigin = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    check(crossOrigin.status === 403, 'cross-origin POST blocked in local mode');
    const preflightEvil = await fetch(`${base}/api/state`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
    });
    check(preflightEvil.status === 403, 'preflight from unlisted origin → 403');
  } finally {
    await server.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // ---------------------------------------------------------- 2. connector mode (HTTPS + auth + CORS)
  console.log('\nConnector mode (HTTPS, access code, allowed Vercel-style origin)');
  const cPort = await freePort();
  const cDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratv-ui-connector-'));
  const allowedOrigin = 'https://remote-tv-example.vercel.app';
  const connector = startServer([
    '--port',
    String(cPort),
    '--data-dir',
    cDataDir,
    '--connector',
    '--allow-origin',
    allowedOrigin,
  ]);
  try {
    const out = await connector.waitForOutput(/CONNECTOR ACCESS CODE:\s+([A-Z0-9]{8})/);
    const code = out.match(/CONNECTOR ACCESS CODE:\s+([A-Z0-9]{8})/)[1];
    check(/^[A-Z0-9]{8}$/.test(code), 'connector prints an 8-character access code');
    check(out.includes(allowedOrigin), 'connector banner lists the allowed web origin');
    check(out.includes('https://') && /Self-signed|self-signed/.test(out) || out.includes('self-signed certificate'), 'connector announces HTTPS self-signed certificate');

    const base = `https://127.0.0.1:${cPort}`;

    const healthRes = await httpsGet(`${base}/api/health`);
    const health = JSON.parse(healthRes.body);
    check(health.ok === true && health.authRequired === true && health.tls === true, 'HTTPS health reports auth + TLS enabled');

    const ui = await httpsGet(`${base}/`);
    check(ui.status === 200 && ui.body.includes('Control your TV'), 'HTTPS serves the Next.js dashboard');

    const noCode = await httpsGet(`${base}/api/state`);
    check(noCode.status === 401 && JSON.parse(noCode.body).error?.code === 'BRIDGE_AUTH_REQUIRED', 'state without code → 401');

    const wrongCode = await httpsGet(`${base}/api/state`, { Authorization: 'Bearer WRONG123' });
    check(wrongCode.status === 401, 'state with wrong code → 401');

    const withCode = await httpsGet(`${base}/api/state`, { Authorization: `Bearer ${code}` });
    check(withCode.status === 200 && JSON.parse(withCode.body).state.saved.length === 0, 'state with real code → 200');

    // Allowed Vercel-style origin: CORS preflight + actual request.
    const preflight = await httpsGet(
      `${base}/api/state`,
      {
        Origin: allowedOrigin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization, content-type',
        'Access-Control-Request-Private-Network': 'true',
      },
      'OPTIONS',
    );
    check(preflight.status === 204, 'preflight from allowed origin → 204');
    check(preflight.headers['access-control-allow-origin'] === allowedOrigin, 'CORS allows the configured origin');
    check(preflight.headers['access-control-allow-private-network'] === 'true', 'Private Network Access preflight supported');
    check(/authorization/i.test(preflight.headers['access-control-allow-headers'] || ''), 'Authorization header allowed in preflight');

    const getCors = await httpsGet(`${base}/api/state`, { Origin: allowedOrigin, Authorization: `Bearer ${code}` });
    check(getCors.status === 200 && getCors.headers['access-control-allow-origin'] === allowedOrigin, 'GET from allowed origin includes ACAO header');

    // Disallowed origin even with the correct code must be rejected for writes.
    const evilWrite = await new Promise((resolve, reject) => {
      const req = https.request(
        `${base}/api/scan`,
        {
          method: 'POST',
          rejectUnauthorized: false,
          headers: {
            Origin: 'https://evil.example',
            Authorization: `Bearer ${code}`,
            'Content-Type': 'application/json',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode }));
        },
      );
      req.on('error', reject);
      req.end('{}');
    });
    check(evilWrite.status === 403, 'write from unlisted origin blocked even with valid code');

    // Connector access code is never embedded in the HTML/JS served to the browser.
    check(!ui.body.includes(code), 'access code is not embedded in the served HTML');

    // Status banner in the UI must show locked state once loaded (static markup contains the connector notice text).
    const settingsPage = await httpsGet(`${base}/settings`);
    check(settingsPage.status === 200 && settingsPage.body.includes('Connector URL'), 'HTTPS settings page renders connector form');
  } finally {
    await connector.stop();
    fs.rmSync(cDataDir, { recursive: true, force: true });
  }

  console.log(`\nUI smoke: ${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
