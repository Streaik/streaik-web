import { GatewayError, voiceProtocolForModel, type Gateway } from '@streaik/gateway';
import { RetellWebClient } from 'retell-client-js-sdk';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

export async function startRetellVoice(gateway: Gateway, model: string, signal: AbortSignal,
  events: VoiceCallbacks, createClient = () => new RetellWebClient()): Promise<VoiceSession> {
  signal.throwIfAborted();
  if (voiceProtocolForModel(model) !== 'retellai') throw new GatewayError('Choose a Retell AI voice agent.');
  const client = createClient();
  const ending = new AbortController();
  const startup = AbortSignal.any([signal, ending.signal, AbortSignal.timeout(30_000)]);
  const failed = () => new GatewayError('The Retell AI web call failed. Check microphone access and the agent configuration.');
  let stopped = false;
  let remoteEnded = false;
  const stop = () => finish();
  function disconnect() {
    try { client.stopCall(); } catch { /* Already disconnected. */ }
  }
  function finish(error?: Error) {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    ending.abort(error);
    if (!remoteEnded) disconnect();
    if (error) events.failure(error); else events.closed();
  }
  client.on('call_ended', () => { if (!stopped) { remoteEnded = true; finish(); } });
  client.on('error', () => finish(failed()));
  signal.addEventListener('abort', stop, { once: true });
  const canceled = Promise.withResolvers<never>();
  const interrupt = () => canceled.reject(startup.reason);
  startup.addEventListener('abort', interrupt, { once: true });
  async function connect() {
    const credential = await gateway.providerVoiceCredential(model, {}, startup);
    startup.throwIfAborted();
    if (credential.provider !== 'retellai') throw failed();
    const { callId, accessToken, transport, iceServers } = credential;
    // The SDK owns the microphone and the peer connection, including signaling.
    try { await client.startCall({ callId, accessToken, transport, iceServers }); }
    finally { if (stopped && !remoteEnded) disconnect(); }
  }
  try {
    await Promise.race([connect(), canceled.promise]);
    startup.throwIfAborted();
  } catch (error) {
    if (stopped) throw error;
    const failure = error instanceof GatewayError ? error : failed();
    finish(failure);
    throw failure;
  } finally { startup.removeEventListener('abort', interrupt); }
  return { stop, setMuted(value) { if (!stopped) value ? client.mute() : client.unmute(); },
    manualTurn() {}, toolResult() {}, continueTools() {}, comment() {} };
}
