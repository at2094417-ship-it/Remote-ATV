'use client';

import { Activity, Gauge, Radio, Wifi, Zap } from 'lucide-react';
import type { BridgeSnapshot } from '@/services/communication/bridge-client';
import type { BridgeState } from '@/types';
import type { LastAck } from '@/hooks/useRemoteControl';
import { cn, formatLatency, qualityLabel } from '@/lib/format';

function qualityFor(ms: number): 'excellent' | 'good' | 'fair' | 'poor' {
  if (ms <= 30) return 'excellent';
  if (ms <= 80) return 'good';
  if (ms <= 160) return 'fair';
  return 'poor';
}

function qualityColor(quality: string): string {
  switch (quality) {
    case 'excellent':
      return 'bg-ok';
    case 'good':
      return 'bg-accent';
    case 'fair':
      return 'bg-warn';
    case 'poor':
      return 'bg-bad';
    default:
      return 'bg-muted/50';
  }
}

function qualityText(quality: string): string {
  switch (quality) {
    case 'excellent':
      return 'text-ok';
    case 'good':
      return 'text-accent';
    case 'fair':
      return 'text-warn';
    case 'poor':
      return 'text-bad';
    default:
      return 'text-muted';
  }
}

function barsFor(quality: string): number {
  switch (quality) {
    case 'excellent':
      return 5;
    case 'good':
      return 4;
    case 'fair':
      return 2;
    case 'poor':
      return 1;
    default:
      return 0;
  }
}

export function ConnectionStatus({
  snapshot,
  state,
  lastAck,
}: {
  snapshot: BridgeSnapshot;
  state: BridgeState;
  lastAck: LastAck | null;
}) {
  const activeTv = state.activeTv;
  const connected = state.connection.status === 'connected' && activeTv?.status === 'connected';
  const reconnecting = Boolean(state.connection.reconnecting) || activeTv?.status === 'reconnecting';
  const latencyMs = state.latency.ms;
  const quality = state.latency.quality;
  const history = Array.isArray(state.latency.history) ? state.latency.history : [];
  const maxHistory = Math.max(40, ...history);
  const smooth = state.settings.smoothMode;
  const qualityBars = barsFor(quality);

  const statusLabel = connected ? 'Connected' : reconnecting ? 'Reconnecting' : 'Connecting…';
  const statusTone = connected ? 'text-ok' : reconnecting ? 'text-warn' : 'text-muted';

  return (
    <section aria-label="Connection status" className="card p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="section-label">Connection Status</span>
        <span
          className={cn(
            'pill',
            smooth ? 'bg-accent/12 text-accent' : 'bg-line/[0.06] text-muted',
          )}
        >
          {smooth ? <Zap className="h-3 w-3" aria-hidden="true" /> : null}
          {smooth ? 'Smooth Mode' : 'Standard'}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-2xl bg-surface px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            Status
          </div>
          <p className={cn('mt-1 flex items-center gap-1.5 text-[14px] font-bold', statusTone)}>
            <span className={cn('h-1.5 w-1.5 rounded-full', connected ? 'bg-ok' : reconnecting ? 'animate-soft-pulse bg-warn' : 'bg-muted')} />
            {statusLabel}
          </p>
        </div>
        <div className="rounded-2xl bg-surface px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
            <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
            Latency
          </div>
          <p className="mt-1 truncate text-[14px] font-bold tabular-nums text-ink">{formatLatency(latencyMs)}</p>
        </div>
        <div className="rounded-2xl bg-surface px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Quality
          </div>
          <div className="mt-1 flex items-center justify-between gap-1">
            <p className={cn('truncate text-[14px] font-bold', qualityText(quality))}>{qualityLabel(quality)}</p>
            <span className="flex items-end gap-[2px]" aria-hidden="true">
              {[1, 2, 3, 4, 5].map((bar) => (
                <span
                  key={bar}
                  className={cn(
                    'w-[3px] rounded-sm transition-colors',
                    bar <= qualityBars ? qualityColor(quality) : 'bg-line/15',
                  )}
                  style={{ height: `${4 + bar * 2.4}px` }}
                />
              ))}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex h-8 items-end gap-[3px]" aria-hidden="true">
            {history.length > 0 ? (
              history.map((value, index) => (
                <span
                  key={`${index}-${value}`}
                  className={cn('min-w-[3px] flex-1 rounded-sm', qualityColor(qualityFor(value)))}
                  style={{ height: `${Math.max(12, Math.min(100, (value / maxHistory) * 100))}%` }}
                />
              ))
            ) : (
              <span className="text-[11px] leading-8 text-muted">Waiting for the first measured round-trip…</span>
            )}
          </div>
          <p className="mt-1.5 truncate text-[11px] text-muted">
            {lastAck
              ? `Last: ${lastAck.action.replace('_', ' ')} · ${formatLatency(lastAck.rttMs)} via ${lastAck.transport === 'ws' ? 'WebSocket' : 'REST'}${typeof lastAck.execMs === 'number' ? ` · TV executed in ${lastAck.execMs.toFixed(1)} ms` : ''}`
              : history.length > 0
                ? `Measured by the connector pinging the TV${typeof activeTv?.latencyMs === 'number' ? '' : '…'}`
                : 'No round-trip measured yet'}
          </p>
        </div>
        {snapshot.browserRttMs !== null ? (
          <div className="shrink-0 text-right text-[11px] text-muted">
            <span className="inline-flex items-center gap-1">
              <Wifi className="h-3 w-3" aria-hidden="true" />
              Phone ↔ connector
            </span>
            <p className="mt-0.5 font-semibold tabular-nums text-ink/80">{formatLatency(snapshot.browserRttMs)}</p>
          </div>
        ) : null}
      </div>

      {!connected && (activeTv?.lastError || state.connection.lastError) ? (
        <p className="mt-3 rounded-xl border border-warn/25 bg-warn/10 px-3 py-2 text-[12px] leading-relaxed text-warn">
          {activeTv?.lastError || state.connection.lastError}
        </p>
      ) : null}
    </section>
  );
}
