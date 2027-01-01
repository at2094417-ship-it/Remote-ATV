'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useBridge } from '@/hooks/useBridge';
import { usePreferences } from '@/components/Providers';
import { bridgeClient, newCommandId } from '@/services/communication/bridge-client';
import { REPEATABLE_ACTIONS, actionSupported, unsupportedReason } from '@/lib/remote';
import type { CommandOutcome, RemoteAction } from '@/types';

export const REPEAT_DELAY_MS = 420;
export const REPEAT_INTERVAL_MS = 130;
const MAX_OUTSTANDING_FOR_REPEAT = 8;

export interface RemoteFeedback {
  tone: 'error' | 'info' | 'success';
  title: string;
  message: string;
}

export interface LastAck {
  action: RemoteAction;
  rttMs: number;
  execMs: number | null;
  transport: 'ws' | 'rest';
  at: number;
}

interface HoldEntry {
  delayTimer: ReturnType<typeof setTimeout> | null;
  repeatTimer: ReturnType<typeof setInterval> | null;
}

export interface HoldHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onKeyUp: (event: KeyboardEvent<HTMLElement>) => void;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}

function errorTitle(code: string): string {
  switch (code) {
    case 'NOT_CONNECTED':
      return 'No TV connected';
    case 'TV_RECONNECTING':
      return 'TV is reconnecting';
    case 'UNSUPPORTED':
      return 'Control not supported';
    case 'EMPTY_TEXT':
      return 'Nothing to send';
    case 'NOT_EDITABLE':
      return 'No text field focused';
    case 'ACCESSIBILITY_DISABLED':
      return 'Accessibility service is off';
    case 'NAVIGATION_BLOCKED':
      return 'Navigation blocked by the TV';
    case 'NO_ACCESSIBILITY_WINDOW':
      return 'No active TV window';
    case 'VOICE_UNAVAILABLE':
      return 'Voice search unavailable';
    case 'TV_TIMEOUT':
    case 'COMMAND_TIMEOUT':
      return 'The TV did not answer in time';
    case 'TV_OFFLINE':
    case 'WS_CLOSED':
    case 'CONNECTOR_UNREACHABLE':
      return 'TV connection interrupted';
    default:
      return 'Command failed';
  }
}

/**
 * Implements the real transport behaviour of the remote:
 *  - Smooth Mode: commands go over the persistent WebSocket as soon as the
 *    finger touches a key; repeatable keys auto-repeat on long press; rapid
 *    directional presses are pipelined with unique ids and never duplicated.
 *  - Standard mode: one conservative REST command per tap, no auto-repeat,
 *    and taps are ignored while a previous command is still in flight.
 */
export function useRemoteControl() {
  const snapshot = useBridge();
  const { prefs, vibrate, playClick } = usePreferences();
  const state = snapshot.state;
  const smooth = Boolean(state?.settings.smoothMode);
  const connected = snapshot.status === 'ready' && state?.connection.status === 'connected' && state?.activeTv?.status === 'connected';

  const [pressed, setPressed] = useState<Set<RemoteAction>>(() => new Set());
  const [feedback, setFeedback] = useState<RemoteFeedback | null>(null);
  const [lastAck, setLastAck] = useState<LastAck | null>(null);
  const [pending, setPending] = useState(0);

  const smoothRef = useRef(smooth);
  smoothRef.current = smooth;
  const readyRef = useRef(snapshot.status === 'ready');
  readyRef.current = snapshot.status === 'ready';
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const capsRef = useRef(state?.activeTv?.capabilities);
  capsRef.current = state?.activeTv?.capabilities;
  const pendingRef = useRef(0);
  const holdsRef = useRef<Map<RemoteAction, HoldEntry>>(new Map());
  const nonSmoothBusyRef = useRef(false);
  const lastInteractionRef = useRef(0);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = useCallback((tone: RemoteFeedback['tone'], title: string, message: string) => {
    setFeedback({ tone, title, message });
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, 4500);
  }, []);

  const dismissFeedback = useCallback(() => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = null;
    setFeedback(null);
  }, []);

  const sendNow = useCallback(
    async (action: RemoteAction, args?: Record<string, unknown>): Promise<CommandOutcome> => {
      const id = newCommandId();
      pendingRef.current += 1;
      setPending(pendingRef.current);
      let outcome: CommandOutcome;
      try {
        outcome = await bridgeClient.sendCommand(id, action, args, smoothRef.current ? 'ws' : 'rest');
      } finally {
        pendingRef.current = Math.max(0, pendingRef.current - 1);
        setPending(pendingRef.current);
      }
      if (outcome.ok) {
        setLastAck({
          action,
          rttMs: outcome.result.rttMs,
          execMs: outcome.result.execMs,
          transport: outcome.transport,
          at: Date.now(),
        });
      } else {
        showFeedback('error', errorTitle(outcome.error.code), outcome.error.message || 'The command was rejected.');
      }
      return outcome;
    },
    [showFeedback],
  );

  const endHold = useCallback((action: RemoteAction) => {
    const entry = holdsRef.current.get(action);
    if (!entry) return;
    if (entry.delayTimer) clearTimeout(entry.delayTimer);
    if (entry.repeatTimer) clearInterval(entry.repeatTimer);
    holdsRef.current.delete(action);
    setPressed((prev) => {
      if (!prev.has(action)) return prev;
      const next = new Set(prev);
      next.delete(action);
      return next;
    });
  }, []);

  const beginHold = useCallback(
    (action: RemoteAction) => {
      lastInteractionRef.current = Date.now();
      if (!readyRef.current) {
        showFeedback('error', 'Connector offline', 'Reconnect to your connector before using the remote.');
        return;
      }
      if (!connectedRef.current) {
        showFeedback('error', 'TV not connected', 'The TV session is not connected right now. Wait for it to reconnect or open My Devices.');
        return;
      }
      const caps = capsRef.current;
      if (!actionSupported(caps, action)) {
        showFeedback('error', 'Control not supported', unsupportedReason(action, caps));
        return;
      }
      if (holdsRef.current.has(action) || nonSmoothBusyRef.current) {
        if (nonSmoothBusyRef.current && !smoothRef.current) {
          showFeedback('info', 'Still sending', 'Standard mode sends one command at a time. Tap again in a moment.');
        }
        return;
      }

      vibrate(8);
      playClick();
      const entry: HoldEntry = { delayTimer: null, repeatTimer: null };
      holdsRef.current.set(action, entry);
      setPressed((prev) => {
        if (prev.has(action)) return prev;
        const next = new Set(prev);
        next.add(action);
        return next;
      });

      if (!smoothRef.current) {
        // Standard mode: conservative, one REST command in flight at a time.
        nonSmoothBusyRef.current = true;
        void sendNow(action).finally(() => {
          nonSmoothBusyRef.current = false;
        });
        return;
      }

      // Smooth Mode: send on press over the persistent WebSocket immediately.
      void sendNow(action);

      if (REPEATABLE_ACTIONS.has(action)) {
        entry.delayTimer = setTimeout(() => {
          entry.delayTimer = null;
          if (!holdsRef.current.has(action)) return;
          const repeat = () => {
            if (!holdsRef.current.has(action)) return;
            if (pendingRef.current >= MAX_OUTSTANDING_FOR_REPEAT) return;
            if (!connectedRef.current) {
              endHold(action);
              return;
            }
            void sendNow(action).then((outcome) => {
              if (!outcome.ok) endHold(action);
            });
          };
          repeat();
          entry.repeatTimer = setInterval(repeat, REPEAT_INTERVAL_MS);
        }, REPEAT_DELAY_MS);
      }
    },
    [endHold, playClick, sendNow, showFeedback, vibrate],
  );

  // Clear timers if the remote page unmounts while a key is held.
  useEffect(() => {
    const holds = holdsRef.current;
    return () => {
      for (const entry of holds.values()) {
        if (entry.delayTimer) clearTimeout(entry.delayTimer);
        if (entry.repeatTimer) clearInterval(entry.repeatTimer);
      }
      holds.clear();
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const holdProps = useCallback(
    (action: RemoteAction): HoldHandlers => ({
      onPointerDown: (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.preventDefault();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture is an enhancement; release handlers still fire normally.
        }
        beginHold(action);
      },
      onPointerUp: () => endHold(action),
      onPointerCancel: () => endHold(action),
      onLostPointerCapture: () => endHold(action),
      onKeyDown: (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (event.repeat) return;
        beginHold(action);
      },
      onKeyUp: (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        endHold(action);
      },
      onClick: () => {
        // Assistive technologies activate buttons with a synthetic click.
        // Pointer and keyboard presses were already handled above.
        if (Date.now() - lastInteractionRef.current < 600) return;
        beginHold(action);
        endHold(action);
      },
      onContextMenu: (event) => event.preventDefault(),
    }),
    [beginHold, endHold],
  );

  const sendText = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text) {
        showFeedback('error', 'Nothing to send', 'Type some text before sending it to the TV.');
        return false;
      }
      if (!smoothRef.current && nonSmoothBusyRef.current) {
        showFeedback('info', 'Still sending', 'Standard mode sends one command at a time.');
        return false;
      }
      if (!smoothRef.current) nonSmoothBusyRef.current = true;
      try {
        const outcome = await sendNow('TEXT_INPUT', { text });
        return outcome.ok;
      } finally {
        if (!smoothRef.current) nonSmoothBusyRef.current = false;
      }
    },
    [sendNow, showFeedback],
  );

  const sendSingle = useCallback(
    async (action: RemoteAction): Promise<boolean> => {
      lastInteractionRef.current = Date.now();
      if (!readyRef.current || !connectedRef.current) {
        showFeedback('error', !readyRef.current ? 'Connector offline' : 'TV not connected', 'Reconnect before sending commands.');
        return false;
      }
      const caps = capsRef.current;
      if (!actionSupported(caps, action)) {
        showFeedback('error', 'Control not supported', unsupportedReason(action, caps));
        return false;
      }
      if (!smoothRef.current && nonSmoothBusyRef.current) {
        showFeedback('info', 'Still sending', 'Standard mode sends one command at a time.');
        return false;
      }
      vibrate(8);
      playClick();
      if (!smoothRef.current) nonSmoothBusyRef.current = true;
      try {
        const outcome = await sendNow(action);
        return outcome.ok;
      } finally {
        if (!smoothRef.current) nonSmoothBusyRef.current = false;
      }
    },
    [playClick, sendNow, showFeedback, vibrate],
  );

  return useMemo(
    () => ({
      snapshot,
      state,
      smooth,
      connected,
      pressed,
      feedback,
      dismissFeedback,
      lastAck,
      pending,
      holdProps,
      sendText,
      sendSingle,
      prefs,
    }),
    [snapshot, state, smooth, connected, pressed, feedback, dismissFeedback, lastAck, pending, holdProps, sendText, sendSingle, prefs],
  );
}
