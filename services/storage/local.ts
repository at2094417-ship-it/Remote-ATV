import type { LocalDeviceMeta, LocalPreferences, LayoutPreferences, SavedDevice, ThemePreference } from '@/types';

const PREFS_KEY = 'ratv.prefs.v1';
const DEVICES_KEY = 'ratv.devices.v1';
const CONNECTOR_KEY = 'ratv.connector.v1';
const SESSION_KEY = 'ratv.session.v1';

export const DEFAULT_LAYOUT: LayoutPreferences = {
  dpadSize: 'standard',
  showMedia: true,
  showTools: true,
};

export const DEFAULT_PREFERENCES: LocalPreferences = {
  theme: 'dark',
  vibration: true,
  buttonSound: false,
  keepAwake: false,
  layout: DEFAULT_LAYOUT,
};

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

function readJson<T>(storage: Storage | null, key: string, fallback: T): T {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'value' in parsed && 'v' in parsed) return parsed.value as T;
    return parsed as T;
  } catch {
    return fallback;
  }
}

function writeJson(storage: Storage | null, key: string, value: unknown): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ v: 1, value }));
  } catch {
    // Storage may be full or blocked (private mode). Preferences just stay in memory.
  }
}

// ------------------------------------------------------------------ preferences

export function loadPreferences(): LocalPreferences {
  if (!isBrowser()) return DEFAULT_PREFERENCES;
  const raw = readJson<Partial<LocalPreferences>>(window.localStorage, PREFS_KEY, {});
  const theme: ThemePreference =
    raw.theme === 'light' || raw.theme === 'system' || raw.theme === 'dark' ? raw.theme : DEFAULT_PREFERENCES.theme;
  const layout: LayoutPreferences = {
    dpadSize: raw.layout?.dpadSize === 'large' ? 'large' : 'standard',
    showMedia: raw.layout?.showMedia !== false,
    showTools: raw.layout?.showTools !== false,
  };
  return {
    theme,
    vibration: raw.vibration !== false,
    buttonSound: raw.buttonSound === true,
    keepAwake: raw.keepAwake === true,
    layout,
  };
}

export function savePreferences(prefs: LocalPreferences): void {
  if (!isBrowser()) return;
  writeJson(window.localStorage, PREFS_KEY, prefs);
}

// -------------------------------------------------------------- device metadata

export function loadLocalDevices(): LocalDeviceMeta[] {
  if (!isBrowser()) return [];
  const raw = readJson<LocalDeviceMeta[]>(window.localStorage, DEVICES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is LocalDeviceMeta =>
      Boolean(item) && typeof item.id === 'string' && typeof item.nickname === 'string',
  );
}

export function saveLocalDevices(devices: LocalDeviceMeta[]): void {
  if (!isBrowser()) return;
  writeJson(window.localStorage, DEVICES_KEY, devices);
}

export function mirrorBridgeDevices(saved: SavedDevice[]): LocalDeviceMeta[] {
  const meta: LocalDeviceMeta[] = saved.map((device) => ({
    id: device.id,
    nickname: device.nickname,
    model: device.model || device.tv?.model || 'Android TV',
    manufacturer: device.manufacturer || device.tv?.manufacturer || '',
    tvName: device.tv?.name || '',
    pairedAt: device.pairedAt || 0,
    lastConnectedAt: device.lastConnectedAt || 0,
  }));
  saveLocalDevices(meta);
  return meta;
}

// --------------------------------------------------------------- connector config

/** Non-secret connector URL. Empty string means "same origin as this page". */
export function loadConnectorUrl(): string {
  if (!isBrowser()) return '';
  return readJson<string>(window.localStorage, CONNECTOR_KEY, '');
}

export function saveConnectorUrl(url: string): void {
  if (!isBrowser()) return;
  writeJson(window.localStorage, CONNECTOR_KEY, url);
}

/**
 * The connector access code is a credential, so it is kept in sessionStorage
 * (cleared when the tab closes) and never in LocalStorage. Pairing tokens for
 * TVs never reach the browser at all; they stay encrypted inside the connector.
 */
export function loadSessionAccessCode(connectorUrl: string): string {
  if (!isBrowser()) return '';
  const map = readJson<Record<string, string>>(window.sessionStorage, SESSION_KEY, {});
  const key = connectorUrl || '__same-origin__';
  return typeof map[key] === 'string' ? map[key] : '';
}

export function saveSessionAccessCode(connectorUrl: string, accessCode: string): void {
  if (!isBrowser()) return;
  const map = readJson<Record<string, string>>(window.sessionStorage, SESSION_KEY, {});
  const key = connectorUrl || '__same-origin__';
  if (accessCode) map[key] = accessCode;
  else delete map[key];
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ v: 1, value: map }));
  } catch {
    // ignore blocked storage
  }
}
