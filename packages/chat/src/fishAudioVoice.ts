import { AgentSession } from '@fishaudio/agent-client';
import type { AgentSessionOptions } from '@fishaudio/agent-client';
import { GatewayError } from '@streaik/gateway';
import type { Gateway } from '@streaik/gateway';
import { providerVoiceRows } from './providerVoiceRows.ts';
import type { VoiceCall, VoiceCallbacks, VoiceSession } from './voiceConversation.ts';

export async function startFishAudioVoice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks,
  toolNames: ReadonlySet<string>, start = AgentSession.start, execute?: (call: VoiceCall, signal: AbortSignal) => Promise<unknown>): Promise<VoiceSession> {
  const cancelled = new AbortController();
  const setup = AbortSignal.any([signal, cancelled.signal, AbortSignal.timeout(30_000)]);
  const failed = () => new GatewayError('Fish Audio could not start or keep the voice session. Check microphone permission and agent access.');
  let client: AgentSession | undefined;
  let stopped = false, ready = false;
  const queued: (() => void)[] = [];
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const publish = providerVoiceRows(events);
  const clear = () => {
    for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error('Fish Audio voice session ended.')); }
    pending.clear();
  };
  const stop = (failure?: Error) => {
    if (stopped) return;
    stopped = true; ready = false; queued.length = 0; clear();
    signal.removeEventListener('abort', abort);
    cancelled.abort(failure);
    void client?.end().catch(() => {});
    if (failure) events.failure(failure); else events.closed();
  };
  const abort = () => stop();
  const emit = (callback: () => void) => {
    if (stopped) return;
    if (ready) callback();
    else if (queued.length < 512) queued.push(callback);
    else stop(failed());
  };
  const invoke = (callback: () => void | Promise<void>) => {
    if (stopped) return;
    try { void Promise.resolve(callback()).catch(() => stop(failed())); } catch { stop(failed()); }
  };
  const tools: NonNullable<AgentSessionOptions['clientTools']> = Object.create(null);
  for (const name of toolNames) tools[name] = (input, { callId }) => new Promise((resolve, reject) => {
    if (stopped || !callId || callId.length > 256 || pending.size >= 32 || pending.has(callId)) {
      reject(new Error('Fish Audio client tool unavailable.')); return;
    }
    if (execute) {
      const deadline = AbortSignal.any([signal, cancelled.signal, AbortSignal.timeout(60_000)]);
      void execute({ id: callId, name, input }, deadline).then(resolve, () => reject(new Error('Fish Audio client tool failed.')));
      return;
    }
    const timer = setTimeout(() => { pending.delete(callId); reject(new Error('Fish Audio client tool timed out.')); }, 60_000);
    pending.set(callId, { resolve, reject, timer });
    emit(() => events.tools({ id: crypto.randomUUID(), role: 'assistant', parts: [] }, [{ id: callId, name, input }]));
  });

  signal.addEventListener('abort', abort, { once: true });
  let cancelStartup: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    cancelStartup = () => reject(setup.reason);
    setup.addEventListener('abort', cancelStartup, { once: true });
  });
  void aborted.catch(() => {});
  try {
    setup.throwIfAborted();
    const credential = await gateway.providerVoiceCredential(model, {}, setup);
    if (credential.provider !== 'fishaudio') throw failed();
    const joining = start({ sessionToken: credential.session, microphone: true, wakeLock: false, clientTools: tools,
      callbacks: {
        onUserTranscript: ({ segmentId, text, final }) => emit(() => publish('user', segmentId, text, final)),
        onAgentResponseDelta: ({ segmentId, text }) => emit(() => publish('assistant', segmentId, text, false)),
        onAgentResponse: ({ segmentId, text }) => emit(() => publish('assistant', segmentId, text, true)),
        onDisconnect: () => stop(), onError: () => stop(failed()),
      },
    });
    void joining.then(session => { if (stopped || setup.aborted && !client) void session.end().catch(() => {}); }, () => {});
    client = await Promise.race([joining, aborted]);
    await Promise.race([client.startAudio(), aborted]);
    setup.throwIfAborted();
    // The caller installs the returned session before handling buffered tool requests.
    setTimeout(() => { if (!stopped) { ready = true; for (const callback of queued.splice(0)) emit(callback); } }, 0);
    return {
      stop: () => stop(), manualTurn() {}, comment() {}, continueTools() {},
      toolResult(id, value) {
        const call = pending.get(id);
        if (!call) return;
        clearTimeout(call.timer); pending.delete(id);
        if (value && typeof value === 'object' && 'isError' in value && value.isError) call.reject(new Error('Client tool failed or was not approved.'));
        else call.resolve(value);
      },
      setMuted: muted => invoke(() => client!.setMicMuted(muted)),
      interrupt: () => invoke(() => { client!.interrupt(); }),
      sendText(text) {
        if (stopped || !text.trim() || text.length > 16_000) throw new Error('Enter between 1 and 16,000 characters for a Fish Audio voice turn.');
        try { client!.sendUserMessage(text, { audio: true }); }
        catch { throw new Error('Could not send text to Fish Audio.'); }
        publish('user', crypto.randomUUID(), text, true);
      },
    };
  } catch (error) {
    if (signal.aborted) { stop(); throw signal.reason; }
    if (error instanceof GatewayError) { stop(error); throw error; }
    const failure = failed(); stop(failure); throw failure;
  } finally { if (cancelStartup) setup.removeEventListener('abort', cancelStartup); }
}
