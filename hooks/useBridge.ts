'use client';

import { useSyncExternalStore } from 'react';
import { bridgeClient, type BridgeSnapshot } from '@/services/communication/bridge-client';

export function useBridge(): BridgeSnapshot {
  return useSyncExternalStore(bridgeClient.subscribe, bridgeClient.getSnapshot, bridgeClient.getServerSnapshot);
}
