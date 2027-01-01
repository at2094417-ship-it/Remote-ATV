'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBridge } from '@/hooks/useBridge';
import { loadLocalDevices, mirrorBridgeDevices, saveLocalDevices } from '@/services/storage/local';
import type { BridgeState, LocalDeviceMeta, SavedDevice } from '@/types';

export type DisplayDeviceStatus = 'connected' | 'disconnected' | 'reconnecting' | 'unavailable';

export interface DisplayDevice {
  id: string;
  nickname: string;
  model: string;
  manufacturer: string;
  androidVersion: string;
  appVersion: string;
  tvName: string;
  status: DisplayDeviceStatus;
  lastConnectedAt: number;
  pairedAt: number;
  localOnly: boolean;
  /** True while the initial connector probe is still running (no verdict yet). */
  checking?: boolean;
  error?: { code: string; message: string } | null;
  raw?: SavedDevice;
}

/**
 * Saved devices come from the connector when it is reachable (authoritative),
 * and from the LocalStorage metadata mirror when it is not. A saved entry is
 * never shown as "Connected" without a live, verified session from the bridge.
 */
export function useDevices(): {
  devices: DisplayDevice[];
  bridgeReady: boolean;
  saved: SavedDevice[];
  bridgeState: BridgeState | null;
  checking: boolean;
  removeLocalDevice: (id: string) => void;
} {
  const snapshot = useBridge();
  const [localMeta, setLocalMeta] = useState<LocalDeviceMeta[]>([]);

  useEffect(() => {
    setLocalMeta(loadLocalDevices());
  }, []);

  const bridgeState = snapshot.status === 'ready' || snapshot.state ? snapshot.state : null;
  const savedSignature = (bridgeState?.saved || [])
    .map((d) => `${d.id}:${d.nickname}:${d.lastConnectedAt}:${d.status}:${d.model}`)
    .join('|');

  useEffect(() => {
    if (snapshot.status === 'ready' && bridgeState) {
      setLocalMeta(mirrorBridgeDevices(bridgeState.saved));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.status, savedSignature]);

  const devices = useMemo<DisplayDevice[]>(() => {
    if (snapshot.status === 'ready' && bridgeState) {
      return bridgeState.saved.map((d) => ({
        id: d.id,
        nickname: d.nickname,
        model: d.model || d.tv?.model || 'Android TV',
        manufacturer: d.manufacturer || d.tv?.manufacturer || 'Android TV',
        androidVersion: d.androidVersion || d.tv?.androidVersion || '',
        appVersion: d.appVersion || d.tv?.appVersion || '',
        tvName: d.tv?.name || '',
        status: d.status,
        lastConnectedAt: d.lastConnectedAt,
        pairedAt: d.pairedAt,
        localOnly: false,
        error: d.error || null,
        raw: d,
      }));
    }
    return [...localMeta]
      .sort((a, b) => (b.pairedAt || 0) - (a.pairedAt || 0))
      .map((m) => ({
        id: m.id,
        nickname: m.nickname,
        model: m.model || 'Android TV',
        manufacturer: m.manufacturer || 'Android TV',
        androidVersion: '',
        appVersion: '',
        tvName: m.tvName || '',
        status: 'unavailable' as const,
        lastConnectedAt: m.lastConnectedAt || 0,
        pairedAt: m.pairedAt || 0,
        localOnly: true,
        checking: snapshot.status === 'loading',
        error: null,
      }));
  }, [snapshot.status, bridgeState, localMeta]);

  const removeLocalDevice = useCallback((id: string) => {
    const next = loadLocalDevices().filter((item) => item.id !== id);
    saveLocalDevices(next);
    setLocalMeta(next);
  }, []);

  return {
    devices,
    bridgeReady: snapshot.status === 'ready',
    saved: bridgeState?.saved || [],
    bridgeState,
    checking: snapshot.status === 'loading',
    removeLocalDevice,
  };
}
