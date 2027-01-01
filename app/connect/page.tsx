'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
  Info,
  Radar,
  RefreshCw,
  ShieldCheck,
  Tv,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { Notice, SectionLabel, Spinner } from '@/components/ui';
import { useBridge } from '@/hooks/useBridge';
import { ApiError, bridgeClient } from '@/services/communication/bridge-client';
import { cn, formatRelative } from '@/lib/format';
import type { DiscoveredDevice } from '@/types';

function ScanRadar({ active }: { active: boolean }) {
  return (
    <div className="relative mx-auto flex h-44 w-44 items-center justify-center" aria-hidden="true">
      <div className="absolute inset-0 rounded-full border border-accent/15" />
      <div className="absolute inset-[18%] rounded-full border border-accent/15" />
      <div className="absolute inset-[36%] rounded-full border border-accent/20" />
      {active ? (
        <>
          <span className="absolute inset-0 animate-pulse-ring rounded-full border border-accent/40" />
          <span className="absolute inset-[18%] animate-pulse-ring rounded-full border border-accent/40 [animation-delay:0.8s]" />
          <span className="absolute inset-[36%] animate-pulse-ring rounded-full border border-accent/50 [animation-delay:1.6s]" />
          <div className="absolute inset-0 overflow-hidden rounded-full">
            <div className="radar-sweep absolute inset-0 rounded-full [background:conic-gradient(from_0deg,transparent_0deg,rgb(var(--c-accent)/0.35)_55deg,transparent_75deg)]" />
          </div>
        </>
      ) : null}
      <span className="relative flex h-16 w-16 items-center justify-center rounded-full border border-accent/30 bg-card text-accent shadow-glow">
        {active ? <Radar className="h-7 w-7" /> : <Wifi className="h-7 w-7" />}
      </span>
    </div>
  );
}

export default function ConnectPage() {
  const router = useRouter();
  const snapshot = useBridge();
  const state = snapshot.state;
  const ready = snapshot.status === 'ready';
  const scanning = Boolean(state?.scan.scanning);
  const discovered = state?.discovered || [];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const initialScanRequested = useRef(false);

  const runScan = useCallback(async () => {
    if (!ready) return;
    setError(null);
    try {
      await bridgeClient.scan();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? { code: err.code, message: err.message }
          : { code: 'SCAN_FAILED', message: 'Could not start a scan.' },
      );
    }
  }, [ready]);

  // Kick off a fresh, verified scan when the discovery page is opened.
  useEffect(() => {
    if (ready && !initialScanRequested.current) {
      initialScanRequested.current = true;
      void runScan();
    }
  }, [ready, runScan]);

  const handleConnect = async (device: DiscoveredDevice) => {
    if (busyId) return;
    setBusyId(device.id);
    setError(null);
    try {
      await bridgeClient.pairBegin(device.id);
      router.push(`/pair/${encodeURIComponent(device.id)}`);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ code: err.code, message: err.message });
        if (err.code === 'DEVICE_NOT_FOUND') void bridgeClient.scan().catch(() => undefined);
      } else {
        setError({ code: 'PAIR_START_FAILED', message: 'Could not start pairing. Check the TV and try again.' });
      }
      setBusyId(null);
    }
  };

  const lastScanned = state?.scan.lastScannedAt ? formatRelative(state.scan.lastScannedAt) : null;
  const scanError = state?.scan.error || null;
  const rejected = state?.scan.rejected || 0;

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader
        back="/"
        title="Connect TV"
        subtitle={ready ? 'Local network discovery' : 'Connector setup'}
        right={
          ready ? (
            <button
              type="button"
              onClick={() => void runScan()}
              disabled={scanning}
              className="icon-btn shrink-0"
              aria-label="Refresh scan"
            >
              <RefreshCw className={cn('h-[18px] w-[18px]', scanning && 'animate-spin')} aria-hidden="true" />
            </button>
          ) : null
        }
      />

      <main className="mx-auto w-full max-w-3xl px-4 pt-6 sm:px-6">
        <section className="card overflow-hidden p-6 text-center sm:p-8">
          <p className="section-label text-accent">Local network</p>
          <h1 className="mt-3 text-[24px] font-extrabold leading-tight tracking-[-0.02em] text-ink sm:text-[30px]">
            SEARCHING FOR ANDROID TV...
          </h1>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            {!ready
              ? 'Discovery runs through your local connector, not through the browser.'
              : scanning
                ? 'Looking for companions on your Wi-Fi and verifying each one over pinned TLS.'
                : discovered.length > 0
                  ? `${discovered.length} verified television${discovered.length === 1 ? '' : 's'} ready to pair.`
                  : 'Scan complete. No verified televisions are available right now.'}
          </p>

          <div className="mt-5">
            <ScanRadar active={ready && scanning} />
          </div>

          {ready ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5">
                {scanning ? (
                  <>
                    <Spinner className="h-3.5 w-3.5 text-accent" /> Scanning Wi-Fi…
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-ok" /> Scan finished
                  </>
                )}
              </span>
              {lastScanned && !scanning ? <span>Last scan {lastScanned}</span> : null}
              <button
                type="button"
                onClick={() => void runScan()}
                disabled={scanning}
                className="inline-flex items-center gap-1.5 rounded-full border border-line/10 bg-raised px-3 py-1.5 text-xs font-semibold text-ink transition active:scale-95 disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', scanning && 'animate-spin')} aria-hidden="true" />
                Refresh
              </button>
            </div>
          ) : null}
        </section>

        {!ready ? (
          <div className="mt-5 space-y-4">
            <ConnectorNotice />
            <Notice tone="info" title="Why do I need a connector?">
              iPhone Safari cannot browse mDNS/DNS-SD records and will not trust self-signed certificates on a TV. The connector
              runs on a computer (or Raspberry Pi) on the same Wi-Fi, discovers your TV companion securely, and exposes this
              page to your phone.
            </Notice>
          </div>
        ) : null}

        {error ? (
          <Notice tone="error" title={errorTitle(error.code)} className="mt-5">
            {error.message}
          </Notice>
        ) : null}
        {ready && scanError ? (
          <Notice tone="warning" title="mDNS warning" className="mt-5">
            {scanError}
          </Notice>
        ) : null}

        {ready && !scanning && rejected > 0 && state?.scan.rejectedDetails && state.scan.rejectedDetails.length > 0 ? (
          <div className="mt-5 rounded-2xl border border-warn/25 bg-warn/10 p-4 text-sm">
            <p className="font-semibold text-ink">
              {rejected} mDNS advertisement{rejected === 1 ? '' : 's'} found but not verified
            </p>
            <ul className="mt-2 space-y-1.5">
              {state.scan.rejectedDetails.map((detail, index) => {
                const label =
                  detail.code === 'PIN_MISMATCH'
                    ? 'Certificate mismatch — the TV certificate does not match its mDNS fingerprint'
                    : detail.code === 'UNVERIFIED'
                    ? 'No fingerprint in mDNS record — companion app may be outdated'
                    : detail.code === 'UNSUPPORTED_PROTOCOL'
                    ? 'Unsupported companion protocol version'
                    : detail.code === 'IDENTITY_MISMATCH'
                    ? 'TV identity mismatch — device ID changed since last discovery'
                    : detail.code === 'TIMEOUT' || detail.code === 'UNREACHABLE'
                    ? 'TV unreachable — not on the same subnet or firewall blocked'
                    : detail.code === 'BAD_RESPONSE'
                    ? 'TV returned an invalid response'
                    : detail.code === 'NO_ADDRESS'
                    ? 'No usable IP address in mDNS record'
                    : detail.message;
                return (
                  <li key={index} className="flex items-start gap-2 text-[12.5px] leading-relaxed text-warn">
                    <span className="mt-0.5 shrink-0 font-mono text-[10px] text-warn/60">{detail.code}</span>
                    <span>
                      <span className="font-semibold text-ink">{detail.name}</span>
                      {detail.host && detail.host !== detail.name ? ` (${detail.host})` : ''} — {label}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2.5 text-[12px] text-muted">
              Unverified devices are never shown. Check that the companion app version matches the connector.
            </p>
          </div>
        ) : null}

        {ready ? (
          <section className="mt-7" aria-labelledby="available-title">
            <div className="mb-3 flex items-end justify-between">
              <div>
                <SectionLabel>Available Televisions</SectionLabel>
                <h2 id="available-title" className="mt-1 text-[20px] font-bold tracking-tight text-ink">
                  Available Televisions
                </h2>
              </div>
              {discovered.length > 0 ? (
                <span className="pill bg-ok/12 text-ok">
                  {discovered.length} found
                </span>
              ) : null}
            </div>

            {discovered.length > 0 ? (
              <ul className="space-y-3">
                {discovered.map((device) => {
                  const busy = busyId === device.id;
                  return (
                    <li key={device.id} className="card animate-fade-up p-4 sm:p-5">
                      <div className="flex items-center gap-4">
                        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-accent/25 bg-accent/10 text-accent">
                          <Tv className="h-[22px] w-[22px]" aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-[16px] font-bold tracking-tight text-ink">{device.name}</h3>
                          <p className="mt-0.5 truncate text-[13px] text-muted">
                            {[device.manufacturer, device.model].filter(Boolean).join(' · ') || 'Android TV'}
                          </p>
                          <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-ok">
                            <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                            Status: Available
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleConnect(device)}
                          disabled={Boolean(busyId)}
                          className="btn-primary btn-sm shrink-0 px-4 tracking-[0.04em]"
                        >
                          {busy ? (
                            <>
                              <Spinner className="h-4 w-4" /> Starting
                            </>
                          ) : (
                            'CONNECT'
                          )}
                        </button>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/[0.06] pt-3 text-[11px] text-muted">
                        <span className="inline-flex items-center gap-1">
                          <ShieldCheck className="h-3.5 w-3.5 text-ok" aria-hidden="true" />
                          Identity verified · certificate pinned
                        </span>
                        {device.androidVersion ? <span>Android {device.androidVersion}</span> : null}
                        {typeof device.port === 'number' ? <span>Port {device.port}</span> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : scanning ? (
              <div className="card-quiet flex items-center gap-3 p-5 text-sm text-muted">
                <Spinner className="h-4 w-4 text-accent" />
                Listening for mDNS advertisements… this usually takes a few seconds.
              </div>
            ) : (
              <div className="card-quiet p-5">
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                  <div className="text-sm">
                    <p className="font-semibold text-ink">No verified televisions found</p>
                    <p className="mt-1 leading-relaxed text-muted">
                      Only TVs that answer on mDNS and pass certificate verification are listed. Make sure the companion app is
                      open on your TV and that it is on the same Wi-Fi network as this connector, then tap Refresh.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {rejected > 0 && !(state?.scan.rejectedDetails && state.scan.rejectedDetails.length > 0) ? (
              <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {rejected} advertisement{rejected === 1 ? '' : 's'} on the network failed identity verification and{' '}
                {rejected === 1 ? 'was' : 'were'} ignored. Unverified devices are never shown.
              </p>
            ) : null}
          </section>
        ) : null}

        <section className="mt-8" aria-labelledby="guidance-title">
          <div className="card-quiet p-5 sm:p-6">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-[18px] w-[18px] text-accent" aria-hidden="true" />
              <h2 id="guidance-title" className="text-[15px] font-bold text-ink">
                Don’t see your TV?
              </h2>
            </div>
            <ol className="mt-4 space-y-3.5">
              {[
                {
                  icon: Tv,
                  title: 'Open the companion app on your Android TV',
                  text: 'Install the REMOTE ANDROID TV companion APK, open it once, and enable its Accessibility service. The TV then advertises itself as “_remotetv._tcp” on your network.',
                },
                {
                  icon: Wifi,
                  title: 'Use the same Wi-Fi network',
                  text: 'Phone, connector and TV must be on the same subnet. Guest networks and AP isolation block both mDNS and direct connections.',
                },
                {
                  icon: ShieldCheck,
                  title: 'Pair with the temporary code on the TV',
                  text: 'Tap CONNECT, then the TV companion opens its pairing screen. Type the 6-digit code it displays into your phone. The code expires after two minutes and the TV never sends it over the network.',
                },
                {
                  icon: WifiOff,
                  title: 'Coming from Vercel?',
                  text: 'A Vercel page can only discover TVs through a connector running on the same Wi-Fi. Start it with “npm run connector -- --allow-origin https://your-app.vercel.app” and enter its HTTPS URL and access code in Settings → Connector.',
                },
              ].map((item, index) => (
                <li key={item.title} className="flex gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-card text-accent">
                    <item.icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">
                      <span className="mr-1.5 font-mono text-xs text-muted">{index + 1}.</span>
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{item.text}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-5 flex flex-wrap gap-2 border-t border-line/[0.07] pt-4">
              <Link href="/settings#connector" className="btn-secondary btn-sm">
                Connector settings
                <ChevronRight className="h-4 w-4 opacity-60" aria-hidden="true" />
              </Link>
              <Link href="/devices" className="btn-ghost btn-sm">
                My devices
              </Link>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

function errorTitle(code: string): string {
  switch (code) {
    case 'DEVICE_NOT_FOUND':
      return 'TV not found anymore';
    case 'PAIRING_BUSY':
    case 'PAIRING_COOLDOWN':
      return 'The TV is not ready to pair';
    case 'TV_OFFLINE':
    case 'TV_TIMEOUT':
      return 'Could not reach the TV';
    default:
      return 'Could not start pairing';
  }
}
