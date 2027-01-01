'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerDownLeft,
  FastForward,
  Home,
  Layers,
  Menu as MenuIcon,
  Mic,
  Play,
  Power,
  Rewind,
  SendHorizontal,
  Settings,
  SkipBack,
  SkipForward,
  Tv,
  Undo2,
  Unplug,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectionStatus } from '@/components/ConnectionStatus';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { Notice, SectionLabel, Spinner } from '@/components/ui';
import { useRemoteControl, type HoldHandlers } from '@/hooks/useRemoteControl';
import { useWakeLock } from '@/hooks/useWakeLock';
import { bridgeClient, ApiError } from '@/services/communication/bridge-client';
import { actionSupported, unsupportedReason } from '@/lib/remote';
import { cn, qualityLabel } from '@/lib/format';
import type { Capabilities, RemoteAction } from '@/types';

interface KeyProps {
  action: RemoteAction;
  label: string;
  supported: boolean;
  pressed: boolean;
  handlers: HoldHandlers;
  className?: string;
  children: ReactNode;
  title?: string;
}

function Key({ action, label, supported, pressed, handlers, className, children, title }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title || (!supported ? `${label} is not supported on this TV` : label)}
      disabled={!supported}
      data-pressed={pressed && supported ? 'true' : 'false'}
      data-disabled={!supported ? 'true' : 'false'}
      {...handlers}
      className={cn(
        'remote-key relative flex select-none items-center justify-center border border-line/10 bg-raised text-ink transition-[transform,background-color,filter] duration-100 active:bg-card focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-accent/30',
        className,
      )}
    >
      {children}
    </button>
  );
}

function UnsupportedNote({ actions, capabilities }: { actions: RemoteAction[]; capabilities: Capabilities }) {
  const missing = actions.filter((action) => !actionSupported(capabilities, action));
  if (missing.length === 0) return null;
  return (
    <ul className="mt-2.5 space-y-1">
      {missing.map((action) => (
        <li key={action} className="flex items-start gap-1.5 text-[12px] leading-relaxed text-muted">
          <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted/70" aria-hidden="true" />
          <span>
            <span className="font-semibold text-ink/80">{actionLabel(action)} disabled:</span> {unsupportedReason(action, capabilities)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function actionLabel(action: RemoteAction): string {
  return action
    .split('_')
    .map((part) => (part === 'OK' ? 'OK' : part.charAt(0) + part.slice(1).toLowerCase()))
    .join(' ');
}

export default function RemotePage() {
  const router = useRouter();
  const {
    snapshot,
    state,
    smooth,
    connected,
    pressed,
    feedback,
    dismissFeedback,
    lastAck,
    pending,
    holdProps,
    sendText,
    sendSingle,
    prefs,
  } = useRemoteControl();
  const [text, setText] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Keeps the iPhone screen awake while the remote is open, when the browser supports it.
  useWakeLock(prefs.keepAwake && connected);

  const activeTv = state?.activeTv || null;
  const active = Boolean(state?.activeDevice && activeTv && activeTv.status !== 'disconnected');
  const capabilities: Capabilities = activeTv?.capabilities || state?.activeDevice?.capabilities || {};
  const reconnecting = Boolean(state?.connection.reconnecting) || activeTv?.status === 'reconnecting';
  const nickname = state?.activeDevice?.nickname || activeTv?.info?.name || 'Android TV';
  const layout = prefs.layout;

  const handleDisconnect = async () => {
    if (disconnecting) return;
    const ok = window.confirm(`Disconnect from ${nickname}? The TV stays paired in My Devices.`);
    if (!ok) return;
    setDisconnecting(true);
    setActionError(null);
    try {
      await bridgeClient.disconnect();
      router.push('/');
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : 'Could not disconnect. Check your connector.');
      setDisconnecting(false);
    }
  };

  const handleSendText = async (event?: FormEvent) => {
    event?.preventDefault();
    if (sendingText) return;
    if (!text) return;
    setSendingText(true);
    const ok = await sendText(text);
    if (ok) setText('');
    setSendingText(false);
  };

  // ---------------------------------------------------------------- not ready

  if (snapshot.status === 'loading') {
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader back="/" title="Remote" subtitle="Connecting to your connector…" showSettings />
        <main className="mx-auto w-full max-w-xl px-4 pt-8 sm:px-6">
          <div className="card flex items-center gap-3 p-6 text-sm text-muted">
            <Spinner className="text-accent" /> Loading your remote…
          </div>
        </main>
      </div>
    );
  }

  if (snapshot.status !== 'ready') {
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader back="/" title="Remote" subtitle="Connector not available" showSettings />
        <main className="mx-auto w-full max-w-xl px-4 pt-6 sm:px-6">
          <ConnectorNotice />
          <div className="mt-4 flex justify-center">
            <Link href="/devices" className="btn-ghost btn-sm">
              View saved devices
            </Link>
          </div>
        </main>
      </div>
    );
  }

  if (!state || !active) {
    return (
      <div className="min-h-[100dvh] pb-safe">
        <AppHeader back="/" title="Remote" subtitle="No TV connected" showSettings />
        <main className="mx-auto w-full max-w-xl px-4 pt-8 sm:px-6">
          <div className="card flex flex-col items-center px-6 py-10 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-3xl border border-line/10 bg-raised text-muted">
              <Tv className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="mt-5 text-lg font-bold tracking-tight text-ink">No TV connected</h1>
            <p className="mt-1.5 max-w-xs text-sm leading-relaxed text-muted">
              Connect to a paired television to open its remote. A saved device is only shown as connected after the TV verifies
              the session.
            </p>
            <div className="mt-6 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
              <Link href="/devices" className="btn-primary">
                Choose a TV
              </Link>
              <Link href="/connect" className="btn-secondary">
                Connect TV
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const subtitle = connected
    ? `Connected · ${qualityLabel(state.latency.quality)}`
    : reconnecting
      ? 'Reconnecting to TV…'
      : 'Connecting to TV…';

  const dpadSupported = actionSupported(capabilities, 'UP');
  const dpadWidth = layout.dpadSize === 'large' ? 'min(84vw, 316px)' : 'min(78vw, 288px)';

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader
        back="/"
        title={nickname}
        subtitle={subtitle}
        right={
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              disabled={disconnecting}
              className="icon-btn"
              aria-label="Disconnect TV"
              title="Disconnect TV"
            >
              {disconnecting ? <Spinner className="h-4 w-4" /> : <Unplug className="h-[18px] w-[18px]" aria-hidden="true" />}
            </button>
            <Link href="/settings" className="icon-btn" aria-label="Remote settings" title="Settings">
              <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
            </Link>
          </div>
        }
      />

      <main className="remote-surface mx-auto w-full max-w-md px-4 pt-4 sm:px-6">
        {actionError ? (
          <Notice tone="error" title="Disconnect failed" className="mb-4">
            {actionError}
          </Notice>
        ) : null}

        {reconnecting ? (
          <Notice tone="warning" title="Connection interrupted — recovering" className="mb-4">
            Smooth Mode is reconnecting to the TV automatically. Controls resume as soon as the session is verified again.
          </Notice>
        ) : null}

        <ConnectionStatus snapshot={snapshot} state={state} lastAck={lastAck} />

        {feedback ? (
          <div
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'mt-3 flex items-start gap-3 rounded-2xl border p-3.5 text-sm',
              feedback.tone === 'error'
                ? 'border-bad/30 bg-bad/10'
                : feedback.tone === 'success'
                  ? 'border-ok/30 bg-ok/10'
                  : 'border-accent/25 bg-accent/10',
            )}
          >
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink">{feedback.title}</p>
              <p className="mt-0.5 text-[13px] leading-relaxed text-ink/80">{feedback.message}</p>
            </div>
            <button
              type="button"
              onClick={dismissFeedback}
              className="-m-1 shrink-0 rounded-lg p-1.5 text-muted transition hover:text-ink"
              aria-label="Dismiss message"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Power */}
        <section aria-label="Power" className="mt-4">
          <div className="card flex items-center justify-between gap-3 p-3.5 pl-4">
            <div className="min-w-0">
              <p className="text-sm font-bold text-ink">Power</p>
              <p className="mt-0.5 text-[12px] leading-snug text-muted">
                {actionSupported(capabilities, 'POWER')
                  ? capabilities.power === 'lock'
                    ? 'Locks the TV screen. Unlock with your physical remote.'
                    : 'Power control via the TV companion.'
                  : 'Not available on this TV companion.'}
              </p>
            </div>
            <Key
              action="POWER"
              label="Power"
              supported={actionSupported(capabilities, 'POWER')}
              pressed={pressed.has('POWER')}
              handlers={holdProps('POWER')}
              className="h-12 shrink-0 rounded-2xl px-4"
            >
              <Power className="h-[18px] w-[18px]" aria-hidden="true" />
              <span className="text-sm font-semibold">Power</span>
            </Key>
          </div>
        </section>

        {/* D-pad */}
        <section aria-label="Directional pad" className="mt-5">
          <div className="relative mx-auto" style={{ width: dpadWidth, maxWidth: '100%' }}>
            <div
              className="relative aspect-square w-full rounded-full border border-line/10 bg-card shadow-dpad"
              style={{ touchAction: 'none' }}
            >
              <div className="pointer-events-none absolute inset-[3.5%] rounded-full border border-line/[0.05]" />
              <div className="pointer-events-none absolute inset-[30%] rounded-full border border-line/[0.07] bg-surface/60" />
              <div className="relative grid h-full w-full grid-cols-3 grid-rows-3 place-items-center p-[7%]">
                <span />
                <Key
                  action="UP"
                  label="Up"
                  supported={dpadSupported}
                  pressed={pressed.has('UP')}
                  handlers={holdProps('UP')}
                  className="h-[86%] w-[92%] rounded-[26px]"
                >
                  <ChevronUp className="h-7 w-7" strokeWidth={2.6} aria-hidden="true" />
                </Key>
                <span />

                <Key
                  action="LEFT"
                  label="Left"
                  supported={dpadSupported}
                  pressed={pressed.has('LEFT')}
                  handlers={holdProps('LEFT')}
                  className="h-[86%] w-[92%] rounded-[26px]"
                >
                  <ChevronLeft className="h-7 w-7" strokeWidth={2.6} aria-hidden="true" />
                </Key>
                <Key
                  action="OK"
                  label="OK"
                  supported={actionSupported(capabilities, 'OK')}
                  pressed={pressed.has('OK')}
                  handlers={holdProps('OK')}
                  className="h-[92%] w-[92%] rounded-full border-transparent bg-accent text-[17px] font-extrabold tracking-[0.08em] text-white shadow-glow active:bg-accent"
                >
                  OK
                </Key>
                <Key
                  action="RIGHT"
                  label="Right"
                  supported={dpadSupported}
                  pressed={pressed.has('RIGHT')}
                  handlers={holdProps('RIGHT')}
                  className="h-[86%] w-[92%] rounded-[26px]"
                >
                  <ChevronRight className="h-7 w-7" strokeWidth={2.6} aria-hidden="true" />
                </Key>

                <span />
                <Key
                  action="DOWN"
                  label="Down"
                  supported={dpadSupported}
                  pressed={pressed.has('DOWN')}
                  handlers={holdProps('DOWN')}
                  className="h-[86%] w-[92%] rounded-[26px]"
                >
                  <ChevronDown className="h-7 w-7" strokeWidth={2.6} aria-hidden="true" />
                </Key>
                <span />
              </div>
            </div>
          </div>
          <p className="mt-2.5 text-center text-[11.5px] text-muted">
            {!dpadSupported
              ? unsupportedReason('UP', capabilities)
              : smooth
                ? 'Press for one step · hold to repeat'
                : 'Tap for one step · turn on Smooth Mode for hold-to-repeat'}
          </p>
        </section>

        {/* Navigation */}
        <section aria-label="Navigation" className="mt-5">
          <SectionLabel>Navigation</SectionLabel>
          <div className="mt-2.5 grid grid-cols-4 gap-2">
            {(
              [
                { action: 'BACK' as RemoteAction, label: 'Back', icon: Undo2 },
                { action: 'HOME' as RemoteAction, label: 'Home', icon: Home },
                { action: 'MENU' as RemoteAction, label: 'Menu', icon: MenuIcon },
                { action: 'RECENTS' as RemoteAction, label: 'Recents', icon: Layers },
              ]
            ).map((item) => (
              <Key
                key={item.action}
                action={item.action}
                label={item.label}
                supported={actionSupported(capabilities, item.action)}
                pressed={pressed.has(item.action)}
                handlers={holdProps(item.action)}
                className="h-[66px] flex-col gap-1 rounded-2xl bg-card"
              >
                <item.icon className="h-[19px] w-[19px]" aria-hidden="true" />
                <span className="text-[11px] font-semibold text-muted">{item.label}</span>
              </Key>
            ))}
          </div>
          <UnsupportedNote actions={['MENU', 'BACK', 'HOME', 'RECENTS']} capabilities={capabilities} />
        </section>

        {/* Volume */}
        <section aria-label="Volume" className="mt-5">
          <SectionLabel>Volume</SectionLabel>
          <div className="mt-2.5 grid grid-cols-3 gap-2">
            <Key
              action="VOLUME_DOWN"
              label="Volume down"
              supported={actionSupported(capabilities, 'VOLUME_DOWN')}
              pressed={pressed.has('VOLUME_DOWN')}
              handlers={holdProps('VOLUME_DOWN')}
              className="h-[60px] flex-col gap-0.5 rounded-2xl bg-card"
            >
              <Volume1 className="h-5 w-5" aria-hidden="true" />
              <span className="text-[11px] font-semibold text-muted">Vol −</span>
            </Key>
            <Key
              action="VOLUME_UP"
              label="Volume up"
              supported={actionSupported(capabilities, 'VOLUME_UP')}
              pressed={pressed.has('VOLUME_UP')}
              handlers={holdProps('VOLUME_UP')}
              className="h-[60px] flex-col gap-0.5 rounded-2xl bg-card"
            >
              <Volume2 className="h-5 w-5" aria-hidden="true" />
              <span className="text-[11px] font-semibold text-muted">Vol +</span>
            </Key>
            <Key
              action="MUTE"
              label="Mute"
              supported={actionSupported(capabilities, 'MUTE')}
              pressed={pressed.has('MUTE')}
              handlers={holdProps('MUTE')}
              className="h-[60px] flex-col gap-0.5 rounded-2xl bg-card"
            >
              <VolumeX className="h-5 w-5" aria-hidden="true" />
              <span className="text-[11px] font-semibold text-muted">Mute</span>
            </Key>
          </div>
          <UnsupportedNote actions={['VOLUME_UP', 'VOLUME_DOWN', 'MUTE']} capabilities={capabilities} />
        </section>

        {/* Media */}
        {layout.showMedia ? (
          <section aria-label="Media playback" className="mt-5">
            <SectionLabel>Media</SectionLabel>
            <div className="mt-2.5 grid grid-cols-5 gap-2">
              {(
                [
                  { action: 'PREVIOUS' as RemoteAction, label: 'Previous', icon: SkipBack },
                  { action: 'REWIND' as RemoteAction, label: 'Rewind', icon: Rewind },
                  { action: 'PLAY_PAUSE' as RemoteAction, label: 'Play or pause', icon: Play, primary: true },
                  { action: 'FAST_FORWARD' as RemoteAction, label: 'Fast forward', icon: FastForward },
                  { action: 'NEXT' as RemoteAction, label: 'Next', icon: SkipForward },
                ]
              ).map((item) => (
                <Key
                  key={item.action}
                  action={item.action}
                  label={item.label}
                  supported={actionSupported(capabilities, item.action)}
                  pressed={pressed.has(item.action)}
                  handlers={holdProps(item.action)}
                  className={cn(
                    'aspect-square h-auto w-full rounded-full bg-card',
                    item.primary && 'border-transparent bg-accent text-white shadow-glow active:bg-accent',
                    item.action === 'REWIND' || item.action === 'FAST_FORWARD' ? 'bg-card' : '',
                  )}
                >
                  <item.icon
                    className={cn('h-[20px] w-[20px]', item.primary && 'h-[22px] w-[22px]')}
                    fill={item.primary ? 'currentColor' : 'none'}
                    aria-hidden="true"
                  />
                </Key>
              ))}
            </div>
            <UnsupportedNote actions={['PLAY_PAUSE', 'PREVIOUS', 'NEXT', 'REWIND', 'FAST_FORWARD']} capabilities={capabilities} />
          </section>
        ) : null}

        {/* Tools: keyboard, text entry, Enter, voice */}
        {layout.showTools ? (
          <section aria-label="Keyboard and voice" className="mt-5">
            <SectionLabel>Keyboard &amp; Voice</SectionLabel>
            <div className="card mt-2.5 p-4">
              <form onSubmit={(event) => void handleSendText(event)} className="flex items-center gap-2">
                <input
                  value={text}
                  onChange={(event) => setText(event.target.value.slice(0, 500))}
                  placeholder={actionSupported(capabilities, 'TEXT_INPUT') ? 'Type text for the TV…' : 'Text entry unavailable'}
                  aria-label="Text to send to the TV"
                  enterKeyHint="send"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={500}
                  disabled={!actionSupported(capabilities, 'TEXT_INPUT')}
                  className="input min-w-0 flex-1 rounded-2xl py-3"
                />
                <button
                  type="submit"
                  disabled={!text || sendingText || !actionSupported(capabilities, 'TEXT_INPUT')}
                  className="btn-primary h-[48px] w-[48px] shrink-0 rounded-2xl p-0"
                  aria-label="Send text to the TV"
                  title="Send text to the TV"
                >
                  {sendingText ? <Spinner className="h-4 w-4" /> : <SendHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />}
                </button>
              </form>
              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                Sends text to the text field that currently has focus on the TV. If no text field is focused, the TV rejects it.
              </p>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <Key
                  action="ENTER"
                  label="Enter"
                  supported={actionSupported(capabilities, 'ENTER')}
                  pressed={pressed.has('ENTER')}
                  handlers={holdProps('ENTER')}
                  className="h-[48px] gap-2 rounded-2xl bg-card text-sm font-semibold"
                >
                  <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
                  ENTER
                </Key>
                <button
                  type="button"
                  onClick={() => void sendSingle('VOICE')}
                  disabled={!actionSupported(capabilities, 'VOICE')}
                  title={
                    actionSupported(capabilities, 'VOICE')
                      ? 'Open voice search on the TV'
                      : unsupportedReason('VOICE', capabilities)
                  }
                  className="btn-secondary h-[48px] rounded-2xl bg-card text-sm font-semibold disabled:pointer-events-none disabled:opacity-35"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  Voice search
                </button>
              </div>
              <UnsupportedNote actions={['TEXT_INPUT', 'ENTER', 'VOICE']} capabilities={capabilities} />
            </div>
          </section>
        ) : null}

        <div className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-line/[0.07] bg-surface px-4 py-3 text-[12px] text-muted">
          <span>
            {smooth ? 'Smooth Mode is on · WebSocket command path' : 'Standard mode · one REST command per tap'}
            {pending > 0 ? ` · ${pending} in flight` : ''}
          </span>
          <Link href="/settings#remote" className="shrink-0 font-semibold text-accent">
            Change
          </Link>
        </div>
      </main>
    </div>
  );
}
