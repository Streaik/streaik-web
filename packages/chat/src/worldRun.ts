import type { Gateway } from '@streaik/gateway';
import { maxWorldPromptBytes, worldOutput } from './worldActivity';
import type { WorldAction, WorldKey, WorldOutcome, WorldOutput } from './worldActivity';
import { recordWorld } from './worldRecording';

type Session = Awaited<ReturnType<Gateway['connectWorld']>>;
type Phase = 'connecting' | 'active' | 'closing';
type KeyAction = 'key_down' | 'key_up' | 'key_click';
export type WorldRun = ReturnType<typeof startWorldRun>;
export const worldDurationMs = 60_000;

export function validWorldText(text: string) {
  return !!text.trim() && new TextEncoder().encode(text).length <= maxWorldPromptBytes;
}

export function startWorldRun({ id, prompt, budget, connect, phase, update, finish }: {
  id: string; prompt: string; budget: number; connect: (signal: AbortSignal) => Promise<Session>;
  phase: (phase: Phase) => void; update: (result: WorldOutput) => void; finish: (result: WorldOutput) => void;
}) {
  const controller = new AbortController();
  const recording = recordWorld(budget, id);
  const actions: WorldAction[] = [];
  const keys = new Set<WorldKey>();
  let session: Session | undefined;
  let started: number | undefined;
  let stopTask: Promise<void> | undefined;
  let terminal = false;
  let closed = false;
  let impulse: ReturnType<typeof setInterval> | undefined;
  let capture: ReturnType<typeof setInterval> | undefined;
  let duration: ReturnType<typeof setTimeout> | undefined;
  let checkpoint: ReturnType<typeof setTimeout> | undefined;
  let nextText = 0;
  let receiveDone: Promise<void> | undefined;
  let video: HTMLVideoElement | null = null;
  const elapsed = () => Math.max(0, Math.round(performance.now() - (started ?? performance.now())));
  const active = () => !!session && started !== undefined && !stopTask && !closed && !terminal;

  function remember(event: WorldAction) {
    if (actions.length < 1024) actions.push(event);
    if (checkpoint === undefined && !stopTask) checkpoint = setTimeout(() => {
      checkpoint = undefined;
      update(worldOutput('generating', [...actions]));
    }, 2500);
  }

  function key(action: KeyAction, input: WorldKey) {
    if (!session || (!active() && action !== 'key_up')) return;
    if (action === 'key_down' && keys.has(input) || action === 'key_up' && !keys.has(input)) return;
    if (action === 'key_down') keys.add(input);
    else if (action === 'key_up') keys.delete(input);
    remember({ atMs: elapsed(), action, key: input });
    void session.send({ event_type: 'user_action', action, input }).catch(() => { void stop('failed'); });
  }

  function release() { for (const input of keys) key('key_up', input); }

  function steer(text: string) {
    if (!active() || !session || !validWorldText(text) || performance.now() < nextText) return false;
    nextText = performance.now() + 2000;
    remember({ atMs: elapsed(), action: 'text', text });
    const send = () => { void session?.send(text).catch(() => { void stop('failed'); }); };
    send();
    let remaining = 9;
    clearInterval(impulse);
    impulse = setInterval(() => {
      if (active()) send();
      if (!active() || --remaining === 0) clearInterval(impulse);
    }, 150);
    return true;
  }

  function stop(outcome: WorldOutcome = 'completed') {
    if (stopTask) return stopTask;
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
    const completion = connected && !terminal ? connected.complete().catch(() => undefined) : undefined;
    const media = recording.finish();
    stopTask = (async () => {
      await completion;
      if (connected && !terminal && !closed) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([receiveDone, new Promise<void>(resolve => { timeout = setTimeout(resolve, 2500); })]); }
        finally { clearTimeout(timeout); }
      }
      if (connected && !terminal) {
        // Cancel requests an immediate abort but does not prove server receipt when the transport is lost.
        void connected.cancel().catch(() => undefined);
      }
      try { connected?.detach(); } catch { /* Close is best effort after a lost connection. */ }
      const status = connected && !terminal ? 'unconfirmed' : !connected && outcome === 'completed' ? 'interrupted' : outcome;
      finish(worldOutput(status, [...actions], await media, durationMs));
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
            // The SDK's declaration and live-event documentation spell cancellation differently.
            const type = String(event.event_type);
            if (type === 'interaction.completed' || type === 'interaction.cancelled' || type === 'interaction.canceled') {
              terminal = true;
              void stop(type === 'interaction.completed' ? 'completed' : 'interrupted');
              return;
            }
            if (type === 'error' || type === 'interaction.requires_reconnection') void stop('failed');
          }
        } catch { /* A transport failure is not a completion acknowledgement. */ }
        finally { closed = true; if (!stopTask) void stop('interrupted'); }
      })();
      await connected.send({ event_type: 'world_setup', world_prompt: { text: prompt } });
      if (stopTask) return;
      started = performance.now();
      duration = setTimeout(() => { void stop(); }, worldDurationMs);
      capture = setInterval(() => {
        const stream = connected.transport.remoteMediaStream;
        if (stream instanceof MediaStream) recording.receive(stream);
      }, 150);
      phase('active');
      update(worldOutput('generating'));
    } catch { if (!stopTask) void stop('failed'); }
  })();

  return { id, stop, steer, key, release, setVideo(element: HTMLVideoElement | null) {
    video = element;
    if (!closed) session?.transport.setVideoElement(element);
  } };
}
