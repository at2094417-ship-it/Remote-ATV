import type { Capabilities, RemoteAction, SavedDevice } from '@/types';

/** Mirrors server/protocol.js capabilityAllows so disabled keys match the bridge. */
export function actionSupported(capabilities: Capabilities | null | undefined, action: RemoteAction): boolean {
  const caps = capabilities || {};
  switch (action) {
    case 'POWER':
      return typeof caps.power === 'string' ? caps.power !== 'none' : Boolean(caps.power);
    case 'UP':
    case 'DOWN':
    case 'LEFT':
    case 'RIGHT':
    case 'OK':
      return Boolean(caps.dpad);
    case 'BACK':
    case 'HOME':
    case 'RECENTS':
      return Boolean(caps.navigation);
    case 'MENU':
      return typeof caps.menu === 'boolean' ? caps.menu : Boolean(caps.navigation);
    case 'VOLUME_UP':
    case 'VOLUME_DOWN':
    case 'MUTE':
      return Boolean(caps.volume);
    case 'PLAY_PAUSE':
    case 'PREVIOUS':
    case 'NEXT':
    case 'REWIND':
    case 'FAST_FORWARD':
      return Boolean(caps.media);
    case 'VOICE':
      return Boolean(caps.voice);
    case 'TEXT_INPUT':
      return Boolean(caps.textInput);
    case 'ENTER':
      return typeof caps.enter === 'boolean' ? caps.enter : Boolean(caps.textInput);
    default:
      return false;
  }
}

export function unsupportedReason(action: RemoteAction, capabilities: Capabilities | null | undefined): string {
  const caps = capabilities || {};
  if (action === 'POWER') {
    return 'This TV companion cannot lock or power the screen through the supported Android APIs.';
  }
  if (action === 'MENU') {
    return 'Opening the TV menu is not available through Accessibility on this TV.';
  }
  if (action === 'VOICE') {
    return 'Voice search is not available on this TV or no voice search app is installed.';
  }
  if (action === 'TEXT_INPUT') {
    return caps.accessibility === false
      ? 'Text entry needs the TV companion’s Accessibility service to be enabled.'
      : 'This TV companion does not support text entry.';
  }
  if (action === 'ENTER') {
    if (caps.accessibility === false && caps.textInput) {
      return 'Enter needs the TV companion’s Accessibility service to be enabled.';
    }
    return 'This TV cannot send an Enter key. Send the text and confirm on the TV instead.';
  }
  return 'This TV companion did not report support for this control.';
}

export const REPEATABLE_ACTIONS: ReadonlySet<RemoteAction> = new Set<RemoteAction>([
  'UP',
  'DOWN',
  'LEFT',
  'RIGHT',
  'VOLUME_UP',
  'VOLUME_DOWN',
  'REWIND',
  'FAST_FORWARD',
]);

export function deviceTypeLabel(device: Pick<SavedDevice, 'model' | 'manufacturer' | 'tv'>): string {
  const model = device.model || device.tv?.model;
  const manufacturer = device.manufacturer || device.tv?.manufacturer;
  if (model && manufacturer && !model.toLowerCase().includes(manufacturer.toLowerCase())) {
    return `${manufacturer} ${model} · Android TV`;
  }
  if (model) return `${model} · Android TV`;
  return 'Android TV';
}
