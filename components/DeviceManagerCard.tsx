'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Edit3, Info, Link2, Trash2, Tv, Wifi, X } from 'lucide-react';
import { StatusPill } from '@/components/DeviceCard';
import { Notice, Spinner } from '@/components/ui';
import { ApiError, bridgeClient } from '@/services/communication/bridge-client';
import type { DisplayDevice } from '@/hooks/useDevices';
import { formatDateTime, formatRelative } from '@/lib/format';

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-surface px-3.5 py-2.5">
      <dt className="text-[11px] font-medium text-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-[13.5px] font-semibold text-ink" title={value}>
        {value}
      </dd>
    </div>
  );
}

export function DeviceManagerCard({
  device,
  bridgeReady,
  onRemoveLocal,
}: {
  device: DisplayDevice;
  bridgeReady: boolean;
  onRemoveLocal: (id: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<'connect' | 'rename' | 'forget' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(device.nickname);
  const [confirmForget, setConfirmForget] = useState(false);

  const localOnly = device.localOnly;
  const raw = device.raw;

  const handleConnect = async () => {
    if (busy || localOnly) return;
    setBusy('connect');
    setError(null);
    setMessage(null);
    try {
      const state = await bridgeClient.connectSaved(device.id);
      if (state.connection.status === 'connected') {
        router.push('/remote');
      } else {
        setError('The TV did not confirm the session yet. Wait a moment and check its status again.');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the connector.');
    } finally {
      setBusy(null);
    }
  };

  const handleRename = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a name for this TV.');
      return;
    }
    if (trimmed === device.nickname) {
      setEditing(false);
      return;
    }
    setBusy('rename');
    setError(null);
    setMessage(null);
    try {
      await bridgeClient.renameDevice(device.id, trimmed);
      setEditing(false);
      setMessage('Nickname updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rename this device.');
    } finally {
      setBusy(null);
    }
  };

  const handleForget = async () => {
    if (busy) return;
    setBusy('forget');
    setError(null);
    setMessage(null);
    try {
      const result = await bridgeClient.forgetDevice(device.id);
      setConfirmForget(false);
      setMessage(result.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove this device.');
      setBusy(null);
    }
  };

  const handleRemoveLocal = () => {
    onRemoveLocal(device.id);
  };

  return (
    <article id={device.id} className="card scroll-mt-24 p-5">
      <div className="flex items-start gap-3.5">
        <span
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border ${
            device.status === 'connected' ? 'border-ok/25 bg-ok/10 text-ok' : 'border-line/10 bg-raised text-muted'
          }`}
        >
          <Tv className="h-[22px] w-[22px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <h2 className="truncate text-[18px] font-bold tracking-tight text-ink">{device.nickname}</h2>
            <StatusPill status={device.status} />
          </div>
          <p className="mt-1 truncate text-[13px] text-muted">
            {[device.manufacturer, device.model].filter(Boolean).join(' · ') || 'Android TV'}
          </p>
          <p className="mt-1 text-xs text-muted">
            Last connected {formatRelative(device.lastConnectedAt)}
            {device.tvName ? ` · TV name “${device.tvName}”` : ''}
          </p>
        </div>
      </div>

      {error ? (
        <Notice tone="error" className="mt-4">
          {error}
        </Notice>
      ) : null}
      {message ? (
        <Notice tone="success" className="mt-4">
          {message}
        </Notice>
      ) : null}
      {device.error && device.status !== 'connected' && !error ? (
        <Notice tone="warning" title="Last connection attempt failed" className="mt-4">
          {device.error.message}
        </Notice>
      ) : null}

      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <InfoRow label="Device type" value={device.model || 'Android TV'} />
        <InfoRow label="Manufacturer" value={device.manufacturer || '—'} />
        <InfoRow label="Android version" value={device.androidVersion ? `Android ${device.androidVersion}` : '—'} />
        <InfoRow label="Companion app" value={device.appVersion ? `v${device.appVersion}` : '—'} />
        <InfoRow
          label="Connection status"
          value={localOnly ? 'Unavailable' : device.status === 'connected' ? 'Connected' : device.status === 'reconnecting' ? 'Reconnecting' : 'Disconnected'}
        />
        <InfoRow label="Last connection" value={formatDateTime(device.lastConnectedAt)} />
        <InfoRow label="Paired on" value={formatDateTime(device.pairedAt)} />
        <InfoRow
          label="Pairing stored"
          value={
            localOnly
              ? 'Metadata on this phone only'
              : raw?.ephemeral
                ? 'Session only (not saved on connector)'
                : 'Encrypted token in connector'
          }
        />
        {raw ? <InfoRow label="Protocol" value={`v${raw.protocol}`} /> : null}
      </dl>

      {localOnly ? (
        <div className="mt-4 rounded-2xl border border-line/10 bg-surface p-3.5 text-[12.5px] leading-relaxed text-muted">
          <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            Only local metadata is available
          </span>
          <p className="mt-1">
            This phone remembers the TV’s nickname and model in LocalStorage, but the pairing itself lives in your connector.
            Reconnect to the connector to verify the TV, rename it or forget it.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/settings#connector" className="btn-secondary btn-sm">
              Connector settings
            </Link>
            <button type="button" onClick={handleRemoveLocal} className="btn-ghost btn-sm text-bad">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Remove from this phone
            </button>
          </div>
        </div>
      ) : (
        <>
          {editing ? (
            <form
              className="mt-4 flex flex-col gap-2 rounded-2xl border border-line/10 bg-surface p-3 sm:flex-row"
              onSubmit={(event) => {
                event.preventDefault();
                void handleRename();
              }}
            >
              <label htmlFor={`rename-${device.id}`} className="sr-only">
                TV nickname
              </label>
              <input
                id={`rename-${device.id}`}
                value={name}
                onChange={(event) => setName(event.target.value.slice(0, 40))}
                maxLength={40}
                autoFocus
                disabled={busy === 'rename'}
                placeholder="Living Room TV"
                className="input min-w-0 flex-1 py-2.5"
              />
              <div className="flex gap-2">
                <button type="submit" disabled={!name.trim() || busy === 'rename'} className="btn-primary btn-sm flex-1 sm:flex-none">
                  {busy === 'rename' ? <Spinner className="h-4 w-4" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setName(device.nickname);
                    setError(null);
                  }}
                  disabled={busy === 'rename'}
                  className="btn-secondary btn-sm"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  Cancel
                </button>
              </div>
            </form>
          ) : null}

          {confirmForget ? (
            <div className="mt-4 rounded-2xl border border-bad/30 bg-bad/10 p-4">
              <p className="text-sm font-semibold text-ink">Forget “{device.nickname}”?</p>
              <p className="mt-1 text-[13px] leading-relaxed text-ink/80">
                This removes the TV from this connector and asks the TV companion to revoke this device’s pairing token. If the
                TV is offline, revoke the connector inside the TV companion app as well.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleForget()} disabled={busy === 'forget'} className="btn-danger btn-sm">
                  {busy === 'forget' ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                  Forget device
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmForget(false)}
                  disabled={busy === 'forget'}
                  className="btn-secondary btn-sm"
                >
                  Keep TV
                </button>
              </div>
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            {device.status === 'connected' ? (
              <Link href="/remote" className="btn-primary btn-sm flex-1 sm:flex-none">
                <Wifi className="h-4 w-4" aria-hidden="true" />
                Open Remote
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={!bridgeReady || busy !== null || device.status === 'reconnecting'}
                className="btn-primary btn-sm flex-1 sm:flex-none"
              >
                {busy === 'connect' || device.status === 'reconnecting' ? (
                  <>
                    <Spinner className="h-4 w-4" />
                    {device.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}
                  </>
                ) : (
                  <>
                    <Link2 className="h-4 w-4" aria-hidden="true" />
                    Reconnect
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setEditing((value) => !value);
                setName(device.nickname);
                setError(null);
                setMessage(null);
                setConfirmForget(false);
              }}
              disabled={busy !== null}
              className="btn-secondary btn-sm flex-1 sm:flex-none"
            >
              <Edit3 className="h-4 w-4" aria-hidden="true" />
              Rename
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmForget((value) => !value);
                setEditing(false);
                setError(null);
                setMessage(null);
              }}
              disabled={busy !== null}
              className="btn-ghost btn-sm text-bad hover:bg-bad/10 hover:text-bad"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Forget
            </button>
          </div>
        </>
      )}
    </article>
  );
}
