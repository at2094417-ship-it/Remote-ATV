'use client';

import Link from 'next/link';
import { ArrowUpRight, Plus, Radio, ShieldCheck, Smartphone, Tv, Wifi } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { DeviceCard } from '@/components/DeviceCard';
import { SectionLabel } from '@/components/ui';
import { useBridge } from '@/hooks/useBridge';
import { useDevices } from '@/hooks/useDevices';
import { cn } from '@/lib/format';

export default function DashboardPage() {
  const snapshot = useBridge();
  const { devices } = useDevices();
  const connectedDevice = devices.find((d) => d.status === 'connected');
  const hasDevices = devices.length > 0;

  let connectorDot = 'bg-muted';
  let connectorText = 'Checking connector…';
  if (snapshot.status === 'ready') {
    connectorDot = 'bg-ok';
    connectorText = `Connector online · ${snapshot.connector.baseUrl.replace(/^https?:\/\//, '')}`;
  } else if (snapshot.status === 'auth_required') {
    connectorDot = 'bg-warn';
    connectorText = 'Connector locked · access code needed';
  } else if (snapshot.status === 'unreachable') {
    connectorDot = 'bg-warn';
    connectorText = 'Connector unreachable';
  } else if (snapshot.status === 'none') {
    connectorText = 'No connector linked';
  }

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader brand showSettings />

      <main className="mx-auto w-full max-w-3xl px-4 pt-8 sm:px-6 sm:pt-12">
        <section aria-labelledby="hero-title">
          <div className="inline-flex items-center gap-2 rounded-full border border-line/10 bg-surface px-3 py-1.5 text-xs text-muted">
            <span className={cn('h-2 w-2 rounded-full', connectorDot, snapshot.status === 'ready' && 'shadow-[0_0_0_3px_rgb(var(--c-ok)/0.18)]')} />
            <span className="max-w-[70vw] truncate">{connectorText}</span>
          </div>

          <h1
            id="hero-title"
            className="mt-6 text-balance text-[42px] font-extrabold leading-[1.02] tracking-[-0.04em] text-ink sm:text-[64px]"
          >
            Control your TV, <span className="text-accent">effortlessly.</span>
          </h1>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-muted sm:text-base">
            Discover, pair and control your Android TV over your own Wi-Fi. No cloud account. No Firebase. Just your phone and
            your television.
          </p>

          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
            {connectedDevice ? (
              <Link href="/remote" className="btn-primary h-14 px-7 text-base">
                <Radio className="h-5 w-5" aria-hidden="true" />
                Open Remote
                <ArrowUpRight className="h-[18px] w-[18px] opacity-80" aria-hidden="true" />
              </Link>
            ) : (
              <Link href="/connect" className="btn-primary h-14 px-7 text-base">
                <Plus className="h-5 w-5" strokeWidth={2.6} aria-hidden="true" />
                Connect TV
              </Link>
            )}
            {connectedDevice ? (
              <Link href="/connect" className="btn-secondary h-14 px-6 text-[15px]">
                <Tv className="h-[18px] w-[18px]" aria-hidden="true" />
                Connect another TV
              </Link>
            ) : (
              <span className="hidden text-[13px] leading-snug text-muted sm:block">
                Same Wi-Fi as your TV.
                <br />
                Paired with a 6-digit code.
              </span>
            )}
          </div>
        </section>

        <ConnectorNotice className="mt-7" />

        <section aria-labelledby="devices-title" className="mt-10">
          <div className="mb-4 flex items-end justify-between gap-3">
            <div>
              <SectionLabel>Your televisions</SectionLabel>
              <h2 id="devices-title" className="mt-1 text-[22px] font-bold tracking-tight text-ink">
                My Devices
              </h2>
            </div>
            {hasDevices ? (
              <Link href="/devices" className="text-[13px] font-semibold text-accent">
                Manage all
              </Link>
            ) : null}
          </div>

          {hasDevices ? (
            <div className="grid gap-3.5 sm:grid-cols-2">
              {devices.map((device) => (
                <DeviceCard key={device.id} device={device} />
              ))}
            </div>
          ) : (
            <div className="card flex flex-col items-center px-6 py-10 text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-3xl border border-line/10 bg-raised text-muted">
                <Tv className="h-7 w-7" aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-lg font-bold tracking-tight text-ink">No devices connected yet.</h3>
              <p className="mt-1.5 text-sm text-muted">Connect your Android TV to get started.</p>
              <Link href="/connect" className="btn-primary mt-6 px-6 font-mono text-[13px] font-bold tracking-[0.08em]">
                [ CONNECT YOUR TV ]
              </Link>
            </div>
          )}
        </section>

        <section aria-label="How it works" className="mt-10 grid gap-3 sm:grid-cols-3">
          {[
            {
              icon: Tv,
              step: '01',
              title: 'Install the TV companion',
              text: 'Sideload the companion APK, enable its Accessibility service, and advertise it on your Wi-Fi.',
            },
            {
              icon: Wifi,
              step: '02',
              title: 'Run the local connector',
              text: 'The connector finds and verifies TVs with certificate-pinned TLS. Your phone never needs mDNS.',
            },
            {
              icon: ShieldCheck,
              step: '03',
              title: 'Pair with the TV code',
              text: 'Enter the temporary 6-digit code shown on the TV. Pairing tokens stay encrypted inside the connector.',
            },
          ].map((item) => (
            <div key={item.step} className="card-quiet p-4">
              <div className="flex items-center justify-between">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
                  <item.icon className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="font-mono text-[11px] font-semibold tracking-widest text-muted">{item.step}</span>
              </div>
              <h3 className="mt-3 text-[14px] font-bold text-ink">{item.title}</h3>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{item.text}</p>
            </div>
          ))}
        </section>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line/[0.07] pt-5 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            Made for iPhone Safari
          </span>
          <span className="flex items-center gap-4">
            <Link href="/privacy" className="hover:text-ink">
              Privacy
            </Link>
            <Link href="/settings" className="hover:text-ink">
              Settings
            </Link>
          </span>
        </footer>
      </main>
    </div>
  );
}
