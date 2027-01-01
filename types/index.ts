export type PowerCapability = 'lock' | 'none' | boolean;

export interface Capabilities {
  power?: PowerCapability;
  dpad?: boolean;
  navigation?: boolean;
  menu?: boolean;
  /** Sending an IME Enter action; defaults to textInput when omitted. */
  enter?: boolean;
  recents?: boolean;
  volume?: boolean;
  media?: boolean;
  voice?: boolean;
  textInput?: boolean;
  accessibility?: boolean;
  engine?: string;
}

export type RemoteAction =
  | 'POWER'
  | 'UP'
  | 'DOWN'
  | 'LEFT'
  | 'RIGHT'
  | 'OK'
  | 'BACK'
  | 'HOME'
  | 'MENU'
  | 'RECENTS'
  | 'VOLUME_UP'
  | 'VOLUME_DOWN'
  | 'MUTE'
  | 'PLAY_PAUSE'
  | 'PREVIOUS'
  | 'NEXT'
  | 'REWIND'
  | 'FAST_FORWARD'
  | 'VOICE'
  | 'TEXT_INPUT'
  | 'ENTER';

export interface TvInfo {
  id: string;
  name: string;
  model?: string;
  manufacturer?: string;
  androidVersion?: string;
  appVersion?: string;
  protocol?: number;
  capabilities?: Capabilities;
}

export type SavedStatus = 'connected' | 'disconnected' | 'reconnecting';

export interface SavedDevice {
  id: string;
  nickname: string;
  tv: TvInfo;
  model: string;
  manufacturer: string;
  androidVersion: string;
  appVersion: string;
  protocol: number;
  address?: string;
  port?: number;
  fingerprint?: string;
  pairedAt: number;
  lastConnectedAt: number;
  ephemeral?: boolean;
  online?: boolean;
  status: SavedStatus;
  error?: { code: string; message: string; at: number } | null;
}

export interface DiscoveredDevice {
  id: string;
  name: string;
  model: string;
  manufacturer: string;
  androidVersion: string;
  appVersion: string;
  protocol: number;
  capabilities: Capabilities;
  address: string;
  port: number;
  saved: boolean;
  verifiedAt: number;
}

export type ConnectionStatus =
  | 'searching'
  | 'device_found'
  | 'pairing'
  | 'connected'
  | 'connecting'
  | 'disconnected';

export interface PairingInfo {
  deviceId: string;
  expiresAt: number;
  attemptsRemaining: number;
  codeLength: number;
}

export interface ActiveDevice {
  id: string;
  nickname: string;
  name?: string;
  model?: string;
  manufacturer?: string;
  androidVersion?: string;
  appVersion?: string;
  saved?: boolean;
  capabilities?: Capabilities;
}

export interface ActiveTv {
  status: string;
  reconnecting: boolean;
  latencyMs: number | null;
  latencyQuality: string;
  latencyHistory: number[];
  lastError: string | null;
  pairing: PairingInfo | null;
  capabilities: Capabilities;
  info: TvInfo;
  endpoint?: { address?: string; port?: number; fingerprint?: string };
}

export interface ScanInfo {
  scanning: boolean;
  startedAt: number | null;
  lastScannedAt: number | null;
  rejected: number;
  error: string | null;
  deviceCount: number;
  /** Per-rejection detail: each entry names the mDNS service and the reason it was rejected. */
  rejectedDetails?: Array<{
    name: string;
    host: string;
    /** Error code: UNVERIFIED | PIN_MISMATCH | UNSUPPORTED_PROTOCOL | NO_ADDRESS | TIMEOUT | BAD_RESPONSE | IDENTITY_MISMATCH | UNREACHABLE */
    code: string;
    message: string;
  }>;
}

export interface BridgeSettings {
  rememberPairedDevices: boolean;
  smoothMode: boolean;
  autoReconnect: boolean;
}

export interface BridgeState {
  bridge: { name: string; version: string; protocol: number; lanMode: boolean };
  scan: ScanInfo;
  connection: {
    status: ConnectionStatus;
    activeDeviceId: string | null;
    reconnecting: boolean;
    lastError: string | null;
    pairing: PairingInfo | null;
  };
  activeDevice: ActiveDevice | null;
  activeTv: ActiveTv | null;
  latency: { ms: number | null; quality: string; history: number[] };
  saved: SavedDevice[];
  discovered: DiscoveredDevice[];
  settings: BridgeSettings;
}

export interface BridgeErrorShape {
  code: string;
  message: string;
  status?: number;
  attemptsRemaining?: number;
  saved?: boolean;
  cause?: string;
  [key: string]: unknown;
}

export interface CommandResult {
  id: string;
  ok: boolean;
  rttMs: number;
  execMs: number | null;
}

export type CommandOutcome =
  | { ok: true; result: CommandResult; transport: 'ws' | 'rest' }
  | { ok: false; error: BridgeErrorShape; transport: 'ws' | 'rest' };

export interface ConnectorHealth {
  ok: boolean;
  name: string;
  version: string;
  protocol: number;
  authRequired: boolean;
  tls: boolean;
  api: string;
}

/** Locally mirrored non-secret metadata for offline display (LocalStorage). */
export interface LocalDeviceMeta {
  id: string;
  nickname: string;
  model: string;
  manufacturer: string;
  tvName: string;
  pairedAt: number;
  lastConnectedAt: number;
}

export type ThemePreference = 'dark' | 'light' | 'system';

export interface LayoutPreferences {
  dpadSize: 'standard' | 'large';
  showMedia: boolean;
  showTools: boolean;
}

export interface LocalPreferences {
  theme: ThemePreference;
  vibration: boolean;
  buttonSound: boolean;
  keepAwake: boolean;
  layout: LayoutPreferences;
}
