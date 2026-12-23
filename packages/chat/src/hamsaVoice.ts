import { GatewayError, voiceProtocolForModel, type Gateway } from '@streaik/gateway';
import { HamsaApiError, HamsaVoiceAgent, type ReceivedMessage } from '@hamsa-ai/voice-agents-sdk';
import { stopTracks } from './microphone';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

export async function startHamsaVoice(gateway: Gateway, model: string, signal: AbortSignal,
  events: VoiceCallbacks, preview: (text: string) => void): Promise<VoiceSession> {
  signal.throwIfAborted();
  if (voiceProtocolForModel(model) !== 'hamsa') throw new GatewayError('Choose a Hamsa voice agent.');
  const ending = new AbortController();
  const deadline = AbortSignal.timeout(30_000);
  const startup = AbortSignal.any([signal, ending.signal, deadline]);
  const completed = new Set<string>();
  let agent: HamsaVoiceAgent | undefined;
  let partial: string | undefined;
  let stopped = false;
  let remoteEnded = false;
  let brokerFailure: GatewayError | undefined;

  function message({ id, role, text, isFinal }: ReceivedMessage) {
    if (stopped || (role !== 'agent' && role !== 'user') || typeof id !== 'string' || !id || typeof text !== 'string') return;
    const key = `${role}:${id}`;
    if (completed.has(key)) return;
    if (!isFinal) {
      partial = key;
      preview(text);
      return;
    }
    completed.add(key);
    if (partial === key) { partial = undefined; preview(''); }
    if (text.trim()) events.publish({ id: crypto.randomUUID(), role: role === 'agent' ? 'assistant' : 'user', parts: [{ type: 'text', text }] });
  }

  const stop = () => finish();
  const ended = () => { remoteEnded = true; finish(); };
  const failed = (error: Error) => finish(brokerFailure ?? callError(error));
  const playback = (playing: boolean) => { if (!playing) finish(new GatewayError('The browser blocked Hamsa voice playback.')); };

  function endSdk() {
    try { agent?.end(); } catch { /* The SDK connection may already have closed. */ }
  }

  function finish(error?: Error) {
    if (stopped) return;
    stopped = true;
    ending.abort(error);
    signal.removeEventListener('abort', stop);
    agent?.off('messageReceived', message);
    agent?.off('callEnded', ended);
    agent?.off('closed', ended);
    agent?.off('audioPlaybackChanged', playback);
    if (!remoteEnded) endSdk();
    // Keep an error listener on the disposable SDK instance: late startup errors may still arrive.
    completed.clear();
    preview('');
    if (error) events.failure(error); else events.closed();
  }

  signal.addEventListener('abort', stop, { once: true });
  let interrupt!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    interrupt = () => reject(startup.reason);
    startup.addEventListener('abort', interrupt, { once: true });
  });
  try {
    const start = async () => {
      // Check permission before minting the token; the SDK opens and owns the real audio tracks.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stopTracks(stream);
      startup.throwIfAborted();
      agent = new HamsaVoiceAgent();
      agent.on('messageReceived', message);
      agent.on('callEnded', ended);
      agent.on('closed', ended);
      agent.on('error', failed);
      agent.on('audioPlaybackChanged', playback);
      try {
        await agent.start({ agentId: model.slice('hamsa/agents/'.length), async callToken() {
          startup.throwIfAborted();
          try {
            const credential = await gateway.providerVoiceCredential(model, {}, startup);
            startup.throwIfAborted();
            if (credential.provider !== 'hamsa') throw new GatewayError('The gateway returned the wrong voice credential.');
            return credential.token;
          } catch (error) {
            if (error instanceof GatewayError) brokerFailure = error;
            throw error;
          }
        } });
      } finally {
        // The SDK start call cannot be canceled: close again if it finishes after local cancellation.
        if (stopped && !remoteEnded) endSdk();
      }
    };
    await Promise.race([start(), canceled]);
    startup.throwIfAborted();
  } catch (error) {
    if (stopped) throw error;
    const failure = deadline.aborted ? new GatewayError('The Hamsa call did not connect in time.')
      : brokerFailure ?? callError(error);
    finish(failure);
    throw failure;
  } finally {
    startup.removeEventListener('abort', interrupt);
  }
  return {
    stop, setMuted: value => { if (!stopped) agent?.setMicMuted(value); },
    manualTurn() {}, toolResult() {}, continueTools() {}, comment() {},
  };
}

function callError(error: unknown): Error {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'NotFoundError')) return error;
  if (error instanceof HamsaApiError) {
    if (error.messageKey === 'CallTokenInvalid') return new GatewayError('The Hamsa call token expired or was already used. Start a new call.');
    if (error.messageKey === 'EnvironmentNotDeployed') return new GatewayError('Publish the Hamsa agent before starting a call.');
    if (error.messageKey === 'KeyNotForAgent') return new GatewayError('The Hamsa key does not have access to this agent.');
    if (error.status === 429) return new GatewayError('Hamsa is limiting voice calls. Try again later.');
  }
  return new GatewayError('The Hamsa voice call failed. Check microphone access and the agent configuration.');
}
