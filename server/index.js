#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridgeServer } from './app.js';
import { APP_NAME, APP_VERSION, MDNS_SERVICE_TYPE } from './version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const options = {
    lan: false,
    auth: false,
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || null,
    dataDir: process.env.BRIDGE_DATA_DIR || path.join(PROJECT_ROOT, 'data'),
    masterKey: process.env.BRIDGE_MASTER_KEY || null,
    https: process.env.BRIDGE_HTTPS === '1',
    allowedOrigins: (process.env.BRIDGE_ALLOWED_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--lan') options.lan = true;
    else if (arg === '--auth') options.auth = true;
    else if (arg === '--https') options.https = true;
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
${APP_NAME} bridge v${APP_VERSION}

Usage: node server/index.js [options]

  --lan                 Listen on all interfaces for phones on the same Wi-Fi.
                        LAN mode always requires the bridge access code.
  --port <number>       HTTP port (default 3000, or PORT env).
  --host <address>      Bind address (default 127.0.0.1).
  --data-dir <path>     Where paired-device data and keys are stored.
  --auth                Require the bridge access code even on localhost.
  --https               Serve the connector over HTTPS + WSS (self-signed).
  --allow-origin <url>  Allow a web origin (e.g. your Vercel URL) to call this
                        connector. Repeat for several origins.
  --help                Show this help.

The bridge discovers Android TV companions advertising _${MDNS_SERVICE_TYPE}._tcp
on the local network and verifies each one over certificate-pinned TLS.

To serve the bundled Next.js web app together with this bridge, use
"npm start" (UI + API on one port) or "npm run connector" (HTTPS for phones).
`);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}

const host = options.host || (options.lan ? '0.0.0.0' : '127.0.0.1');
const authRequired = options.lan || options.auth || !isLoopback(host) || process.env.BRIDGE_AUTH === '1';

const log = (message) => {
  const time = new Date().toTimeString().slice(0, 8);
  console.log(`[${time}] ${message}`);
};

const instance = createBridgeServer({
  host,
  port: Number.isFinite(options.port) ? options.port : 3000,
  dataDir: options.dataDir,
  lanMode: options.lan,
  authRequired,
  masterKey: options.masterKey,
  tls: options.https ? true : null,
  allowedOrigins: options.allowedOrigins,
  log,
});

try {
  await instance.start();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${options.port} is already in use. Start with --port <number> to choose another port.`);
  } else {
    console.error(`Could not start the bridge: ${error.message}`);
  }
  process.exit(1);
}

const scheme = instance.secure ? 'https' : 'http';
const localUrl = `${scheme}://localhost:${instance.port}`;
const addresses = lanAddresses();

console.log('');
console.log(`  ${APP_NAME}`);
console.log(`  Local control bridge · v${APP_VERSION}`);
console.log('  ─────────────────────────────────────────────');
console.log(`  On this device:  ${localUrl}`);
if (!isLoopback(host)) {
  for (const address of addresses) console.log(`  On your Wi-Fi:   ${scheme}://${address}:${instance.port}`);
} else if (!options.lan) {
  console.log('  Phone over Wi-Fi: stop this and run "npm run lan" (or add --lan).');
}
if (instance.secure) {
  console.log('');
  console.log('  HTTPS uses a self-signed certificate generated on this machine.');
  console.log('  Open the connector URL once on the phone and accept the certificate warning.');
}
if (instance.allowedOrigins.length > 0) {
  console.log('');
  console.log(`  Allowed web origins: ${instance.allowedOrigins.join(', ')}`);
}
if (authRequired) {
  console.log('');
  console.log(`  BRIDGE ACCESS CODE: ${instance.accessCode}`);
  console.log('  Enter this code once in the web app on each phone or browser.');
} else {
  console.log('');
  console.log('  Access is limited to this device (loopback). Use --lan for phones on Wi-Fi.');
}
console.log('');
console.log(`  Discovering Android TV companions via mDNS (_${MDNS_SERVICE_TYPE}._tcp)…`);
console.log('  Press Ctrl+C to stop.');
console.log('');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping bridge…');
  try {
    await instance.stop();
  } catch {
    // ignore
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
