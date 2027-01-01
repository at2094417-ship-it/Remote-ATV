'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Check,
  Clock3,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tv,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { Notice, SectionLabel, Spinner } from '@/components/ui';
import { useBridge } from '@/hooks/useBridge';
import { ApiError, bridgeClient } from '@/services/communication/bridge-client';
import { cn, digitsOnly, formatCountdown } from '@/lib/format';

type Phase = 'waiting' | 'starting' | 'code' | 'nickname' | 'fatal';

interface PairError {
  code: string;
  message: string;
  attemptsRemaining?: number;
}

function errorCopy(error: PairError): { title: string; message: string; retryLabel: string | null } {
  const attempts =
    typeof error.attemptsRemaining === 'number'
      ? ` ${error.attemptsRemaining} attempt${error.attemptsRemaining === 1 ? '' : 's'} remaining before pairing locks.`
      : '';
  switch (error.code) {
    case 'INVALID_CODE':
      return {
        title: 'Incorrect pairing code',
        message: `${error.message}${attempts}`,
        retryLabel: null,
      };
    case 'PAIRING_EXPIRED':
      return {
        title: 'Pairing code expired',
        message: 'That code has expired. Request a new code and the TV will show a fresh 6-digit code.',
        retryLabel: 'Request new code',
      };
    case 'PAIRING_LOCKED':
      return {
        title: 'Too many incorrect attempts',
        message:
          'The TV locked this pairing request to protect your television. Wait a few seconds, then request a new code on the TV.',
        retryLabel: 'Request new code',
      };
    case 'PAIRING_COOLDOWN':
      return {
        title: 'Cooling down',
        message: error.message || 'Wait a few seconds before requesting a new code.',
        retryLabel: 'Request new code',
      };
    case 'PAIRING_NOT_FOUND':
    case 'PAIRING_BUSY':
      return {
        title: 'Pairing request ended',
        message: `${error.message} Request a new code to continue.`,
        retryLabel: 'Request new code',
      };
    case 'TV_OFFLINE':
    case 'TV_TIMEOUT':
      return {
        title: 'The TV did not respond',
        message: `${error.message} Make sure the companion app is still open on the TV and that both devices are on the same Wi-Fi.`,
        retryLabel: 'Try again',
      };
    case 'PIN_MISMATCH':
      return {
        title: 'TV identity could not be verified',
        message: error.message,
        retryLabel: 'Try again',
      };
    case 'UNSUPPORTED_PROTOCOL':
      return {
        title: 'Unsupported Android TV companion',
        message: 'The companion app on this TV uses a protocol version this connector does not support. Update both to the same version.',
        retryLabel: null,
      };
    case 'DEVICE_NOT_FOUND':
      return {
        title: 'TV not found',
        message: 'That TV is no longer visible on your network. Go back and scan again.',
        retryLabel: null,
      };
    default:
      return {
        title: 'Pairing failed',
        message: error.message || 'Something went wrong while pairing. Please try again.',
        retryLabel: 'Request new code',
      };
  }
}

export default function PairPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const deviceId = decodeURIComponent(String(params?.id || ''));
  const snapshot = useBridge();
  const ready = snapshot.status === 'ready';
  const state = snapshot.state;

  const [phase, setPhase] = useState<Phase>('waiting');
  const [code, setCode] = useState('');
  const [error, setError] = useState<PairError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [nickname, setNickname] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<PairError | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const startedRef = useRef(false);
  const hadPairingRef = useRef(false);

  const pairing =
    state?.connection.activeDeviceId === deviceId && state.connection.status === 'pairing'
      ? state.connection.pairing
      : null;

  // Remember that the connector actually reported an active pairing request.
  // When the TV expires its TTL, the bridge clears `pairing` without an error,
  // so we detect the disappearance of a request we previously saw.
  useEffect(() => {
    if (pairing) hadPairingRef.current = true;
  }, [pairing]);
  const codeLength = pairing?.codeLength || 6;
  const expiresAt = pairing?.expiresAt || null;
  const attemptsRemaining = pairing?.attemptsRemaining;
  const remainingMs = expiresAt ? Math.max(0, expiresAt - now) : 0;

  const device = useMemo(() => {
    if (!state) return null;
    const saved = state.saved.find((item) => item.id === deviceId);
    if (saved) return { name: saved.nickname || saved.tv.name, model: saved.model, manufacturer: saved.manufacturer };
    const discovered = state.discovered.find((item) => item.id === deviceId);
    if (discovered) return { name: discovered.name, model: discovered.model, manufacturer: discovered.manufacturer };
    if (state.activeDevice?.id === deviceId) {
      return {
        name: state.activeDevice.nickname || state.activeDevice.name || 'Android TV',
        model: state.activeDevice.model || '',
        manufacturer: state.activeDevice.manufacturer || '',
      };
    }
    return null;
  }, [state, deviceId]);

  const beginPairing = useCallback(
    async (mode: 'initial' | 'restart') => {
      if (mode === 'initial') setPhase('starting');
      else {
        hadPairingRef.current = false;
        setRestarting(true);
      }
      setError(null);
      try {
        await bridgeClient.pairBegin(deviceId);
        hadPairingRef.current = true;
        setPhase('code');
        setCode('');
        setFocused(true);
        setTimeout(() => inputRef.current?.focus(), 60);
      } catch (err) {
        const pairError: PairError =
          err instanceof ApiError
            ? { code: err.code, message: err.message, attemptsRemaining: err.extra.attemptsRemaining }
            : { code: 'PAIR_START_FAILED', message: 'Could not start pairing.' };
        if (mode === 'initial') {
          setError(pairError);
          setPhase('fatal');
        } else {
          setError(pairError);
          setPhase('code');
        }
      } finally {
        if (mode === 'restart') setRestarting(false);
      }
    },
    [deviceId],
  );

  // Start (or adopt an already active) pairing session once the connector is ready.
  useEffect(() => {
    if (!ready || startedRef.current) return;
    startedRef.current = true;
    const current = snapshot.state;
    if (!deviceId) {
      setError({ code: 'DEVICE_NOT_FOUND', message: 'No television was selected.' });
      setPhase('fatal');
      return;
    }
    if (
      current?.connection.activeDeviceId === deviceId &&
      current.connection.status === 'pairing' &&
      current.connection.pairing
    ) {
      setPhase('code');
      setTimeout(() => inputRef.current?.focus(), 60);
      return;
    }
    if (current?.connection.activeDeviceId === deviceId && current.connection.status === 'connected') {
      router.replace('/remote');
      return;
    }
    void beginPairing('initial');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, deviceId]);

  // Countdown ticker while entering the code.
  useEffect(() => {
    if (phase !== 'code') return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [phase]);

  // React to the TV closing or cancelling the pairing request.
  const pairingLost =
    phase === 'code' &&
    ready &&
    Boolean(state) &&
    state?.connection.activeDeviceId !== deviceId &&
    !restarting;
  // The TV dropped the request after its TTL: the bridge cleared `pairing`
  // while the device is still the active one.
  const pairingVanished =
    phase === 'code' &&
    ready &&
    !restarting &&
    hadPairingRef.current &&
    !pairing &&
    state?.connection.activeDeviceId === deviceId;
  const expired =
    phase === 'code' &&
    !error &&
    !pairingLost &&
    ((Boolean(expiresAt) && remainingMs <= 0) || pairingVanished);

  useEffect(() => {
    if (expired) {
      setError({
        code: 'PAIRING_EXPIRED',
        message: 'That code has expired. Request a new code on the TV.',
      });
    }
  }, [expired]);

  const handleCancel = useCallback(async () => {
    try {
      await bridgeClient.pairCancel(deviceId);
    } catch {
      // Leaving still resets local UI; the TV hides the code on timeout.
    }
    router.push('/connect');
  }, [deviceId, router]);

  const handleCodeChange = (raw: string) => {
    const next = digitsOnly(raw).slice(0, codeLength);
    setCode(next);
    if (error?.code === 'INVALID_CODE') setError(null);
    if (next.length === codeLength) inputRef.current?.blur();
  };

  const handleSubmit = async () => {
    if (submitting || code.length !== codeLength) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await bridgeClient.pairVerify(deviceId, code);
      if (!result?.verified) throw new ApiError({ code: 'NOT_VERIFIED', message: 'The TV did not confirm the pairing.' }, 502);
      setNickname(result.suggestedName || device?.name || 'My TV');
      setSaveError(null);
      setPhase('nickname');
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ code: err.code, message: err.message, attemptsRemaining: err.extra.attemptsRemaining });
        if (['INVALID_CODE', 'PAIRING_EXPIRED', 'PAIRING_LOCKED', 'PAIRING_NOT_FOUND', 'PAIRING_COOLDOWN'].includes(err.code)) {
          setCode('');
        }
      } else {
        setError({ code: 'VERIFY_FAILED', message: 'Could not verify the code. Check your connection and try again.' });
      }
      setTimeout(() => inputRef.current?.focus(), 80);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSave = async () => {
    const name = nickname.trim();
    if (!name || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await bridgeClient.pairComplete(deviceId, name);
      if (next.connection.status === 'connected') {
        router.replace('/remote');
      } else {
        // Saved and paired, but the live session dropped. Let the remote page
        // show the verified reconnect state instead of claiming success.
        router.replace('/remote');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setSaveError({ code: err.code, message: err.message });
      } else {
        setSaveError({ code: 'SAVE_FAILED', message: 'Could not save the device. Please try again.' });
      }
      setSaving(false);
    }
  };

  // ---------------------------------------------------------------- rendering

  if (!deviceId || snapshot.status === 'none' || snapshot.status === 'auth_required' || snapshot.status === 'unreachable') {
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader back="/connect" title="Pair TV" subtitle="Pairing" />
        <main className="mx-auto w-full max-w-xl px-4 pt-6 sm:px-6">
          {snapshot.status === 'loading' ? (
            <div className="card flex items-center gap-3 p-6 text-sm text-muted">
              <Spinner className="text-accent" /> Preparing pairing…
            </div>
          ) : (
            <ConnectorNotice />
          )}
        </main>
      </div>
    );
  }

  if (phase === 'fatal' && error) {
    const copy = errorCopy(error);
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader back="/connect" title="Pair TV" subtitle="Pairing could not start" />
        <main className="mx-auto w-full max-w-xl px-4 pt-8 sm:px-6">
          <div className="card p-6 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-bad/25 bg-bad/10 text-bad">
              <AlertTriangle className="h-6 w-6" aria-hidden="true" />
            </span>
            <h1 className="mt-4 text-xl font-bold tracking-tight text-ink">{copy.title}</h1>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">{copy.message}</p>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
              {copy.retryLabel ? (
                <button type="button" onClick={() => void beginPairing('initial')} className="btn-primary">
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  {copy.retryLabel}
                </button>
              ) : null}
              <Link href="/connect" className="btn-secondary">
                Scan for TVs
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (phase === 'waiting' || phase === 'starting' || (!pairing && phase === 'code' && restarting)) {
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader onBack={() => void handleCancel()} title="Pair TV" subtitle="Starting a secure session" />
        <main className="mx-auto w-full max-w-xl px-4 pt-8 sm:px-6">
          <div className="card flex flex-col items-center p-8 text-center">
            <Spinner className="h-7 w-7 text-accent" />
            <h1 className="mt-4 text-lg font-bold text-ink">Starting pairing session…</h1>
            <p className="mt-1 max-w-sm text-sm text-muted">
              Asking {device?.name || 'the TV'} for a temporary code. Watch your TV screen.
            </p>
          </div>
        </main>
      </div>
    );
  }

  if (phase === 'code' || phase === 'nickname') {
    // ------------------------------------------------------------------ code step
    if (phase === 'code') {
      const copy = error ? errorCopy(error) : null;
      const boxes = Array.from({ length: codeLength });
      return (
        <div className="min-h-[100dvh] pb-safe">
          <AppHeader onBack={() => void handleCancel()} title="Pair TV" subtitle={device?.name || 'Android TV'} />
          <main className="mx-auto w-full max-w-xl px-4 pt-6 sm:px-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <SectionLabel>Step 1 of 2</SectionLabel>
                <h1 className="mt-1 text-[26px] font-extrabold leading-tight tracking-[-0.025em] text-ink sm:text-[30px]">
                  PAIR YOUR TELEVISION
                </h1>
              </div>
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-accent/25 bg-accent/10 text-accent">
                <KeyRound className="h-5 w-5" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">Enter the code displayed on your TV.</p>

            <div className="card mt-5 p-5 sm:p-6">
              <div
                role="group"
                aria-label={`${codeLength}-digit pairing code`}
                className="relative"
                onClick={() => inputRef.current?.focus()}
              >
                <div className="flex justify-center gap-2 sm:gap-2.5">
                  {boxes.map((_, index) => {
                    const digit = code[index] || '';
                    const active = focused && (index === code.length || (code.length === codeLength && index === codeLength - 1));
                    return (
                      <div
                        key={index}
                        className={cn(
                          'flex h-[58px] w-[46px] items-center justify-center rounded-2xl border text-[26px] font-bold tabular-nums transition sm:h-[64px] sm:w-[52px]',
                          digit ? 'border-accent/50 bg-accent/10 text-ink' : 'border-line/10 bg-surface text-ink',
                          active && 'border-accent ring-4 ring-accent/15',
                          error?.code === 'INVALID_CODE' && 'border-bad/50',
                        )}
                      >
                        {digit || <span className="text-muted/40">•</span>}
                      </div>
                    );
                  })}
                </div>
                <input
                  ref={inputRef}
                  value={code}
                  onChange={(event) => handleCodeChange(event.target.value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleSubmit();
                  }}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={codeLength}
                  disabled={submitting || restarting}
                  aria-label={`${codeLength}-digit pairing code shown on your TV`}
                  className="absolute inset-0 h-full w-full cursor-text opacity-0 disabled:cursor-not-allowed"
                />
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-muted">
                {typeof attemptsRemaining === 'number' ? (
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    {attemptsRemaining} attempt{attemptsRemaining === 1 ? '' : 's'} remaining
                  </span>
                ) : null}
                {expiresAt ? (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 tabular-nums',
                      remainingMs <= 20000 && 'font-semibold text-warn',
                    )}
                  >
                    <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
                    {remainingMs > 0 ? `Expires in ${formatCountdown(remainingMs)}` : 'Code expired'}
                  </span>
                ) : null}
              </div>

              {copy ? (
                <Notice tone="error" title={copy.title} className="mt-4">
                  {copy.message}
                  {copy.retryLabel ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => void beginPairing('restart')}
                        disabled={restarting}
                        className="btn-secondary btn-sm"
                      >
                        {restarting ? <Spinner className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                        {copy.retryLabel}
                      </button>
                    </div>
                  ) : null}
                </Notice>
              ) : null}

              {pairingLost ? (
                <Notice tone="warning" title="Pairing request closed" className="mt-4">
                  The TV closed or cancelled this pairing request. Your TV screen should no longer show a code.
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => void beginPairing('restart')} className="btn-secondary btn-sm">
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Start new pairing
                    </button>
                    <Link href="/connect" className="btn-ghost btn-sm">
                      Scan for TVs
                    </Link>
                  </div>
                </Notice>
              ) : null}

              <div className="mt-5 flex gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={code.length !== codeLength || submitting || restarting}
                  className="btn-primary h-[52px] flex-1 text-[15px]"
                >
                  {submitting ? (
                    <>
                      <Spinner className="h-4 w-4" /> Verifying…
                    </>
                  ) : (
                    'CONNECT'
                  )}
                </button>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void beginPairing('restart')}
                  disabled={restarting || submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg px-1 py-2 text-[13px] font-semibold text-muted transition hover:text-ink disabled:opacity-40"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', restarting && 'animate-spin')} aria-hidden="true" />
                  New code on TV
                </button>
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  className="rounded-lg px-1 py-2 text-[13px] font-semibold text-muted transition hover:text-ink"
                >
                  Cancel pairing
                </button>
              </div>
            </div>

            <div className="card-quiet mt-4 flex gap-4 p-4">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-card text-accent">
                <Tv className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 text-[13px] leading-relaxed">
                <p className="font-semibold text-ink">On your TV screen</p>
                <p className="mt-0.5 text-muted">
                  The companion app should say <span className="font-semibold text-ink">“Pair Your Device”</span> and show a
                  temporary {codeLength}-digit code under “Enter this code on your phone”. The code stays on the TV and is never
                  sent to this phone.
                </p>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted">
              <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
              Pairing with <span className="font-semibold text-ink">{device?.name || 'Android TV'}</span>
              {device?.model ? <span className="truncate">· {device.model}</span> : null}
            </div>
          </main>
        </div>
      );
    }

    // ------------------------------------------------------------- nickname step
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader onBack={() => router.push('/devices')} title="Name your TV" subtitle="Step 2 of 2" />
        <main className="mx-auto w-full max-w-xl px-4 pt-6 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-ok/30 bg-ok/10 text-ok">
              <Check className="h-6 w-6" strokeWidth={2.6} aria-hidden="true" />
            </span>
            <div>
              <p className="text-[13px] font-semibold text-ok">Code verified by the TV</p>
              <p className="text-xs text-muted">An authenticated session is now active.</p>
            </div>
          </div>

          <div className="mt-5">
            <SectionLabel>Almost done</SectionLabel>
            <h1 className="mt-1 text-[28px] font-extrabold leading-tight tracking-[-0.03em] text-ink sm:text-[32px]">
              NAME YOUR TELEVISION
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
              Give your TV a name so you can easily identify it.
            </p>
          </div>

          <form
            className="card mt-5 p-5 sm:p-6"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <label htmlFor="tv-nickname" className="section-label">
              TV nickname
            </label>
            <input
              id="tv-nickname"
              value={nickname}
              onChange={(event) => setNickname(event.target.value.slice(0, 40))}
              placeholder="Living Room TV"
              autoComplete="off"
              autoFocus
              maxLength={40}
              disabled={saving}
              className="input mt-2.5"
            />
            <div className="mt-1.5 flex justify-between text-xs text-muted">
              <span>Shown on this phone only.</span>
              <span className="tabular-nums">{nickname.trim().length}/40</span>
            </div>

            {saveError ? (
              <Notice tone="error" title="Could not finish saving" className="mt-4">
                {saveError.message}
                {saveError.code === 'PAIRING_SAVED_OFFLINE' ? (
                  <div className="mt-3">
                    <Link href="/devices" className="btn-secondary btn-sm">
                      Go to My Devices
                    </Link>
                  </div>
                ) : null}
              </Notice>
            ) : null}

            <button
              type="submit"
              disabled={!nickname.trim() || saving}
              className="btn-primary mt-5 h-[52px] w-full tracking-[0.06em]"
            >
              {saving ? (
                <>
                  <Spinner className="h-4 w-4" /> Saving…
                </>
              ) : (
                'SAVE DEVICE'
              )}
            </button>
            <p className="mt-3 text-center text-xs leading-relaxed text-muted">
              The pairing token is encrypted and stored by your connector, never in this browser’s LocalStorage.
            </p>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader onBack={() => void handleCancel()} title="Pair TV" subtitle="Starting a secure session" />
      <main className="mx-auto w-full max-w-xl px-4 pt-8 sm:px-6">
        <div className="card flex flex-col items-center p-8 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-accent" aria-hidden="true" />
          <p className="mt-4 text-sm text-muted">Finishing pairing…</p>
        </div>
      </main>
    </div>
  );
}
