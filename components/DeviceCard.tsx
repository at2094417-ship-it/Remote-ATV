'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, Clock3, MoreHorizontal, Tv, Wifi, WifiOff, RefreshCw } from 'lucide-react';
import type { DisplayDevice } from '@/hooks/useDevices';
import { bridgeClient, ApiError } from '@/services/communication/bridge-client';
import { cn, formatRelative } from '@/lib/format';

export function StatusPill({ status, checking = false }: { status: DisplayDevice['status']; checking?: boolean }) {
  if (checking) {
    return (
      <span className="pill bg-line/5 text-muted">
        <span className="h-1.5 w-1.5 animate-soft-pulse rounded-full bg-muted" />
        Checking…
      </span>
    );
  }
  if (status === 'connected') {
    return (
      <span className="pill bg-ok/12 text-ok">
        <span className="h-1.5 w-1.5 rounded-full bg-ok" />
        Connected
      </span>
    );
  }
  if (status === 'reconnecting') {
    return (
      <span className="pill bg-warn/12 text-warn">
        <span className="h-1.5 w-1.5 animate-soft-pulse rounded-full bg-warn" />
        Reconnecting
      </span>
    );
  }
  if (status === 'unavailable') {
    return (
      <span className="pill bg-line/5 text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-muted" />
        Unavailable
      </span>
    );
  }
  return (
    <span className="pill bg-line/5 text-muted">
      <span className="h-1.5 w-1.5 rounded-full bg-muted" />
      Disconnected
    </span>
  );
}

export function DeviceCard({ device }: { device: DisplayDevice }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = device.status === 'connected';
  const checking = Boolean(device.checking);
  const unavailable = device.status === 'unavailable' && !checking;

  const handleConnect = async () => {
    if (connected) {
      router.push('/remote');
      return;
    }
    if (unavailable) return;
    setBusy(true);
    setError(null);
    try {
      const state = await bridgeClient.connectSaved(device.id);
      if (state.connection.status === 'connected') router.push('/remote');
      else setError('The TV did not accept the saved session. Try again or re-pair the TV.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the connector.');
    } finally {
      setBusy(false);
    }
  };

  const typeLine = device.manufacturer
    ? `${device.manufacturer} · ${device.model}`
    : device.model || 'Android TV';

  return (
    <article className="card animate-fade-up p-5">
      <div className="flex items-start gap-4">
        <span
          className={cn(
            'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border',
            connected ? 'border-ok/25 bg-ok/10 text-ok' : 'border-line/10 bg-raised text-muted',
          )}
        >
          <Tv className="h-[22px] w-[22px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h3 className="truncate text-[17px] font-bold tracking-tight text-ink">{device.nickname}</h3>
            <StatusPill status={device.status} checking={checking} />
          </div>
          <p className="mt-1 truncate text-[13px] text-muted">{typeLine}</p>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
            <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
            {unavailable
              ? `Last connected ${formatRelative(device.lastConnectedAt)} · saved on this device`
              : `Last connected ${formatRelative(device.lastConnectedAt)}`}
          </p>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-3 rounded-xl border border-bad/25 bg-bad/10 px-3 py-2 text-[13px] text-bad">
          {error}
        </p>
      ) : null}
      {device.error && !connected && !error ? (
        <p className="mt-3 rounded-xl border border-warn/25 bg-warn/10 px-3 py-2 text-[13px] text-warn">{device.error.message}</p>
      ) : null}
      {unavailable ? (
        <p className="mt-3 text-[12px] leading-relaxed text-muted">
          Saved on this phone. Connect to your connector to verify or control this TV again.
        </p>
      ) : null}

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={handleConnect}
          disabled={busy || unavailable || checking}
          className={cn('btn flex-1', connected ? 'btn-primary' : 'btn-secondary')}
        >
          {checking ? (
            <>
              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              Checking…
            </>
          ) : busy ? (
            <>
              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              Connecting…
            </>
          ) : connected ? (
            <>
              <Wifi className="h-4 w-4" aria-hidden="true" />
              Open Remote
            </>
          ) : (
            <>
              <WifiOff className="h-4 w-4" aria-hidden="true" />
              Connect
            </>
          )}
        </button>
        <Link
          href={`/devices#${device.id}`}
          className="btn btn-secondary flex-1 px-3"
          aria-label={`More settings for ${device.nickname}`}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          More settings
          <ChevronRight className="h-4 w-4 opacity-50" aria-hidden="true" />
        </Link>
      </div>
    </article>
  );
}
