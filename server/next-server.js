#!/usr/bin/env node
/**
 * Combined REMOTE ANDROID TV server: Next.js web app + local control bridge on
 * one origin. Used for local development, `npm start` and `npm run connector`.
 *
 * On Vercel only the Next.js app is deployed (`next build`); it then talks to a
 * connector running on the user's network via the URL + access code entered in
 * Settings → Connector.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { createBridgeServer } from './app.js';
import { APP_NAME, APP_VERSION, MDNS_SERVICE_TYPE } from './version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const options = {
    dev: false,
    lan: false,
    auth: false,
    https: false,
    connector: false,
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || null,
    dataDir: process.env.BRIDGE_DATA_DIR || path.join(PROJECT_ROOT, 'data'),
    allowedOrigins: (process.env.BRIDGE_ALLOWED_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dev') options.dev = true;
    else if (arg === '--lan') options.lan = true;
    else if (arg === '--auth') options.auth = true;
    else if (arg === '--https') options.https = true;
    else if (arg === '--connector') options.connector = true;
    else if (arg === '--port') options.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) options.port = Number(arg.slice(7));
    else if (arg === '--host') options.host = argv[++i];
    else if (arg.startsWith('--host=')) options.host = arg.slice(7);
    else if (arg === '--data-dir') options.dataDir = path.resolve(argv[++i]);
    else if (arg === '--allow-origin') options.allowedOrigins.push(argv[++i]);
    else if (arg.startsWith('--allow-origin=')) options.allowedOrigins.push(arg.slice(15));
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function isLoopback(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function lanAddresses() {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

function printHelp() {
  console.log(`
${APP_NAME} v${APP_VERSION}

Usage: node server/next-server.js [options]     (production build)
       node server/next-server.js --dev         (development)

  --dev                 Run Next.js in development mode with hot reload.
  --lan                 Listen on all interfaces so phones on Wi-Fi can connect.
  --https               Serve everything over HTTPS/WSS with a self-signed cert.
  --auth                Require the connector access code even on localhost.
  --connector           Shortcut for --lan --https --auth with setup guidance.
  --port <number>       Port (default 3000, or PORT env).
  --host <address>      Bind address (default 127.0.0.1, or 0.0.0.0 with --lan).
  --data-dir <path>     Where paired-device data and keys are stored.
  --allow-origin <url>  Allow a web origin (e.g. your Vercel URL) to call this
                        connector. Repeatable. Also BRIDGE_ALLOWED_ORIGINS.

Modes
  npm run dev        Local UI + bridge on http://localhost:3000 (no access code).
  npm start          Production UI + bridge on http://localhost:3000.
  npm run connector  HTTPS UI + connector for phones on Wi-Fi (access code on).

The connector discovers Android TV companions advertising _${MDNS_SERVICE_TYPE}._tcp
and verifies each one over certificate-pinned TLS before showing it.
`);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}
if (options.connector) {
  options.lan = true;
  options.https = true;
  options.auth = true;
}

const hostname = options.host || (options.lan ? '0.0.0.0' : '127.0.0.1');
const port = Number.isFinite(options.port) ? options.port : 3000;
const authRequired = options.auth || options.lan || !isLoopback(hostname) || process.env.BRIDGE_AUTH === '1';
const log = (message) => {
  const time = new Date().toTimeString().slice(0, 8);
  console.log(`[${time}] ${message}`);
};

const nextApp = next({ dev: options.dev, hostname, port });
await nextApp.prepare();
const handleNext = nextApp.getRequestHandler();
const handleNextUpgrade = typeof nextApp.getUpgradeHandler === 'function' ? nextApp.getUpgradeHandler() : null;

const instance = createBridgeServer({
  host: hostname,
  port,
  dataDir: options.dataDir,
  lanMode: options.lan,
  authRequired,
  tls: options.https ? true : null,
  allowedOrigins: options.allowedOrigins,
  fallbackHandler: (req, res) => handleNext(req, res),
  otherUpgradeHandler: (req, socket, head) => {
    if (handleNextUpgrade) handleNextUpgrade(req, socket, head);
    else socket.destroy();
  },
  log,
});

try {
  await instance.start();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Start with --port <number> to choose another port.`);
  } else {
    console.error(`Could not start ${APP_NAME}: ${error.message}`);
  }
  process.exit(1);
}

const scheme = instance.secure ? 'https' : 'http';
const localUrl = `${scheme}://localhost:${instance.port}`;
const addresses = lanAddresses();

console.log('');
console.log(`  ${APP_NAME}`);
console.log(`  ${options.dev ? 'Development' : 'Production'} web app + local control bridge · v${APP_VERSION}`);
console.log('  ─────────────────────────────────────────────────────────────');
console.log(`  On this device:  ${localUrl}`);
if (!isLoopback(hostname)) {
  for (const address of addresses) console.log(`  On your Wi-Fi:   ${scheme}://${address}:${instance.port}`);
} else if (!options.lan) {
  console.log('  Phone over Wi-Fi: run "npm run connector" (HTTPS + access code) instead.');
}
if (options.https) {
  console.log('');
  console.log('  HTTPS uses a self-signed certificate generated at startup.');
  console.log('  On iPhone, open the connector URL once in Safari and accept the certificate warning.');
}
if (authRequired) {
  console.log('');
  console.log(`  CONNECTOR ACCESS CODE: ${instance.accessCode}`);
  console.log('  Enter it once per browser tab in Settings → Connector (kept in sessionStorage only).');
}
if (instance.allowedOrigins.length > 0) {
  console.log('');
  console.log(`  Allowed web origins: ${instance.allowedOrigins.join(', ')}`);
} else if (options.connector) {
  console.log('');
  console.log('  To let a Vercel-hosted frontend control this connector, add:');
  console.log('    --allow-origin https://your-app.vercel.app');
  console.log('  then enter this connector URL + access code in Settings → Connector on the Vercel site.');
}
console.log('');
console.log(`  TV discovery: mDNS (_${MDNS_SERVICE_TYPE}._tcp) with certificate-pinned TLS verification.`);
console.log('  Press Ctrl+C to stop.');
console.log('');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping…');
  try {
    await instance.stop();
    await nextApp.close();
  } catch {
    // ignore shutdown errors
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
