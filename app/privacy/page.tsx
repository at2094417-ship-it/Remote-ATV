import Link from 'next/link';
import { Database, Eye, KeyRound, Lock, Server, ShieldCheck, Wifi } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { SectionLabel } from '@/components/ui';
import { APP_NAME, APP_VERSION } from '@/lib/constants';

export const metadata = {
  title: 'Privacy',
};

const SECTIONS = [
  {
    icon: Server,
    title: 'No cloud account, no cloud database',
    body: [
      `${APP_NAME} has no sign-up, no analytics SDK and no Firebase or hosted database. The web interface is static Next.js pages; the pairing records, nicknames and settings are stored on hardware you control — the connector on your computer and the companion app on your TV.`,
      'If you deploy the interface to a hosting provider such as Vercel, that provider serves the same static pages to every visitor. It does not receive your TVs, pairing tokens or remote commands.',
    ],
  },
  {
    icon: Database,
    title: 'What this browser stores on your phone',
    body: [
      'LocalStorage: your appearance, feedback, layout and connection preferences, the connector URL you typed (not a secret), and a local copy of TV nicknames and model names so saved devices can still be listed when the connector is offline. Nothing in LocalStorage is a credential.',
      'SessionStorage: the 8-character connector access code you enter, kept only for the current tab and cleared when the tab closes. It is never written to LocalStorage. Pairing tokens for televisions never reach the browser at all.',
      'You can clear both at any time through your browser’s site data settings, or disconnect the connector in Settings.',
    ],
  },
  {
    icon: KeyRound,
    title: 'Pairing codes and tokens',
    body: [
      'The 6-digit pairing code is generated on the TV and shown only on the TV screen. Your phone sends the code you type to the TV through the connector; it is never displayed by the browser, logged in the connector terminal or stored after pairing.',
      'Codes expire after two minutes and lock after repeated incorrect attempts. A pairing request can be cancelled from either side.',
      'Once the TV verifies the code, it issues a random pairing token. The connector encrypts that token with AES-256-GCM using a key generated on your machine (data/master.key, file permissions restricted to your user) and stores it in data/devices.json. With “Remember paired devices” turned off, tokens stay in memory only and are lost when the connector stops.',
    ],
  },
  {
    icon: Lock,
    title: 'Network traffic',
    body: [
      'Phone ↔ connector: the web app talks only to the connector URL you configure. In connector mode the connector is served over HTTPS with a self-signed certificate, so traffic on your Wi-Fi is encrypted. You accept that certificate once on the phone.',
      'Connector ↔ TV: discovery uses mDNS on the local network. Before a TV is listed as available, the connector fetches its /api/info over TLS and verifies that the certificate fingerprint matches the mDNS advertisement (certificate pinning). Commands and pairing travel over that same TLS WebSocket.',
      'Nothing is sent to the internet by the connector or the TV companion. The only cloud-hosted part is the optional static web interface (for example on Vercel).',
    ],
  },
  {
    icon: Wifi,
    title: 'Accurate capability reporting',
    body: [
      'The remote only enables controls the TV companion reports as supported. When Android does not allow a third-party app to perform an action (for example injecting system D-pad key events into other apps, or fully powering the TV off), the companion reports the limit and the browser disables that key with an explanation instead of pretending it worked.',
      'Latency figures shown in the app are round-trip times measured by real WebSocket pings and command acknowledgements. They are never estimated or simulated.',
    ],
  },
  {
    icon: Eye,
    title: 'What you can delete',
    body: [
      'Forget a TV in My Devices (or Settings → Televisions) to remove its record from the connector and ask the TV companion to revoke the token. If the TV is offline, revoke the connector inside the companion app on the TV.',
      'Remove the connector’s data folder (data/devices.json, data/master.key, data/access-code.json) to erase all pairing material. Remove the companion app or clear its storage on the TV to revoke every pairing at once (the companion also lets you revoke individual clients).',
      'Clear this browser’s site data to remove preferences, the saved connector URL and the session access code.',
    ],
  },
];

export default function PrivacyPage() {
  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader back="/settings" title="Privacy" subtitle="Local-first by design" />
      <main className="mx-auto w-full max-w-2xl px-4 pt-6 sm:px-6">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-ok/25 bg-ok/10 text-ok">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </span>
          <div>
            <SectionLabel>Privacy policy</SectionLabel>
            <h1 className="mt-0.5 text-[26px] font-extrabold tracking-[-0.03em] text-ink sm:text-[30px]">Your TV stays yours.</h1>
          </div>
        </div>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          {APP_NAME} is built to run on your own Wi-Fi. This page explains exactly what is stored where, in plain language.
        </p>

        <div className="mt-6 space-y-4">
          {SECTIONS.map((section) => (
            <section key={section.title} className="card p-5 sm:p-6">
              <div className="flex items-start gap-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-surface text-accent">
                  <section.icon className="h-[19px] w-[19px]" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[17px] font-bold tracking-tight text-ink">{section.title}</h2>
                  <div className="mt-2 space-y-2.5">
                    {section.body.map((paragraph, index) => (
                      <p key={index} className="text-[13.5px] leading-relaxed text-muted">
                        {paragraph}
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line/[0.07] bg-surface px-4 py-3 text-[12.5px] text-muted">
          <span>
            {APP_NAME} v{APP_VERSION}
          </span>
          <span className="flex items-center gap-4">
            <Link href="/settings" className="font-semibold text-accent">
              Settings
            </Link>
            <Link href="/" className="font-semibold text-muted hover:text-ink">
              Home
            </Link>
          </span>
        </div>
      </main>
    </div>
  );
}
