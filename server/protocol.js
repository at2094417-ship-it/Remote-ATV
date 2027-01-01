import { PROTOCOL_VERSION } from './version.js';

export const BUTTON_ACTIONS = new Set([
  'POWER',
  'UP',
  'DOWN',
  'LEFT',
  'RIGHT',
  'OK',
  'BACK',
  'HOME',
  'MENU',
  'RECENTS',
  'VOLUME_UP',
  'VOLUME_DOWN',
  'MUTE',
  'PLAY_PAUSE',
  'PREVIOUS',
  'NEXT',
  'REWIND',
  'FAST_FORWARD',
  'VOICE',
  'ENTER',
]);

export const TEXT_ACTIONS = new Set(['TEXT_INPUT']);

export function isValidAction(action) {
  return BUTTON_ACTIONS.has(action) || TEXT_ACTIONS.has(action);
}

export function cleanNickname(value, fallback = 'My TV') {
  if (typeof value !== 'string') return fallback;
  // Strip control characters and collapse whitespace.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return [...cleaned].slice(0, 40).join('');
}

export function cleanInputText(value) {
  if (typeof value !== 'string') return '';
  // Keep newlines and tabs; drop other control characters.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 500);
}

export function sanitizeArgs(action, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  if (action === 'TEXT_INPUT') {
    return { text: cleanInputText(args.text) };
  }
  return {};
}

export function validateCommand(action, args) {
  if (!isValidAction(action)) {
    return { ok: false, code: 'UNKNOWN_ACTION', message: `Unknown remote action: ${String(action)}` };
  }
  if (action === 'TEXT_INPUT' && (!args.text || args.text.trim().length === 0)) {
    return { ok: false, code: 'EMPTY_TEXT', message: 'Enter some text before sending it to the TV.' };
  }
  return { ok: true };
}

export function qualityForLatency(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms <= 30) return 'excellent';
  if (ms <= 80) return 'good';
  if (ms <= 160) return 'fair';
  return 'poor';
}

/** Does the TV's advertised capability set allow this action? */
export function capabilityAllows(capabilities, action) {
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
      // Companions may advertise MENU separately because third-party apps
      // cannot always open a TV's menu through Accessibility.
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
      // Enter is an IME action, which older Android versions do not expose to
      // Accessibility services. Companions that know their limits advertise it.
      return typeof caps.enter === 'boolean' ? caps.enter : Boolean(caps.textInput);
    default:
      return false;
  }
}

export function baseHello() {
  return { v: PROTOCOL_VERSION };
}
