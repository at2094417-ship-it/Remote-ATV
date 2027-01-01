'use client';

import { useEffect, useState } from 'react';

type WakeLockSentinelLike = {
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
};

type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
};

export type WakeLockStatus = 'inactive' | 'requesting' | 'active' | 'unsupported' | 'denied';

/**
 * Really requests a Screen Wake Lock while `active` is true. iPhone Safari
 * does not expose this API on all versions; in that case the status is
 * reported as "unsupported" instead of pretending the screen stays awake.
 */
export function useWakeLock(active: boolean): WakeLockStatus {
  const [status, setStatus] = useState<WakeLockStatus>('inactive');

  useEffect(() => {
    if (!active) {
      setStatus('inactive');
      return;
    }
    const api = typeof navigator !== 'undefined' ? (navigator as WakeLockNavigator).wakeLock : undefined;
    if (!api || typeof api.request !== 'function') {
      setStatus('unsupported');
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const request = async () => {
      if (cancelled) return;
      try {
        const next = await api.request('screen');
        if (cancelled) {
          void next.release().catch(() => undefined);
          return;
        }
        sentinel = next;
        setStatus('active');
        next.addEventListener?.('release', () => {
          if (cancelled) return;
          sentinel = null;
          if (document.visibilityState === 'visible') void request();
          else setStatus('inactive');
        });
      } catch {
        if (!cancelled) setStatus('denied');
      }
    };

    setStatus('requesting');
    void request();

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !sentinel) {
        void request();
      } else if (document.visibilityState !== 'visible') {
        sentinel = null;
        setStatus('inactive');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      const current = sentinel;
      sentinel = null;
      if (current) void current.release().catch(() => undefined);
    };
  }, [active]);

  return status;
}

export function wakeLockSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const api = (navigator as WakeLockNavigator).wakeLock;
  return Boolean(api && typeof api.request === 'function');
}
