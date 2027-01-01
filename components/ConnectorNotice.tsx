'use client';

import Link from 'next/link';
import { CloudOff, KeyRound, PlugZap, TriangleAlert } from 'lucide-react';
import { useBridge } from '@/hooks/useBridge';
import { cn } from '@/lib/format';

/**
 * Shows a contextual banner whenever the web app cannot talk to a connector.
 * `compact` is used inside pages that already have their own empty states.
 */
export function ConnectorNotice({ className, compact = false }: { className?: string; compact?: boolean }) {
  const snapshot = useBridge();
  const { status, connector } = snapshot;

  if (status === 'ready' || status === 'loading') return null;

  if (status === 'auth_required') {
    return (
      <div className={cn('rounded-2xl border border-accent/25 bg-accent/10 p-4', className)}>
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-ink">Access code required</p>
            {!compact ? (
              <p className="mt-1 leading-relaxed text-ink/75">
                This connector is protected. Enter the 8-character access code shown in its terminal window.
              </p>
            ) : null}
            <Link href="/settings#connector" className="btn-primary btn-sm mt-3">
              Enter access code
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'none') {
    return (
      <div className={cn('rounded-2xl border border-line/10 bg-surface p-4', className)}>
        <div className="flex items-start gap-3">
          <CloudOff className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-ink">Connector not linked yet</p>
            {!compact ? (
              <p className="mt-1 leading-relaxed text-muted">
                This page is hosted on Vercel and controls TVs through a small connector on your Wi-Fi. Run{' '}
                <code className="rounded bg-card px-1.5 py-0.5 text-[12px] text-ink">npm run connector</code> on a computer on
                the same network, then enter its URL and access code.
              </p>
            ) : null}
            <Link href="/settings#connector" className="btn-secondary btn-sm mt-3">
              Set up connector
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'unreachable' || status === 'incompatible') {
    return (
      <div className={cn('rounded-2xl border border-warn/30 bg-warn/10 p-4', className)}>
        <div className="flex items-start gap-3">
          <PlugZap className="mt-0.5 h-5 w-5 shrink-0 text-warn" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-ink">
              {status === 'incompatible' ? 'Unsupported connector' : 'Connector unreachable'}
            </p>
            {!compact ? (
              <p className="mt-1 leading-relaxed text-ink/75">
                {connector.message ||
                  'The connector did not answer. Make sure it is running and that this device is on the same Wi-Fi network.'}
              </p>
            ) : null}
            <Link href="/settings#connector" className="btn-secondary btn-sm mt-3">
              Connector settings
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={cn('flex items-center gap-2 rounded-2xl border border-line/10 bg-surface px-4 py-3 text-sm text-muted', className)}>
      <TriangleAlert className="h-4 w-4" aria-hidden="true" />
      Connecting to your connector…
    </div>
  );
}
