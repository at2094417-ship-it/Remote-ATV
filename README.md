# REMOTE ANDROID TV

Turn your iPhone or Android phone into a real Android TV remote. No cloud account required. No Firebase. No native app. Just a web page and a small connector running on your home network.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/YOUR_USERNAME/YOUR_REPO)

---

## How it works

```
Phone (Safari / Chrome)
        │  HTTPS + WSS
        ▼
  Vercel frontend  ──── Settings → Connector URL ────►  Local connector (your PC/Pi)
                                                               │  TLS + mDNS
                                                               ▼
                                                         Android TV companion
```

1. The **Vercel frontend** is a Next.js 15 web app you open on your phone.
2. The **local connector** runs on a computer on the same Wi-Fi as the TV. It discovers TVs via mDNS, verifies each one over certificate-pinned TLS, and stores encrypted pairing tokens on disk.
3. Your phone talks to the connector over HTTPS/WSS. The connector relays commands to the TV.

Neither the connector nor the TV is exposed to the public internet.

---

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15, React 19, Tailwind CSS |
| Local connector | Node.js 20+, Express 5, `ws`, `bonjour-service` |
| TV discovery | Bonjour/mDNS (`_remotetv._tcp`) |
| Security | AES-256-GCM token encryption, certificate-pinned TLS, 8-char access code |
| Hosting | Vercel (frontend only) |
| Android companion | Sideloaded APK (in `android-tv-companion/`) |

---

## Requirements

- Node.js 20 or later
- A computer on the same Wi-Fi as your Android TV (to run the connector)
- An Android TV with the companion APK installed and its Accessibility service enabled

---

## Installation

```bash
git clone https://github.com/YOUR_USERNAME/YOUR_REPO.git
cd YOUR_REPO
npm install
```

---

## Development

Run the Next.js frontend and the local connector together on one port:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The connector discovers TVs automatically. No access code is required in dev mode on localhost.

---

## Local connector setup (for phones on the same Wi-Fi)

Run the connector with HTTPS and an access code so phones can reach it:

```bash
npm run connector -- --allow-origin https://YOUR_APP.vercel.app
```

This starts the connector on port 3000 with:
- A self-signed TLS certificate (generated once at startup)
- An 8-character access code printed in the terminal
- mDNS discovery of Android TV companions on the network

**On iPhone Safari:** open the connector's `https://` address once and accept the certificate warning before using the Vercel app.

Then in the web app: **Settings → Connector** → enter the connector URL and access code.

---

## Environment variables

Copy `.env.example` to `.env.local` and fill in the values you need:

```bash
cp .env.example .env.local
```

| Variable | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | Vercel | Public URL of your Vercel deployment |
| `PORT` | Connector only | Port to listen on (default 3000) |
| `BRIDGE_DATA_DIR` | Connector only | Where to store encrypted pairing data |
| `BRIDGE_ALLOWED_ORIGINS` | Connector only | Comma-separated allowed web origins |
| `BRIDGE_HTTPS` | Connector only | Set `1` to enable HTTPS |
| `BRIDGE_AUTH` | Connector only | Set `1` to require access code on localhost |
| `BRIDGE_MASTER_KEY` | Connector only | 64-char hex AES key (optional, auto-generated) |

**Never commit real values.** The `.env.example` file contains placeholder names only.

---

## GitHub

### First push

```bash
cd "Remote Android TV"
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

### Subsequent pushes

```bash
git add .
git commit -m "Your message"
git push
```

---

## Vercel deployment

### Option A — Vercel dashboard (easiest)

1. Go to [vercel.com](https://vercel.com) and sign in.
2. Click **Add New → Project**.
3. Import your GitHub repository.
4. Framework preset: **Next.js** (auto-detected).
5. Add environment variable: `NEXT_PUBLIC_SITE_URL` = `https://YOUR_APP.vercel.app`
6. Click **Deploy**.

### Option B — Vercel CLI

```bash
npm i -g vercel
vercel --prod
```

### After deployment

1. Copy the Vercel URL (e.g. `https://remote-android-tv.vercel.app`).
2. On your computer, restart the connector with that origin allowed:
   ```bash
   npm run connector -- --allow-origin https://remote-android-tv.vercel.app
   ```
3. On your phone, open the Vercel URL → **Settings → Connector** → enter the connector's `https://IP:PORT` address and the access code shown in the terminal.

---

## Mobile testing instructions

### iPhone Safari

1. Open the Vercel URL in Safari.
2. The page loads and shows "Connector not linked yet" — this is expected.
3. Go to **Settings → Connector**, enter your connector URL and access code.
4. If the connector uses a self-signed certificate: open `https://YOUR_PC_IP:3000` in Safari first and tap **Advanced → Proceed**.
5. After the connector connects, go to **Connect TV** and tap **Refresh**.

**Add to Home Screen:** tap the Share icon → Add to Home Screen for a full-screen app experience.

### Android Chrome

1. Open the Vercel URL in Chrome.
2. Follow the same connector setup steps.
3. **Add to Home Screen:** tap the browser menu (⋮) → Add to Home screen.

### Known browser limitations

| Feature | iPhone Safari | Android Chrome |
|---|---|---|
| mDNS TV discovery | ❌ Not available (runs in connector, not browser) | ❌ Same |
| WebSocket (WSS) | ✅ | ✅ |
| Wake Lock API | ⚠️ iOS 16.4+ only | ✅ |
| Vibration API | ❌ Not supported | ✅ |
| Web Share API | ✅ | ✅ |

---

## Feature status

| Feature | Status |
|---|---|
| Website loads on mobile | ✅ Code verified, CSS/JS confirmed serving |
| Connector URL + access code entry | ✅ Code reviewed |
| TV discovery via connector | ⚠️ Requires local connector + Android TV |
| Certificate-pinned TLS verification | ⚠️ Requires Android TV companion |
| Device pairing (6-digit code) | ⚠️ Requires Android TV companion |
| Saved devices | ⚠️ Requires paired TV |
| Nickname management | ⚠️ Requires paired TV |
| Remote control commands | ⚠️ Requires connected TV |
| Smooth Mode (WebSocket) | ⚠️ Requires connected TV |
| Settings page | ✅ Code reviewed |
| Dark/light/system theme | ✅ Code reviewed |
| D-pad, volume, media controls | ✅ Code reviewed |
| Text input to TV | ⚠️ Requires TV companion Accessibility service |
| Voice search | ⚠️ Requires TV companion |

---

## Architecture notes

- **The connector is never deployed to Vercel.** It runs on your local machine.
- **Pairing tokens never leave the connector.** They are encrypted with AES-256-GCM and stored in `data/`.
- **The browser never sees the access code after it is submitted.** It is stored in `sessionStorage` only (cleared when the tab closes).
- **mDNS discovery happens inside the connector**, not in the browser. Mobile browsers cannot perform mDNS lookups.
- **Mixed content:** if your Vercel app is HTTPS, the connector must also be HTTPS (`npm run connector`). HTTP connectors are blocked by Safari and Chrome from HTTPS pages.

---

## License

MIT
