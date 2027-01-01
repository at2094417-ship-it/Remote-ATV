'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Plus, Tv } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { SectionLabel, Spinner } from '@/components/ui';
import { useDevices } from '@/hooks/useDevices';
import { DeviceManagerCard } from '@/components/DeviceManagerCard';

export default function DevicesPage() {
  const { devices, bridgeReady, checking, removeLocalDevice } = useDevices();

  // Deep links like /devices#<deviceId> from "More settings" scroll to the card.
  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (!hash) return;
    const timer = setTimeout(() => {
      document.getElementById(decodeURIComponent(hash))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 240);
    return () => clearTimeout(timer);
  }, [devices.length]);

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader
        back="/"
        title="My Devices"
        subtitle="Saved televisions and pairing details"
        right={
          <Link href="/connect" className="icon-btn shrink-0" aria-label="Add a TV" title="Add a TV">
            <Plus className="h-5 w-5" aria-hidden="true" />
          </Link>
        }
      />

      <main className="mx-auto w-full max-w-2xl px-4 pt-6 sm:px-6">
        <ConnectorNotice className="mb-5" />

        <div className="mb-4">
          <SectionLabel>Device management</SectionLabel>
          <h1 className="mt-1 text-[24px] font-extrabold tracking-[-0.025em] text-ink">My Devices</h1>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Rename, reconnect or forget paired televisions. A device is only marked Connected after the TV verifies its saved
            session.
          </p>
        </div>

        {checking ? (
          <div className="card flex items-center gap-3 p-5 text-sm text-muted">
            <Spinner className="h-4 w-4 text-accent" />
            Checking paired devices with your connector…
          </div>
        ) : devices.length === 0 ? (
          <div className="card flex flex-col items-center px-6 py-10 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-3xl border border-line/10 bg-raised text-muted">
              <Tv className="h-7 w-7" aria-hidden="true" />
            </span>
            <h2 className="mt-5 text-lg font-bold tracking-tight text-ink">No devices connected yet.</h2>
            <p className="mt-1.5 text-sm text-muted">Connect your Android TV to get started.</p>
            <Link href="/connect" className="btn-primary mt-6 px-6 font-mono text-[13px] font-bold tracking-[0.08em]">
              [ CONNECT YOUR TV ]
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {devices.map((device) => (
              <DeviceManagerCard
                key={device.id}
                device={device}
                bridgeReady={bridgeReady}
                onRemoveLocal={removeLocalDevice}
              />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
