import { GatewayError, type Gateway } from '@streaik/gateway';
import { WhissleAgent, type WhissleErrorDetail } from '@whissle/agents';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

const failures: Partial<Record<WhissleErrorDetail['code'], string>> = {
  'no-credit': 'The Whissle workspace has no credit for a voice session.',
  'expired': 'The Whissle voice session credential expired.',
  'not-found': 'The Whissle voice agent or its embed configuration is unavailable.',
  'rate-limited': 'Whissle is limiting voice sessions. Try again later.',
  'agent-down': 'The Whissle agent is unavailable.',
  'autoplay': 'The browser blocked Whissle voice playback.',
};

export async function startWhissleVoice(gateway: Gateway, model: string, signal: AbortSignal,
  events: VoiceCallbacks, preview: (text: string) => void): Promise<VoiceSession> {
  signal.throwIfAborted();
  const ending = new AbortController();
  const startup = AbortSignal.any([signal, ending.signal, AbortSignal.timeout(30000)]);
  const agent = new WhissleAgent({
    transport: 'webrtc', earcons: false,
    async getToken(): Promise<string> {
      startup.throwIfAborted();
      const credential = await gateway.providerVoiceCredential(model, {}, startup);
      startup.throwIfAborted();
      if (credential.provider !== 'whissle') throw new GatewayError('The gateway returned the wrong voice credential.');
      return credential.token;
    },
  });
  let stopped = false;
  let connected = false;
  let replyId: string | undefined;
  let startupFailure: Error | undefined;
  let markConnected!: () => void;
  let rejectConnection!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { markConnected = resolve; rejectConnection = reject; });

  const publish = (role: 'user' | 'assistant', text: unknown, id: string = crypto.randomUUID()) => {
    if (stopped || typeof text !== 'string' || !text.trim()) return;
    events.publish({ id, role, parts: [{ type: 'text', text }], ...(role === 'assistant' && { metadata: { model } }) });
  };
  function finish(error?: Error) {
    if (stopped) return;
    stopped = true;
    ending.abort(error);
    signal.removeEventListener('abort', abort);
    agent.destroy();
    preview('');
    if (error) events.failure(error); else events.closed();
  }
  const abort = () => finish();
  signal.addEventListener('abort', abort, { once: true });
  agent.on('connected', () => { if (!stopped) { connected = true; markConnected(); } });
  agent.on('user-interim', text => { if (!stopped && typeof text === 'string') preview(text); });
  agent.on('user-transcript', text => { if (!stopped) preview(''); publish('user', text); });
  agent.on('agent-partial', text => { if (!stopped) publish('assistant', text, replyId ??= crypto.randomUUID()); });
  agent.on('agent-transcript', text => { publish('assistant', text, replyId); replyId = undefined; });
  agent.on('disconnected', () => { if (connected) finish(); });
  agent.on('error', (_, detail) => {
    const code = (detail as WhissleErrorDetail | undefined)?.code;
    // The SDK also emits a non-fatal microphone preflight advisory on this event.
    if (stopped || code === 'microphone') return;
    const error = new GatewayError(code && failures[code] || 'The Whissle voice session failed.');
    if (connected) finish(error);
    else { startupFailure = error; rejectConnection(error); }
  });

  let interrupt!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    interrupt = () => reject(startup.reason);
    startup.addEventListener('abort', interrupt, { once: true });
  });
  try {
    // The SDK has no start cancellation parameter. Clean up even if its own signaling settles late.
    const starting = agent.start().finally(() => { if (stopped) agent.destroy(); });
    await Promise.race([Promise.all([starting, ready]), canceled]);
    startup.throwIfAborted();
  } catch (error) {
    if (signal.aborted || stopped) throw signal.reason ?? error;
    const failure = startupFailure ?? new GatewayError(startup.aborted ? 'The Whissle voice session did not connect in time.' : 'Could not start the Whissle voice session. Check microphone access and the agent’s Embed settings.');
    finish(failure);
    throw failure;
  } finally {
    startup.removeEventListener('abort', interrupt);
  }
  return {
    stop: () => finish(), setMuted: muted => { if (!stopped) agent.setMuted(muted); },
    manualTurn() {}, toolResult() {}, continueTools() {}, comment() {},
  };
}
