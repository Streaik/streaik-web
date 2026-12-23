import { GatewayError } from '@streaik/gateway';
import type { Gateway } from '@streaik/gateway';
import { googleInteractionUsage, type ChatMessageMetadata } from '@streaik/gateway';
import { maxWorldPromptBytes, worldOutput } from './worldActivity';
import type { WorldAction, WorldIssue, WorldKey, WorldOutcome, WorldOutput } from './worldActivity';
import { worldErrorCode, worldErrorMessage } from './worldError';
import { recordWorld } from './worldRecording';

type Session = Awaited<ReturnType<Gateway['connectWorld']>>;
type Phase = 'connecting' | 'active' | 'closing';
type KeyAction = 'key_down' | 'key_up';
export type WorldRun = ReturnType<typeof startWorldRun>;
export const worldDurationMs = 60_000;

export function validWorldText(text: string) {
  return !!text.trim() && new TextEncoder().encode(text).length <= maxWorldPromptBytes;
}

export function startWorldRun({ id, prompt, budget, connect, phase, update, report, finish }: {
  id: string; prompt: string; budget: number; connect: (signal: AbortSignal) => Promise<Session>;
  phase: (phase: Phase) => void; update: (result: WorldOutput) => void; report: (message: string) => void;
  finish: (result: WorldOutput, metadata?: ChatMessageMetadata) => void;
}) {
  const controller = new AbortController();
  const recording = recordWorld(budget, id);
  const actions: WorldAction[] = [];
  const keys = new Set<WorldKey>();
  const taps = new Map<WorldKey, ReturnType<typeof setTimeout>>();
  let session: Session | undefined;
  let started: number | undefined;
  let stopTask: Promise<void> | undefined;
  let closing = false;
  let terminal = false;
  let terminalFailure = false;
  let closed = false;
  let issue: WorldIssue | undefined;
  const usage = googleInteractionUsage();
  let impulse: ReturnType<typeof setInterval> | undefined;
  let capture: ReturnType<typeof setInterval> | undefined;
  let duration: ReturnType<typeof setTimeout> | undefined;
  let checkpoint: ReturnType<typeof setTimeout> | undefined;
  let nextText = 0;
  let receiveDone: Promise<void> | undefined;
  let video: HTMLVideoElement | null = null;
  const elapsed = () => Math.max(0, Math.round(performance.now() - (started ?? performance.now())));
  const active = () => !!session && started !== undefined && !closing && !closed && !terminal;
  const publish = () => update(worldOutput(started === undefined ? 'connecting' : 'generating', [...actions], [], undefined, issue));

  function diagnostic(event: string, code?: string | number) {
    if (!import.meta.env?.DEV) return;
    const pc = session?.transport.peerConnection;
    const channel = session?.transport.dataChannel;
    console.debug('[Streaik Genie]', event, { atMs: elapsed(), code, peer: pc?.connectionState,
      ice: pc?.iceConnectionState, channel: channel?.readyState, bufferedBytes: channel?.bufferedAmount });
  }

  function noteIssue(reason: WorldIssue, step: string, code?: string | number, message?: unknown) {
    // Preserve the original problem, preferring an actual Google error to a generic transport failure.
    if (issue && (reason !== 'google' || issue === 'google')) return;
    issue = reason;
    diagnostic(step, code);
    const detail = worldErrorMessage(message, code);
    if (detail) report(detail);
    publish();
  }

  function remember(event: WorldAction) {
    if (actions.length < 1024) actions.push(event);
    if (checkpoint === undefined && !closing) checkpoint = setTimeout(() => {
      checkpoint = undefined;
      publish();
    }, 2500);
  }

  function sendSteering(input: Parameters<Session['send']>[0], step: 'movement send failed' | 'text send failed') {
    void session?.send(input).catch(() => {
      if (!closing && !terminal) {
        noteIssue('transport', step);
        void stop('failed');
      }
    });
  }

  function sendKey(action: KeyAction, input: WorldKey) {
    if (action === 'key_down' ? !active() || keys.has(input) : !keys.has(input)) return;
    if (action === 'key_down') keys.add(input);
    else if (action === 'key_up') keys.delete(input);
    if (!session || terminal || closed) return;
    remember({ atMs: elapsed(), action, key: input });
    sendSteering({ event_type: 'user_action', action, input }, 'movement send failed');
  }

  function key(action: KeyAction, input: WorldKey) {
    clearTimeout(taps.get(input));
    taps.delete(input);
    sendKey(action, input);
  }

  function tap(input: WorldKey) {
    if (!active()) return;
    // Some steps can miss a single click. Keep the key down for at least one world step.
    if (keys.has(input) && !taps.has(input)) return; // Don't release a key held on the keyboard.
    clearTimeout(taps.get(input));
    sendKey('key_down', input);
    taps.set(input, setTimeout(() => key('key_up', input), 250));
  }

  function release() { for (const input of keys) key('key_up', input); }

  function steer(text: string) {
    if (!active() || !session || !validWorldText(text) || performance.now() < nextText) return false;
    nextText = performance.now() + 2000;
    remember({ atMs: elapsed(), action: 'text', text });
    sendSteering(text, 'text send failed');
    let remaining = 9;
    clearInterval(impulse);
    impulse = setInterval(() => {
      if (active()) sendSteering(text, 'text send failed');
      if (!active() || --remaining === 0) clearInterval(impulse);
    }, 150);
    return true;
  }

  function stop(outcome: WorldOutcome = 'completed') {
    if (stopTask) return stopTask;
    closing = true;
    phase('closing');
    // Release the inputs and send completion synchronously on pagehide, before the browser freezes timers.
    clearInterval(impulse);
    clearInterval(capture);
    clearTimeout(duration);
    release();
    clearTimeout(checkpoint);
    const connected = session;
    const durationMs = started === undefined ? undefined : elapsed();
    if (!connected) controller.abort();
    const completion = connected && !terminal && !closed ? connected.complete().catch(() => diagnostic('completion send failed')) : undefined;
    const media = recording.finish();
    stopTask = (async () => {
      await completion;
      if (connected && !terminal && !closed) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([receiveDone, new Promise<void>(resolve => { timeout = setTimeout(resolve, 2500); })]); }
        finally { clearTimeout(timeout); }
      }
      if (connected && !terminal && !closed) {
        // Cancel requests an immediate abort but does not prove server receipt when the transport is lost.
        // The SDK flushes the data channel before closing. Do not detach while that is in progress.
        await connected.cancel().catch(() => diagnostic('cancel send failed'));
      }
      try { connected?.detach(); } catch { /* Close is best effort after a lost connection. */ }
      const unconfirmed = !!connected && !terminal;
      if (unconfirmed) diagnostic('stop not confirmed');
      const status = terminalFailure || (unconfirmed && issue) ? 'failed' : unconfirmed ? 'unconfirmed' :
        !connected && outcome === 'completed' ? 'interrupted' : outcome;
      finish(worldOutput(status, [...actions], await media, durationMs, issue, unconfirmed && !!issue ? true : undefined), usage.metadata());
    })();
    return stopTask;
  }

  void (async () => {
    try {
      const connected = await connect(controller.signal);
      if (controller.signal.aborted) {
        // A credential request/handshake may have raced Stop. Never send world_setup in this case.
        await connected.cancel().catch(() => undefined);
        connected.detach();
        return;
      }
      session = connected;
      connected.transport.setVideoElement(video);
      receiveDone = (async () => {
        try {
          for await (const event of connected.receive()) {
            usage.observe(event);
            // The SDK's declaration and live-event documentation spell cancellation differently.
            const type = String(event.event_type);
            if (type === 'interaction.completed' || type === 'interaction.cancelled' || type === 'interaction.canceled') {
              terminal = true;
              const status = event.event_type === 'interaction.completed' ? event.status : undefined;
              const code = worldErrorCode(status?.code);
              terminalFailure = code !== undefined;
              if (terminalFailure) noteIssue('google', 'Google ended the world with an error', code, status?.message);
              diagnostic('stop confirmed');
              void stop(type === 'interaction.completed' ? 'completed' : 'interrupted');
              return;
            }
            if (event.event_type === 'error') {
              clearInterval(impulse);
              const code = worldErrorCode(event.error?.code);
              noteIssue('google', 'Google reported an error', code, event.error?.message);
              // An input can be rejected without ending the live interaction. Let Google decide if it is terminal.
              if (started === undefined) void stop('failed');
            } else if (type === 'interaction.requires_reconnection') {
              noteIssue('reconnection', 'Google requested reconnection');
              void stop('failed');
            }
          }
        } catch { diagnostic('receive failed'); }
        finally {
          closed = true;
          if (!closing) {
            noteIssue('transport', 'live connection closed');
            void stop('failed');
          }
        }
      })();
      await connected.send({ event_type: 'world_setup', world_prompt: { text: prompt } });
      if (closing) return;
      started = performance.now();
      diagnostic('world setup sent');
      duration = setTimeout(() => { void stop(); }, worldDurationMs);
      capture = setInterval(() => {
        const stream = connected.transport.remoteMediaStream;
        if (stream instanceof MediaStream) recording.receive(stream);
      }, 150);
      phase('active');
      publish();
    } catch (error) {
      if (closing) return;
      const code = worldErrorCode(error instanceof GatewayError ? error.httpStatus :
        (error as { httpStatus?: unknown } | null)?.httpStatus);
      noteIssue('setup', 'world setup failed', code,
        error instanceof Error && (error instanceof GatewayError || code !== undefined) ? error.message : undefined);
      void stop('failed');
    }
  })();

  return { id, stop, steer, key, tap, release, setVideo(element: HTMLVideoElement | null) {
    video = element;
    if (!closed) session?.transport.setVideoElement(element);
  } };
}
