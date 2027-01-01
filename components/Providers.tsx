'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bridgeClient } from '@/services/communication/bridge-client';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
} from '@/services/storage/local';
import type { LocalPreferences } from '@/types';

interface PreferencesContextValue {
  prefs: LocalPreferences;
  updatePrefs: (patch: Partial<LocalPreferences>) => void;
  updateLayout: (patch: Partial<LocalPreferences['layout']>) => void;
  resetLayout: () => void;
  resolvedTheme: 'dark' | 'light';
  vibrate: (pattern?: number | number[]) => void;
  playClick: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function resolveTheme(theme: LocalPreferences['theme']): 'dark' | 'light' {
  if (theme === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
    return 'dark';
  }
  return theme;
}

export function Providers({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<LocalPreferences>(DEFAULT_PREFERENCES);
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>('dark');
  const audioRef = useRef<AudioContext | null>(null);

  // Start (or resume) the connector client after hydration.
  useEffect(() => {
    bridgeClient.init();
  }, []);

  // Load local preferences once on the client.
  useEffect(() => {
    setPrefs(loadPreferences());
  }, []);

  // Apply the theme to <html> and react to OS appearance changes in system mode.
  useEffect(() => {
    const apply = () => {
      const next = resolveTheme(prefs.theme);
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
    };
    apply();
    if (prefs.theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [prefs.theme]);

  const updatePrefs = useCallback((patch: Partial<LocalPreferences>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      savePreferences(next);
      return next;
    });
  }, []);

  const updateLayout = useCallback((patch: Partial<LocalPreferences['layout']>) => {
    setPrefs((current) => {
      const next = { ...current, layout: { ...current.layout, ...patch } };
      savePreferences(next);
      return next;
    });
  }, []);

  const resetLayout = useCallback(() => {
    setPrefs((current) => {
      const next = { ...current, layout: { ...DEFAULT_PREFERENCES.layout } };
      savePreferences(next);
      return next;
    });
  }, []);

  const vibrate = useCallback(
    (pattern: number | number[] = 8) => {
      if (!prefs.vibration) return;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(pattern);
        }
      } catch {
        // Vibration is best-effort; iOS Safari does not expose it.
      }
    },
    [prefs.vibration],
  );

  const playClick = useCallback(() => {
    if (!prefs.buttonSound) return;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioRef.current) audioRef.current = new AudioCtor();
      const ctx = audioRef.current;
      if (ctx.state === 'suspended') void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = 720;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.045);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
    } catch {
      // Sound feedback is optional.
    }
  }, [prefs.buttonSound]);

  const value = useMemo<PreferencesContextValue>(
    () => ({ prefs, updatePrefs, updateLayout, resetLayout, resolvedTheme, vibrate, playClick }),
    [prefs, updatePrefs, updateLayout, resetLayout, resolvedTheme, vibrate, playClick],
  );

  return (
    <PreferencesContext.Provider value={value}>
      <BridgeLifecycle />
      {children}
    </PreferencesContext.Provider>
  );
}

/**
 * Keeps the document title honest about the connector state and wakes the
 * client when the tab becomes visible again (iOS suspends timers in background).
 */
function BridgeLifecycle() {
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void bridgeClient.softRefresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, []);
  return null;
}

export function usePreferences(): PreferencesContextValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside <Providers>');
  return value;
}
