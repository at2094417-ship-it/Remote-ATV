'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BellRing,
  ChevronRight,
  Cloud,
  Info,
  KeyRound,
  LayoutGrid,
  Moon,
  Monitor,
  Plug,
  RefreshCw,
  ScanLine,
  Share,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Tv,
  Unplug,
  Vibrate,
  Volume2,
  VolumeX,
  Wifi,
  Zap,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { ConnectorNotice } from '@/components/ConnectorNotice';
import { DeviceManagerCard } from '@/components/DeviceManagerCard';
import { Toggle, Notice, SectionLabel, Spinner } from '@/components/ui';
import { usePreferences } from '@/components/Providers';
import { useBridge } from '@/hooks/useBridge';
import { useDevices } from '@/hooks/useDevices';
import { wakeLockSupported } from '@/hooks/useWakeLock';
import { ApiError, bridgeClient, normalizeConnectorUrl, type BridgeSnapshot } from '@/services/communication/bridge-client';
import { APP_NAME, APP_VERSION } from '@/lib/constants';
import { cn } from '@/lib/format';
import type { ThemePreference } from '@/types';

function SettingsSection({
  id,
  label,
  title,
  description,
  icon,
  children,
}: {
  id: string;
  label: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24">
      <div className="mb-3 flex items-start gap-3">
        {icon ? (
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line/10 bg-card text-accent">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <SectionLabel>{label}</SectionLabel>
          <h2 id={`${id}-title`} className="mt-0.5 text-[20px] font-bold tracking-tight text-ink">
            {title}
          </h2>
          {description ? <p className="mt-1 text-[13px] leading-relaxed text-muted">{description}</p> : null}
        </div>
      </div>
      <div className="card overflow-hidden">{children}</div>
    </section>
  );
}

function Row({
  title,
  description,
  icon,
  right,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('border-b border-line/[0.06] px-4 py-4 last:border-b-0 sm:px-5', className)}>
      <div className={cn('flex items-start gap-3', Boolean(children) && 'mb-3')}>
        {icon ? <span className="mt-0.5 shrink-0 text-muted">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-ink">{title}</p>
          {description ? <div className="mt-0.5 text-[13px] leading-relaxed text-muted">{description}</div> : null}
        </div>
        {right ? <div className="ml-2 shrink-0">{right}</div> : null}
      </div>
      {children}
    </div>
  );
}

function connectorSummary(snapshot: BridgeSnapshot): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; detail: string } {
  switch (snapshot.status) {
    case 'ready':
      return {
        label: 'Connected',
        tone: 'ok',
        detail: `Connector v${snapshot.connector.health?.version || '?'} reachable${snapshot.wsConnected ? ' · realtime WebSocket open' : ' · realtime WebSocket reconnecting'}`,
      };
    case 'auth_required':
      return { label: 'Access code required', tone: 'warn', detail: 'This connector is locked until you enter its access code.' };
    case 'unreachable':
      return { label: 'Unreachable', tone: 'bad', detail: snapshot.connector.message || 'The connector did not answer.' };
    case 'none':
      return { label: 'Not linked', tone: 'muted', detail: snapshot.connector.message || 'No connector is linked to this page.' };
    case 'incompatible':
      return { label: 'Unsupported', tone: 'bad', detail: 'The URL answered, but not as a REMOTE ANDROID TV connector.' };
    default:
      return { label: 'Checking…', tone: 'muted', detail: 'Probing the connector…' };
  }
}

export default function SettingsPage() {
  const router = useRouter();
  const snapshot = useBridge();
  const { prefs, updatePrefs, updateLayout, resetLayout, resolvedTheme } = usePreferences();
  const { devices, bridgeReady, checking, removeLocalDevice } = useDevices();
  const state = snapshot.state;
  const ready = snapshot.status === 'ready';
  const bridgeSettings = state?.settings;
  const connection = state?.connection;
  const activeDevice = state?.activeDevice;

  const [urlInput, setUrlInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [initialized, setInitialized] = useState(false);
  const [connectorBusy, setConnectorBusy] = useState(false);
  const [connectorMessage, setConnectorMessage] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [bridgeMessage, setBridgeMessage] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [actionBusy, setActionBusy] = useState<'scan' | 'disconnect' | null>(null);
  const [caps, setCaps] = useState({ vibration: false, audio: false, wakeLock: false, standalone: false });

  useEffect(() => {
    if (!initialized) {
      setUrlInput(snapshot.connector.custom ? snapshot.connector.baseUrl : '');
      setInitialized(true);
    }
  }, [initialized, snapshot.connector]);

  useEffect(() => {
    let audio = false;
    try {
      audio = Boolean(window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
    } catch {
      audio = false;
    }
    setCaps({
      vibration: typeof navigator.vibrate === 'function',
      audio,
      wakeLock: wakeLockSupported(),
      standalone:
        window.matchMedia('(display-mode: standalone)').matches ||
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
    });
    // Deep link sections like #connector from other pages.
    if (window.location.hash) {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
    }
  }, []);

  // ------------------------------------------------------------------ actions

  const submitConnector = async (urlValue: string, codeValue: string, mode: 'configure' | 'code-only' = 'configure') => {
    setConnectorBusy(true);
    setConnectorMessage(null);
    try {
      const next =
        mode === 'code-only'
          ? await bridgeClient.submitAccessCode(codeValue)
          : await bridgeClient.configureConnector(urlValue, codeValue);
      if (next.status === 'ready') {
        setConnectorMessage({
          tone: 'success',
          text: `Connected to connector v${next.connector.health?.version || '?'} at ${next.connector.baseUrl}.`,
        });
        setCodeInput('');
        setUrlInput(next.connector.custom ? next.connector.baseUrl : '');
      } else if (next.status === 'auth_required') {
        setConnectorMessage({
          tone: 'error',
          text: codeValue.trim()
            ? 'That access code was not accepted. Check the 8-character code in the connector terminal (it is case-insensitive).'
            : 'This connector requires its access code. Enter the 8-character code shown in the connector terminal.',
        });
      } else if (next.status === 'unreachable') {
        setConnectorMessage({ tone: 'error', text: next.connector.message || 'Could not reach that connector URL.' });
      } else if (next.status === 'none') {
        setConnectorMessage({
          tone: 'info',
          text: 'No connector API answered on this page’s own address. Run “npm run connector” (or “npm run dev” locally), or enter the URL of a connector on your Wi-Fi above.',
        });
      } else {
        setConnectorMessage({ tone: 'info', text: 'Checking connector…' });
      }
    } catch (error) {
      setConnectorMessage({
        tone: 'error',
        text: error instanceof ApiError ? error.message : 'Could not save the connector settings.',
      });
    } finally {
      setConnectorBusy(false);
    }
  };

  const handleUrlSubmit = () => {
    if (connectorBusy) return;
    const normalized = normalizeConnectorUrl(urlInput);
    if (normalized.error) {
      setConnectorMessage({ tone: 'error', text: normalized.error });
      return;
    }
    void submitConnector(normalized.url, codeInput);
  };

  const handleUseSameOrigin = async () => {
    if (connectorBusy) return;
    setConnectorBusy(true);
    setConnectorMessage(null);
    try {
      // Keep a session access code if one was typed for the same-origin connector.
      if (codeInput.trim()) await bridgeClient.configureConnector('', codeInput);
      else await bridgeClient.clearConnector();
      const next = bridgeClient.getSnapshot();
      setUrlInput('');
      if (next.status === 'ready') {
        setConnectorMessage({ tone: 'success', text: `Using this page’s connector at ${next.connector.baseUrl}.` });
        setCodeInput('');
      } else if (next.status === 'auth_required') {
        setConnectorMessage({ tone: 'info', text: 'This page’s connector is protected. Enter its access code and tap “Connect”.' });
      } else if (next.status === 'none') {
        setConnectorMessage({
          tone: 'info',
          text: 'This page is not served by a connector (for example on Vercel). Enter your connector URL above to link one.',
        });
      } else if (next.status === 'unreachable') {
        setConnectorMessage({ tone: 'error', text: next.connector.message || 'Connector unreachable.' });
      }
    } finally {
      setConnectorBusy(false);
    }
  };

  const updateBridgeSetting = async (patch: Record<string, boolean>, key: string) => {
    if (!ready || savingKey) return;
    setSavingKey(key);
    setBridgeMessage(null);
    try {
      await bridgeClient.updateSettings(patch);
    } catch (error) {
      setBridgeMessage({
        tone: 'error',
        text: error instanceof ApiError ? error.message : 'Could not update that setting.',
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleScan = async () => {
    if (!ready || actionBusy) return;
    setActionBusy('scan');
    setBridgeMessage(null);
    try {
      await bridgeClient.scan();
      router.push('/connect');
    } catch (error) {
      setBridgeMessage({
        tone: 'error',
        text: error instanceof ApiError ? error.message : 'Could not start scanning for TVs.',
      });
      setActionBusy(null);
    }
  };

  const handleDisconnect = async () => {
    if (!ready || !activeDevice || actionBusy) return;
    if (!window.confirm(`Disconnect from ${activeDevice.nickname}? It stays paired in My Devices.`)) return;
    setActionBusy('disconnect');
    setBridgeMessage(null);
    try {
      await bridgeClient.disconnect();
      setBridgeMessage({ tone: 'success', text: `Disconnected from ${activeDevice.nickname}.` });
    } catch (error) {
      setBridgeMessage({
        tone: 'error',
        text: error instanceof ApiError ? error.message : 'Could not disconnect from the TV.',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const summary = connectorSummary(snapshot);
  const summaryTone =
    summary.tone === 'ok'
      ? 'bg-ok/12 text-ok'
      : summary.tone === 'warn'
        ? 'bg-warn/12 text-warn'
        : summary.tone === 'bad'
          ? 'bg-bad/12 text-bad'
          : 'bg-line/[0.06] text-muted';

  return (
    <div className="min-h-[100dvh] pb-safe">
      <AppHeader back="/" title="Settings" subtitle="Connector, remote, devices and appearance" />

      <main className="mx-auto w-full max-w-2xl space-y-8 px-4 pt-6 sm:px-6">
        <ConnectorNotice />

        {bridgeMessage ? (
          <Notice tone={bridgeMessage.tone === 'error' ? 'error' : bridgeMessage.tone === 'success' ? 'success' : 'info'}>
            {bridgeMessage.text}
          </Notice>
        ) : null}

        {/* ------------------------------------------------------------ CONNECTOR */}
        <SettingsSection
          id="connector"
          label="Local control bridge"
          title="Connector"
          description="The connector discovers TVs on your Wi-Fi and keeps pairing tokens encrypted. A Vercel-hosted page reaches it through HTTPS with your access code."
          icon={<Cloud className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <div className="border-b border-line/[0.06] px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="section-label">Current connector</p>
                <p className="mt-1 truncate text-[15px] font-semibold text-ink">
                  {snapshot.connector.custom ? snapshot.connector.baseUrl : 'This page’s own connector'}
                </p>
                <p className="mt-0.5 break-words text-[12.5px] leading-relaxed text-muted">{summary.detail}</p>
              </div>
              <span className={cn('pill shrink-0', summaryTone)}>
                {snapshot.status === 'loading' ? <Spinner className="h-3 w-3" /> : null}
                {summary.label}
              </span>
            </div>
            {snapshot.connector.health ? (
              <p className="mt-2 text-[11.5px] text-muted">
                {snapshot.connector.health.name} v{snapshot.connector.health.version} · protocol v{snapshot.connector.health.protocol} ·{' '}
                {snapshot.connector.health.authRequired ? 'access code required' : 'open on this address'} ·{' '}
                {snapshot.connector.health.tls ? 'HTTPS' : 'HTTP'}
                {snapshot.browserRttMs !== null ? ` · phone ↔ connector ${snapshot.browserRttMs.toFixed(1)} ms` : ''}
              </p>
            ) : null}
          </div>

          <div className="border-b border-line/[0.06] px-4 py-4 sm:px-5">
            {snapshot.status === 'auth_required' ? (
              <div className="mb-4">
                <Notice tone="warning" title="Access code required">
                  Enter the 8-character code printed in the connector terminal, then tap Connect. It is kept in this tab’s
                  sessionStorage only and is cleared when the tab closes.
                </Notice>
              </div>
            ) : null}

            <label htmlFor="connector-url" className="section-label">
              Connector URL
            </label>
            <input
              id="connector-url"
              value={urlInput}
              onChange={(event) => setUrlInput(event.target.value)}
              placeholder="https://192.168.1.20:3443"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              disabled={connectorBusy}
              className="input mt-2 font-mono text-[15px]"
            />
            <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
              Leave empty to use the connector serving this page. On Vercel, enter the HTTPS address shown by{' '}
              <code className="rounded bg-raised px-1 py-0.5 text-[11.5px] text-ink">npm run connector</code> on your computer.
            </p>

            <label htmlFor="connector-code" className="section-label mt-4 block">
              Access code
            </label>
            <div className="relative mt-2">
              <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-muted" aria-hidden="true" />
              <input
                id="connector-code"
                value={codeInput}
                onChange={(event) => setCodeInput(event.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8))}
                placeholder="8-character code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                disabled={connectorBusy}
                className="input pl-11 font-mono uppercase tracking-[0.2em]"
              />
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
              Shown in the connector terminal. Stored in sessionStorage for this tab only — never in LocalStorage.
            </p>

            {connectorMessage ? (
              <Notice
                tone={connectorMessage.tone === 'error' ? 'error' : connectorMessage.tone === 'success' ? 'success' : 'info'}
                className="mt-4"
              >
                {connectorMessage.text}
              </Notice>
            ) : null}

            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={handleUrlSubmit}
                disabled={connectorBusy}
                className="btn-primary flex-1"
              >
                {connectorBusy ? <Spinner className="h-4 w-4" /> : <Plug className="h-4 w-4" aria-hidden="true" />}
                {snapshot.connector.custom ? 'Save & connect' : snapshot.status === 'auth_required' ? 'Unlock connector' : 'Connect'}
              </button>
              <button type="button" onClick={() => void handleUseSameOrigin()} disabled={connectorBusy} className="btn-secondary">
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Use this page’s connector
              </button>
            </div>
            {snapshot.status === 'ready' && snapshot.connector.custom ? (
              <button
                type="button"
                className="btn-ghost btn-sm mt-2 w-full"
                onClick={() => {
                  const url = snapshot.connector.baseUrl;
                  if (typeof navigator !== 'undefined' && navigator.share) {
                    void navigator.share({ title: 'REMOTE ANDROID TV Connector', url });
                  } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(url).then(() => {
                      setConnectorMessage({ tone: 'success', text: `Connector URL copied: ${url}` });
                    });
                  }
                }}
              >
                <Share className="h-4 w-4" aria-hidden="true" />
                Share connector URL
              </button>
            ) : null}
          </div>

          <div className="bg-surface/60 px-4 py-4 text-[12.5px] leading-relaxed text-muted sm:px-5">
            <p className="flex items-center gap-1.5 font-semibold text-ink">
              <Info className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Deploying the UI on Vercel
            </p>
            <ol className="mt-2 list-decimal space-y-1.5 pl-4">
              <li>
                On a computer that stays on the same Wi-Fi as your TV, run{' '}
                <code className="rounded bg-card px-1 py-0.5 text-[11.5px] text-ink">
                  npm run connector -- --allow-origin https://your-app.vercel.app
                </code>
                .
              </li>
              <li>Open the connector’s https:// address once on the iPhone and accept the self-signed certificate warning.</li>
              <li>Enter that URL and the printed access code above. Smooth Mode then streams commands over WSS.</li>
            </ol>
            <p className="mt-2.5">
              Browsers block HTTP connectors from an HTTPS page (mixed content) and may reject an untrusted connector certificate.
              If the iPhone cannot reach the connector, open the web app straight from the connector instead — that mode needs no
              Vercel or cross-origin access.
            </p>
          </div>
        </SettingsSection>

        {/* ------------------------------------------------------------ CONNECTION */}
        <SettingsSection
          id="connection"
          label="Connection settings"
          title="Connection"
          description="Discovery, saved sessions and how this phone reconnects to televisions."
          icon={<Wifi className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <Row
            title="Connect TV"
            description="Open discovery and pair a new Android TV with its temporary code."
            icon={<Tv className="h-4 w-4" aria-hidden="true" />}
            right={
              <Link href="/connect" className="btn-secondary btn-sm">
                Open
                <ChevronRight className="h-4 w-4 opacity-60" aria-hidden="true" />
              </Link>
            }
          />
          <Row
            title="Scan for devices"
            description="Refresh mDNS discovery through the connector and open the device list."
            icon={<ScanLine className="h-4 w-4" aria-hidden="true" />}
            right={
              <button type="button" onClick={() => void handleScan()} disabled={!ready || actionBusy !== null} className="btn-secondary btn-sm">
                {actionBusy === 'scan' ? <Spinner className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                Scan
              </button>
            }
          />
          <Row
            title="Auto reconnect"
            description="Smooth Mode automatically restores a dropped TV connection in the background."
            icon={<Zap className="h-4 w-4" aria-hidden="true" />}
            right={
              <Toggle
                label="Auto reconnect"
                checked={Boolean(bridgeSettings?.autoReconnect)}
                disabled={!ready || savingKey !== null}
                onChange={(next) => void updateBridgeSetting({ autoReconnect: next }, 'autoReconnect')}
              />
            }
          />
          <Row
            title="Remember paired devices"
            description="On: pairing tokens are encrypted (AES-256-GCM) in the connector’s data folder. Off: tokens stay in memory only and are lost when the connector restarts."
            icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            right={
              <Toggle
                label="Remember paired devices"
                checked={Boolean(bridgeSettings?.rememberPairedDevices)}
                disabled={!ready || savingKey !== null}
                onChange={(next) => void updateBridgeSetting({ rememberPairedDevices: next }, 'rememberPairedDevices')}
              />
            }
          />
          <Row
            title="Disconnect TV"
            description={
              activeDevice
                ? `Currently connected to ${activeDevice.nickname}. The TV stays paired in My Devices.`
                : 'No TV is connected right now.'
            }
            icon={<Unplug className="h-4 w-4" aria-hidden="true" />}
            right={
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                disabled={!ready || !activeDevice || actionBusy !== null}
                className="btn-secondary btn-sm"
              >
                {actionBusy === 'disconnect' ? <Spinner className="h-4 w-4" /> : <Unplug className="h-4 w-4" aria-hidden="true" />}
                Disconnect
              </button>
            }
          />
        </SettingsSection>

        {/* ---------------------------------------------------------------- REMOTE */}
        <SettingsSection
          id="remote"
          label="Remote settings"
          title="Remote"
          description="Smooth Mode changes how commands travel; the other preferences change feedback on this phone."
          icon={<Smartphone className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <Row
            title="Smooth Mode"
            description={
              <>
                Optimize remote-control responsiveness for a smoother experience.
                <span className="mt-1 block">
                  On: commands travel over a persistent WebSocket, directions auto-repeat on long press, and the connector pings the
                  TV every 4 seconds. Off: one REST command per tap, no repeat, and the TV socket closes while idle. Latency is
                  always measured, never assumed.
                </span>
              </>
            }
            icon={<Zap className="h-4 w-4" aria-hidden="true" />}
            right={
              <Toggle
                label="Smooth Mode"
                checked={Boolean(bridgeSettings?.smoothMode)}
                disabled={!ready || savingKey !== null}
                onChange={(next) => void updateBridgeSetting({ smoothMode: next }, 'smoothMode')}
              />
            }
          />
          <Row
            title="Vibration feedback"
            description={
              caps.vibration
                ? 'A short vibration when a remote key is pressed.'
                : 'Not supported in this browser — iPhone Safari does not expose the Vibration API. Your choice is saved for browsers that do.'
            }
            icon={<Vibrate className="h-4 w-4" aria-hidden="true" />}
            right={<Toggle label="Vibration feedback" checked={prefs.vibration} onChange={(next) => updatePrefs({ vibration: next })} />}
          />
          <Row
            title="Button sound"
            description={
              caps.audio
                ? 'A short Web Audio click when a key is pressed.'
                : 'Web Audio is not available in this browser.'
            }
            icon={prefs.buttonSound ? <Volume2 className="h-4 w-4" aria-hidden="true" /> : <VolumeX className="h-4 w-4" aria-hidden="true" />}
            right={<Toggle label="Button sound" checked={prefs.buttonSound} onChange={(next) => updatePrefs({ buttonSound: next })} />}
          />
          <Row
            title="Keep screen awake"
            description={
              caps.wakeLock
                ? 'Requests a Screen Wake Lock while the remote is open and connected. The browser releases it when you leave the page.'
                : 'Not supported in this browser — the Screen Wake Lock API is unavailable, so the screen may dim while you use the remote. Your choice is saved for browsers that support it.'
            }
            icon={<Sun className="h-4 w-4" aria-hidden="true" />}
            right={<Toggle label="Keep screen awake" checked={prefs.keepAwake} onChange={(next) => updatePrefs({ keepAwake: next })} />}
          />

          <div className="border-b border-line/[0.06] px-4 py-4 sm:px-5">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 shrink-0 text-muted">
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold text-ink">Button layout customization</p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
                  Applied instantly to the remote on this phone and saved in LocalStorage.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-ink">D-pad size</p>
                  <p className="text-[12px] text-muted">Standard fits smaller screens; Large gives bigger touch targets.</p>
                </div>
                <div className="flex shrink-0 rounded-xl border border-line/10 bg-surface p-1">
                  {(['standard', 'large'] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => updateLayout({ dpadSize: size })}
                      aria-pressed={prefs.layout.dpadSize === size}
                      className={cn(
                        'min-h-[36px] rounded-lg px-3 text-[12.5px] font-semibold capitalize transition',
                        prefs.layout.dpadSize === size ? 'bg-accent text-white' : 'text-muted hover:text-ink',
                      )}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-ink">Media controls row</p>
                  <p className="text-[12px] text-muted">Show play, skip, rewind and fast-forward keys.</p>
                </div>
                <Toggle
                  label="Show media controls"
                  checked={prefs.layout.showMedia}
                  onChange={(next) => updateLayout({ showMedia: next })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-ink">Keyboard &amp; voice tools</p>
                  <p className="text-[12px] text-muted">Show text entry, ENTER and voice search.</p>
                </div>
                <Toggle
                  label="Show keyboard and voice tools"
                  checked={prefs.layout.showTools}
                  onChange={(next) => updateLayout({ showTools: next })}
                />
              </div>
              <button type="button" onClick={resetLayout} className="btn-ghost btn-sm -ml-2">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset layout
              </button>
            </div>
          </div>
        </SettingsSection>

        {/* ---------------------------------------------------------------- DEVICES */}
        <section id="devices" aria-labelledby="devices-settings-title" className="scroll-mt-24">
          <div className="mb-3 flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line/10 bg-card text-accent">
              <Tv className="h-[18px] w-[18px]" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <SectionLabel>Device management</SectionLabel>
              <h2 id="devices-settings-title" className="mt-0.5 text-[20px] font-bold tracking-tight text-ink">
                Televisions
              </h2>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                Rename, reconnect, inspect or forget paired TVs. Forget revokes the pairing token on the TV when it is reachable.
              </p>
            </div>
          </div>
          {checking ? (
            <div className="card flex items-center gap-3 p-5 text-sm text-muted">
              <Spinner className="h-4 w-4 text-accent" />
              Checking paired devices with your connector…
            </div>
          ) : devices.length === 0 ? (
            <div className="card p-5 text-sm text-muted">
              No paired TVs yet.{' '}
              <Link href="/connect" className="font-semibold text-accent">
                Connect your TV
              </Link>{' '}
              to get started.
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
        </section>

        {/* ------------------------------------------------------------- APPEARANCE */}
        <SettingsSection
          id="appearance"
          label="Appearance"
          title="Theme"
          description="Choose how REMOTE ANDROID TV looks on this phone."
          icon={<Moon className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <div className="grid grid-cols-3 gap-2 p-4 sm:p-5">
            {(
              [
                { value: 'dark' as ThemePreference, label: 'Dark', icon: Moon },
                { value: 'light' as ThemePreference, label: 'Light', icon: Sun },
                { value: 'system' as ThemePreference, label: 'System', icon: Monitor },
              ]
            ).map((option) => {
              const selected = prefs.theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => updatePrefs({ theme: option.value })}
                  aria-pressed={selected}
                  className={cn(
                    'flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-2xl border text-sm font-semibold transition active:scale-[0.97]',
                    selected
                      ? 'border-accent/60 bg-accent/10 text-accent'
                      : 'border-line/10 bg-surface text-muted hover:text-ink',
                  )}
                >
                  <option.icon className="h-5 w-5" aria-hidden="true" />
                  {option.label}
                </button>
              );
            })}
          </div>
          <div className="border-t border-line/[0.06] px-4 py-3 text-[12px] text-muted sm:px-5">
            Currently showing the <span className="font-semibold text-ink">{resolvedTheme}</span> theme
            {prefs.theme === 'system' ? ' (following your device setting)' : ''}. Default is dark.
          </div>
        </SettingsSection>

        {/* ---------------------------------------------------------------- INSTALL */}
        <SettingsSection
          id="install"
          label="iPhone & Android"
          title="Add to Home Screen"
          description="Launch REMOTE ANDROID TV like an app — no App Store installation required."
          icon={<Share className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <div className="space-y-4 p-4 sm:p-5">
            {caps.standalone ? (
              <Notice tone="success" title="Already running as an installed app">
                This window is in standalone mode, so the browser controls are hidden.
              </Notice>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl bg-surface p-4">
                <p className="text-sm font-bold text-ink">On iPhone (Safari)</p>
                <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[13px] leading-relaxed text-muted">
                  <li>Tap the Share button in Safari’s toolbar.</li>
                  <li>Scroll down and tap “Add to Home Screen”.</li>
                  <li>Tap “Add”. The remote opens full-screen from your Home Screen.</li>
                </ol>
              </div>
              <div className="rounded-2xl bg-surface p-4">
                <p className="text-sm font-bold text-ink">On Android (Chrome)</p>
                <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[13px] leading-relaxed text-muted">
                  <li>Open the browser menu (⋮).</li>
                  <li>Tap “Add to Home screen” or “Install app”.</li>
                  <li>Confirm — it launches with the same remote interface.</li>
                </ol>
              </div>
            </div>
            <p className="text-[12px] leading-relaxed text-muted">
              The manifest uses standalone display, the dark theme colour and a dedicated touch icon. The app still needs network
              access to your connector; nothing is cached for offline control.
            </p>
          </div>
        </SettingsSection>

        {/* ------------------------------------------------------------------- ABOUT */}
        <SettingsSection
          id="about"
          label="About"
          title={APP_NAME}
          icon={<Info className="h-[18px] w-[18px]" aria-hidden="true" />}
        >
          <Row title="Application name" right={<span className="text-sm font-semibold text-ink">{APP_NAME}</span>} />
          <Row
            title="Application version"
            right={<span className="text-sm font-semibold tabular-nums text-ink">v{APP_VERSION}</span>}
          />
          <Row
            title="Connector version"
            description={snapshot.connector.health ? `Protocol v${snapshot.connector.health.protocol}` : 'Connect a connector to see its version.'}
            right={
              <span className="text-sm font-semibold tabular-nums text-ink">
                {snapshot.connector.health ? `v${snapshot.connector.health.version}` : '—'}
              </span>
            }
          />
          <Row
            title="Privacy policy"
            description="How pairing data, LocalStorage and network traffic are handled."
            icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            right={
              <Link href="/privacy" className="btn-secondary btn-sm">
                Read
                <ChevronRight className="h-4 w-4 opacity-60" aria-hidden="true" />
              </Link>
            }
          />
          <div className="px-4 py-4 text-[13px] leading-relaxed text-muted sm:px-5">
            <p className="font-semibold text-ink">About {APP_NAME}</p>
            <p className="mt-1.5">
              A browser-based remote for Android TV: Next.js on the phone, a local connector on your Wi-Fi, and a Kotlin companion
              app on the television. No Firebase, no cloud database, no simulated connections — every device shown has answered
              certificate-pinned TLS, and every control you tap becomes a real command acknowledged by the TV.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="pill bg-line/[0.06] text-muted">
                <BellRing className="h-3 w-3" aria-hidden="true" /> No push accounts
              </span>
              <span className="pill bg-line/[0.06] text-muted">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" /> Encrypted pairing tokens
              </span>
              <span className="pill bg-line/[0.06] text-muted">
                <Trash2 className="h-3 w-3" aria-hidden="true" /> Forget revokes on TV
              </span>
            </div>
          </div>
        </SettingsSection>

        <div className="pt-1 text-center text-xs text-muted">
          <Link href="/privacy" className="hover:text-ink">
            Privacy policy
          </Link>
          <span className="mx-2 opacity-40">·</span>
          <span>{APP_NAME} v{APP_VERSION}</span>
        </div>
      </main>
    </div>
  );
}
